"""Test unitari Fase 4: coda job waiting_for_provider, submit/poll/resume/fallback/cancel nel worker."""
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pytest
import yaml
from pydantic import BaseModel

from rt.core.config import JobRoutingConfig, RTConfig, RouteConfig
from rt.core.idempotency import compute_file_sha256, record_phase_fingerprint
from rt.core.manifest import init_or_update_manifest
from rt.core.models import Draft, DraftUnit, Outline, OutlineMacro, OutlineUnit, Segment, SegmentsData
from rt.core.state import WorkflowState
from rt.llm import deferred
from rt.llm.client import LLMClient
from rt.llm.errors import RateLimitFailure
from rt.llm.providers.base import BaseLLMProvider, BatchResultItem, NormalizedResponse, StreamChunk
from rt.pipeline.outline import save_outline
from rt.pipeline.review import run_review
from rt.pipeline.rewrite import save_draft
from rt.services.context import RunContext
from rt.services.jobs import DbJobQueue, JobInfo, JobState
from rt.services.worker import JobOutcome, Worker


class _FakeBatchProvider(BaseLLMProvider):
    """Provider finto in memoria per testare submit/poll/cleanup/cancel senza rete."""

    def __init__(self):
        self.submitted: List[Dict[str, Any]] = []
        self.polls: int = 0
        self.cleaned: List[str] = []
        self.cancelled: List[str] = []
        self.next_poll: Tuple[str, Optional[Dict[str, BatchResultItem]]] = ("in_progress", None)
        self.poll_exception: Optional[Exception] = None
        self.supports_cancel: bool = False

    @property
    def name(self) -> str:
        return "openrouter"

    @property
    def supports_batch(self) -> bool:
        return True

    def batch_model(self, model: str) -> str:
        return model if model.endswith(":batch") else f"{model}:batch"

    def get_endpoint(self, base_url=None) -> str:
        return "https://fake.openrouter/api/v1/chat/completions"

    def get_headers(self, api_key: str) -> Dict[str, str]:
        return {"Authorization": f"Bearer {api_key}"}

    def build_payload(self, model, messages, max_tokens=None, thinking=None, reasoning_effort=None,
                      temperature=None, response_format=None, stream=True, max_thinking_tokens=None,
                      provider_routing=None, response_json_schema=None) -> Dict[str, Any]:
        return {"model": model, "messages": messages, "stream": stream}

    def parse_stream_line(self, line: str) -> Optional[StreamChunk]:
        return None

    def normalize_response(self, raw_json: Dict[str, Any], model_name: str, request_id: Optional[str] = None) -> NormalizedResponse:
        msg = raw_json["choices"][0]["message"]["content"]
        return NormalizedResponse(content=msg, provider=self.name, model=model_name, finish_reason="stop", usage=raw_json.get("usage"))

    def submit_batch(self, requests_list, *, model, api_key, base_url=None, timeout=60.0) -> str:
        bid = f"batch_{len(self.submitted) + 1}"
        self.submitted.append({"batch_id": bid, "model": model, "requests": list(requests_list)})
        return bid

    def poll_batch(self, batch_id, *, api_key, base_url=None, timeout=30.0):
        self.polls += 1
        if self.poll_exception is not None:
            exc = self.poll_exception
            self.poll_exception = None
            raise exc
        return self.next_poll

    def cleanup_batch(self, batch_id, *, api_key, base_url=None, timeout=15.0) -> None:
        self.cleaned.append(batch_id)

    def cancel_batch(self, batch_id, *, api_key, base_url=None, timeout=15.0) -> bool:
        if self.supports_cancel:
            self.cancelled.append(batch_id)
            return True
        return False


