"""Note dello Studio (Verifica e Chiedi, 4.2.4): gestione DB e logica di business."""
from datetime import timezone
from typing import Any, Optional
from sqlalchemy import delete, select

from rt.core.lesson_lock import lesson_lock
from rt.core.models import Anchor, ScienceIssue, ScienceSeverity, ScienceType
from rt.db.engine import get_database
from rt.db.models import ReviewDecision, StudyChatMessage, StudyNote
from rt.db.session import read_scope, session_scope
from rt.pipeline.anchors import locate, locate_correction, make_anchor
from rt.pipeline.ledger import load_resolved_draft
from rt.pipeline.review import load_science_issues, save_science_issues
from rt.services.errors import Conflict, Invalid, NotFound
from rt.services.review_service import record_review_decision, undo_last_decision


def _row(n: StudyNote) -> dict[str, Any]:
    from rt.services.previous_study import previous_for_lesson
    from rt.core.markdown_render import render_markdown
    response = n.response or {}
    spiegazione_raw = response.get("text") if n.kind == "chat" else response.get("spiegazione")
    return {
        "precedente": previous_for_lesson(n.lesson_id, n.unit_id, n.created_at),
        "id": n.id,
        "lesson_id": n.lesson_id,
        "unit_id": n.unit_id,
        "kind": n.kind,
        "anchor": n.anchor,
        "unit_fingerprint": n.unit_fingerprint,
        "request": n.request,
        "response": n.response,
        "spiegazione_html": render_markdown(str(spiegazione_raw or ''), tables=n.kind == "chat"),
        "correzione_html": render_markdown(str(response.get('correzione') or '')),
        "model": n.model,
        "cost": n.cost,
        # Nel database l'ora è UTC senza fuso: la si segna, così il browser la mostra nell'ora locale.
        "created_at": n.created_at.replace(tzinfo=timezone.utc).isoformat() if n.created_at else None,
        "applied_decision_id": n.applied_decision_id,
    }


def list_study_notes(lesson_id: int, unit_id: Optional[str] = None) -> list[dict[str, Any]]:
    with read_scope(get_database()) as session:
        query = select(StudyNote).where(StudyNote.lesson_id == lesson_id)
        if unit_id is not None:
            query = query.where(StudyNote.unit_id == unit_id)
        return [_row(n) for n in session.scalars(query.order_by(StudyNote.id.desc()))]


def get_study_note(lesson_id: int, note_id: int) -> dict[str, Any]:
    with read_scope(get_database()) as session:
        row = session.get(StudyNote, note_id)
        if row is None or row.lesson_id != lesson_id:
            raise NotFound("study_note_not_found", "Nota dello studio non trovata.")
        return _row(row)


def add_study_note(
    lesson_id: int,
    unit_id: str,
    kind: str,
    anchor: dict[str, Any],
    unit_fingerprint: str = "",
    request: str = "",
    response: Optional[dict[str, Any]] = None,
    model: Optional[str] = None,
    cost: Optional[float] = None,
) -> dict[str, Any]:
    with session_scope(get_database()) as session:
        row = StudyNote(
            lesson_id=lesson_id,
            unit_id=unit_id,
            kind=kind,
            anchor=anchor,
            unit_fingerprint=unit_fingerprint,
            request=request,
            response=response or {},
            model=model,
            cost=cost,
        )
        session.add(row)
        session.flush()
        return _row(row)


def delete_study_note(lesson_id: int, note_id: int) -> None:
    from sqlalchemy import update
    with session_scope(get_database()) as session:
        row = session.get(StudyNote, note_id)
        if row is None or row.lesson_id != lesson_id:
            raise NotFound("study_note_not_found", "Nota dello studio non trovata.")
        session.execute(
            update(StudyChatMessage)
            .where(StudyChatMessage.lesson_id == lesson_id, StudyChatMessage.saved_note_id == note_id)
            .values(saved_note_id=None)
        )
        session.delete(row)


