"""
tests/test_api_settings_probes.py
RT4-FA5: "Prova" di connessione e modello (anche prima di salvarli), contro server finti su
127.0.0.1. Nessuna risposta contiene la chiave.
"""
import pytest
from fastapi.testclient import TestClient

from tests.api_support import fake_llm_server, workspace_with_example_config

KEY = "sk-segreto-prova-modello-0123456789abcdef"


@pytest.fixture
def ws(tmp_path, monkeypatch, rt_db):
    monkeypatch.delenv("RT_API_MOCK", raising=False)
    return workspace_with_example_config(tmp_path, monkeypatch)


@pytest.fixture
def llm():
    server, url = fake_llm_server()
    yield server, url
    server.shutdown()


def fresh(api_token):
    from rt.api.app import create_app
    client = TestClient(create_app())
    client.headers["Authorization"] = f"Bearer {api_token}"
    return client


def _connection(client, base_url, name="Locale"):
    res = client.post("/api/v1/settings/connections",
                      json={"name": name, "provider": "openai_compatible", "base_url": base_url, "api_keys": [KEY]})
    assert res.status_code == 201, res.text


def test_model_test_minimal_call_before_saving(api_client, ws, llm):
    server, url = llm
    _connection(api_client, f"{url}/v1")
    before = api_client.get("/api/v1/settings").json()["phases"]
    res = api_client.post("/api/v1/settings/models/test", json={"connection": "Locale", "model": "mai-salvato"})
    assert res.status_code == 200, res.text
    assert KEY not in res.text
    data = res.json()
    assert data["ok"] is True and data["status_code"] == 200 and data["reply"] == "ok"
    assert isinstance(data["latency_ms"], int) and data["latency_ms"] >= 0
    assert data["provider"] == "openai_compatible" and data["model"] == "mai-salvato"
    # chiamata minima: prompt di poche parole, pochi token di uscita, niente streaming
    sent = server.requests[-1]
    assert sent["path"] == "/v1/chat/completions" and sent["auth"] == f"Bearer {KEY}"
    assert sent["json"]["max_tokens"] <= 16 and sent["json"]["stream"] is False
    assert len(sent["json"]["messages"]) == 1 and len(sent["json"]["messages"][0]["content"].split()) <= 5
    # la prova non salva nulla
    assert api_client.get("/api/v1/settings").json()["phases"] == before


def test_vision_test_sends_readable_image_and_room_for_reasoning(api_client, ws, llm):
    import base64
    import struct
    server, url = llm
    _connection(api_client, f"{url}/v1")
    data = api_client.post("/api/v1/settings/models/test",
                           json={"connection": "Locale", "model": "vede-rosso", "vision": True}).json()
    assert data["ok"] is True and data["vision_verified"] is True, data
    sent = server.requests[-1]["json"]
    # i modelli con ragionamento hanno bisogno di token oltre la risposta
    assert sent["max_tokens"] >= 512
    image_url = sent["messages"][0]["content"][1]["image_url"]["url"]
    png = base64.b64decode(image_url.split(",", 1)[1])
    assert png.startswith(b"\x89PNG") and min(struct.unpack(">II", png[16:24])) >= 64


def test_vision_test_explains_why_it_failed(api_client, ws, llm):
    _, url = llm
    _connection(api_client, f"{url}/v1")
    data = api_client.post("/api/v1/settings/models/test",
                           json={"connection": "Locale", "model": "pensa-troppo", "vision": True}).json()
    assert data["ok"] is False and "ragionare" in data["message"]
    data = api_client.post("/api/v1/settings/models/test",
                           json={"connection": "Locale", "model": "cieco", "vision": True}).json()
    assert data["ok"] is False and "Non vedo immagini" in data["message"]


@pytest.mark.parametrize("reply, red", [("Rosso", True), ("rossa.", True), ("The square is red.", True),
                                        ("Rouge", True), ("#FF0000", True), ("", False), ("blu", False),
                                        ("rosa", False)])
def test_vision_reply_color_matching(reply, red):
    from rt.services.probes import _says_red
    assert _says_red(reply) is red


def test_model_test_reports_provider_error(api_client, ws, llm):
    _, url = llm
    _connection(api_client, f"{url}/v1")
    data = api_client.post("/api/v1/settings/models/test", json={"connection": "Locale", "model": "inesistente"}).json()
    assert data["ok"] is False and data["status_code"] == 404
    assert "HTTP 404" in data["message"] and "does not exist" in data["message"]


def test_model_test_unreachable_and_timeout(api_client, ws, llm, monkeypatch):
    _connection(api_client, "http://127.0.0.1:9/v1", name="Chiusa")
    data = api_client.post("/api/v1/settings/models/test", json={"connection": "Chiusa", "model": "m"}).json()
    assert data["ok"] is False and data["message"].startswith("Server non raggiungibile")
    assert KEY not in data["message"]

    _, url = llm
    _connection(api_client, f"{url}/v1", name="Lenta")
    monkeypatch.setattr("rt.services.probes.MODEL_TIMEOUT_SECONDS", 0.5)
    data = api_client.post("/api/v1/settings/models/test", json={"connection": "Lenta", "model": "lento"}).json()
    assert data["ok"] is False and "Nessuna risposta entro" in data["message"]


def test_model_test_mock_and_validation(api_client, ws, monkeypatch):
    _connection(api_client, "http://127.0.0.1:9/v1")
    data = api_client.post("/api/v1/settings/models/test", json={"connection": "Locale", "model": "m", "mock": True}).json()
    assert data["ok"] is True and data["message"].startswith("Mock")
    monkeypatch.setenv("RT_API_MOCK", "1")
    assert api_client.post("/api/v1/settings/models/test", json={"connection": "Locale", "model": "m"}).json()["ok"] is True
    res = api_client.post("/api/v1/settings/models/test", json={"connection": "Nessuna", "model": "m"})
    assert res.status_code == 422 and res.json()["error"]["code"] == "invalid_setting"
    assert api_client.post("/api/v1/settings/models/test", json={"connection": "Locale", "model": " "}).status_code == 422