def _seed_review_lesson(tmp_path: Path) -> str:
    lesson_dir = tmp_path / "2026-10-10_BIO_Batch"
    lesson_dir.mkdir(parents=True)
    state = WorkflowState.DRAFT_VALIDATED.value
    (lesson_dir / "info.yaml").write_text(
        yaml.safe_dump({"data": "2026-10-10", "materia": "BIO", "titolo": "Batch", "fase_corrente": state, "stato": state}),
        encoding="utf-8",
    )
    segs = SegmentsData(segments=[
        Segment(id="seg_000001", index=1, start_seconds=0.0, end_seconds=10.0, start_formatted="00:00", end_formatted="00:10", text_raw="La cellula ha un nucleo.", confidence=0.95),
        Segment(id="seg_000002", index=2, start_seconds=10.0, end_seconds=20.0, start_formatted="00:10", end_formatted="00:20", text_raw="I mitocondri producono ATP.", confidence=0.95),
    ])
    (lesson_dir / "segments.json").write_text(segs.model_dump_json(), encoding="utf-8")
    outline = Outline(
        schema_version="1.0",
        lesson_title="La Cellula",
        macro_sections=[
            OutlineMacro(id="1", title="Nucleo", units=[OutlineUnit(id="1.1", title="Nucleo", start_segment_id="seg_000001", end_segment_id="seg_000001")]),
            OutlineMacro(id="2", title="Mitocondri", units=[OutlineUnit(id="2.1", title="Mitocondri", start_segment_id="seg_000002", end_segment_id="seg_000002")]),
        ],
    )
    save_outline(outline, str(lesson_dir))
    init_or_update_manifest(str(lesson_dir), lesson_dir.name, "2026-10-10", "BIO", "Batch", state)
    record_phase_fingerprint(str(lesson_dir), "outline", "fp-o", {"outline.json": compute_file_sha256(str(lesson_dir / "outline.json"))})
    draft = Draft(schema_version="1.0", units=[
        DraftUnit(unit_id="1.1", title="Nucleo", start_segment_id="seg_000001", end_segment_id="seg_000001", source_segment_ids=["seg_000001"], content="La cellula eucariotica contiene il nucleo."),
        DraftUnit(unit_id="2.1", title="Mitocondri", start_segment_id="seg_000002", end_segment_id="seg_000002", source_segment_ids=["seg_000002"], content="I mitocondri sintetizzano ATP."),
    ])
    save_draft(draft, str(lesson_dir))
    record_phase_fingerprint(str(lesson_dir), "rewrite", "fp-rw", {"draft.json": compute_file_sha256(str(lesson_dir / "draft.json"))})
    return str(lesson_dir)


def _setup_batch_env(monkeypatch, fake_provider: _FakeBatchProvider, *, outline_model=None):
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test")
    route = RouteConfig(provider="openrouter", credential="openrouter", model="openai/gpt-4o", batch=True)
    outline_route = route.model_copy(update={"model": outline_model}) if outline_model else route
    cfg = RTConfig(mock_llm=False, jobs={"review": JobRoutingConfig(primary=route), "outline": JobRoutingConfig(primary=outline_route)})
    monkeypatch.setattr("rt.llm.client.load_config", lambda *a, **kw: cfg)
    monkeypatch.setattr("rt.pipeline.review.load_config", lambda *a, **kw: cfg)
    monkeypatch.setattr("rt.llm.client.get_provider", lambda name: fake_provider)
    monkeypatch.setattr("rt.services.worker.Worker._submit_deferred_job", Worker._submit_deferred_job)
    import rt.llm.providers
    monkeypatch.setattr(rt.llm.providers, "get_provider", lambda name: fake_provider)


@pytest.fixture
def two_batch_job(rt_db, monkeypatch):
    provider = _FakeBatchProvider()
    _setup_batch_env(monkeypatch, provider, outline_model="openai/gpt-4o-mini")
    queue = DbJobQueue(rt_db)

    class Reply(BaseModel):
        value: str

    def handler(job, ctx):
        def call(name):
            return LLMClient(force_mock=False).call_structured(
                prompt=name, system_prompt="Sys", response_model=Reply, job_name=name, stream=False,
            ).value

        with ctx.activate():
            values = deferred.run_collecting(["review", "outline"], call)
        return JobOutcome(state=JobState.SUCCEEDED, result={"values": values})

    handlers = {"two_batches": handler}
    job_id = queue.enqueue("two_batches", None, {})
    waiting = Worker(queue, handlers=handlers, stt="none").run_once()
    assert waiting.state == JobState.WAITING_FOR_PROVIDER.value, waiting.error
    assert len(provider.submitted) == 2
    return queue, handlers, job_id, provider


