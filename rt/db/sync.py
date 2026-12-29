"""
rt.db.sync
Import iniziale delle lezioni già presenti per preservare l'indice, dual-write per le lezioni
ancora in storage a cartelle e funzioni di confronto usate dai test di migrazione.

I file restano la fonte di verità per lezione, fasi e issue: questo modulo li legge e non li
modifica mai. Il ledger delle decisioni si importa solo se review_decisions.json è cambiato
rispetto all'ultima copia nota al DB (hash in Lesson.ledger_sha).
"""
import hashlib
import logging
import os
import threading
from contextlib import contextmanager
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from rt.db.engine import Database, get_database
from rt.db.models import Lesson
from rt.db.repositories import (
    DECISION_FIELDS, DecisionRepository, IssueRepository, LessonRepository,
    PhaseRunRepository, normalize_lesson_path,
)
from rt.db.session import session_scope
from rt.storage import fs

logger = logging.getLogger(__name__)

MISSING_LEDGER_SHA = "missing"
_local = threading.local()
_warned_dual_write = False


# ---------------------------------------------------------------- lettura dei file

def is_sample_info(info: Dict[str, Any]) -> bool:
    """True se info.yaml marca la lezione come lezione di esempio."""
    return str(info.get("esempio") or "").strip().lower() in ("true", "1", "yes", "si", "sì")


def lesson_fields_from_files(lesson_dir: str) -> Optional[Dict[str, Any]]:
    """Campi di Lesson da info.yaml, oppure None se la cartella non è una lezione."""
    from rt.core.lesson_paths import lesson_path
    from rt.core.state import read_info_yaml
    yaml_path = lesson_path(lesson_dir, "info.yaml")
    if not fs.isfile(yaml_path):
        return None
    info = read_info_yaml(yaml_path)
    sample = is_sample_info(info)
    return {
        "folder_name": os.path.basename(normalize_lesson_path(lesson_dir)),
        "data": str(info.get("data", "")),
        "materia": "" if sample else str(info.get("materia", "")).strip().upper(),
        "docente": "" if sample else str(info.get("docente") or "").strip(),
        "titolo": str(info.get("titolo", "")),
        "argomenti": str(info.get("argomenti", "")),
        "workflow_state": str(info.get("fase_corrente", "") or info.get("stato", "")),
        "is_sample": sample,
    }


def phase_runs_from_files(lesson_dir: str) -> Dict[str, Dict[str, Any]]:
    from rt.core.manifest import load_manifest
    manifest = load_manifest(lesson_dir)
    runs: Dict[str, Dict[str, Any]] = {}
    for phase, rec in ((manifest.phase_records if manifest else {}) or {}).items():
        if phase == "review_science" or not isinstance(rec, dict):
            continue  # alias storico di "review" (vedi load_manifest)

        def _s(key):
            value = rec.get(key)
            return None if value is None else str(value)

        runs[phase] = {
            "status": str(rec.get("status") or "UNKNOWN"),
            "source_fingerprint": _s("source_fingerprint"),
            "processor_version": _s("processor_version"),
            "stale_reason": _s("stale_reason"),
            "started_at": _s("started_at"),
            "finished_at": _s("updated_at"),
        }
    return runs


def issues_from_files(lesson_dir: str, *, migrate_review: bool = True) -> Dict[str, Dict[str, Any]]:
    from rt.pipeline.review import load_science_issues
    try:
        issues = load_science_issues(lesson_dir, _migrate=migrate_review)
    except Exception as exc:
        logger.warning("science_issues.json illeggibile in %s: %s", lesson_dir, exc)
        return {}
    out: Dict[str, Dict[str, Any]] = {}
    for iss in issues:
        type_value = getattr(iss.type, "value", str(iss.type))
        out[iss.id] = {
            "kind": "asr" if str(type_value).startswith("ERR_ASR") else "science",
            "type": type_value,
            "severity": getattr(iss.severity, "value", str(iss.severity)),
            "payload": iss.model_dump(mode="json"),
        }
    return out


def decisions_from_files(lesson_dir: str, strict: bool = True) -> List[Dict[str, Any]]:
    from rt.pipeline.ledger import load_ledger
    return [d.model_dump(mode="json") for d in load_ledger(lesson_dir, strict=strict).decisions]


# ---------------------------------------------------------------- import nel DB

