"""Test per domande vaste con punti da toccare, valutazione a giri, conversione legacy e migrazione prompt."""
import json
from pathlib import Path
from unittest.mock import patch

import pytest

from rt.core.config import ClassifierConfig, RTConfig
from rt.core.models import (
    Draft,
    DraftUnit,
    Outline,
    OutlineMacro,
    OutlineUnit,
    RecallAnswer,
    RecallBank,
    RecallQuestion,
    RecallQuestionStatus,
    RecallQuestionType,
)
from rt.llm.jev_client import JevChoiceAnswer, JevError, JevResponse
from rt.llm.prompts import (
    _LEGACY_RECALL_VASTA_SYSTEM_PROMPT,
    RECALL_EVAL_VASTA_LEGACY_SYSTEM_PROMPT,
    RECALL_EVAL_VASTA_SYSTEM_PROMPT,
    RECALL_VASTA_SYSTEM_PROMPT,
    RecallCoverageResult,
    RecallEvalVastaFinalResult,
    RecallVastaErrorsResult,
)
from rt.pipeline.recall import (
    evaluate_recall_answer,
    generate_recall_batch,
    load_recall_bank,
    save_recall_bank,
)
from rt.services import prompt_settings, recall_editing, recall_service
from rt.services.recall_vasta_split import maybe_enqueue_vasta_split, split_legacy_vasta
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


def _make_lesson_dir(tmp_path: Path, num_units: int = 2) -> str:
    lesson_dir = tmp_path / "lesson_vasta"
    lesson_dir.mkdir(parents=True, exist_ok=True)
    (lesson_dir / "info.yaml").write_text(
        "data: '2026-12-10'\nmateria: PATOLOGIA\nargomenti: Danno cellulare\ncartella: lesson_vasta\n",
        encoding="utf-8",
    )
    units = [
        DraftUnit(
            unit_id=f"1.{i}",
            title=f"Unità {i}",
            start_segment_id=f"seg_{i:06d}",
            end_segment_id=f"seg_{i:06d}",
            source_segment_ids=[f"seg_{i:06d}"],
            content=f"Contenuto su gonfiore cellulare, steatosi, calcificazione distrofica e necrosi nell'unità {i}.",
        )
        for i in range(1, num_units + 1)
    ]
    (lesson_dir / "draft.json").write_text(Draft(units=units).model_dump_json(), encoding="utf-8")
    outline = Outline(
        schema_version="1.0",
        lesson_title="Patologia cellulare",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Adattamento e danno",
                units=[
                    OutlineUnit(id=u.unit_id, title=u.title, start_segment_id=u.start_segment_id, end_segment_id=u.end_segment_id)
                    for u in units
                ],
            )
        ],
    )
    (lesson_dir / "outline.json").write_text(outline.model_dump_json(), encoding="utf-8")
    return str(lesson_dir)


def _vasta_question(qid: str = "recall_000001", punti=None, status=RecallQuestionStatus.ASKED) -> RecallQuestion:
    return RecallQuestion(
        id=qid,
        type=RecallQuestionType.VASTA,
        unit_ids=["1.1", "1.2"],
        question_text="Discuti le risposte cellulari al danno.",
        punti=punti if punti is not None else ["Gonfiore cellulare", "Steatosi", "Calcificazione distrofica", "Necrosi"],
        pregenerated_material="Scaletta estesa: gonfiore da pompa Na/K; steatosi da trigliceridi; calcificazione in tessuti morti; necrosi con rottura membrana.",
        status=status,
        asked_at="2026-12-10T10:00:00",
    )


