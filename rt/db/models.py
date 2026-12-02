"""
rt.db.models
Modelli SQLAlchemy 2.0. Ogni modifica qui va accompagnata da una revisione Alembic in
rt/db/migrations/versions (tests/test_db_schema.py verifica che coincidano).
"""
import os
import re
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Index, Integer, LargeBinary, String, Text, TypeDecorator, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


_WIN_ABS_RE = re.compile(r"^[A-Za-z]:[/\\]")


def _is_abs_any(path: str) -> bool:
    return os.path.isabs(path) or bool(_WIN_ABS_RE.match(path))


def to_data_relative_path(path: str) -> str:
    """Rende path relativo con '/' rispetto a paths.data_dir() se vi ricade dentro;
    altrimenti restituisce il percorso reale assoluto normalizzato."""
    if not path:
        return path
    if not _is_abs_any(path):
        clean = path.replace("\\", "/")
        return clean[2:] if clean.startswith("./") else clean
    from rt.core import paths as rt_paths
    norm = os.path.realpath(os.path.abspath(os.path.expanduser(path)))
    base = os.path.realpath(os.path.abspath(rt_paths.data_dir()))
    try:
        if os.path.commonpath([base, norm]) == base and norm != base:
            return os.path.relpath(norm, base).replace(os.sep, "/")
    except ValueError:
        pass
    return norm


def from_data_relative_path(value: str) -> str:
    """Risolve un percorso relativo salvato nel DB rispetto al data_dir() attivo."""
    if not value or _is_abs_any(value):
        return value
    from rt.core import paths as rt_paths
    parts = [p for p in value.replace("\\", "/").split("/") if p]
    return os.path.realpath(os.path.abspath(os.path.join(rt_paths.data_dir(), *parts)))


class DataRelativePath(TypeDecorator):
    """Salva nel DB un percorso relativo a data_dir() quando vi ricade dentro, e lo risolve in lettura."""

    impl = String(1024)
    cache_ok = True

    def process_bind_param(self, value: Optional[str], dialect: Any) -> Optional[str]:
        if value is None:
            return None
        return to_data_relative_path(value)

    def process_result_value(self, value: Optional[str], dialect: Any) -> Optional[str]:
        if value is None:
            return None
        return from_data_relative_path(value)


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Base(DeclarativeBase):
    pass


class Lesson(Base):
    """Una cartella di lezione. path è il percorso assoluto reale (chiave naturale)."""
    __tablename__ = "lessons"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    path: Mapped[str] = mapped_column(DataRelativePath(), unique=True)
    folder_name: Mapped[str] = mapped_column(String(512))
    data: Mapped[str] = mapped_column(String(32), default="")
    materia: Mapped[str] = mapped_column(String(256), default="")
    docente: Mapped[str] = mapped_column(String(256), default="", server_default="")
    titolo: Mapped[str] = mapped_column(Text, default="")
    argomenti: Mapped[str] = mapped_column(Text, default="")
    workflow_state: Mapped[str] = mapped_column(String(64), default="")
    # "folder": i file vivono nella cartella path (layout storico). "db": nessuna cartella,
    # path è solo l'identificativo; testi e metadati stanno in lesson_files, i media in
    # <cartella dati>/media (vedi rt/storage/fs.py).
    storage: Mapped[str] = mapped_column(String(16), default="folder", server_default="folder")
    is_sample: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    # sha256 dell'ultimo review_decisions.json esportato dal DB (o importato): se il file
    # cambia fuori da RT, al prossimo accesso il DB lo reimporta.
    ledger_sha: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)

    phase_runs: Mapped[list["PhaseRun"]] = relationship(back_populates="lesson", cascade="all, delete-orphan", passive_deletes=True)
    issues: Mapped[list["Issue"]] = relationship(back_populates="lesson", cascade="all, delete-orphan", passive_deletes=True)
    decisions: Mapped[list["ReviewDecision"]] = relationship(back_populates="lesson", cascade="all, delete-orphan", passive_deletes=True)


