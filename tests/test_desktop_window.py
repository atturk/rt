"""Finestra, avvio senza console e uscita dell'app, senza aprire finestre nei test."""
import argparse
import json
import os
import sys
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock

import pytest

from rt import desktop, window
from rt.api import auth, launcher
from rt.services import service_manager as sm


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("RT_DATA_DIR", str(tmp_path))
    return tmp_path


@pytest.fixture
def webview(monkeypatch):
    fake = ModuleType("webview")
    fake.settings = {}
    fake.FileDialog = SimpleNamespace(OPEN=10, FOLDER=20, SAVE=30)
    fake_window = Mock()
    fake_window.events = SimpleNamespace(loaded=Event(), shown=Event(), initialized=Event(), closed=Event(), closing=Event())
    fake.create_window = Mock(return_value=fake_window)
    fake.start = Mock()
    menu = ModuleType("webview.menu")

    class Menu:
        def __init__(self, title, items):
            self.title, self.items = title, items

    class MenuAction:
        def __init__(self, title, function):
            self.title, self.function = title, function

    menu.Menu, menu.MenuAction, menu.MenuSeparator = Menu, MenuAction, type("MenuSeparator", (), {})
    monkeypatch.setitem(sys.modules, "webview", fake)
    monkeypatch.setitem(sys.modules, "webview.menu", menu)
    return fake


class Event:
    def __init__(self):
        self.callbacks = []

    def __iadd__(self, callback):
        self.callbacks.append(callback)
        return self

    def is_set(self):
        return False


@pytest.mark.parametrize("reason", ["source", "disabled", "linux", "import"])
def test_available_falls_back(data, monkeypatch, webview, reason):
    monkeypatch.setattr(window.bundle, "kind", lambda: None if reason == "source" else "windows")
    monkeypatch.setattr(sys, "platform", "linux" if reason == "linux" else "win32")
    if reason == "disabled":
        monkeypatch.setenv("RT_NO_WINDOW", "1")
    if reason == "import":
        monkeypatch.setattr(window.importlib, "import_module", Mock(side_effect=ImportError("manca webview")))
    assert not window.available()
    assert (data / "logs" / "desktop.log").is_file()


def mac_ready(monkeypatch):
    monkeypatch.setattr(sm, "installed", lambda: ["api", "worker", "bot"])
    monkeypatch.setattr(sm, "api_is_up", lambda port: True)
    monkeypatch.setattr(desktop, "_services_match_app", lambda: True)
    monkeypatch.setattr(desktop, "_service_port", lambda: 8765)
    monkeypatch.setattr(desktop, "_wait_for_api", lambda port: True)
    monkeypatch.setattr(sm, "status", lambda name: sm.ServiceStatus(name, True, True, True))


@pytest.mark.parametrize("browser, show, expected", [(False, True, "window"), (True, True, "browser"),
                                                    (False, False, "none")])
def test_macos_window_or_browser(monkeypatch, browser, show, expected):
    mac_ready(monkeypatch)
    opened = Mock(return_value=0)
    spa = Mock(return_value=0)
    monkeypatch.setattr(window, "available", lambda: True)
    monkeypatch.setattr(window, "open_window", opened)
    monkeypatch.setattr(launcher, "run_spa", spa)
    assert desktop.run_macos(8765, show, lambda s: None, browser=browser) == 0
    assert opened.call_count == (expected == "window")
    assert spa.call_count == (expected != "window")
    if expected != "window":
        assert spa.call_args.kwargs["open_browser"] is (expected == "browser")


def test_macos_starts_installed_but_stopped_services(monkeypatch):
    mac_ready(monkeypatch)
    start = Mock()
    monkeypatch.setattr(sm, "api_is_up", lambda port: False)
    monkeypatch.setattr(sm, "start", start)
    monkeypatch.setattr(launcher, "run_spa", Mock(return_value=0))
    assert desktop.run_macos(8765, False, lambda s: None) == 0
    start.assert_called_once_with()


def test_macos_restarts_stopped_menubar_when_api_is_up(monkeypatch):
    mac_ready(monkeypatch)
    monkeypatch.setattr(sm, "default_services", lambda: ["api", "worker", "menubar"])
    monkeypatch.setattr(sm, "status", lambda name: sm.ServiceStatus(name, True, True, name != "menubar"))
    start = Mock()
    monkeypatch.setattr(sm, "start", start)
    monkeypatch.setattr(launcher, "run_spa", Mock(return_value=0))
    assert desktop.run_macos(8765, False, lambda s: None) == 0
    start.assert_called_once_with(["menubar"])


@pytest.mark.parametrize("running", [False, True])
def test_windows_detaches_pythonw(data, monkeypatch, running):
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sm, "api_is_up", lambda port: running)
    monkeypatch.setattr(desktop, "_wait_for_api", lambda port: True)
    monkeypatch.setattr(desktop.os.path, "isfile", lambda p: True)
    popen = Mock(return_value=SimpleNamespace(pid=1234))
    monkeypatch.setattr(desktop.subprocess, "Popen", popen)
    assert desktop.run_windows(8765, False, lambda s: None) == 0
    assert popen.call_count == (not running)
    if not running:
        command = popen.call_args.args[0]
        assert command[0].endswith("pythonw.exe")
        assert command[-4:] == ["desktop", "--serve", "--port", "8765"]
        assert popen.call_args.kwargs["creationflags"] == 0x08000000 | 0x8 | 0x200
        assert popen.call_args.kwargs["stdin"] == desktop.subprocess.DEVNULL
        assert (data / "run" / "server.pid").read_text().strip() == "1234"


def test_internal_serve_cleans_pid(data, monkeypatch):
    spa = Mock(return_value=0)
    monkeypatch.setattr(launcher, "run_spa", spa)
    assert desktop._serve(8765) == 0
    assert spa.call_args.kwargs["open_browser"] is False
    assert not (data / "run" / "server.pid").exists()


@pytest.mark.parametrize("flags, show, browser, serve", [
    ([], True, False, False), (["--browser"], True, True, False),
    (["--no-browser"], False, False, False), (["--after-update"], True, False, False),
    (["--update-failed"], True, False, False),
    (["--serve"], True, False, True),
])
def test_desktop_options(monkeypatch, flags, show, browser, serve):
    parser = argparse.ArgumentParser()
    desktop.configure_parser(parser)
    run = Mock(return_value=0)
    monkeypatch.setattr(desktop, "run", run)
    desktop.cmd_desktop(parser.parse_args(flags))
    run.assert_called_once_with(port=None, open_browser=show, browser=browser, serve=serve)
    assert "--serve" not in parser.format_help()


def test_desktop_exits_with_alert_when_installing_pid_is_alive(data, monkeypatch):
    updates = data / "updates"
    updates.mkdir()
    inst = updates / "installing.json"
    inst.write_text(json.dumps({"pid": os.getpid()}), encoding="utf-8")
    alerts = []
    monkeypatch.setattr(desktop, "_alert", alerts.append)
    monkeypatch.setattr(desktop, "check_folder_access", Mock(side_effect=AssertionError("Non deve continuare l'avvio")))

    assert desktop.run() == 0
    assert alerts == ["RT si sta aggiornando: si riapre da solo tra poco."]
    assert inst.exists()


def test_desktop_ignores_and_cleans_dead_installing_pid(data, monkeypatch):
    from rt.core import app_update
    updates = data / "updates"
    updates.mkdir()
    inst = updates / "installing.json"
    inst.write_text(json.dumps({"pid": 999999}), encoding="utf-8")
    monkeypatch.setattr(window, "_pid_alive", lambda pid: False)
    alerts = []
    monkeypatch.setattr(desktop, "_alert", alerts.append)

    assert app_update.is_installing() is False
    assert not inst.exists()
    assert desktop.check_installing() is False
    assert alerts == []


def test_window_settings_session_menu_and_pid(data, monkeypatch, webview):
    monkeypatch.setattr(auth, "create_login_code", lambda: "monouso")
    monkeypatch.setattr(sys, "platform", "linux")  # il backend è simulato, niente librerie native
    opened = Mock()
    monkeypatch.setattr(window.webbrowser, "open", opened)

    def start(**kwargs):
        assert (data / "run" / "window.pid").read_text().strip() == str(os.getpid())
        assert kwargs["private_mode"] is False
        assert kwargs["storage_path"] == str(data / "webview")
        items = kwargs["menu"][0].items
        assert [x.title for x in items if hasattr(x, "title")] == [
            "Controlla aggiornamenti…", "Apri cartella dati", "Mostra registri", "Backup…", "Esporta tutto…", "Importa…",
            "Ripristina dati prima di un aggiornamento…",
            "Diagnostica", "Autenticazione", "Apri nel browser", "Ricarica",
            "Ingrandisci", "Riduci", "Dimensioni reali", "Esci da RT"]
        assert kwargs["menu"][1].title == "Aiuto"
        update_item = next(x for x in items if getattr(x, "title", None) == "Controlla aggiornamenti…")
        main_win = webview.create_window.return_value
        main_win.evaluate_js.return_value = True
        update_item.function()
        assert webview.create_window.call_count == 1
        assert 'window.rtNavigate("/impostazioni/info-aggiornamenti#aggiornamenti")' in main_win.evaluate_js.call_args[0][0]
        # Azioni di zoom
        zoom_in = next(x for x in items if getattr(x, "title", None) == "Ingrandisci")
        zoom_in.function()
        webview.create_window.return_value.evaluate_js.assert_called_with("window.rtZoom && window.rtZoom('in')")
    webview.start.side_effect = start
    assert window.open_window("http://127.0.0.1:8765") == 0
    assert "code=monouso&app=1" in webview.create_window.call_args_list[0].args[1]
    assert webview.settings == {"ALLOW_DOWNLOADS": True, "OPEN_EXTERNAL_LINKS_IN_BROWSER": True,
                               "OPEN_DEVTOOLS_IN_DEBUG": False}
    assert not (data / "run" / "window.pid").exists()
    opened.assert_not_called()


