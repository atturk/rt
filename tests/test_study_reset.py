"""Rifare la scaletta: bussola e stati ripartono da zero e restano nella versione di prima."""
import json
import os

import pytest

from rt.core import update_history
from rt.core.lesson_paths import lesson_path
from rt.services import study_progress_service as progress
from rt.services import study_prediction
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


@pytest.fixture
def ready(tmp_path, monkeypatch, rt_db, api_client):
    root = isolated_workspace(tmp_path, monkeypatch)
    path = make_lesson(root)
    assert not run_mock_pipeline(path).error
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]
    if not update_history.list_versions(path):
        update_history.record_version(path, "import")
    return path, lid


def _new_outline(path, rename=True):
    from rt.pipeline.outline import load_outline, save_outline
    outline = load_outline(path)
    if rename:
        outline.macro_sections[0].units[0].title = "Un'altra unità"
    save_outline(outline, path)


def test_new_outline_resets_and_version_keeps_study(api_client, ready, monkeypatch):
    path, lid = ready
    uid = sorted(progress.current_unit_ids(path))[0]
    monkeypatch.setattr(study_prediction, "_llm_scores", lambda *a, **k: {"copertura": 50, "correttezza": 60, "attinenza": 70})
    r = api_client.put(f"/api/v1/lessons/{lid}/study/predictions/{uid}", json={"text": "Parlerà di qualcosa"})
    assert r.status_code == 200, r.text
    progress.set_status(lid, path, uid, "appreso")
    api_client.put(f"/api/v1/lessons/{lid}/study/session", json={"first": uid, "last": uid})
    old = update_history.list_versions(path)[0]["id"]

    _new_outline(path)

    assert progress.list_units(lid) == []
    assert not os.path.isfile(lesson_path(path, "study_predictions.json"))
    assert api_client.get(f"/api/v1/lessons/{lid}/study/session").json()["session"] is None
    version = update_history._versions(path)[0]
    history = os.path.join(path, "history", version["snapshot"]["timestamp"])
    assert version["id"] == old
    assert uid in json.dumps(json.load(open(os.path.join(history, "study_predictions.json"))))
    statuses = json.load(open(os.path.join(history, "study_status.json")))
    assert [(s["unit_id"], s["status"]) for s in statuses] == [(uid, "appreso")]

    # Ripristinare la versione di prima riporta anche stati e previsioni.
    update_history.restore_version(path, old)
    assert [(r["unit_id"], r["status"]) for r in progress.list_units(lid)] == [(uid, "appreso")]
    assert os.path.isfile(lesson_path(path, "study_predictions.json"))


def test_same_outline_keeps_study(api_client, ready):
    path, lid = ready
    uid = sorted(progress.current_unit_ids(path))[0]
    progress.set_status(lid, path, uid, "appreso")
    _new_outline(path, rename=False)
    assert [(r["unit_id"], r["status"]) for r in progress.list_units(lid)] == [(uid, "appreso")]


def test_forget_prediction(api_client, ready, monkeypatch):
    path, lid = ready
    uid = sorted(progress.current_unit_ids(path))[0]
    monkeypatch.setattr(study_prediction, "_llm_scores", lambda *a, **k: {"copertura": 50, "correttezza": 60, "attinenza": 70})
    api_client.put(f"/api/v1/lessons/{lid}/study/predictions/{uid}", json={"text": "Parlerà di qualcosa"})
    assert uid in api_client.get(f"/api/v1/lessons/{lid}/study/predictions").json()["units"]
    assert api_client.delete(f"/api/v1/lessons/{lid}/study/predictions/{uid}").status_code == 204
    assert api_client.get(f"/api/v1/lessons/{lid}/study/predictions").json()["units"] == {}
    assert api_client.delete(f"/api/v1/lessons/{lid}/study/predictions/{uid}").status_code == 204


def test_added_units_keep_study(api_client, ready):
    """Estendi: le unità di prima restano con numero e titolo, se ne aggiungono altre."""
    from rt.pipeline.outline import load_outline, save_outline
    path, lid = ready
    uid = sorted(progress.current_unit_ids(path))[0]
    progress.set_status(lid, path, uid, "appreso")
    outline = load_outline(path)
    macro = outline.macro_sections[-1]
    extra = macro.units[-1].model_copy(update={"id": f"{macro.id}.99", "title": "Nuova parte"})
    macro.units.append(extra)
    save_outline(outline, path)
    assert [(r["unit_id"], r["status"]) for r in progress.list_units(lid)] == [(uid, "appreso")]