class LessonFile(Base):
    """Un file di una lezione con storage "db". name è il percorso relativo alla lezione
    (posix, senza il prefisso storico _state/). I testi hanno content; i media (audio,
    immagini) hanno media_path, relativo alla cartella media, e content NULL."""
    __tablename__ = "lesson_files"
    __table_args__ = (UniqueConstraint("lesson_id", "name", name="uq_lesson_files_lesson_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(1024))
    content: Mapped[Optional[bytes]] = mapped_column(LargeBinary, nullable=True)
    media_path: Mapped[Optional[str]] = mapped_column(String(1024), nullable=True)
    size: Mapped[int] = mapped_column(Integer, default=0)
    sha256: Mapped[str] = mapped_column(String(64), default="")
    mtime: Mapped[float] = mapped_column(Float, default=0.0)


class PhaseRun(Base):
    """Ultimo stato registrato di una fase (da manifest.json phase_records)."""
    __tablename__ = "phase_runs"
    __table_args__ = (UniqueConstraint("lesson_id", "phase", name="uq_phase_runs_lesson_phase"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), index=True)
    phase: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(32))
    source_fingerprint: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    processor_version: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    stale_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    started_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    finished_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    lesson: Mapped[Lesson] = relationship(back_populates="phase_runs")


class Issue(Base):
    """Issue scientifica o ASR prodotta dalla review. issue_id è l'id esterno (del file)."""
    __tablename__ = "issues"
    __table_args__ = (UniqueConstraint("lesson_id", "issue_id", name="uq_issues_lesson_issue"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), index=True)
    issue_id: Mapped[str] = mapped_column(String(256))
    kind: Mapped[str] = mapped_column(String(32), default="science")
    type: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    severity: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)

    lesson: Mapped[Lesson] = relationship(back_populates="issues")


class ReviewDecision(Base):
    """Decisione del ledger. issue_id è l'id esterno: una decisione può riferirsi a
    un'issue ASR o a un'issue non più presente nel file. reverted_at marca le decisioni
    annullate (restano per storico, non sono esportate in review_decisions.json)."""
    __tablename__ = "review_decisions"
    __table_args__ = (Index("ix_review_decisions_lesson_active", "lesson_id", "reverted_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"))
    issue_id: Mapped[str] = mapped_column(String(256), index=True)
    decision: Mapped[str] = mapped_column(String(32))
    resolved_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    resolved_by: Mapped[str] = mapped_column(String(64), default="user")
    timestamp: Mapped[str] = mapped_column(String(64))
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    original_context: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    anchor: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    channel: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    actor: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    reverted_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    lesson: Mapped[Lesson] = relationship(back_populates="decisions")