def import_ledger(session: Session, lesson: Lesson, lesson_dir: str, force: bool = False,
                  *, strict: bool = False) -> bool:
    """Importa review_decisions.json se diverso dall'ultima copia nota. True se importato."""
    from rt.pipeline.ledger import UnreadableLedger, parse_ledger, read_ledger_bytes

    try:
        raw = read_ledger_bytes(lesson_dir)
        sha = MISSING_LEDGER_SHA if raw is None else hashlib.sha256(raw).hexdigest()
        if not force and lesson.ledger_sha == sha:
            return False
        ledger = parse_ledger(raw)
    except UnreadableLedger as exc:
        if strict:
            raise
        logger.warning("%s (%s)", exc, lesson_dir)
        return False
    DecisionRepository(session).replace_active(lesson, [d.model_dump(mode="json") for d in ledger.decisions])
    lesson.ledger_sha = sha
    return True


def sync_lesson(session: Session, lesson_dir: str, *, strict_ledger: bool = False,
                migrate_review: bool = True) -> Optional[Lesson]:
    """Porta nel DB lo stato dei file di una lezione. None se non è una lezione."""
    fields = lesson_fields_from_files(lesson_dir)
    if fields is None:
        return None
    repo = LessonRepository(session)
    lesson = repo.get_or_create(lesson_dir)
    if lesson.is_sample and not fields.get("is_sample"):
        fields = {**fields, "is_sample": True, "materia": "", "docente": ""}
    repo.update_fields(lesson, fields)
    PhaseRunRepository(session).replace_for_lesson(lesson, phase_runs_from_files(lesson_dir))
    IssueRepository(session).replace_for_lesson(lesson, issues_from_files(lesson_dir, migrate_review=migrate_review))
    import_ledger(session, lesson, lesson_dir, strict=strict_ledger)
    from rt.db.llm_calls import import_log_if_empty
    import_log_if_empty(session, lesson)
    return lesson


def lesson_dirs(lessons_root: str) -> List[str]:
    from rt.core.lesson_index import scan_lessons
    return [e.lesson_dir for e in scan_lessons(lessons_root)]


def sync_all(db: Database, lessons_root: str) -> Dict[str, Any]:
    """Import iniziale: indicizza le lezioni correnti già presenti, una transazione per lezione."""
    result = {"synced": 0, "errors": []}
    for lesson_dir in lesson_dirs(lessons_root):
        try:
            with session_scope(db) as session:
                if sync_lesson(session, lesson_dir) is not None:
                    result["synced"] += 1
        except Exception as exc:
            result["errors"].append(f"{os.path.basename(lesson_dir)}: {exc}")
    return result


# ---------------------------------------------------------------- dual-write

@contextmanager
def suspend_dual_write():
    """Dentro una transazione che già aggiorna la lezione (ledger_store) il dual-write
    annidato aprirebbe una seconda transazione in attesa della prima."""
    previous = getattr(_local, "active", False)
    _local.active = True
    try:
        yield
    finally:
        _local.active = previous


def dual_write_lesson(lesson_dir: str) -> None:
    """Aggiorna il DB dopo una scrittura dei file di stato. Mai bloccante: senza DB non fa
    nulla, e un errore del DB diventa un avviso nei log (i file restano la verità)."""
    global _warned_dual_write
    if getattr(_local, "active", False):
        return
    db = get_database()
    if db is None:
        return
    _local.active = True
    try:
        with session_scope(db) as session:
            sync_lesson(session, lesson_dir)
    except Exception as exc:
        if not _warned_dual_write:
            _warned_dual_write = True
            logger.warning("Aggiornamento del database non riuscito (i file restano validi): %s", exc)
    finally:
        _local.active = False


def relocate_lesson(old_dir: str, new_dir: str) -> None:
    """La cartella è stata rinominata o spostata (rt build): la riga Lesson segue la cartella,
    così l'id della lezione (usato dall'API) e lo storico restano gli stessi. Mai bloccante."""
    db = get_database()
    if db is None:
        return
    try:
        with session_scope(db) as session:
            repo = LessonRepository(session)
            lesson = repo.get_by_path(old_dir)
            if lesson is None or repo.get_by_path(new_dir) is not None:
                return
            old_path = lesson.path
            lesson.path = normalize_lesson_path(new_dir)
            lesson.folder_name = os.path.basename(lesson.path)
            relocate_path_keyed_rows(session, old_path, lesson.path)
    except Exception as exc:
        logger.warning("Aggiornamento del percorso della lezione nel database non riuscito: %s", exc)


