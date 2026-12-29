"""
rt.services.worker
Esecutore dei job della coda ('rt worker'). Il client LLM è sincrono: ogni job gira in un
thread normale con il proprio RunContext; un secondo thread rinnova il lease e controlla le
richieste di annullamento.

Un job si esegue tramite un handler registrato per il suo tipo (rt/services/job_handlers.py)
che riceve JobInfo e RunContext e restituisce un JobOutcome. Gli eventi del RunContext
diventano righe di job_events (JobEventReporter), così CLI e API seguono il progresso.
"""
import copy
import dataclasses
import logging
import os
import platform
import socket
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from rt.services.context import CancelToken, RunCancelled, RunContext
from rt.services.events import (
    Event,
    PhaseCompleted,
    PhaseFailed,
    PhaseProgress,
    PhaseStarted,
    ReviewUnitDone,
    ReviewUnitsQueued,
    ReviewUnitStarted,
)
from rt.services.jobs import DEFAULT_LEASE_SECONDS, DbJobQueue, JobInfo, JobState
from rt.storage import fs

logger = logging.getLogger(__name__)


@dataclass
class JobOutcome:
    state: JobState
    result: Dict[str, Any] = field(default_factory=dict)
    decision: Optional[Dict[str, Any]] = None
    error: Optional[str] = None
    lesson_path: Optional[str] = None
    progress: Optional[Dict[str, Any]] = None
    event_type: Optional[str] = None
    event_payload: Optional[Dict[str, Any]] = None


JobHandler = Callable[[JobInfo, RunContext], JobOutcome]
_HANDLERS: Dict[str, JobHandler] = {}


def mock_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    """'rt worker --mock': ogni job gira con l'LLM (e la STT delle risposte vocali) in mock,
    qualunque cosa chieda il client. Serve ai test end-to-end della SPA."""
    out = dict(payload or {})
    out["mock"] = True
    out["force_mock"] = True
    if isinstance(out.get("options"), dict):
        out["options"] = {**out["options"], "mock": True}
    return out


# Job lunghi di cui avvisare quando non riescono (le notifiche le registra chi avvia il worker:
# rt/services non conosce Telegram).
NOTIFY_FAILED_TYPES = frozenset({
    "run_pipeline", "run_phase", "ingest_audio", "ingest_sources", "ingest_notes",
    "update_lesson", "add_images", "review_unit", "review_part",
})
_JOB_NOTIFIERS: List[Any] = []


def register_job_notifier(notifier: Any) -> None:
    """notifier.job_waiting(lesson_dir, decision) e notifier.job_failed(lesson_dir, error).
    Un notifier dello stesso tipo già registrato viene sostituito."""
    _JOB_NOTIFIERS[:] = [n for n in _JOB_NOTIFIERS if type(n) is not type(notifier)] + [notifier]


def unregister_job_notifiers() -> None:
    _JOB_NOTIFIERS.clear()


def _notify_job_outcome(job: JobInfo, outcome: "JobOutcome") -> None:
    lesson_dir = outcome.lesson_path or job.lesson_path
    for notifier in list(_JOB_NOTIFIERS):
        try:
            if outcome.state == JobState.WAITING_FOR_DECISION and outcome.decision:
                notifier.job_waiting(lesson_dir, outcome.decision)
            elif outcome.state == JobState.FAILED and job.type in NOTIFY_FAILED_TYPES:
                notifier.job_failed(lesson_dir, outcome.error)
        except Exception:  # noqa: BLE001 - una notifica non cambia l'esito del job
            logger.warning("Notifica del job %s non inviata", job.id, exc_info=True)


def register_handler(job_type: str, handler: JobHandler) -> None:
    _HANDLERS[job_type] = handler


def registered_handlers() -> Dict[str, JobHandler]:
    import rt.services.job_handlers  # noqa: F401 - registra i tipi standard
    import rt.services.api_jobs  # noqa: F401 - tipi usati dall'API (fase E)
    return dict(_HANDLERS)


TRACK_LABELS: Dict[str, str] = {
    "transcription": "Trascrizione",
    "materials": "Foto e materiali",
    "outline": "Scaletta",
    "rewrite": "Rielaborazione",
    "review": "Revisione",
    "build": "Documento",
}

_PHASE_TRACKS: Dict[str, Tuple[str, ...]] = {
    "setup": ("transcription",),
    "prepare": ("transcription", "materials"),
    "outline": ("outline",),
    "rewrite": ("rewrite",),
    "review": ("review",),
    "build": ("build",),
}