class LlmCall(Base):
    """Un tentativo di chiamata LLM (una riga di llm_debug.log). payload conserva la riga
    completa, così 'rt cost' produce lo stesso report leggendo dal DB."""
    __tablename__ = "llm_calls"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_id: Mapped[Optional[int]] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), nullable=True, index=True)
    execution_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True, index=True)
    request_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    job: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    unit_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    route_role: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    provider: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    model: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    cached_input_tokens: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    input_tokens: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    output_tokens: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    reasoning_tokens: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    total_tokens: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    estimated_cost: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    status: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    failure_class: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    timestamp: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class Setting(Base):
    """Impostazione chiave/valore JSON (non segreta: i segreti vivono nel SecretStore)."""
    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(256), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class StateDocument(Base):
    """Documento JSON di stato che prima viveva in un file (stato del daemon Telegram:
    sessioni attive, registro, coda issue, feedback atteso...). key è il percorso assoluto
    del file originale, così ogni modulo mantiene la propria struttura dati."""
    __tablename__ = "state_documents"

    key: Mapped[str] = mapped_column(String(1024), primary_key=True)
    payload: Mapped[Any] = mapped_column(JSON, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class Job(Base):
    """Job persistente della coda (fase D). active_lesson vale lesson_path solo mentre il job
    è in esecuzione ed è UNIQUE: il DB stesso impedisce due job mutanti sulla stessa lezione
    (NULL per i job fermi o conclusi, che non si contano). lease_until è la scadenza del
    lease del worker: un job 'running' con lease scaduto torna in coda."""
    __tablename__ = "jobs"
    __table_args__ = (Index("ix_jobs_state_created", "state", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    type: Mapped[str] = mapped_column(String(64))
    state: Mapped[str] = mapped_column(String(32))
    lesson_path: Mapped[Optional[str]] = mapped_column(DataRelativePath(), nullable=True, index=True)
    active_lesson: Mapped[Optional[str]] = mapped_column(DataRelativePath(), nullable=True, unique=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    result: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    progress: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    decision: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, default=3)
    worker_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    lease_until: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    cancel_requested: Mapped[bool] = mapped_column(Boolean, default=False)
    dismissed: Mapped[bool] = mapped_column(Boolean, default=False)
    created_by: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    # Job fallito di cui questo è il nuovo tentativo ('Riprova', RT4-FA1)
    retry_of: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)

    events: Mapped[list["JobEvent"]] = relationship(back_populates="job", cascade="all, delete-orphan", passive_deletes=True)


class JobEvent(Base):
    """Evento di rt/services/events.py serializzato (più gli eventi di ciclo di vita del job).
    L'id crescente è il cursore per chi segue il job (CLI --queue, API/SSE)."""
    __tablename__ = "job_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    job_id: Mapped[str] = mapped_column(ForeignKey("jobs.id", ondelete="CASCADE"), index=True)
    type: Mapped[str] = mapped_column(String(64))
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    job: Mapped[Job] = relationship(back_populates="events")


class Worker(Base):
    """Worker attivo o passato: last_seen è il battito, così CLI e daemon sanno se c'è un
    worker vivo (altrimenti eseguono in processo)."""
    __tablename__ = "workers"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    hostname: Mapped[str] = mapped_column(String(256), default="")
    pid: Mapped[int] = mapped_column(Integer, default=0)
    platform: Mapped[str] = mapped_column(String(32), default="")
    job_types: Mapped[list[str]] = mapped_column(JSON, default=list)
    # RT4-G1: cosa sa fare oltre ai tipi di job, es. {"stt": "macparakeet"}; NULL = worker di
    # prima della G1, considerato capace di tutto
    capabilities: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    current_job_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    last_seen: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    stopped_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class RecallSession(Base):
    """Sessione di Active Recall, dalla web app (channel "web") o sul bot Telegram
    (channel "telegram"). È il registro condiviso delle sessioni: il daemon Telegram lo
    aggiorna quando una sessione parte o si chiude, l'API lo legge. state: active | ended
    (chiusa da chi la stava usando) | interrupted (chiusa dall'app mentre era su Telegram).
    Gli orari sono ISO locali come answered_at del recall_bank, per contare le risposte date
    durante la sessione.
    Una sessione per materia (subject valorizzato, lesson_path vuoto) pesca le domande da tutte
    le lezioni della materia: question_ids sono allora "<id lezione>:<id domanda>"."""
    __tablename__ = "recall_sessions"
    __table_args__ = (Index("ix_recall_sessions_state_channel", "state", "channel"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_path: Mapped[str] = mapped_column(DataRelativePath(), index=True)
    subject: Mapped[Optional[str]] = mapped_column(String(128), nullable=True, index=True)
    channel: Mapped[str] = mapped_column(String(16))
    state: Mapped[str] = mapped_column(String(16))
    qtype: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    chat_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    thread_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    question_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    summary: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    started_at: Mapped[str] = mapped_column(String(64))
    ended_at: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    ended_by: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)


class StudyHighlight(Base):
    """Evidenziazione fatta nello Studio su un'unità (4.2.2): non cambia il documento e non
    entra negli export. source è la serializzazione di web-highlighter (startMeta, endMeta,
    text, id); color è l'indice 0–4 dei colori dell'evidenziatore."""
    __tablename__ = "study_highlights"
    __table_args__ = (Index("ix_study_highlights_lesson_unit", "lesson_id", "unit_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"))
    unit_id: Mapped[str] = mapped_column(String(64))
    color: Mapped[int] = mapped_column(Integer, default=0)
    source: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class StudyNote(Base):
    """Nota dello Studio (Verifica o Chiedi) su un passaggio di un'unità (4.2.4)."""
    __tablename__ = "study_notes"
    __table_args__ = (Index("ix_study_notes_lesson_unit", "lesson_id", "unit_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"))
    unit_id: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(32))  # "verifica" | "chiedi" | "chat"
    anchor: Mapped[dict[str, Any]] = mapped_column(JSON)
    unit_fingerprint: Mapped[str] = mapped_column(String(64), default="")
    request: Mapped[str] = mapped_column(Text, default="")
    response: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    model: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    cost: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    applied_decision_id: Mapped[Optional[int]] = mapped_column(ForeignKey("review_decisions.id", ondelete="SET NULL"), nullable=True)


class StudyUnit(Base):
    """Stato e ultime letture di un'unità: le righe restano anche se la scaletta cambia."""
    __tablename__ = "study_units"

    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), primary_key=True)
    unit_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    status: Mapped[str] = mapped_column(String(16), default="da-imparare")
    status_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    last_read_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class TelegramCommand(Base):
    """Richiesta dell'app al bot Telegram (avvia o interrompi una sessione di recall): il
    daemon le esegue in ordine e ne scrive l'esito. state: pending | done | failed."""
    __tablename__ = "telegram_commands"
    __table_args__ = (Index("ix_telegram_commands_state", "state", "id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kind: Mapped[str] = mapped_column(String(32))
    lesson_path: Mapped[Optional[str]] = mapped_column(DataRelativePath(), nullable=True, index=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    state: Mapped[str] = mapped_column(String(16), default="pending")
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_by: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    processed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class CalendarTemplateEntry(Base):
    """Slot dell'orario della settimana tipo (con data di inizio validità)."""
    __tablename__ = "calendar_template_entries"
    __table_args__ = (
        Index("ix_calendar_template_valid_day", "valid_from", "day_of_week"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    valid_from: Mapped[str] = mapped_column(String(10), default="2000-01-01")
    # Prima data in cui l'ora non vale piu' (esclusa); None = ancora valida.
    valid_to: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    day_of_week: Mapped[int] = mapped_column(Integer)
    start_time: Mapped[str] = mapped_column(String(8))
    end_time: Mapped[str] = mapped_column(String(8))
    materia: Mapped[str] = mapped_column(String(256))
    docente: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class CalendarOverride(Base):
    """Modifica all'orario di una settimana precisa (aggiunta, tolta o spostata solo quella settimana)."""
    __tablename__ = "calendar_overrides"
    __table_args__ = (
        Index("ix_calendar_overrides_date", "date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    date: Mapped[str] = mapped_column(String(10))
    template_entry_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("calendar_template_entries.id", ondelete="CASCADE"), nullable=True
    )
    action: Mapped[str] = mapped_column(String(32))
    start_time: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    end_time: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    materia: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    docente: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class CalendarDayState(Base):
    """Stato dell'intera giornata (es. nonseguita, saltare, annullata) e note del giorno."""
    __tablename__ = "calendar_day_states"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    date: Mapped[str] = mapped_column(String(10), unique=True, index=True)
    status: Mapped[str] = mapped_column(String(32), default="", server_default="")
    note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class CalendarEntryState(Base):
    """Stato puntuale di un'ora del calendario, note e collegamento lezione."""
    __tablename__ = "calendar_entry_states"
    __table_args__ = (
        Index("ix_calendar_entry_states_date_key", "date", "entry_key", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    date: Mapped[str] = mapped_column(String(10))
    entry_key: Mapped[str] = mapped_column(String(128))
    template_entry_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("calendar_template_entries.id", ondelete="CASCADE"), nullable=True
    )
    override_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("calendar_overrides.id", ondelete="CASCADE"), nullable=True
    )
    status: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    lesson_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("lessons.id", ondelete="SET NULL"), nullable=True, index=True
    )
    manual_link: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)



class Subject(Base):
    """Materia registrata, conservando la grafia scelta dall'utente."""
    __tablename__ = "subjects"

    nome: Mapped[str] = mapped_column(String(256), primary_key=True)
    creata_il: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class SubjectTeacher(Base):
    __tablename__ = "subject_teachers"

    materia: Mapped[str] = mapped_column(String(256), primary_key=True)
    nome: Mapped[str] = mapped_column(String(256), primary_key=True)
    creata_il: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class LessonSummaryCache(Base):
    """Vetrina persistente dei riepiloghi delle lezioni (elenco rapido all'avvio)."""
    __tablename__ = "lesson_summary_cache"

    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(128))
    schema: Mapped[int] = mapped_column(Integer, default=1)
    summary: Mapped[dict[str, Any]] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class StudyChatMessage(Base):
    """Messaggio della chat dello Studio associata a una lezione."""
    __tablename__ = "study_chat_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(16))  # "user" | "assistant"
    content: Mapped[str] = mapped_column(Text, default="")
    images: Mapped[list[str]] = mapped_column(JSON, default=list)
    unit_id: Mapped[str] = mapped_column(String(64), default="")
    model: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    cost: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    saved_note_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("study_notes.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class LlmDeferred(Base):
    """Cache e stato delle chiamate LLM in modalità batch differita."""
    __tablename__ = "llm_deferred"
    __table_args__ = (
        Index("ix_llm_deferred_job_state", "job_id", "state"),
        Index("ix_llm_deferred_batch_state", "batch_id", "state"),
    )

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    job_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, index=True)
    lesson_path: Mapped[Optional[str]] = mapped_column(DataRelativePath(), nullable=True, index=True)
    batch_id: Mapped[Optional[str]] = mapped_column(String(256), nullable=True, index=True)
    provider: Mapped[str] = mapped_column(String(64))
    model: Mapped[str] = mapped_column(String(256))
    credential_ref: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    base_url: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    request: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    state: Mapped[str] = mapped_column(String(32), default="pending", index=True)
    response: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)
