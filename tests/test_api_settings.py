"""
tests/test_api_settings.py
RT4-E4: impostazioni via API. Ogni scrittura si rilegge da un'app nuova; nessuna risposta
contiene il valore di un segreto.
"""
import json

import pytest
from fastapi.testclient import TestClient

from tests.api_support import workspace_with_example_config

KEY_A = "sk-or-v1-segreto-connessione-AAAA-0123456789"
KEY_B = "sk-or-v1-segreto-connessione-BBBB-9876543210"
BOT = "987654321:AAH-segreto-bot-telegram-zyxwvu"
STT = "stt-segreto-chiave-5555-abcdef"
SECRETS = (KEY_A, KEY_B, BOT, STT)
JOBS = ("outline", "rewrite", "review", "recall", "image_description",
        "enrichment_writer", "enrichment_visualizer", "enrichment_judge", "enrichment_image", "study_chat")


@pytest.fixture
def ws(tmp_path, monkeypatch, rt_db):
    for name in ("RT_STT_API_KEY",):
        monkeypatch.delenv(name, raising=False)
    root = workspace_with_example_config(tmp_path, monkeypatch)
    yield root
    import os
    os.environ["RT_TELEGRAM_BOT_TOKEN"] = "test-disabled-token"
    os.environ.pop("RT_STT_API_KEY", None)


def fresh(api_token):
    from rt.api.app import create_app
    client = TestClient(create_app())
    client.headers["Authorization"] = f"Bearer {api_token}"
    return client


def _no_secret(res):
    text = res.text
    for secret in SECRETS:
        assert secret not in text, f"segreto nella risposta di {res.request.url}"
    return res


def test_settings_snapshot(api_client, ws):
    data = _no_secret(api_client.get("/api/v1/settings")).json()
    assert "lessons_root" not in data
    assert [p["job"] for p in data["phases"]] == list(JOBS)
    assert data["transcription"]["engine"] == "local"  # config.example: local ("RT") predefinito (4.3.10b8)


def test_transcription_put_accepts_legacy_and_converts_to_local(api_client, api_token, ws):
    from pathlib import Path
    import yaml
    from rt.services.settings_service import general_config_path

    for legacy in ("macparakeet", "parakeet", "local"):
        res = api_client.put("/api/v1/settings/transcription", json={"engine": legacy})
        assert res.status_code == 200, res.text
        assert res.json()["transcription"]["engine"] == "local"
        assert fresh(api_token).get("/api/v1/settings").json()["transcription"]["engine"] == "local"
        data = yaml.safe_load(general_config_path(Path.cwd()).read_text(encoding="utf-8"))
        assert data["transcription"]["engine"] == "local"


def test_fresh_install_has_no_connections(api_client, ws, monkeypatch):
    """4.1.0b2: il general.yaml di esempio dichiarava una credenziale 'openrouter' senza chiave,
    e la configurazione guidata mostrava "Connessioni già configurate: openrouter" a ogni nuova
    installazione. Una nuova installazione deve partire senza connessioni né credenziali."""
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    data = api_client.get("/api/v1/settings").json()
    assert data["connections"] == []
    assert data["credentials"] == []
    assert all(p["connection"] is None for p in data["phases"])
    # Jev (credenziale di default "openrouter") resta inattivo senza rompere nulla:
    # registry pulito come in un processo appena avviato su questa configurazione.
    from rt.core.config import load_config
    from rt.llm.credentials import CredentialRegistry
    from rt.llm.jev_client import JevError, JevNoulQuestion, call_jev
    monkeypatch.setattr("rt.llm.jev_client.GLOBAL_CREDENTIALS", CredentialRegistry())
    with pytest.raises(JevError, match="non configurata"):
        call_jev("stato", {"q": JevNoulQuestion(instructions="?")}, job_name="test",
                 credential=load_config().jev.credential)


def test_jev_default_credential_falls_back_to_openrouter_connection(monkeypatch):
    """La credenziale Jev di default "openrouter" usa la prima connessione OpenRouter configurata."""
    from rt.core.config import JevConfig
    from rt.llm.credentials import CredentialRef, CredentialRegistry
    registry = CredentialRegistry()
    registry.register(CredentialRef(name="web_mia_1", provider="openrouter", env_var="RT_TEST_JEV_KEY"))
    monkeypatch.setenv("RT_TEST_JEV_KEY", KEY_A)
    monkeypatch.setattr("rt.core.config.load_env_file", lambda *a, **k: None)
    assert registry.get_api_key(JevConfig().credential) == KEY_A