class JobEventReporter:
    """Reporter che scrive ogni evento del motore in job_events e tiene aggiornato
    jobs.progress. Se nel frattempo è stato chiesto l'annullamento, ferma il job tramite il
    CancelToken (il motore lo controlla tra un'unità e l'altra). Un errore di scrittura non
    ferma il job (resta nei log)."""

    def __init__(self, queue: DbJobQueue, job_id: str, cancel_token: Optional[CancelToken] = None,
                 *, worker_id: Optional[str] = None, lease_seconds: int = DEFAULT_LEASE_SECONDS):
        self.queue = queue
        self.job_id = job_id
        self.worker_id = worker_id
        self.lease_seconds = lease_seconds
        self.cancel_token = cancel_token
        self._warned = False
        self._lock = threading.RLock()
        self._current_phase: Optional[str] = None
        self._tracks: Dict[str, Dict[str, Any]] = {}
        self._top_progress: Dict[str, Any] = {}
        self._review_pending = None
        self._review_running = None

    def _build_progress(self) -> Dict[str, Any]:
        out = dict(self._top_progress)
        if self._tracks:
            out["tracks"] = copy.deepcopy(self._tracks)
        return out

    def _ensure_track(self, track_id: str, label: Optional[str] = None) -> Dict[str, Any]:
        track = self._tracks.get(track_id)
        if track is None:
            track = {
                "label": label or TRACK_LABELS.get(track_id, track_id),
                "current": 0 if track_id in ("rewrite", "review") else None,
                "total": None,
                "message": "",
                "state": "running",
            }
            if track_id in ("rewrite", "review"):
                track["running_units"] = []
                track["done_units"] = []
            self._tracks[track_id] = track
        elif label:
            track["label"] = label
        return track

    def _compute_progress(self, event: Event) -> Optional[Dict[str, Any]]:
        if isinstance(event, (ReviewUnitsQueued, ReviewUnitDone, ReviewUnitStarted)):
            if self._current_phase is not None and self._current_phase != "review":
                return None
            self._review_pending = event.pending_units
            self._review_running = event.running_units
            self._top_progress = {
                "phase": "review",
                "pending_units": event.pending_units,
                "running_units": event.running_units,
            }
            if isinstance(event, (ReviewUnitDone, ReviewUnitStarted)):
                self._top_progress["unit_id"] = event.unit_id
            if isinstance(event, ReviewUnitDone):
                self._top_progress["issues"] = event.issues
            if "review" in self._tracks and self._tracks["review"].get("state") != "done":
                tr = self._tracks["review"]
                tr["running_units"] = list(event.running_units)
                if isinstance(event, ReviewUnitsQueued) and tr.get("total") is None:
                    tr["total"] = len(event.pending_units)
                if isinstance(event, ReviewUnitDone):
                    done = list(tr.get("done_units") or [])
                    if event.unit_id not in done:
                        done.append(event.unit_id)
                    tr["done_units"] = done
                    tr["current"] = len(done)
            return self._build_progress()

        if isinstance(event, PhaseStarted):
            self._current_phase = event.phase
            self._review_pending = None
            self._review_running = None
            self._top_progress = {"phase": event.phase, "step": event.step, "total_steps": event.total_steps}
            if event.phase in ("outline", "rewrite", "review", "build"):
                track: Dict[str, Any] = {
                    "label": TRACK_LABELS[event.phase],
                    "current": 0 if event.phase in ("rewrite", "review") else None,
                    "total": None,
                    "message": "",
                    "state": "running",
                }
                if event.phase in ("rewrite", "review"):
                    track["running_units"] = []
                    track["done_units"] = []
                self._tracks[event.phase] = track
            return self._build_progress()

        if isinstance(event, PhaseCompleted):
            for tid in _PHASE_TRACKS.get(event.phase, (event.phase,)):
                tr = self._tracks.get(tid)
                if tr is not None and tr.get("state") != "failed":
                    tr["state"] = "done"
                    if "running_units" in tr:
                        tr["running_units"] = []
                    if not event.partial and tr.get("total") is not None:
                        tr["current"] = tr["total"]
            if self._current_phase is None or event.phase == self._current_phase:
                self._top_progress = {
                    "phase": event.phase,
                    "completed": True,
                    "partial": event.partial,
                    "step": event.step,
                    "total_steps": event.total_steps,
                }
            return self._build_progress()

        if isinstance(event, PhaseFailed):
            changed = False
            for tid in _PHASE_TRACKS.get(event.phase, (event.phase,)):
                tr = self._tracks.get(tid)
                if tr is not None and tr.get("state") == "running":
                    tr["state"] = "failed"
                    if "running_units" in tr:
                        tr["running_units"] = []
                    if event.message:
                        tr["message"] = event.message
                    changed = True
            return self._build_progress() if (changed or self._tracks or self._top_progress) else None

        if isinstance(event, PhaseProgress):
            track_id = event.track
            if track_id is None and event.phase in ("outline", "rewrite", "review", "build"):
                track_id = event.phase
            existing_track = self._tracks.get(track_id) if track_id else None
            if existing_track is not None and existing_track.get("state") == "done":
                return None
            if self._current_phase is not None and event.phase != self._current_phase:
                return None

            if track_id:
                tr = self._ensure_track(track_id, event.track_label)
                if event.message:
                    tr["message"] = event.message
                if track_id == "rewrite":
                    running = list(tr.get("running_units") or [])
                    done = list(tr.get("done_units") or [])
                    if event.unit_id:
                        if event.unit_state == "done":
                            if event.unit_id in running:
                                running.remove(event.unit_id)
                            if event.unit_id not in done:
                                done.append(event.unit_id)
                        elif event.unit_state == "failed":
                            if event.unit_id in running:
                                running.remove(event.unit_id)
                        else:
                            if event.unit_id not in running and event.unit_id not in done:
                                running.append(event.unit_id)
                    tr["running_units"] = running
                    tr["done_units"] = done
                    if event.total is not None:
                        tr["total"] = event.total
                    if event.unit_id is not None or event.unit_state is not None:
                        tr["current"] = len(done)
                    elif event.current is not None:
                        tr["current"] = event.current
                else:
                    if event.total is not None:
                        tr["total"] = event.total
                    if event.current is not None:
                        tr["current"] = event.current
                if event.track_done:
                    tr["state"] = "done"

            top_phase = self._current_phase or event.phase
            if self._top_progress.get("phase") != top_phase:
                self._top_progress = {"phase": top_phase}
            else:
                self._top_progress.pop("completed", None)
                self._top_progress.pop("partial", None)
            if event.message:
                self._top_progress["message"] = event.message
            elif "message" not in self._top_progress:
                self._top_progress["message"] = ""

            if track_id == "rewrite":
                tr = self._tracks["rewrite"]
                self._top_progress["current"] = tr["current"]
                if tr["total"] is not None:
                    self._top_progress["total"] = tr["total"]
                self._top_progress["unit_id"] = event.unit_id
                self._top_progress["unit_title"] = event.unit_title
                self._top_progress["failed"] = event.failed
            else:
                if event.current is not None or event.total is not None:
                    if event.total is not None:
                        self._top_progress["total"] = event.total
                    if event.current is not None:
                        self._top_progress["current"] = event.current
                if event.unit_id is not None:
                    self._top_progress["unit_id"] = event.unit_id
                if event.unit_title is not None:
                    self._top_progress["unit_title"] = event.unit_title
                if event.failed is not None:
                    self._top_progress["failed"] = event.failed

            if event.phase == "review" and self._review_pending is not None:
                self._top_progress["pending_units"] = self._review_pending
                self._top_progress["running_units"] = self._review_running
            return self._build_progress()

        return None

    def emit(self, event: Event) -> None:
        with self._lock:
            progress = self._compute_progress(event)
            try:
                lesson_dir = getattr(event, "lesson_dir", None)
                if not lesson_dir and isinstance(event, PhaseCompleted) and event.phase == "setup":
                    lesson_dir = (event.result or {}).get("lesson_dir")
                cancel = self.queue.add_event(self.job_id, event.type, event.model_dump(mode="json"),
                                              progress=progress, worker_id=self.worker_id,
                                              lesson_path=str(lesson_dir) if lesson_dir else None,
                                              lease_seconds=self.lease_seconds)
                if cancel and self.cancel_token is not None:
                    self.cancel_token.cancel()
            except Exception as exc:
                if not self._warned:
                    self._warned = True
                    logger.warning("Evento del job %s non salvato: %s", self.job_id, exc)


