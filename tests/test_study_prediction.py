"""Previsioni dello Studio: salvataggio, sostituzione, punteggi dal modello decisionale o dal modello dei ripassi."""
import os

import pytest

from rt.llm import jev_client
from rt.services import study_prediction
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


@pytest.fixture
def ready(tmp_path, monkeypatch, rt_db, api_client):
    root = isolated_workspace(tmp_path, monkeypatch)
    path = make_lesson(root)
    assert not run_mock_pipeline(path).error
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]
    units = api_client.get(f"/api/v1/lessons/{lid}/study").json()["units"]
    return path, lid, units


def test_save_replace_and_list(api_client, ready):
    path, lid, units = ready
    uid = units[0]["id"]
    base = f"/api/v1/lessons/{lid}/study/predictions"
    assert api_client.get(base).json() == {"units": {}, "recalls": {}}
    first = api_client.put(f"{base}/{uid}", json={"text": "Parlerà di qualcosa", "mock": True})
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["unit_id"] == uid and body["source"] == "mock"
    assert set(body["scores"]) == {"copertura", "correttezza", "attinenza"}
    text = units[0]["markdown"] or ""
    second = api_client.put(f"{base}/{uid}", json={"text": text, "is_voice": True, "mock": True}).json()
    assert second["is_voice"] is True and second["scores"]["correttezza"] >= body["scores"]["correttezza"]
    listed = api_client.get(base).json()["units"]
    assert list(listed) == [uid] and listed[uid]["text"] == text.strip()[:6000]
    assert os.path.exists(os.path.join(path, "_state", "study_predictions.json"))


def test_unknown_unit_and_empty_text(api_client, ready):
    _, lid, units = ready
    base = f"/api/v1/lessons/{lid}/study/predictions"
    assert api_client.put(f"{base}/zzz", json={"text": "x", "mock": True}).status_code == 404
    assert api_client.put(f"{base}/{units[0]['id']}", json={"text": "   ", "mock": True}).status_code == 422


def _no_mock(monkeypatch):
    from rt.core import config as config_module
    real = config_module.load_config

    def load():
        cfg = real()
        cfg.mock_llm = False
        return cfg
    monkeypatch.setattr(config_module, "load_config", load)


def test_decision_scores_weighted_by_probabilities(ready, monkeypatch):
    path, _, units = ready
    _no_mock(monkeypatch)
    seen = {}

    def fake(state, questions, **kw):
        seen["state"], seen["job"] = state, kw["job_name"]
        probs = {"nulla": 0, "poco": 0, "meta": 0.5, "molto": 0.5, "tutto": 0}
        return jev_client.JevResponse(model="m", answers={
            name: jev_client.JevChoiceAnswer(choice="molto", probabilities=probs, confidence=0.9) for name in questions})
    monkeypatch.setattr(jev_client, "call_jev", fake)
    out = study_prediction.save_prediction(path, units[0]["id"], "una previsione")
    assert out["source"] == "decision" and out["scores"] == {"copertura": 62, "correttezza": 62, "attinenza": 62}
    assert "PREVISIONE:\nuna previsione" in seen["state"] and seen["job"] == "study_prediction"


def test_falls_back_to_llm_when_decision_fails(ready, monkeypatch):
    path, _, units = ready
    _no_mock(monkeypatch)

    def broken(*a, **kw):
        raise jev_client.JevError("giù")
    monkeypatch.setattr(jev_client, "call_jev", broken)
    monkeypatch.setattr(study_prediction, "_llm_scores", lambda *a: {"copertura": 10, "correttezza": 80, "attinenza": 90})
    out = study_prediction.save_prediction(path, units[0]["id"], "una previsione")
    assert out["source"] == "llm" and out["scores"]["attinenza"] == 90


def test_recall_after_reading_is_kept_apart(api_client, ready):
    _, lid, units = ready
    uid = units[0]["id"]
    base = f"/api/v1/lessons/{lid}/study/predictions"
    out = api_client.put(f"{base}/{uid}", json={"text": "Racconto", "kind": "richiamo", "mock": True})
    assert out.status_code == 200, out.text
    listed = api_client.get(base).json()
    assert listed["units"] == {} and listed["recalls"][uid]["text"] == "Racconto"
