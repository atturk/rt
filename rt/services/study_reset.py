"""Bussola e stati di studio quando la lezione si rifà.

Rifare la scaletta (tutte le fasi, Ricostruisci, revisione della scaletta) cambia le unità dietro
gli stessi numeri: «1.1» diventa un'altra unità. Le previsioni,
la sessione e gli stati non si spostano sulle unità nuove: restano nella versione di prima
(cartella history/ della voce attuale, con study_status.json per gli stati del database) e la
lezione riparte da zero. Estendi conserva numeri e titoli delle unità esistenti e aggiunge solo
unità nuove: lì, come nella rielaborazione di singole unità, bussola e stati restano.
"""
import json
import os
from typing import Optional

from rt.core.lesson_paths import lesson_path
from rt.storage import fs

STATUS_FILE = "study_status.json"
STUDY_FILES = ("study_predictions.json", "study_sessions.json", STATUS_FILE)


def _lesson_id(lesson_dir: str) -> Optional[int]:
    """Solo lettura: non indicizza la lezione (si chiama anche dentro altre transazioni)."""
    try:
        from sqlalchemy import select
        from rt.db.engine import get_database
        from rt.db.models import Lesson
        from rt.db.session import read_scope
        db = get_database()
        if db is None:
            return None
        real = os.path.realpath(os.path.abspath(lesson_dir))
        with read_scope(db) as session:
            return session.scalar(select(Lesson.id).where(Lesson.path.in_({real, lesson_dir})))
    except Exception:  # noqa: BLE001 - senza database gli stati non si salvano, il resto sì
        return None


def export_statuses(lesson_dir: str) -> None:
    """Scrive gli stati del database nella cartella della lezione, per le fotografie."""
    lesson_id = _lesson_id(lesson_dir)
    if lesson_id is None:
        return
    from rt.services.study_progress_service import list_units
    rows = [{"unit_id": r["unit_id"], "status": r["status"],
             "status_at": r["status_at"].isoformat() if r["status_at"] else None,
             "last_read_at": r["last_read_at"].isoformat() if r["last_read_at"] else None}
            for r in list_units(lesson_id)]
    path = lesson_path(lesson_dir, STATUS_FILE)
    if not rows:
        if fs.isfile(path):
            fs.remove(path)
        return
    with fs.open(path + ".tmp", "w", encoding="utf-8") as stream:
        json.dump(rows, stream, ensure_ascii=False, indent=2)
    fs.replace(path + ".tmp", path)


def import_statuses(lesson_dir: str) -> None:
    """Dopo il ripristino di una fotografia: gli stati del database tornano quelli del file."""
    lesson_id = _lesson_id(lesson_dir)
    if lesson_id is None:
        return
    path = lesson_path(lesson_dir, STATUS_FILE)
    rows = []
    if fs.isfile(path):
        with fs.open(path, encoding="utf-8") as stream:
            rows = json.load(stream)
    _replace_rows(lesson_id, rows)


def _replace_rows(lesson_id: int, rows) -> None:
    from datetime import datetime
    from sqlalchemy import delete
    from rt.db.engine import get_database
    from rt.db.models import StudyUnit
    from rt.db.session import session_scope

    def parse(value):
        return datetime.fromisoformat(value).replace(tzinfo=None) if value else None
    with session_scope(get_database()) as session:
        session.execute(delete(StudyUnit).where(StudyUnit.lesson_id == lesson_id))
        for row in rows:
            session.add(StudyUnit(lesson_id=lesson_id, unit_id=row["unit_id"], status=row["status"],
                                  status_at=parse(row.get("status_at")), last_read_at=parse(row.get("last_read_at"))))


def _keep_in_current_version(lesson_dir: str) -> None:
    """La voce attuale delle versioni è la lezione di prima: le si danno bussola e stati di adesso."""
    from rt.core import update_history
    versions = update_history._versions(lesson_dir)
    if not versions:
        return
    snapshot = versions[0]["snapshot"]
    history = os.path.join(lesson_dir, "history", snapshot["timestamp"])
    for name in STUDY_FILES:
        source = lesson_path(lesson_dir, name)
        present = fs.isfile(source)
        snapshot["files"][name] = present
        if present:
            fs.makedirs(history, exist_ok=True)
            fs.copy2(source, os.path.join(history, name))
    update_history._save_versions(lesson_dir, versions)


def _units(outline) -> list:
    return [(u.id, u.title) for m in outline.macro_sections for u in m.units]


def outline_replaced(lesson_dir: str, previous, outline) -> bool:
    """Chiamata prima di scrivere una scaletta nuova. True se bussola e stati sono ripartiti da zero."""
    # Solo unità aggiunte (Estendi): quelle di prima sono ancora lì, con numero e titolo.
    if previous is None or set(_units(previous)) <= set(_units(outline)):
        return False
    lesson_id = _lesson_id(lesson_dir)
    has_files = any(fs.isfile(lesson_path(lesson_dir, n)) for n in STUDY_FILES[:2])
    if not has_files and lesson_id is None:
        return False
    export_statuses(lesson_dir)
    _keep_in_current_version(lesson_dir)
    for name in STUDY_FILES:
        path = lesson_path(lesson_dir, name)
        if fs.isfile(path):
            fs.remove(path)
    if lesson_id is not None:
        _replace_rows(lesson_id, [])
    return True
