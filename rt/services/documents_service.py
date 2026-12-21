"""Aggiornamento automatico dei documenti: un job per lezione e debounce persistente."""
import json
import time

from rt.core.lesson_lock import lesson_lock
from rt.core.lesson_paths import lesson_path
from rt.services.context import phase_scope
from rt.storage import fs

# Decisioni della Verifica, immagini, ripristini: il documento si aggiorna quasi subito.
DEBOUNCE_SECONDS = 3.0
# Modifiche nell'editor: una sola riscrittura quando l'utente smette di scrivere.
EDIT_DEBOUNCE_SECONDS = 30.0
STATE_FILE = "documents.json"


class DocumentsDeferred(Exception):
    """Il debounce non è ancora scaduto: il worker rimette il job in coda senza bloccarsi."""

    def __init__(self, not_before: float):
        self.not_before = float(not_before)
        super().__init__(f"documents deferred until {self.not_before}")


def _load(lesson_dir):
    path = lesson_path(lesson_dir, STATE_FILE)
    if not fs.isfile(path):
        return {}
    with fs.open(path, "r", encoding="utf-8") as stream:
        return json.load(stream)


def _save(lesson_dir, state):
    path = lesson_path(lesson_dir, STATE_FILE)
    with fs.open(path + ".tmp", "w", encoding="utf-8") as stream:
        json.dump(state, stream, ensure_ascii=False)
    fs.replace(path + ".tmp", path)


def _ready(lesson_dir):
    return fs.isdir(lesson_dir) and all(fs.isfile(lesson_path(lesson_dir, name))
        for name in ("draft.json", "outline.json", "segments.json", "info.yaml"))


def ensure_documents_queued(lesson_dir, queue=None, not_before=None):
    """Riprende anche un cambio arrivato fra la scrittura e la fine del job precedente."""
    if not _ready(lesson_dir):
        return None
    from rt.db.engine import get_database
    from rt.services.jobs import DbJobQueue, JobState
    with lesson_lock(lesson_dir):
        state = _load(lesson_dir)
        if not state or state.get("version") == state.get("written_version"):
            return None
        db = get_database() if queue is None else None
        if queue is None and db is None:
            return None  # il comando CLI senza DB continua a scrivere con rt build
        queue = queue or DbJobQueue(db)
        if not_before is None and state.get("changed_at") is not None:
            not_before = _due_at(state)
        active = queue.list(state=[JobState.QUEUED.value, JobState.RUNNING.value],
                            lesson_id=lesson_dir, job_type="documents")
        if active:
            if active[0].state == JobState.QUEUED.value and not_before is not None:
                queue.set_not_before(active[0].id, not_before)
            return active[0].id
        payload = {"not_before": float(not_before)} if not_before is not None else {}
        return queue.enqueue("documents", lesson_dir, payload, created_by="documents")


def _due_at(state) -> float:
    due = state.get("due_at")
    return float(due) if due is not None else float(state["changed_at"]) + DEBOUNCE_SECONDS


def request_documents(lesson_dir, delay: float | None = None):
    """Segna l'ultimo cambio sotto lo stesso lock di decisione o salvataggio."""
    if not _ready(lesson_dir):
        return None
    with lesson_lock(lesson_dir):
        now = time.time()
        if delay is None:
            delay = DEBOUNCE_SECONDS
        state = _load(lesson_dir)
        state.update(changed_at=now, due_at=now + delay, version=state.get("version", 0) + 1)
        _save(lesson_dir, state)
        return ensure_documents_queued(lesson_dir, not_before=now + delay)


def run_documents(lesson_dir, ctx=None):
    """Controlla il debounce senza bloccare il worker; se manca ancora tempo solleva DocumentsDeferred."""
    from rt.pipeline.build import write_automatic_documents
    from rt.core.process_lock import LessonBusy, lesson_work_lock
    with phase_scope(ctx, "build") as scope:
        if ctx:
            ctx.check_cancelled()
        with lesson_lock(lesson_dir):
            state = _load(lesson_dir)
            if not state or state.get("version") == state.get("written_version"):
                return scope.complete({"status": "updated", "skipped": True, "lesson_dir": lesson_dir})
            due_at = _due_at(state)
            remaining = due_at - time.time()
            if remaining > 0:
                raise DocumentsDeferred(due_at)
            try:
                # Il lock di lavorazione copre la scrittura, non il debounce.
                with lesson_work_lock(lesson_dir):
                    result = write_automatic_documents(lesson_dir)
                    state["written_version"] = state["version"]
                    _save(lesson_dir, state)
                    return scope.complete(result)
            except LessonBusy:
                raise DocumentsDeferred(time.time() + 0.5)


def flush_pending_documents(lesson_dir, *, only_if_final_exists: bool = False) -> bool:
    """Se ci sono modifiche in attesa per i documenti finali, li scrive subito in modo sincrono.
    Con only_if_final_exists=True lascia in anteprima le lezioni mai finalizzate."""
    if not _ready(lesson_dir) or not documents_pending(lesson_dir):
        return False
    if only_if_final_exists and not fs.isfile(lesson_path(lesson_dir, "rielaborato.md")):
        return False
    from rt.pipeline.build import write_automatic_documents
    from rt.core.process_lock import LessonBusy, lesson_work_lock
    with lesson_lock(lesson_dir):
        if not documents_pending(lesson_dir):
            return False
        if only_if_final_exists and not fs.isfile(lesson_path(lesson_dir, "rielaborato.md")):
            return False
        try:
            with lesson_work_lock(lesson_dir):
                write_automatic_documents(lesson_dir)
                mark_documents_written(lesson_dir)
                return True
        except LessonBusy:
            return False


def documents_pending(lesson_dir):
    """Anche una nuova verifica può aver cambiato soltanto il registro degli errori."""
    state = _load(lesson_dir)
    return bool(state and state.get("version") != state.get("written_version"))


def mark_documents_written(lesson_dir):
    """La build esplicita ha già soddisfatto il lavoro derivato accodato."""
    from rt.db.engine import get_database
    from rt.services.jobs import DbJobQueue
    with lesson_lock(lesson_dir):
        state = _load(lesson_dir)
        if state:
            state["written_version"] = state["version"]
            _save(lesson_dir, state)
        db = get_database()
        if db:
            DbJobQueue(db).complete_queued_documents(lesson_dir)
