"""
rt.services.jobs
Coda di job persistente (fase D). La porta JobQueue è ciò che usano CLI, Telegram e API;
DbJobQueue la implementa sulle tabelle jobs/job_events del database di RT (niente Redis).

Ciclo di vita di un job:

    queued ──claim──▶ running ──▶ succeeded | failed | cancelled
       ▲                 │
       │                 ├──▶ waiting_for_decision ──resume──▶ queued
       └─lease scaduto───┘      (la decisione arriva da outline_service / review_service)
                                 └──close──▶ succeeded (decisione rimandata alla sua schermata)

Il worker prende un job con un lease (lease_until) e lo rinnova finché lavora; se muore, il
lease scade e il job torna in coda (fino a max_attempts prese). Mentre un job è 'running'
jobs.active_lesson vale il percorso della lezione ed è UNIQUE: due job mutanti sulla stessa
lezione non possono girare insieme, garantito dal DB.
"""
import json
import logging
import threading
import time
import uuid
from collections import Counter
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from enum import Enum
from typing import Any, Dict, Iterator, List, Literal, Optional, Protocol, Sequence, Tuple, Union

from sqlalchemy import func, or_, select, tuple_, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from rt.db.engine import Database
from rt.db.models import Job, JobEvent, Lesson, LlmDeferred, Worker, utcnow
from rt.db.repositories import normalize_lesson_path
from rt.db.session import joined_scope, read_scope, session_scope
from rt.services.document_edit_lease import DocumentBeingEdited, is_being_edited


logger = logging.getLogger(__name__)

_ENQUEUE_LOCK = threading.Lock()
_last_enqueue = [datetime.min]


def _enqueue_time():
    """created_at sempre crescente: su Windows l'orologio va a scatti di ~15 ms e due job
    accodati nello stesso scatto partirebbero in ordine casuale (l'id è un uuid)."""
    with _ENQUEUE_LOCK:
        now = max(utcnow(), _last_enqueue[0] + timedelta(microseconds=1))
        _last_enqueue[0] = now
        return now


def _epoch_utc(dt: datetime) -> float:
    return dt.replace(tzinfo=timezone.utc).timestamp() if dt.tzinfo is None else dt.timestamp()


def _blocked_by_editor(session, job_type, lesson_path, now=None):
    if job_type == "documents" or not lesson_path:
        return False
    lesson_id = session.scalar(select(Lesson.id).where(Lesson.path == lesson_path))
    return lesson_id is not None and is_being_edited(session, lesson_id, now)


