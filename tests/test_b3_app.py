"""
tests/test_b3_app.py
Test unitari e di integrazione per le correzioni dell'app desktop e delle impostazioni (b3-app):
U1-U8 e A1-A4, usando sempre RT_DATA_DIR/HOME/USERPROFILE temporanei e keyring null.
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
import types
from pathlib import Path

import pytest


@pytest.fixture
def isolated_rt_env(tmp_path, monkeypatch):
    data_dir = tmp_path / "rt-data"
    home_dir = tmp_path / "home"
    data_dir.mkdir()
    home_dir.mkdir()
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.setenv("HOME", str(home_dir))
    monkeypatch.setenv("USERPROFILE", str(home_dir))
    monkeypatch.setenv("PYTHON_KEYRING_BACKEND", "keyring.backends.null.Keyring")
    return data_dir


def test_u1_azione_avanzata_nessun_modale_nativo(isolated_rt_env, tmp_path, monkeypatch):
    import rt.window as win_mod
    from rt.services.doctor_service import Check

    confirm_calls = []
    notice_calls = []

    class FakeWindow:
        def __init__(self):
            self.js_calls = []
            self.destroyed = False

        def create_confirmation_dialog(self, *args, **kwargs):
            confirm_calls.append((args, kwargs))
            return False

        def evaluate_js(self, script):
            self.js_calls.append(script)
            return True

        def destroy(self):
            self.destroyed = True

    window = FakeWindow()
    monkeypatch.setattr(win_mod, "_notice", lambda w, msg: notice_calls.append(msg))
    monkeypatch.setattr("rt.api.auth.saved_token", lambda: "tok-12345")
    monkeypatch.setattr("rt.api.auth.drop_other_sessions", lambda keep: 2)
    monkeypatch.setattr("rt.api.auth.create_login_code", lambda: "code-abc")
    monkeypatch.setattr(win_mod, "_copy_to_clipboard", lambda text: True)

    api = win_mod.DesktopApi(window, base_url="http://127.0.0.1:8765")

    res_copy = api.azione_avanzata("copia_token")
    assert res_copy == {"ok": True, "copiato": True}

    res_disc = api.azione_avanzata("scollega_dispositivi")
    assert res_disc["ok"] is True
    assert res_disc["login_code"] == "code-abc"
    assert "Altri dispositivi scollegati" in res_disc["messaggio"]

    monkeypatch.setattr(win_mod, "_chosen_file", lambda w, save=False: str(tmp_path / "export-test.zip"))
    monkeypatch.setattr("rt.db.engine.require_database", lambda: object())
    monkeypatch.setattr("rt.services.lesson_service.configured_lessons_root", lambda: tmp_path)
    monkeypatch.setattr("rt.storage.migrate.folder_lessons", lambda db, root: ["1"])
    res_exp = api.azione_avanzata("esporta_tutto")
    assert res_exp["ok"] is True
    assert res_exp["conferma"]["azione"] == "esporta_tutto"
    assert res_exp["conferma"]["percorso"].endswith("export-test.zip")

    started = []
    monkeypatch.setattr(win_mod, "_stream_backup", lambda w, args, tipo="backup", on_stop=None, on_success=None: started.append((tipo, args)) or True)
    res_conf = api.conferma_azione("esporta_tutto", res_exp["conferma"]["percorso"])
    assert res_conf == {"ok": True}
    assert started and started[0][0] == "esporta"

    zip_in = tmp_path / "import-test.zip"
    zip_in.write_bytes(b"PK\x03\x04")
    monkeypatch.setattr(win_mod, "_chosen_file", lambda w, save=False: str(zip_in))
    monkeypatch.setattr(
        "rt.services.backup_service.inspect_backup_zip",
        lambda path: {"segreti": False, "created": "2026-12-01T10:00:00", "rt_version": "4.3.11"},
    )
    res_imp = api.azione_avanzata("importa")
    assert res_imp["ok"] is True
    assert res_imp["conferma"]["azione"] == "importa"
    assert res_imp["conferma"]["percorso"] == str(zip_in)

    monkeypatch.setattr(
        "rt.services.backup_service.list_pre_update_backups",
        lambda: [{"path": str(tmp_path / "pre-upd.zip"), "version": "4.3.10", "created": "2026-12-01T10:00:00"}],
    )
    monkeypatch.setattr("rt.services.backup_service.restore_pre_update_backup", lambda path: str(tmp_path / "aside"))
    monkeypatch.setattr("rt.desktop.stop_background", lambda base_url: None)
    monkeypatch.setattr("rt.db.engine.reset_database_cache", lambda: None)
    monkeypatch.setattr(win_mod, "_restart_after_import", lambda w, via_ui=False: None)
    res_rest = api.azione_avanzata("ripristina_pre_aggiornamento")
    assert res_rest["ok"] is True

    monkeypatch.setattr(
        "rt.services.doctor_service.run_checks",
        lambda **kw: [Check("Motore dati", "ok", "pronto"), Check("Microfono", "fail", "controlla i permessi", "Apri Preferenze")],
    )
    monkeypatch.setattr(win_mod, "_open_path", lambda path: None)
    res_diag = api.azione_avanzata("diagnostica")
    assert res_diag["ok"] is True
    assert res_diag["diagnostica"]["status"] == "fail"
    assert "1 problema" in res_diag["diagnostica"]["riassunto"]
    assert Path(res_diag["diagnostica"]["percorso"]).exists()

    assert confirm_calls == []
    assert notice_calls == []


def test_u2_esci_e_system_quit_chiudono_finestra(api_client, isolated_rt_env, monkeypatch):
    import rt.window as win_mod

    destroyed = []
    stopped = []

    class FakeWindow:
        def destroy(self):
            destroyed.append(True)

    monkeypatch.setattr("rt.desktop.stop_background", lambda base_url: stopped.append(base_url))

    created_threads = []
    real_thread = threading.Thread

    def capture_thread(*args, **kwargs):
        t = real_thread(*args, **kwargs)
        created_threads.append((t, kwargs.get("daemon")))
        return t

    monkeypatch.setattr(win_mod.threading, "Thread", capture_thread)

    desktop_api = win_mod.DesktopApi(FakeWindow(), base_url="http://127.0.0.1:8765")
    res = desktop_api.azione_avanzata("esci")
    assert res == {"ok": True}
    assert destroyed == [True]
    assert len(created_threads) == 1
    assert created_threads[0][1] is False
    created_threads[0][0].join(timeout=2.0)
    assert stopped == ["http://127.0.0.1:8765"]

    # Anche POST /api/v1/system/quit invoca close_existing_window oltre a should_exit = True
    from fastapi.testclient import TestClient

    closed = []
    monkeypatch.setattr(win_mod, "close_existing_window", lambda timeout=2.0: closed.append(timeout) or True)
    fake_server = types.SimpleNamespace(should_exit=False)
    api_client.app.state.uvicorn_server = fake_server
    local_client = TestClient(api_client.app, client=("127.0.0.1", 1234), headers=api_client.headers)
    resp = local_client.post("/api/v1/system/quit")
    assert resp.status_code == 204
    assert fake_server.should_exit is True
    for _ in range(40):
        if closed:
            break
        time.sleep(0.02)
    assert closed == [2.0]


def test_a1_import_desktop_e_window_senza_moduli_pesanti(isolated_rt_env):
    repo_root = Path(__file__).resolve().parents[1]
    env = os.environ.copy()
    env["RT_DATA_DIR"] = str(isolated_rt_env)
    env["PYTHON_KEYRING_BACKEND"] = "keyring.backends.null.Keyring"
    code = (
        "import sys, rt.desktop, rt.window\n"
        "bad = [m for m in ('fastapi', 'pydantic', 'sqlalchemy', 'alembic', 'requests', 'yaml', 'rt.api.app', 'rt.core.config', 'rt.services.data_service') if m in sys.modules]\n"
        "assert not bad, f'moduli pesanti caricati in avvio: {bad}'\n"
    )
    proc = subprocess.run([sys.executable, "-c", code], cwd=repo_root, env=env, capture_output=True, text=True, check=False)
    assert proc.returncode == 0, proc.stderr + proc.stdout


def test_a2_run_windows_avvia_serve_prima_di_prepare(isolated_rt_env, monkeypatch):
    import rt.desktop as dt
    from rt import window

    events = []
    phases = []

    monkeypatch.setattr(window, "can_open", lambda: True)
    monkeypatch.setattr(dt, "ensure_capture_browser", lambda say: events.append("capture_browser"))
    monkeypatch.setattr(dt, "_spawn_windows_server", lambda port, say: events.append("spawn_serve") or (8765, True, 0.0))

    def fake_wait_for_api(port, *, stop_event, on_tick=None):
        events.append("wait_for_api")
        log_path = isolated_rt_env / "logs" / "desktop.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_path.write_text("avvio\n⏱ Dati preparati in 0.1 s.\n", encoding="utf-8")
        if on_tick:
            on_tick()
        return True

    monkeypatch.setattr(dt, "_wait_for_api", fake_wait_for_api)

    def fake_splash(prepare_fn, first_open=False):
        assert first_open is True
        events.append("splash")
        url = prepare_fn(lambda phase, lines=None: phases.append(phase) if phase else None, threading.Event())
        assert url == "http://127.0.0.1:8765"
        return 0

    monkeypatch.setattr(window, "open_splash_window", fake_splash)

    rc = dt.run_windows(
        None,
        True,
        lambda _m: None,
        needs_prepare=True,
        prepare_cb=lambda _say: events.append("prepare_cb") or True,
    )
    assert rc == 0
    assert events.index("spawn_serve") < events.index("splash") < events.index("prepare_cb")
    assert "Preparo i dati…" in phases
    assert "Avvio il motore…" in phases


def test_a3_open_database_nuovo_db_una_transazione_senza_alembic(isolated_rt_env, monkeypatch):
    from alembic import command as alembic_command
    from alembic.config import Config
    from sqlalchemy import create_engine, inspect, text
    from rt.db.engine import open_database

    db_path = isolated_rt_env / "fresh-fast.db"
    db_url = f"sqlite:///{db_path}"
    real_import = __builtins__["__import__"] if isinstance(__builtins__, dict) else getattr(__builtins__, "__import__")

    def forbid_alembic(name, globals=None, locals=None, fromlist=(), level=0):
        if name == "alembic" or name.startswith("alembic."):
            raise AssertionError("open_database non deve importare alembic per un DB nuovo")
        return real_import(name, globals, locals, fromlist, level)

    monkeypatch.setattr("builtins.__import__", forbid_alembic)
    db = open_database(db_url)
    try:
        tables = set(inspect(db.engine).get_table_names())
        assert "lessons" in tables
        assert "alembic_version" in tables
        with db.engine.connect() as conn:
            ver = conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            assert ver
    finally:
        db.engine.dispose()

    monkeypatch.undo()
    import io
    cfg = Config(stdout=io.StringIO())
    cfg.set_main_option("script_location", str(Path(__file__).resolve().parents[1] / "rt" / "db" / "migrations"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    check_engine = create_engine(db_url)
    try:
        with check_engine.connect() as conn:
            cfg.attributes["connection"] = conn
            alembic_command.check(cfg)
    finally:
        check_engine.dispose()


def test_a4_settings_e_components_senza_lavoro_inutile(api_client, isolated_rt_env, monkeypatch):
    import requests
    from rt.api.routers import components as comp_router
    import rt.core.config as rt_config

    # Settings: 0 richieste HTTP e al massimo 1 reload di .env per snapshot()
    http_calls = []
    monkeypatch.setattr(requests, "get", lambda *a, **k: http_calls.append(a) or (_ for _ in ()).throw(AssertionError("Nessuna GET di rete in GET /settings")))
    env_reloads = []
    real_load_env = rt_config.load_env_file
    monkeypatch.setattr(rt_config, "load_env_file", lambda *a, **k: env_reloads.append(1) or real_load_env(*a, **k))

    res = api_client.get("/api/v1/settings")
    assert res.status_code == 200
    assert http_calls == []
    assert len(env_reloads) == 1

    # Components: cache 10s e invalidazione su mutazione
    comp_router.invalidate_components_cache()
    list_calls = []
    monkeypatch.setattr(
        "rt.core.components.list_components",
        lambda **kw: list_calls.append(1) or [{
            "id": "transcription",
            "name": "Trascrizione",
            "description": "Motore offline",
            "detail": "Pronto",
            "required": True,
            "state": "ready",
            "approx_bytes": 100,
        }],
    )
    r1 = api_client.get("/api/v1/components")
    r2 = api_client.get("/api/v1/components")
    assert r1.status_code == 200 and r2.status_code == 200
    assert len(list_calls) == 1

    comp_router.invalidate_components_cache()
    r3 = api_client.get("/api/v1/components")
    assert r3.status_code == 200
    assert len(list_calls) == 2


def test_u7_e_u8_catalogo_consigliato_e_stima_prezzo(api_client, isolated_rt_env, monkeypatch):
    from rt.services import connections_service as cs
    from rt.services import recommended_models as rm

    monkeypatch.setattr(rm, "recommended_for_phase", lambda phase=None: ["openai/gpt-6-luna"])
    payload = {
        "data": [
            {"id": "anthropic/claude-haiku", "name": "Claude Haiku", "pricing": {"prompt": "0.000001", "completion": "0.000005"}},
            {"id": "openai/gpt-6-luna", "name": "GPT-6 Luna", "pricing": {"prompt": "0.0000001", "completion": "0.0000005"}},
        ]
    }
    items = cs._parse_catalog_payload("openrouter", payload)
    assert items[0]["id"] == "openai/gpt-6-luna"
    assert items[0]["recommended"] is True
    assert items[1]["recommended"] is False

    # gpt-6-luna usa automaticamente i prezzi appena letti dal catalogo
    res = api_client.get("/api/v1/settings/estimate?provider=openrouter&model=openai/gpt-6-luna")
    assert res.status_code == 200
    data = res.json()
    assert data["cost_eur"] is not None
    assert data["cost_eur"] > 0
    assert data["formatted"].startswith("circa ")

    # Anche passando direttamente prompt_price e completion_price
    res2 = api_client.get("/api/v1/settings/estimate?provider=custom&model=new-model&prompt_price=0.10&completion_price=0.50")
    assert res2.status_code == 200
    assert res2.json()["cost_eur"] == data["cost_eur"]


def test_catalog_reads_temperature_support_from_supported_parameters():
    from rt.services import connections_service as cs

    payload = {
        "data": [
            {"id": "a/with-temp", "supported_parameters": ["max_tokens", "temperature"]},
            {"id": "b/no-temp", "supported_parameters": ["max_tokens", "reasoning"]},
            {"id": "c/unknown"},
        ]
    }
    by_id = {item["id"]: item for item in cs._parse_raw_catalog_payload("openrouter", payload)}
    assert by_id["a/with-temp"]["supports_temperature"] is True
    assert by_id["b/no-temp"]["supports_temperature"] is False
    assert by_id["c/unknown"]["supports_temperature"] is None