def test_outline_leak_discards_only_leaking_question_in_generation(tmp_path, monkeypatch):
    lesson_dir = _make_lesson_dir(tmp_path)
    monkeypatch.setattr("rt.pipeline.recall.load_config", lambda: RTConfig())

    def fake_call(self, prompt, system_prompt, response_model, **kwargs):
        return response_model.model_validate({
            "questions": [
                {
                    "type": "vasta",
                    "question_text": "Discuti il danno cellulare, analizzando il gonfiore cellulare e la steatosi.",
                    "punti": ["Gonfiore cellulare", "Steatosi", "Necrosi"],
                    "pregenerated_material": "Scaletta estesa",
                },
                {
                    "type": "vasta",
                    "question_text": "Discuti le forme di accumulo intracellulare nel danno cellulare.",
                    "punti": ["Gonfiore cellulare", "Steatosi", "Calcificazione distrofica"],
                    "pregenerated_material": "Scaletta estesa valida su gonfiore e steatosi.",
                },
            ]
        })

    with patch("rt.llm.client.LLMClient.call_structured", fake_call):
        qs = generate_recall_batch(lesson_dir, RecallQuestionType.VASTA, count=None, few_shot_examples=[], force_mock=False)
    assert len(qs) == 1
    assert qs[0].question_text == "Discuti le forme di accumulo intracellulare nel danno cellulare."
    assert qs[0].punti == ["Gonfiore cellulare", "Steatosi", "Calcificazione distrofica"]


def test_vasta_multiround_mock_partial_then_complete(tmp_path):
    lesson_dir = _make_lesson_dir(tmp_path)
    q = _vasta_question()
    save_recall_bank(RecallBank(questions=[q]), lesson_dir)

    ev1 = recall_service.handle_recall_answer(
        lesson_dir, q.id, "Il gonfiore cellulare deriva dal blocco della pompa e la steatosi è accumulo di lipidi.",
        force_mock=True, round_num=1,
    )
    assert ev1.vasta_result["state"] == "incompleta"
    assert ev1.vasta_result["covered"] == [0, 1]
    assert ev1.vasta_result["missing"] == [2, 3]
    assert ev1.vasta_result["round"] == 1

    bank = load_recall_bank(lesson_dir)
    assert bank.questions[0].status == RecallQuestionStatus.ASKED
    assert len(bank.answers) == 1
    assert bank.answers[0].evaluation is None
    assert bank.answers[0].points_covered == [0, 1]
    assert len(bank.answers[0].rounds) == 1

    ev2 = recall_service.handle_recall_answer(
        lesson_dir, q.id, "La calcificazione distrofica avviene su tessuti necrotici, mentre la necrosi rompe le membrane.",
        force_mock=True, round_num=2,
    )
    assert ev2.vasta_result["state"] == "finale"
    assert ev2.vasta_result["covered"] == [0, 1, 2, 3]
    assert ev2.vasta_result["missing"] == []
    assert ev2.vasta_result["unknown"] == []
    assert ev2.vasta_result["grade"] >= 18

    bank2 = load_recall_bank(lesson_dir)
    assert bank2.questions[0].status == RecallQuestionStatus.ANSWERED
    assert len(bank2.answers) == 1
    assert len(bank2.answers[0].rounds) == 2
    assert bank2.answers[0].grade == ev2.vasta_result["grade"]


def test_vasta_three_rounds_incomplete_triggers_final(tmp_path):
    lesson_dir = _make_lesson_dir(tmp_path)
    q = _vasta_question()
    save_recall_bank(RecallBank(questions=[q]), lesson_dir)

    r1 = recall_service.handle_recall_answer(lesson_dir, q.id, "Solo gonfiore cellulare.", force_mock=True, round_num=1)
    assert r1.vasta_result["state"] == "incompleta"
    r2 = recall_service.handle_recall_answer(lesson_dir, q.id, "Aggiungo qualcosa generico.", force_mock=True, round_num=2)
    assert r2.vasta_result["state"] == "incompleta"
    r3 = recall_service.handle_recall_answer(lesson_dir, q.id, "Ancora senza gli altri punti.", force_mock=True, round_num=3)
    assert r3.vasta_result["state"] == "finale"
    assert r3.vasta_result["round"] == 3
    assert r3.vasta_result["unknown"] == [1, 2, 3]
    assert load_recall_bank(lesson_dir).answers[0].points_unknown == [1, 2, 3]


