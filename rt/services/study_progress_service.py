"""Stato di studio nel database, indipendente dai documenti della lezione."""
from datetime import datetime, timezone
from typing import Literal, NamedTuple, Optional

from sqlalchemy import select

from rt.db.engine import get_database
from rt.db.models import StudyUnit, utcnow
from rt.db.session import read_scope, session_scope
from rt.services import study_changes
from rt.services.errors import NotFound

StudyStatus = str
DEFAULT_STATUSES = ("da-imparare", "in-apprendimento", "appreso", "ignorata")
STATUSES = DEFAULT_STATUSES


def custom_statuses() -> list[dict]:
    try:
        from rt.core.config import load_config
        cfg = load_config()
        return [s.model_dump() if hasattr(s, "model_dump") else dict(s) for s in getattr(cfg.ui, "study_statuses", [])]
    except Exception:
        return []


def valid_statuses() -> set[str]:
    return set(DEFAULT_STATUSES) | {s["id"] for s in custom_statuses() if isinstance(s, dict) and "id" in s}


def delete_status_and_reassign(status_id: str) -> int:
    """Riporta a in-apprendimento tutte le unità con lo stato eliminato."""
    db = get_database()
    if db is None:
        return 0
    with session_scope(db) as session:
        units = list(session.scalars(select(StudyUnit).where(StudyUnit.status == status_id)))
        count = len(units)
        for u in units:
            u.status = "in-apprendimento"
            u.status_at = utcnow()
    study_changes.announce()
    return count


def count_units_with_status(status_id: str) -> int:
    db = get_database()
    if db is None:
        return 0
    with read_scope(db) as session:
        return len(list(session.scalars(select(StudyUnit).where(StudyUnit.status == status_id))))


def _at(value):
    return value.replace(tzinfo=timezone.utc) if value is not None else None


def _row(row: StudyUnit) -> dict:
    return {"unit_id": row.unit_id, "status": row.status,
            "status_at": _at(row.status_at), "last_read_at": _at(row.last_read_at)}


def list_units(lesson_id: int, *, db=None) -> list[dict]:
    with read_scope(db or get_database()) as session:
        return [_row(row) for row in session.scalars(select(StudyUnit).where(
            StudyUnit.lesson_id == lesson_id).order_by(StudyUnit.unit_id))]


def current_unit_ids(lesson_dir: str) -> set[str]:
    """La scaletta attuale, anche quando la rielaborazione non è ancora pronta."""
    from rt.pipeline.outline import load_outline
    try:
        outline = load_outline(lesson_dir)
    except (OSError, ValueError):
        return set()
    return {unit.id for macro in outline.macro_sections for unit in macro.units}


def _touch(lesson_id: int, lesson_dir: str, unit_id: str, values: dict) -> dict:
    if unit_id not in current_unit_ids(lesson_dir):
        raise NotFound("study_unit_not_found", "Unità non trovata nella scaletta.")
    db = get_database()
    # L'upsert aggiorna solo i campi richiesti: una lettura concorrente non annulla lo stato.
    if db.engine.dialect.name == "postgresql":
        from sqlalchemy.dialects.postgresql import insert
    else:
        from sqlalchemy.dialects.sqlite import insert
    with session_scope(db) as session:
        statement = insert(StudyUnit).values(lesson_id=lesson_id, unit_id=unit_id, **values)
        session.execute(statement.on_conflict_do_update(
            index_elements=[StudyUnit.lesson_id, StudyUnit.unit_id], set_=values))
        return _row(session.get(StudyUnit, (lesson_id, unit_id)))


def set_status(lesson_id: int, lesson_dir: str, unit_id: str, status: StudyStatus) -> dict:
    if status not in valid_statuses():
        raise ValueError("Stato di studio non valido.")
    row = _touch(lesson_id, lesson_dir, unit_id, {"status": status, "status_at": utcnow()})
    from rt.services.study_sessions import on_status
    on_status(lesson_id, lesson_dir, unit_id, status)
    study_changes.announce()
    return row