def _batch_result(batch):
    key = batch["requests"][0]["custom_id"]
    return {key: NormalizedResponse(content='{"value": "cache"}', provider="openrouter",
                                    model=batch["model"], finish_reason="stop")}


@pytest.mark.parametrize("failure_first", [True, False])
def test_worker_retries_atomic_batch_resume_after_restart(two_batch_job, monkeypatch, failure_first):
    import json
    from unittest.mock import Mock

    from rt.db.session import in_session

    queue, handlers, job_id, provider = two_batch_job
    last, first = provider.submitted
    failed, completed = (first, last) if failure_first else (last, first)
    terminal = {
        failed["batch_id"]: ("expired", None),
        completed["batch_id"]: ("completed", _batch_result(completed)),
    }
    ready = {first["batch_id"]}

    def poll(batch_id, **_):
        assert not in_session(queue.db)
        return terminal[batch_id] if batch_id in ready else ("in_progress", None)

    def cleanup(batch_id, **_):
        assert not in_session(queue.db)
        provider.cleaned.append(batch_id)

    monkeypatch.setattr(provider, "poll_batch", poll)
    monkeypatch.setattr(provider, "cleanup_batch", cleanup)
    assert Worker(queue, handlers=handlers).poll_provider_batches() == 0
    assert provider.cleaned == [first["batch_id"]]
    assert queue.get(job_id).state == JobState.WAITING_FOR_PROVIDER.value

    ready.add(last["batch_id"])
    interrupted = Mock(side_effect=RuntimeError("Ripresa interrotta"))
    with monkeypatch.context() as patch:
        patch.setattr(queue, "resume_after_provider", interrupted)
        assert Worker(queue, handlers=handlers).poll_provider_batches() == 0
    interrupted.assert_called_once()
    assert queue.get(job_id).state == JobState.WAITING_FOR_PROVIDER.value
    assert [batch["batch_id"] for batch in deferred.open_batches(db=queue.db)] == [last["batch_id"]]
    assert provider.cleaned == [first["batch_id"]]

    restarted = Worker(queue, handlers=handlers)
    assert restarted.poll_provider_batches() == 1
    assert restarted.poll_provider_batches() == 0
    assert provider.cleaned == [first["batch_id"], last["batch_id"]]
    assert queue.get(job_id).payload["batch_fallback"] is True
    assert len([event for event in queue.events(job_id) if event.type == "job_resumed"]) == 1

    response = Mock(status_code=200)
    response.json.return_value = {
        "id": "sync", "choices": [{"message": {"content": '{"value": "sync"}'}, "finish_reason": "stop"}],
    }
    response.content = json.dumps(response.json.return_value).encode("utf-8")
    post = Mock(return_value=response)
    monkeypatch.setattr("rt.llm.client.requests.post", post)
    finished = restarted.run_once()
    assert finished.state == JobState.SUCCEEDED.value, finished.error
    assert finished.result["values"] == (["cache", "sync"] if failure_first else ["sync", "cache"])
    post.assert_called_once()
    assert len(provider.submitted) == 2


@pytest.mark.parametrize("lost_result", [False, True])
def test_worker_reconciles_legacy_wait_without_polling_provider(two_batch_job, monkeypatch, lost_result):
    from unittest.mock import Mock

    queue, handlers, job_id, provider = two_batch_job
    first, second = provider.submitted
    for batch in (second, first):
        deferred.store_results(batch["batch_id"], _batch_result(batch), db=queue.db)
    if lost_result:
        deferred.delete_key(first["requests"][0]["custom_id"], db=queue.db)

    post = Mock(side_effect=AssertionError("Nessun invio al provider"))
    monkeypatch.setattr("rt.llm.client.requests.post", post)
    restarted = Worker(queue, handlers=handlers)
    assert restarted.poll_provider_batches() == (0 if lost_result else 1)
    assert restarted.poll_provider_batches() == 0
    if lost_result:
        stopped = queue.get(job_id)
        assert stopped.state == JobState.FAILED.value
        assert "Riprova" in stopped.error
        assert restarted.run_once() is None
    else:
        finished = restarted.run_once()
        assert finished.state == JobState.SUCCEEDED.value, finished.error
        assert finished.result["values"] == ["cache", "cache"]
    assert len([event for event in queue.events(job_id) if event.type == "job_resumed"]) == (0 if lost_result else 1)
    assert len(provider.submitted) == 2 and provider.polls == 0
    post.assert_not_called()


