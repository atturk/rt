"""
tests/test_api_settings_delete.py
Beta 4.1.0b3: eliminazione di connessioni e chiavi dalle Impostazioni, parità con
'rt secrets unset', e /system/info per la scheda Info. Nessuna risposta contiene un segreto.
"""
import os

import pytest
import yaml

from tests.api_support import workspace_with_example_config
from tests.test_api_settings import fresh

KEY_A = "sk-or-v1-segreto-da-eliminare-AAAA-0123456789"
KEY_B = "sk-or-v1-segreto-da-eliminare-BBBB-9876543210"


@pytest.fixture
def ws(tmp_path, monkeypatch, rt_db):
    monkeypatch.delenv("RT_STT_API_KEY", raising=False)
    root = workspace_with_example_config(tmp_path, monkeypatch)
    yield root
    os.environ["RT_TELEGRAM_BOT_TOKEN"] = "test-disabled-token"
    os.environ.pop("RT_STT_API_KEY", None)


def _general():
    from rt.services.config_service import general_config_path
    with open(general_config_path(), encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _env_text():
    from rt.services.config_service import env_path
    path = env_path()
    return path.read_text(encoding="utf-8") if path.exists() else ""


def _connection(api_client, name="Studio", keys=(KEY_A, KEY_B)):
    res = api_client.post("/api/v1/settings/connections", json={"name": name, "provider": "openrouter", "api_keys": list(keys)})
    assert res.status_code == 201, res.text
    conn = next(c for c in res.json()["connections"] if c["name"] == name)
    env_vars = {c["name"]: c["env_var"] for c in res.json()["credentials"]}
    return [env_vars[c["name"]] for c in conn["credentials"]]


def test_delete_connection_removes_entry_credentials_and_keys(api_client, api_token, ws):
    other = _connection(api_client, "Altra", ("sk-or-v1-altra-chiave-che-resta-0123456789",))
    env_vars = _connection(api_client)
    api_client.post("/api/v1/settings/connections/Studio/models", json={"model": "openai/gpt-4.1"})
    assert all(os.environ.get(v) for v in env_vars)

    res = api_client.delete("/api/v1/settings/connections/Studio")
    assert res.status_code == 200, res.text
    assert KEY_A not in res.text and KEY_B not in res.text
    assert "Studio" not in [c["name"] for c in res.json()["connections"]]
    # riletto da un'app nuova e dal disco
    data = fresh(api_token).get("/api/v1/settings").json()
    assert "Studio" not in [c["name"] for c in data["connections"]]
    general = _general()
    assert all(c.get("name") != "Studio" for c in general.get("connections") or [])
    assert all(c.get("env_var") not in env_vars for c in general.get("credentials") or [])
    assert [c["env_var"] for c in general["credentials"]] == other  # le altre restano
    assert KEY_A not in _env_text() and KEY_B not in _env_text()
    assert not any(v in os.environ for v in env_vars)

    assert api_client.delete("/api/v1/settings/connections/Studio").status_code == 404


def test_delete_connection_in_use_is_409_with_the_settings_that_use_it(api_client, ws):
    _connection(api_client)
    assert api_client.put("/api/v1/settings/phases/review", json={"connection": "Studio", "model": "m/review"}).status_code == 200
    res = api_client.delete("/api/v1/settings/connections/Studio")
    assert res.status_code == 409
    err = res.json()["error"]
    assert err["code"] == "connection_in_use"
    assert err["details"]["usages"] == ["Verifica (primaria)"]
    assert "Verifica" in err["message"]
    assert "Studio" in [c["name"] for c in api_client.get("/api/v1/settings").json()["connections"]]


def test_delete_connection_used_by_classifier_is_409(api_client, ws):
    from rt.services import config_service
    from rt.services.config_service import general_config_path
    data = _general()
    # una nuova installazione non ha connessioni: quella usata da JEV la dichiara l'utente
    data["credentials"] = [{"name": "openrouter", "provider": "openrouter", "env_var": "OPENROUTER_API_KEY"}]
    data["jev"] = {**data.get("jev", {}), "enabled": False, "relevance_mode": "active",
                   "relevance_model": "typesafe/jev-1.13", "credential": "openrouter"}
    config_service.write_yaml_atomic(general_config_path(), data)
    res = api_client.delete("/api/v1/settings/connections/openrouter")
    assert res.status_code == 409
    assert res.json()["error"]["details"]["usages"] == ["Classificatore"]
    from rt.core.config import RTConfig
    classifier = RTConfig.model_validate(data).classifier
    for job in classifier.jobs.values():
        job.mode = "off"
    data["classifier"] = classifier.model_dump()
    config_service.write_yaml_atomic(general_config_path(), data)
    assert api_client.delete("/api/v1/settings/connections/openrouter").status_code == 200
    assert not _general().get("credentials")


def test_delete_secret_env_and_idempotent(api_client, ws):
    env_var = _connection(api_client, "Solo", (KEY_A,))[0]
    assert api_client.delete("/api/v1/secrets/NON_DICHIARATO").status_code == 404
    res = api_client.delete(f"/api/v1/secrets/{env_var}")
    assert res.status_code == 200
    assert res.json() == {"name": env_var, "set": False, "removed_from": ["env"]}
    assert KEY_A not in _env_text() and env_var not in os.environ
    creds = api_client.get("/api/v1/settings").json()["credentials"]
    assert next(c for c in creds if c["env_var"] == env_var)["set"] is False  # dichiarata, ma mancante
    assert api_client.delete(f"/api/v1/secrets/{env_var}").json()["removed_from"] == []


def test_delete_secret_from_store_like_cli_unset(api_client, ws, tmp_path, monkeypatch):
    from rt.cli import main
    from rt.security import secrets as sec
    from rt.services import secrets_service
    monkeypatch.setenv("RT_SECRETS_FILE", str(tmp_path / "secrets.enc"))
    monkeypatch.setenv("RT_MASTER_KEY", sec.generate_master_key())
    sec._reset_for_tests()
    secrets_service.init_store()
    try:
        assert api_client.put("/api/v1/secrets/RT_STT_API_KEY", json={"value": "stt-chiave-web-123456"}).json()["stored_in"] == "store"
        res = api_client.delete("/api/v1/secrets/RT_STT_API_KEY")
        assert res.json()["removed_from"] == ["store"]
        assert secrets_service.store().get("RT_STT_API_KEY") is None
        assert "RT_STT_API_KEY" not in os.environ
        assert api_client.get("/api/v1/settings").json()["transcription"]["api_key_set"] is False

        # stessa operazione da terminale: archivio e .env
        from rt.services import config_service
        secrets_service.set_secret("RT_STT_API_KEY", "stt-chiave-cli-654321")
        config_service.set_env_var(config_service.env_path(), "RT_STT_API_KEY", "stt-chiave-env-000000")
        try:
            main(["secrets", "unset", "RT_STT_API_KEY"])
        except SystemExit as exc:
            assert not exc.code
        assert secrets_service.store().get("RT_STT_API_KEY") is None
        assert "RT_STT_API_KEY" not in _env_text()
    finally:
        sec._reset_for_tests()


def test_system_info(api_client, ws, monkeypatch, tmp_path):
    from rt.core import version
    from rt.core import app_update
    monkeypatch.setattr(app_update, "effective_channel", lambda current: "beta")
    res = api_client.get("/api/v1/system/info")
    assert res.status_code == 200
    data = res.json()
    from rt.core.config import _default_project_root
    assert data["version"] == version.get_current_version(_default_project_root())
    assert data["update_channel"] == "beta"
    assert data["prerelease"] == version.is_prerelease(data["version"])
    assert os.path.isabs(data["data_dir"]) and data["python_version"].count(".") == 2


def test_delete_connection_model_404_409_and_conditional_pricing(api_client, api_token, ws):
    from rt.services import config_service, connections_service
    from rt.services.config_service import general_config_path

    _connection(api_client, "OR1", (KEY_A,))
    _connection(api_client, "OR2", (KEY_B,))
    api_client.post("/api/v1/settings/connections/OR1/models", json={"model": "openai/gpt-4.1"})
    api_client.post("/api/v1/settings/connections/OR1/models", json={"model": "anthropic/claude-sonnet"})
    api_client.post("/api/v1/settings/connections/OR2/models", json={"model": "openai/gpt-4.1"})

    pricing = {
        "openrouter": {
            "openai/gpt-4.1": {"input_per_million": 2.0, "output_per_million": 8.0},
            "anthropic/claude-sonnet": {"input_per_million": 3.0, "output_per_million": 15.0},
        }
    }
    assert api_client.put("/api/v1/settings/pricing", json=pricing).status_code == 200

    # 404 connessione o modello inesistente
    assert api_client.delete("/api/v1/settings/connections/Inesistente/models/openai/gpt-4.1").status_code == 404
    assert api_client.delete("/api/v1/settings/connections/OR1/models/inesistente/modello").status_code == 404

    # 409 se usato da una route (primaria)
    assert api_client.put("/api/v1/settings/phases/review", json={"connection": "OR1", "model": "anthropic/claude-sonnet"}).status_code == 200
    res = api_client.delete("/api/v1/settings/connections/OR1/models/anthropic/claude-sonnet")
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "model_in_use"
    assert res.json()["error"]["details"]["usages"] == ["Verifica (primaria)"]

    # 409 se usato dal classificatore con quella credenziale e modello
    data = _general()
    cred_or1 = next(c["name"] for c in data["credentials"] if "or1" in c["name"])
    data["classifier"] = {
        "model": "anthropic/claude-sonnet",
        "credential": cred_or1,
        "jobs": {"relevance": {"mode": "pipeline"}},
    }
    config_service.write_yaml_atomic(general_config_path(), data)
    res_cls = api_client.delete("/api/v1/settings/connections/OR1/models/anthropic/claude-sonnet")
    assert res_cls.status_code == 409
    assert "Classificatore" in res_cls.json()["error"]["details"]["usages"]

    # Libero il modello da Review e Classificatore -> rimozione ok e toglie il prezzo perché OR2 non ce l'ha
    assert api_client.put("/api/v1/settings/phases/review", json={"connection": "OR1", "model": "openai/gpt-4.1"}).status_code == 200
    data = _general()
    data["classifier"]["jobs"]["relevance"]["mode"] = "off"
    config_service.write_yaml_atomic(general_config_path(), data)

    with connections_service._CATALOG_LOCK:
        connections_service._CATALOG_CACHE[("OR1", "openrouter", "https://openrouter.ai/api/v1")] = (1e12, [])
    res_del_sole = api_client.delete("/api/v1/settings/connections/OR1/models/anthropic/claude-sonnet")
    assert res_del_sole.status_code == 200, res_del_sole.text
    or1 = next(c for c in res_del_sole.json()["connections"] if c["name"] == "OR1")
    assert "anthropic/claude-sonnet" not in or1["models"]
    assert "anthropic/claude-sonnet" not in res_del_sole.json()["pricing"].get("openrouter", {})
    with connections_service._CATALOG_LOCK:
        assert all(k[0] != "OR1" for k in connections_service._CATALOG_CACHE)

    # Rimuovendo openai/gpt-4.1 da OR2 (OR1 ce l'ha ancora): il prezzo RESTA
    res_del_shared = api_client.delete("/api/v1/settings/connections/OR2/models/openai/gpt-4.1")
    assert res_del_shared.status_code == 200, res_del_shared.text
    or2 = next(c for c in res_del_shared.json()["connections"] if c["name"] == "OR2")
    assert "openai/gpt-4.1" not in or2["models"]
    assert "openai/gpt-4.1" in res_del_shared.json()["pricing"]["openrouter"]


def test_add_and_delete_connection_key_env_store_and_409(api_client, ws, tmp_path, monkeypatch):
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    from rt.security import secrets as sec
    from rt.services import secrets_service

    _connection(api_client, "Studio", (KEY_A,))
    assert api_client.post("/api/v1/settings/connections/Inesistente/credentials", json={"api_key": KEY_B}).status_code == 404
    assert api_client.post("/api/v1/settings/connections/Studio/credentials", json={"api_key": "   "}).status_code == 422

    # Aggiunge seconda chiave e verifica immediata in ambiente senza riavvio
    res_add = api_client.post("/api/v1/settings/connections/Studio/credentials", json={"api_key": KEY_B})
    assert res_add.status_code == 200, res_add.text
    assert KEY_B not in res_add.text
    studio = next(c for c in res_add.json()["connections"] if c["name"] == "Studio")
    assert [c["name"] for c in studio["credentials"]] == ["web_studio_1", "web_studio_2"]
    assert all(c["set"] for c in studio["credentials"])
    assert GLOBAL_CREDENTIALS.get_api_key("web_studio_2") == KEY_B

    # Anche con store cifrato, la chiave aggiunta viene applicata subito all'ambiente
    monkeypatch.setenv("RT_SECRETS_FILE", str(tmp_path / "secrets.enc"))
    monkeypatch.setenv("RT_MASTER_KEY", sec.generate_master_key())
    sec._reset_for_tests()
    secrets_service.init_store()
    try:
        key_c = "sk-or-v1-segreto-store-CCCC-1122334455"
        res_store = api_client.post("/api/v1/settings/connections/Studio/credentials", json={"api_key": key_c})
        assert res_store.status_code == 200, res_store.text
        assert key_c not in res_store.text
        assert GLOBAL_CREDENTIALS.get_api_key("web_studio_3") == key_c
        assert secrets_service.store().get("RT_WEB_STUDIO_3_API_KEY") == key_c

        # Elimino web_studio_2 (non citata se rimuovo prima l'assegnazione) -> primo n libero al prossimo add
        assert api_client.delete("/api/v1/settings/connections/Studio/credentials/inesistente").status_code == 404
        res_del2 = api_client.delete("/api/v1/settings/connections/Studio/credentials/web_studio_2")
        assert res_del2.status_code == 200, res_del2.text
        studio_after = next(c for c in res_del2.json()["connections"] if c["name"] == "Studio")
        assert [c["name"] for c in studio_after["credentials"]] == ["web_studio_1", "web_studio_3"]
        assert "RT_WEB_STUDIO_2_API_KEY" not in os.environ

        # Riaggiungo -> riusa web_studio_2 (primo n libero)
        key_d = "sk-or-v1-segreto-riusato-DDDD-5566778899"
        res_readd = api_client.post("/api/v1/settings/connections/Studio/credentials", json={"api_key": key_d})
        assert res_readd.status_code == 200
        studio_readd = next(c for c in res_readd.json()["connections"] if c["name"] == "Studio")
        assert "web_studio_2" in [c["name"] for c in studio_readd["credentials"]]

        # Assegno fase (rotazione su tutte e 3): ogni chiave è in uso -> 409
        assert api_client.put("/api/v1/settings/phases/outline", json={"connection": "Studio", "model": "m/out"}).status_code == 200
        res_in_use = api_client.delete("/api/v1/settings/connections/Studio/credentials/web_studio_1")
        assert res_in_use.status_code == 409
        assert res_in_use.json()["error"]["code"] == "credential_in_use"
        assert res_in_use.json()["error"]["details"]["usages"] == ["Scaletta (primaria)", "Classificatore"]
        res_in_use_2 = api_client.delete("/api/v1/settings/connections/Studio/credentials/web_studio_2")
        assert res_in_use_2.status_code == 409
        assert res_in_use_2.json()["error"]["details"]["usages"] == ["Scaletta (primaria)"]
    finally:
        sec._reset_for_tests()


def test_delete_last_key_blocked_when_connection_in_use_and_allowed_when_unused(api_client, ws):
    _connection(api_client, "Singola", (KEY_A,))
    assert api_client.put("/api/v1/settings/phases/rewrite", json={"connection": "Singola", "model": "m/rw"}).status_code == 200
    res_409 = api_client.delete("/api/v1/settings/connections/Singola/credentials/web_singola_1")
    assert res_409.status_code == 409
    assert res_409.json()["error"]["code"] == "credential_in_use"

    # Riassegno Rewrite ad un'altra connessione: ora l'ultima chiave può essere eliminata lasciando 0 chiavi
    _connection(api_client, "Altra", (KEY_B,))
    assert api_client.put("/api/v1/settings/phases/rewrite", json={"connection": "Altra", "model": "m/rw"}).status_code == 200
    res_ok = api_client.delete("/api/v1/settings/connections/Singola/credentials/web_singola_1")
    assert res_ok.status_code == 200, res_ok.text
    singola = next(c for c in res_ok.json()["connections"] if c["name"] == "Singola")
    assert singola["credentials"] == []
    assert all(c["name"] != "web_singola_1" for c in res_ok.json()["credentials"])