def update_study_note_applied(lesson_id: int, note_id: int, decision_id: Optional[int],
                              *, unit_id: Optional[str] = None) -> dict[str, Any]:
    with session_scope(get_database()) as session:
        row = session.get(StudyNote, note_id)
        if row is None or row.lesson_id != lesson_id:
            raise NotFound("study_note_not_found", "Nota dello studio non trovata.")
        row.applied_decision_id = decision_id
        if unit_id is not None:
            row.unit_id = unit_id
        session.flush()
        return _row(row)


def update_study_note_unit(lesson_id: int, note_id: int, new_unit_id: str) -> None:
    with session_scope(get_database()) as session:
        row = session.get(StudyNote, note_id)
        if row is not None and row.lesson_id == lesson_id:
            row.unit_id = new_unit_id


def decorate_study_note(note: dict[str, Any], lesson_dir: str, lesson_id: int) -> dict[str, Any]:
    return decorate_study_notes([note], lesson_dir, lesson_id)[0]


def decorate_study_notes(notes: list[dict[str, Any]], lesson_dir: str, lesson_id: int) -> list[dict[str, Any]]:
    texts = {}
    if any(note.get("kind") != "chat" for note in notes):
        draft = load_resolved_draft(lesson_dir)
        texts = {unit.unit_id: unit.content for unit in draft.units}
    decision_ids = {note["applied_decision_id"] for note in notes
                    if note.get("kind") != "chat" and note.get("applied_decision_id")}
    issues_by_decision = {}
    if decision_ids:
        with read_scope(get_database()) as session:
            decisions = session.execute(
                select(ReviewDecision.id, ReviewDecision.issue_id).where(
                    ReviewDecision.id.in_(decision_ids), ReviewDecision.reverted_at.is_(None)
                )
            )
            issues_by_decision = {decision_id: issue_id for decision_id, issue_id in decisions}
    return [_decorate_study_note(note, lesson_id, texts, issues_by_decision) for note in notes]


def _decorate_study_note(note: dict[str, Any], lesson_id: int, texts: dict[str, str],
                         issues_by_decision: dict[int, str]) -> dict[str, Any]:
    """Ritrova il passaggio nel testo risolto e ne determina lo stato dell'ancora."""
    if note.get("kind") == "chat":
        note["anchor_state"] = "trovata"
        note["current_quote"] = None
        note["issue_id"] = None
        return note
    anchor_obj = Anchor.model_validate(note["anchor"])
    original_unit = note["unit_id"]
    requires_context = note["kind"] == "verifica" and bool((note["response"].get("correzione") or "").strip())
    confirmed = locate_correction(anchor_obj, texts) if requires_context else None
    match = confirmed
    if match is None:
        located = locate(anchor_obj, texts.get(original_unit, ""))
        if located:
            match = original_unit, located
        elif not requires_context:
            for unit_id, content in texts.items():
                located = locate(anchor_obj, content)
                if located:
                    match = unit_id, located
                    break

    state, current_quote = "non_ritrovata", None
    if match:
        unit_id, located = match
        current_quote = texts[unit_id][located.start:located.end]
        if unit_id != original_unit:
            update_study_note_unit(lesson_id, note["id"], unit_id)
            note["unit_id"] = unit_id
        exact = located.exact and current_quote == anchor_obj.quote
        state = "trovata" if exact and (confirmed or not requires_context) else "cambiata"

    decision_id = note.get("applied_decision_id")
    issue_id = issues_by_decision.get(decision_id) if decision_id else None
    if decision_id and issue_id is None:
        note["applied_decision_id"] = None

    note["anchor_state"] = state
    note["current_quote"] = current_quote
    note["issue_id"] = issue_id
    return note


