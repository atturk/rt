"""Icona di RT nell'area di notifica di Windows (rt/tray_windows.py): menu, testo e arresto."""
import sys
from types import SimpleNamespace

import pytest

from rt import desktop, tray_windows


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("RT_DATA_DIR", str(tmp_path))
    return tmp_path


def _job(state="running"):
    return {"id": "j1", "state": state, "type": "run_pipeline", "lesson_title": "Fisica",
            "progress": {"phase": "rewrite", "done": 1, "total": 4}}


def test_not_supported_outside_windows(monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")
    assert tray_windows.supported() is False
    assert tray_windows.start("http://127.0.0.1:8765") is None


def test_disabled_with_env(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("RT_NO_TRAY", "1")
    assert tray_windows.supported() is False


def test_tooltip_states():
    assert "si sta avviando" in tray_windows.tooltip(None, False)
    assert tray_windows.tooltip([], True) == "RT · attivo in background"
    assert tray_windows.tooltip([_job()], True) == "RT · 1 elaborazione in corso"
    assert tray_windows.tooltip([_job(), _job("queued")], True) == "RT · 2 elaborazioni in corso"


def test_tray_model_has_open_and_quit_without_login_toggle():
    items = tray_windows.tray_model([_job()], True)
    kinds = [i.kind for i in items]
    assert "toggle" not in kinds
    assert items[0].action_id == "open" and items[-1].action_id == "quit"
    assert kinds[-2] == "separator" and kinds.count("separator") == 2
    assert any(i.kind == "status" and "Fisica" in i.title for i in items)


def test_quit_asks_when_jobs_are_active_and_stops_on_no(monkeypatch):
    import rt.menubar as menubar
    tray = tray_windows.Tray("http://127.0.0.1:8765")
    monkeypatch.setattr(menubar, "fetch_active_jobs", lambda url: ([_job()], True))
    asked = []
    monkeypatch.setattr(tray_windows, "_confirm", lambda msg: asked.append(msg) or False)
    quit_calls = []
    monkeypatch.setattr(tray_windows, "request_quit", lambda url: quit_calls.append(url))
    monkeypatch.setattr(tray_windows, "close_window", lambda: quit_calls.append("window"))
    tray._quit()
    assert asked and quit_calls == []


def test_quit_without_jobs_closes_window_stops_server_and_icon(monkeypatch):
    import rt.menubar as menubar
    tray = tray_windows.Tray("http://127.0.0.1:8765/")
    icon = SimpleNamespace(stopped=False)
    icon.stop = lambda: setattr(icon, "stopped", True)
    tray._icon = icon
    monkeypatch.setattr(menubar, "fetch_active_jobs", lambda url: ([], True))
    monkeypatch.setattr(tray_windows, "_confirm", lambda msg: pytest.fail("nessuna conferma senza job"))
    calls = []
    monkeypatch.setattr(tray_windows, "close_window", lambda: calls.append("window"))
    monkeypatch.setattr(tray_windows, "request_quit", lambda url: calls.append(url))
    tray._quit()
    assert calls == ["window", "http://127.0.0.1:8765"]
    assert icon.stopped and tray._stop.is_set()


def test_quit_failure_keeps_icon(monkeypatch):
    import rt.menubar as menubar
    said = []
    tray = tray_windows.Tray("http://127.0.0.1:8765", say=said.append)
    monkeypatch.setattr(menubar, "fetch_active_jobs", lambda url: ([], True))
    monkeypatch.setattr(tray_windows, "close_window", lambda: None)

    def boom(url):
        raise OSError("rifiutato")
    monkeypatch.setattr(tray_windows, "request_quit", boom)
    tray._quit()
    assert not tray._stop.is_set() and not tray._quitting
    assert "non si è fermato" in said[-1]


def test_wait_ready_stops_early():
    tray = tray_windows.Tray("http://x", is_ready=lambda: False)
    tray._stop.set()
    assert tray._wait_ready() is False
    assert tray_windows.Tray("http://x", is_ready=lambda: True)._wait_ready() is True


def test_serve_starts_and_stops_tray(data, monkeypatch):
    import rt.api.launcher as launcher
    events = []
    fake = SimpleNamespace(stop=lambda: events.append("stop"))

    def fake_start(url, say=None, is_ready=None):
        events.append(("start", url))
        return fake
    monkeypatch.setattr(tray_windows, "start", fake_start)
    monkeypatch.setattr(launcher, "run_spa", lambda **kw: events.append("serve") or 0)
    assert desktop._serve(8765) == 0
    assert events == [("start", "http://127.0.0.1:8765"), "serve", "stop"]


def test_serve_runs_even_if_tray_fails(data, monkeypatch):
    import rt.api.launcher as launcher

    def broken(*a, **kw):
        raise RuntimeError("niente icona")
    monkeypatch.setattr(tray_windows, "start", broken)
    monkeypatch.setattr(launcher, "run_spa", lambda **kw: 0)
    assert desktop._serve(8765) == 0


def test_menu_entries_map_actions(monkeypatch):
    fake = SimpleNamespace()

    class Item:
        def __init__(self, text, action, enabled=True, default=False):
            self.text, self.action, self.enabled, self.default = text, action, enabled, default

    class Menu:
        SEPARATOR = "sep"
    fake.MenuItem, fake.Menu = Item, Menu
    monkeypatch.setitem(sys.modules, "pystray", fake)
    tray = tray_windows.Tray("http://x")
    tray._jobs, tray._reachable = [], True
    entries = tray._menu()
    assert entries[0].text == "Apri RT" and entries[0].default and entries[0].action == tray._on_open
    assert entries[-1].text == "Esci da RT" and entries[-1].action == tray._on_quit
    assert "sep" in entries
    assert any(getattr(e, "enabled", True) is False for e in entries if e != "sep")
