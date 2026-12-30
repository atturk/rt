"""
rt.llm.client
Gateway unificato per orchestrazione LLM, routing engine multi-provider,
telemetry centralizzata, live monitor e streaming.
Disaccoppia la pipeline RT da DeepSeek direct, OpenRouter, Google e qualsiasi altro provider supportato.
RISPETTO RIGOROSO DEI VINCOLI DI SICUREZZA:
- Credenziali caricate ESCLUSIVAMENTE da environment variables o file .env locale.
- Nessuna chiave API letta da file sul Desktop, né scritta nei log.
- Supporto nativo per mock deterministico offline.
"""

import contextlib
import contextvars
import json
import logging
import math
import os
import re
import time
import datetime
from typing import Type, TypeVar, Optional, List, Set, Dict, Any
import requests
from pydantic import BaseModel

from rt.core.config import load_config, RouteConfig, JobRoutingConfig
from rt.core.encoding import fix_mojibake, sanitize_llm_output, sanitize_object_encoding
from rt.db.engine import get_database
from rt.llm import deferred
from rt.llm.deferred import current_job_id, is_batch_fallback
from rt.llm.providers import get_provider
from rt.llm.temperature import effective_temperature
from rt.llm.providers.base import NormalizedResponse
from rt.llm.pricing import calculate_cost
from rt.llm.usage import cached_prompt_tokens, extract_usage_tokens
from rt.llm.cancel import RunCancelled, current_cancel_token, raise_if_cancelled
from rt.llm.telemetry import LLMTelemetryRecord, current_telemetry
from rt.llm.monitor import LiveTerminalMonitor
from rt.llm.spend_limit import current_spend_limit, estimate_request
from rt.llm.credentials import GLOBAL_CREDENTIALS
from rt.llm.errors import (
    DeferredCall,
    SpendLimitReached,
    LLMFailure,
    TimeoutFailure,
    RateLimitFailure,
    SafetyFailure,
    AuthenticationFailure,
    NetworkFailure,
    ProviderServerFailure,
    SchemaFailure,
    OutputLimitFailure,
    ReasoningRequiredFailure,
    SuspiciousFastResponseFailure,
    classify_failure,
    response_excerpt,
    LLMError,
    LLMTimeoutError,
)
from rt.llm.router import RoutingEngine, ExecutionRoute
from rt.llm.strict_schema import strict_json_schema
from rt.core.lesson_paths import lesson_path
from rt.storage import fs

T = TypeVar("T", bound=BaseModel)
LOG = logging.getLogger(__name__)
INTERACTIVE_JOB_NAMES = frozenset({
    "study_note",
    "recall_evaluate",
    "recall_comment",
    "credential_test",
    "probe",
    "smoke_test",
})


