"""Consigli Jev, cache, vincoli del recaller e quote della generazione consigliata."""
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from rt.core.config import RTConfig, JevConfig, RecallConfig, CustomQuestionType
from tests.test_custom_question_types import definition
from rt.services import custom_question_types
from rt.llm.jev_client import JevChoiceAnswer, JevResponse
from rt.pipeline.rewrite import load_draft, save_draft
from rt.services import question_types, section_labels
from rt.services.context import RunContext
from tests.test_recall_special import lesson

ACTIVE = RTConfig(jev=JevConfig(relevance_mode="shadow", relevance_model="typesafe/jev-1.13"),
    recall=RecallConfig(custom_types=[CustomQuestionType(**definition(materie=["Informatica"])),
        CustomQuestionType(**definition(nome="Codice", materie=["Informatica"]))]))


def answer(kind="mirata"):
    return JevResponse(model="typesafe/jev-1.13", answers={"tipo_consigliato": JevChoiceAnswer(
        choice=kind, confidence=.9, probabilities={"quiz": .1, "mirata": .2, "query-sql": .6, "codice": .1})})


@pytest.fixture
def path(tmp_path, monkeypatch):
    monkeypatch.setattr(question_types, "load_config", lambda: ACTIVE)
    monkeypatch.setattr(section_labels, "load_config", lambda: ACTIVE)
    monkeypatch.setattr(custom_question_types, "load_config", lambda: ACTIVE)
    path = lesson(tmp_path)
    from pathlib import Path
    Path(path, "info.yaml").write_text("materia: Informatica\n")
    draft = load_draft(path)
    draft.units[1].content += " Query SQL."
    draft.units[2].content += " Codice."
    save_draft(draft, path)
    section_labels.refresh(path, force_mock=True)
    monkeypatch.setattr(section_labels, "refresh", lambda *args, **kwargs: {})
    return path


def test_choice_instructions_endpoint_and_cache(path):
    with patch("rt.llm.jev_client.call_jev", return_value=answer()) as call:
        rows = question_types.refresh(path)
        assert call.call_count == 5
        args = call.call_args.kwargs
        assert args["model"] == ACTIVE.jev.relevance_model
        assert args["credential"] == ACTIVE.jev.credential and args["base_url"] == ACTIVE.jev.base_url
        question = args["questions"]["tipo_consigliato"]
        assert question.type == "choice" and question.criteria == question_types.CRITERIA
        assert question.instructions == question_types.INSTRUCTIONS
        assert all({"type", "confidence", "probabilities", "text_hash", "config_hash", "at"} <= set(r) for r in rows.values())
        question_types.refresh(path)
        assert call.call_count == 5
        draft = load_draft(path)
        draft.units[0].content += " Testo nuovo."
        save_draft(draft, path)
        question_types.refresh(path)
        assert call.call_count == 7  # cambia anche l'offerta della sezione con il testo modificato
        with patch.object(question_types, "load_config", return_value=ACTIVE.model_copy(update={"classifier": ACTIVE.classifier.model_copy(update={"model": "nuovo"})})):
            question_types.refresh(path)
        assert call.call_count == 12


def test_custom_type_is_offered_only_where_present_and_override_is_current(path):
    def choose(**kwargs):
        criteria = kwargs["questions"]["tipo_consigliato"].criteria
        return answer("query-sql" if "query-sql" in criteria else "mirata")
    with patch("rt.llm.jev_client.call_jev", side_effect=choose) as call:
        rows = question_types.refresh(path)
    assert rows["1.2"]["type"] == "query-sql"
    assert rows["2.1"]["type"] == "mirata"
    # Le chiamate sono in parallelo: si cercano per unità, non per posizione.
    by_unit = {c.kwargs["unit_id"]: c.kwargs["questions"]["tipo_consigliato"].criteria for c in call.call_args_list}
    assert "query-sql" in by_unit["1.1"]
    assert "query-sql" not in by_unit["2.1"]
    question_types.set_override(path, "1.2", "query-sql")
    assert question_types.suggestions(path)["1.2"] == "query-sql"
    section_labels.set_override(path, "1", "query-sql", "nessuno")
    assert "1.2" not in question_types.suggestions(path)
    with pytest.raises(ValueError):
        question_types.set_override(path, "1.2", "query-sql")
    with patch("rt.llm.jev_client.call_jev", side_effect=choose):
        rows = question_types.refresh(path)
    assert rows["1.2"]["type"] == "mirata"  # la vecchia correzione non è più offerta
    question_types.set_override(path, "1.2", None)
    assert question_types.suggestions(path)["1.2"] == "mirata"


def test_offered_types_invalidate_only_affected_units(path):
    with patch("rt.llm.jev_client.call_jev", return_value=answer()) as call:
        question_types.refresh(path)
        section_labels.set_override(path, "1", "query-sql", "nessuno")
        question_types.refresh(path)
        assert call.call_count == 7  # solo le due unità della prima sezione


