"""Test automatici completi per piani-agy-4.3.11/b2-avvio.md (A1-A11, D backend).
Tutti i test usano RT_DATA_DIR, HOME, USERPROFILE finti e keyring null."""
import json
import logging
import os
import subprocess
import sys
import threading
import time
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock

import pytest

from rt import desktop, tray_windows, window
from rt.api import auth, launcher, server
from rt.services import data_service, service_manager as sm


@pytest.fixture
def fake_env(tmp_path, monkeypatch):
    home = tmp_path / "home"
    data_dir = tmp_path / "data"
    home.mkdir()
    data_dir.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.setenv("PYTHON_KEYRING_BACKEND", "keyring.backends.null.Keyring")
    return tmp_path, home, data_dir


class _FakeEvent:
    def __init__(self):
        self.callbacks = []
        self._set = False

    def __iadd__(self, cb):
        self.callbacks.append(cb)
        return self

    def is_set(self):
        return self._set


@pytest.fixture
def fake_webview(monkeypatch):
    fake = ModuleType("webview")
    fake.settings = {}
    fake.FileDialog = SimpleNamespace(OPEN=10, FOLDER=20, SAVE=30)
    win = Mock()
    win.events = SimpleNamespace(
        loaded=_FakeEvent(),
        shown=_FakeEvent(),
        initialized=_FakeEvent(),
        closed=_FakeEvent(),
        closing=_FakeEvent(),
    )
    fake.create_window = Mock(return_value=win)
    fake.start = Mock()
    menu = ModuleType("webview.menu")
    menu.Menu = lambda title, items: SimpleNamespace(title=title, items=items)
    menu.MenuAction = lambda title, fn: SimpleNamespace(title=title, function=fn)
    menu.MenuSeparator = type("MenuSeparator", (), {})
    monkeypatch.setitem(sys.modules, "webview", fake)
    monkeypatch.setitem(sys.modules, "webview.menu", menu)
    return fake, win


# ------------------------------------------------------------------ A1: Splash screen
def test_a1_splash_html_variants():
    html_warm = window.build_splash_html(first_open=False, show_details=False, initial_phase="Avvio il motore…")
    assert "Avvio il motore…" in html_warm
    assert 'class="first-open" style="display:none;"' in html_warm
    assert 'id="rt-details" class="details" style="display:none;"' in html_warm
    assert "Copia diagnostica" in html_warm

    html_first_shift = window.build_splash_html(first_open=True, show_details=True, initial_phase="Preparo i dati…")
    assert "Preparo i dati…" in html_first_shift
    assert "La prima apertura richiede circa un minuto" in html_first_shift
    assert 'class="first-open" style=""' in html_first_shift
    assert 'id="rt-details" class="details" style="display:block;"' in html_first_shift
    assert "Nascondi dettagli" in html_first_shift


def test_a1_open_splash_window_creates_html_first_then_loads_spa(fake_env, fake_webview, monkeypatch):
    _tmp, _home, data_dir = fake_env
    fake, win = fake_webview
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(auth, "create_login_code", lambda: "splashcode")

    events = []

    def create_win(*args, **kwargs):
        events.append(("create_window", kwargs.get("html") is not None))
        return win

    fake.create_window.side_effect = create_win

    splash_ready = threading.Event()

    def fake_start(**kwargs):
        # Simula il caricamento della pagina statica locale
        for cb in win.events.loaded.callbacks:
            cb()
        splash_ready.set()
        # Attende che il thread di preparazione chiami load_url
        deadline = time.monotonic() + 3.0
        while not win.load_url.called and time.monotonic() < deadline:
            time.sleep(0.02)
        # Simula il caricamento della SPA
        for cb in win.events.loaded.callbacks:
            cb()

    fake.start.side_effect = fake_start

    def prepare_fn(report, stop_event):
        splash_ready.wait(timeout=2.0)
        report("Preparo i dati…", ["2026-12-02 04:00:00 ⏱ Dati preparati in 0.1 s."])
        report("Avvio il motore…", ["2026-12-02 04:00:00 ⏱ API pronta in 0.2 s."])
        return "http://127.0.0.1:8765"

    rc = window.open_splash_window(prepare_fn, first_open=True, shift_pressed=True)
    assert rc == 0
    assert events == [("create_window", True)]
    win.load_url.assert_called_once_with("http://127.0.0.1:8765/login?code=splashcode&app=1")
    js_calls = [c.args[0] for c in win.evaluate_js.call_args_list]
    assert any("__rtSplashUpdate" in call for call in js_calls)
    assert (data_dir / "logs" / "desktop.log").is_file()