def test_failed_webview_uses_browser_and_logs(data, monkeypatch, webview):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(auth, "create_login_code", Mock(side_effect=["primo", "nuovo"]))
    webview.start.side_effect = RuntimeError("WebView2 assente")
    opened = Mock()
    monkeypatch.setattr(window.webbrowser, "open", opened)
    assert window.open_window("http://127.0.0.1:8765") == 0
    opened.assert_called_once_with("http://127.0.0.1:8765/login?code=nuovo")
    assert "WebView2 assente" in (data / "logs" / "desktop.log").read_text()
    assert not (data / "run" / "window.pid").exists()


def test_existing_windows_window_is_activated(data, monkeypatch, webview):
    monkeypatch.setattr(sys, "platform", "win32")
    login = Mock(side_effect=AssertionError("Non deve creare un altro codice"))
    monkeypatch.setattr(auth, "create_login_code", login)
    monkeypatch.setattr(window, "_activate_existing", lambda: True)
    assert window.open_window("http://127.0.0.1:8765") == 0
    webview.create_window.assert_not_called()
    webview.start.assert_not_called()
    login.assert_not_called()


@pytest.mark.parametrize("host,status", [("192.168.1.20", 403), ("127.0.0.1", 204), ("::1", 204)])
def test_quit_requires_loopback(api_token, host, status):
    from fastapi.testclient import TestClient
    from rt.api.app import create_app
    app = create_app()
    server = app.state.uvicorn_server = SimpleNamespace(should_exit=False)
    client = TestClient(app, client=(host, 1234), headers={"Authorization": f"Bearer {api_token}"})
    assert client.post("/api/v1/system/quit").status_code == status
    assert server.should_exit is (status == 204)


def test_quit_requires_authentication(api_token):
    from fastapi.testclient import TestClient
    from rt.api.app import create_app
    app = create_app()
    server = app.state.uvicorn_server = SimpleNamespace(should_exit=False)
    assert TestClient(app, client=("127.0.0.1", 1234)).post("/api/v1/system/quit").status_code == 401
    assert not server.should_exit


def test_quit_rejects_forwarded_remote_user(api_token):
    from fastapi.testclient import TestClient
    from rt.api.app import create_app
    app = create_app()
    app.state.uvicorn_server = SimpleNamespace(should_exit=False)
    client = TestClient(app, client=("127.0.0.1", 1234), headers={"Authorization": f"Bearer {api_token}"})
    assert client.post("/api/v1/system/quit", headers={"X-Forwarded-For": "100.64.0.2"}).status_code == 403


def test_window_smoke_does_not_hide_failure(data, monkeypatch, webview):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setenv("RT_WINDOW_SMOKE", "1")
    monkeypatch.setattr(auth, "create_login_code", lambda: "code")
    webview.start.side_effect = RuntimeError("motore non disponibile")
    opened = Mock()
    monkeypatch.setattr(window.webbrowser, "open", opened)
    assert window.open_window("http://127.0.0.1:8765") == 1
    opened.assert_not_called()


def test_smoke_reads_the_native_page(data, monkeypatch):
    monkeypatch.setattr("rt._window_smoke.downloads", lambda window: ["lezione.zip", "nota.md", "domande.json"])
    monkeypatch.setattr("rt._window_smoke.macos_menu", lambda: ["Esci da RT", "Modifica", "Aiuto"])
    fake = Mock()
    fake.evaluate_js.side_effect = ["RT", True]
    fake.get_current_url.return_value = "http://127.0.0.1:8765/"
    window._smoke(fake)
    result = json.loads((data / "logs" / "window-smoke.json").read_text())
    assert result["page"] == "RT" and result["authenticated"] is True
    fake.destroy.assert_called_once()


@pytest.mark.parametrize('owner,expected', [(1234, True), (9876, False)])
def test_activate_existing_checks_window_owner(data, monkeypatch, owner, expected):
    (data / 'run').mkdir(exist_ok=True)
    (data / 'run' / 'window.pid').write_text('1234\n')
    monkeypatch.setattr(sys, 'platform', 'win32')
    monkeypatch.setattr(window, '_pid_alive', lambda pid: pid == 1234)
    user = SimpleNamespace(FindWindowW=Mock(return_value=99),
                           GetWindowThreadProcessId=Mock(side_effect=lambda hwnd, ptr: setattr(ptr._obj, 'value', owner)),
                           ShowWindow=Mock(), SetForegroundWindow=Mock())
    monkeypatch.setattr(window.ctypes, 'windll', SimpleNamespace(user32=user), raising=False)
    assert window._activate_existing() is expected
    assert user.SetForegroundWindow.call_count == expected
    if expected:
        user.ShowWindow.assert_called_once_with(99, 9)


def test_windows_quit_falls_back_to_taskkill(data, rt_db, monkeypatch):
    (data / 'run').mkdir(exist_ok=True)
    (data / 'run' / 'server.pid').write_text('1234\n')
    monkeypatch.setattr(sys, 'platform', 'win32')
    monkeypatch.setattr(window, '_pid_alive', lambda pid: True)
    import urllib.request
    monkeypatch.setattr(urllib.request, 'urlopen', Mock(side_effect=OSError('API non risponde')))
    monkeypatch.setattr(desktop.time, 'monotonic', Mock(side_effect=[0, 16]))
    run = Mock()
    monkeypatch.setattr(desktop.subprocess, 'run', run)
    desktop.stop_background('http://127.0.0.1:8765')
    assert run.call_args.args[0] == ['taskkill', '/PID', '1234', '/T', '/F']
    assert run.call_args.kwargs['creationflags'] == 0x08000000


def test_mac_quit_stops_services(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'darwin')
    stop = Mock()
    monkeypatch.setattr(sm, 'stop', stop)
    desktop.stop_background('http://127.0.0.1:8765')
    stop.assert_called_once_with()


def test_launcher_stops_worker_on_server_failure(monkeypatch):
    import uvicorn
    from rt.api import app as api_app, server, spa
    fake_app = SimpleNamespace(state=SimpleNamespace())
    fake_server = SimpleNamespace(should_exit=False, run=Mock(side_effect=RuntimeError('stop')))
    monkeypatch.setattr(launcher, '_already_running', lambda port: False)
    monkeypatch.setattr(launcher, '_legacy_layout_hint', lambda say: None)
    monkeypatch.setattr(launcher, 'worker_concurrency', lambda: 2)
    monkeypatch.setattr(server, 'prepare', lambda **kwargs: True)
    monkeypatch.setattr(spa, 'find_spa_dir', lambda: 'spa')
    monkeypatch.setattr(auth, 'create_login_code', lambda: 'code')
    monkeypatch.setattr(api_app, 'create_app', lambda **kwargs: fake_app)
    monkeypatch.setattr(uvicorn, 'Config', Mock())
    monkeypatch.setattr(uvicorn, 'Server', lambda config: fake_server)
    monkeypatch.setattr(launcher.threading, 'Thread', Mock())
    child = Mock(pid=12)
    child.poll.return_value = None
    monkeypatch.setattr(launcher.subprocess, 'Popen', Mock(return_value=child))
    with pytest.raises(RuntimeError, match='stop'):
        launcher.run_spa(open_browser=False, say=lambda message: None)
    assert fake_app.state.uvicorn_server is fake_server
    child.terminate.assert_called_once()
    child.wait.assert_called_once_with(timeout=15)


def test_native_download_fixture_can_be_exported(data, rt_db, api_client):
    import io
    import zipfile
    from rt._window_smoke import _lesson
    lesson_id = _lesson()
    response = api_client.get(f'/api/v1/lessons/{lesson_id}/export?format=zip&scope=all')
    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert any(name.endswith('/rielaborato.md') for name in archive.namelist())


def test_windows_missing_webview2_uses_browser(data, webview, monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'win32')
    monkeypatch.setattr(auth, 'create_login_code', lambda: 'code')
    monkeypatch.setattr(window, '_activate_existing', lambda: False)
    monkeypatch.setattr(window.ctypes, 'windll', SimpleNamespace(shell32=SimpleNamespace(
        SetCurrentProcessExplicitAppUserModelID=Mock())), raising=False)
    def start(**kwargs):
        fake = webview.create_window.return_value
        assert fake.events.initialized.callbacks[0]('mshtml') is False
    webview.start.side_effect = start
    opened = Mock()
    monkeypatch.setattr(window.webbrowser, 'open', opened)
    assert window.open_window('http://127.0.0.1:8765') == 0
    opened.assert_called_once()
    assert 'WebView2 Runtime non disponibile' in (data / 'logs' / 'desktop.log').read_text()


def test_windows_maintenance_command_has_no_console(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'win32')
    run = Mock(return_value=SimpleNamespace(returncode=0, stdout='diagnostica', stderr=''))
    monkeypatch.setattr(window.subprocess, 'run', run)
    window._command('doctor')
    assert run.call_args.args[0][-1] == 'doctor'
    assert run.call_args.kwargs['capture_output'] is True
    assert run.call_args.kwargs['creationflags'] == 0x08000000