def test_vasta_dont_know_round1_and_round2(tmp_path, monkeypatch):
    lesson_dir = _make_lesson_dir(tmp_path)
    q1 = _vasta_question("recall_000001")
    q2 = _vasta_question("recall_000002")
    save_recall_bank(RecallBank(questions=[q1, q2]), lesson_dir)

    # Giro 1 Non lo so
    ev_dk1 = recall_service.handle_recall_answer(lesson_dir, q1.id, "[Non lo so]", force_mock=True, round_num=1)
    assert ev_dk1.vasta_result["state"] == "finale"
    assert ev_dk1.vasta_result["grade"] == 0
    assert ev_dk1.vasta_result["outcome"] == "sbagliata"
    assert ev_dk1.vasta_result["unknown"] == [0, 1, 2, 3]
    assert ev_dk1.vasta_result["errors"] == []

    # Giro 2 Non lo so (dopo aver coperto 2 punti al giro 1): errori non chiamati sul giro Non lo so
    cfg = RTConfig(mock_llm=False, classifier=ClassifierConfig(jobs={"recall_coverage": {"mode": "off"}}))
    monkeypatch.setattr("rt.pipeline.recall.load_config", lambda: cfg)

    calls = []

    def fake_llm(self, prompt, system_prompt, response_model, **kwargs):
        calls.append(response_model.__name__)
        if response_model is RecallCoverageResult:
            return RecallCoverageResult(covered=[0, 1])
        if response_model is RecallVastaErrorsResult:
            return RecallVastaErrorsResult(errori=[])
        if response_model is RecallEvalVastaFinalResult:
            return RecallEvalVastaFinalResult(
                correttezza=85, completezza=55, attinenza=90, voto=22, lode=False,
                commento="Buoni i primi due punti, mancanti calcificazione e necrosi.",
            )
        raise AssertionError(response_model)

    with patch("rt.llm.client.LLMClient.call_structured", fake_llm):
        ev_r1 = recall_service.handle_recall_answer(lesson_dir, q2.id, "Parlo di gonfiore e steatosi.", force_mock=False, round_num=1)
        assert ev_r1.vasta_result["state"] == "incompleta"
        calls.clear()
        ev_dk2 = recall_service.handle_recall_answer(lesson_dir, q2.id, "[Non lo so]", force_mock=False, round_num=2)

    assert "RecallVastaErrorsResult" not in calls
    assert "RecallCoverageResult" not in calls
    assert ev_dk2.vasta_result["state"] == "finale"
    assert ev_dk2.vasta_result["unknown"] == [2, 3]
    assert ev_dk2.vasta_result["grade"] == 22
    assert ev_dk2.vasta_result["outcome"] == "parziale"
    assert ev_dk2.vasta_result["errors"] == []