def test_a1_open_splash_window_timeout_opens_details_and_error(fake_env, fake_webview, monkeypatch):
    _tmp, _home, _data_dir = fake_env
    fake, win = fake_webview
    monkeypatch.setattr(sys, "platform", "linux")

    def fake_start(**kwargs):
        for cb in win.events.loaded.callbacks:
            cb()
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            calls = [c.args[0] for c in win.evaluate_js.call_args_list]
            if any("__rtSplashError" in call for call in calls):
                break
            time.sleep(0.02)

    fake.start.side_effect = fake_start

    def failing_prepare(report, stop_event):
        report("Avvio il motore…", ["2026-12-02 04:00:00 ⏱ Timeout test"])
        raise TimeoutError("RT non risponde entro 90 secondi.")

    assert window.open_splash_window(failing_prepare, first_open=False, shift_pressed=False) == 0
    calls = [c.args[0] for c in win.evaluate_js.call_args_list]
    assert any("__rtSplashError" in call and "90 secondi" in call for call in calls)


def test_a1_desktop_api_copia_diagnostica(fake_env, monkeypatch):
    _tmp, _home, data_dir = fake_env
    logs = data_dir / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    (logs / "desktop.log").write_text("2026-12-02 ⏱ Avvio ok\n", encoding="utf-8")
    (logs / "api.log").write_text("2026-12-02 API ok\n", encoding="utf-8")
    copied = []
    monkeypatch.setattr(window, "_copy_to_clipboard", copied.append)
    api = window.DesktopApi(Mock(), "http://127.0.0.1:8765")
    res = api.copia_diagnostica()
    assert res == {"ok": True}
    assert len(copied) == 1
    assert "desktop.log" in copied[0] and "⏱ Avvio ok" in copied[0]
    assert "api.log" in copied[0] and "API ok" in copied[0]