def _append_debug_log(lesson_dir: Optional[str], entry: Dict[str, Any]) -> None:
    """Scrive una riga di telemetria e contesto in formato JSON Lines su llm_debug.log."""
    if not lesson_dir:
        return
    from rt.db.llm_calls import record_llm_call
    log_path = lesson_path(lesson_dir, "llm_debug.log")
    try:
        with fs.open(log_path, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except Exception:
        pass  # Il log di debug non deve mai far fallire la pipeline
    finally:
        record_llm_call(lesson_dir, entry)


def _cancel_requested() -> bool:
    token = current_cancel_token()
    return token is not None and token.cancelled


def _close_on_cancel(response):
    """Registra la chiusura della risposta sull'annullamento della run corrente."""
    token = current_cancel_token()
    if token is None or not hasattr(response, "close"):
        return lambda: None

    def close():
        try:
            response.close()
        except Exception:
            pass
    return token.on_cancel(close)


_MOCK_FAILURE: "contextvars.ContextVar[Optional[str]]" = contextvars.ContextVar("rt_mock_failure", default=None)
MOCK_OFF_SCHEMA_RESPONSE = "User Safety: safe\nResponse Safety: safe"


@contextlib.contextmanager
def mock_failure_once(job_name: str):
    """Solo mock (test end-to-end): la prima chiamata di job_name su una lezione fallisce come
    una risposta fuori schema definitiva, una volta sola per lezione (segnaposto in _state/).
    Una nuova run sulla stessa lezione (Riprova) va a buon fine."""
    token = _MOCK_FAILURE.set(job_name)
    try:
        yield
    finally:
        _MOCK_FAILURE.reset(token)


def _consume_mock_failure(job_name: str, lesson_dir: Optional[str]) -> bool:
    if _MOCK_FAILURE.get() != job_name or not lesson_dir:
        return False
    from rt.core.lesson_lock import lesson_lock
    with lesson_lock(lesson_dir):
        marker = lesson_path(lesson_dir, f"mock_failure_{job_name}.done")
        if fs.isfile(marker):
            return False
        with fs.open(marker, "w", encoding="utf-8") as f:
            f.write("1\n")
        return True



JSON_REMINDER = (
    "Rispondi SOLO con un oggetto JSON valido conforme allo schema indicato nelle istruzioni di "
    "sistema: nessun testo, etichetta o commento prima o dopo il JSON."
)


def _with_json_reminder(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Copia dei messaggi con il promemoria del formato JSON in coda all'ultimo messaggio
    utente (nuovo tentativo dopo una risposta fuori schema)."""
    out = [dict(m) for m in messages]
    for msg in reversed(out):
        if msg.get("role") != "user":
            continue
        content = msg.get("content")
        if isinstance(content, str):
            msg["content"] = f"{content}\n\n{JSON_REMINDER}"
        elif isinstance(content, list):
            msg["content"] = list(content) + [{"type": "text", "text": JSON_REMINDER}]
        break
    return out


MAX_CACHE_BREAKPOINTS = 4


def _cache_lesson_prefix(messages, provider, model, enabled, parts=None):
    """Prefisso crescente in blocchi (fisso, poi una unità precedente per blocco): la cache
    Anthropic legge solo ai confini di blocco. Marcatori sul blocco fisso e sull'ultimo.
    Anche i modelli OpenAI via OpenRouter leggono la cache solo con questi marcatori: senza,
    ogni chiamata la riscrive e la paga senza mai rileggerla (prova del 2 novembre 2026)."""
    clean_model = model.lower().strip().lstrip("~")
    if not enabled or provider != "openrouter" or not (
        clean_model.startswith(("anthropic/", "google/gemini", "openai/"))):
        return messages
    if len(messages) < 2:
        return messages
    out = [dict(message) for message in messages]
    content = out[1]["content"]
    if isinstance(content, str):
        # Stesso testo dei fallback, soltanto diviso nei blocchi dichiarati.
        texts = list(parts) if parts and "".join(parts) == content else [content]
        blocks = [{"type": "text", "text": text} for text in texts if text]
    else:
        blocks = [dict(block) for block in content]
    used = sum(1 for message in out if isinstance(message.get("content"), list)
               for block in message["content"] if isinstance(block, dict) and "cache_control" in block)
    text_blocks = [block for block in blocks if block.get("type") == "text"]
    marks = [text_blocks[0], text_blocks[-1]] if len(text_blocks) > 1 else text_blocks
    budget = MAX_CACHE_BREAKPOINTS - used
    for block in (marks[-budget:] if budget > 0 else []):
        block["cache_control"] = {"type": "ephemeral"}
    out[1]["content"] = blocks
    return out


def _extract_real_cost(
    usage: Optional[Dict[str, Any]],
    *,
    provider_name: str,
    served_from_batch_cache: bool = False,
) -> Optional[float]:
    """Costo reale riportato dal provider in usage['cost'] (sempre per OpenRouter, o batch cache)."""
    if not usage or not (served_from_batch_cache or provider_name == "openrouter"):
        return None
    raw_cost = usage.get("cost")
    if isinstance(raw_cost, (int, float)) and not isinstance(raw_cost, bool) and math.isfinite(raw_cost) and raw_cost >= 0:
        return round(float(raw_cost), 6)
    return None


def _is_openrouter_free_tier(provider: str, model: str) -> bool:
    p = (provider or "").lower().strip()
    m = (model or "").strip()
    return p == "openrouter" and (m == "openrouter/free" or m.endswith(":free"))


class LLMClient:
    def __init__(self, config_path: Optional[str] = None, force_mock: bool = False, interactive: bool = False):
        self.config = load_config(config_path)
        self.force_mock = force_mock or self.config.mock_llm
        self.interactive = bool(interactive)
        self.router = RoutingEngine(self.config)
        # review_science chiama l'LLM una volta per unità didattica, review_asr una
        # volta per batch di segmenti: senza questo contatore, il mock inietterebbe
        # lo stesso set di ~10 issue di test ad OGNI chiamata, moltiplicandosi per il
        # numero di unità/batch (es. 24 unità -> 240 issue mock). Le issue di test
        # vanno iniettate solo alla prima chiamata per job_name in questa istanza.
        self._mock_issue_calls: Dict[str, int] = {}

    def _get_job_routing_config(self, job_name: str) -> JobRoutingConfig:
        clean = job_name.lower().strip()
        cfg = self.config.jobs.get(clean) or self.config.llm.get(clean)
        if clean == "study_chat":
            if cfg and cfg.primary and cfg.primary.is_configured:
                return cfg
            review_cfg = self.config.jobs.get("review") or self.config.llm.get("review")
            if review_cfg:
                return review_cfg
            raise ValueError(
                "Nessuna configurazione di routing trovata per il job 'study_chat' né per il ripiego 'review'."
            )
        if not cfg and clean == "study_prediction":
            # Previsioni dello Studio: stesso modello dei ripassi, ma costi in una riga loro.
            cfg = self.config.jobs.get("recall") or self.config.llm.get("recall")
        if cfg:
            return cfg
        default_cfg = self.config.jobs.get("default") or self.config.llm.get("default")
        if default_cfg:
            return default_cfg
        raise ValueError(
            f"Nessuna configurazione di routing trovata per il job '{job_name}' "
            f"(né una voce dedicata né un job 'default'). Dichiara esplicitamente "
            f"provider e modello in config/{job_name}.yaml sotto 'primary:'. "
            f"Vedi docs/CONFIGURATION_REFERENCE.md."
        )


    def _resolve_custom_pricing(self, route: RouteConfig, provider_name: str, model_name: str) -> Optional[Dict[str, Any]]:
        """Se la route ha un pricing specifico, lo inietta come override esatto per
        (provider_name, model_name) sopra il pricing custom globale — priorità massima,
        nessuna ambiguità di matching perché la chiave è esattamente quella usata."""
        base = dict(self.config.pricing or {})
        if getattr(route, "pricing", None) is not None:
            prov_dict = dict(base.get(provider_name, {}))
            prov_dict[model_name] = route.pricing.model_dump()
            base[provider_name] = prov_dict
        return base or None

    def _resolve_provider_routing(self, route: RouteConfig, provider_name: str) -> Optional[Dict[str, Any]]:
        """Restituisce l'oggetto 'provider' da inviare a OpenRouter per questa route, se impostato.
        Non esiste un default globale: la scelta dei backend affidabili dipende dal modello specifico,
        quindi vive esclusivamente sulla singola route, insieme a provider/model. Si applica solo per
        provider_name == 'openrouter'; per qualunque altro provider restituisce sempre None."""
        if provider_name != "openrouter":
            return None
        return route.provider_routing

    def call_structured(
        self,
        prompt: str,
        system_prompt: str,
        response_model: Type[T],
        job_name: str = "general",
        max_retries: int = 2,
        unit_id: Optional[str] = None,
        override_provider: Optional[str] = None,
        override_model: Optional[str] = None,
        override_base_url: Optional[str] = None,
        override_credential: Optional[str] = None,
        stream: Optional[bool] = None,
        show_monitor: Optional[bool] = None,
        max_timeout_retries: Optional[int] = None,
        timeout_backoff_seconds: Optional[float] = None,
        idle_read_timeout_seconds: Optional[float] = None,
        min_elapsed_seconds: Optional[float] = None,
        lesson_dir: Optional[str] = None,
        history: Optional[List[Dict[str, str]]] = None,
        image_data_url: Optional[str] = None,
        constrained_schema: bool = False,
        prompt_prefix: Optional[str] = None,
    ) -> T:
        """
        Invia una richiesta strutturata orchestrata dal Routing Engine:
        - Supporto Multi-Provider (DeepSeek, OpenRouter, Google Gemini Dual-Key, Mock);
        - Failover su classi di errore mirate (auth, rate_limit, timeout, safety, generic);
        - Retry bounded configurabili per timeout di rete sulla stessa route;
        - Monitor a terminale con streaming live, costi stimati e redazione automatica dei secret;
        - Validazione Pydantic con meccanismo di auto-repair.
        """
        self.last_usage = None
        self.last_context_model = None
        self.last_max_tokens = None
        job_routing_cfg = self._get_job_routing_config(job_name)
        primary_cfg = job_routing_cfg.primary

        # execution_id univoco che lega tutti i tentativi e fallback di questa specifica unità/chiamata
        clean_unit = re.sub(r"[^a-zA-Z0-9_\-\.]", "_", unit_id) if unit_id else "direct"
        execution_id = f"exec_{job_name}_{clean_unit}_{int(time.time() * 1000)}"

        # Se force_mock o configurazione mock esplicita, usa il mock deterministico
        if self.force_mock:
            mock_rec = LLMTelemetryRecord(
                request_id=f"mock_req_{int(time.time() * 1000)}",
                execution_id=execution_id,
                job=job_name,
                unit_id=unit_id,
                provider="mock",
                model="mock-deterministic",
                route_id="mock|mock-deterministic|mock",
                route_role="primary",
                credential_ref="mock",
                attempt=1,
                started_at=datetime.datetime.now().isoformat(),
                ended_at=datetime.datetime.now().isoformat(),
                elapsed_seconds=0.0,
                status="success",
                error_class="success",
                input_tokens=0,
                reasoning_tokens=0,
                output_tokens=0,
                total_tokens=0,
                output_chars=100,
                latency_ms=0.0,
                finish_reason="stop",
                estimated_cost=0.0,
                streaming=False,
                timeout_seconds_configured=primary_cfg.timeout_seconds
            )
            current_telemetry().add(mock_rec)
            wait = getattr(self, "_mock_review_wait", None)
            if job_name == "review" and wait is not None:
                wait()
            if _consume_mock_failure(job_name, lesson_dir):
                failure = SchemaFailure("JSON non valido in 'content' (mock)", provider="mock", model="mock-deterministic")
                failure.response_excerpt = response_excerpt(MOCK_OFF_SCHEMA_RESPONSE)
                failure.unit_id = unit_id
                raise failure
            mock_resp = self._generate_mock_response(job_name, prompt, response_model)
            if lesson_dir:
                _append_debug_log(lesson_dir, {
                    "timestamp": datetime.datetime.now().isoformat(),
                    "execution_id": execution_id,
                    "job": job_name,
                    "unit_id": unit_id,
                    "provider": "mock",
                    "model": "mock-deterministic",
                    "resolved_model": "mock-deterministic",
                    "attempt": 1,
                    "route_role": "primary",
                    "status": "success",
                    "elapsed_seconds": 0.0,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "reasoning_tokens": 0,
                    "estimated_cost": 0.0,
                    "finish_reason": "stop",
                    "content_text": getattr(mock_resp, "model_dump_json", lambda: str(mock_resp))()
                })
            return mock_resp

        # Risoluzione route iniziale (con supporto a eventuali override manuali)
        if override_provider or override_model or override_credential:
            prov = (override_provider or (primary_cfg.provider if primary_cfg else None))
            clean_prov = prov.lower().strip() if prov else None
            mod = override_model or (primary_cfg.model if primary_cfg and clean_prov == (primary_cfg.provider or "").lower().strip() else ("gemini-2.5-flash" if clean_prov == "google" else "deepseek-v4-flash"))
            b_url = override_base_url
            if not b_url and clean_prov:
                if primary_cfg and clean_prov == (primary_cfg.provider or "").lower().strip():
                    b_url = primary_cfg.base_url
                elif clean_prov == "google":
                    b_url = "https://generativelanguage.googleapis.com/v1beta/openai"
                elif clean_prov == "openrouter":
                    b_url = "https://openrouter.ai/api/v1"
                elif clean_prov == "deepseek":
                    b_url = "https://api.deepseek.com"
                else:
                    b_url = None

            cred = override_credential or (primary_cfg.credential if primary_cfg and clean_prov == (primary_cfg.provider or "").lower().strip() else None)
            try:
                override_route = RouteConfig(
                    provider=clean_prov,
                    model=mod,
                    credential=cred,
                    base_url=b_url,
                    thinking=primary_cfg.thinking if primary_cfg else True,
                    reasoning_effort=primary_cfg.reasoning_effort if primary_cfg else None,
                    max_thinking_tokens=primary_cfg.max_thinking_tokens if primary_cfg else None,
                    temperature=primary_cfg.temperature if primary_cfg else None,
                    max_tokens=primary_cfg.max_tokens if primary_cfg else None,
                    timeout_seconds=primary_cfg.timeout_seconds if primary_cfg else 180
                )
            except Exception as ve:
                raise LLMError(f"Provider LLM non configurato o non supportato: {ve}") from ve
            current_exec_route = ExecutionRoute(route=override_route, route_role="primary")
        else:
            current_exec_route = self.router.select_initial_route(job_name)


        # Parametri globali di catena
        visited_route_ids: Set[str] = set()
        max_global_attempts = 1 if (override_provider or override_credential) else job_routing_cfg.effective_max_attempts
        max_output_chars = job_routing_cfg.max_output_chars or 45000

        route_attempt = 1
        call_attempt = 1
        parent_attempt: Optional[int] = None
        current_fallback_reason: Optional[str] = None
        last_failure: Optional[LLMFailure] = None

        # Schema JSON per prompt strutturato
        json_schema_str = json.dumps(response_model.model_json_schema(), ensure_ascii=False, indent=2)
        full_system = (
            f"{system_prompt}\n\n"
            f"DEVI restituire ESCLUSIVAMENTE un oggetto JSON valido conforme a questo JSON Schema:\n"
            f"{json_schema_str}\n"
            f"Nessun commento prima o dopo il JSON."
        )
        messages = [{"role": "system", "content": full_system}]
        prefix_parts = getattr(prompt_prefix, "parts", None)
        if prompt_prefix:
            messages.append({"role": "user", "content": str(prompt_prefix)})
        if history:
            messages.extend(history)
        if image_data_url:
            urls = [image_data_url] if isinstance(image_data_url, str) else list(image_data_url)
            content = [{"type": "text", "text": prompt}]
            for u in urls:
                content.append({"type": "image_url", "image_url": {"url": u}})
            messages.append({
                "role": "user",
                "content": content,
            })
        else:
            messages.append({"role": "user", "content": prompt})

        history_len = sum(len(m.get("content", "")) if isinstance(m.get("content"), str) else 0 for m in history) if history else 0
        approx_in_tok = max(1, (len(full_system) + len(prompt_prefix or "") + len(prompt) + history_len) // 4)
        prev_session_cost = current_telemetry().get_summary().get("total_estimated_cost_usd", 0.0)
        spend_limit = current_spend_limit(lesson_dir)

        # Retry config locale per timeout sulla stessa route
        cfg_retry = getattr(self.config, "retry", None)
        default_max_timeout_retries = getattr(cfg_retry, "max_timeout_retries", 1) if cfg_retry else 1
        default_backoff_sec = getattr(cfg_retry, "timeout_backoff_seconds", 2.0) if cfg_retry else 2.0
        default_idle_read_timeout = getattr(cfg_retry, "idle_read_timeout_seconds", 45.0) if cfg_retry else 45.0
        route_max_timeout_retries = max_timeout_retries if max_timeout_retries is not None else default_max_timeout_retries
        effective_backoff_sec = timeout_backoff_seconds if timeout_backoff_seconds is not None else default_backoff_sec
        effective_idle_read_timeout = idle_read_timeout_seconds if idle_read_timeout_seconds is not None else default_idle_read_timeout

        # --------------------------------------------------------------------------
        # LOOP PRINCIPALE DI ROUTING (TRANSIZIONE TRA ROUTES E FAILOVER)
        # --------------------------------------------------------------------------
        while route_attempt <= max_global_attempts:
            route = current_exec_route.route
            pre_cached = None
            if (
                route_attempt == 1
                and not self.force_mock
                and not self.interactive
                and (job_name or "").lower().strip() not in INTERACTIVE_JOB_NAMES
                and get_database() is not None
                and current_job_id()
            ):
                states = ("done", "error") if is_batch_fallback() else ("done", "submitted", "error")
                pre_cached = deferred.find_for_job(current_job_id(), messages, states=states)

            if pre_cached is not None:
                provider_name = pre_cached.provider.lower().strip()
                model_name = pre_cached.model.strip()
                effective_model_name = model_name
                credential_ref = pre_cached.credential_ref or (route.credential if route else None) or provider_name
                base_url = pre_cached.base_url or (route.base_url if route else None)
                route_id = f"{provider_name}|{model_name}|{credential_ref}"
                visited_route_ids.add(route_id)
                try:
                    provider = get_provider(provider_name)
                except ValueError as ve:
                    raise LLMError(f"Provider LLM non riconosciuto: {ve}")
                headers = {}
                endpoint = ""
                use_stream = False
                use_monitor = show_monitor if show_monitor is not None else getattr(self.config, "show_monitor", True)
                timeout_seconds = route.timeout_seconds if route else 180
                use_batch_route = True
                effective_stream = False
            else:
                if not route or not route.is_configured or not route.provider:
                    if job_name in ("image_description", "enrichment_image"):
                        from rt.services.errors import MissingPhaseModel
                        raise MissingPhaseModel(job_name)
                    raise LLMError(f"La route per il job '{job_name}' non è configurata (provider o model mancante).")
                route_id = route.route_id
                visited_route_ids.add(route_id)

                provider_name = route.provider.lower().strip()
                model_name = route.model.strip()
                credential_ref = route.credential or GLOBAL_CREDENTIALS.get_default_credential_for_provider(provider_name) or provider_name
                base_url = route.base_url

                # Risoluzione provider adapter
                try:
                    provider = get_provider(provider_name)
                except ValueError as ve:
                    raise LLMError(f"Provider LLM non riconosciuto: {ve}")

                # Risoluzione credenziali da Registry
                api_key = GLOBAL_CREDENTIALS.get_api_key(credential_ref)
                if not api_key and provider_name != "mock":

                    env_var = GLOBAL_CREDENTIALS.get_env_var_name(credential_ref) or f"{provider_name.upper()}_API_KEY"
                    auth_fail = AuthenticationFailure(
                        f"API key mancante per il provider '{provider_name}'. "
                        f"Imposta la variabile d'ambiente {env_var} (oppure definiscila nel file .env locale). "
                        f"Nessun fallback silenzioso consentito in modalità reale.",
                        provider=provider_name,
                        model=model_name
                    )
                    last_failure = auth_fail
                    # Failover esplicito se configurato fallback.auth
                    next_exec_route = self.router.select_fallback_route(
                        job_name=job_name,
                        failure=auth_fail,
                        visited_route_ids=visited_route_ids,
                        current_attempt=route_attempt,
                        execution_id=execution_id
                    )
                    if next_exec_route:
                        parent_attempt = call_attempt
                        route_attempt += 1
                        call_attempt += 1
                        current_fallback_reason = next_exec_route.fallback_reason
                        current_exec_route = next_exec_route
                        continue
                    else:
                        raise auth_fail

                headers = provider.get_headers(api_key or "mock-key")
                endpoint = provider.get_endpoint(base_url)

                use_stream = stream if stream is not None else getattr(self.config, "streaming", True)
                use_monitor = show_monitor if show_monitor is not None else getattr(self.config, "show_monitor", True)
                timeout_seconds = route.timeout_seconds

                use_batch_route = (
                    bool(getattr(route, "batch", False))
                    and not self.force_mock
                    and not self.interactive
                    and not is_batch_fallback()
                    and (job_name or "").lower().strip() not in INTERACTIVE_JOB_NAMES
                    and getattr(provider, "supports_batch", False)
                )
                if use_batch_route and image_data_url:
                    LOG.info("immagini: chiamata immediata (batch non usato per immagini)")
                    use_batch_route = False
                if use_batch_route and get_database() is None:
                    LOG.warning("Database non disponibile: batch disabilitato, eseguo chiamata immediata")
                    use_batch_route = False

                effective_model_name = provider.batch_model(model_name) if use_batch_route else model_name
                effective_stream = False if use_batch_route else use_stream

            monitor = LiveTerminalMonitor(
                job=job_name,
                provider=provider_name,
                model=effective_model_name,
                unit_id=unit_id,
                enabled=use_monitor,
                pricing=self.config.pricing,
                approx_input_tokens=approx_in_tok,
                prev_session_cost=prev_session_cost,
                attempt=call_attempt,
                max_attempts=max_global_attempts,
                timeout_seconds=timeout_seconds,
                verbose=getattr(self.config, "show_monitor_verbose", False),
            )

            # Sub-loop per same-route retry (timeout di rete, low-effort reasoning/fast response, output-limit)
            route_timeout_attempt = 0
            total_route_timeout_attempts = 1 + max(0, route_max_timeout_retries)
            route_timeout_retries = 0
            low_effort_strikes = 0
            MAX_LOW_EFFORT_RETRIES = 2  # 1 retry a config invariata + 1 tentativo di escalation con thinking forzato
            output_limit_retries = 0
            MAX_OUTPUT_LIMIT_RETRIES = 2  # fino a 2 retry aggiuntivi sulla stessa route, nessuna modifica ai parametri della richiesta
            # Risposta fuori schema (testo libero, JSON non conforme) anche dopo i repair turn:
            # una richiesta nuova sulla stessa route, senza la conversazione di riparazione e con
            # il promemoria del formato. I router come 'openrouter/free' possono mandarla a un
            # altro modello. Poi, se serve, failover sulle altre route.
            schema_retries = 0
            MAX_SCHEMA_RETRIES = 1 if max_retries > 0 else 0
            schema_reminder = False
            force_thinking_override = False
            # Rete instabile (connessione chiusa, SSL interrotto): stessa route dopo una pausa,
            # prima di passare al ripiego. Senza, un singolo strappo di rete fa fallire l'unità.
            network_retries = 0
            MAX_NETWORK_RETRIES = 2 if max_retries > 0 else 0
            NETWORK_BACKOFF_SECONDS = (2.0, 6.0)

            while route_timeout_attempt < (total_route_timeout_attempts + MAX_LOW_EFFORT_RETRIES + MAX_OUTPUT_LIMIT_RETRIES + MAX_SCHEMA_RETRIES + MAX_NETWORK_RETRIES):
                route_timeout_attempt += 1
                resolved_model = None
                t_attempt_start = time.time()
                t_attempt_monotonic = time.monotonic()
                deadline = (t_attempt_monotonic + timeout_seconds) if (timeout_seconds and timeout_seconds > 0) else None

                if route_timeout_attempt > 1:
                    monitor.reset_for_attempt(call_attempt)

                payload = provider.build_payload(
                    model=effective_model_name,
                    messages=_cache_lesson_prefix(
                        _with_json_reminder(messages) if schema_reminder else list(messages),
                        provider_name, model_name, bool(prompt_prefix), prefix_parts),
                    max_tokens=route.max_tokens,
                    thinking=(True if force_thinking_override else route.thinking),
                    reasoning_effort=route.reasoning_effort,
                    temperature=effective_temperature(job_name, provider_name, effective_model_name, route.temperature),
                    response_format={"type": "json_object"},
                    stream=effective_stream,
                    max_thinking_tokens=route.max_thinking_tokens,
                    provider_routing=self._resolve_provider_routing(route, provider_name),
                    response_json_schema=(strict_json_schema(response_model)
                                          if constrained_schema or getattr(response_model, "constrained_schema", False)
                                          or provider_name not in {"openrouter", "google"} else None)
                )

                raw_content = ""
                reasoning_content = ""
                final_usage = None
                finish_reason = None
                req_id = None
                t_first_chunk = None
                t_last_chunk = None
                http_status = None
                attempt_exception: Optional[Exception] = None
                served_from_batch_cache = False
                batch_cache_key: Optional[str] = None

                # Sotto-ciclo per riparazione schema (max_retries riparazioni)
                for repair_turn in range(max_retries + 1):
                    monitor.set_step(1, "Preparing request", status="preparing")
                    monitor.set_step(2, "Sending request", status="sending")

                    raw_content = ""
                    reasoning_content = ""
                    final_usage = None
                    in_t = out_t = reas_t = cached_t = cost_est = None
                    finish_reason = None
                    req_id = None
                    served_from_batch_cache = False
                    batch_cache_key = None
                    reserved_cost = None
                    repair_retried = False

                    if deadline is not None:
                        rem_sec = deadline - time.monotonic()
                        if rem_sec <= 0:
                            attempt_exception = TimeoutFailure(
                                f"Deadline wall-clock superata prima dell'invio della richiesta "
                                f"({time.time() - t_attempt_start:.2f}s >= {timeout_seconds}s)",
                                provider=provider_name,
                                model=model_name
                            )
                            break
                        req_timeout = max(0.1, rem_sec)
                        stream_req_timeout = max(0.1, min(rem_sec, effective_idle_read_timeout))
                    else:
                        req_timeout = None
                        stream_req_timeout = None

                    try:
                        raise_if_cancelled()
                        if spend_limit is not None and not use_batch_route and provider_name != "mock":
                            quote = estimate_request(
                                provider_name, effective_model_name, payload,
                                self._resolve_custom_pricing(route, provider_name, effective_model_name),
                                output_tokens=max(1, max_output_chars // 4), has_images=bool(image_data_url),
                            )
                            budget_started = time.monotonic()
                            spend_limit.reserve(lesson_dir, quote)
                            reserved_cost = quote
                            if deadline is not None:
                                deadline += time.monotonic() - budget_started
                        if use_batch_route:
                            if pre_cached is not None:
                                batch_cache_key = pre_cached.key
                                cached_entry = pre_cached
                            else:
                                batch_params = {
                                    k: payload.get(k)
                                    for k in (
                                        "max_tokens",
                                        "temperature",
                                        "reasoning",
                                        "thinking",
                                        "reasoning_effort",
                                        "response_format",
                                        "provider",
                                    )
                                    if k in payload
                                }
                                batch_cache_key = deferred.request_key(
                                    provider=provider_name,
                                    model=effective_model_name,
                                    messages=payload.get("messages"),
                                    schema=response_model.model_json_schema(),
                                    params=batch_params,
                                )
                                cached_entry = deferred.get(batch_cache_key)
                                if cached_entry is None and current_job_id():
                                    found = deferred.find_for_job(current_job_id(), messages)
                                    if found is not None:
                                        cached_entry = found
                                        batch_cache_key = found.key
                            if cached_entry is not None and cached_entry.state == "done" and cached_entry.response is not None:
                                norm = NormalizedResponse.model_validate(cached_entry.response)
                                raw_content = fix_mojibake(norm.content)
                                reasoning_content = fix_mojibake(norm.reasoning or "")
                                final_usage = norm.usage
                                finish_reason = norm.finish_reason
                                req_id = norm.request_id
                                if norm.resolved_model:
                                    resolved_model = norm.resolved_model
                                    monitor.set_resolved_model(resolved_model)
                                served_from_batch_cache = True
                            elif cached_entry is not None and cached_entry.state == "error":
                                err_msg = cached_entry.error or "Errore batch del provider"
                                deferred.consume_error(batch_cache_key)
                                raise classify_failure(
                                    raw_response=err_msg,
                                    provider=provider_name,
                                    model=effective_model_name,
                                )
                            else:
                                if cached_entry is None:
                                    deferred.put_pending(
                                        batch_cache_key,
                                        job_id=current_job_id(),
                                        lesson_path=lesson_dir,
                                        provider=provider_name,
                                        model=effective_model_name,
                                        credential_ref=credential_ref,
                                        base_url=base_url,
                                        request=payload,
                                    )
                                if spend_limit is not None:
                                    spend_limit.quote_pending(batch_cache_key, estimate_request(
                                        provider_name, effective_model_name, payload,
                                        self._resolve_custom_pricing(route, provider_name, effective_model_name),
                                        output_tokens=max(1, max_output_chars // 4),
                                    ))
                                raise DeferredCall(
                                    key=batch_cache_key,
                                    provider=provider_name,
                                    model=effective_model_name,
                                    job_id=current_job_id(),
                                )
                        elif effective_stream:
                            post_kwargs = {
                                "headers": headers,
                                "json": payload,
                                "timeout": stream_req_timeout,
                                "stream": True,
                            }
                            try:
                                response = requests.post(endpoint, **post_kwargs)
                            except TypeError as te:
                                if "unexpected keyword argument 'stream'" in str(te):
                                    del post_kwargs["stream"]
                                    response = requests.post(endpoint, **post_kwargs)
                                else:
                                    raise

                            if hasattr(response, "status_code"):
                                http_status = response.status_code

                            if hasattr(response, "encoding"):
                                response.encoding = "utf-8"

                            # Annullamento della run: chiude lo stream subito, senza aspettare
                            # la fine della risposta (la lettura si interrompe con un errore di rete).
                            _close_on_cancel(response)

                            if response.status_code != 200:
                                try:
                                    content_str = response.content.decode("utf-8", errors="replace") if hasattr(response, "content") else response.text
                                except Exception:
                                    content_str = str(getattr(response, "text", ""))
                                classified_err = classify_failure(
                                    http_status=response.status_code,
                                    raw_response=content_str,
                                    provider=provider_name,
                                    model=model_name,
                                    headers=getattr(response, "headers", None)
                                )
                                raise classified_err

                            monitor.set_step(3, "Streaming response", status="streaming")
                            content_parts: List[str] = []
                            reasoning_parts: List[str] = []
                            streamed_any_chunk = False
                            t_last_progress = time.monotonic()

                            if hasattr(response, "iter_lines") and callable(response.iter_lines):
                                for line_raw in response.iter_lines(decode_unicode=False):
                                    now_mono = time.monotonic()
                                    if deadline is not None and now_mono >= deadline:
                                        try:
                                            response.close()
                                        except Exception:
                                            pass
                                        elapsed_att = time.time() - t_attempt_start
                                        raise TimeoutFailure(
                                            f"Deadline wall-clock superata durante lo streaming "
                                            f"({elapsed_att:.2f}s > {timeout_seconds}s)",
                                            provider=provider_name,
                                            model=model_name
                                        )

                                    if now_mono - t_last_progress > effective_idle_read_timeout:
                                        try:
                                            response.close()
                                        except Exception:
                                            pass
                                        raise TimeoutFailure(
                                            f"Nessun contenuto o reasoning reale ricevuto da oltre {effective_idle_read_timeout:.0f}s, "
                                            f"nonostante il socket resti attivo (probabili keep-alive silenziosi del provider). "
                                            f"Streaming interrotto precauzionalmente.",
                                            provider=provider_name,
                                            model=model_name
                                        )

                                    if not line_raw:
                                        continue
                                    if isinstance(line_raw, bytes):
                                        line = line_raw.decode("utf-8", errors="replace")
                                    else:
                                        line = str(line_raw)

                                    chunk = provider.parse_stream_line(line)
                                    if chunk is None:
                                        continue

                                    now_t = time.time()
                                    if t_first_chunk is None and (chunk.content_delta or chunk.reasoning_delta):
                                        t_first_chunk = now_t
                                    t_last_chunk = now_t

                                    streamed_any_chunk = True
                                    if chunk.request_id and not req_id:
                                        req_id = chunk.request_id
                                    if chunk.resolved_model:
                                        resolved_model = chunk.resolved_model
                                        monitor.set_resolved_model(resolved_model)
                                    if chunk.content_delta:
                                        content_parts.append(chunk.content_delta)
                                    if chunk.reasoning_delta:
                                        reasoning_parts.append(chunk.reasoning_delta)
                                    if chunk.content_delta or chunk.reasoning_delta:
                                        t_last_progress = now_mono
                                    if chunk.finish_reason:
                                        finish_reason = chunk.finish_reason

                                    # ------------------------------------------------------------------
                                    # OUTPUT EXPLOSION GUARD (Sezione 23 & Revisione Specifica)
                                    # ------------------------------------------------------------------
                                    accumulated_content_chars = sum(len(p) for p in content_parts)
                                    if max_output_chars and accumulated_content_chars > max_output_chars:
                                        try:
                                            response.close()
                                        except Exception:
                                            pass
                                        raise OutputLimitFailure(
                                            f"Output explosion guard attivata: ricevuti {accumulated_content_chars} caratteri, "
                                            f"superando il limite rigido di {max_output_chars} caratteri configurato per '{job_name}'.",
                                            provider=provider_name,
                                            model=model_name
                                        )

                                    # Rilevamento immediato blocco safety in streaming
                                    if finish_reason in ("content_filter", "safety", "blocked"):
                                        try:
                                            response.close()
                                        except Exception:
                                            pass
                                        raise SafetyFailure(
                                            f"Blocco safety/content_filter durante lo streaming dal provider '{provider_name}'",
                                            finish_reason=finish_reason,
                                            provider=provider_name,
                                            model=model_name
                                        )

                                    if chunk.usage:
                                        final_usage = chunk.usage
                                        cached_t = cached_prompt_tokens(final_usage)
                                        in_t, out_t, reas_t, _, reas_incl = extract_usage_tokens(final_usage)
                                        cost_est = _extract_real_cost(
                                            final_usage,
                                            provider_name=provider_name,
                                            served_from_batch_cache=served_from_batch_cache,
                                        )
                                        if cost_est is None:
                                            cost_est = calculate_cost(
                                                provider=provider_name,
                                                model=model_name,
                                                input_tokens=in_t,
                                                output_tokens=out_t,
                                                reasoning_tokens=reas_t,
                                                cached_input_tokens=cached_t,
                                                custom_pricing=self._resolve_custom_pricing(route, provider_name, model_name),
                                                reasoning_included_in_output=reas_incl,
                                            )
                                        monitor.on_usage(final_usage, cost_est)

                                    monitor.on_chunk(chunk.content_delta, chunk.reasoning_delta)

                                    if deadline is not None and time.monotonic() >= deadline:
                                        try:
                                            response.close()
                                        except Exception:
                                            pass
                                        elapsed_att = time.time() - t_attempt_start
                                        raise TimeoutFailure(
                                            f"Deadline wall-clock superata durante lo streaming "
                                            f"({elapsed_att:.2f}s > {timeout_seconds}s)",
                                            provider=provider_name,
                                            model=model_name
                                        )

                            # Fallback per risposte non in streaming o mock in memoria
                            if not streamed_any_chunk and hasattr(response, "json"):
                                try:
                                    res_json = response.json()
                                    if res_json and "choices" in res_json:
                                        norm = provider.normalize_response(res_json, model_name=model_name)
                                        content_parts.append(norm.content)
                                        if norm.reasoning:
                                            reasoning_parts.append(norm.reasoning)
                                        final_usage = norm.usage
                                        finish_reason = norm.finish_reason
                                        req_id = norm.request_id
                                        if norm.resolved_model:
                                            resolved_model = norm.resolved_model
                                            monitor.set_resolved_model(resolved_model)
                                except Exception:
                                    pass

                            raw_content = "".join(content_parts)
                            reasoning_content = "".join(reasoning_parts)

                        else:
                            # Chiamata non-streaming standard
                            post_kwargs = {
                                "headers": headers,
                                "json": payload,
                                "timeout": req_timeout,
                            }
                            response = requests.post(endpoint, **post_kwargs)

                            if hasattr(response, "status_code"):
                                http_status = response.status_code

                            if hasattr(response, "encoding"):
                                response.encoding = "utf-8"

                            if hasattr(response, "status_code") and response.status_code != 200:
                                try:
                                    content_str = response.content.decode("utf-8", errors="replace") if hasattr(response, "content") else response.text
                                except Exception:
                                    content_str = str(getattr(response, "text", ""))
                                classified_err = classify_failure(
                                    http_status=response.status_code,
                                    raw_response=content_str,
                                    provider=provider_name,
                                    model=model_name,
                                    headers=getattr(response, "headers", None)
                                )
                                raise classified_err

                            try:
                                content_str = response.content.decode("utf-8", errors="replace") if hasattr(response, "content") else response.text
                                res_json = json.loads(content_str)
                            except Exception:
                                res_json = response.json()

                            norm = provider.normalize_response(res_json, model_name=model_name)
                            raw_content = fix_mojibake(norm.content)
                            reasoning_content = fix_mojibake(norm.reasoning or "")
                            final_usage = norm.usage
                            finish_reason = norm.finish_reason
                            req_id = norm.request_id
                            if norm.resolved_model:
                                resolved_model = norm.resolved_model
                                monitor.set_resolved_model(resolved_model)

                        # Output explosion check per risposta intera
                        if max_output_chars and len(raw_content) > max_output_chars:
                            raise OutputLimitFailure(
                                f"Output explosion guard attivata: ricevuti {len(raw_content)} caratteri "
                                f"(massimo consentito: {max_output_chars})",
                                provider=provider_name,
                                model=model_name
                            )

                        # Verifica deadline post ricezione
                        if deadline is not None and time.monotonic() >= deadline:
                            elapsed_att = time.time() - t_attempt_start
                            raise TimeoutFailure(
                                f"Deadline wall-clock superata prima della validazione "
                                f"({elapsed_att:.2f}s > {timeout_seconds}s)",
                                provider=provider_name,
                                model=model_name
                            )

                        # Controllo safety finish reason
                        if finish_reason in ("content_filter", "safety", "blocked"):
                            raise SafetyFailure(
                                f"Blocco safety/content_filter rilevato dal provider '{provider_name}'",
                                finish_reason=finish_reason,
                                provider=provider_name,
                                model=model_name
                            )

                        monitor.set_step(4, "Validating response", status="validating")

                        # Diagnostica content vuoto
                        if not raw_content.strip():
                            has_reasoning = bool((reasoning_content or "").strip())
                            diag = (
                                f"[Tentativo {repair_turn + 1}/{max_retries + 1}] Content vuoto ricevuto dal modello. "
                                f"finish_reason='{finish_reason}', reasoning_length={len(reasoning_content or '')}, "
                                f"reasoning_present={has_reasoning}"
                            )
                            if finish_reason == "length":
                                detail = (
                                    f"Il modello ha esaurito il budget token durante la fase di reasoning "
                                    f"({len(reasoning_content or '')} caratteri generati) prima di emettere il JSON finale. "
                                    f"(finish_reason='length')"
                                )
                            else:
                                detail = f"Il modello ha restituito content vuoto con finish_reason='{finish_reason}'."

                            err = SchemaFailure(
                                f"{detail} Diagnostica: {diag}",
                                provider=provider_name,
                                model=model_name,
                                http_status=http_status
                            )
                            if repair_turn < max_retries:
                                repair_retried = True
                                time.sleep(1.0)
                                if finish_reason == "length" and provider_name == "openrouter" and payload.get("reasoning"):
                                    # Ripetere con lo stesso budget ripete l'esaurimento: il ragionamento
                                    # del nuovo tentativo si ferma a metà dei token disponibili.
                                    budget = int(payload.get("max_tokens") or route.max_tokens or 8192)
                                    payload["reasoning"] = {"max_tokens": max(1024, budget // 2)}
                                payload["messages"].append({
                                    "role": "assistant",
                                    "content": ""
                                })
                                payload["messages"].append({
                                    "role": "user",
                                    "content": (
                                        f"La risposta precedente era vuota. DEVI restituire un oggetto JSON conforme "
                                        f"al seguente schema:\n{json_schema_str}"
                                    )
                                })
                                continue
                            else:
                                raise err

                        # Pulizia markdown fences
                        clean_content = raw_content.strip()
                        if clean_content.startswith("```"):
                            clean_content = re.sub(r"^\s*```(?:json)?\s*", "", clean_content, flags=re.IGNORECASE)
                            clean_content = re.sub(r"\s*```\s*$", "", clean_content).strip()

                        if not (clean_content.startswith("{") or clean_content.startswith("[")):
                            json_match = re.search(r"(\{.*\})", clean_content, re.DOTALL)
                            if json_match:
                                clean_content = json_match.group(1).strip()

                        try:
                            parsed_data = json.loads(clean_content)
                        except json.JSONDecodeError as jde:
                            raise SchemaFailure(
                                f"JSON non valido in 'content': {jde}. Primi 150 caratteri: {clean_content[:150]}",
                                provider=provider_name,
                                model=model_name
                            )

                        parsed_data = sanitize_llm_output(parsed_data)

                        try:
                            validated_obj = response_model.model_validate(parsed_data)
                        except Exception as ve:
                            raise SchemaFailure(
                                f"Validazione schema Pydantic fallita: {ve}",
                                provider=provider_name,
                                model=model_name
                            )

                        elapsed_att = time.time() - t_attempt_start
                        if (
                            min_elapsed_seconds is not None
                            and elapsed_att < min_elapsed_seconds
                            and _is_openrouter_free_tier(provider_name, model_name)
                        ):
                            raise SuspiciousFastResponseFailure(
                                f"Risposta ricevuta in soli {elapsed_att:.2f}s da un modello free-tier ('{model_name}') "
                                f"per il job '{job_name}' (soglia minima: {min_elapsed_seconds}s). "
                                f"Probabile risposta a basso sforzo senza reasoning effettivo, scartata precauzionalmente.",
                                provider=provider_name,
                                model=model_name
                            )

                        if deadline is not None and time.monotonic() >= deadline:
                            elapsed_att = time.time() - t_attempt_start
                            raise TimeoutFailure(
                                f"Deadline wall-clock superata dopo la validazione "
                                f"({elapsed_att:.2f}s > {timeout_seconds}s)",
                                provider=provider_name,
                                model=model_name
                            )

                        # SUCCESSO PIENO!
                        t_attempt_end = time.time()
                        elapsed_att = t_attempt_end - t_attempt_start

                        cached_t = cached_prompt_tokens(final_usage)
                        in_t, out_t, reas_t, tot_t, reas_incl = extract_usage_tokens(final_usage)

                        cost_est = _extract_real_cost(
                            final_usage,
                            provider_name=provider_name,
                            served_from_batch_cache=served_from_batch_cache,
                        )
                        if cost_est is None:
                            pricing_cfg = (
                                self.config.pricing
                                if pre_cached is not None
                                else self._resolve_custom_pricing(route, provider_name, effective_model_name)
                            )
                            cost_est = calculate_cost(
                                provider=provider_name,
                                model=effective_model_name,
                                input_tokens=in_t,
                                output_tokens=out_t,
                                reasoning_tokens=reas_t,
                                cached_input_tokens=cached_t,
                                custom_pricing=pricing_cfg,
                                reasoning_included_in_output=reas_incl,
                            )

                        ttft = round(t_first_chunk - t_attempt_start, 4) if t_first_chunk else None
                        stream_dur = round(t_attempt_end - (t_first_chunk or t_attempt_start), 4) if effective_stream else None
                        last_chk_iso = datetime.datetime.fromtimestamp(t_last_chunk).isoformat() if t_last_chunk else None

                        telemetry_rec = LLMTelemetryRecord(
                            request_id=req_id or f"req_{int(time.time() * 1000)}",
                            execution_id=execution_id,
                            job=job_name,
                            unit_id=unit_id,
                            provider=provider_name,
                            model=effective_model_name,
                            resolved_model=resolved_model,
                            route_id=route_id,
                            route_role=current_exec_route.route_role,
                            credential_ref=credential_ref,
                            attempt=call_attempt,
                            parent_attempt=parent_attempt,
                            started_at=datetime.datetime.fromtimestamp(t_attempt_start).isoformat(),
                            ended_at=datetime.datetime.fromtimestamp(t_attempt_end).isoformat(),
                            elapsed_seconds=round(elapsed_att, 4),
                            timeout_seconds_configured=timeout_seconds,
                            retry_count=route_timeout_attempt - 1,
                            fallback_reason=current_fallback_reason,
                            input_tokens=in_t,
                            cached_input_tokens=cached_t,
                            reasoning_tokens=reas_t,
                            output_tokens=out_t,
                            total_tokens=tot_t,
                            output_chars=len(raw_content),
                            time_to_first_token=ttft,
                            stream_duration=stream_dur,
                            last_chunk_at=last_chk_iso,
                            latency_ms=round(elapsed_att * 1000.0, 2),
                            finish_reason=finish_reason,
                            status="success",
                            error_class="success",
                            http_status=http_status or 200,
                            estimated_cost=cost_est,
                            streaming=effective_stream
                        )
                        current_telemetry().add(telemetry_rec)

                        if lesson_dir:
                            reas_full_text = "".join(reasoning_parts) if ('reasoning_parts' in locals() and reasoning_parts) else (reasoning_content if ('reasoning_content' in locals() and reasoning_content) else None)
                            debug_entry = {
                                "timestamp": datetime.datetime.fromtimestamp(t_attempt_end).isoformat(),
                                "execution_id": execution_id,
                                "job": job_name,
                                "unit_id": unit_id,
                                "provider": provider_name,
                                "model": effective_model_name,
                                "resolved_model": resolved_model,
                                "route_id": route_id,
                                "route_role": current_exec_route.route_role,
                                "credential_ref": credential_ref,
                                "attempt": call_attempt,
                                "status": "success",
                                "elapsed_seconds": round(elapsed_att, 4),
                                "input_tokens": in_t,
                                "cached_input_tokens": cached_t,
                                "output_tokens": out_t,
                                "reasoning_tokens": reas_t,
                                "estimated_cost": cost_est,
                                **({"request_id": f"batch:{batch_cache_key}"}
                                   if spend_limit is not None and served_from_batch_cache else {}),
                                "finish_reason": finish_reason,
                                "reasoning_text": reas_full_text,
                                "content_text": raw_content
                            }
                            _append_debug_log(lesson_dir, debug_entry)

                        if final_usage:
                            monitor.on_usage(final_usage, cost_est)
                        monitor.finish(success=True)

                        used_dedicated_fallback = (
                            current_fallback_reason is not None
                            and not current_fallback_reason.endswith("_alternative_configured")
                        )
                        self.router.record_success(job_name, used_fallback=used_dedicated_fallback)

                        self.last_usage = dict(final_usage) if final_usage else None
                        self.last_context_model = {"provider": provider_name, "model": resolved_model or effective_model_name}
                        self.last_max_tokens = route.max_tokens
                        return validated_obj

                    except (RunCancelled, KeyboardInterrupt, DeferredCall, SpendLimitReached):
                        if 'response' in locals() and hasattr(response, "close"):
                            try:
                                response.close()
                            except Exception:
                                pass
                        raise
                    except Exception as e:
                        if _cancel_requested():
                            raise RunCancelled("Esecuzione annullata") from e
                        if served_from_batch_cache and batch_cache_key:
                            deferred.delete_key(batch_cache_key)
                        attempt_exception = e
                        if 'content_parts' in locals() and content_parts and not raw_content:
                            raw_content = "".join(content_parts)

                        # Solo anomalie di schema/validazione JSON o risposte sintatticamente corrotte possono tentare il repair turn
                        is_infra_error = isinstance(e, (
                            TimeoutFailure,
                            RateLimitFailure,
                            SafetyFailure,
                            AuthenticationFailure,
                            OutputLimitFailure,
                            ProviderServerFailure,
                            NetworkFailure,
                            ReasoningRequiredFailure,
                            SuspiciousFastResponseFailure,
                            requests.exceptions.RequestException
                        )) or "timeout" in type(e).__name__.lower()

                        if not is_infra_error and not served_from_batch_cache and repair_turn < max_retries:
                            repair_retried = True
                            time.sleep(1.0)
                            payload["messages"].append({
                                "role": "assistant",
                                "content": raw_content if raw_content else ""
                            })
                            payload["messages"].append({
                                "role": "user",
                                "content": (
                                    f"La risposta fornita ha generato il seguente errore: {e}.\n"
                                    f"DEVI correggere l'errore e restituire ESCLUSIVAMENTE l'oggetto JSON valido "
                                    f"conforme a questo JSON Schema:\n{json_schema_str}\n"
                                    f"Nessun testo o commento aggiuntivo prima o dopo il JSON."
                                )
                            })
                            continue
                        else:
                            break
                    finally:
                        if spend_limit is not None and (reserved_cost is not None or served_from_batch_cache):
                            try:
                                if cost_est is None and final_usage:
                                    in_t, out_t, reas_t, _, reas_incl = extract_usage_tokens(final_usage)
                                    cost_est = _extract_real_cost(
                                        final_usage, provider_name=provider_name,
                                        served_from_batch_cache=served_from_batch_cache,
                                    )
                                    if cost_est is None:
                                        cost_est = calculate_cost(
                                            provider_name, resolved_model or effective_model_name, in_t, out_t,
                                            reasoning_tokens=reas_t, cached_input_tokens=cached_prompt_tokens(final_usage),
                                            custom_pricing=self._resolve_custom_pricing(route, provider_name, effective_model_name),
                                            reasoning_included_in_output=reas_incl,
                                        )
                                if reserved_cost is not None and repair_retried:
                                    _append_debug_log(lesson_dir, {
                                        "timestamp": datetime.datetime.now().isoformat(),
                                        "execution_id": execution_id,
                                        "job": job_name,
                                        "unit_id": unit_id,
                                        "provider": provider_name,
                                        "model": effective_model_name,
                                        "attempt": call_attempt,
                                        "status": "error",
                                        "estimated_cost": cost_est,
                                    })
                            finally:
                                # Una risposta con conteggi malformati non deve bloccare gli altri thread.
                                if reserved_cost is not None:
                                    spend_limit.settle(reserved_cost, cost_est)
                                else:
                                    spend_limit.consume_batch_result(lesson_dir, batch_cache_key, cost_est)

                # Anche una risposta rifiutata dal validatore ha consumato token.
                self.last_usage = dict(final_usage) if final_usage else None
                self.last_context_model = {"provider": provider_name, "model": resolved_model or model_name}
                self.last_max_tokens = route.max_tokens
                if final_usage:
                    cached_t = cached_prompt_tokens(final_usage)
                    in_t, out_t, reas_t, _, reas_incl = extract_usage_tokens(final_usage)
                    cost_est = _extract_real_cost(
                        final_usage,
                        provider_name=provider_name,
                        served_from_batch_cache=served_from_batch_cache,
                    )
                    if cost_est is None:
                        cost_est = calculate_cost(provider_name, resolved_model or model_name, in_t, out_t,
                            reasoning_tokens=reas_t, cached_input_tokens=cached_t,
                            custom_pricing=self._resolve_custom_pricing(route, provider_name, model_name),
                            reasoning_included_in_output=reas_incl)

                # Attempt fallita: classificazione formale
                t_attempt_end = time.time()
                elapsed_att = t_attempt_end - t_attempt_start
                classified_failure = classify_failure(
                    exception=attempt_exception,
                    http_status=http_status,
                    finish_reason=finish_reason,
                    raw_response=raw_content,
                    provider=provider_name,
                    model=model_name
                )
                if raw_content and not getattr(classified_failure, "response_excerpt", None):
                    classified_failure.response_excerpt = response_excerpt(raw_content)
                classified_failure.resolved_model = getattr(classified_failure, "resolved_model", None) or resolved_model
                classified_failure.unit_id = getattr(classified_failure, "unit_id", None) or unit_id
                if not classified_failure.model:
                    classified_failure.model = model_name
                last_failure = classified_failure

                err_status = "timeout" if isinstance(classified_failure, TimeoutFailure) else "error"

                # Tracciamento telemetrico del fallimento
                err_rec = LLMTelemetryRecord(
                    request_id=req_id or f"req_{int(time.time() * 1000)}",
                    execution_id=execution_id,
                    job=job_name,
                    unit_id=unit_id,
                    provider=provider_name,
                    model=model_name,
                    resolved_model=resolved_model,
                    route_id=route_id,
                    route_role=current_exec_route.route_role,
                    credential_ref=credential_ref,
                    attempt=call_attempt,
                    parent_attempt=parent_attempt,
                    started_at=datetime.datetime.fromtimestamp(t_attempt_start).isoformat(),
                    ended_at=datetime.datetime.fromtimestamp(t_attempt_end).isoformat(),
                    elapsed_seconds=round(elapsed_att, 4),
                    timeout_seconds_configured=timeout_seconds,
                    retry_count=route_timeout_attempt - 1,
                    output_chars=len(raw_content),
                    latency_ms=round(elapsed_att * 1000.0, 2),
                    finish_reason=finish_reason,
                    input_tokens=in_t,
                    cached_input_tokens=cached_t,
                    output_tokens=out_t,
                    reasoning_tokens=reas_t,
                    total_tokens=final_usage.get("total_tokens") if final_usage else None,
                    estimated_cost=cost_est,
                    status=err_status,
                    error_class=classified_failure.failure_class,
                    failure_class=classified_failure.failure_class,
                    http_status=http_status,
                    error_message=classified_failure.message,
                    streaming=use_stream,
                    fallback_reason=current_fallback_reason
                )
                current_telemetry().add(err_rec)

                if lesson_dir:
                    reas_full_text = "".join(reasoning_parts) if ('reasoning_parts' in locals() and reasoning_parts) else (reasoning_content if ('reasoning_content' in locals() and reasoning_content) else None)
                    err_debug_entry = {
                        "timestamp": datetime.datetime.fromtimestamp(t_attempt_end).isoformat(),
                        "execution_id": execution_id,
                        "job": job_name,
                        "unit_id": unit_id,
                        "provider": provider_name,
                        "model": model_name,
                        "resolved_model": resolved_model,
                        "route_id": route_id,
                        "route_role": current_exec_route.route_role,
                        "credential_ref": credential_ref,
                        "attempt": call_attempt,
                        "status": err_status,
                        "failure_class": classified_failure.failure_class,
                        "elapsed_seconds": round(elapsed_att, 4),
                        "cached_input_tokens": cached_t,
                        "input_tokens": in_t if ('in_t' in locals()) else None,
                        "output_tokens": out_t if ('out_t' in locals()) else None,
                        "reasoning_tokens": reas_t if ('reas_t' in locals()) else None,
                        "estimated_cost": cost_est if ('cost_est' in locals()) else None,
                        "finish_reason": finish_reason,
                        "error_message": classified_failure.message,
                        **({"request_id": f"batch:{batch_cache_key}"}
                           if spend_limit is not None and served_from_batch_cache else {}),
                        "reasoning_text": reas_full_text
                    }
                    _append_debug_log(lesson_dir, err_debug_entry)

                # Controllo Same-Route Retry (Timeout, Low-Effort, Output-Limit totalmente indipendenti)
                if isinstance(classified_failure, TimeoutFailure) and route_timeout_retries < max(0, route_max_timeout_retries):
                    route_timeout_retries += 1
                    call_attempt += 1
                    monitor.set_retry_reason("timeout")
                    monitor.log_timeout(elapsed_att, next_attempt=call_attempt)
                    backoff = min(30.0, effective_backoff_sec * (2 ** (route_timeout_retries - 1)))
                    time.sleep(backoff)
                    continue
                elif (
                    isinstance(classified_failure, NetworkFailure)
                    and network_retries < MAX_NETWORK_RETRIES
                ):
                    network_retries += 1
                    call_attempt += 1
                    monitor.set_retry_reason("network")
                    monitor.log_retry(reason="network_retry", elapsed=elapsed_att, next_attempt=call_attempt)
                    if _cancel_requested():
                        break
                    time.sleep(NETWORK_BACKOFF_SECONDS[min(network_retries, len(NETWORK_BACKOFF_SECONDS)) - 1])
                    continue
                elif (
                    isinstance(classified_failure, (ReasoningRequiredFailure, SuspiciousFastResponseFailure))
                    and low_effort_strikes < MAX_LOW_EFFORT_RETRIES
                ):
                    low_effort_strikes += 1
                    escalate_now = low_effort_strikes >= MAX_LOW_EFFORT_RETRIES and not force_thinking_override
                    if escalate_now:
                        force_thinking_override = True
                    call_attempt += 1
                    fail_label = "suspicious_fast_response" if isinstance(classified_failure, SuspiciousFastResponseFailure) else "reasoning_required"
                    reason_label = f"{fail_label}_escalation" if force_thinking_override else fail_label
                    monitor.set_retry_reason(fail_label)
                    monitor.log_retry(
                        reason=reason_label,
                        elapsed=elapsed_att,
                        next_attempt=call_attempt
                    )
                    time.sleep(1.5)
                    continue
                elif isinstance(classified_failure, SchemaFailure) and schema_retries < MAX_SCHEMA_RETRIES:
                    schema_retries += 1
                    schema_reminder = True
                    call_attempt += 1
                    monitor.set_retry_reason("schema_error")
                    monitor.log_retry(reason="schema_retry", elapsed=elapsed_att, next_attempt=call_attempt)
                    time.sleep(1.0)
                    continue
                elif isinstance(classified_failure, OutputLimitFailure) and output_limit_retries < MAX_OUTPUT_LIMIT_RETRIES:
                    output_limit_retries += 1
                    call_attempt += 1
                    monitor.set_retry_reason("output_limit")
                    monitor.log_retry(reason="output_limit_retry", elapsed=elapsed_att, next_attempt=call_attempt)
                    time.sleep(1.5)
                    continue
                else:
                    # Same-route retries esauriti o errore non soggetto a same-route retry
                    break

            # ----------------------------------------------------------------------
            # FAILOVER: Selezione della route successiva tramite il Routing Engine
            # ----------------------------------------------------------------------
            if route_attempt < max_global_attempts:
                next_exec_route = self.router.select_fallback_route(
                    job_name=job_name,
                    failure=last_failure,
                    visited_route_ids=visited_route_ids,
                    current_attempt=route_attempt,
                    execution_id=execution_id
                )
                if next_exec_route:
                    # Aggiorna telemetria precedente con metadata del fallback
                    if current_telemetry().get_last():
                        last_t = current_telemetry().get_last()
                        last_t.fallback_to_provider = next_exec_route.provider
                        last_t.fallback_to_model = next_exec_route.model
                        last_t.fallback_to_credential = next_exec_route.credential

                    parent_attempt = call_attempt
                    route_attempt += 1
                    call_attempt += 1
                    current_fallback_reason = next_exec_route.fallback_reason
                    current_exec_route = next_exec_route
                    continue

            # Se siamo qui, la catena di fallback è esaurita
            monitor.finish(success=False, error_msg=last_failure.message if last_failure else "Execution exhausted")
            if isinstance(last_failure, TimeoutFailure):
                raise LLMTimeoutError(f"Operazione LLM terminata per timeout dopo {call_attempt} tentativi: {last_failure.message}") from last_failure
            raise last_failure if last_failure else LLMError("Esecuzione LLM fallita: nessuna route residua disponibile.")

        raise LLMError(f"Catena di routing esaurita per il job '{job_name}' dopo {call_attempt - 1} tentativi senza successo: {last_failure}")


    def _generate_mock_response(self, job_name: str, prompt: str, response_model: Type[T]) -> T:

        """Generatore deterministico di risposte mock per test offline e fallback."""
        from rt.core.models import (
            Outline, OutlineMacro, OutlineUnit,
            Draft, DraftUnit,
            ScienceIssue,
            RecallQuestion,
        )

        model_name = response_model.__name__

        if model_name == "Outline":
            seg_matches = list(dict.fromkeys(re.findall(r"\[(seg_\d{6,})\]", prompt)))
            first_seg = seg_matches[0] if seg_matches else "seg_000001"
            last_seg = seg_matches[-1] if len(seg_matches) > 1 else first_seg

            outline_data = Outline(
                schema_version="1.0",
                lesson_title="Lezione Accademica Rielaborata",
                macro_sections=[
                    OutlineMacro(
                        id="1",
                        title="Introduzione e concetti fondamentali",
                        units=[
                            OutlineUnit(
                                id="1.1",
                                title="Panoramica generale e prima unità",
                                start_segment_id=first_seg,
                                end_segment_id=last_seg,
                                key_concepts=["Concetto chiave 1", "Concetto chiave 2"]
                            )
                        ]
                    )
                ]
            )
            return outline_data  # type: ignore

        elif model_name == "Draft":
            seg_matches = re.findall(r"seg_\d{6}", prompt)
            first_seg = seg_matches[0] if seg_matches else "seg_000001"
            last_seg = seg_matches[-1] if len(seg_matches) > 1 else first_seg

            draft_data = Draft(
                schema_version="1.0",
                units=[
                    DraftUnit(
                        unit_id="1.1",
                        title="Panoramica generale e prima unità",
                        start_segment_id=first_seg,
                        end_segment_id=last_seg,
                        source_segment_ids=seg_matches if seg_matches else [first_seg],
                        content="La trattazione scientifica si apre con l'analisi sistematica dei meccanismi biochimici fondamentali."
                    )
                ]
            )
            return draft_data  # type: ignore

        elif model_name == "DraftUnit":
            seg_matches = re.findall(r"seg_\d{6}", prompt)
            first_seg = seg_matches[0] if seg_matches else "seg_000001"
            last_seg = seg_matches[-1] if len(seg_matches) > 1 else first_seg

            u_match = re.search(r"ID:\s*([0-9.]+)", prompt)
            unit_id = u_match.group(1) if u_match else "1.1"

            unit_data = DraftUnit(
                unit_id=unit_id,
                title="Unità Didattica Rielaborata",
                start_segment_id=first_seg,
                end_segment_id=last_seg,
                source_segment_ids=seg_matches if seg_matches else [first_seg],
                content="La trattazione scientifica si apre con l'analisi sistematica dei meccanismi biochimici fondamentali."
            )
            return unit_data  # type: ignore

        elif model_name in ("ReviewFindingList", "ScienceIssueList") or "ScienceIssue" in model_name:
            from rt.core.models import ScienceType, ScienceSeverity
            class ScienceIssueList(BaseModel):
                issues: list[ScienceIssue] = []

            self._mock_issue_calls["review_science"] = self._mock_issue_calls.get("review_science", 0) + 1
            if self._mock_issue_calls["review_science"] > 1:
                return response_model(issues=[])  # type: ignore

            u_match = re.search(r"UNITÀ:\s*([0-9.]+)", prompt)
            unit_id = u_match.group(1) if u_match else "1.1"
            draft_match = re.search(r"TESTO RIELABORATO:\s*\n(.*?)(?:\n\n(?:---|Individua)|\Z)", prompt, re.DOTALL)
            draft_text = draft_match.group(1).strip() if draft_match else ""
            # Il revisore finto genera correzioni indipendenti: dieci issue sullo
            # stesso claim non sono tutte accettabili dopo la prima sostituzione.
            words = list(re.finditer(r"\S+", draft_text))
            claims = []
            if words:
                count = min(10, len(words))
                for index in range(count):
                    first = index * len(words) // count
                    last = (index + 1) * len(words) // count - 1
                    claims.append(draft_text[words[first].start():words[last].end()])

            seg_matches = re.findall(r"seg_\d{6}", prompt)
            if not seg_matches:
                seg_matches = ["seg_000001"]

            src_lines = []
            prompt_lines = prompt.splitlines()
            for idx, ln in enumerate(prompt_lines):
                marker_pos = ln.find("TRASCRIZIONE SORGENTE")
                if marker_pos != -1:
                    colon_pos = ln.rfind(":", marker_pos)
                    if colon_pos != -1 and not ln[colon_pos + 1:].strip():
                        src_lines = prompt_lines[idx + 1:]
                        break
            src_snippet = ""
            if src_lines:
                clean_lines = [re.sub(r"^\[seg_\d+\]\s*", "", l).strip() for l in src_lines if l.strip()]
                if clean_lines:
                    src_snippet = clean_lines[0]
            if not src_snippet:
                src_snippet = "[MOCK] Citazione sorgente docente"

            # Issue tutte di tipo ERR_CONCETTUALE con varietà di gravità e diplomatic_question opzionale (10 issue totali)
            sci_specs = [
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.HIGH, src_snippet, "Professore, intendeva confermare questo passaggio?"),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.MEDIUM, None, None),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.LOW, None, None),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.MEDIUM, src_snippet, "Professore, nel passaggio si riferiva al cofattore indicato?"),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.HIGH, None, None),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.MEDIUM, None, None),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.LOW, src_snippet, "Professore, si intendeva il valore di riferimento citato?"),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.LOW, None, None),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.HIGH, None, None),
                (ScienceType.ERR_CONCETTUALE, ScienceSeverity.MEDIUM, None, None),
            ]

            mock_issues = []
            for i, (sci_type, sev, quote, dq) in enumerate(sci_specs[:len(claims)], start=1):
                seg_id = seg_matches[(i - 1) % len(seg_matches)]
                mock_issues.append(
                    ScienceIssue(
                        id=f"sci_{i:06d}",
                        type=sci_type,
                        severity=sev,
                        unit_id=unit_id,
                        segment_id=seg_id,
                        claim=claims[i - 1],
                        source_quote=quote,
                        reason=f"[MOCK] Critica scientifica #{i} di tipo {sci_type.value}",
                        suggested_fix=f"[MOCK] Correzione #{i}",
                        diplomatic_question=dq,
                        status="pending"
                    )
                )
            if model_name == "ReviewFindingList":
                return response_model(issues=[{
                    "tipo": "concettuale", "gravita": {"high": "alta", "medium": "media", "low": "bassa"}[issue.severity.value],
                    "citazione": issue.claim, "motivazione": issue.reason, "sostituzione": issue.suggested_fix,
                } for issue in mock_issues])
            return ScienceIssueList(issues=mock_issues)  # type: ignore

        elif model_name == "SecondPassReviewResponse":
            return response_model(classificazione="errore_della_rielaborazione", prova="slide 3: testo discordante", nota=None)

        elif model_name == "RecallQuestion":
            from rt.core.models import RecallQuestionType

            u_match = re.search(r"UNIT[ÀA]:\s*([\w.]+)", prompt)
            unit_id = u_match.group(1) if u_match else "1.1"
            jn = job_name or ""

            if "quiz" in jn:
                qtype = RecallQuestionType.QUIZ
                options = ["[MOCK] Opzione A (corretta)", "[MOCK] Opzione B", "[MOCK] Opzione C", "[MOCK] Opzione D"]
                correct_index = 0
                pregenerated = "[MOCK] L'opzione A e' corretta perche'... Le altre tre sono sbagliate perche'..."
            elif "vasta" in jn:
                qtype = RecallQuestionType.VASTA
                options = None
                correct_index = None
                punti = ["Punto essenziale 1", "Punto essenziale 2", "Punto essenziale 3"]
                pregenerated = "[MOCK] Scaletta ideale: 1) Punto essenziale; 2) Punto essenziale; 3) Punto essenziale."
            else:
                qtype = RecallQuestionType.MIRATA
                options = None
                correct_index = None
                punti = None
                pregenerated = None

            return RecallQuestion(  # type: ignore
                id="recall_mock",
                type=qtype,
                unit_ids=[unit_id],
                question_text="[MOCK] Domanda generata automaticamente per test offline.",
                options=options,
                correct_index=correct_index,
                punti=punti,
                pregenerated_material=pregenerated,
            )

        elif model_name == "RecallEvalMirataResult":
            return response_model(  # type: ignore
                correttezza=75, completezza=70,
                commento="[MOCK] Risposta plausibile ma incompleta rispetto al riferimento.",
            )

        elif model_name == "RecallEvalVastaResult":
            return response_model(  # type: ignore
                commento="[MOCK] Risposta concettualmente corretta, ma non copre tutti i punti della scaletta ideale.",
            )

        elif model_name == "ImageDescription":
            from rt.llm.prompts import ImageDescription
            return ImageDescription(
                slide_title="[MOCK] Titolo Slide",
                ocr_text="[MOCK] Testo OCR estratto dalla slide",
                visual_elements=[{"type": "diagram", "description": "[MOCK] Diagramma di test"}],
                summary_keywords=["mock", "test", "slide"],
                alt_text="[MOCK] Immagine di test con diagramma e testo.",
            )  # type: ignore

        elif model_name == "LessonTopics":
            from rt.core.models import LessonTopics
            return LessonTopics(
                argomenti=[
                    "Introduzione e concetti fondamentali",
                    "Meccanismi patologici e adattamento",
                    "Implicazioni cliniche e conclusioni",
                ]
            )  # type: ignore

        elif model_name == "StudyNoteVerificaResponse":
            from rt.llm.prompts import StudyNoteVerificaResponse
            wrong = any(w in prompt.lower() for w in ("errat", "imprecis", "sbagliat", "wrong", "errore"))
            quote_match = re.search(r"TESTO SELEZIONATO:\s*\n(.*?)(?:\n\nRICHIESTA|\Z)", prompt, re.DOTALL)
            quote = quote_match.group(1).strip() if quote_match else ""
            if wrong:
                fix = f"{quote} [corretto]" if quote else "[MOCK] Correzione proposta"
                return StudyNoteVerificaResponse(
                    esito="errato",
                    spiegazione="[MOCK] Il passaggio selezionato contiene un errore concettuale.",
                    correzione=fix,
                )  # type: ignore
            return StudyNoteVerificaResponse(
                esito="corretto",
                spiegazione="[MOCK] Il passaggio selezionato è corretto nel contesto dell'unità.",
                correzione=None,
            )  # type: ignore

        elif model_name == "StudyNoteChiediResponse":
            from rt.llm.prompts import StudyNoteChiediResponse
            return StudyNoteChiediResponse(
                spiegazione="[MOCK] Spiegazione didattica del passaggio selezionato nel contesto dell'unità e della lezione.",
            )  # type: ignore

        elif model_name == "StudyChatReply":
            from rt.llm.prompts import StudyChatReply
            return StudyChatReply(
                text="[MOCK] Risposta dell'assistente di studio sulla lezione.",
            )  # type: ignore

        # Fallback generico per qualsiasi altro modello
        try:
            return response_model.model_validate({})
        except Exception as e:
            raise LLMError(f"Impossibile generare mock per il modello {model_name}: {e}")