def test_pythonw_error_shows_native_alert_without_stdin(data, monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'win32')
    monkeypatch.setattr(sys, 'stdin', None)
    message = Mock()
    monkeypatch.setattr(window.ctypes, 'windll', SimpleNamespace(user32=SimpleNamespace(MessageBoxW=message)), raising=False)
    monkeypatch.setattr(desktop, 'run', Mock(side_effect=RuntimeError('errore di prova')))
    ask = Mock(side_effect=AssertionError('Non deve chiedere Invio'))
    monkeypatch.setattr('builtins.input', ask)
    parser = argparse.ArgumentParser()
    desktop.configure_parser(parser)
    with pytest.raises(SystemExit) as exc:
        desktop.cmd_desktop(parser.parse_args([]))
    assert exc.value.code == 1
    message.assert_called_once_with(None, 'RT non si è avviato: errore di prova', 'RT', 0x10)
    assert 'errore di prova' in (data / 'logs' / 'desktop.log').read_text()
    ask.assert_not_called()


def test_two_windows_launches_start_only_one_server(data, monkeypatch):
    import threading
    import time
    monkeypatch.setattr(sys, 'platform', 'win32')
    monkeypatch.setattr(desktop.os.path, 'isfile', lambda path: True)
    running = threading.Event()
    monkeypatch.setattr(sm, 'api_is_up', lambda port: running.is_set())
    monkeypatch.setattr(sm, 'choose_port', lambda say: 8765)
    monkeypatch.setattr(desktop, '_wait_for_api', lambda port: running.is_set())
    calls = []
    def popen(*args, **kwargs):
        time.sleep(0.1)
        calls.append(args[0])
        running.set()
        return SimpleNamespace(pid=1234)
    monkeypatch.setattr(desktop.subprocess, 'Popen', popen)
    results, errors = [], []
    barrier = threading.Barrier(2)
    def launch():
        try:
            barrier.wait(timeout=5)
            results.append(desktop.run_windows(None, False, lambda message: None))
        except Exception as exc:
            errors.append(exc)
    threads = [threading.Thread(target=launch) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=5)
    assert not any(thread.is_alive() for thread in threads)
    assert not errors and results == [0, 0]
    assert len(calls) == 1


def test_windows_start_lock_is_released_before_window(data, monkeypatch):
    from rt.core.portable import lock_file
    monkeypatch.setattr(sys, 'platform', 'win32')
    monkeypatch.setattr(sm, 'api_is_up', lambda port: True)
    monkeypatch.setattr(desktop, '_wait_for_api', lambda port: True)
    monkeypatch.setattr(window, 'available', lambda: True)
    def opened(base):
        with open(data / 'run' / 'server-start.lock', 'a+b') as lock:
            assert lock_file(lock, blocking=False)
        return 0
    monkeypatch.setattr(window, 'open_window', opened)
    assert desktop.run_windows(8765, True, lambda message: None) == 0


def test_mac_cmd_q_replaces_localized_default_quit(monkeypatch):
    class Item:
        def __init__(self, key, target):
            self.key, self.owner = key, target
        def title(self):
            return 'Esci da RT'
        def keyEquivalent(self):
            return self.key
        def target(self):
            return self.owner
        def setKeyEquivalent_(self, value):
            self.key = value
    custom, default = Item('', object()), Item('q', None)
    items = [custom, default]
    app_menu = SimpleNamespace(itemArray=lambda: items, removeItem_=items.remove)
    main = SimpleNamespace(itemAtIndex_=lambda index: SimpleNamespace(submenu=lambda: app_menu))
    appkit = ModuleType('AppKit')
    appkit.NSApplication = SimpleNamespace(sharedApplication=lambda: SimpleNamespace(mainMenu=lambda: main))
    objc_tools = ModuleType('PyObjCTools')
    objc_tools.AppHelper = SimpleNamespace(callAfter=lambda callback: callback())
    monkeypatch.setitem(sys.modules, 'AppKit', appkit)
    monkeypatch.setitem(sys.modules, 'PyObjCTools', objc_tools)
    window._macos_menu()
    assert items == [custom]
    assert custom.key == 'q' and custom.target() is not None


def test_mac_smoke_reads_the_submenu_title(monkeypatch):
    from rt._window_smoke import macos_menu
    about_item = SimpleNamespace(title=lambda: 'Informazioni su RT', target=lambda: object(), keyEquivalent=lambda: '')
    exit_item = SimpleNamespace(title=lambda: 'Esci da RT', target=lambda: object(), keyEquivalent=lambda: 'q')
    app_menu = SimpleNamespace(title=lambda: 'RT', itemArray=lambda: [about_item, exit_item])
    roots = [SimpleNamespace(title=lambda: '', submenu=lambda: app_menu),
             SimpleNamespace(title=lambda: '', submenu=lambda: SimpleNamespace(title=lambda: 'Modifica')),
             SimpleNamespace(title=lambda: '', submenu=lambda: SimpleNamespace(title=lambda: 'Aiuto'))]
    main = SimpleNamespace(itemArray=lambda: roots, itemAtIndex_=lambda index: roots[index])
    appkit = ModuleType('AppKit')
    appkit.NSApplication = SimpleNamespace(sharedApplication=lambda: SimpleNamespace(mainMenu=lambda: main))
    objc_tools = ModuleType('PyObjCTools')
    objc_tools.AppHelper = SimpleNamespace(callAfter=lambda callback: callback())
    monkeypatch.setitem(sys.modules, 'AppKit', appkit)
    monkeypatch.setitem(sys.modules, 'PyObjCTools', objc_tools)
    assert macos_menu() == ['Esci da RT', 'Modifica', 'Aiuto']


def test_about_options():
    # Con run e commit
    info = {
        "version": "4.3.2b1",
        "run": "812",
        "commit": "a1b2c3d",
        "built_at": "2026-10-19T12:00:00Z",
    }
    versions = {
        "channel": "beta",
        "python": "3.12.3",
        "webview": "6.2.1",
        "macos": "15.1",
        "arch": "arm64",
    }
    opts = window.about_options(info, versions)
    assert opts["ApplicationName"] == "RT"
    assert opts["ApplicationVersion"] == "4.3.2b1"
    assert opts["Version"] == "build 812 · a1b2c3d"
    assert "Canale aggiornamenti: beta" in opts["credits_lines"]
    assert "Compilata il 19/10/2026" in opts["credits_lines"]
    assert "Python 3.12.3 · pywebview 6.2.1" in opts["credits_lines"]
    assert "macOS 15.1 · arm64" in opts["credits_lines"]

    # Senza run (solo commit)
    opts_commit_only = window.about_options({"version": "4.3.2b1", "commit": "a1b2c3d"}, versions)
    assert opts_commit_only["Version"] == "a1b2c3d"

    # Senza né run né commit: chiave Version omessa
    opts_no_build = window.about_options({"version": "4.3.2b1"}, versions)
    assert "Version" not in opts_no_build


def test_windows_menu_has_about(monkeypatch, webview):
    monkeypatch.setattr(sys, "platform", "win32")
    menu = window._menu(webview.create_window.return_value, "http://127.0.0.1:8765")
    items = menu[0].items
    assert items[0].title == "Informazioni su RT"


def test_menu_has_aiuto_menu_with_search_and_pages(monkeypatch, webview):
    monkeypatch.setattr(window, "_guide_window", None)
    main_win = Mock()
    guide_win = Mock()
    guide_win.events = SimpleNamespace(loaded=Event(), shown=Event(), initialized=Event(), closed=Event(), closing=Event())
    webview.create_window.return_value = guide_win

    menu = window._menu(main_win, "http://127.0.0.1:8765")
    # "Guida di RT" non è più nel menu principale RT
    rt_items = menu[0].items
    assert not any(getattr(item, "title", None) == "Guida di RT" for item in rt_items)

    # Menu "Aiuto"
    aiuto = next(m for m in menu if m.title == "Aiuto")
    assert aiuto is not None
    assert len(aiuto.items) >= 2

    # Prima voce: "Cerca nella guida…" apre la finestra dedicata della guida
    cerca_item = aiuto.items[0]
    assert cerca_item.title == "Cerca nella guida…"
    cerca_item.function()
    webview.create_window.assert_called_once()
    assert webview.create_window.call_args.args[:2] == ("Guida di RT", "http://127.0.0.1:8765/aiuto/?cerca=1")
    main_win.load_url.assert_not_called()

    # Pagine della guida come sottomenu: riusano la finestra già aperta senza crearne una seconda
    page_menus = [it for it in aiuto.items[1:] if hasattr(it, "items")]
    assert len(page_menus) >= 1
    install_menu = next((m for m in page_menus if m.title == "Installazione"), None)
    assert install_menu is not None
    assert len(install_menu.items) >= 1
    first_sec = install_menu.items[0]
    guide_win.evaluate_js = Mock(return_value=True)
    first_sec.function()
    webview.create_window.assert_called_once()
    assert 'window.rtNavigate("/aiuto/installazione#' in guide_win.evaluate_js.call_args[0][0]
    if sys.platform != "win32":
        guide_win.show.assert_called_once()


@pytest.mark.parametrize("bad_path", [
    "../etc/passwd",
    "/guida",
    "/aiuto/studio",
    "http://evil.example",
    "studio?foo=1",
    "Studio",
    "studio#a#b",
    "studio\n",
    "a b",
    123,
])
def test_apri_guida_rejects_invalid_paths(monkeypatch, webview, bad_path):
    monkeypatch.setattr(window, "_guide_window", None)
    api = window.DesktopApi(Mock(), base_url="http://127.0.0.1:8765")
    res = api.apri_guida(bad_path)
    assert "errore" in res
    webview.create_window.assert_not_called()