def mark_read(lesson_id: int, lesson_dir: str, unit_id: str) -> None:
    _touch(lesson_id, lesson_dir, unit_id, {"last_read_at": utcnow()})


class _Row(NamedTuple):
    lesson_id: int
    unit_id: str
    status: str
    status_at: Optional[datetime]
    last_read_at: Optional[datetime]


def summaries(lessons: dict[int, str]) -> dict[int, dict]:
    """Una sola query per tutte le lezioni; ignora le unità tolte dalla scaletta."""
    result = {lid: {"study_learned": 0, "study_learning": 0, "study_ignored": 0, "study_custom": {}, "study_last_at": None}
              for lid in lessons}
    if not lessons:
        return result
    with read_scope(get_database()) as session:
        rows = [_Row(r.lesson_id, r.unit_id, r.status, r.status_at, r.last_read_at)
                for r in session.scalars(select(StudyUnit).where(StudyUnit.lesson_id.in_(lessons)))]
    # La scaletta si legge solo per le lezioni studiate: l'elenco non apre centinaia di outline.
    current = {lid: current_unit_ids(lessons[lid]) for lid in {row.lesson_id for row in rows}}
    for row in rows:
        if row.unit_id not in current[row.lesson_id]:
            continue
        summary = result[row.lesson_id]
        if row.status == "appreso":
            summary["study_learned"] += 1
        elif row.status == "in-apprendimento":
            summary["study_learning"] += 1
        elif row.status == "ignorata":
            summary["study_ignored"] += 1
        elif row.status != "da-imparare":  # stati personalizzati: contano come «in apprendimento»
            summary["study_learning"] += 1
            summary["study_custom"][row.status] = summary["study_custom"].get(row.status, 0) + 1
        dates = [date for date in (summary["study_last_at"], _at(row.status_at), _at(row.last_read_at)) if date]
        summary["study_last_at"] = max(dates) if dates else None
    return result


def restore_units(session, lesson_id: int, entries) -> None:
    """Ripristino dal manifesto ZIP: le righe malformate non bloccano l'importazione."""
    if not isinstance(entries, list):
        return

    def date(value):
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("Data non valida.")
        at = datetime.fromisoformat(value)
        return at.astimezone(timezone.utc).replace(tzinfo=None) if at.tzinfo else at

    statuses = valid_statuses()
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        unit_id = entry.get("unit_id")
        status = entry.get("status")
        if not isinstance(unit_id, str) or not 1 <= len(unit_id) <= 64:
            continue
        if not isinstance(status, str) or not status:
            continue
        if status not in statuses:
            status = "in-apprendimento"
        try:
            status_at, last_read_at = date(entry.get("status_at")), date(entry.get("last_read_at"))
        except (ValueError, TypeError, OverflowError):
            continue
        session.merge(StudyUnit(lesson_id=lesson_id, unit_id=unit_id, status=status,
                                status_at=status_at, last_read_at=last_read_at))


def ignored_units_by_path() -> dict[str, set[str]]:
    """Le unità ignorate di tutte le lezioni, in una sola lettura."""
    from rt.db.models import Lesson
    db = get_database()
    if db is None:
        return {}
    result: dict[str, set[str]] = {}
    with read_scope(db) as session:
        for path, unit_id in session.execute(select(Lesson.path, StudyUnit.unit_id).join(
                StudyUnit, StudyUnit.lesson_id == Lesson.id).where(StudyUnit.status == "ignorata")):
            result.setdefault(path, set()).add(unit_id)
    return result


def ignored_unit_ids(lesson_dir: str) -> set[str]:
    """Stati espliciti anche per i canali senza API; senza database non ci sono ignorate."""
    import os
    from rt.db.models import Lesson
    db = get_database()
    if db is None:
        return set()
    path = os.path.realpath(os.path.abspath(lesson_dir))
    with read_scope(db) as session:
        return set(session.scalars(select(StudyUnit.unit_id).join(Lesson).where(
            Lesson.path == path, StudyUnit.status == "ignorata")))