def test_worker_batch_full_roundtrip_matches_sync(rt_db, tmp_path, monkeypatch):
    fake_provider = _FakeBatchProvider()
    _setup_batch_env(monkeypatch, fake_provider)
    lesson_dir = _seed_review_lesson(tmp_path)

    queue = DbJobQueue(rt_db)

    def review_handler(job: JobInfo, ctx: RunContext) -> JobOutcome:
        with ctx.activate():
            res = run_review(job.lesson_path, force_mock=False, ctx=ctx)
        return JobOutcome(state=JobState.SUCCEEDED, result=res, lesson_path=job.lesson_path)

    worker = Worker(queue, handlers={"review_test": review_handler}, stt="none")
    job_id = queue.enqueue("review_test", lesson_dir, {})

    # 1. Prima esecuzione: raccoglie le 2 unità, invia il lotto e mette il job in waiting_for_provider
    job = worker.run_once()
    assert job is not None
    assert job.state == JobState.WAITING_FOR_PROVIDER.value
    assert job.progress["message"] == "In attesa del provider (batch)"
    assert len(fake_provider.submitted) == 1
    assert len(fake_provider.submitted[0]["requests"]) == 2
    batch_id = fake_provider.submitted[0]["batch_id"]
    assert any(e.type == "job_waiting_provider" and e.payload.get("requests") == 2 for e in queue.events(job_id))

    # active_lesson deve essere liberato mentre il job attende il provider
    from rt.db.models import Job as JobModel
    from rt.db.session import read_scope
    with read_scope(rt_db) as s:
        assert s.get(JobModel, job_id).active_lesson is None

    # 2. Poll ancora in corso → nessuna ripresa
    assert worker.poll_provider_batches(now=100.0) == 0
    assert queue.get(job_id).state == JobState.WAITING_FOR_PROVIDER.value

    # 3. Poll con 429 → backoff senza errori e salta il poll successivo dentro la finestra
    fake_provider.poll_exception = RateLimitFailure("Too many requests", retry_after=30.0)
    assert worker.poll_provider_batches(now=101.0) == 0
    polls_before = fake_provider.polls
    assert worker.poll_provider_batches(now=110.0) == 0
    assert fake_provider.polls == polls_before

    # 4. Poll completato dopo il backoff → salva in cache, pulisce remoto, rimette in coda
    req_keys = [r["custom_id"] for r in fake_provider.submitted[0]["requests"]]
    fake_provider.next_poll = (
        "completed",
        {
            k: BatchResultItem(
                custom_id=k,
                response=NormalizedResponse(content='{"issues": []}', provider="openrouter", model="openai/gpt-4o:batch", finish_reason="stop"),
            )
            for k in req_keys
        },
    )
    assert worker.poll_provider_batches(now=135.0) == 1
    assert batch_id in fake_provider.cleaned
    assert queue.get(job_id).state == JobState.QUEUED.value

    # 5. Seconda esecuzione: rilegge dalla cache senza rete e completa!
    monkeypatch.setattr("rt.llm.client.requests.post", lambda *a, **kw: (_ for _ in ()).throw(AssertionError("No sync HTTP")))
    finished = worker.run_once()
    assert finished is not None
    assert finished.state == JobState.SUCCEEDED.value
    assert finished.result["total_science_issues"] == 0