def job_error_message(exc: BaseException) -> str:
    """Errore del job come lo legge l'utente: i messaggi già scritti per l'interfaccia (fase
    incompleta, errori di dominio dei servizi, errori del modello spiegati) senza il nome
    della classe Python."""
    from rt.llm.errors import LLMFailure, describe_llm_failure
    from rt.pipeline.unit_failures import PhaseIncomplete
    from rt.services.errors import ServiceError
    if isinstance(exc, ServiceError):
        return exc.message
    from rt.pipeline.source_update import UpdateInterrupted
    if isinstance(exc, (PhaseIncomplete, UpdateInterrupted)):
        return str(exc)
    if isinstance(exc, LLMFailure):
        where = f" (unità {exc.unit_id})" if exc.unit_id else ""
        text = describe_llm_failure(exc)
        from rt.llm.errors import NetworkFailure
        if isinstance(exc, NetworkFailure):
            return f"Rete{where}: {text}"
        return f"Errore del modello{where}: {text}"
    return f"{type(exc).__name__}: {exc}"


def _sanitize(message: str) -> str:
    try:
        from rt.llm.credentials import GLOBAL_CREDENTIALS
        return GLOBAL_CREDENTIALS.sanitize_secrets(message)
    except Exception:
        return message


CANCEL_POLL_SECONDS = 2.0
LESSON_BUSY_BACKOFF_SECONDS = 5.0