def test_vasta_jev_coverage_and_threshold_and_lode(tmp_path, monkeypatch):
    lesson_dir = _make_lesson_dir(tmp_path)
    q = _vasta_question(punti=["Gonfiore", "Steatosi", "Necrosi"])
    save_recall_bank(RecallBank(questions=[q]), lesson_dir)

    cfg = RTConfig(mock_llm=False, classifier=ClassifierConfig(model="typesafe/jev-1.13", jobs={"recall_coverage": {"mode": "pipeline", "threshold": 0.8}}))
    monkeypatch.setattr("rt.pipeline.recall.load_config", lambda: cfg)

    jev_calls = []

    def fake_jev(state, questions, **kwargs):
        jev_calls.append(list(questions.keys()))
        answers = {}
        for k in questions:
            if k == "punto_0":
                answers[k] = JevChoiceAnswer(choice="toccato", confidence=0.92, probabilities={"toccato": 0.92, "non_toccato": 0.08})
            elif k == "punto_1":
                # sotto soglia 0.8 -> non_toccato
                answers[k] = JevChoiceAnswer(choice="toccato", confidence=0.75, probabilities={"toccato": 0.75, "non_toccato": 0.25})
            else:
                answers[k] = JevChoiceAnswer(choice="non_toccato", confidence=0.9, probabilities={"toccato": 0.1, "non_toccato": 0.9})
        return JevResponse(model="typesafe/jev-1.13", answers=answers)

    def fake_llm(self, prompt, system_prompt, response_model, **kwargs):
        if response_model is RecallVastaErrorsResult:
            return RecallVastaErrorsResult(errori=["Hai confuso la pompa ionica con il reticolo."])
        if response_model is RecallEvalVastaFinalResult:
            return RecallEvalVastaFinalResult(
                correttezza=98, completezza=98, attinenza=96, voto=30, lode=True,
                commento="Risposta eccellente su tutti i punti richiesti dalle fonti.",
            )
        raise AssertionError(response_model)

    with patch("rt.llm.jev_client.call_jev", fake_jev), patch("rt.llm.client.LLMClient.call_structured", fake_llm):
        ev1 = recall_service.handle_recall_answer(lesson_dir, q.id, "Il gonfiore cellulare...", force_mock=False, round_num=1)

    assert jev_calls == [["punto_0", "punto_1", "punto_2"]]
    assert ev1.vasta_result["state"] == "incompleta"
    assert ev1.vasta_result["covered"] == [0]
    assert ev1.vasta_result["missing"] == [1, 2]
    assert ev1.vasta_result["errors"] == ["Hai confuso la pompa ionica con il reticolo."]

    # Giro 2 copre i rimanenti -> finale 30 e lode (grade 31)
    def fake_jev_2(state, questions, **kwargs):
        return JevResponse(
            model="typesafe/jev-1.13",
            answers={k: JevChoiceAnswer(choice="toccato", confidence=0.95, probabilities={"toccato": 0.95, "non_toccato": 0.05}) for k in questions},
        )

    with patch("rt.llm.jev_client.call_jev", fake_jev_2), patch("rt.llm.client.LLMClient.call_structured", fake_llm):
        ev2 = recall_service.handle_recall_answer(lesson_dir, q.id, "Steatosi e necrosi...", force_mock=False, round_num=2)

    assert ev2.vasta_result["state"] == "finale"
    assert ev2.vasta_result["grade"] == 31
    assert ev2.vasta_result["lode"] is True
    assert ev2.vasta_result["outcome"] == "corretta"


def test_vasta_jev_error_falls_back_to_llm(tmp_path, monkeypatch):
    lesson_dir = _make_lesson_dir(tmp_path)
    q = _vasta_question(punti=["A", "B", "C"])
    save_recall_bank(RecallBank(questions=[q]), lesson_dir)

    cfg = RTConfig(mock_llm=False, classifier=ClassifierConfig(model="typesafe/jev-1.13", jobs={"recall_coverage": {"mode": "pipeline"}}))
    monkeypatch.setattr("rt.pipeline.recall.load_config", lambda: cfg)

    def fake_llm(self, prompt, system_prompt, response_model, **kwargs):
        if response_model is RecallCoverageResult:
            return RecallCoverageResult(covered=[0, 1, 2])
        if response_model is RecallVastaErrorsResult:
            return RecallVastaErrorsResult(errori=[])
        if response_model is RecallEvalVastaFinalResult:
            return RecallEvalVastaFinalResult(
                correttezza=60, completezza=60, attinenza=60, voto=16, lode=False,
                commento="Esposizione insufficiente nei dettagli.",
            )
        raise AssertionError(response_model)

    with patch("rt.llm.jev_client.call_jev", side_effect=JevError("timeout")), patch("rt.llm.client.LLMClient.call_structured", fake_llm):
        ev = recall_service.handle_recall_answer(lesson_dir, q.id, "Tratto A, B e C ma con errori.", force_mock=False, round_num=1)

    assert ev.vasta_result["state"] == "finale"
    assert ev.vasta_result["grade"] == 16
    assert ev.vasta_result["outcome"] == "sbagliata"
    ans = load_recall_bank(lesson_dir).answers[0]
    esito, _ = recall_editing.question_outcome_and_scores(load_recall_bank(lesson_dir), q, threshold=50)
    assert esito == "sbagliata"
    assert ans.grade == 16


