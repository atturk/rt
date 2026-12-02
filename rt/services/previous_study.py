"""Stato precedente calcolato dai cambi dell'unità, senza migrare lo studio."""
from datetime import datetime, timezone

from rt.pipeline.source_update import _read_state


def unit_changes(lesson_dir) -> dict:
    raw = _read_state(lesson_dir, readonly=True).get("unit_changed_at", {})
    return {uid: datetime.fromisoformat(ts) for uid, ts in raw.items() if ts}


def is_previous(lesson_dir, unit_ids, created_at, *, changes=None):
    if not created_at:
        return False
    created = datetime.fromisoformat(created_at) if isinstance(created_at, str) else created_at
    if created.tzinfo is None:
        # Domande storiche: datetime.now() locale senza offset; righe DB: UTC senza offset.
        created = created.astimezone(timezone.utc) if isinstance(created_at, str) else created.replace(tzinfo=timezone.utc)
    if changes is None:
        changes = unit_changes(lesson_dir)
    for uid in unit_ids:
        changed_at = changes.get(uid)
        if changed_at is None:
            continue
        if isinstance(changed_at, str):
            changed_at = datetime.fromisoformat(changed_at)
        if created < changed_at:
            return True
    return False


def previous_for_lesson(lesson_id, unit_id, created_at):
    from rt.db.engine import get_database
    from rt.db.models import Lesson
    from rt.db.session import read_scope
    with read_scope(get_database()) as session:
        lesson = session.get(Lesson, lesson_id)
        return bool(lesson and is_previous(lesson.path, [unit_id], created_at))
