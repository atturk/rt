"""Riepilogo di studio di gruppo/selezione e ripasso mirato delle domande sbagliate."""
from datetime import date, timedelta

import pytest

from rt.services.jobs import DbJobQueue
from rt.services.study_summary import forecast
from rt.services.worker import Worker
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


def _drain(rt_db):
    worker = Worker(DbJobQueue(rt_db), worker_id="w", mock=True)
    while worker.run_once() is not None:
        pass


@pytest.fixture
def lessons(api_client, tmp_path, monkeypatch, rt_db):
    root = isolated_workspace(tmp_path, monkeypatch)
    run_mock_pipeline(make_lesson(root))
    run_mock_pipeline(make_lesson(root, name="2025-01-02 BIOCHIMICA seconda"))
    ids = sorted(i["id"] for i in api_client.get("/api/v1/lessons").json())
    res = api_client.post("/api/v1/recall/subject/generate", params={"materia": "BIOCHIMICA", "mock": True})
    assert res.status_code == 202, res.text
    _drain(rt_db)
    return ids


def _quiz(lesson_id):
    from rt.pipeline.recall import load_recall_bank
    from rt.services.lesson_service import resolve_lesson_dir
    return next(q for q in load_recall_bank(resolve_lesson_dir(lesson_id)).questions if q.type.value == "quiz")


def test_summary_counts_units_answers_and_wrong(api_client, lessons):
    lid = lessons[0]
    units = api_client.get(f"/api/v1/lessons/{lid}/study").json()["units"]
    assert api_client.put(f"/api/v1/lessons/{lid}/study/units/{units[0]['id']}", json={"status": "appreso"}).status_code == 200
    question = _quiz(lid)
    wrong_choice = (question.correct_index + 1) % 4
    api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "quiz", "question_ids": question.id})
    res = api_client.post(f"/api/v1/lessons/{lid}/recall/answer", json={"question_id": question.id, "choice": wrong_choice})
    assert res.json()["correct"] is False

    summary = api_client.post("/api/v1/lessons/study-summary", json={"lesson_ids": lessons}).json()
    today = date.today().isoformat()
    assert summary["today"] == today
    day = next(d for d in summary["days"] if d["date"] == today)
    assert day["units"] == 1 and day["answers"] == 1
    assert summary["active_days"] == 1 and summary["streak"] == 1
    assert summary["recall"]["wrong"] == 1 and summary["recall"]["answered_questions"] == 1
    assert summary["wrong"][0]["question_id"] == question.id and summary["wrong"][0]["lesson_id"] == lid
    assert summary["weekly"][-1]["learned"] == 1
    assert summary["forecast"]["status"] == "few_data"
    next_unit = summary["next_unit"]
    # mai l'unità appena appresa: la successiva della stessa lezione, o la prima dell'altra
    assert (next_unit["lesson_id"], next_unit["unit_id"]) != (lid, units[0]["id"])

    # Ripasso mirato: la sbagliata torna da porre e la sessione della selezione pesca solo lei.
    keys = api_client.post("/api/v1/lessons/recall-wrong/restore", json={"lesson_ids": lessons}).json()["keys"]
    assert keys == [f"{lid}:{question.id}"]
    materia = "LEZIONI:" + ",".join(str(i) for i in lessons)
    for _ in range(2):
        picked = api_client.post("/api/v1/recall/subject/next",
                                 params={"materia": materia, "qtype": "mista", "questions": ",".join(keys)})
        assert picked.status_code == 200, picked.text
        assert picked.json()["question"]["id"] == question.id
    api_client.post(f"/api/v1/lessons/{lid}/recall/answer", json={"question_id": question.id, "choice": question.correct_index})
    done = api_client.post("/api/v1/recall/subject/next", params={"materia": materia, "qtype": "mista", "questions": ",".join(keys)})
    assert done.status_code == 404
    assert api_client.post("/api/v1/lessons/study-summary", json={"lesson_ids": lessons}).json()["recall"]["wrong"] == 0


def test_wrong_on_units_awaiting_verifica_are_not_offered(api_client, lessons, monkeypatch):
    """Il ripasso non pone domande su unità con segnalazioni da decidere: il riepilogo le conta
    fra le sbagliate ma non le offre da riprendere, e il ripristino le lascia stare."""
    lid = lessons[0]
    question = _quiz(lid)
    api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "quiz", "question_ids": question.id})
    api_client.post(f"/api/v1/lessons/{lid}/recall/answer",
                    json={"question_id": question.id, "choice": (question.correct_index + 1) % 4})
    import rt.pipeline.recall as recall
    monkeypatch.setattr(recall, "pending_issue_unit_ids", lambda _dir: set(question.unit_ids))

    summary = api_client.post("/api/v1/lessons/study-summary", json={"lesson_ids": lessons}).json()
    assert summary["recall"]["wrong"] == 1 and summary["wrong"] == []
    keys = api_client.post("/api/v1/lessons/recall-wrong/restore",
                           json={"lesson_ids": lessons, "keys": [f"{lid}:{question.id}"]}).json()["keys"]
    assert keys == []


def test_custom_status_counted_as_learned_only_when_flagged(api_client, lessons):
    lid = lessons[0]
    units = api_client.get(f"/api/v1/lessons/{lid}/study").json()["units"]
    res = api_client.put("/api/v1/settings/study-statuses", json={"stati_studio": [
        {"id": "carte", "nome": "Carte create", "appresa": False}]})
    assert res.status_code == 200, res.text
    assert api_client.put(f"/api/v1/lessons/{lid}/study/units/{units[0]['id']}", json={"status": "carte"}).status_code == 200
    summary = lambda: api_client.post("/api/v1/lessons/study-summary", json={"lesson_ids": [lid]}).json()
    assert summary()["weekly"][-1]["learned"] == 0
    api_client.put("/api/v1/settings/study-statuses", json={"stati_studio": [
        {"id": "carte", "nome": "Carte create", "appresa": True}]})
    after = summary()
    assert after["weekly"][-1]["learned"] == 1
    assert after["next_unit"] is None or after["next_unit"]["unit_id"] != units[0]["id"]


def test_forecast_uses_calendar_rate_and_needs_data():
    today = date(2026, 12, 25)
    # 2 unità a settimana per 8 settimane, studiando solo il lunedì: ritmo di calendario.
    learned = [today - timedelta(days=7 * w) for w in range(8) for _ in range(2)]
    active = set(learned)
    result = forecast(learned, remaining=20, active_days=active, today=today)
    assert result["status"] == "ok"
    assert 1.8 <= result["per_week"] <= 2.6
    eta = date.fromisoformat(result["eta"])
    assert 60 <= (eta - today).days <= 90
    assert result["eta_min"] <= result["eta"] <= result["eta_max"]
    assert forecast(learned[:3], 20, set(learned[:3]), today)["status"] == "few_data"
    assert forecast(learned, 0, active, today)["status"] == "done"
    # Una pausa di 4 settimane rallenta la stima ma non la azzera.
    old = [d - timedelta(days=28) for d in learned if (today - d).days < 28]
    paused = forecast(old + old, 20, set(old), today)
    assert paused["status"] in ("ok", "far", "few_data")