# ------------------------------------------------------------------ A2: Parallel startup & lazy imports
def test_a2_run_windows_spawns_serve_before_importing_webview(fake_env, monkeypatch):
    _tmp, _home, data_dir = fake_env
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(window, "can_open", lambda: True)
    monkeypatch.setattr(desktop.os.path, "isfile", lambda p: True)
    monkeypatch.setattr(sm, "choose_port", lambda say: 8765)

    order = []
    api_up = False

    def fake_api_is_up(port):
        return api_up

    def fake_popen(*args, **kwargs):
        nonlocal api_up
        order.append("spawn_serve")
        api_up = True
        return SimpleNamespace(pid=4321)

    def fake_splash(prepare_fn, **kwargs):
        order.append("open_splash_window")
        url = prepare_fn(lambda *a, **k: None, threading.Event())
        assert url == "http://127.0.0.1:8765"
        return 0

    monkeypatch.setattr(sm, "api_is_up", fake_api_is_up)
    monkeypatch.setattr(desktop.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(window, "open_splash_window", fake_splash)

    assert desktop.run_windows(None, True, lambda _m: None, needs_prepare=False) == 0
    assert order == ["spawn_serve", "open_splash_window"]
    assert (data_dir / "run" / "server.pid").read_text().strip() == "4321"


def test_a2_lazy_imports_on_desktop_and_create_app(fake_env):
    _tmp, home, data_dir = fake_env
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    env = {
        **os.environ,
        "HOME": str(home),
        "USERPROFILE": str(home),
        "RT_DATA_DIR": str(data_dir),
        "PYTHON_KEYRING_BACKEND": "keyring.backends.null.Keyring",
        "RT_DATABASE_URL": "off",
    }
    # 1) rt.desktop import non importa webview, rt.cli, pydantic, sqlalchemy, alembic
    code_desktop = (
        "import sys; import rt.desktop; "
        "bad = [m for m in ('webview', 'rt.cli', 'pydantic', 'sqlalchemy', 'alembic', 'requests') if m in sys.modules]; "
        "assert not bad, f'Import pesanti in rt.desktop: {bad}'"
    )
    res1 = subprocess.run([sys.executable, "-c", code_desktop], cwd=repo_root, env=env, capture_output=True, text=True)
    assert res1.returncode == 0, res1.stderr

    # 2) create_app non importa alembic, requests, rt.llm.client
    code_app = (
        "import sys; from rt.api.app import create_app; create_app(serve_spa=False); "
        "bad = [m for m in ('alembic', 'requests', 'rt.llm.client') if m in sys.modules]; "
        "assert not bad, f'Import pesanti in create_app: {bad}'"
    )
    res2 = subprocess.run([sys.executable, "-c", code_app], cwd=repo_root, env=env, capture_output=True, text=True)
    assert res2.returncode == 0, res2.stderr


def test_a2_fast_head_revision_matches_alembic_and_skips_alembic_when_migrated(fake_env, rt_db):
    from rt.db.engine import _fast_head_revision, head_revision
    assert _fast_head_revision() == head_revision()

    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    _tmp, home, data_dir = fake_env
    env = {
        **os.environ,
        "HOME": str(home),
        "USERPROFILE": str(home),
        "RT_DATA_DIR": str(data_dir),
        "PYTHON_KEYRING_BACKEND": "keyring.backends.null.Keyring",
        "RT_DATABASE_URL": rt_db.url,
    }
    code = (
        "import sys; from rt.db.engine import open_database; "
        "db = open_database(" + repr(rt_db.url) + "); db.engine.dispose(); "
        "assert 'alembic' not in sys.modules, 'alembic importato su DB già aggiornato'"
    )
    res = subprocess.run([sys.executable, "-c", code], cwd=repo_root, env=env, capture_output=True, text=True)
    assert res.returncode == 0, res.stderr


# ------------------------------------------------------------------ A3: Instant reopen + hide on X
def test_a3_closing_hides_on_windows_when_background_mode(fake_env, fake_webview, monkeypatch):
    from rt.core import config as cfg_mod
    _fake, win = fake_webview
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(auth, "create_login_code", lambda: "c1")
    monkeypatch.setattr(window, "_activate_existing", lambda: False)
    monkeypatch.setattr(window.ctypes, "windll", SimpleNamespace(
        shell32=SimpleNamespace(SetCurrentProcessExplicitAppUserModelID=Mock())), raising=False)
    monkeypatch.setattr(cfg_mod, "load_config", lambda *a, **kw: cfg_mod.RTConfig(ui=cfg_mod.UiConfig(close_action="background")))

    closing_results = []

    def fake_start(**kwargs):
        # Simula click sulla X
        closing_results.append(win.events.closing.callbacks[0]())

    _fake.start.side_effect = fake_start
    assert window.open_window("http://127.0.0.1:8765") == 0
    assert closing_results == [False]
    win.hide.assert_called_once()


def test_a3_signal_listener_shows_hidden_window_and_fast_main_exits(fake_env, monkeypatch):
    _tmp, _home, data_dir = fake_env
    (data_dir / "run").mkdir(parents=True, exist_ok=True)
    (data_dir / "run" / "window.pid").write_text(f"{os.getpid()}\n", encoding="utf-8")

    fake_win = Mock()
    wake = threading.Event()
    cleanup = window._start_signal_listener(fake_win, wake)
    try:
        # Chiamata a desktop.main senza importare webview o chiamare cmd_desktop
        called = []
        monkeypatch.setattr(desktop, "cmd_desktop", lambda args: called.append(args))
        assert desktop.main([]) == 0
        assert called == []
        fake_win.show.assert_called_once()
        assert wake.is_set()
    finally:
        cleanup()
    assert not (data_dir / "run" / "window.signal.json").exists()


def test_a3_tray_open_rt_activates_existing_without_spawning(fake_env, monkeypatch):
    import ctypes
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(
        user32=SimpleNamespace(AllowSetForegroundWindow=Mock())), raising=False)
    monkeypatch.setattr(window, "_activate_existing", lambda: True)
    popen = Mock(side_effect=AssertionError("Non deve lanciare un secondo rt desktop"))
    monkeypatch.setattr(tray_windows.subprocess, "Popen", popen)
    tray_windows.open_rt()
    popen.assert_not_called()