def test_legacy_vasta_split_success_failure_idempotency_and_api(api_client, rt_db, tmp_path, monkeypatch):
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root)
    (Path(lesson_dir) / "draft.json").write_text(
        Draft(units=[
            DraftUnit(
                unit_id="1.1", title="Danno", content="Gonfiore, steatosi, necrosi.",
                start_segment_id="seg_000001", end_segment_id="seg_000001", source_segment_ids=["seg_000001"],
            )
        ]).model_dump_json(),
        encoding="utf-8",
    )
    (Path(lesson_dir) / "outline.json").write_text(
        Outline(
            schema_version="1.0", lesson_title="Lezione Danno",
            macro_sections=[OutlineMacro(id="1", title="M1", units=[OutlineUnit(id="1.1", title="Danno", start_segment_id="seg_000001", end_segment_id="seg_000001")])],
        ).model_dump_json(),
        encoding="utf-8",
    )

    q_ok = RecallQuestion(
        id="recall_000001",
        type=RecallQuestionType.VASTA,
        unit_ids=["1.1"],
        question_text="Discuti il danno cellulare, analizzando gonfiore cellulare, steatosi e necrosi.",
        pregenerated_material="1) Gonfiore; 2) Steatosi; 3) Necrosi.",
        status=RecallQuestionStatus.PENDING,
    )
    q_fail = RecallQuestion(
        id="recall_000002",
        type=RecallQuestionType.VASTA,
        unit_ids=["1.1"],
        question_text="Spiega l'adattamento cellulare, con particolare riferimento a ipertrofia e atrofia.",
        pregenerated_material="1) Ipertrofia; 2) Atrofia.",
        status=RecallQuestionStatus.ASKED,
    )
    save_recall_bank(RecallBank(questions=[q_ok, q_fail]), lesson_dir)

    # 1. Mock split deterministico su q_ok
    res = split_legacy_vasta(lesson_dir, force_mock=True)
    assert res["converted"] == 2
    bank = load_recall_bank(lesson_dir)
    assert bank.questions[0].original_question_text == "Discuti il danno cellulare, analizzando gonfiore cellulare, steatosi e necrosi."
    assert bank.questions[0].question_text == "Discuti il danno cellulare."
    assert bank.questions[0].punti is not None and len(bank.questions[0].punti) >= 3

    # Idempotente: seconda chiamata non fa nulla
    assert split_legacy_vasta(lesson_dir, force_mock=True) == {"converted": 0, "failed": 0}

    # 2. Fallimento LLM su una legacy vasta -> resta punti=None e vasta_split_failed=True, flusso vecchio resta attivo
    q_broken = RecallQuestion(
        id="recall_000003",
        type=RecallQuestionType.VASTA,
        unit_ids=["1.1"],
        question_text="Descrivi l'apoptosi, approfondendo via intrinseca e via estrinseca.",
        pregenerated_material="1) Via intrinseca; 2) Via estrinseca.",
        status=RecallQuestionStatus.ASKED,
    )
    save_recall_bank(RecallBank(questions=[q_broken]), lesson_dir)
    monkeypatch.setattr("rt.services.recall_vasta_split.load_config", lambda: RTConfig(mock_llm=False))
    # Servizio non disponibile (es. 503): nessun segno definitivo, si riprova più tardi.
    with patch("rt.llm.client.LLMClient.call_structured", side_effect=RuntimeError("LLM down")):
        assert split_legacy_vasta(lesson_dir, force_mock=False) == {"converted": 0, "failed": 0}
    assert load_recall_bank(lesson_dir).questions[0].vasta_split_failed is False
    # Risposta non valida (la scaletta resta nella domanda): segnata e non più ritentata.
    from rt.services.recall_vasta_split import VastaSplitItem, VastaSplitResult
    bad = VastaSplitResult(items=[VastaSplitItem(id="recall_000003", question_text=q_broken.question_text,
                                                 punti=["Via intrinseca", "Via estrinseca", "Caspasi"])])
    with patch("rt.llm.client.LLMClient.call_structured", return_value=bad):
        res_fail = split_legacy_vasta(lesson_dir, force_mock=False)
    assert res_fail == {"converted": 0, "failed": 1}
    bank_after = load_recall_bank(lesson_dir)
    assert bank_after.questions[0].punti is None
    assert bank_after.questions[0].vasta_split_failed is True
    # Seconda apertura/conversione non riprova
    assert maybe_enqueue_vasta_split(lesson_dir, force_mock=True) is None
    assert split_legacy_vasta(lesson_dir, force_mock=False) == {"converted": 0, "failed": 0}
    # Flusso legacy continua a funzionare
    legacy_ev = evaluate_recall_answer(lesson_dir, "recall_000003", "Risposta", force_mock=True)
    assert legacy_ev.domanda_followup is not None


