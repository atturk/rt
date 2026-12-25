"""Temperatura per fase: salvataggio, valore consigliato, modelli che non la usano, invio al provider."""
import pytest

from rt.llm import pricing
from rt.llm.temperature import effective_temperature, recommended_temperature
from tests.api_support import workspace_with_example_config


@pytest.fixture
def settings_ws(tmp_path, monkeypatch, rt_db):
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    monkeypatch.setattr(pricing, "_OPENROUTER_DYNAMIC_FETCHED", True)
    monkeypatch.setattr(pricing, "_OPENROUTER_NO_TEMPERATURE", {"openai/gpt-6-luna", "~openai/gpt-luna-latest"})
    monkeypatch.setattr(pricing, "_OPENROUTER_WITH_PARAMETERS",
                        {"openai/gpt-6-luna", "~openai/gpt-luna-latest", "mistralai/mistral-5-flash"})
    return workspace_with_example_config(tmp_path, monkeypatch)


def _connection(api_client):
    res = api_client.post("/api/v1/settings/connections", json={
        "name": "OR", "provider": "openrouter", "api_keys": ["sk-or-v1-test-temp-key-1234567890"]})
    assert res.status_code in (200, 201), res.text


def test_phase_temperature_roundtrip(api_client, settings_ws):
    _connection(api_client)
    r = api_client.put("/api/v1/settings/phases/rewrite", json={"connection": "OR", "model": "mistralai/mistral-5-flash"})
    assert r.status_code == 200, r.text
    phase = {p["job"]: p for p in r.json()["phases"]}["rewrite"]
    assert phase["temperature"] is None
    assert phase["recommended_temperature"] == 0.3
    assert phase["temperature_supported"] is True

    r = api_client.put("/api/v1/settings/phases/rewrite/temperature", json={"temperature": 0.2})
    assert r.status_code == 200, r.text
    assert {p["job"]: p for p in r.json()["phases"]}["rewrite"]["temperature"] == 0.2

    # cambiare modello tiene la temperatura scelta
    r = api_client.put("/api/v1/settings/phases/rewrite", json={"connection": "OR", "model": "openai/gpt-6-luna"})
    phase = {p["job"]: p for p in r.json()["phases"]}["rewrite"]
    assert phase["temperature"] == 0.2
    assert phase["temperature_supported"] is False
    assert phase["recommended_temperature"] is None

    r = api_client.put("/api/v1/settings/phases/rewrite/temperature", json={"temperature": None})
    assert {p["job"]: p for p in r.json()["phases"]}["rewrite"]["temperature"] is None

    assert api_client.put("/api/v1/settings/phases/rewrite/temperature", json={"temperature": 3}).status_code == 422
    assert api_client.put("/api/v1/settings/phases/enrichment_image/temperature", json={"temperature": 0.5}).status_code == 404


def test_effective_temperature_rules(monkeypatch):
    monkeypatch.setattr(pricing, "_OPENROUTER_DYNAMIC_FETCHED", True)
    monkeypatch.setattr(pricing, "_OPENROUTER_NO_TEMPERATURE", {"openai/gpt-6-luna"})
    monkeypatch.setattr(pricing, "_OPENROUTER_WITH_PARAMETERS", {"openai/gpt-6-luna", "mistralai/mistral-5-flash"})
    # predefinita: consigliata della fase
    assert effective_temperature("rewrite", "openrouter", "mistralai/mistral-5-flash", None) == 0.3
    # scelta dall'utente
    assert effective_temperature("rewrite", "openrouter", "mistralai/mistral-5-flash", 0.9) == 0.9
    # il listino dice che il modello non la usa: non si manda mai
    assert effective_temperature("rewrite", "openrouter", "openai/gpt-6-luna", 0.9) is None
    # famiglie che chiedono il loro predefinito
    assert recommended_temperature("rewrite", "google/gemini-3-flash") is None
    assert recommended_temperature("rewrite", "anthropic/claude-sonnet-5") is None
    # OpenAI-compatible: la consigliata non si manda (alcuni modelli la rifiutano), la scelta sì
    assert effective_temperature("rewrite", "openai_compatible", "llama3", None) is None
    assert effective_temperature("rewrite", "openai_compatible", "llama3", 0.4) == 0.4
    # job senza consigliata (immagini): niente
    assert effective_temperature("enrichment_image", "openrouter", "meta/muse-image-2", None) is None


def test_supported_parameters_parsed_from_listing(monkeypatch):
    monkeypatch.setattr(pricing, "_OPENROUTER_NO_TEMPERATURE", set())
    monkeypatch.setattr(pricing, "_OPENROUTER_WITH_PARAMETERS", set())
    monkeypatch.setattr(pricing, "_OPENROUTER_DYNAMIC_CACHE", {})
    pricing._parse_openrouter_models_payload([
        {"id": "openai/gpt-6-luna", "supported_parameters": ["max_tokens", "reasoning"]},
        {"id": "~openai/gpt-luna-latest", "alias_target": {"slug": "openai/gpt-6-luna"}},
        {"id": "mistralai/mistral-5-flash", "supported_parameters": ["temperature", "top_p"]},
    ])
    assert pricing.openrouter_supports_temperature("openai/gpt-6-luna", fetch=False) is False
    assert pricing.openrouter_supports_temperature("~openai/gpt-luna-latest", fetch=False) is False
    assert pricing.openrouter_supports_temperature("mistralai/mistral-5-flash:batch", fetch=False) is True
    assert pricing.openrouter_supports_temperature("sconosciuto/x", fetch=False) is None
