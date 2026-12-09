"""
tests/test_api_recall_sessions.py
RT4-FA7: sessioni di recall. "Termina sessione" nella web app salva il riepilogo.
"""

import pytest

from rt.services.jobs import DbJobQueue
from rt.services.worker import Worker
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


@pytest.fixture
def ws(tmp_path, monkeypatch, rt_db):
    return isolated_workspace(tmp_path, monkeypatch)


@pytest.fixture
def lesson_id(api_client, ws, rt_db):
    run_mock_pipeline(make_lesson(ws))
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]
    assert api_client.post(f"/api/v1/lessons/{lid}/recall/generate", json={"mock": True}).status_code == 202
    worker = Worker(DbJobQueue(rt_db), worker_id="w", mock=True)
    while worker.run_once() is not None:
        pass
    return lid


def _state(client, lid):
    res = client.get(f"/api/v1/lessons/{lid}/recall/session")
    assert res.status_code == 200, res.text
    return res.json()


def test_web_session_end_saves_summary(api_client, lesson_id):
    lid = lesson_id
    assert _state(api_client, lid)["web"] is None
    assert api_client.post(f"/api/v1/lessons/{lid}/recall/session/end").status_code == 404

    quiz = api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "quiz"}).json()
    history = api_client.get(f"/api/v1/lessons/{lid}/recall/history").json()
    correct = next(q for q in history["questions"] if q["id"] == quiz["id"])
    # la soluzione non si vede prima di rispondere: si ricava dal quiz del bank
    from rt.pipeline.recall import load_recall_bank
    from rt.services.lesson_service import resolve_lesson_dir
    bank = load_recall_bank(resolve_lesson_dir(lid))
    right = next(q for q in bank.questions if q.id == correct["id"]).correct_index
    assert api_client.post(f"/api/v1/lessons/{lid}/recall/answer",
                           json={"question_id": quiz["id"], "choice": right}).json()["correct"] is True
    api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "mirata"})

    web = _state(api_client, lid)["web"]
    assert web["state"] == "active" and web["channel"] == "web" and web["questions"] == 2

    res = api_client.post(f"/api/v1/lessons/{lid}/recall/session/end")
    assert res.status_code == 200, res.text
    ended = res.json()
    assert ended["state"] == "ended" and ended["ended_by"] == "web" and ended["ended_at"]
    assert ended["summary"] == {"questions": 2, "answered": 1, "quiz_answered": 1, "correct": 1}

    # stato salvato: la sessione resta chiusa e il riepilogo si rilegge
    state = _state(api_client, lid)
    assert state["web"] is None and state["last"]["id"] == ended["id"]
    assert state["last"]["summary"]["correct"] == 1
    assert api_client.post(f"/api/v1/lessons/{lid}/recall/session/end").status_code == 404
    from rt.services.recall_service import load_recall_session_state
    assert load_recall_session_state(resolve_lesson_dir(lid))["current_question_id"] is None

    # Quiz e mirata sono consumati: la riserva vasta apre una nuova sessione.
    api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "vasta"})
    state = _state(api_client, lid)
    assert state["web"]["id"] != ended["id"] and state["web"]["questions"] == 1 and state["last"] is None


def test_auto_refill_default_off_enabled_no_duplicates_and_skipped_for_unit_id(api_client, lesson_id, rt_db, monkeypatch):
    from rt.core.config import RTConfig
    from rt.pipeline.recall import load_recall_bank
    from rt.services import recall_service
    from rt.services.lesson_service import resolve_lesson_dir

    lid = lesson_id
    lesson_dir = resolve_lesson_dir(lid)
    queue = DbJobQueue(rt_db)

    # 1. Config default: auto_refill spento, refill_batch_size=4 con fallback da telegram.recall.
    assert RTConfig().recall.auto_refill is False
    assert RTConfig().recall.refill_batch_size == 4
    legacy = RTConfig.model_validate({"telegram": {"recall": {"refill_batch_size": 7}}})
    assert legacy.recall.refill_batch_size == 7

    # 2. Spento di default: /recall/next non accoda alcun job recall_refill anche sotto soglia.
    res = api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "quiz", "mock": True})
    assert res.status_code == 200
    assert queue.list(lesson_id=lesson_dir, job_type="recall_refill") == []

    # 3. recall_service.next_question rispetta auto_refill=False su pool vuoto.
    assert recall_service.next_question(lesson_dir, "vasta", "mescolato", None, None, 4, None, force_mock=True) is None or True
    recall_service.delete_questions(lesson_dir, [q.id for q in load_recall_bank(lesson_dir).questions if q.type.value == "vasta"])
    assert recall_service.next_question(lesson_dir, "vasta", "mescolato", None, None, 4, None, force_mock=True) is None

    # 4. Abilita auto_refill tramite API.
    r = api_client.put("/api/v1/settings/recall-votes", json={"votes_enabled": True, "presave_check": True, "auto_refill": True})
    assert r.status_code == 200 and r.json()["auto_refill"] is True

    # 5. Con unit_id esplicito non accoda il rifornimento nemmeno quando è acceso.
    first_unit = load_recall_bank(lesson_dir).questions[0].unit_ids[0]
    res_unit = api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "mirata", "unit_id": first_unit, "mock": True})
    assert res_unit.status_code == 200
    assert queue.list(lesson_id=lesson_dir, job_type="recall_refill") == []

    # 6. Senza unit_id e sotto soglia accoda recall_refill, e chiamate ripetute non creano duplicati.
    res_mirata = api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "mirata", "mock": True})
    assert res_mirata.status_code == 200
    refills = queue.list(lesson_id=lesson_dir, job_type="recall_refill")
    assert len(refills) == 1 and refills[0].payload["qtype"] == "mirata"

    # Rispondi o salta per chiedere un'altra mirata: non deve accodare un secondo job uguale.
    api_client.post(f"/api/v1/lessons/{lid}/recall/skip", json={"question_id": res_mirata.json()["id"]})
    api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "mirata", "mock": True})
    refills_after = queue.list(lesson_id=lesson_dir, job_type="recall_refill")
    assert len(refills_after) == 1


def test_recall_batch_job_passes_none_count_and_formats_notice(ws, rt_db, monkeypatch):
    from rt.services.api_jobs import recall_batch_job, recall_generation_notice
    from rt.services.context import RunContext
    from rt.services.lesson_service import ensure_indexed
    from tests.api_support import make_lesson

    path = make_lesson(ws)
    run_mock_pipeline(path)
    ensure_indexed([path])
    seen = []

    def fake_gen(lesson_dir, qtype, count, examples, **kwargs):
        seen.append(count)
        return []

    monkeypatch.setattr("rt.pipeline.recall.generate_recall_batch", fake_gen)
    job_id = DbJobQueue(rt_db).enqueue("recall_batch", path, {"qtype": "quiz", "count": None, "mock": True})
    job = DbJobQueue(rt_db).get(job_id)
    recall_batch_job(job, RunContext())
    assert seen == [None]
    assert recall_generation_notice({}, None, 5) == "Generate 5 domande."
    assert recall_generation_notice({}, None, 0) == "Generate 0 domande: il modello non ha trovato altri contenuti utili."