def test_apri_guida_reuses_open_window_and_clears_on_close(monkeypatch, webview):
    monkeypatch.setattr(window, "_guide_window", None)
    monkeypatch.setattr(sys, "platform", "darwin")
    main_win = Mock()
    guide_win = Mock()
    guide_win.events = SimpleNamespace(loaded=Event(), shown=Event(), initialized=Event(), closed=Event(), closing=Event())
    webview.create_window.return_value = guide_win

    api = window.DesktopApi(main_win, base_url="http://127.0.0.1:8765")
    assert api.apri_guida("installazione#macos") == {"ok": True}
    webview.create_window.assert_called_once()
    args, kwargs = webview.create_window.call_args
    assert args == ("Guida di RT", "http://127.0.0.1:8765/aiuto/installazione#macos")
    assert kwargs["width"] == 460
    assert kwargs["height"] == 720
    assert kwargs["min_size"] == (360, 400)
    assert kwargs["text_select"] is True
    assert kwargs["zoomable"] is True
    assert kwargs["js_api"] is api
    assert len(guide_win.events.closing.callbacks) == 0
    assert len(guide_win.events.closed.callbacks) == 1

    # Seconda chiamata: niente nuova finestra, naviga e chiama show
    guide_win.evaluate_js.return_value = True
    assert api.apri_guida("studio") == {"ok": True}
    webview.create_window.assert_called_once()
    assert 'window.rtNavigate("/aiuto/studio")' in guide_win.evaluate_js.call_args[0][0]
    guide_win.show.assert_called_once()

    # Chiusura della finestra guida azzera _guide_window -> la chiamata successiva ne crea una nuova
    for cb in list(guide_win.events.closed.callbacks):
        cb()
    assert window._guide_window is None
    assert api.apri_guida("") == {"ok": True}
    assert webview.create_window.call_count == 2
    assert webview.create_window.call_args.args == ("Guida di RT", "http://127.0.0.1:8765/aiuto/")


class _ScreensProxy:
    """Come `webview.screens` vero: si scorre come una lista, ma non lo è."""

    def __init__(self, *screens):
        self._screens = screens

    def __iter__(self):
        return iter(self._screens)


def test_apri_guida_positions_beside_main_window_when_space_available(monkeypatch, webview):
    monkeypatch.setattr(window, "_guide_window", None)
    monkeypatch.setattr(sys, "platform", "darwin")
    first = SimpleNamespace(x=0, y=0, width=1920, height=1080)
    webview.screens = _ScreensProxy(first, SimpleNamespace(x=1920, y=200, width=1440, height=900))  # Mac: y dal basso
    main_win = SimpleNamespace(x=100, y=60, width=900)
    api = window.DesktopApi(main_win, base_url="http://127.0.0.1:8765")

    assert api.apri_guida("") == {"ok": True}
    kwargs = webview.create_window.call_args.kwargs
    assert (kwargs["x"], kwargs["y"], kwargs["screen"]) == (1012, 60, first)

    # RT sul secondo schermo, in basso: la guida resta tutta dentro quello schermo
    monkeypatch.setattr(window, "_guide_window", None)
    second_api = window.DesktopApi(SimpleNamespace(x=1940, y=400, width=900), base_url="http://127.0.0.1:8765")
    assert second_api.apri_guida("") == {"ok": True}
    kwargs = webview.create_window.call_args.kwargs
    assert (kwargs["x"], kwargs["y"], kwargs["screen"]) == (2852, 160, first)

    # Senza spazio sufficiente a destra lascia decidere al sistema
    monkeypatch.setattr(window, "_guide_window", None)
    main_win_right = SimpleNamespace(x=900, y=60, width=900)
    api_right = window.DesktopApi(main_win_right, base_url="http://127.0.0.1:8765")
    assert api_right.apri_guida("") == {"ok": True}
    kwargs_right = webview.create_window.call_args.kwargs
    assert "x" not in kwargs_right
    assert "y" not in kwargs_right


@pytest.mark.parametrize("route, expected", [
    ("/guida", ""),
    ("/guida/", ""),
    ("/guida?cerca=1", "?cerca=1"),
    ("/guida/?cerca=1", "?cerca=1"),
    ("/guida#cos-e-rt", "index#cos-e-rt"),
    ("/guida/installazione", "installazione"),
    ("/guida/installazione#macos", "installazione#macos"),
])
def test_guide_route_conversion_and_open_guide(route, expected):
    assert window._guide_route_to_percorso(route) == expected
    api = Mock()
    window._open_guide(Mock(), "http://127.0.0.1:8765", route, api=api)
    api.apri_guida.assert_called_once_with(expected)


def test_main_window_close_destroys_guide_window(data, monkeypatch, webview):
    from rt.core import config as cfg_mod

    monkeypatch.setattr(window, "_guide_window", None)
    monkeypatch.setattr(auth, "create_login_code", lambda: "monouso")
    monkeypatch.setattr(cfg_mod, "load_config", lambda *a, **kw: cfg_mod.RTConfig(ui=cfg_mod.UiConfig(close_action="background")))

    main_win = Mock()
    main_win.events = SimpleNamespace(loaded=Event(), shown=Event(), initialized=Event(), closed=Event(), closing=Event())
    guide_win = Mock()
    guide_win.events = SimpleNamespace(loaded=Event(), shown=Event(), initialized=Event(), closed=Event(), closing=Event())
    webview.create_window.side_effect = [main_win, guide_win]

    # Su Windows con close_action="background", closing nasconde RT e lascia aperta la guida
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(window.ctypes, "windll", SimpleNamespace(shell32=SimpleNamespace(SetCurrentProcessExplicitAppUserModelID=Mock())), raising=False)
    monkeypatch.setattr(window, "_activate_existing", lambda: False)
    from rt.core import portable
    monkeypatch.setattr(portable, "lock_file", lambda *a, **kw: True)

    def start_background_then_quit(**kwargs):
        api = webview.create_window.call_args.kwargs["js_api"]
        api.apri_guida("studio")
        closing_cb = main_win.events.closing.callbacks[0]
        assert closing_cb() is False
        main_win.hide.assert_called_once()
        guide_win.destroy.assert_not_called()
        # Ora chiusura programmatica: distrugge anche la guida
        window._destroy_window(main_win)
        guide_win.destroy.assert_called_once()

    webview.start.side_effect = start_background_then_quit
    assert window.open_window("http://127.0.0.1:8765") == 0
    assert window._guide_window is None


def test_build_guide_menu_fallback_excludes_meta_docs(tmp_path, monkeypatch, webview):
    docs_dir = tmp_path / "docs" / "guida"
    docs_dir.mkdir(parents=True)
    (docs_dir / "index.md").write_text("# Indice\n", encoding="utf-8")
    (docs_dir / "COME-MODIFICARE.md").write_text("# Non mostrare\n", encoding="utf-8")
    (docs_dir / "STILE.md").write_text("# Stile interno\n", encoding="utf-8")

    monkeypatch.setattr(window.paths, "project_root", lambda: str(tmp_path))
    menu = window._build_guide_menu(Mock(), "http://127.0.0.1:8765")
    titles = [it.title for it in menu.items]
    assert "Indice" in titles
    assert "Non mostrare" not in titles
    assert "Stile interno" not in titles


def test_backup_stream_events_in_order(monkeypatch):
    import io
    import time
    fake_window = Mock()
    fake_window.evaluate_js = Mock(return_value=True)

    lines = [
        json.dumps({"fase": "database", "fatto": 0, "totale": 1}) + "\n",
        json.dumps({"fase": "media", "fatto": 1, "totale": 1}) + "\n",
        json.dumps({"fine": True, "percorso": "/backups/rt-backup-1", "riepilogo": ["ok"]}) + "\n",
    ]

    class FakeStdout:
        def __init__(self, items):
            self.items = list(items)
        def readline(self):
            if not self.items:
                return ""
            item = self.items.pop(0)
            time.sleep(0.12)  # simula intervallo > 0.1s tra eventi
            return item

    class FakeProc:
        def __init__(self, *args, **kwargs):
            self.stdout = FakeStdout(lines)
            self.returncode = 0
        def wait(self):
            return 0

    monkeypatch.setattr(window.subprocess, "Popen", FakeProc)
    window._stream_backup(fake_window, ["backup", "--progress-json"], tipo="backup")
    # Il thread legge un evento ogni 0.12s: si aspetta la fine invece di un tempo fisso.
    deadline = time.monotonic() + 5
    calls = []
    while time.monotonic() < deadline:
        calls = [c.args[0] for c in fake_window.evaluate_js.call_args_list]
        if any("fine" in c and "rt-backup-1" in c for c in calls):
            break
        time.sleep(0.05)
    # Inizio, database, media, fine
    assert any("inizio" in c for c in calls)
    assert any("database" in c for c in calls)
    assert any("fine" in c and "rt-backup-1" in c for c in calls)


def test_backup_stream_reports_error(monkeypatch):
    import io
    import time
    fake_window = Mock()
    fake_window.evaluate_js = Mock(return_value=True)

    stdout_stream = io.StringIO(json.dumps({"errore": "errore disco"}) + "\n")

    class FakeProc:
        def __init__(self, *args, **kwargs):
            self.stdout = stdout_stream
            self.returncode = 1
        def wait(self):
            return 1

    monkeypatch.setattr(window.subprocess, "Popen", FakeProc)
    window._stream_backup(fake_window, ["backup", "--progress-json"], tipo="backup")
    time.sleep(0.3)

    calls = [c.args[0] for c in fake_window.evaluate_js.call_args_list]
    assert any("errore disco" in c for c in calls)