def test_prompt_migration_old_default_moves_to_new_and_custom_kept(rt_db):
    from rt.db.models import Setting
    from rt.db.session import read_scope, session_scope

    # 1. Salvato uguale al vecchio default -> passa al nuovo
    with session_scope(rt_db) as session:
        session.add(Setting(key="prompt_text:recall_vasta", value=_LEGACY_RECALL_VASTA_SYSTEM_PROMPT))
        session.add(Setting(key="prompt_base_hash:recall_vasta", value="old-hash"))
        session.add(Setting(key="prompt_text:recall_eval_vasta", value=RECALL_EVAL_VASTA_LEGACY_SYSTEM_PROMPT))
        session.add(Setting(key="prompt_base_hash:recall_eval_vasta", value="old-hash-eval"))

    assert prompt_settings.effective_system("recall_vasta") == RECALL_VASTA_SYSTEM_PROMPT
    assert prompt_settings.effective_system("recall_eval_vasta") == RECALL_EVAL_VASTA_SYSTEM_PROMPT
    assert prompt_settings.get_prompt("recall_vasta")["customized"] is False
    with read_scope(rt_db) as session:
        assert session.get(Setting, "prompt_text:recall_vasta") is None
        assert session.get(Setting, "prompt_text:recall_eval_vasta") is None

    # 2. Personalizzazione modificata -> conservata con default_changed=True
    with session_scope(rt_db) as session:
        session.add(Setting(key="prompt_text:recall_vasta", value="Prompt personale modificato."))
        session.add(Setting(key="prompt_base_hash:recall_vasta", value="old-hash"))

    entry = prompt_settings.get_prompt("recall_vasta")
    assert entry["customized"] is True
    assert entry["default_changed"] is True
    assert entry["text"] == "Prompt personale modificato."