# ------------------------------------------------------------------ A5: Logs unbuffered & worker.log
def test_a5_stamped_stream_flushes_immediately_and_serve_sets_worker_log(fake_env, monkeypatch):
    _tmp, _home, data_dir = fake_env
    from rt.core.log_stamp import StampedStream

    log_file = data_dir / "logs" / "api.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)
    # Apri con buffering a blocchi (default >0) e verifica che StampedStream faccia flush su newline
    with open(log_file, "a", encoding="utf-8", buffering=8192) as raw:
        stamped = StampedStream(raw)
        stamped.write("Avvio immediato\n")
        # Lettura prima della chiusura dello stream: deve già essere su disco!
        assert "Avvio immediato" in log_file.read_text(encoding="utf-8")

    captured = {}

    def fake_run_spa(**kwargs):
        captured.update(kwargs)
        return 0

    monkeypatch.setattr(launcher, "run_spa", fake_run_spa)
    assert desktop._serve(8765) == 0
    assert captured["worker_log"] == str(data_dir / "logs" / "worker.log")


def test_a5_launcher_redirects_worker_to_worker_log_with_unbuffered(fake_env, monkeypatch):
    _tmp, _home, data_dir = fake_env
    worker_log = data_dir / "logs" / "worker.log"
    popen_calls = []

    class FakeProc:
        pid = 999

        def poll(self):
            return 0

    def fake_popen(cmd, **kwargs):
        popen_calls.append((cmd, kwargs))
        kwargs["stdout"].write("riga worker\n")
        kwargs["stdout"].flush()
        return FakeProc()

    monkeypatch.setattr(launcher.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(launcher, "worker_concurrency", lambda: 2)
    monkeypatch.setattr(launcher, "_already_running", lambda *a: False)
    monkeypatch.setattr(auth, "create_login_code", lambda: "codice-test")
    monkeypatch.setattr("uvicorn.Server.run", lambda *a, **k: None)
    monkeypatch.setattr("rt.api.server.prepare", lambda **k: True)
    monkeypatch.setattr(launcher, "_open_when_ready", lambda *a: None)

    assert launcher.run_spa(open_browser=False, say=lambda _m: None, worker_log=str(worker_log)) == 0
    assert len(popen_calls) == 1
    kw = popen_calls[0][1]
    assert kw["stdin"] == subprocess.DEVNULL
    assert kw["stderr"] == subprocess.STDOUT
    assert kw["env"]["PYTHONUNBUFFERED"] == "1"
    assert "riga worker" in worker_log.read_text(encoding="utf-8")


def test_a5_restart_process_reopens_api_log_in_append(fake_env, monkeypatch):
    _tmp, _home, data_dir = fake_env
    logs = data_dir / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    api_log = logs / "api.log"
    api_log.write_text("riga precedente\n", encoding="utf-8")

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "argv", ["rt", "desktop", "--serve"])
    captured = {}

    def fake_popen(args, **kwargs):
        captured["args"] = args
        captured["kwargs"] = kwargs
        kwargs["stdout"].write("riga dopo riavvio\n")
        kwargs["stdout"].flush()
        return SimpleNamespace(pid=777)

    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    server.restart_process()
    assert captured["kwargs"]["stdin"] == subprocess.DEVNULL
    assert captured["kwargs"]["env"]["PYTHONUNBUFFERED"] == "1"
    text = api_log.read_text(encoding="utf-8")
    assert "riga precedente" in text and "riga dopo riavvio" in text


# ------------------------------------------------------------------ A6: Slow request logging
def test_a6_slow_request_middleware_logs_only_above_threshold(api_client, caplog):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from rt.api.app import SlowRequestMiddleware

    app = FastAPI()
    app.add_middleware(SlowRequestMiddleware, threshold_ms=250.0)

    @app.get("/api/v1/fast")
    def fast():
        return {"ok": True}

    @app.get("/api/v1/slow")
    def slow():
        time.sleep(0.4)
        return {"ok": True}

    @app.get("/api/v1/jobs/1/events")
    def events():
        time.sleep(0.4)
        return {"ok": True}

    client = TestClient(app)
    with caplog.at_level(logging.WARNING, logger="uvicorn.error"):
        assert client.get("/api/v1/fast").status_code == 200
        assert client.get("/api/v1/slow").status_code == 200
        assert client.get("/api/v1/jobs/1/events").status_code == 200

    messages = [r.getMessage() for r in caplog.records if r.name == "uvicorn.error"]
    assert any("GET /api/v1/slow" in m and "ms" in m for m in messages)
    assert not any("/api/v1/fast" in m for m in messages)
    assert not any("/events" in m for m in messages)


