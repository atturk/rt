"""Tempo senza input sul computer di RT: lo Studio lo usa con un'altra app in primo piano (Anki)."""
from types import SimpleNamespace

from fastapi.testclient import TestClient

from rt.core import system_idle


def test_mac_reads_hid_idle_time(monkeypatch):
    out = '  |   "HIDIdleTime" = 12500000000\n'
    monkeypatch.setattr(system_idle.sys, "platform", "darwin")
    monkeypatch.setattr(system_idle.subprocess, "run", lambda *a, **k: SimpleNamespace(stdout=out))
    assert system_idle.idle_seconds() == 12.5


def test_unknown_or_broken_gives_none(monkeypatch):
    monkeypatch.setattr(system_idle.sys, "platform", "linux")
    assert system_idle.idle_seconds() is None
    monkeypatch.setattr(system_idle.sys, "platform", "darwin")

    def boom(*a, **k):
        raise OSError("niente ioreg")
    monkeypatch.setattr(system_idle.subprocess, "run", boom)
    assert system_idle.idle_seconds() is None


def test_endpoint_answers_only_to_this_computer(api_client, api_token, monkeypatch):
    from rt.api.app import create_app
    monkeypatch.setattr("rt.core.system_idle.idle_seconds", lambda: 3.0)
    assert api_client.get("/api/v1/study/system-idle").json() == {"seconds": None}
    local = TestClient(create_app(), client=("127.0.0.1", 50000))
    local.headers["Authorization"] = f"Bearer {api_token}"
    assert local.get("/api/v1/study/system-idle").json() == {"seconds": 3.0}