def test_api_points_opened_resume_and_subject_lesson_title(api_client, rt_db, tmp_path, monkeypatch):
    from rt.pipeline.outline import load_outline
    from rt.services.jobs import DbJobQueue
    from rt.services.lesson_service import lesson_id_for_dir
    from rt.services.worker import Worker

    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root)
    run_mock_pipeline(lesson_dir)
    lid = lesson_id_for_dir(lesson_dir)
    expected_title = load_outline(lesson_dir).lesson_title

    gen = api_client.post(f"/api/v1/lessons/{lid}/recall/generate", json={"qtype": "vasta", "mock": True})
    assert gen.status_code == 202
    worker = Worker(DbJobQueue(rt_db), worker_id="w", mock=True)
    while worker.run_once() is not None:
        pass

    # Subject next espone lesson_title e punti
    res_next = api_client.post("/api/v1/recall/subject/next", params={"materia": "BIOCHIMICA", "qtype": "vasta"})
    assert res_next.status_code == 200
    body = res_next.json()
    assert body["lesson_title"] == expected_title
    assert body["question"]["lesson_title"] == expected_title
    qid = body["question"]["id"]
    assert len(body["question"]["punti"]) >= 3

    # points-opened idempotente
    r1 = api_client.post(f"/api/v1/lessons/{lid}/recall/questions/{qid}/points-opened")
    r2 = api_client.post(f"/api/v1/lessons/{lid}/recall/questions/{qid}/points-opened")
    assert r1.status_code == 200 and r2.status_code == 200
    assert load_recall_bank(lesson_dir).answers[0].points_opened_before_answer is True

    # Giro 1 parziale tramite API answer -> job recall_evaluate ha round=1 nel payload
    ans1 = api_client.post(
        f"/api/v1/lessons/{lid}/recall/answer",
        json={"question_id": qid, "answer": "Parlo solo del concetto fondamentale.", "mock": True},
    )
    assert ans1.status_code == 202
    job_id = ans1.json()["job_id"]
    job_info = api_client.get(f"/api/v1/jobs/{job_id}").json()
    assert job_info["payload"]["round"] == 1
    while worker.run_once() is not None:
        pass
    job_done = api_client.get(f"/api/v1/jobs/{job_id}").json()
    assert job_done["result"]["state"] == "incompleta"
    assert job_done["result"]["round"] == 1
    assert job_done["result"]["max_rounds"] == 3

    # Resume view ricostruisce rounds, points_covered, errors
    resume = recall_service.question_resume_view(lesson_dir, next(q for q in load_recall_bank(lesson_dir).questions if q.id == qid))
    saved_ev = resume["saved_evaluation"]
    assert saved_ev["points_opened_before_answer"] is True
    assert saved_ev["points_covered"] == [0]
    assert len(saved_ev["rounds"]) == 1
    assert saved_ev["errors"] == []


def test_split_skips_asked_vasta_with_answer_in_progress(tmp_path):
    from rt.core.models import RecallAnswer, RecallBank, RecallQuestion, RecallQuestionStatus, RecallQuestionType
    from rt.services.recall_vasta_split import _candidates
    q = RecallQuestion(id="recall_000001", type=RecallQuestionType.VASTA, unit_ids=["1.1"],
                       question_text="Discuti il danno cellulare, analizzando steatosi e gonfiore.",
                       pregenerated_material="scaletta", status=RecallQuestionStatus.ASKED)
    bank = RecallBank(questions=[q], answers=[RecallAnswer(question_id=q.id, answer_text="prima risposta")])
    assert _candidates(bank) == []
    bank.answers = []
    assert [c.id for c in _candidates(bank)] == [q.id]


def test_vasta_points_near_duplicates_are_dropped():
    from rt.core.models import validate_vasta_punti
    assert validate_vasta_punti(["Albuminuria", "albuminuria.", "GFR", "Creatinina"]) == ["Albuminuria", "GFR", "Creatinina"]
    import pytest
    with pytest.raises(ValueError):
        validate_vasta_punti(["Albuminuria", "L'albuminuria", "GFR"])


def test_vasta_round_survives_one_transient_error(monkeypatch):
    from rt.pipeline import recall as recall_mod
    monkeypatch.setattr(recall_mod.time, "sleep", lambda _s: None)
    calls = []

    def flaky():
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("503 high demand")
        return "ok"

    assert recall_mod._call_with_retry(flaky) == "ok" and len(calls) == 2