def test_worker_batch_expired_falls_back_to_sync(rt_db, tmp_path, monkeypatch):
    fake_provider = _FakeBatchProvider()
    _setup_batch_env(monkeypatch, fake_provider)
    queue = DbJobQueue(rt_db)

    class _Out(BaseModel):
        val: str

    def handler(job: JobInfo, ctx: RunContext) -> JobOutcome:
        with ctx.activate():
            res = LLMClient(force_mock=False).call_structured(
                prompt="Ciao", system_prompt="Sys", response_model=_Out, job_name="review", stream=False,
            )
        return JobOutcome(state=JobState.SUCCEEDED, result={"val": res.val})

    worker = Worker(queue, handlers={"batch_test": handler}, stt="none")
    job_id = queue.enqueue("batch_test", None, {})

    job = worker.run_once()
    assert job.state == JobState.WAITING_FOR_PROVIDER.value
    batch_id = fake_provider.submitted[0]["batch_id"]

    # Lotto scaduto -> resume con batch_fallback: true + evento esplicativo
    fake_provider.next_poll = ("expired", None)
    assert worker.poll_provider_batches(now=100.0) == 1
    resumed = queue.get(job_id)
    assert resumed.state == JobState.QUEUED.value
    assert resumed.payload.get("batch_fallback") is True
    assert any(
        e.type == "job_resumed" and e.payload.get("batch_fallback") is True and "expired" in (e.payload.get("reason") or "")
        for e in queue.events(job_id)
    )

    # Ora la riesecuzione usa la chiamata sincrona e non differisce
    import json as _json
    from unittest.mock import MagicMock
    fake_resp = MagicMock()
    fake_resp.status_code = 200
    body = {"id": "sync-fb", "choices": [{"message": {"content": '{"val": "ok_sync"}'}, "finish_reason": "stop"}]}
    fake_resp.json.return_value = body
    fake_resp.content = _json.dumps(body).encode("utf-8")
    monkeypatch.setattr("rt.llm.client.requests.post", MagicMock(return_value=fake_resp))

    final_job = worker.run_once()
    assert final_job.state == JobState.SUCCEEDED.value
    assert final_job.result == {"val": "ok_sync"}
    assert deferred.open_batches(db=rt_db) == []
    assert batch_id in fake_provider.cleaned


def test_worker_batch_model_change_between_submit_and_resume_uses_submitted_batch(rt_db, tmp_path, monkeypatch):
    """Se l'utente cambia modello (o spegne batch / cambia provider) mentre il job attende il lotto,
    alla ripresa RT usa comunque il risultato del batch già inviato senza perderlo."""
    fake_provider = _FakeBatchProvider()
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test")
    route_before = RouteConfig(provider="openrouter", credential="openrouter", model="openai/gpt-4o", batch=True)
    route_after = RouteConfig(provider="deepseek", credential="deepseek", model="deepseek-chat", batch=False)
    active_cfg = {"cfg": RTConfig(mock_llm=False, jobs={"review": JobRoutingConfig(primary=route_before)})}
    monkeypatch.setattr("rt.llm.client.load_config", lambda *a, **kw: active_cfg["cfg"])
    monkeypatch.setattr("rt.pipeline.review.load_config", lambda *a, **kw: active_cfg["cfg"])
    import rt.llm.providers
    monkeypatch.setattr("rt.llm.client.get_provider", lambda name: fake_provider if name == "openrouter" else rt.llm.providers._PROVIDERS[name])
    monkeypatch.setattr(rt.llm.providers, "get_provider", lambda name: fake_provider)

    lesson_dir = _seed_review_lesson(tmp_path)
    queue = DbJobQueue(rt_db)

    def review_handler(job: JobInfo, ctx: RunContext) -> JobOutcome:
        with ctx.activate():
            res = run_review(job.lesson_path, force_mock=False, ctx=ctx)
        return JobOutcome(state=JobState.SUCCEEDED, result=res, lesson_path=job.lesson_path)

    worker = Worker(queue, handlers={"review_test": review_handler}, stt="none")
    job_id = queue.enqueue("review_test", lesson_dir, {})

    job = worker.run_once()
    assert job.state == JobState.WAITING_FOR_PROVIDER.value
    assert len(fake_provider.submitted) == 1

    # Utente cambia modello e provider della fase review (senza nemmeno chiave DeepSeek né batch)
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    active_cfg["cfg"] = RTConfig(mock_llm=False, jobs={"review": JobRoutingConfig(primary=route_after)})

    req_keys = [r["custom_id"] for r in fake_provider.submitted[0]["requests"]]
    fake_provider.next_poll = (
        "completed",
        {
            k: BatchResultItem(
                custom_id=k,
                response=NormalizedResponse(content='{"issues": []}', provider="openrouter", model="openai/gpt-4o:batch", finish_reason="stop"),
            )
            for k in req_keys
        },
    )
    assert worker.poll_provider_batches(now=100.0) == 1

    monkeypatch.setattr("rt.llm.client.requests.post", lambda *a, **kw: (_ for _ in ()).throw(AssertionError("No sync HTTP")))
    finished = worker.run_once()
    assert finished.state == JobState.SUCCEEDED.value, finished.error
    assert finished.result["total_science_issues"] == 0

    import json as _json
    from rt.core.lesson_paths import lesson_path
    with open(lesson_path(lesson_dir, "llm_debug.log"), encoding="utf-8") as f:
        entries = [_json.loads(line) for line in f if line.strip()]
    assert len(entries) == 2
    assert all(e["provider"] == "openrouter" and e["model"] == "openai/gpt-4o:batch" for e in entries)