def test_backup_stream_fallback_notice_without_handler(monkeypatch):
    import io
    import time
    fake_window = Mock()
    fake_window.evaluate_js = Mock(return_value=False)
    notice = Mock()
    monkeypatch.setattr(window, "_notice", notice)

    lines = [
        json.dumps({"fine": True, "percorso": "/backups/b1", "riepilogo": ["linea 1", "linea 2"]}) + "\n",
    ]
    stdout_stream = io.StringIO("".join(lines))

    class FakeProc:
        def __init__(self, *args, **kwargs):
            self.stdout = stdout_stream
            self.returncode = 0
        def wait(self):
            return 0

    monkeypatch.setattr(window.subprocess, "Popen", FakeProc)
    window._stream_backup(fake_window, ["backup", "--progress-json"], tipo="backup")
    time.sleep(0.3)

    notice.assert_called_once_with(fake_window, "linea 1\nlinea 2")


def test_desktop_api_salva_copia_backup_rejects_foreign_path(data, webview):
    fake_window = Mock()
    api = window.DesktopApi(fake_window)
    res = api.salva_copia_backup("/tmp/non-rt-backup")
    assert res == {"errore": "Percorso snapshot non valido."}
    assert fake_window.create_file_dialog.call_count == 0


def test_desktop_api_salva_copia_backup_cancellation(data, monkeypatch, webview):
    backup_dir = data / "backups" / "rt-backup-20261019-120000"
    backup_dir.mkdir(parents=True)
    fake_window = Mock()
    fake_window.create_file_dialog = Mock(return_value=None)
    stream = Mock()
    monkeypatch.setattr(window, "_stream_backup", stream)

    api = window.DesktopApi(fake_window)
    res = api.salva_copia_backup(str(backup_dir))
    assert res == {"annullato": True}
    assert stream.call_count == 0


def test_desktop_api_salva_copia_backup_starts_stream(data, monkeypatch, webview):
    backup_dir = data / "backups" / "rt-backup-20261019-120000"
    backup_dir.mkdir(parents=True)
    fake_window = Mock()
    fake_window.create_file_dialog = Mock(return_value=["/chiavetta/copia"])
    stream = Mock()
    monkeypatch.setattr(window, "_stream_backup", stream)

    api = window.DesktopApi(fake_window)
    res = api.salva_copia_backup(str(backup_dir))
    assert res == {"avviato": True}
    assert stream.call_count == 1
    args, kwargs = stream.call_args
    assert kwargs.get("tipo") == "copia"
    assert "/chiavetta/copia.rtdb" in args[1]


def test_desktop_api_apri_aggiornamento_navigates_to_settings(webview):
    main_win = Mock()
    main_win.evaluate_js.return_value = True
    api = window.DesktopApi(main_win, base_url="http://127.0.0.1:8765")

    res = api.apri_aggiornamento()
    assert res is main_win
    webview.create_window.assert_not_called()
    main_win.show.assert_called_once()
    assert 'window.rtNavigate("/impostazioni/info-aggiornamenti#aggiornamenti")' in main_win.evaluate_js.call_args[0][0]
    main_win.load_url.assert_not_called()

    # Ripiega su load_url se l'app non è ancora pronta
    main_win.evaluate_js.return_value = False
    api.apri_aggiornamento()
    main_win.load_url.assert_called_once_with("http://127.0.0.1:8765/impostazioni/info-aggiornamenti#aggiornamenti")


def test_menu_calls_apri_aggiornamento(webview):
    api = Mock()
    menu = window._menu(webview.create_window.return_value, "http://127.0.0.1:8765", api=api)
    item = next(x for x in menu[0].items if getattr(x, "title", None) == "Controlla aggiornamenti…")
    item.function()
    api.apri_aggiornamento.assert_called_once()


def test_desktop_open_argument_registers_and_activates_existing(data, monkeypatch):
    test_file = data / "test.pdf"
    test_file.write_text("dummy")

    registered = []
    from rt.core import opened_files
    orig_reg = opened_files.register_file

    def fake_reg(p):
        registered.append(p)
        return orig_reg(p)
    monkeypatch.setattr(opened_files, "register_file", fake_reg)

    activate_mock = Mock(return_value=True)
    monkeypatch.setattr(window, "_activate_existing", activate_mock)

    run_mock = Mock()
    monkeypatch.setattr(desktop, "run", run_mock)

    args = argparse.Namespace(open=[str(test_file)], after_update=False, port=None, no_browser=False, browser=False, serve=False)
    desktop.cmd_desktop(args)

    assert registered == [str(test_file)]
    activate_mock.assert_called_once()
    run_mock.assert_not_called()


def test_desktop_api_file_in_attesa(data, monkeypatch):
    test_file = data / "test.pdf"
    test_file.write_text("dummy")

    from rt.core import opened_files
    reg = opened_files.register_file(str(test_file))
    assert reg is not None

    fake_win = Mock()
    api = window.DesktopApi(fake_win)
    res = api.file_in_attesa()
    assert len(res) >= 1
    item = next(it for it in res if it["token"] == reg["token"])
    assert item["name"] == "test.pdf"

    # Second call returns empty because it's marked announced
    res2 = api.file_in_attesa()
    assert not any(it["token"] == reg["token"] for it in res2)


def test_install_macos_open_files(data, webview, monkeypatch):
    test_file = data / "test.docx"
    test_file.write_text("dummy")

    fake_objc = ModuleType("objc")
    injected_methods = {}

    def fake_selector(fn, selector, signature):
        injected_methods[selector] = fn
        return fn
    fake_objc.selector = fake_selector

    def fake_class_add_methods(cls, methods):
        pass
    fake_objc.classAddMethods = fake_class_add_methods
    monkeypatch.setitem(sys.modules, "objc", fake_objc)

    cocoa_mod = ModuleType("webview.platforms.cocoa")

    class AppDelegate:
        pass
    cocoa_mod.BrowserView = SimpleNamespace(AppDelegate=AppDelegate)

    webview.__path__ = []
    platforms_mod = ModuleType("webview.platforms")
    platforms_mod.__path__ = []
    platforms_mod.cocoa = cocoa_mod
    monkeypatch.setitem(sys.modules, "webview.platforms", platforms_mod)
    monkeypatch.setitem(sys.modules, "webview.platforms.cocoa", cocoa_mod)
    webview.platforms = platforms_mod

    fake_window = Mock()
    window.install_macos_open_files(fake_window)

    open_files_fn = injected_methods.get(b"application:openFiles:")
    assert open_files_fn is not None

    fake_app = Mock()
    open_files_fn(AppDelegate(), fake_app, [str(test_file)])
    # Sul thread principale niente evaluate_js (si bloccherebbe): il file resta in attesa.
    assert fake_window.evaluate_js.call_count == 0
    from rt.core import opened_files
    pending = opened_files.get_unannounced_tokens(since=0, exclude=window._announced_tokens)
    assert any(it["name"] == "test.docx" for it in pending)
    fake_app.replyToOpenOrPrint_.assert_called_once_with(0)





def test_import_stops_before_restore_and_restart_after_success(data, webview, monkeypatch):
    from rt.services import backup_service as bs
    fake = Mock()
    fake.create_file_dialog.return_value = ['/collection.zip']
    fake.create_confirmation_dialog.return_value = True
    monkeypatch.setattr(bs, 'inspect_backup_zip', lambda _: {'format': 1, 'segreti': False, 'created': '2026-10-22T12:00:00', 'rt_version': '4.3.3b3'})
    events = []
    monkeypatch.setattr(desktop, 'stop_background', lambda _: events.append('stop'))
    monkeypatch.setattr('rt.db.engine.reset_database_cache', lambda: events.append('close-db'))
    def stream(win, args, tipo, *, before_start, on_success, on_failure=None):
        assert tipo == 'importa'
        assert args == ['restore', '/collection.zip', '--yes', '--json']
        before_start()
        events.append('restore')
        on_success()
        return True
    monkeypatch.setattr(window, '_stream_backup', stream)
    monkeypatch.setattr(window, '_restart_after_import', lambda _: events.append('restart'))
    monkeypatch.setattr(window, '_import_ready', False)
    window._import_collection(fake, 'http://127.0.0.1:8765')
    assert events == ['stop', 'close-db', 'restore']
    window.DesktopApi(fake).riavvia_dopo_importazione()
    assert events == ['stop', 'close-db', 'restore', 'restart']


def test_export_cancelled_migration_does_not_start(data, webview, monkeypatch):
    fake = Mock()
    fake.create_file_dialog.return_value = ['/collection.zip']
    fake.create_confirmation_dialog.return_value = False
    monkeypatch.setattr('rt.db.engine.require_database', lambda: object())
    monkeypatch.setattr('rt.storage.migrate.folder_lessons', lambda *_: ['/old-lesson'])
    monkeypatch.setattr('rt.services.lesson_service.configured_lessons_root', lambda: None)
    stream = Mock()
    monkeypatch.setattr(window, '_stream_backup', stream)
    window._export_collection(fake)
    stream.assert_not_called()


def test_invalid_import_never_stops_services(data, webview, monkeypatch):
    from rt.services import backup_service as bs
    fake = Mock()
    fake.create_file_dialog.return_value = ['/bad.zip']
    monkeypatch.setattr(bs, 'inspect_backup_zip', Mock(side_effect=bs.BackupError('ZIP non valido')))
    stop = Mock()
    monkeypatch.setattr(desktop, 'stop_background', stop)
    window._import_collection(fake, 'http://127.0.0.1:8765')
    stop.assert_not_called()
    assert 'ZIP non valido' in fake.evaluate_js.call_args.args[0]