class JobState(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    WAITING_FOR_DECISION = "waiting_for_decision"
    WAITING_FOR_PROVIDER = "waiting_for_provider"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


ACTIVE_STATES = frozenset({
    JobState.QUEUED.value,
    JobState.RUNNING.value,
    JobState.WAITING_FOR_DECISION.value,
    JobState.WAITING_FOR_PROVIDER.value,
})
TERMINAL_STATES = frozenset({JobState.SUCCEEDED.value, JobState.FAILED.value, JobState.CANCELLED.value})

# Job in attesa che si possono chiudere (close_waiting): la decisione ha una sua schermata.
CLOSE_MESSAGES = {
    "science_issue": "Chiuso: le segnalazioni restano da valutare nel pannello Verifica",
    "outline_approval": "Chiuso: la scaletta resta da approvare nella schermata Scaletta",
}

DEFAULT_LEASE_SECONDS = 60
DEFAULT_MAX_ATTEMPTS = 3
WORKER_ALIVE_SECONDS = 90

# Job del ripasso che scrivono solo il banco delle domande sotto recall_bank_lock:
# non impostano active_lesson e non vengono saltati per busy in claim().
SHARED_LESSON_JOB_TYPES = frozenset({
    "recall_refill",
    "recall_evaluate",
    "recall_comment",
    "recall_regenerate",
    "recall_vasta_split",
})


class JobError(RuntimeError):
    """Operazione non valida sulla coda (job inesistente, stato incompatibile)."""


class JobAlreadyRetried(JobError):
    """Il job fallito è già stato ripreso: job_id è il nuovo tentativo."""

    def __init__(self, job_id: str):
        super().__init__("Questo job è già stato ripreso.")
        self.job_id = job_id


class LessonHasActiveJob(JobError):
    """Sulla lezione c'è già un job attivo (job_id)."""

    def __init__(self, job_id: str):
        super().__init__("Un altro job è in corso su questa lezione: riprova quando ha finito.")
        self.job_id = job_id


@dataclass
class JobInfo:
    id: str
    type: str
    state: str
    lesson_path: Optional[str]
    payload: Dict[str, Any]
    result: Optional[Dict[str, Any]] = None
    error: Optional[str] = None
    progress: Optional[Dict[str, Any]] = None
    decision: Optional[Dict[str, Any]] = None
    attempts: int = 0
    max_attempts: int = DEFAULT_MAX_ATTEMPTS
    worker_id: Optional[str] = None
    cancel_requested: bool = False
    dismissed: bool = False
    created_by: Optional[str] = None
    created_at: Optional[datetime] = None
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    retry_of: Optional[str] = None
    retried_by: Optional[str] = None

    @property
    def finished(self) -> bool:
        return self.state in TERMINAL_STATES

    def to_dict(self) -> Dict[str, Any]:
        data = asdict(self)
        for key in ("created_at", "started_at", "finished_at"):
            if data[key] is not None:
                data[key] = data[key].isoformat() + "Z"
        if data.get("error"):
            from rt.services.human_error import human_error
            data["error_message"] = human_error(data["error"])
        else:
            data["error_message"] = None
        return data

    @classmethod
    def from_row(cls, row: Job) -> "JobInfo":
        return cls(
            id=row.id, type=row.type, state=row.state, lesson_path=row.lesson_path,
            payload=dict(row.payload or {}), result=row.result, error=row.error,
            progress=row.progress, decision=row.decision, attempts=row.attempts,
            max_attempts=row.max_attempts, worker_id=row.worker_id,
            cancel_requested=bool(row.cancel_requested), dismissed=bool(row.dismissed), created_by=row.created_by,
            created_at=row.created_at, started_at=row.started_at, finished_at=row.finished_at,
            retry_of=row.retry_of,
        )


@dataclass
class JobEventInfo:
    id: int
    job_id: str
    type: str
    payload: Dict[str, Any] = field(default_factory=dict)
    created_at: Optional[datetime] = None

    def to_dict(self) -> Dict[str, Any]:
        data = asdict(self)
        if data["created_at"] is not None:
            data["created_at"] = data["created_at"].isoformat() + "Z"
        return data


@dataclass
class Heartbeat:
    lease_kept: bool
    cancel_requested: bool


LessonRef = Union[str, int, None]


class JobQueue(Protocol):
    """Porta della coda: ciò che serve a chi accoda e segue i job (CLI, Telegram, API)."""

    def enqueue(self, job_type: str, lesson_id: LessonRef = None, payload: Optional[Dict[str, Any]] = None,
                *, created_by: Optional[str] = None, max_attempts: int = DEFAULT_MAX_ATTEMPTS) -> str: ...

    def cancel(self, job_id: str) -> JobInfo: ...

    def get(self, job_id: str) -> Optional[JobInfo]: ...

    def list(self, state: Optional[Union[str, Sequence[str]]] = None, lesson_id: LessonRef = None,
             limit: int = 50, job_type: Optional[str] = None) -> List[JobInfo]: ...

    def events(self, job_id: str, after_id: int = 0) -> List[JobEventInfo]: ...

    def stream_events(self, job_id: str, after_id: int = 0, poll_interval: float = 0.5,
                      timeout: Optional[float] = None) -> Iterator[JobEventInfo]: ...


def json_safe(value: Any) -> Any:
    """Copia serializzabile in JSON (i risultati delle fasi contengono Path, datetime...)."""
    return json.loads(json.dumps(value, default=str, ensure_ascii=False))


class DbJobQueue:
    """JobQueue sul database. Oltre alla porta espone le operazioni del worker (claim,
    heartbeat, finish, release) e il registro dei worker vivi."""

    def __init__(self, db: Database):
        self.db = db

    # ------------------------------------------------------------ riferimenti lezione

    def _lesson_path(self, session, lesson_id: LessonRef) -> Optional[str]:
        if lesson_id is None or lesson_id == "":
            return None
        if isinstance(lesson_id, int):
            from rt.db.models import Lesson
            lesson = session.get(Lesson, lesson_id)
            if lesson is None:
                raise JobError(f"Lezione {lesson_id} inesistente nel database")
            return lesson.path
        return normalize_lesson_path(str(lesson_id))

    # ------------------------------------------------------------ porta

    def enqueue(self, job_type: str, lesson_id: LessonRef = None, payload: Optional[Dict[str, Any]] = None,
                *, created_by: Optional[str] = None, max_attempts: int = DEFAULT_MAX_ATTEMPTS,
                retry_of: Optional[str] = None) -> str:
        with session_scope(self.db) as s:
            return self._enqueue(s, job_type, self._lesson_path(s, lesson_id), payload,
                                 created_by=created_by, max_attempts=max_attempts, retry_of=retry_of)

    def _enqueue(self, s: Session, job_type: str, lesson_path: Optional[str], payload: Optional[Dict[str, Any]],
                 *, created_by: Optional[str], max_attempts: int, retry_of: Optional[str]) -> str:
        if _blocked_by_editor(s, job_type, lesson_path):
            raise DocumentBeingEdited()
        job_id = uuid.uuid4().hex
        job = Job(id=job_id, type=job_type, state=JobState.QUEUED.value,
                  lesson_path=lesson_path, payload=json_safe(payload or {}),
                  attempts=0, max_attempts=max_attempts, cancel_requested=False, created_by=created_by,
                  retry_of=retry_of, created_at=_enqueue_time())
        s.add(job)
        s.flush()
        event = {"job_type": job_type}
        if retry_of:
            event["retry_of"] = retry_of
        s.add(JobEvent(job_id=job_id, type="job_queued", payload=event))
        return job_id

    def retry(self, job_id: str, *, created_by: Optional[str] = None) -> str:
        """'Riprova' (RT4-FA1): un job nuovo con lo stesso tipo, lezione e payload di un job
        fallito, collegato a quello (retry_of). Riparte dalla fase fallita grazie
        all'idempotenza delle fasi: quelle valide si saltano, le unità già fatte non si rifanno.
        JobError se il job non è fallito o è già stato ripreso; LessonHasActiveJob se sulla lezione
        c'è un altro job attivo."""
        with session_scope(self.db) as s:
            # Su PostgreSQL due Riprova devono serializzarsi sul padre prima di cercare il figlio.
            # SQLite ignora FOR UPDATE e serializza già gli scrittori con BEGIN IMMEDIATE.
            row = s.get(Job, job_id, with_for_update=True)
            if row is None:
                raise JobError(f"Job {job_id} inesistente")
            if row.state != JobState.FAILED.value:
                raise JobError("Si può riprovare solo un job fallito.")
            again = s.scalar(select(Job.id).where(Job.retry_of == job_id).limit(1))
            if again:
                raise JobAlreadyRetried(again)
            if row.lesson_path:
                active = select(Job.id).where(Job.lesson_path == row.lesson_path,
                                              Job.state.in_(list(ACTIVE_STATES)))
                if row.type != "documents":
                    # V5: il lavoro derivato non impedisce di accodare Riprova.
                    # claim() continua a serializzare l'esecuzione sulla lezione.
                    active = active.where(Job.type != "documents")
                busy = s.scalar(active.limit(1))
                if busy:
                    raise LessonHasActiveJob(busy)
            payload = retry_payload(row.type, row.payload or {})
            return self._enqueue(s, row.type, self._lesson_path(s, row.lesson_path), payload,
                                 created_by=created_by, max_attempts=row.max_attempts, retry_of=job_id)

    def _with_retries(self, s, infos: List[JobInfo]) -> List[JobInfo]:
        """Completa retried_by (il job nato da 'Riprova') con una sola query."""
        ids = [i.id for i in infos]
        if ids:
            rows = s.execute(select(Job.retry_of, Job.id).where(Job.retry_of.in_(ids)).order_by(Job.created_at))
            by = {old: new for old, new in rows}
            for info in infos:
                info.retried_by = by.get(info.id)
        return infos

    def get(self, job_id: str) -> Optional[JobInfo]:
        with read_scope(self.db) as s:
            row = s.get(Job, job_id)
            return self._with_retries(s, [JobInfo.from_row(row)])[0] if row is not None else None

    def list(self, state: Optional[Union[str, Sequence[str]]] = None, lesson_id: LessonRef = None,
             limit: int = 50, job_type: Optional[str] = None,
             exclude_non_failed_documents: bool = False) -> List[JobInfo]:
        with read_scope(self.db) as s:
            stmt = select(Job).order_by(Job.created_at.desc(), Job.id).limit(limit)
            if job_type:
                stmt = stmt.where(Job.type == job_type)
            if exclude_non_failed_documents:
                stmt = stmt.where(or_(Job.type != "documents", Job.state == JobState.FAILED.value))
            if state:
                states = [state] if isinstance(state, str) else list(state)
                stmt = stmt.where(Job.state.in_(states))
            if lesson_id is not None:
                stmt = stmt.where(Job.lesson_path == self._lesson_path(s, lesson_id))
            return self._with_retries(s, [JobInfo.from_row(r) for r in s.scalars(stmt)])

    def set_not_before(self, job_id: str, not_before: Optional[float]) -> None:
        """Aggiorna payload.not_before su un job ancora in coda (debounce senza duplicare job)."""
        with session_scope(self.db) as s:
            row = s.get(Job, job_id)
            if row is None or row.state != JobState.QUEUED.value:
                return
            payload = dict(row.payload or {})
            if not_before is None:
                payload.pop("not_before", None)
            else:
                payload["not_before"] = float(not_before)
            row.payload = json_safe(payload)

    def cancel(self, job_id: str) -> JobInfo:
        """Un job in coda, in attesa di decisione o in attesa del provider si annulla subito;
        uno in esecuzione riceve la richiesta e il worker lo ferma al prossimo punto di controllo."""
        batches = []
        with session_scope(self.db) as s:
            row = s.get(Job, job_id, with_for_update=True)
            if row is None:
                raise JobError(f"Job {job_id} inesistente")
            if row.state in TERMINAL_STATES:
                return JobInfo.from_row(row)
            if row.state == JobState.RUNNING.value:
                row.cancel_requested = True
                s.add(JobEvent(job_id=job_id, type="job_cancel_requested", payload={}))
            else:
                row.state = JobState.CANCELLED.value
                row.cancel_requested = True
                row.finished_at = utcnow()
                row.active_lesson = None
                s.add(JobEvent(job_id=job_id, type="job_finished", payload={"state": row.state}))
                batches = self._detach_batches(job_id)
            info = JobInfo.from_row(row)
        self.cancel_provider_batches(job_id, batches)
        return info

    def _detach_batches(self, job_id: str):
        """Rimuove le richieste nella transazione di annullamento, prima della pulizia periodica."""
        from rt.llm import deferred
        entries = deferred.delete_for_job(job_id, db=self.db)
        submitted = {e.batch_id: e for e in entries if e.state == "submitted" and e.batch_id}
        return [e for bid, e in submitted.items()
                if not deferred.batch_still_used_by_other_job(bid, db=self.db)]

    def cancel_provider_batches(self, job_id: str, batches) -> None:
        """Contatta il provider solo dopo il commit locale."""
        if not batches:
            return
        from rt.llm.credentials import GLOBAL_CREDENTIALS
        from rt.llm.providers import get_provider
        for entry in batches:
            bid = entry.batch_id
            try:
                provider = get_provider(entry.provider)
                api_key = GLOBAL_CREDENTIALS.get_api_key(entry.credential_ref) if entry.credential_ref else None
                if not api_key:
                    default_cred = GLOBAL_CREDENTIALS.get_default_credential_for_provider(entry.provider)
                    api_key = GLOBAL_CREDENTIALS.get_api_key(default_cred) if default_cred else None
                if api_key and provider.cancel_batch(bid, api_key=api_key, base_url=entry.base_url):
                    continue
            except Exception:
                # L'annullamento locale è già registrato.
                pass
            logger.warning(
                "Il provider non ha confermato l'annullamento del lotto %s del job %s. "
                "Il lotto potrebbe aver già maturato costi.", bid, job_id,
            )

    def close_waiting(self, job_id: str) -> JobInfo:
        """Chiude un job fermo su una decisione senza annullarlo: il lavoro fatto resta, il job
        finisce (succeeded, result.closed con il messaggio) e la decisione si prende dopo dalla
        sua schermata (issue in Revisione, scaletta in Scaletta). Prendere la decisione allora non
        fa ripartire nulla: le fasi successive si avviano a mano. JobError se il job non è in
        attesa o se la decisione non ha una schermata dove riprenderla (dati della lezione)."""
        with session_scope(self.db) as s:
            row = s.get(Job, job_id)
            if row is None:
                raise JobError(f"Job {job_id} inesistente")
            if row.state != JobState.WAITING_FOR_DECISION.value:
                raise JobError("Si può chiudere solo un job in attesa di una decisione.")
            kind = (row.decision or {}).get("kind")
            message = CLOSE_MESSAGES.get(kind)
            if message is None or not row.lesson_path:
                raise JobError("Questo job non si può chiudere: la decisione si prende solo qui. Annullalo se non ti serve più.")
            row.state = JobState.SUCCEEDED.value
            row.finished_at = utcnow()
            row.active_lesson = None
            row.result = json_safe({**(row.result or {}), "closed": {"kind": kind, "message": message}})
            row.decision = None
            s.add(JobEvent(job_id=job_id, type="job_finished",
                           payload={"state": row.state, "closed": True, "kind": kind, "message": message}))
            return JobInfo.from_row(row)

    def dismiss(self, job_id: str) -> JobInfo:
        """Archivia l'avviso di un job fallito: sparisce dalle lezioni ma il job resta in cronologia."""
        with session_scope(self.db) as s:
            row = s.get(Job, job_id)
            if row is None:
                raise JobError(f"Job {job_id} inesistente")
            if row.state != JobState.FAILED.value:
                raise JobError("Si può chiudere solo l'avviso di un job fallito.")
            if not row.dismissed:
                row.dismissed = True
                s.add(JobEvent(job_id=job_id, type="job_dismissed", payload={}))
            return self._with_retries(s, [JobInfo.from_row(row)])[0]

    def events(self, job_id: str, after_id: int = 0) -> List[JobEventInfo]:
        with read_scope(self.db) as s:
            stmt = select(JobEvent).where(JobEvent.job_id == job_id, JobEvent.id > after_id).order_by(JobEvent.id)
            return [JobEventInfo(id=e.id, job_id=e.job_id, type=e.type, payload=dict(e.payload or {}),
                                 created_at=e.created_at) for e in s.scalars(stmt)]

    def events_since(self, after_id: int, limit: int = 200) -> List[Tuple[JobEventInfo, str, Optional[str]]]:
        """Eventi di tutti i job dopo after_id, con tipo e lezione del job: (evento, tipo, lesson_path).
        Li segue il canale live della web app (GET /api/v1/events)."""
        with read_scope(self.db) as s:
            stmt = (select(JobEvent, Job.type, Job.lesson_path).join(Job, JobEvent.job_id == Job.id)
                    .where(JobEvent.id > after_id).order_by(JobEvent.id).limit(limit))
            return [(JobEventInfo(id=e.id, job_id=e.job_id, type=e.type, payload=dict(e.payload or {}),
                                  created_at=e.created_at), job_type, lesson_path)
                    for e, job_type, lesson_path in s.execute(stmt)]

    def last_event_id(self) -> int:
        with read_scope(self.db) as s:
            return int(s.scalar(select(func.max(JobEvent.id))) or 0)

    def stream_events(self, job_id: str, after_id: int = 0, poll_interval: float = 0.5,
                      timeout: Optional[float] = None) -> Iterator[JobEventInfo]:
        """Eventi del job man mano che arrivano (polling sul DB). Si ferma quando il job è
        concluso o in attesa di decisione e non ci sono altri eventi, oppure dopo timeout."""
        deadline = None if timeout is None else time.monotonic() + timeout
        cursor = after_id
        while True:
            batch = self.events(job_id, cursor)
            for event in batch:
                cursor = event.id
                yield event
            if not batch:
                job = self.get(job_id)
                if job is None or job.state in TERMINAL_STATES or job.state in (
                    JobState.WAITING_FOR_DECISION.value,
                    JobState.WAITING_FOR_PROVIDER.value,
                ):
                    if not self.events(job_id, cursor):
                        return
                    continue
                if deadline is not None and time.monotonic() >= deadline:
                    return
                time.sleep(poll_interval)

    # ------------------------------------------------------------ eventi e progresso

    def attach_lesson(self, job_id: str, lesson_path: str) -> None:
        """Collega alla lezione appena creata un job partito dall'audio (ancora senza lezione):
        da qui il job compare fra quelli della lezione e la tiene occupata finché gira."""
        path = normalize_lesson_path(lesson_path)
        with joined_scope(self.db) as s:
            row = s.get(Job, job_id, with_for_update=True)
            if row is None or row.lesson_path:
                return
            row.lesson_path = path
            if row.state == JobState.RUNNING.value and row.type not in SHARED_LESSON_JOB_TYPES:
                row.active_lesson = path

    def add_event(self, job_id: str, event_type: str, payload: Optional[Dict[str, Any]] = None,
                  progress: Optional[Dict[str, Any]] = None, *, worker_id: Optional[str] = None,
                  lesson_path: Optional[str] = None, lease_seconds: int = DEFAULT_LEASE_SECONDS) -> bool:
        """Salva evento, lezione e progresso insieme. True se il worker deve fermarsi."""
        with session_scope(self.db) as s:
            row = s.execute(select(Job.state, Job.worker_id, Job.cancel_requested)
                            .where(Job.id == job_id).with_for_update()).one_or_none()
            if row is None:
                return True
            if worker_id is not None and (row.state != JobState.RUNNING.value or row.worker_id != worker_id):
                # Al risveglio il primo evento può precedere il rinnovo periodico.
                if row.state != JobState.QUEUED.value or not self.heartbeat(job_id, worker_id, lease_seconds).lease_kept:
                    return True
            if lesson_path:
                self.attach_lesson(job_id, lesson_path)
            s.add(JobEvent(job_id=job_id, type=event_type, payload=json_safe(payload or {})))
            if progress is not None:
                s.execute(update(Job).where(Job.id == job_id).values(progress=json_safe(progress), updated_at=utcnow()))
            return bool(row.cancel_requested)

    def cancel_requested(self, job_id: str) -> bool:
        """Lettura leggera per il worker: è stato chiesto l'annullamento del job?"""
        with read_scope(self.db) as s:
            return bool(s.scalar(select(Job.cancel_requested).where(Job.id == job_id)))

    # ------------------------------------------------------------ worker

    def requeue_expired(self, now: Optional[datetime] = None) -> List[str]:
        """Job 'running' con lease scaduto (worker morto): tornano in coda, o falliscono se
        hanno esaurito i tentativi. Restituisce gli id toccati."""
        now = now or utcnow()
        touched = []
        cancelled = {}
        with session_scope(self.db) as s:
            stmt = (select(Job).where(Job.state == JobState.RUNNING.value, Job.lease_until < now)
                    .with_for_update(skip_locked=True))
            for row in s.scalars(stmt):
                touched.append(row.id)
                previous = row.worker_id
                row.worker_id = None
                row.lease_until = None
                row.active_lesson = None
                if row.cancel_requested:
                    row.state = JobState.CANCELLED.value
                    row.finished_at = now
                    s.add(JobEvent(job_id=row.id, type="job_finished", payload={"state": row.state}))
                    cancelled[row.id] = self._detach_batches(row.id)
                elif row.attempts >= row.max_attempts:
                    row.state = JobState.FAILED.value
                    row.finished_at = now
                    row.error = f"Worker interrotto {row.attempts} volte: job abbandonato"
                    s.add(JobEvent(job_id=row.id, type="job_finished", payload={"state": row.state, "error": row.error}))
                else:
                    row.state = JobState.QUEUED.value
                    s.add(JobEvent(job_id=row.id, type="job_requeued",
                                   payload={"reason": "lease_expired", "worker_id": previous}))
        for job_id, batches in cancelled.items():
            self.cancel_provider_batches(job_id, batches)
        return touched

    def claim(self, worker_id: str, job_types: Optional[Sequence[str]] = None,
              lease_seconds: int = DEFAULT_LEASE_SECONDS, now: Optional[datetime] = None,
              can_transcribe: bool = True) -> Optional[JobInfo]:
        """Prende il job in coda più vecchio eseguibile (tipo supportato, lezione libera; i job
        che devono trascrivere solo se can_transcribe, RT4-G1).
        Su SQLite la transazione è BEGIN IMMEDIATE (un solo scrittore: l'UPDATE è
        condizionato di fatto); su Postgres SELECT ... FOR UPDATE SKIP LOCKED. Comunque
        il vincolo UNIQUE su active_lesson è l'ultima garanzia."""
        now = now or utcnow()
        now_ts = _epoch_utc(now)
        self.requeue_expired(now)
        page_size = 200
        stmt = (select(Job).where(Job.state == JobState.QUEUED.value)
                .order_by(Job.created_at, Job.id).limit(page_size))
        if job_types:
            stmt = stmt.where(Job.type.in_(list(job_types)))
        editor_now = datetime.fromtimestamp(now_ts, timezone.utc)
        cursor = None
        try:
            while True:
                page = stmt
                if cursor is not None:
                    page = page.where(tuple_(Job.created_at, Job.id) > cursor)
                # Ogni pagina rilegge stato e lezioni occupate sotto lo stesso lock
                # usato per assegnare il candidato.
                with session_scope(self.db) as s:
                    if s.get_bind().dialect.name == "postgresql":
                        page = page.with_for_update(skip_locked=True)
                    busy = set(s.scalars(select(Job.active_lesson).where(Job.active_lesson.is_not(None))))
                    busy |= set(s.scalars(select(Job.lesson_path).where(
                        Job.state == JobState.RUNNING.value,
                        Job.lesson_path.is_not(None),
                    )))
                    rows = s.scalars(page).all()
                    for row in rows:
                        not_before = (row.payload or {}).get("not_before")
                        if not_before is not None:
                            try:
                                if now_ts < float(not_before):
                                    continue
                            except (TypeError, ValueError):
                                pass
                        shared = row.type in SHARED_LESSON_JOB_TYPES
                        if not shared and row.lesson_path and row.lesson_path in busy:
                            continue
                        if not can_transcribe and job_needs_stt(row.type, row.payload, row.lesson_path):
                            continue
                        if _blocked_by_editor(s, row.type, row.lesson_path, editor_now):
                            continue
                        row.state = JobState.RUNNING.value
                        row.worker_id = worker_id
                        row.lease_until = now + timedelta(seconds=lease_seconds)
                        row.attempts += 1
                        row.started_at = row.started_at or now
                        row.active_lesson = None if shared else row.lesson_path
                        row.result = None
                        s.add(JobEvent(job_id=row.id, type="job_started",
                                       payload={"worker_id": worker_id, "attempt": row.attempts}))
                        s.flush()
                        return JobInfo.from_row(row)
                    if len(rows) < page_size:
                        return None
                    cursor = rows[-1].created_at, rows[-1].id
        except (IntegrityError, OperationalError):
            return None  # un altro worker ha preso la stessa lezione o il DB è occupato: si riprova

    def heartbeat(self, job_id: str, worker_id: str, lease_seconds: int = DEFAULT_LEASE_SECONDS) -> Heartbeat:
        """Rinnova il lease. lease_kept=False se il job non è più di questo worker."""
        with joined_scope(self.db) as s:
            row = s.get(Job, job_id, with_for_update=True)
            if row is not None and row.state == JobState.QUEUED.value and row.worker_id is None \
                    and not row.cancel_requested:
                last_transition = s.scalar(
                    select(JobEvent).where(
                        JobEvent.job_id == job_id,
                        JobEvent.type.in_(("job_queued", "job_started", "job_requeued",
                                           "job_resumed", "job_resumed_by_owner")),
                    ).order_by(JobEvent.id.desc()).limit(1)
                )
                if (last_transition is None or last_transition.type != "job_requeued"
                        or last_transition.payload.get("reason") != "lease_expired"
                        or last_transition.payload.get("worker_id") != worker_id):
                    return Heartbeat(lease_kept=False, cancel_requested=False)
                if row.lesson_path:
                    busy = s.scalar(select(Job.id).where(
                        Job.state == JobState.RUNNING.value,
                        Job.lesson_path == row.lesson_path,
                    ).limit(1))
                    if busy is not None or _blocked_by_editor(s, row.type, row.lesson_path):
                        return Heartbeat(lease_kept=False, cancel_requested=False)
                # Mac in stop: il lease è scaduto e il job è tornato in coda, ma nessun altro
                # worker l'ha ancora preso. Chi lo stava eseguendo lo riprende, senza rifarlo.
                row.state, row.worker_id = JobState.RUNNING.value, worker_id
                row.active_lesson = None if row.type in SHARED_LESSON_JOB_TYPES else row.lesson_path
                s.add(JobEvent(job_id=job_id, type="job_resumed_by_owner", payload={"worker_id": worker_id}))
            elif row is None or row.state != JobState.RUNNING.value or row.worker_id != worker_id:
                return Heartbeat(lease_kept=False, cancel_requested=bool(row and row.cancel_requested))
            row.lease_until = utcnow() + timedelta(seconds=lease_seconds)
            return Heartbeat(lease_kept=True, cancel_requested=bool(row.cancel_requested))

    def finish(self, job_id: str, worker_id: str, state: Union[JobState, str], *,
               result: Optional[Dict[str, Any]] = None, error: Optional[str] = None,
               decision: Optional[Dict[str, Any]] = None, lesson_path: Optional[str] = None,
               progress: Optional[Dict[str, Any]] = None, event_type: Optional[str] = None,
               event_payload: Optional[Dict[str, Any]] = None) -> Union[JobState, Literal[False]]:
        """Chiude l'esecuzione e restituisce lo stato registrato. False se il lease era perso."""
        state = JobState(state).value
        now = utcnow()
        with session_scope(self.db) as s:
            row = s.get(Job, job_id, with_for_update=True)
            if row is None or row.state != JobState.RUNNING.value or row.worker_id != worker_id:
                return False
            if state in (JobState.WAITING_FOR_DECISION.value, JobState.WAITING_FOR_PROVIDER.value) and row.cancel_requested:
                # Annullato mentre girava: nessuno lo riprenderà.
                state, decision = JobState.CANCELLED.value, None
                event_type, event_payload, progress = None, None, None
            row.state = state
            row.lease_until = None
            row.active_lesson = None
            row.result = json_safe(result) if result is not None else row.result
            row.error = error
            row.decision = json_safe(decision) if decision is not None else None
            if progress is not None:
                row.progress = json_safe(progress)
            if lesson_path:
                row.lesson_path = normalize_lesson_path(lesson_path)
            if state in TERMINAL_STATES:
                row.finished_at = now
            payload: Dict[str, Any] = {**(event_payload or {}), "state": state}
            if error:
                payload["error"] = error
            ev_name = event_type or (
                "job_finished" if state in TERMINAL_STATES
                else "job_waiting_provider" if state == JobState.WAITING_FOR_PROVIDER.value
                else "job_waiting"
            )
            s.add(JobEvent(job_id=job_id, type=ev_name, payload=json_safe(payload)))
            batches = self._detach_batches(job_id) if state == JobState.CANCELLED.value else []
        self.cancel_provider_batches(job_id, batches)
        return JobState(state)

    def complete_queued_documents(self, lesson_path: str) -> None:
        """La build sincrona ha scritto lo stesso snapshot: nessuna seconda esecuzione."""
        with session_scope(self.db) as s:
            stmt = select(Job).where(Job.lesson_path == normalize_lesson_path(lesson_path),
                                     Job.type == "documents", Job.state == JobState.QUEUED.value)
            if s.get_bind().dialect.name == "postgresql":
                stmt = stmt.with_for_update()
            for row in s.scalars(stmt):
                row.state = JobState.SUCCEEDED.value
                row.finished_at = utcnow()
                row.result = {"skipped": True, "reason": "documents_already_written"}
                s.add(JobEvent(job_id=row.id, type="job_finished", payload={"state": row.state}))

    def release(self, job_id: str, worker_id: str, reason: str, *, not_before: Optional[float] = None) -> bool:
        """Rimette in coda un job preso ma non eseguito (lezione occupata, worker che si
        ferma, debounce): non conta come tentativo."""
        with session_scope(self.db) as s:
            row = s.get(Job, job_id, with_for_update=True)
            if row is None or row.state != JobState.RUNNING.value or row.worker_id != worker_id:
                return False
            row.worker_id = None
            row.lease_until = None
            row.active_lesson = None
            row.attempts = max(0, row.attempts - 1)
            if not row.cancel_requested:
                if not_before is not None:
                    row.payload = {**(row.payload or {}), "not_before": float(not_before)}
                row.state = JobState.QUEUED.value
                s.add(JobEvent(job_id=job_id, type="job_requeued", payload={"reason": reason, "worker_id": worker_id}))
                return True
            row.state = JobState.CANCELLED.value
            row.finished_at = utcnow()
            s.add(JobEvent(job_id=job_id, type="job_finished", payload={"state": row.state}))
            batches = self._detach_batches(job_id)
        self.cancel_provider_batches(job_id, batches)
        return True

    def resume(self, job_id: str, payload_update: Optional[Dict[str, Any]] = None, *,
               confirm_spend: bool = False) -> JobInfo:
        """Un job in attesa di decisione torna in coda (la decisione è stata presa)."""
        from rt.llm.spend_limit import APPROVAL_KEY, DECISION_KIND
        with session_scope(self.db) as s:
            row = s.get(Job, job_id)
            if row is None:
                raise JobError(f"Job {job_id} inesistente")
            if row.state != JobState.WAITING_FOR_DECISION.value:
                raise JobError(f"Job {job_id} non è in attesa di una decisione (stato: {row.state})")
            awaiting_spend = (row.decision or {}).get("kind") == DECISION_KIND
            if confirm_spend and not awaiting_spend:
                raise JobError("La lavorazione non è in attesa della conferma di spesa.")
            if awaiting_spend and not confirm_spend:
                raise JobError("Conferma la spesa per riprendere la lavorazione.")
            if payload_update:
                merged = dict(row.payload or {})
                for key, value in payload_update.items():
                    if isinstance(value, dict) and isinstance(merged.get(key), dict):
                        merged[key] = {**merged[key], **value}
                    else:
                        merged[key] = value
                row.payload = json_safe(merged)
            # Una pipeline forzata ("Rifare tutte le fasi") ha già rifatto le fasi prima della
            # decisione: ripresa ancora forzata rifarebbe la scaletta, che va di nuovo approvata,
            # e così all'infinito. Come per Riprova, l'idempotenza rifà solo ciò che serve.
            # Se la soglia ferma una fase prima del primo checkpoint, togliere
            # force riutilizzerebbe gli artefatti della vecchia esecuzione.
            tracks = (row.progress or {}).get("tracks", {})
            phase = (row.payload or {}).get("phase") if row.type == "run_phase" else "outline"
            track = tracks.get(phase, {})
            if not confirm_spend or track.get("state") == "done" or track.get("done_units"):
                row.payload = unforced_payload(row.type, row.payload or {})
            if confirm_spend:
                row.payload = {**row.payload, APPROVAL_KEY: True}
            row.state = JobState.QUEUED.value
            row.decision = None
            row.attempts = 0
            s.add(JobEvent(job_id=job_id, type="job_resumed",
                           payload={"source": DECISION_KIND} if confirm_spend else {}))
            return JobInfo.from_row(row)

    def resume_after_provider(self, job_id: str, *, fallback_sync: bool = False,
                              reason: Optional[str] = None) -> JobInfo:
        """Un job in attesa del provider (batch) torna in coda al completamento o fallback del lotto."""
        with joined_scope(self.db) as s:
            row = s.get(Job, job_id)
            if row is None:
                raise JobError(f"Job {job_id} inesistente")
            if row.state != JobState.WAITING_FOR_PROVIDER.value:
                raise JobError(f"Job {job_id} non è in attesa del provider (stato: {row.state})")
            payload = unforced_payload(row.type, row.payload or {})
            fallback_sync = fallback_sync or bool(payload.get("batch_fallback"))
            payload.pop("batch_fallback_batches", None)
            if fallback_sync:
                payload["batch_fallback"] = True
                reason = reason or "Ripresa automatica in modalità sincrona dopo un lotto batch non riuscito"
            else:
                payload.pop("batch_fallback", None)
            row.payload = json_safe(payload)
            row.state = JobState.QUEUED.value
            row.decision = None
            row.progress = None
            row.attempts = 0
            ev_payload: Dict[str, Any] = {"source": "provider", "batch_fallback": bool(fallback_sync)}
            if reason:
                ev_payload["reason"] = reason
            s.add(JobEvent(job_id=job_id, type="job_resumed", payload=ev_payload))
            return JobInfo.from_row(row)

    def settle_provider_batch(self, batch_id: str, status: str, results: Any) -> int:
        """Registra l'esito del lotto e rimette in coda i job pronti nella stessa transazione."""
        from rt.llm import deferred

        with session_scope(self.db):
            if status == "completed":
                job_ids = deferred.store_results(batch_id, results or {}, db=self.db)
                reason = None
            else:
                job_ids = deferred.mark_batch_fallback(batch_id, error=status, db=self.db)
                reason = f"Lotto batch {status}: ripresa automatica in modalità sincrona"
            return self.reconcile_provider_waits(job_ids, reason=reason)

    def reconcile_provider_waits(self, job_ids: Optional[Sequence[str]] = None, *, reason: Optional[str] = None) -> int:
        """Chiude le attese senza richieste aperte, comprese quelle rimaste da un arresto."""
        outstanding = select(LlmDeferred.key).where(
            LlmDeferred.job_id == Job.id, LlmDeferred.state.in_(("pending", "submitted")),
        ).exists()
        ready = select(Job).where(Job.state == JobState.WAITING_FOR_PROVIDER.value, ~outstanding)
        if job_ids is None:
            with read_scope(self.db) as s:
                job_ids = list(s.scalars(ready.with_only_columns(Job.id)))
        if not job_ids:
            return 0

        resumed = 0
        with joined_scope(self.db) as s:
            for row in s.scalars(ready.where(Job.id.in_(job_ids))):
                # L'evento conserva i lotti attesi anche se una vecchia esecuzione ne ha perso le righe.
                wait = s.scalar(select(JobEvent.payload).where(
                    JobEvent.job_id == row.id, JobEvent.type == "job_waiting_provider",
                ).order_by(JobEvent.id.desc()).limit(1)) or {}
                counts = Counter(s.scalars(select(LlmDeferred.batch_id).where(
                    LlmDeferred.job_id == row.id, LlmDeferred.batch_id.is_not(None),
                    LlmDeferred.state.in_(("done", "error")),
                )))
                counts.update((row.payload or {}).get("batch_fallback_batches") or {})
                expected = wait.get("batches") or counts.keys()
                if counts and all(counts[batch_id] for batch_id in expected) and (
                    sum(counts[batch_id] for batch_id in expected) >= (wait.get("requests") or 0)
                ):
                    self.resume_after_provider(row.id, reason=reason)
                    resumed += 1
                    continue

                payload = dict(row.payload or {})
                payload.pop("batch_fallback_batches", None)
                row.payload = payload
                row.state = JobState.FAILED.value
                row.progress = None
                row.finished_at = utcnow()
                row.error = "Risultati del lotto non disponibili. Controlla il lotto presso il provider prima di usare Riprova."
                s.add(JobEvent(job_id=row.id, type="job_finished", payload={"state": row.state, "error": row.error}))
        return resumed

    # ------------------------------------------------------------ registro dei worker

    def register_worker(self, worker_id: str, hostname: str, pid: int, platform: str,
                        job_types: Sequence[str], capabilities: Optional[Dict[str, Any]] = None) -> None:
        now = utcnow()
        with session_scope(self.db) as s:
            row = s.get(Worker, worker_id)
            if row is None:
                row = Worker(id=worker_id)
                s.add(row)
            row.hostname, row.pid, row.platform, row.job_types = hostname, pid, platform, list(job_types)
            row.capabilities = dict(capabilities) if capabilities is not None else None
            row.started_at, row.last_seen, row.stopped_at, row.current_job_id = now, now, None, None

    def beat_worker(self, worker_id: str, current_job_id: Optional[str] = None) -> None:
        with session_scope(self.db) as s:
            s.execute(update(Worker).where(Worker.id == worker_id)
                      .values(last_seen=utcnow(), current_job_id=current_job_id))

    def stop_worker(self, worker_id: str) -> None:
        with session_scope(self.db) as s:
            s.execute(update(Worker).where(Worker.id == worker_id)
                      .values(stopped_at=utcnow(), current_job_id=None))

    def live_workers(self, job_type: Optional[str] = None, max_age_seconds: int = WORKER_ALIVE_SECONDS,
                     needs_stt: bool = False) -> List[Dict[str, Any]]:
        """Worker con battito recente (che eseguono job_type, se indicato, e sanno trascrivere,
        se needs_stt)."""
        cutoff = utcnow() - timedelta(seconds=max_age_seconds)
        with read_scope(self.db) as s:
            rows = s.scalars(select(Worker).where(Worker.stopped_at.is_(None), Worker.last_seen >= cutoff))
            out = [{"id": w.id, "hostname": w.hostname, "pid": w.pid, "platform": w.platform,
                    "job_types": list(w.job_types or []), "current_job_id": w.current_job_id,
                    "capabilities": w.capabilities} for w in rows]
        if job_type:
            out = [w for w in out if not w["job_types"] or job_type in w["job_types"]]
        if needs_stt:
            out = [w for w in out if worker_can_transcribe(w["capabilities"])]
        return out


# ---------------------------------------------------------------- capability dei worker (RT4-G1)

STT_JOB_TYPES = ("ingest_audio", "run_pipeline")


def job_needs_stt(job_type: str, payload: Optional[Dict[str, Any]], lesson_path: Optional[str] = None) -> bool:
    """Il job deve trascrivere audio? Solo allora serve un worker con stt: macparakeet gira
    solo su macOS, quindi un worker in un container Linux senza motore STT non lo prende."""
    if job_type == "ingest_sources":
        return bool((payload or {}).get("audio")) and not bool(((payload or {}).get("options") or {}).get("mock"))
    if job_type == "update_lesson":
        if (payload or {}).get("mock") or (payload or {}).get("force_mock"):
            return False
        if not lesson_path:
            return True
        from rt.core.sources import load_sources
        from rt.pipeline.source_update import _read_state
        from rt.core.lesson_paths import lesson_path as artifact_path
        from rt.storage import fs
        cache = _read_state(lesson_path)["sources"]
        return any(s.tipo == "audio" and s.id not in cache and not (
            s.id == "src_000001" and fs.isfile(artifact_path(lesson_path, "segments.json")))
            for s in load_sources(lesson_path))
    if job_type not in STT_JOB_TYPES:
        return False
    payload = payload or {}
    options = payload.get("options") or {}
    if payload.get("mock") or options.get("mock") or options.get("skip_transcribe"):
        return False
    from rt.services.pipeline_service import is_audio_input
    if not is_audio_input(payload.get("inputs") or []):
        return False
    if lesson_path:
        from rt.pipeline.setup import _resumable_setup_folder
        from rt.storage import fs
        if fs.isdir(lesson_path):
            # Durante claim basta la presenza del JSON. Il setup lo valida prima del riuso,
            # fuori dalla transazione che riserva il job.
            if _resumable_setup_folder(lesson_path, require_transcript=True, validate_transcript=False):
                return False
            if job_type == "run_pipeline":
                # Dopo una decisione si riparte dalla lezione; prima del JSON serve ancora STT.
                return _resumable_setup_folder(lesson_path, validate_transcript=False)
    return True


def worker_can_transcribe(capabilities: Optional[Dict[str, Any]]) -> bool:
    """None = worker registrato prima della G1 (senza dichiarazione): come prima, sì."""
    return capabilities is None or bool(capabilities.get("stt"))


def detect_stt_capability(requested: Optional[str] = "auto", mock: bool = False) -> Optional[str]:
    """Motore STT che il worker dichiara: 'none' → None; 'auto' → 'mock' in mock, 'custom' se
    configurato, 'macparakeet' su macOS, altrimenti None (vedi transcription_unavailable_reason)."""
    value = (requested or "auto").strip().lower()
    if value in ("none", "off", "no", ""):
        return None
    if value != "auto":
        return value
    if mock:
        return "mock"
    try:
        from rt.core.config import effective_engine, load_config
        engine = effective_engine(load_config().transcription)
        if engine == "custom":
            return "custom"
        if engine == "parakeet":
            from rt.core.onnx_stt import available
            return "parakeet" if available() else None
    except Exception:
        pass
    import sys
    return "macparakeet" if sys.platform == "darwin" else None


def unforced_payload(job_type: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """Lo stesso payload, ma una pipeline o una fase forzata non riparte da zero: senza
    'force' l'idempotenza salta le fasi valide e le unità già fatte. Il rewrite di una sola
    unità resta forzato: è l'unità stessa da rifare."""
    out = json_safe(payload)
    if job_type in ("run_pipeline", "run_phase") and isinstance(out.get("options"), dict):
        out["options"] = {**out["options"], "force": False}
    return out


def retry_payload(job_type: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """Payload del nuovo tentativo: il job fallito ha già rifatto (e salvato nel checkpoint)
    una parte delle unità, quindi non si forza più (vedi unforced_payload)."""
    from rt.llm.spend_limit import APPROVAL_KEY
    result = unforced_payload(job_type, payload)
    result.pop(APPROVAL_KEY, None)
    return result


def get_job_queue() -> DbJobQueue:
    """La coda del database di RT (DatabaseUnavailable/RuntimeError se il DB manca)."""
    from rt.db.engine import require_database
    return DbJobQueue(require_database())


def _optional_queue() -> Optional[DbJobQueue]:
    from rt.db.engine import get_database
    db = get_database()
    return DbJobQueue(db) if db is not None else None


def has_live_worker(job_type: Optional[str] = None, same_host: bool = False, needs_stt: bool = False) -> bool:
    """Vero se c'è un worker vivo per job_type (sulla stessa macchina, se same_host; capace di
    trascrivere, se needs_stt); falso anche se il DB non è disponibile (chi chiama esegue
    allora in processo, come prima)."""
    import socket
    try:
        queue = _optional_queue()
        if queue is None:
            return False
        workers = queue.live_workers(job_type, needs_stt=needs_stt)
    except Exception:
        return False
    if same_host:
        workers = [w for w in workers if w["hostname"] == socket.gethostname()]
    return bool(workers)


def resume_waiting_jobs(lesson_dir: str, kind: str, condition=None) -> List[str]:
    """Rimette in coda i job della lezione fermi sulla decisione 'kind' (la decisione è stata
    presa: outline approvata, review completata); condition(), se data, viene valutata solo
    quando ci sono job in attesa (es. "tutte le issue decise"). Mai bloccante: senza DB o con errori non fa
    nulla. Restituisce gli id ripresi."""
    import logging
    try:
        queue = _optional_queue()
        if queue is None:
            return []
        waiting = [job for job in queue.list(state=JobState.WAITING_FOR_DECISION.value, lesson_id=lesson_dir, limit=100)
                   if (job.decision or {}).get("kind") == kind]
        if not waiting or (condition is not None and not condition()):
            return []
        resumed = []
        for job in waiting:
            queue.resume(job.id)
            resumed.append(job.id)
        return resumed
    except Exception as exc:
        logging.getLogger(__name__).warning("Ripresa dei job in attesa non riuscita: %s", exc)
        return []