def test_cancel_waiting_for_provider_cleans_deferred_and_calls_provider_cancel(rt_db, monkeypatch):
    fake_provider = _FakeBatchProvider()
    fake_provider.supports_cancel = True
    _setup_batch_env(monkeypatch, fake_provider)
    queue = DbJobQueue(rt_db)

    class _Out(BaseModel):
        val: str

    def handler(job: JobInfo, ctx: RunContext) -> JobOutcome:
        with ctx.activate():
            LLMClient(force_mock=False).call_structured(prompt="X", system_prompt="S", response_model=_Out, job_name="review")
        return JobOutcome(state=JobState.SUCCEEDED)

    worker = Worker(queue, handlers={"cancel_test": handler}, stt="none")
    job_id = queue.enqueue("cancel_test", None, {})
    job = worker.run_once()
    assert job.state == JobState.WAITING_FOR_PROVIDER.value
    batch_id = fake_provider.submitted[0]["batch_id"]

    cancelled = queue.cancel(job_id)
    assert cancelled.state == JobState.CANCELLED.value
    assert deferred.open_batches(db=rt_db) == []
    assert deferred.job_has_waiting_items(job_id, db=rt_db) is False
    assert batch_id in fake_provider.cancelled


@pytest.mark.parametrize("when", ["before_submit", "submit_error", "submit_success"])
def test_lost_lease_does_not_change_next_workers_requests(rt_db, monkeypatch, when):
    from datetime import timedelta

    from rt.db.models import utcnow
    from rt.llm.errors import DeferredPhase

    provider = _FakeBatchProvider()
    provider.supports_cancel = True
    _setup_batch_env(monkeypatch, provider)
    queue = DbJobQueue(rt_db)
    job_id = queue.enqueue("batch_test")

    def take_over():
        queue.requeue_expired(utcnow() + timedelta(hours=1))
        assert queue.claim("B").id == job_id

    def submit(*args, **kwargs):
        take_over()
        if when == "submit_success":
            return "lotto-A"
        raise RuntimeError("Invio interrotto")

    if when != "before_submit":
        monkeypatch.setattr(provider, "submit_batch", submit)

    def handler(job, ctx):
        if when == "before_submit":
            take_over()
        deferred.put_pending("key", job_id=job_id, lesson_path=None, provider="openrouter",
                             model="model", request={}, db=rt_db)
        raise DeferredPhase(job_id, ["key"])

    job = Worker(queue, worker_id="A", handlers={"batch_test": handler}).run_once()
    assert job.worker_id == "B" and job.state == "running"
    assert provider.submitted == []
    assert [entry.key for entry in deferred.pending_for_job(job_id, db=rt_db)] == ["key"]
    assert provider.cancelled == (["lotto-A"] if when == "submit_success" else [])