def idle_poll_interval(base: float, idle_seconds: float) -> float:
    """Attesa progressiva a coda vuota: base (1 s) -> 2 s (da 30 s) -> 5 s (oltre 60 s)."""
    if idle_seconds >= 60.0:
        return max(base, min(5.0, base * 5.0)) if base <= 5.0 else base
    if idle_seconds >= 30.0:
        return max(base, min(2.0, base * 2.0)) if base <= 2.0 else base
    return base


class _Heartbeat(threading.Thread):
    """Rinnova il lease ogni lease/3 secondi; su richiesta di annullamento o lease perso
    ferma il job tramite il CancelToken. L'annullamento si controlla più spesso (ogni
    CANCEL_POLL_SECONDS): dall'app deve fermare il job subito, anche a metà di una chiamata."""

    def __init__(self, queue: DbJobQueue, job_id: str, worker_id: str, lease_seconds: int, token: CancelToken):
        super().__init__(name=f"rt-heartbeat-{job_id[:8]}", daemon=True)
        self.queue, self.job_id, self.worker_id = queue, job_id, worker_id
        self.lease_seconds = lease_seconds
        self.token = token
        self.lease_lost = False
        self._stop_event = threading.Event()
        self.interval = max(0.05, lease_seconds / 3)

    def run(self) -> None:
        poll = min(self.interval, CANCEL_POLL_SECONDS)
        # Orologio di parete: il monotonic su macOS si ferma durante lo stop, e al risveglio il
        # lease scaduto va rinnovato subito, non dopo un altro intervallo.
        last_beat = time.time()
        while not self._stop_event.wait(poll):
            if abs(time.time() - last_beat) >= self.interval:
                last_beat = time.time()
                self.beat()
            elif not self.token.cancelled:
                self.poll_cancel()

    def poll_cancel(self) -> None:
        try:
            if self.queue.cancel_requested(self.job_id):
                self.token.cancel()
        except Exception as exc:  # DB occupato: ci pensa il prossimo controllo
            logger.debug("Controllo dell'annullamento non riuscito per il job %s: %s", self.job_id, exc)

    def beat(self) -> None:
        if self.lease_lost:
            return
        try:
            hb = self.queue.heartbeat(self.job_id, self.worker_id, self.lease_seconds)
        except Exception as exc:  # DB occupato: si riprova al giro successivo
            logger.warning("Rinnovo del lease non riuscito per il job %s: %s", self.job_id, exc)
            return
        if not hb.lease_kept:
            self.lease_lost = True
            self.stop()
            self.token.cancel()
            return
        if hb.cancel_requested:
            self.token.cancel()
        try:
            self.queue.beat_worker(self.worker_id, self.job_id)
        except Exception as exc:
            logger.debug("Aggiornamento presenza worker %s non riuscito: %s", self.worker_id, exc)

    def stop(self) -> None:
        self._stop_event.set()


