"""Controllo locale delle stime prima di inviare richieste a pagamento."""

import json
import math
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Optional

from sqlalchemy import select

from rt.db.llm_calls import load_entries, read_log_entries
from rt.db.models import LlmDeferred
from rt.db.repositories import normalize_lesson_path
from rt.db.session import read_scope
from rt.llm.cancel import raise_if_cancelled
from rt.llm.errors import SpendLimitReached
from rt.llm.pricing import calculate_cost


DECISION_KIND = "lesson_spend_limit"
APPROVAL_KEY = "lesson_spend_approved"
_guard = ContextVar("lesson_spend_guard", default=None)


@contextmanager
def use_spend_limit(limit, db, pricing, job_id):
    token = _guard.set(SpendLimit(limit, db, pricing, job_id) if limit is not None else None)
    try:
        yield _guard.get()
    finally:
        _guard.reset(token)


def current_spend_limit(lesson_dir):
    return _guard.get() if lesson_dir else None


def estimate_request(provider, model, payload, pricing, *, output_tokens=11250, has_images=False):
    if has_images:
        return None
    # Stima senza sconti di cache. In assenza di max_tokens usa il limite di
    # caratteri applicato dal client (45.000 di default).
    input_tokens = max(1, len(json.dumps(payload, ensure_ascii=False)) // 4)
    output_tokens = payload.get("max_tokens") or output_tokens
    reasoning = payload.get("reasoning") or {}
    return calculate_cost(provider, model, input_tokens, output_tokens,
                          reasoning_tokens=reasoning.get("max_tokens"),
                          custom_pricing=pricing)


@dataclass
class Estimate:
    usd: float = 0.0
    unknown: int = 0

    def add(self, cost: Optional[float]):
        if isinstance(cost, (int, float)) and not isinstance(cost, bool) and math.isfinite(cost) and cost >= 0:
            self.usd += cost
        else:
            self.unknown += 1


class SpendLimit:
    def __init__(self, limit, db, pricing, job_id):
        self.limit = limit
        self.db = db
        self.pricing = pricing
        self.job_id = job_id
        self._changed = threading.Condition()
        self._lesson_dir = None
        self._in_flight = 0.0
        self._spent = Estimate()
        self._submitted = Estimate()
        self._submitted_requests = 0
        self._submitted_batches = 0
        self._pending_quotes = {}
        self._unread_results = {}
        self._blocked = None

    def _batch_quote(self, entry):
        return estimate_request(entry.provider, entry.model, entry.request, self.pricing)

    def _load(self, lesson_dir):
        if self._lesson_dir is not None:
            return
        entries = load_entries(lesson_dir) or read_log_entries(lesson_dir) or []
        recorded = set()
        for entry in entries:
            request_id = entry.get("request_id")
            if isinstance(request_id, str) and request_id.startswith("batch:"):
                if request_id in recorded:
                    continue
                recorded.add(request_id)
            self._spent.add(entry.get("estimated_cost"))
        with read_scope(self.db) as session:
            rows = session.execute(select(
                LlmDeferred.key, LlmDeferred.state, LlmDeferred.provider,
                LlmDeferred.model, LlmDeferred.batch_id, LlmDeferred.request,
            ).where(
                LlmDeferred.lesson_path == normalize_lesson_path(lesson_dir),
                LlmDeferred.batch_id.is_not(None),
                (LlmDeferred.state == "submitted") |
                ((LlmDeferred.job_id == self.job_id) & (LlmDeferred.state == "done")),
            )).all()
        submitted = set()
        for entry in rows:
            quote = self._batch_quote(entry)
            if entry.state == "submitted":
                submitted.add((entry.provider, entry.batch_id))
                self._submitted_requests += 1
                self._submitted.add(quote)
            elif f"batch:{entry.key}" not in recorded:
                self._unread_results[entry.key] = quote
        self._submitted_batches = len(submitted)
        self._lesson_dir = lesson_dir

    def _check(self, next_estimate):
        committed = self._spent.usd + self._submitted.usd + sum(cost or 0.0 for cost in self._unread_results.values())
        exceeds_limit = round(committed + next_estimate.usd, 6) > self.limit
        if self._blocked is not None or next_estimate.unknown or exceeds_limit:
            if self._blocked is None:
                self._blocked = next_estimate
            raise SpendLimitReached(job_id=self.job_id)
        return round(committed + self._in_flight + next_estimate.usd, 6) <= self.limit

    def reserve(self, lesson_dir, quote):
        estimate = Estimate()
        estimate.add(quote)
        with self._changed:
            self._load(lesson_dir)
            while not self._check(estimate):
                raise_if_cancelled()
                self._changed.wait(timeout=0.25)
            raise_if_cancelled()
            self._in_flight += estimate.usd

    def settle(self, quote, cost):
        with self._changed:
            self._in_flight = max(0.0, self._in_flight - quote)
            self._spent.add(cost)
            self._changed.notify_all()

    def consume_batch_result(self, lesson_dir, key, cost):
        with self._changed:
            self._load(lesson_dir)
            if key in self._unread_results:
                del self._unread_results[key]
                self._spent.add(cost)

    def quote_pending(self, key, quote):
        # Solo il client conosce il listino della route scelta, anche dopo un fallback.
        with self._changed:
            self._pending_quotes[key] = quote

    def check_batch(self, lesson_dir, pending):
        with self._changed:
            estimate = Estimate()
            for entry in pending:
                estimate.add(self._pending_quotes[entry.key] if entry.key in self._pending_quotes
                             else self._batch_quote(entry))
            self._load(lesson_dir)
            self._check(estimate)

    def decision_payload(self):
        return {
            "limit_usd": self.limit,
            "estimated_spent_usd": round(self._spent.usd, 6),
            "unknown_spent_calls": self._spent.unknown,
            "next_estimated_usd": round(self._blocked.usd, 6),
            "next_unknown_calls": self._blocked.unknown,
            "submitted_batches": self._submitted_batches,
            "submitted_requests": self._submitted_requests,
            "submitted_estimated_usd": round(self._submitted.usd, 6),
            "submitted_unknown_calls": self._submitted.unknown,
        }