def apply_study_note(lesson_dir: str, lesson_id: int, note_id: int) -> dict[str, Any]:
    """Applica la correzione di una verifica registrando un'issue e una decisione nel ledger."""
    with lesson_lock(lesson_dir):
        note = get_study_note(lesson_id, note_id)
        if note["kind"] != "verifica":
            raise Invalid("invalid_note_type", "Solo le verifiche possono essere applicate.")

        fix = (note.get("response") or {}).get("correzione")
        if not fix or not fix.strip():
            raise Invalid("no_fix_available", "Nessuna correzione proposta per questa verifica.")

        if note.get("applied_decision_id"):
            with read_scope(get_database()) as session:
                dec_row = session.get(ReviewDecision, note["applied_decision_id"])
                if dec_row is not None and dec_row.reverted_at is None:
                    raise Conflict("already_applied", "Questa correzione è già stata applicata.")

        draft = load_resolved_draft(lesson_dir, strict_ledger=True)
        texts = {unit.unit_id: unit.content for unit in draft.units}
        anchor_obj = Anchor.model_validate(note["anchor"])
        match = locate_correction(anchor_obj, texts)
        if match is None:
            raise Conflict("passage_changed", "Il passaggio è cambiato o il contesto è diverso. Selezionalo di nuovo.")

        unit_id, located = match
        exact_anchor = make_anchor(texts[unit_id], located.start, located.end)

        # Crea un'issue con origin 'studio'
        prior_issues = list(load_science_issues(lesson_dir))
        nums = [int(i.id[4:]) for i in prior_issues if i.id.startswith("sci_") and i.id[4:].isdigit()]
        seq = (max(nums) + 1) if nums else 1
        issue_id = f"sci_{seq:06d}"

        issue = ScienceIssue(
            id=issue_id,
            type=ScienceType.ERR_CONCETTUALE,
            severity=ScienceSeverity.MEDIUM,
            unit_id=unit_id,
            claim=exact_anchor.quote,
            reason=(note.get("response") or {}).get("spiegazione") or "Correzione da Verifica nello Studio.",
            suggested_fix=fix,
            anchor=exact_anchor,
            origin="studio",
            status="pending",
        )
        prior_issues.append(issue)
        save_science_issues(prior_issues, lesson_dir)

        # Registra la decisione accettata
        record_review_decision(
            lesson_dir=lesson_dir,
            issue_id=issue_id,
            decision="accepted",
            resolved_text=fix,
            channel="web",
            actor="user",
            notes="Applicata da Verifica nello Studio",
            validate=False,
        )

        with read_scope(get_database()) as session:
            dec_row = session.scalar(
                select(ReviewDecision)
                .where(ReviewDecision.lesson_id == lesson_id, ReviewDecision.issue_id == issue_id)
                .order_by(ReviewDecision.id.desc())
            )
            decision_id = dec_row.id if dec_row else None

        if decision_id:
            note = update_study_note_applied(lesson_id, note_id, decision_id, unit_id=unit_id)

        decorated = decorate_study_note(note, lesson_dir, lesson_id)
        return {
            "ok": True,
            "applied_decision_id": decision_id or 0,
            "issue_id": issue_id,
            "note": decorated,
        }


def undo_study_note(lesson_dir: str, lesson_id: int, note_id: int) -> dict[str, Any]:
    """Annulla la decisione precedentemente applicata dalla nota."""
    with lesson_lock(lesson_dir):
        note = get_study_note(lesson_id, note_id)
        if not note.get("applied_decision_id"):
            raise NotFound("not_applied", "Nessuna decisione applicata per questa nota.")

        with read_scope(get_database()) as session:
            dec_row = session.get(ReviewDecision, note["applied_decision_id"])
            if dec_row is None:
                raise NotFound("decision_not_found", "Decisione non trovata nel ledger.")
            issue_id = dec_row.issue_id

        undo_last_decision(lesson_dir, issue_id)
        update_study_note_applied(lesson_id, note_id, None)
        note["applied_decision_id"] = None
        return decorate_study_note(note, lesson_dir, lesson_id)