def test_auth_menu_copies_token_and_disconnects_others(monkeypatch, webview):
    monkeypatch.setattr(sys, "platform", "linux")
    win = webview.create_window.return_value
    menu = window._menu(win, "http://127.0.0.1:8765")[0].items
    section = next(x for x in menu if getattr(x, "title", None) == "Autenticazione")
    copy, disconnect = section.items
    assert [copy.title, disconnect.title] == ["Copia token", "Scollega gli altri dispositivi…"]
    copied, notices = [], []
    monkeypatch.setattr(window, "_copy_to_clipboard", copied.append)
    monkeypatch.setattr(window, "_notice", lambda w, message: notices.append(message))

    monkeypatch.setattr(auth, "saved_token", lambda: None)
    copy.function()
    assert copied == [] and "rt api --reset-token" in notices[-1]
    monkeypatch.setattr(auth, "saved_token", lambda: "attuale")
    copy.function()
    assert copied == ["attuale"] and notices[-1] == "Token copiato negli appunti."

    drop_others = Mock(return_value=2)
    monkeypatch.setattr(auth, "drop_other_sessions", drop_others)
    monkeypatch.setattr(auth, "create_login_code", lambda: "monouso")
    win.create_confirmation_dialog.return_value = False
    disconnect.function()
    drop_others.assert_not_called()
    win.create_confirmation_dialog.return_value = True
    disconnect.function()
    drop_others.assert_called_once_with(None)
    assert notices[-1] == "Altri dispositivi scollegati."
    win.load_url.assert_called_with("http://127.0.0.1:8765/login?code=monouso&app=1")


def test_desktop_api_nuovo_accesso(monkeypatch):
    api = window.DesktopApi(Mock(), base_url="http://127.0.0.1:8765")
    monkeypatch.setattr(auth, "create_login_code", lambda: "codice-auto")
    assert api.nuovo_accesso() == {"login_code": "codice-auto"}

    def boom():
        raise RuntimeError("db chiuso")

    monkeypatch.setattr(auth, "create_login_code", boom)
    res = api.nuovo_accesso()
    assert "errore" in res and "db chiuso" in res["errore"]


def test_condividi_native(monkeypatch):
    import requests

    fake_win = Mock()
    fake_native = Mock()
    fake_view = Mock()
    fake_view.bounds.return_value = SimpleNamespace(size=SimpleNamespace(width=1000, height=800))
    fake_native.contentView.return_value = fake_view
    fake_win.native = fake_native

    api = window.DesktopApi(fake_win, base_url="http://127.0.0.1:8765")

    # Percorso non ammesso rifiutato
    assert "errore" in api.condividi("/api/v1/system/status")
    assert "errore" in api.condividi("/api/v1/lessons/1/view")
    assert "errore" in api.condividi("../secret")
    assert "errore" in api.condividi("/api/v1/lesson-exports/recent/../../system/file")

    # Mock requests response
    class FakeResponse:
        ok = True
        status_code = 200
        content = b"%PDF-1.4 dummy"
        headers = {
            "Content-Disposition": "attachment; filename*=UTF-8''lezione%20prova.pdf"
        }

    calls = []

    class FakeSession:
        def __init__(self):
            self.headers = {}

        def get(self, url, **kwargs):
            calls.append((url, dict(self.headers), kwargs))
            return FakeResponse()

    monkeypatch.setattr(requests, "Session", FakeSession)
    from rt.api import auth
    # Senza token salvato (archivio dei segreti di un altro Mac): sessione con codice monouso.
    monkeypatch.setattr(auth, "saved_token", lambda: None)
    monkeypatch.setattr(auth, "create_login_code", lambda: "codice")

    # Mock AppKit e PyObjCTools
    picker_instance = Mock()
    picker_class = Mock(return_value=picker_instance)
    picker_alloc = SimpleNamespace(initWithItems_=picker_class)

    appkit = ModuleType("AppKit")
    appkit.NSSharingServicePicker = SimpleNamespace(alloc=lambda: picker_alloc)

    foundation = ModuleType("Foundation")
    foundation.NSURL = SimpleNamespace(fileURLWithPath_=lambda path: f"file://{path}")
    foundation.NSMakeRect = lambda x, y, w, h: (x, y, w, h)

    objc_tools = ModuleType("PyObjCTools")
    objc_tools.AppHelper = SimpleNamespace(callAfter=lambda cb: cb())

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setitem(sys.modules, "AppKit", appkit)
    monkeypatch.setitem(sys.modules, "Foundation", foundation)
    monkeypatch.setitem(sys.modules, "PyObjCTools", objc_tools)

    res = api.condividi("/api/v1/lessons/1/export?format=pdf")
    assert res == {"ok": True}
    assert calls[0][0] == "http://127.0.0.1:8765/login" and calls[0][2]["params"] == {"code": "codice"}
    assert calls[1][0] == "http://127.0.0.1:8765/api/v1/lessons/1/export?format=pdf"
    assert "Authorization" not in calls[1][1]
    # Con il token salvato e valido basta l'header
    calls.clear()
    monkeypatch.setattr(auth, "saved_token", lambda: "tok")
    assert api.condividi("/api/v1/lessons/1/export?format=pdf") == {"ok": True}
    assert len(calls) == 1 and calls[0][1]["Authorization"] == "Bearer tok"

    # Un'esportazione già pronta si condivide senza rifarla
    assert api.condividi("/api/v1/lesson-exports/recent/lezione-0a1b/file") == {"ok": True}
    assert calls[-1][0].endswith("/recent/lezione-0a1b/file")

    assert picker_class.call_count == 3
    file_arg = picker_class.call_args[0][0][0]
    assert file_arg.endswith("lezione prova.pdf")
    assert picker_instance.showRelativeToRect_ofView_preferredEdge_.call_count == 3


def test_set_zoom_macos(monkeypatch):
    fake_win = Mock()
    fake_native = Mock()
    fake_wv = Mock()
    fake_native.webview = fake_wv
    fake_win.native = fake_native

    objc_tools = ModuleType("PyObjCTools")
    objc_tools.AppHelper = SimpleNamespace(callAfter=lambda cb: cb())
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setitem(sys.modules, "PyObjCTools", objc_tools)

    api = window.DesktopApi(fake_win, base_url="http://127.0.0.1:8765")

    # Fattore valido
    res = api.set_zoom(1.25)
    assert res == {"ok": True, "factor": 1.25}
    fake_wv.setPageZoom_.assert_called_once_with(1.25)

    # Fattore clampato
    res = api.set_zoom(4.5)
    assert res == {"ok": True, "factor": 3.0}

    res = api.set_zoom(0.1)
    assert res == {"ok": True, "factor": 0.5}

    # Fattore non valido
    res = api.set_zoom("non-numero")
    assert "errore" in res


def test_set_zoom_windows(monkeypatch):
    """Su Windows lo zoom passa dal thread dell'interfaccia (BeginInvoke), mai dalla js_api."""
    fake_win = Mock()
    fake_native = Mock()
    fake_webview = SimpleNamespace(ZoomFactor=1.0)
    fake_native.webview = fake_webview
    fake_native.BeginInvoke = lambda action: action()
    fake_win.native = fake_native
    system = ModuleType("System")
    system.Action = lambda fn: fn
    monkeypatch.setitem(sys.modules, "System", system)
    monkeypatch.setattr(sys, "platform", "win32")

    api = window.DesktopApi(fake_win, base_url="http://127.0.0.1:8765")

    res = api.set_zoom(1.5)
    assert res == {"ok": True, "factor": 1.5}
    assert fake_webview.ZoomFactor == 1.5


def test_salva_esportazione_and_cleanup(tmp_path, monkeypatch, webview):
    from rt.services.api_jobs import exports_root
    from rt.api import jobs as api_jobs

    fake_win = Mock()
    api = window.DesktopApi(fake_win, base_url="http://127.0.0.1:8765")

    job_id = "job123"
    job_dir = os.path.join(exports_root(), job_id)
    os.makedirs(job_dir, exist_ok=True)
    with open(os.path.join(job_dir, "l1.pdf"), "w") as f:
        f.write("pdf1")
    with open(os.path.join(job_dir, "l2.pdf"), "w") as f:
        f.write("pdf2")
    with open(os.path.join(job_dir, "lezioni.zip"), "w") as f:
        f.write("zip")

    class FakeQueue:
        def get(self, jid):
            return SimpleNamespace(id=jid, result={"files": ["l1.pdf", "l2.pdf"], "file": "lezioni.zip"})

    monkeypatch.setattr(api_jobs, "queue", lambda: FakeQueue())

    dest = tmp_path / "target_folder"
    dest.mkdir()
    fake_win.create_file_dialog = Mock(return_value=[str(dest)])

    # Aggiungi una finta cartella condivisione temporanea
    fake_temp = tmp_path / "temp_condividi"
    fake_temp.mkdir()
    window._condividi_temp_dirs.append(str(fake_temp))

    res = api.salva_esportazione(job_id)
    assert res == {"ok": True, "count": 2}
    assert (dest / "l1.pdf").is_file()
    assert (dest / "l2.pdf").is_file()
    assert not (dest / "lezioni.zip").exists()
    assert not os.path.exists(job_dir)
    assert len(window._condividi_temp_dirs) == 0
    assert not fake_temp.exists()