def test_setup_required_and_data_dir(api_client, api_token, ws, tmp_path):
    """Le lezioni stanno nel database: la cartella delle lezioni (anche configurata e sparita,
    come dopo un aggiornamento da 3.x) non blocca la SPA nella configurazione guidata."""
    import os
    data = api_client.get("/api/v1/settings").json()
    # Nuova installazione: nessuna connessione, quindi configurazione guidata.
    assert data["setup_required"] is True
    from rt.storage import fs
    assert data["data_dir"] == fs.data_dir() and os.path.isabs(data["data_dir"])
    api_client.post("/api/v1/settings/connections",
                    json={"name": "Studio", "provider": "openrouter", "api_keys": ["sk-or-v1-chiave-0123456789"]})
    import shutil
    shutil.rmtree(ws)
    assert fresh(api_token).get("/api/v1/settings").json()["setup_required"] is False
    # La cartella delle lezioni non si imposta più dall'API.
    assert api_client.put("/api/v1/settings/lessons-root", json={"path": ws}).status_code in (404, 405)


def test_setup_wizard_can_be_postponed(api_client, api_token, ws):
    """"Configura dopo" nella configurazione guidata: senza connessioni la SPA non ci torna più."""
    assert api_client.get("/api/v1/settings").json()["setup_required"] is True
    res = api_client.put("/api/v1/settings/notices", json={"notice": "setup_wizard", "dismissed": True})
    assert res.status_code == 200 and res.json()["setup_required"] is False
    assert fresh(api_token).get("/api/v1/settings").json()["setup_required"] is False


def test_connection_and_all_six_phases_persist(api_client, api_token, ws):
    res = api_client.post("/api/v1/settings/connections",
                          json={"name": "Studio", "provider": "openrouter", "api_keys": [KEY_A, KEY_B]})
    assert res.status_code == 201, res.text
    _no_secret(res)
    for i, job in enumerate(JOBS):
        res = api_client.put(f"/api/v1/settings/phases/{job}", json={"connection": "Studio", "model": f"model/{job}-{i}"})
        assert res.status_code == 200, res.text
    # nuovo client e nuova app: il valore arriva dal backend, non dalla pagina
    data = _no_secret(fresh(api_token).get("/api/v1/settings")).json()
    assigned = {p["job"]: (p["connection"], p["model"]) for p in data["phases"]}
    assert assigned == {job: ("Studio", f"model/{job}-{i}") for i, job in enumerate(JOBS)}
    conn = next(c for c in data["connections"] if c["name"] == "Studio")
    assert [c["set"] for c in conn["credentials"]] == [True, True]
    from rt.core.config import load_config
    assert load_config().jobs["review"].primary.model == "model/review-2"


def test_phase_validation_errors_are_422(api_client, ws):
    res = api_client.put("/api/v1/settings/phases/outline", json={"connection": "Inesistente", "model": "x"})
    assert res.status_code == 422 and res.json()["error"]["code"] == "invalid_setting"
    res = api_client.put("/api/v1/settings/phases/nonfase", json={"connection": "x", "model": "x"})
    assert res.status_code == 422


def test_route_roundtrip(api_client, api_token, ws):
    api_client.post("/api/v1/settings/connections", json={"name": "Solo", "provider": "openrouter", "api_keys": [KEY_A]})
    cred = api_client.get("/api/v1/settings").json()["connections"][-1]["credentials"][0]["name"]
    res = api_client.put("/api/v1/settings/routes/rewrite/secondary",
                         json={"provider": "openrouter", "credential": cred, "model": "second/model"})
    assert res.status_code == 200, res.text
    got = fresh(api_token).get("/api/v1/settings/routes/rewrite/secondary").json()
    assert (got["credential"], got["model"]) == (cred, "second/model")


def test_transcription_telegram_pricing_persist(api_client, api_token, ws, tmp_path):
    res = api_client.put("/api/v1/settings/transcription",
                         json={"engine": "custom", "base_url": "http://127.0.0.1:9000/v1", "model": "whisper", "api_key": STT})
    assert res.status_code == 200, res.text
    res = api_client.put("/api/v1/settings/telegram",
                         json={"bot_token": BOT, "chat_id": "-100777"})
    assert res.status_code == 200, res.text
    pricing = {"openrouter": {"model/x": {"input_per_million": 1.5, "output_per_million": 3.0}}}
    assert api_client.put("/api/v1/settings/pricing", json=pricing).status_code == 200

    data = _no_secret(fresh(api_token).get("/api/v1/settings")).json()
    assert {k: data["transcription"][k] for k in ("engine", "base_url", "model", "api_key_set")} == {
        "engine": "custom", "base_url": "http://127.0.0.1:9000/v1", "model": "whisper", "api_key_set": True}
    assert data["telegram"]["bot_token_set"] is True and data["telegram"]["chat_id_preview"] == "-1…77"
    assert data["pricing"] == pricing
    bad = api_client.put("/api/v1/settings/pricing", json={"openrouter": {"m": {"input_per_million": "tanto"}}})
    assert bad.status_code == 422