# ------------------------------------------------------------------ A7: Component download logging
def test_a7_download_log_tracker_logs_start_milestones_speed_and_sha(capsys):
    from rt.core import onnx_stt
    tracker = onnx_stt.DownloadLogTracker("modello di trascrizione", total_bytes=10 * 1024 * 1024)
    tracker.start()
    tracker.update(3 * 1024 * 1024)
    tracker.update(5 * 1024 * 1024)
    tracker.update(8 * 1024 * 1024)
    tracker.finish(10 * 1024 * 1024, sha256_verified=True)

    out = capsys.readouterr().out
    assert "Download modello di trascrizione avviato" in out
    assert "25%" in out and "50%" in out and "75%" in out
    assert "MB/s" in out
    assert "SHA256 verificato" in out


def test_a7_download_log_tracker_fail_and_reason(capsys):
    from rt.core import onnx_stt
    tracker = onnx_stt.DownloadLogTracker("LibreOffice", total_bytes=10 * 1024 * 1024)
    tracker.start()
    tracker.update(4 * 1024 * 1024)
    tracker.fail("annullato")

    out = capsys.readouterr().out
    assert "[componenti] Download LibreOffice interrotto al 40% (4.0/10.0 MB): annullato" in out
    assert onnx_stt.download_fail_reason(KeyboardInterrupt()) == "RT chiuso"
    assert onnx_stt.download_fail_reason(RuntimeError("Download annullato")) == "annullato"
    assert len(onnx_stt.download_fail_reason(ValueError("E" * 300))) == 200


# ------------------------------------------------------------------ A8: Tray icon join on stop
def test_a8_tray_stop_joins_icon_thread():
    tray = tray_windows.Tray("http://127.0.0.1:8765")
    finished = threading.Event()
    icon = SimpleNamespace(stopped=False)

    def fake_stop():
        icon.stopped = True

    icon.stop = fake_stop
    tray._icon = icon

    def fake_thread():
        time.sleep(0.05)
        finished.set()

    t = threading.Thread(target=fake_thread, daemon=True)
    tray._thread = t
    t.start()
    tray.stop(timeout=2.0)
    assert icon.stopped is True
    assert finished.is_set()
    assert not t.is_alive()


# ------------------------------------------------------------------ A9: Worker concurrency
@pytest.mark.parametrize("cores,expected", [(1, 1), (2, 2), (4, 4), (8, 4), (16, 4)])
def test_a9_worker_concurrency_capped_at_4_and_physical_cores(monkeypatch, cores, expected):
    monkeypatch.setattr(launcher, "_physical_cores", lambda: cores)
    assert launcher.worker_concurrency() == expected


# ------------------------------------------------------------------ A10: from_layout on new install
def test_a10_from_layout_new_when_nothing_migrated(fake_env, monkeypatch):
    tmp_path, home, data_dir = fake_env
    root = tmp_path / "app"
    root.mkdir()
    monkeypatch.setattr(data_service.paths, "project_root", lambda: str(root))
    plan = data_service.migrate(target=str(data_dir), check_services=False, say=lambda _m: None)
    assert plan.steps == []
    marker = json.loads((data_dir / "rt-data.json").read_text(encoding="utf-8"))
    assert marker["from_layout"] == "new"