def test_condividi_esportazione_multiple(tmp_path, monkeypatch):
    from rt.services.api_jobs import exports_root
    from rt.api import jobs as api_jobs

    fake_win = Mock()
    fake_native = Mock()
    fake_view = Mock()
    fake_view.bounds.return_value = SimpleNamespace(size=SimpleNamespace(width=1000, height=800))
    fake_native.contentView.return_value = fake_view
    fake_win.native = fake_native

    api = window.DesktopApi(fake_win, base_url="http://127.0.0.1:8765")

    job_id = "job456"
    job_dir = os.path.join(exports_root(), job_id)
    os.makedirs(job_dir, exist_ok=True)
    with open(os.path.join(job_dir, "l1.pdf"), "w") as f:
        f.write("pdf1")
    with open(os.path.join(job_dir, "l2.pdf"), "w") as f:
        f.write("pdf2")

    class FakeQueue:
        def get(self, jid):
            return SimpleNamespace(id=jid, result={"files": ["l1.pdf", "l2.pdf"]})

    monkeypatch.setattr(api_jobs, "queue", lambda: FakeQueue())

    picker_instance = Mock()
    picker_class = Mock(return_value=picker_instance)
    picker_alloc = SimpleNamespace(initWithItems_=picker_class)

    appkit = ModuleType("AppKit")
    appkit.NSSharingServicePicker = SimpleNamespace(alloc=lambda: picker_alloc)

    foundation = ModuleType("Foundation")
    foundation.NSURL = SimpleNamespace(fileURLWithPath_=lambda path: f"file://{path}")
    foundation.NSMakeRect = lambda x, y, w, h: (x, y, w, h)

    objc_tools = ModuleType("PyObjCTools")
    objc_tools.AppHelper = SimpleNamespace(callAfter=lambda cb: cb())

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setitem(sys.modules, "AppKit", appkit)
    monkeypatch.setitem(sys.modules, "Foundation", foundation)
    monkeypatch.setitem(sys.modules, "PyObjCTools", objc_tools)

    res = api.condividi_esportazione(job_id)
    assert res == {"ok": True}
    picker_class.assert_called_once()
    items = picker_class.call_args[0][0]
    assert len(items) == 2
    assert len(window._condividi_temp_dirs) == 1
    temp_dir = window._condividi_temp_dirs[0]
    assert os.path.isdir(temp_dir)

    # Pulizia
    p_res = api.pulisci_condivisione()
    assert p_res == {"ok": True}
    assert len(window._condividi_temp_dirs) == 0
    assert not os.path.exists(temp_dir)





def test_denied_lessons_folder_asks_for_settings_and_quits_before_update(data, monkeypatch):
    """Mac, permesso Scrivania negato: avviso con 'Apri Impostazioni', uscita pulita e
    nessun passo dell'aggiornamento (prima i servizi restavano fermi)."""
    monkeypatch.setattr(sys, 'platform', 'darwin')
    monkeypatch.setattr(desktop, '_lessons_root', lambda: '/Users/x/Desktop/_RT Lezioni')
    monkeypatch.setattr(desktop.os, 'listdir', Mock(side_effect=PermissionError(1, 'Operation not permitted')))
    calls = []

    def fake_run(cmd, **kw):
        calls.append(cmd)
        return SimpleNamespace(returncode=0, stdout='button returned:Apri Impostazioni\n', stderr='')
    monkeypatch.setattr(desktop.subprocess, 'run', fake_run)
    prepare = Mock(side_effect=AssertionError('Non deve preparare RT'))
    monkeypatch.setattr(desktop, 'prepare', prepare)
    monkeypatch.setattr(desktop, 'needs_setup', lambda _v: True)
    assert desktop.run(open_browser=False) == 1
    assert calls[0][0] == 'osascript' and 'Apri Impostazioni' in calls[0][-1]
    assert calls[1] == ['open', desktop.SETTINGS_FILES_AND_FOLDERS]
    assert 'Operation not permitted' in (data / 'logs' / 'desktop.log').read_text()


def test_folder_access_check_is_mac_only_and_ignores_missing_folders(monkeypatch):
    monkeypatch.setattr(desktop, '_lessons_root', lambda: '/non/esiste')
    monkeypatch.setattr(sys, 'platform', 'win32')
    assert desktop.check_folder_access(lambda _m: None)
    monkeypatch.setattr(sys, 'platform', 'darwin')
    monkeypatch.setattr(desktop.os, 'listdir', Mock(side_effect=FileNotFoundError()))
    assert desktop.check_folder_access(lambda _m: None)


def test_applescript_dialog_with_and_without_icon(tmp_path):
    icon = tmp_path / "rt.icns"
    icon.write_bytes(b"icns")
    with_icon = desktop._applescript_dialog('Messaggio "test"', title="RT", buttons=("Esci", "Apri Impostazioni"),
                                            default_button="Apri Impostazioni", icon_path=str(icon))
    assert with_icon.startswith('display dialog "Messaggio \\"test\\""')
    assert f'with icon (POSIX file {desktop._applescript_string(str(icon))})' in with_icon
    assert 'buttons {"Esci", "Apri Impostazioni"}' in with_icon
    assert 'default button "Apri Impostazioni"' in with_icon

    without_icon = desktop._applescript_dialog("Errore", icon_path=str(tmp_path / "manca.icns"))
    assert "with icon caution" in without_icon
    assert "POSIX file" not in without_icon


def test_install_macos_dialog_icon_wraps_dialogs_and_handles_failure(tmp_path, monkeypatch, webview):
    icon = tmp_path / "rt.icns"
    icon.write_bytes(b"icns")
    monkeypatch.setattr(window, "_macos_icon_path", lambda: str(icon))

    fake_img = object()
    alerts = []

    class FakeTextField:
        def __init__(self):
            self._value = ""

        def cell(self):
            return SimpleNamespace(setScrollable_=lambda v: None)

        def setStringValue_(self, value):
            self._value = value

        def stringValue(self):
            return self._value + "-mod"

    class FakeAlert:
        def __init__(self):
            self.icon = None
            self.buttons = []
            self.message = None
            self.accessory = None
            alerts.append(self)

        def addButtonWithTitle_(self, title):
            self.buttons.append(title)

        def setMessageText_(self, msg):
            self.message = msg

        def setAlertStyle_(self, style):
            pass

        def setIcon_(self, img):
            self.icon = img

        def setAccessoryView_(self, view):
            self.accessory = view

        def runModal(self):
            return 1000

    fake_app = Mock()
    fake_appkit = ModuleType("AppKit")
    fake_appkit.NSImage = SimpleNamespace(alloc=lambda: SimpleNamespace(initWithContentsOfFile_=lambda p: fake_img))
    fake_appkit.NSApplication = SimpleNamespace(sharedApplication=lambda: fake_app)
    fake_appkit.NSRunningApplication = SimpleNamespace(currentApplication=lambda: SimpleNamespace(activateWithOptions_=lambda o: None))
    fake_appkit.NSApplicationActivateIgnoringOtherApps = 2
    fake_appkit.NSWarningAlertStyle = 0
    fake_appkit.NSAlertFirstButtonReturn = 1000
    fake_appkit.NSAlert = SimpleNamespace(alloc=lambda: SimpleNamespace(init=FakeAlert))
    fake_appkit.NSTextField = SimpleNamespace(alloc=lambda: SimpleNamespace(initWithFrame_=lambda r: FakeTextField()))
    fake_appkit.NSMakeRect = lambda x, y, w, h: (x, y, w, h)

    orig_confirm = Mock(return_value="orig_confirm")
    orig_input = Mock(return_value="orig_input")

    class BrowserView:
        display_confirmation_dialog = staticmethod(orig_confirm)
        display_input_dialog = staticmethod(orig_input)

    cocoa_mod = ModuleType("webview.platforms.cocoa")
    cocoa_mod.BrowserView = BrowserView
    platforms_mod = ModuleType("webview.platforms")
    platforms_mod.__path__ = []
    platforms_mod.cocoa = cocoa_mod
    webview.__path__ = []
    webview.platforms = platforms_mod
    monkeypatch.setitem(sys.modules, "AppKit", fake_appkit)
    monkeypatch.setitem(sys.modules, "webview.platforms", platforms_mod)
    monkeypatch.setitem(sys.modules, "webview.platforms.cocoa", cocoa_mod)

    window._install_macos_dialog_icon()

    fake_app.setApplicationIconImage_.assert_called_once_with(fake_img)
    assert BrowserView.display_confirmation_dialog("Esci", "Annulla", "Uscire?") is True
    assert alerts[-1].icon is fake_img
    assert BrowserView.display_input_dialog("OK", "Annulla", "Titolo", "val") == "val-mod"
    assert alerts[-1].icon is fake_img

    # Se il wrapping fallisce restano i metodi originali
    class BrokenView:
        display_confirmation_dialog = staticmethod(orig_confirm)
        display_input_dialog = staticmethod(orig_input)

    monkeypatch.setattr(cocoa_mod, "BrowserView", BrokenView)
    # Rendi non scrivibile l'attributo per simulare un fallimento nel patch
    class ReadOnlyMeta(type):
        def __setattr__(cls, name, value):
            raise RuntimeError("sola lettura")

    class LockedView(metaclass=ReadOnlyMeta):
        display_confirmation_dialog = staticmethod(orig_confirm)
        display_input_dialog = staticmethod(orig_input)

    cocoa_mod.BrowserView = LockedView
    window._install_macos_dialog_icon()
    assert LockedView.display_confirmation_dialog("a", "b", "c") == "orig_confirm"
    assert LockedView.display_input_dialog("a", "b", "c", "d") == "orig_input"


