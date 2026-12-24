"""Test backend per POST /lessons/{lesson_id}/recall/transcribe ed errori STT."""
from rt.api.routers import recall as recall_router
from rt.core.models import DecisionLedger
from rt.pipeline.ledger import write_ledger_file
from rt.services import study_chat_service
from tests.api_support import isolated_workspace
from tests.test_document_edit import _synthetic_lesson


def _setup_lesson(tmp_path, monkeypatch, api_client):
    lesson_dir = _synthetic_lesson(
        isolated_workspace(tmp_path, monkeypatch),
        {
            "1.1": "La glicolisi avviene nel citosol e produce piruvato.",
        },
    )
    write_ledger_file(DecisionLedger(schema_version="2.0"), lesson_dir)
    lesson_id = api_client.get("/api/v1/lessons").json()[0]["id"]
    return lesson_dir, lesson_id


def test_recall_transcribe_ok(tmp_path, monkeypatch, rt_db, api_client):
    _lesson_dir, lesson_id = _setup_lesson(tmp_path, monkeypatch, api_client)
    monkeypatch.setattr(study_chat_service, "transcribe_voice_answer", lambda *_a, **_kw: "Risposta trascritta")

    res = api_client.post(
        f"/api/v1/lessons/{lesson_id}/recall/transcribe",
        files={"audio": ("risposta.webm", b"audio-data", "audio/webm")},
    )
    assert res.status_code == 200
    assert res.json() == {"text": "Risposta trascritta"}


def test_recall_transcribe_empty_file_422(tmp_path, monkeypatch, rt_db, api_client):
    _lesson_dir, lesson_id = _setup_lesson(tmp_path, monkeypatch, api_client)

    res = api_client.post(
        f"/api/v1/lessons/{lesson_id}/recall/transcribe",
        files={"audio": ("vuoto.webm", b"", "audio/webm")},
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "empty_file"


def test_recall_transcribe_too_large_413(tmp_path, monkeypatch, rt_db, api_client):
    _lesson_dir, lesson_id = _setup_lesson(tmp_path, monkeypatch, api_client)
    monkeypatch.setattr(recall_router, "MAX_RECALL_AUDIO_BYTES", 4)

    res = api_client.post(
        f"/api/v1/lessons/{lesson_id}/recall/transcribe",
        files={"audio": ("grande.webm", b"12345", "audio/webm")},
    )
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "payload_too_large"


def test_recall_transcribe_runtime_error_not_ready_503(tmp_path, monkeypatch, rt_db, api_client):
    _lesson_dir, lesson_id = _setup_lesson(tmp_path, monkeypatch, api_client)
    msg = "Il motore di trascrizione di RT non è pronto. Scaricalo da Impostazioni → Componenti."

    def _boom(*_a, **_kw):
        raise RuntimeError(msg)

    monkeypatch.setattr(study_chat_service, "transcribe_voice_answer", _boom)
    res = api_client.post(
        f"/api/v1/lessons/{lesson_id}/recall/transcribe",
        files={"audio": ("rec.webm", b"audio-data", "audio/webm")},
    )
    assert res.status_code == 503
    err = res.json()["error"]
    assert err["code"] == "stt_unavailable"
    assert err["message"] == msg


def test_recall_transcribe_runtime_error_generic_503(tmp_path, monkeypatch, rt_db, api_client):
    _lesson_dir, lesson_id = _setup_lesson(tmp_path, monkeypatch, api_client)

    def _boom(*_a, **_kw):
        raise RuntimeError("macparakeet-cli stderr segreto_sk-12345")

    monkeypatch.setattr(study_chat_service, "transcribe_voice_answer", _boom)
    res = api_client.post(
        f"/api/v1/lessons/{lesson_id}/recall/transcribe",
        files={"audio": ("rec.webm", b"audio-data", "audio/webm")},
    )
    assert res.status_code == 503
    err = res.json()["error"]
    assert err["code"] == "stt_unavailable"
    assert err["message"] == "Trascrizione non riuscita. Riprova o scrivi la risposta."
    assert "segreto" not in res.text


def test_recall_transcribe_unconfigured_engine_503(tmp_path, monkeypatch, rt_db, api_client):
    _lesson_dir, lesson_id = _setup_lesson(tmp_path, monkeypatch, api_client)

    def _unconfigured(*_a, **_kw):
        raise NotImplementedError("Motore 'api' non implementato")

    monkeypatch.setattr(study_chat_service, "transcribe_voice_answer", _unconfigured)
    res = api_client.post(
        f"/api/v1/lessons/{lesson_id}/recall/transcribe",
        files={"audio": ("rec.webm", b"audio-data", "audio/webm")},
    )
    assert res.status_code == 503
    err = res.json()["error"]
    assert err["code"] == "stt_unavailable"
    assert err["message"] == "Motore di trascrizione non configurato. Impostazioni › Componenti."


def test_transcribe_voice_answer_runs_one_engine_at_a_time(monkeypatch):
    """Registrazione e file caricato insieme: il motore gira una volta alla volta, entrambi finiscono."""
    import threading
    import time

    from rt.core import recall_stt

    active = {"now": 0, "max": 0}
    guard = threading.Lock()

    def _fake(path, engine):
        with guard:
            active["now"] += 1
            active["max"] = max(active["max"], active["now"])
        time.sleep(0.05)
        with guard:
            active["now"] -= 1
        return f"testo {path}"

    monkeypatch.setattr(recall_stt, "_transcribe_voice_answer", _fake)
    results = []
    threads = [threading.Thread(target=lambda p=p: results.append(recall_stt.transcribe_voice_answer(p))) for p in ("a", "b")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["testo a", "testo b"]
    assert active["max"] == 1