def test_put_secret_env_and_store(api_client, ws, tmp_path, monkeypatch):
    from rt.security import secrets as sec
    from rt.services import secrets_service
    api_client.post("/api/v1/settings/connections", json={"name": "Solo", "provider": "openrouter", "api_keys": [KEY_A]})
    env_var = api_client.get("/api/v1/settings").json()["credentials"][-1]["env_var"]
    assert api_client.put("/api/v1/secrets/NON_DICHIARATO", json={"value": "x" * 12}).status_code == 404
    res = _no_secret(api_client.put(f"/api/v1/secrets/{env_var}", json={"value": KEY_B}))
    assert res.json() == {"name": env_var, "set": True, "stored_in": "env"}

    monkeypatch.setenv("RT_SECRETS_FILE", str(tmp_path / "work" / "config" / "secrets.enc"))
    monkeypatch.setenv("RT_MASTER_KEY", sec.generate_master_key())
    sec._reset_for_tests()
    secrets_service.init_store()
    res = _no_secret(api_client.put("/api/v1/secrets/RT_STT_API_KEY", json={"value": STT}))
    assert res.json()["stored_in"] == "store"
    assert secrets_service.store().get("RT_STT_API_KEY") == STT
    sec._reset_for_tests()


def test_no_json_response_contains_a_secret(api_client, ws):
    api_client.post("/api/v1/settings/connections", json={"name": "Studio", "provider": "openrouter", "api_keys": [KEY_A, KEY_B]})
    api_client.put("/api/v1/settings/transcription", json={"engine": "macparakeet", "api_key": STT})
    api_client.put("/api/v1/settings/telegram", json={"bot_token": BOT, "chat_id": "-1001"})
    schema = api_client.get("/openapi.json").json()
    for path, ops in schema["paths"].items():
        if "get" in ops and "{" not in path and not path.endswith("/events"):
            res = api_client.get(path)
            if res.headers.get("content-type", "").startswith("application/json"):
                _no_secret(res)
                json.loads(res.text)


def test_preferences_persist(api_client, api_token, ws):
    # Default snapshot
    data = api_client.get("/api/v1/settings").json()
    assert data["preferences"] == {
        "soglia_spesa_lezione_usd": None,
        "modalita_scaletta": "auto",
        "secondi_approvazione": 10,
        "sfondo_gruppi": "colori",
        "modalita_arricchimento": "manuale",
        "chiusura_x": "background",
        "avvia_all_accesso": True,
    }

    # Update preferences
    res = api_client.put(
        "/api/v1/settings/preferences",
        json={
            "modalita_scaletta": "timer",
            "secondi_approvazione": 20,
            "sfondo_gruppi": "grigi",
            "modalita_arricchimento": "automatica",
            "chiusura_x": "esci",
            "avvia_all_accesso": False,
        },
    )
    assert res.status_code == 200, res.text
    assert res.json()["preferences"] == {
        "soglia_spesa_lezione_usd": None,
        "modalita_scaletta": "timer",
        "secondi_approvazione": 20,
        "sfondo_gruppi": "grigi",
        "modalita_arricchimento": "automatica",
        "chiusura_x": "esci",
        "avvia_all_accesso": False,
    }

    # Persists to fresh app
    fresh_data = fresh(api_token).get("/api/v1/settings").json()
    assert fresh_data["preferences"] == {
        "soglia_spesa_lezione_usd": None,
        "modalita_scaletta": "timer",
        "secondi_approvazione": 20,
        "sfondo_gruppi": "grigi",
        "modalita_arricchimento": "automatica",
        "chiusura_x": "esci",
        "avvia_all_accesso": False,
    }


def test_lesson_spend_limit_preference(api_client, api_token, ws):
    assert api_client.get("/api/v1/settings").json()["preferences"]["soglia_spesa_lezione_usd"] is None
    endpoint = "/api/v1/settings/preferences"
    for invalid in (0, -1, "NaN", "Infinity"):
        assert api_client.put(endpoint, json={"soglia_spesa_lezione_usd": invalid}).status_code == 422
    assert api_client.put(endpoint, json={"soglia_spesa_lezione_usd": 0.25}).status_code == 200
    assert fresh(api_token).get("/api/v1/settings").json()["preferences"]["soglia_spesa_lezione_usd"] == 0.25
    assert api_client.put(endpoint, json={"soglia_spesa_lezione_usd": None}).json()["preferences"]["soglia_spesa_lezione_usd"] is None


