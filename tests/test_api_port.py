"""
tests/test_api_port.py
La porta dell'app: la 8765, oppure, se la occupa un altro programma o l'RT di un altro utente,
una libera che RT ricorda nella cartella dati (così 'rt web', i servizi e le aperture
successive la ritrovano).
"""
from contextlib import contextmanager
import getpass
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import socket
import threading

import pytest
from fastapi.testclient import TestClient

from rt.core import paths
from rt.services import service_manager as sm


@pytest.fixture
def data(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.delenv(sm.PORT_ENV, raising=False)
    return data_dir


@pytest.fixture
def occupied():
    """Un altro programma in ascolto su una porta (non RT: niente /api/v1/health)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", 0))
    s.listen(16)  # sul Mac una coda piena rifiuta le connessioni successive
    yield s.getsockname()[1]
    s.close()


def test_default_port_and_override(data, monkeypatch):
    assert sm.api_port() == sm.DEFAULT_PORT
    (data / sm.PORT_FILE).write_text("8800\n")
    assert sm.api_port() == 8800
    monkeypatch.setenv(sm.PORT_ENV, "9000")
    assert sm.api_port() == 9000
    (data / sm.PORT_FILE).write_text("non-una-porta")
    monkeypatch.delenv(sm.PORT_ENV)
    assert sm.api_port() == sm.DEFAULT_PORT


def test_busy_port_is_replaced_and_remembered(data, occupied):
    (data / sm.PORT_FILE).write_text(f"{occupied}\n")
    said = []
    chosen = sm.choose_port(said.append)
    assert chosen != occupied and not sm.port_busy(chosen)
    assert sm.api_port() == chosen
    assert str(occupied) in said[0] and str(chosen) in said[0]


def test_free_port_or_running_rt_is_kept(data, occupied, monkeypatch):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        free = s.getsockname()[1]
    (data / sm.PORT_FILE).write_text(f"{free}\n")
    assert sm.choose_port() == free
    (data / sm.PORT_FILE).write_text(f"{occupied}\n")
    monkeypatch.setattr(sm, "api_is_up", lambda port=None, timeout=1.0: True)  # c'è già RT
    assert sm.choose_port() == occupied


def test_env_port_is_never_changed(data, occupied, monkeypatch):
    monkeypatch.setenv(sm.PORT_ENV, str(occupied))
    assert sm.choose_port() == occupied
    assert not (data / sm.PORT_FILE).exists()


@contextmanager
def _fake_health_server(payload: bytes, status: int = 200):
    """Piccolo server HTTP di prova su 127.0.0.1:0 che risponde a /api/v1/health."""
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/api/v1/health":
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, format, *args):
            pass

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        yield srv.server_address[1]
    finally:
        srv.shutdown()
        srv.server_close()
        thread.join(timeout=2)


def test_health_with_same_instance_keeps_port(data):
    body = json.dumps({"status": "ok", "version": "4.3.12", "database": True, "instance": paths.instance_id()}).encode()
    with _fake_health_server(body) as port:
        (data / sm.PORT_FILE).write_text(f"{port}\n")
        assert sm.api_is_up(port) is True
        assert sm.foreign_rt(port) is False
        assert sm.choose_port() == port


def test_health_with_foreign_instance_picks_another_port(data):
    other = "f" * 16 if paths.instance_id() != "f" * 16 else "0" * 16
    body = json.dumps({"status": "ok", "version": "4.3.12", "database": True, "instance": other}).encode()
    with _fake_health_server(body) as port:
        (data / sm.PORT_FILE).write_text(f"{port}\n")
        assert sm.api_is_up(port) is False
        assert sm.foreign_rt(port) is True
        said = []
        chosen = sm.choose_port(said.append)
        assert chosen != port and not sm.port_busy(chosen)
        assert sm.api_port() == chosen
        assert (data / sm.PORT_FILE).read_text().strip() == str(chosen)
        assert "un altro utente" in said[0] and str(port) in said[0] and str(chosen) in said[0]


def test_health_without_instance_is_compatible(data):
    legacy_body = json.dumps({"status": "ok", "version": "4.3.0", "database": True}).encode()
    with _fake_health_server(legacy_body) as port:
        (data / sm.PORT_FILE).write_text(f"{port}\n")
        assert sm.api_is_up(port) is True
        assert sm.foreign_rt(port) is False
        assert sm.choose_port() == port



def test_other_app_answering_health_is_not_rt(data):
    """Un'altra app self-hosted sulla porta che risponde 200 a /api/v1/health non è RT: si cambia porta."""
    for body in (b"non-json", b'{"status": true}', b'{"ok": 1}', b"[]"):
        with _fake_health_server(body) as port:
            (data / sm.PORT_FILE).write_text(f"{port}\n")
            assert sm.api_is_up(port) is False
            assert sm.foreign_rt(port) is False
            said = []
            assert sm.choose_port(said.append) != port
            assert "un altro programma" in said[0]


def test_instance_id_stable_hex_and_depends_on_user_and_home(tmp_path, monkeypatch):
    home1 = tmp_path / "home1"
    home2 = tmp_path / "home2"
    home1.mkdir()
    home2.mkdir()
    # su Windows expanduser("~") legge USERPROFILE, non HOME
    monkeypatch.setenv("HOME", str(home1))
    monkeypatch.setenv("USERPROFILE", str(home1))
    monkeypatch.setattr(getpass, "getuser", lambda: "utente1")

    first = paths.instance_id()
    second = paths.instance_id()
    assert first == second
    assert len(first) == 16 and all(c in "0123456789abcdef" for c in first)

    monkeypatch.setenv("HOME", str(home2))
    monkeypatch.setenv("USERPROFILE", str(home2))
    assert paths.instance_id() != first

    monkeypatch.setenv("HOME", str(home1))
    monkeypatch.setenv("USERPROFILE", str(home1))
    monkeypatch.setattr(getpass, "getuser", lambda: "utente2")
    assert paths.instance_id() != first

    def _boom():
        raise KeyError("no user")

    monkeypatch.setattr(getpass, "getuser", _boom)
    fallback = paths.instance_id()
    assert len(fallback) == 16 and all(c in "0123456789abcdef" for c in fallback)


def test_api_health_endpoint_returns_instance_id(data, rt_db):
    from rt.api.app import create_app
    client = TestClient(create_app())
    res = client.get("/api/v1/health")
    assert res.status_code == 200
    assert res.json()["instance"] == paths.instance_id()


def test_server_run_service_chooses_free_port_when_foreign_rt_uses_port(data, rt_db, monkeypatch):
    import uvicorn
    from rt.api import server

    started_ports = []

    class FakeServer:
        def __init__(self, config):
            self.config = config
            self.should_exit = False
            started_ports.append(config.port)

        def run(self):
            pass

    monkeypatch.setattr(uvicorn, "Server", FakeServer)
    other = "e" * 16 if paths.instance_id() != "e" * 16 else "1" * 16
    body = json.dumps({"status": "ok", "version": "4.3.12", "database": True, "instance": other}).encode()

    with _fake_health_server(body) as foreign_port:
        (data / sm.PORT_FILE).write_text(f"{foreign_port}\n")
        said = []
        assert server.run(port=foreign_port, service=True, say=said.append) == 0
        assert len(started_ports) == 1
        chosen = started_ports[0]
        assert chosen != foreign_port
        assert sm.api_port() == chosen
        assert any("un altro utente" in line for line in said)

        # Con RT_API_PORT impostata la porta non cambia.
        started_ports.clear()
        monkeypatch.setenv(sm.PORT_ENV, str(foreign_port))
        assert server.run(port=foreign_port, service=True, say=lambda _m: None) == 0
        assert started_ports == [foreign_port]