@pytest.mark.parametrize("close_action,programmatic,should_stop", [
    ("quit", False, True),
    ("background", False, False),
    ("quit", True, False),
])
def test_open_window_close_action(data, monkeypatch, webview, close_action, programmatic, should_stop):
    from rt.core import config as cfg_mod
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(auth, "create_login_code", lambda: "monouso")
    monkeypatch.setattr(window.webbrowser, "open", Mock())

    cfg = cfg_mod.RTConfig(ui=cfg_mod.UiConfig(close_action=close_action))
    monkeypatch.setattr(cfg_mod, "load_config", lambda *a, **kw: cfg)

    stop_bg = Mock()
    monkeypatch.setattr(desktop, "stop_background", stop_bg)

    def start(**kwargs):
        if programmatic:
            window._destroy_window(webview.create_window.return_value)

    webview.start.side_effect = start
    assert window.open_window("http://127.0.0.1:8765") == 0
    if should_stop:
        stop_bg.assert_called_once_with("http://127.0.0.1:8765")
    else:
        stop_bg.assert_not_called()


def test_run_macos_explains_when_background_disabled(monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(sm, "installed", lambda: [])
    monkeypatch.setattr(sm, "install", Mock(side_effect=sm.ServiceError("bootstrap failed")))
    monkeypatch.setattr(sm, "background_disabled", lambda: True)
    calls = []

    def fake_run(cmd, **kw):
        calls.append(cmd)
        return SimpleNamespace(returncode=0, stdout="button returned:Apri Impostazioni\n", stderr="")

    monkeypatch.setattr(desktop.subprocess, "run", fake_run)
    assert desktop.run_macos(8765, True, lambda _m: None) == 1
    assert calls[0][0] == "osascript" and "Elementi login ed estensioni" in calls[0][-1]
    assert calls[1] == ["open", desktop.SETTINGS_LOGIN_ITEMS]

    # Anche quando _wait_for_api fallisce con background disattivato
    calls.clear()
    monkeypatch.setattr(sm, "installed", lambda: ["api", "worker"])
    monkeypatch.setattr(sm, "api_is_up", lambda port: True)
    monkeypatch.setattr(desktop, "_services_match_app", lambda: True)
    monkeypatch.setattr(desktop, "_service_port", lambda: 8765)
    monkeypatch.setattr(desktop, "_wait_for_api", lambda port: False)
    assert desktop.run_macos(8765, True, lambda _m: None) == 1
    assert calls[0][0] == "osascript" and "Consenti in background" in calls[0][-1]


def test_after_update_brings_windows_window_to_front(monkeypatch):
    import types
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(desktop.bundle, "kind", lambda: "portable")
    monkeypatch.setattr(desktop, "check_installing", lambda: False)
    monkeypatch.setattr(desktop, "check_folder_access", lambda say: True)
    monkeypatch.setattr(desktop, "needs_setup", lambda v: False)
    seen = []
    monkeypatch.setattr(desktop, "run_windows", lambda *a, **kw: seen.append(kw.get("bring_to_front")) or 0)
    assert desktop.main(["--after-update"]) == 0
    assert seen == [True]

    # _bring_to_front_windows: tutto via BeginInvoke (mai Invoke o TopMost dal thread chiamante)
    events = []

    class State:
        Minimized = "min"
        Normal = "normal"

    class FakeForm:
        WindowState = State.Minimized

        def __init__(self):
            self._top = False

        def BeginInvoke(self, action):
            events.append("BeginInvoke")
            action()

        def Invoke(self, action):  # pragma: no cover - non deve servire
            events.append("Invoke")

        def Show(self):
            events.append("Show")

        def Activate(self):
            events.append("Activate")

        @property
        def TopMost(self):
            return self._top

        @TopMost.setter
        def TopMost(self, val):
            self._top = val
            events.append(("TopMost", val))

    class FakeWin:
        def __init__(self):
            self.native = FakeForm()

    forms = types.ModuleType("System.Windows.Forms")
    forms.FormWindowState = State
    system = types.ModuleType("System")
    system.Action = lambda fn: fn
    monkeypatch.setitem(sys.modules, "System", system)
    monkeypatch.setitem(sys.modules, "System.Windows", types.ModuleType("System.Windows"))
    monkeypatch.setitem(sys.modules, "System.Windows.Forms", forms)

    import ctypes

    class CallableWinFn:
        def __init__(self, fn):
            self.fn = fn
            self.argtypes = None
            self.restype = None

        def __call__(self, *args):
            return self.fn(*args)

    def get_pid(hwnd, ptr):
        ctypes.cast(ptr, ctypes.POINTER(ctypes.c_uint32))[0] = os.getpid()

    fake_user32 = types.SimpleNamespace(
        FindWindowW=CallableWinFn(lambda cls, title: 12345),
        GetWindowThreadProcessId=CallableWinFn(get_pid),
        SetForegroundWindow=CallableWinFn(lambda hwnd: events.append(("SetForegroundWindow", hwnd))),
    )
    monkeypatch.setattr(window.ctypes, "windll", types.SimpleNamespace(user32=fake_user32), raising=False)
    fake = FakeWin()
    window._bring_to_front_windows(fake)
    assert "Invoke" not in events and events[0] == "BeginInvoke"
    assert events.index(("TopMost", True)) < events.index(("TopMost", False))
    assert fake.native.WindowState == State.Normal
    assert ("SetForegroundWindow", 12345) in events

    # macOS invariato: non fa nulla
    events.clear()
    monkeypatch.setattr(sys, "platform", "darwin")
    window._bring_to_front_windows(FakeWin())
    assert events == []


@pytest.mark.parametrize("with_splash", [False, True])
def test_open_window_uses_narrow_min_size(data, monkeypatch, webview, with_splash):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(auth, "create_login_code", lambda: "monouso")
    if with_splash:
        assert window.open_splash_window(lambda *args, **kwargs: None, shift_pressed=False) == 0
    else:
        assert window.open_window("http://127.0.0.1:8765") == 0
    webview.create_window.assert_called_once()
    assert webview.create_window.call_args.kwargs["min_size"] == (480, 500)


@pytest.fixture
def board_windows(monkeypatch, webview, data):
    monkeypatch.setattr(window, "_board_window", None)
    monkeypatch.setattr(window, "_board_lesson", None)
    monkeypatch.setattr(window, "_guide_window", None)
    monkeypatch.setattr(sys, "platform", "darwin")
    main = Mock(x=100, y=60, width=1280)
    board = webview.create_window.return_value
    board.x, board.y, board.width, board.height = 1500, 80, 900, 600
    board.evaluate_js.return_value = main.evaluate_js.return_value = True
    return SimpleNamespace(main=main, board=board, create=webview.create_window, webview=webview,
                           api=window.DesktopApi(main, base_url="http://127.0.0.1:8765"))


def test_board_window_opens_once_and_follows_the_lesson(board_windows):
    w = board_windows
    w.api.segui_lavagna(4)  # senza finestra non succede niente
    assert w.api.apri_lavagna(3) == {"ok": True}
    assert w.create.call_args.args == ("Lavagna · RT", "http://127.0.0.1:8765/lavagna/3")
    w.api.segui_lavagna(3)
    w.board.evaluate_js.assert_not_called()
    w.api.segui_lavagna(4)
    assert 'rtNavigate("/lavagna/4")' in w.board.evaluate_js.call_args.args[0]
    assert w.api.apri_lavagna(4) == {"ok": True}
    w.board.show.assert_called_once()
    w.create.assert_called_once()
    for bad in ("3", 0, True, None):
        assert "errore" in w.api.apri_lavagna(bad)


def test_board_window_api_only_drives_the_main_window(board_windows):
    w = board_windows
    w.api.apri_lavagna(3)
    board_api = w.create.call_args.kwargs["js_api"]
    # Con DesktopApi notifiche e file aperti arriverebbero a due finestre.
    assert {n for n in dir(board_api) if not n.startswith("_")} == {"apri_guida", "apri_in_rt"}
    assert board_api.apri_in_rt("/studio/lezione/3?unita=1.2") == {"ok": True}
    assert 'rtNavigate("/studio/lezione/3?unita=1.2")' in w.main.evaluate_js.call_args.args[0]
    w.main.show.assert_called_once()
    for bad in ("/impostazioni", "//evil.example", "/lezioni/3/../x", "https://evil.example/lezioni/3", "/lezioni/3\n", None):
        assert "errore" in board_api.apri_in_rt(bad)


def test_board_window_remembers_its_place_while_that_screen_exists(board_windows, monkeypatch):
    w = board_windows
    first = SimpleNamespace(x=0, y=0, width=1440, height=900)
    second = SimpleNamespace(x=1440, y=-180, width=1920, height=1080)  # Mac: y dal basso
    w.webview.screens = _ScreensProxy(first, second)
    w.api.apri_lavagna(3)
    kwargs = w.create.call_args.kwargs
    # La prima volta sul monitor dove non c'è RT, al centro.
    assert (kwargs["x"], kwargs["y"], kwargs["screen"]) == (1440 + 460, 180, first)
    for cb in w.board.events.closing.callbacks + w.board.events.closed.callbacks:
        cb()
    assert window._board_window is None
    w.api.apri_lavagna(3)
    kwargs = w.create.call_args.kwargs
    assert [kwargs[k] for k in ("x", "y", "width", "height")] == [1500, 80, 900, 600]
    window._destroy_side_windows()
    w.board.destroy.assert_called_once()
    w.webview.screens = _ScreensProxy(first)  # monitor scollegato: resta la misura, non la posizione
    w.api.apri_lavagna(3)
    kwargs = w.create.call_args.kwargs
    assert "x" not in kwargs and (kwargs["width"], kwargs["height"]) == (900, 600)


def test_board_window_ignores_a_broken_place_file(board_windows, data):
    (data / "finestra-lavagna.json").write_text("[]")
    assert board_windows.api.apri_lavagna(3) == {"ok": True}
    assert board_windows.create.call_args.kwargs["width"] == 1000