def test_combined_classifier_also_uses_the_offered_custom_types(path, monkeypatch):
    from rt.services import classifier, unit_relevance
    monkeypatch.setattr(classifier, 'load_config', lambda: ACTIVE)
    monkeypatch.setattr(unit_relevance, 'load_config', lambda: ACTIVE)
    def choose(**kwargs):
        criteria = kwargs['questions'].get('tipo_consigliato')
        return answer('query-sql' if criteria and 'query-sql' in criteria.criteria else 'mirata')
    with patch('rt.llm.jev_client.call_jev', side_effect=choose) as call:
        classifier.classify_units(path)
    # Le chiamate sono in parallelo: si cercano per unità, non per posizione.
    by_unit = {c.kwargs['unit_id']: c.kwargs['questions']['tipo_consigliato'].criteria for c in call.call_args_list
               if 'tipo_consigliato' in c.kwargs['questions']}
    assert 'query-sql' in by_unit['1.1']
    assert 'query-sql' not in by_unit['2.1']
    assert question_types.suggestions(path)['1.2'] == 'query-sql'


def test_fail_open_without_suggestion_warns_and_retries(path):
    events = []
    ctx = RunContext(reporter=SimpleNamespace(emit=events.append))
    with patch("rt.llm.jev_client.call_jev", side_effect=RuntimeError("Jev non disponibile")) as call:
        rows = question_types.refresh(path, ctx=ctx)
        assert all(row["type"] is None for row in rows.values())
        assert len(events) == 5 and all("Avviso" in e.message for e in events)
        question_types.refresh(path)
        assert call.call_count == 10


def test_disabled_has_no_suggestions_or_calls(path):
    for cfg in (RTConfig(), RTConfig(jev=JevConfig(relevance_model="jev", relevance_mode="disabled"))):
        with patch.object(question_types, "load_config", return_value=cfg), patch("rt.llm.jev_client.call_jev") as call:
            assert not question_types.enabled()
            assert question_types.refresh(path) == question_types.suggestions(path) == {}
            call.assert_not_called()


def test_mock_is_deterministic_and_obeys_section_labels(path):
    first = question_types.refresh(path, force_mock=True)
    assert first == question_types.refresh(path, force_mock=True)
    assert first["1.2"]["type"] == "query-sql"
    assert first["2.1"]["type"] == "codice"


def test_quotas_are_proportional_and_never_exceed_count():
    groups = {"quiz": ["1", "2", "3"], "mirata": ["4", "5"]}
    assert question_types.allocate(groups, 5) == {"quiz": 3, "mirata": 2}
    assert question_types.allocate(groups, 1) == {"quiz": 1}
    assert question_types.allocate(groups, 0) == {}


def test_recommended_job_groups_units_and_reports_generated_types(path):
    from rt.services.job_handlers import recall_generate_job
    units = load_draft(path).units[:2]
    events, calls = [], []
    records = {units[0].unit_id: {"type": "mirata"}, units[1].unit_id: {"type": "quiz"}}
    def generate(_path, qtype, count, examples, **kwargs):
        calls.append((qtype.value, count, kwargs["unit_ids"]))
        return [None] * count
    ctx = RunContext(reporter=SimpleNamespace(emit=events.append))
    job = SimpleNamespace(lesson_path=path, payload={"qtypes": ["consigliato"], "count": 5,
                          "unit_ids": [u.unit_id for u in units], "regenerate": True, "force_mock": True})
    with patch.object(question_types, "refresh", return_value=records), patch("rt.pipeline.recall.generate_recall_batch", side_effect=generate):
        result = recall_generate_job(job, ctx)
    assert result.state.value == "succeeded"
    assert calls == [("mirata", 3, [units[0].unit_id]), ("quiz", 2, [units[1].unit_id])]
    assert any("3 mirate, 2 quiz" in e.message for e in events if e.type == "notice")


def test_unit_without_advice_uses_quiz(path):
    from rt.services.recall_service import generate_pool
    with patch.object(question_types, "refresh", return_value={}), patch("rt.pipeline.recall.generate_recall_batch", return_value=[None]) as call:
        assert generate_pool(path, qtypes=["consigliato"], unit_ids=["1.1"], count=1) == {"quiz": 1}
    assert call.call_args.args[1].value == "quiz"


def test_special_generation_only_uses_requested_unit(path):
    from rt.core.models import RecallQuestionType
    from rt.pipeline.recall_special import generate_special_batch
    questions = generate_special_batch(path, "query-sql", 2, force_mock=True, regenerate=True, unit_ids=["1.2"])
    assert questions and all(q.unit_ids == ["1.2"] for q in questions)


def test_consigliato_without_count_assigns_every_unit_and_falls_back_to_quiz(path):
    from rt.services.recall_service import generate_pool
    units = load_draft(path).units[:3]
    records = {units[0].unit_id: {"type": "mirata"}, units[1].unit_id: {"type": None}, units[2].unit_id: {"type": "quiz"}}
    calls = []

    def generate(_path, qtype, count, examples, **kwargs):
        calls.append((qtype.value, count, kwargs["unit_ids"]))
        return [None]

    with patch.object(question_types, "refresh", return_value=records) as refresh_mock, \
            patch.object(question_types, "allocate", side_effect=AssertionError("allocate non va chiamato senza count")), \
            patch("rt.pipeline.recall.generate_recall_batch", side_effect=generate):
        result = generate_pool(path, qtypes=["consigliato"], unit_ids=[u.unit_id for u in units], count=None)

    assert refresh_mock.call_count == 1
    assert result == {"mirata": 1, "quiz": 1}
    assert calls == [
        ("mirata", None, [units[0].unit_id]),
        ("quiz", None, [units[1].unit_id, units[2].unit_id]),
    ]