def relocate_path_keyed_rows(session: Session, old: str, new: str) -> None:
    """Le righe legate alla lezione per percorso (le stesse che purge_lesson_records toglie)
    seguono la cartella: senza, i job della lezione rinominata sparivano dal suo elenco.
    Chiamata nella stessa transazione che cambia Lesson.path (qui e in storage.fs)."""
    from sqlalchemy import or_, select, update
    from rt.db.models import Job, RecallSession, Setting, StateDocument, TelegramCommand
    from rt.services.prompt_settings import extra_keys
    for model in (Job, RecallSession, TelegramCommand):
        session.execute(update(model).where(model.lesson_path == old).values(lesson_path=new))
    session.execute(update(Job).where(Job.active_lesson == old).values(active_lesson=new))
    for old_key, new_key in zip(extra_keys(old), extra_keys(new)):
        row = session.get(Setting, old_key)
        if row is not None and session.get(Setting, new_key) is None:
            row.key = new_key
    prefix = old + os.sep
    for doc in session.scalars(select(StateDocument).where(
            or_(StateDocument.key == old, StateDocument.key.startswith(prefix)))):
        doc.key = new + doc.key[len(old):]


def lesson_dir_of_state_file(path: str) -> str:
    """Cartella della lezione per un file di stato (radice o sottocartella _state/)."""
    from rt.core.lesson_paths import STATE_SUBDIR
    parent = os.path.dirname(os.path.abspath(path))
    return os.path.dirname(parent) if os.path.basename(parent) == STATE_SUBDIR else parent


# ---------------------------------------------------------------- confronto

def check_lesson(session: Session, lesson_dir: str) -> List[str]:
    name = os.path.basename(normalize_lesson_path(lesson_dir))
    fields = lesson_fields_from_files(lesson_dir)
    lesson = LessonRepository(session).get_by_path(lesson_dir)
    if fields is None:
        return [f"{name}: info.yaml mancante"] if lesson is not None else []
    if lesson is None:
        return [f"{name}: lezione assente dal database"]
    diffs = [f"{name}: {k} = {getattr(lesson, k)!r} nel DB, {v!r} nei file"
             for k, v in fields.items() if getattr(lesson, k) != v]
    db_runs = {p: {k: getattr(r, k) for k in ("status", "source_fingerprint")}
               for p, r in PhaseRunRepository(session).for_lesson(lesson).items()}
    file_runs = {p: {k: r[k] for k in ("status", "source_fingerprint")}
                 for p, r in phase_runs_from_files(lesson_dir).items()}
    if db_runs != file_runs:
        diffs.append(f"{name}: stato delle fasi diverso (DB {sorted(db_runs)} / file {sorted(file_runs)})")
    if set(IssueRepository(session).for_lesson(lesson)) != set(issues_from_files(lesson_dir)):
        diffs.append(f"{name}: elenco delle issue diverso")
    db_decisions = [{k: getattr(d, k) for k in DECISION_FIELDS} for d in DecisionRepository(session).active(lesson)]
    file_decisions = [{k: d.get(k) for k in DECISION_FIELDS} for d in decisions_from_files(lesson_dir)]
    if db_decisions != file_decisions:
        diffs.append(f"{name}: decisioni diverse ({len(db_decisions)} nel DB, {len(file_decisions)} in review_decisions.json)")
    return diffs


def check_all(db: Database, lessons_root: str) -> List[str]:
    """rt db check: differenze tra DB e file (lista vuota = allineati)."""
    diffs: List[str] = []
    dirs = lesson_dirs(lessons_root)
    on_disk = {normalize_lesson_path(d) for d in dirs}
    with session_scope(db) as session:
        for lesson_dir in dirs:
            try:
                diffs.extend(check_lesson(session, lesson_dir))
            except Exception as exc:
                diffs.append(f"{os.path.basename(lesson_dir)}: errore di lettura ({exc})")
        for lesson in LessonRepository(session).list_all(under_root=lessons_root):
            if lesson.path not in on_disk:
                diffs.append(f"{lesson.folder_name}: nel database ma la cartella non esiste più")
    return diffs
