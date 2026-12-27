"""Stato per unità della finestra «Riesegui con opzioni…» (fasi Rielaborazione e Verifica)."""
from rt.core.sources import add_source
from rt.pipeline.document_edits import load_document_edits, save_document_edits
from rt.pipeline.outline import save_outline
from rt.pipeline.rewrite import load_draft, save_draft
from tests.test_outline_extension import outline


def _rewritten_lesson(tmp_path, monkeypatch):
    from rt.core.lesson_paths import lesson_path
    from rt.core.state import WorkflowState, transition_to
    from rt.pipeline.prepare import run_prepare
    from rt.pipeline.rewrite import run_rewrite
    from rt.services.notes_lesson_service import create_notes_lesson
    lesson = create_notes_lesson("First", date="2026-10-12", materia="Test", dest_dir=str(tmp_path))
    add_source(lesson, "appunti", "second.txt", b"Second")
    add_source(lesson, "appunti", "third.txt", b"Third")
    run_prepare(lesson)
    save_outline(outline(), lesson)
    transition_to(lesson_path(lesson, "info.yaml"), WorkflowState.OUTLINE_VALIDATED, allow_force=True)
    monkeypatch.setattr("rt.services.classifier.classify_units", lambda *args, **kwargs: None)
    run_rewrite(lesson, force_mock=True)
    return lesson


def test_unit_states_valid_missing_and_manual_edits(tmp_path, monkeypatch):
    from rt.services.lesson_service import phase_report
    lesson = _rewritten_lesson(tmp_path, monkeypatch)
    ids = [u.unit_id for u in load_draft(lesson).units]
    states = phase_report(lesson)["unit_states"]
    assert [(r["unit_id"], r["state"]) for r in states["rewrite"]] == [(uid, "valid") for uid in ids]
    # Verifica mai fatta: ogni unità è da fare.
    assert {r["state"] for r in states["review"]} == {"missing"}

    edits = load_document_edits(lesson)
    edits["units"][ids[0]] = {"edited": True, "edited_at": "2026-12-26T23:58:00"}
    save_document_edits(lesson, edits)
    draft = load_draft(lesson)
    draft.units = draft.units[:-1]
    save_draft(draft, lesson)

    rows = {r["unit_id"]: r for r in phase_report(lesson)["unit_states"]["rewrite"]}
    assert rows[ids[0]]["edited_at"] == "2026-12-26T23:58:00"
    assert rows[ids[-1]]["state"] == "missing"


def test_unit_states_empty_without_outline(tmp_path):
    from rt.services.notes_lesson_service import create_notes_lesson
    from rt.services.unit_states import unit_states
    lesson = create_notes_lesson("Vuota", date="2026-10-12", materia="Test", dest_dir=str(tmp_path))
    assert unit_states(lesson) == {}