# ------------------------------------------------------------------ A11: Windows no console flags + DEVNULL
def test_a11_windows_subprocesses_use_no_console_and_devnull(fake_env, monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(desktop.os.path, "isfile", lambda p: True)
    monkeypatch.setattr(sm, "api_is_up", lambda port: False)
    monkeypatch.setattr(sm, "choose_port", lambda say: 8765)

    popen_calls = []
    monkeypatch.setattr(desktop.subprocess, "Popen", lambda *a, **kw: popen_calls.append(kw) or SimpleNamespace(pid=1))
    desktop._spawn_windows_server(8765, lambda _m: None)
    assert popen_calls[0]["stdin"] == subprocess.DEVNULL
    assert popen_calls[0]["creationflags"] & 0x08000000

    run_calls = []
    monkeypatch.setattr(window.subprocess, "run", lambda *a, **kw: run_calls.append(kw) or SimpleNamespace(returncode=0, stdout="", stderr=""))
    window._command("doctor")
    assert run_calls[0]["stdin"] == subprocess.DEVNULL
    assert run_calls[0]["creationflags"] & 0x08000000

    tray_run_calls = []
    monkeypatch.setattr(tray_windows.subprocess, "run", lambda *a, **kw: tray_run_calls.append(kw))
    monkeypatch.setattr(window, "_read_pid", lambda: 5555)
    monkeypatch.setattr(window, "_pid_alive", lambda pid: True)
    monkeypatch.setattr(window, "_send_window_signal", lambda *a, **kw: False)
    tray_windows.close_window()
    assert tray_run_calls[0]["stdin"] == subprocess.DEVNULL
    assert tray_run_calls[0]["creationflags"] & 0x08000000


# ------------------------------------------------------------------ D backend: No menu on Windows & Avanzate contract
def test_d_windows_start_has_no_menu_macos_has_menu(fake_env, fake_webview, monkeypatch):
    fake, _win = fake_webview
    monkeypatch.setattr(auth, "create_login_code", lambda: "c")
    monkeypatch.setattr(window, "_activate_existing", lambda: False)
    monkeypatch.setattr(window.ctypes, "windll", SimpleNamespace(
        shell32=SimpleNamespace(SetCurrentProcessExplicitAppUserModelID=Mock())), raising=False)

    monkeypatch.setattr(sys, "platform", "win32")
    assert window.open_window("http://127.0.0.1:8765") == 0
    assert "menu" not in fake.start.call_args.kwargs

    fake.start.reset_mock()
    monkeypatch.setattr(sys, "platform", "linux")
    assert window.open_window("http://127.0.0.1:8765") == 0
    assert "menu" in fake.start.call_args.kwargs


def test_d_desktop_api_azioni_avanzate_contract(fake_env, monkeypatch):
    fake_win = Mock()
    api = window.DesktopApi(fake_win, base_url="http://127.0.0.1:8765")

    monkeypatch.setattr(sys, "platform", "win32")
    assert "controlla_permessi" in api.azioni_avanzate()
    assert len(api.azioni_avanzate()) == 12

    monkeypatch.setattr(sys, "platform", "linux")
    assert "controlla_permessi" not in api.azioni_avanzate()
    assert api.azione_avanzata("controlla_permessi")["ok"] is False

    called = []
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(window, "_open_path", lambda p: called.append(("open", p)))
    monkeypatch.setattr(window, "_maintenance", lambda w, cmd: called.append(("maint", cmd)))
    monkeypatch.setattr(window, "_export_collection", lambda w: called.append(("export", w)))
    monkeypatch.setattr(window, "_import_collection", lambda w, b: called.append(("import", b)))
    monkeypatch.setattr(window, "_restore_pre_update", lambda w, b: called.append(("restore", b)))
    monkeypatch.setattr(window, "_check_permissions", lambda w, b: called.append(("perms", b)))
    monkeypatch.setattr(window, "_copy_token", lambda w: called.append(("copy", w)))
    monkeypatch.setattr(window, "_disconnect_other_devices", lambda w, b: called.append(("disconnect", b)))
    monkeypatch.setattr(window, "_open_in_browser", lambda b: called.append(("browser", b)))
    monkeypatch.setattr(window, "_quit_rt", lambda w, b: called.append(("quit", b)))

    for name in api.azioni_avanzate():
        assert api.azione_avanzata(name) == {"ok": True}

    assert [c[0] for c in called] == [
        "open", "open", "maint", "export", "import", "restore",
        "maint", "perms", "copy", "disconnect", "browser", "quit",
    ]
    assert api.azione_avanzata("inesistente")["ok"] is False
    headless_api = window.DesktopApi(None, base_url="http://127.0.0.1:8765")
    assert headless_api.azione_avanzata("backup")["ok"] is False