class Worker:
    """Preleva ed esegue job. Un Worker esegue un job alla volta; 'rt worker --concurrency N'
    avvia N Worker in thread separati."""

    def __init__(self, queue: DbJobQueue, worker_id: Optional[str] = None,
                 job_types: Optional[Sequence[str]] = None, lease_seconds: int = DEFAULT_LEASE_SECONDS,
                 poll_interval: float = 1.0, handlers: Optional[Dict[str, JobHandler]] = None,
                 on_message: Optional[Callable[[str], None]] = None, mock: bool = False,
                 stt: Optional[str] = "auto", batch_poll_interval: float = 60.0):
        from rt.services.jobs import detect_stt_capability
        self.queue = queue
        self.mock = mock
        # RT4-G1: motore di trascrizione del worker (None = non prende i job che trascrivono)
        self.stt = detect_stt_capability(stt, mock=mock)
        self.handlers = dict(handlers) if handlers is not None else registered_handlers()
        self.job_types = list(job_types) if job_types else sorted(self.handlers)
        self.worker_id = worker_id or f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:6]}"
        self.lease_seconds = lease_seconds
        self.poll_interval = poll_interval
        self.batch_poll_interval = max(0.05, float(batch_poll_interval))
        self.on_message = on_message or (lambda msg: logger.info(msg))
        self._registered = False
        self._last_batch_poll = 0.0
        self._last_batch_cleanup = 0.0
        self._batch_backoff_until: Dict[str, float] = {}
        self._batch_backoff_strikes: Dict[str, int] = {}

    def register(self) -> None:
        if not self._registered:
            self.queue.register_worker(self.worker_id, socket.gethostname(), os.getpid(),
                                       platform.system().lower(), self.job_types, {"stt": self.stt})
            self._registered = True

    def run(self, once: bool = False, stop_event: Optional[threading.Event] = None,
            max_jobs: Optional[int] = None) -> int:
        """Ciclo del worker. once=True esegue al massimo un job e ritorna. Restituisce il
        numero di job eseguiti."""
        self.register()
        done = 0
        idle_since: Optional[float] = None
        try:
            while not (stop_event is not None and stop_event.is_set()):
                now_mono = time.monotonic()
                if now_mono - self._last_batch_poll >= self.batch_poll_interval:
                    self._last_batch_poll = now_mono
                    self.poll_provider_batches(now=now_mono)
                if now_mono - self._last_batch_cleanup >= 3600.0:
                    self._last_batch_cleanup = now_mono
                    try:
                        from rt.llm import deferred
                        deferred.cleanup(db=self.queue.db)
                    except Exception:
                        logger.debug("Pulizia cache batch non riuscita", exc_info=True)
                job = self.run_once()
                if job is not None:
                    done += 1
                    idle_since = None
                if once or (max_jobs is not None and done >= max_jobs):
                    break
                if job is None:
                    if idle_since is None:
                        idle_since = time.monotonic()
                    wait_seconds = idle_poll_interval(self.poll_interval, time.monotonic() - idle_since)
                    self.queue.beat_worker(self.worker_id)
                    if stop_event is not None:
                        stop_event.wait(wait_seconds)
                    else:
                        time.sleep(wait_seconds)
        finally:
            self.queue.stop_worker(self.worker_id)
        return done

    def poll_provider_batches(self, now: Optional[float] = None) -> int:
        """Controlla tutti i lotti batch aperti e rimette in coda i job completati o falliti."""
        from rt.llm import deferred
        from rt.llm.credentials import GLOBAL_CREDENTIALS
        from rt.llm.errors import RateLimitFailure
        from rt.llm.providers import get_provider

        now_mono = time.monotonic() if now is None else now
        resumed = 0
        try:
            resumed = self.queue.reconcile_provider_waits()
        except Exception:
            logger.warning("Recupero dei job in attesa del provider non riuscito", exc_info=True)
        try:
            batches = deferred.open_batches(db=self.queue.db)
        except Exception as exc:
            logger.warning("Lettura dei lotti batch aperti non riuscita: %s", exc)
            return resumed
        if batches:
            try:
                from rt.core.config import load_env_file
                load_env_file()
            except Exception:
                logger.debug("Ricaricamento segreti prima del polling batch non riuscito", exc_info=True)

        for batch in batches:
            batch_id = batch["batch_id"]
            if self._batch_backoff_until.get(batch_id, 0.0) > now_mono:
                continue
            provider_name = batch["provider"]
            cred_ref = batch.get("credential_ref")
            base_url = batch.get("base_url")
            try:
                provider = get_provider(provider_name)
                api_key = GLOBAL_CREDENTIALS.get_api_key(cred_ref) if cred_ref else None
                if not api_key:
                    default_cred = GLOBAL_CREDENTIALS.get_default_credential_for_provider(provider_name)
                    if default_cred:
                        api_key = GLOBAL_CREDENTIALS.get_api_key(default_cred)
                if not api_key:
                    logger.warning("API key mancante per controllare il lotto %s (%s)", batch_id, provider_name)
                    continue
                status, results = provider.poll_batch(batch_id, api_key=api_key, base_url=base_url)
            except RateLimitFailure as rl:
                strikes = self._batch_backoff_strikes.get(batch_id, 0) + 1
                self._batch_backoff_strikes[batch_id] = strikes
                delay = rl.retry_after if rl.retry_after and rl.retry_after > 0 else min(900.0, 60.0 * (2 ** (strikes - 1)))
                self._batch_backoff_until[batch_id] = now_mono + delay
                logger.warning("Rate limit (429) controllando il lotto %s: riprovo tra %.0fs", batch_id, delay)
                continue
            except Exception as exc:
                logger.warning("Errore controllando il lotto %s (%s): %s", batch_id, provider_name, exc)
                continue

            self._batch_backoff_until.pop(batch_id, None)
            self._batch_backoff_strikes.pop(batch_id, None)

            if status not in ("completed", "failed", "expired", "cancelled"):
                continue
            try:
                resumed += self.queue.settle_provider_batch(batch_id, status, results)
            except Exception:
                logger.warning("Registrazione dell'esito del lotto %s non riuscita", batch_id, exc_info=True)
                continue
            try:
                provider.cleanup_batch(batch_id, api_key=api_key, base_url=base_url)
            except Exception:
                logger.debug("Pulizia remota lotto %s non riuscita", batch_id, exc_info=True)
        return resumed

    def _submit_deferred_job(self, job: JobInfo, ctx: RunContext) -> JobOutcome:
        from rt.llm import deferred
        from rt.llm.credentials import GLOBAL_CREDENTIALS
        from rt.llm.errors import AuthenticationFailure
        from rt.llm.providers import get_provider
        from rt.llm.spend_limit import current_spend_limit

        pending = deferred.pending_for_job(job.id, db=self.queue.db)
        if not pending and not deferred.job_has_waiting_items(job.id, db=self.queue.db):
            raise RuntimeError("Fase differita senza richieste pendenti registrate.")

        lesson_dir = ctx.lesson_dir or job.lesson_path
        spend_limit = current_spend_limit(lesson_dir)
        if pending and spend_limit is not None:
            spend_limit.check_batch(lesson_dir, pending)

        grouped: Dict[tuple, list] = {}
        for entry in pending:
            group_key = (entry.provider, entry.model, entry.credential_ref or "", entry.base_url or "")
            grouped.setdefault(group_key, []).append(entry)

        batch_ids: List[str] = []
        providers_used: List[str] = []
        total_requests = len(pending)

        try:
            for (provider_name, model_name, cred_ref, base_url), entries in grouped.items():
                hb = self.queue.heartbeat(job.id, self.worker_id, self.lease_seconds)
                if not hb.lease_kept or hb.cancel_requested:
                    raise RunCancelled()
                ctx.check_cancelled()
                provider = get_provider(provider_name)
                api_key = GLOBAL_CREDENTIALS.get_api_key(cred_ref) if cred_ref else None
                if not api_key:
                    default_cred = GLOBAL_CREDENTIALS.get_default_credential_for_provider(provider_name)
                    if default_cred:
                        api_key = GLOBAL_CREDENTIALS.get_api_key(default_cred)
                if not api_key:
                    raise AuthenticationFailure(
                        f"API key mancante per inviare il lotto batch al provider '{provider_name}'.",
                        provider=provider_name,
                        model=model_name,
                    )
                reqs = [{"custom_id": e.key, "body": e.request} for e in entries]
                batch_id = provider.submit_batch(
                    reqs,
                    model=model_name,
                    api_key=api_key,
                    base_url=base_url or None,
                )
                marked = deferred.mark_submitted([e.key for e in entries], batch_id,
                                                 job_id=job.id, worker_id=self.worker_id, db=self.queue.db)
                if not marked:
                    # Durante l'invio il job può essere stato annullato o riassegnato.
                    if not deferred.batch_still_used_by_other_job(batch_id, db=self.queue.db):
                        orphan = dataclasses.replace(entries[0], batch_id=batch_id, state="submitted")
                        self.queue.cancel_provider_batches(job.id, [orphan])
                    raise RunCancelled()
                batch_ids.append(batch_id)
                if provider_name not in providers_used:
                    providers_used.append(provider_name)
        except RunCancelled:
            # Solo il proprietario può ripulire le richieste, nella chiusura del job.
            raise
        except Exception:
            deferred.delete_for_job(job.id, states=("pending",), db=self.queue.db, worker_id=self.worker_id)
            raise

        provider_label = ", ".join(providers_used) if providers_used else "provider"
        return JobOutcome(
            state=JobState.WAITING_FOR_PROVIDER,
            lesson_path=ctx.lesson_dir or job.lesson_path,
            progress={
                "phase": "batch",
                "message": "In attesa del provider (batch)",
                "requests": total_requests,
                "provider": provider_label,
            },
            event_type="job_waiting_provider",
            event_payload={
                "requests": total_requests,
                "provider": provider_label,
                "batches": batch_ids,
            },
        )

    def _run_handler(self, handler: JobHandler, job: JobInfo, ctx: RunContext) -> JobOutcome:
        from rt.llm.errors import DeferredCall, DeferredPhase, SpendLimitReached

        try:
            return handler(job, ctx)
        except SpendLimitReached:
            raise
        except (DeferredCall, DeferredPhase):
            try:
                return self._submit_deferred_job(job, ctx)
            except (RunCancelled, SpendLimitReached):
                raise
            except Exception as exc:
                if self.queue.cancel_requested(job.id):
                    raise RunCancelled() from exc
                logger.exception("Invio batch del job %s fallito", job.id)
                return JobOutcome(state=JobState.FAILED, error=_sanitize(job_error_message(exc)))

    def run_once(self) -> Optional[JobInfo]:
        """Prende ed esegue un job; None se la coda è vuota."""
        self.register()
        job = self.queue.claim(self.worker_id, self.job_types, self.lease_seconds,
                               can_transcribe=bool(self.stt))
        if job is None:
            return None
        self.execute(job)
        return self.queue.get(job.id)

    def execute(self, job: JobInfo) -> None:
        if self.mock:
            job = dataclasses.replace(job, payload=mock_payload(job.payload))
        handler = self.handlers.get(job.type)
        if handler is None:
            self.queue.finish(job.id, self.worker_id, JobState.FAILED, error=f"Tipo di job sconosciuto: {job.type}")
            return
        lock = None
        if job.type != "documents" and job.lesson_path and fs.isdir(job.lesson_path):
            from rt.core.process_lock import LessonBusy, lesson_work_lock
            lock = lesson_work_lock(job.lesson_path)
            try:
                lock.__enter__()
            except LessonBusy:
                self.queue.release(job.id, self.worker_id, reason="lesson_busy",
                                   not_before=time.time() + LESSON_BUSY_BACKOFF_SECONDS)
                return
        token = CancelToken()
        reporter = JobEventReporter(self.queue, job.id, token, worker_id=self.worker_id, lease_seconds=self.lease_seconds)
        ctx = RunContext(lesson_dir=job.lesson_path, reporter=reporter, cancel_token=token)
        heartbeat = _Heartbeat(self.queue, job.id, self.worker_id, self.lease_seconds, token)
        heartbeat.beat()  # un annullamento arrivato prima dell'avvio vale subito
        heartbeat.start()
        self.on_message(f"▶ job {job.id[:8]} {job.type}" + (f" · {os.path.basename(job.lesson_path)}" if job.lesson_path else ""))
        outcome: Optional[JobOutcome] = None
        deferred_until: Optional[float] = None
        try:
            try:
                from rt.core.config import load_env_file
                load_env_file()
            except Exception:
                logger.debug("Ricaricamento segreti prima del job %s non riuscito", job.id, exc_info=True)
            try:
                from rt.llm.deferred import use_batch_fallback, use_job_id
                from rt.llm.errors import SpendLimitReached
                from rt.llm.spend_limit import APPROVAL_KEY, DECISION_KIND, use_spend_limit
                from rt.services.events import DecisionRequired
                from rt.services.documents_service import DocumentsDeferred
                ctx.check_cancelled()
                if job.type in {'ingest_audio', 'ingest_sources', 'ingest_notes', 'run_pipeline'} and not job.lesson_path:
                    options = job.payload.get('options') or {}
                    if options.get('date') and options.get('materia') and options.get('dest_dir'):
                        from rt.services.lesson_conflicts import require_no_lesson_conflict
                        require_no_lesson_conflict(options['date'], options['materia'], options.get('ora'), options['dest_dir'])
                fallback_flag = bool((job.payload or {}).get("batch_fallback"))
                limit = pricing = None
                if job.type in ("run_pipeline", "run_phase") and job.payload.get(APPROVAL_KEY) is not True:
                    from rt.core.config import load_config
                    config = load_config()
                    limit, pricing = config.pipeline.lesson_spend_limit_usd, config.pricing
                with use_job_id(job.id), use_batch_fallback(fallback_flag), \
                        use_spend_limit(limit, self.queue.db, pricing, job.id) as spend_limit:
                    try:
                        outcome = self._run_handler(handler, job, ctx)
                    except SpendLimitReached:
                        decision = DecisionRequired(kind=DECISION_KIND, id=f"{DECISION_KIND}:{job.id}",
                                                    payload=spend_limit.decision_payload())
                        ctx.emit(decision)
                        outcome = JobOutcome(state=JobState.WAITING_FOR_DECISION, lesson_path=ctx.lesson_dir,
                                             decision=decision.model_dump(mode="json"))
            except DocumentsDeferred as exc:
                deferred_until = exc.not_before
            except RunCancelled:
                outcome = JobOutcome(state=JobState.CANCELLED)
            except Exception as exc:  # noqa: BLE001 - l'errore diventa lo stato del job
                logger.exception("Job %s fallito", job.id)
                from rt.services.errors import ServiceError
                from rt.services.lesson_conflicts import LessonConflict
                if isinstance(exc, (LessonConflict, ServiceError)) and getattr(exc, "code", None):
                    result = {"code": exc.code, "details": exc.details}
                else:
                    result = {}
                outcome = JobOutcome(state=JobState.FAILED, error=_sanitize(job_error_message(exc)), result=result)
            except BaseException:
                # Ctrl+C / arresto del worker: il job torna in coda e un altro worker lo
                # riprende dai checkpoint già salvati.
                heartbeat.stop()
                self.queue.release(job.id, self.worker_id, reason="worker_stopped")
                raise
        finally:
            heartbeat.stop()
            if lock is not None:
                lock.__exit__(None, None, None)
        if heartbeat.lease_lost:
            self.on_message(f"⚠️ job {job.id[:8]}: lease perso, il risultato non viene registrato")
            return
        if deferred_until is not None:
            self.queue.release(job.id, self.worker_id, reason="debounced", not_before=deferred_until)
            self.on_message(f"⏸ job {job.id[:8]} {job.type}: rimandato")
            return
        state = self.queue.finish(job.id, self.worker_id, outcome.state, result=outcome.result, error=outcome.error,
                                  decision=outcome.decision, lesson_path=outcome.lesson_path,
                                  progress=outcome.progress, event_type=outcome.event_type,
                                  event_payload=outcome.event_payload)
        if not state:
            self.on_message(f"⚠️ job {job.id[:8]}: lease perso, il risultato non viene registrato")
            return
        outcome.state = state
        from rt.llm.deferred import use_job_id
        with use_job_id(job.id):
            _notify_job_outcome(job, outcome)
        if job.type == "documents" and outcome.state == JobState.SUCCEEDED and job.lesson_path:
            from rt.services.documents_service import ensure_documents_queued
            ensure_documents_queued(job.lesson_path, self.queue)
        self.on_message(f"■ job {job.id[:8]} {outcome.state.value}" + (f": {outcome.error}" if outcome.error else ""))


def run_workers(queue_factory: Callable[[], DbJobQueue], concurrency: int = 1, **kwargs: Any) -> None:
    """Avvia concurrency Worker in thread e attende Ctrl+C. Con concurrency=1 il worker
    gira nel thread principale."""
    if concurrency <= 1:
        Worker(queue_factory(), **kwargs).run()
        return
    stop = threading.Event()
    threads = []
    for _ in range(concurrency):
        worker = Worker(queue_factory(), **kwargs)
        t = threading.Thread(target=worker.run, kwargs={"stop_event": stop}, name=f"rt-worker-{worker.worker_id}", daemon=True)
        t.start()
        threads.append(t)
    try:
        while any(t.is_alive() for t in threads):
            time.sleep(0.5)
    finally:
        stop.set()
        for t in threads:
            t.join(timeout=5)