@pytest.mark.parametrize("when", ["before_expiry", "after_expiry", "before_release"])
def test_cancel_after_submit_before_provider_wait(rt_db, monkeypatch, when):
    from datetime import timedelta

    from rt.db.models import utcnow
    from rt.db.session import in_session

    provider = _FakeBatchProvider()
    _setup_batch_env(monkeypatch, provider)
    queue = DbJobQueue(rt_db)
    job_id = queue.enqueue("batch_test")
    assert queue.claim("A").id == job_id
    deferred.put_pending("key", job_id=job_id, lesson_path=None, provider="openrouter",
                         model="model", request={}, db=rt_db)
    deferred.mark_submitted(["key"], "lotto", db=rt_db)
    calls = []

    def cancel(batch_id, **kwargs):
        calls.append((batch_id, in_session(rt_db)))
        return True

    monkeypatch.setattr(provider, "cancel_batch", cancel)
    if when != "after_expiry":
        queue.cancel(job_id)
    if when == "before_release":
        assert queue.release(job_id, "A", reason="lesson_busy", not_before=1e12)
    else:
        assert queue.requeue_expired(utcnow() + timedelta(hours=1)) == [job_id]
    if when == "after_expiry":
        queue.cancel(job_id)

    assert queue.get(job_id).state == "cancelled"
    assert queue.events(job_id)[-1].type == "job_finished"
    assert calls == [("lotto", False)]
    assert not deferred.job_has_waiting_items(job_id, db=rt_db)


@pytest.mark.parametrize("when, shared, confirms", [
    ("submit", False, True),
    ("expired", False, True),
    ("submit", True, True),
    ("finish", False, True),
    ("submit", False, False),
])
def test_cancel_during_batch_submission(rt_db, monkeypatch, caplog, when, shared, confirms):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    provider = _FakeBatchProvider()
    provider.supports_cancel = confirms
    _setup_batch_env(monkeypatch, provider, outline_model="openai/gpt-4o-mini")
    queue = DbJobQueue(rt_db)
    job_id = queue.enqueue("batch_test", None, {})
    other_job = queue.enqueue("other", None, {}) if shared else None
    blocked, resume = Event(), Event()
    messages = []

    class Reply(BaseModel):
        value: str

    def handler(job, ctx):
        def call(name):
            return LLMClient(force_mock=False).call_structured(
                prompt=name, system_prompt="Sys", response_model=Reply, job_name=name, stream=False,
            )

        with ctx.activate():
            deferred.run_collecting(["review", "outline"], call)
        return JobOutcome(state=JobState.SUCCEEDED)

    def pause():
        blocked.set()
        assert resume.wait(10)

    submit = provider.submit_batch

    def submit_then_pause(*args, **kwargs):
        batch_id = submit(*args, **kwargs)
        if other_job:
            deferred.put_pending("shared", job_id=other_job, lesson_path=None,
                                 provider="openrouter", model=kwargs["model"], request={}, db=rt_db)
            deferred.mark_submitted(["shared"], batch_id, db=rt_db)
        if when in ("submit", "expired") and len(provider.submitted) == 1:
            pause()
        return batch_id

    finish = queue.finish

    def pause_then_finish(*args, **kwargs):
        pause()
        return finish(*args, **kwargs)

    monkeypatch.setattr(provider, "submit_batch", submit_then_pause)
    if when == "finish":
        monkeypatch.setattr(queue, "finish", pause_then_finish)
    worker = Worker(queue, handlers={"batch_test": handler}, stt="none", on_message=messages.append)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(worker.run_once)
        try:
            assert blocked.wait(10)
            assert queue.cancel(job_id).state == JobState.RUNNING.value
            if when == "expired":
                from datetime import timedelta
                from rt.db.models import utcnow
                assert queue.requeue_expired(utcnow() + timedelta(hours=1)) == [job_id]
        finally:
            resume.set()
        job = future.result(timeout=10)

    assert job.state == JobState.CANCELLED.value
    final = queue.events(job_id)[-1]
    assert final.type == "job_finished"
    assert final.payload == {"state": "cancelled"}
    if when != "expired":
        assert messages[-1].endswith("cancelled")
    assert len(provider.submitted) == (2 if when == "finish" else 1)
    assert provider.cancelled == (
        [batch["batch_id"] for batch in provider.submitted] if confirms and not shared else []
    )
    assert not deferred.job_has_waiting_items(job_id, db=rt_db)
    if other_job:
        assert deferred.job_has_waiting_items(other_job, db=rt_db)
    if not confirms:
        assert "potrebbe aver già maturato costi" in caplog.text