def test_preferences_start_at_login_rewrites_plists(api_client, ws, tmp_path, monkeypatch):
    import plistlib
    from rt.services import service_manager as sm

    agents = tmp_path / "LaunchAgents"
    monkeypatch.setenv("RT_LAUNCH_AGENTS_DIR", str(agents))
    monkeypatch.setattr(sm, "supported", lambda: True)
    agents.mkdir()
    for name in sm.SERVICES:
        with open(sm.plist_path(name), "wb") as f:
            f.write(sm.render_plist(name, start_at_login=True))

    res = api_client.put("/api/v1/settings/preferences", json={"avvia_all_accesso": False})
    assert res.status_code == 200, res.text
    assert res.json()["preferences"]["avvia_all_accesso"] is False
    for name in sm.SERVICES:
        with open(sm.plist_path(name), "rb") as f:
            assert plistlib.load(f)["RunAtLoad"] is False


def test_save_single_preference_preserves_other_settings(api_client, ws):
    from pathlib import Path
    import yaml
    from rt.services.settings_service import general_config_path, save_preferences

    path = general_config_path(Path.cwd())
    with open(path, encoding="utf-8") as f:
        data = yaml.safe_load(f)
    data.setdefault("ui", {}).update({
        "theme": "light",
        "outline_mode": "timer",
        "outline_auto_approval_seconds": 25,
        "close_action": "quit",
    })
    data.setdefault("review", {})["parallel_units"] = 7
    data.setdefault("telegram", {})["enabled"] = True
    with open(path, "w", encoding="utf-8") as f:
        yaml.safe_dump(data, f, sort_keys=False, allow_unicode=True)

    save_preferences(Path.cwd(), {"sfondo_gruppi": "grigi"})
    with open(path, encoding="utf-8") as f:
        after = yaml.safe_load(f)
    assert after["ui"]["group_background"] == "gray"
    assert after["ui"]["theme"] == "light"
    assert after["ui"]["outline_mode"] == "timer"
    assert after["ui"]["outline_auto_approval_seconds"] == 25
    assert after["ui"]["close_action"] == "quit"
    assert after["review"]["parallel_units"] == 7
    assert after["telegram"]["enabled"] is True


def test_settings_snapshot_includes_auto_pricing_only_for_openrouter(api_client, ws, monkeypatch):
    import rt.llm.pricing as pr

    monkeypatch.setattr(pr, "_OPENROUTER_DYNAMIC_FETCHED", True)
    monkeypatch.setattr(pr, "_OPENROUTER_RETRY_AT", 0.0)
    monkeypatch.setitem(
        pr._OPENROUTER_DYNAMIC_CACHE,
        "openai/gpt-6-luna",
        pr.ModelPricing(input_per_million=0.1, output_per_million=0.4, reasoning_per_million=0.8),
    )
    monkeypatch.setitem(pr._OPENROUTER_DYNAMIC_CACHE, "vendor/from-phase", pr.ModelPricing(input_per_million=1.5, output_per_million=6.0))
    pr._OPENROUTER_IMAGE_ONLY_MODELS.add("meta/muse-image")
    try:
        res_or = api_client.post(
            "/api/v1/settings/connections",
            json={"name": "OR", "provider": "openrouter", "api_keys": [KEY_A]},
        )
        assert res_or.status_code == 201, res_or.text
        for model in ("openai/gpt-6-luna", "meta/muse-image"):
            r = api_client.post("/api/v1/settings/connections/OR/models", json={"model": model})
            assert r.status_code == 200, r.text
        r_phase = api_client.put(
            "/api/v1/settings/phases/outline",
            json={"connection": "OR", "model": "vendor/from-phase", "batch": False},
        )
        assert r_phase.status_code == 200, r_phase.text

        res_ds = api_client.post(
            "/api/v1/settings/connections",
            json={"name": "DS", "provider": "deepseek", "api_keys": [KEY_B]},
        )
        assert res_ds.status_code == 201, res_ds.text
        r_ds = api_client.post("/api/v1/settings/connections/DS/models", json={"model": "deepseek-chat"})
        assert r_ds.status_code == 200, r_ds.text

        snap = api_client.get("/api/v1/settings").json()
        assert set(snap["auto_pricing"].keys()) == {"openrouter"}
        or_prices = snap["auto_pricing"]["openrouter"]
        assert or_prices["openai/gpt-6-luna"] == {
            "input_per_million": 0.1,
            "output_per_million": 0.4,
            "reasoning_per_million": 0.8,
            "cached_input_per_million": None,
            "per_image": False,
            "source": "openrouter",
        }
        assert or_prices["vendor/from-phase"]["input_per_million"] == 1.5
        assert or_prices["meta/muse-image"]["per_image"] is True
        assert or_prices["meta/muse-image"]["input_per_million"] is None
    finally:
        pr._OPENROUTER_DYNAMIC_CACHE.pop("openai/gpt-6-luna", None)
        pr._OPENROUTER_DYNAMIC_CACHE.pop("vendor/from-phase", None)
        pr._OPENROUTER_IMAGE_ONLY_MODELS.discard("meta/muse-image")

