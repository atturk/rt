"""
tests/test_api_auth.py
RT4-E1: scheletro dell'API, errori uniformi e autenticazione a utente singolo.
"""
import os
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from rt.api.app import create_app


@pytest.fixture
def anon(rt_db):
    return TestClient(create_app())


def test_health_is_public(anon):
    res = anon.get("/api/v1/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok" and res.json()["database"] is True


def test_without_token_401(anon):
    res = anon.get("/api/v1/auth/me")
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "unauthorized"


def test_wrong_token_401(anon, api_token):
    res = anon.get("/api/v1/auth/me", headers={"Authorization": "Bearer sbagliato"})
    assert res.status_code == 401


def test_right_token_200(anon, api_token):
    res = anon.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {api_token}"})
    assert res.status_code == 200 and res.json() == {"actor": "api"}


@pytest.mark.parametrize("use_cookie", [True, False])
def test_auth_read_completes_while_writer_is_open(anon, api_token, rt_db, use_cookie):
    from sqlalchemy import event

    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope

    headers = {}
    if use_cookie:
        assert anon.post("/api/v1/auth/session", json={"token": api_token}).status_code == 200
    else:
        headers["Authorization"] = f"Bearer {api_token}"

    @event.listens_for(rt_db.engine, "checkout")
    def fail_immediately_on_lock(connection, *_):
        connection.execute("PRAGMA busy_timeout=0")

    with session_scope(rt_db) as writer:
        SettingRepository(writer).set("test.writer", True)
        writer.flush()
        assert anon.get("/api/v1/auth/me", headers=headers).status_code == 200


def test_token_is_stored_hashed(rt_db, api_token):
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    with session_scope(rt_db) as s:
        record = SettingRepository(s).get("api.auth")
    assert api_token not in str(record) and len(record["token_hash"]) == 64


def test_reset_token_invalidates_previous(anon, rt_db, api_token):
    from rt.api.auth import reset_token
    new = reset_token(rt_db)
    assert anon.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {api_token}"}).status_code == 401
    assert anon.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {new}"}).status_code == 200


def test_token_copy_kept_encrypted_for_the_menu(rt_db, tmp_path, monkeypatch):
    from rt.api.auth import TOKEN_SECRET, reset_token, saved_token
    from rt.security import secrets as sec
    from rt.services import secrets_service
    # Senza archivio dei segreti il token resta solo come hash.
    assert reset_token(rt_db) and saved_token() is None
    monkeypatch.setenv("RT_SECRETS_FILE", str(tmp_path / "secrets.enc"))
    monkeypatch.setenv("RT_MASTER_KEY", sec.generate_master_key())
    secrets_service.store().initialize()
    first = reset_token(rt_db)
    assert saved_token() == first
    assert first not in (tmp_path / "secrets.enc").read_text(errors="replace")  # cifrato
    second = reset_token(rt_db)
    assert saved_token() == second
    # Una copia che non vale più (token cambiato altrove) non si restituisce.
    secrets_service.store().set(TOKEN_SECRET, first)
    assert saved_token() is None


def test_ensure_token_only_first_time(rt_db):
    from rt.api.auth import ensure_token
    assert ensure_token(rt_db)
    assert ensure_token(rt_db) is None


def test_cookie_session_and_csrf(anon, api_token):
    assert anon.post("/api/v1/auth/session", json={"token": "no"}).status_code == 401
    res = anon.post("/api/v1/auth/session", json={"token": api_token})
    assert res.status_code == 200
    set_cookie = res.headers.get_list("set-cookie")
    session_cookie = next(c for c in set_cookie if c.startswith("rt_session="))
    assert "HttpOnly" in session_cookie and "SameSite=strict" in session_cookie
    csrf = res.json()["csrf_token"]
    # GET con il solo cookie: ok
    assert anon.get("/api/v1/auth/me").status_code == 200
    # scrittura con cookie senza header CSRF: 403
    assert anon.delete("/api/v1/auth/session").status_code == 403
    # con l'header giusto: ok, e la sessione non vale più
    assert anon.delete("/api/v1/auth/session", headers={"X-CSRF-Token": csrf}).status_code == 204
    anon.cookies.clear()
    assert anon.get("/api/v1/auth/me").status_code == 401


def test_errors_are_uniform(api_client):
    res = api_client.get("/api/v1/non-esiste")
    assert res.status_code == 404
    assert set(res.json()["error"]) == {"code", "message", "details"}


def test_cors_only_for_configured_origin(rt_db):
    client = TestClient(create_app(cors_origins=["http://localhost:5173"]))
    ok = client.options("/api/v1/health", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"})
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:5173"
    other = client.options("/api/v1/health", headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "GET"})
    assert other.headers.get("access-control-allow-origin") is None
    plain = TestClient(create_app(cors_origins=[]))
    assert plain.get("/api/v1/health", headers={"Origin": "http://localhost:5173"}).headers.get("access-control-allow-origin") is None


def test_no_auth_refused_off_loopback(rt_db):
    from rt.api.server import prepare
    messages = []
    assert prepare(no_auth=True, host="0.0.0.0", say=messages.append) is False


def test_prepare_shows_token_once(rt_db):
    from rt.api.server import prepare
    first, second = [], []
    assert prepare(say=first.append) and prepare(say=second.append)
    assert any("Token API" in m for m in first) and not any("Token API" in m for m in second)


def test_openapi_export_is_current():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    proc = subprocess.run([sys.executable, os.path.join(root, "scripts", "export_openapi.py"), "--check"],
                          capture_output=True, text=True, env={**os.environ, "RT_DATABASE_URL": "off"})
    assert proc.returncode == 0, proc.stdout + proc.stderr


def test_health_reports_running_version_not_file_on_disk(anon, monkeypatch):
    # Durante un aggiornamento il file VERSION cambia prima che il vecchio processo si fermi.
    monkeypatch.setattr("rt.core.version.get_current_version", lambda *_a, **_k: "99.0.0")
    assert anon.get("/api/v1/health").json()["version"] == anon.app.version != "99.0.0"


def test_session_cookie_secure_behind_tailscale_serve(rt_db, api_token):
    app = create_app()
    loopback = TestClient(app, client=("127.0.0.1", 50000))
    res = loopback.post("/api/v1/auth/session", json={"token": api_token},
                        headers={"X-Forwarded-Proto": "https"})
    assert res.status_code == 200
    cookies = res.headers.get_list("set-cookie")
    assert len(cookies) == 2
    assert all("Secure" in c for c in cookies)
    del_res = loopback.delete("/api/v1/auth/session",
                              headers={"Authorization": f"Bearer {api_token}", "X-Forwarded-Proto": "https"})
    assert del_res.status_code == 204
    assert all("Secure" in c for c in del_res.headers.get_list("set-cookie"))

    # Client non loopback: X-Forwarded-Proto non è fidato → niente Secure
    remote = TestClient(app, client=("100.64.0.2", 50000))
    res_remote = remote.post("/api/v1/auth/session", json={"token": api_token},
                             headers={"X-Forwarded-Proto": "https"})
    assert res_remote.status_code == 200
    assert all("Secure" not in c for c in res_remote.headers.get_list("set-cookie"))

    # Richiesta HTTP locale senza proxy HTTPS → niente Secure
    res_http = loopback.post("/api/v1/auth/session", json={"token": api_token})
    assert res_http.status_code == 200
    assert all("Secure" not in c for c in res_http.headers.get_list("set-cookie"))


def test_drop_other_sessions_keeps_current_and_token(rt_db, api_token):
    from rt.api import auth

    app = create_app()
    current = TestClient(app, client=("127.0.0.1", 50001))
    other1 = TestClient(app, client=("127.0.0.1", 50002))
    other2 = TestClient(app, client=("100.64.0.10", 50003))

    r_cur = current.post("/api/v1/auth/session", json={"token": api_token})
    csrf = r_cur.json()["csrf_token"]
    assert other1.post("/api/v1/auth/session", json={"token": api_token}).status_code == 200
    assert other2.post("/api/v1/auth/session", json={"token": api_token}).status_code == 200

    # Da remoto: 403 local_only, le sessioni non cambiano
    remote_res = other2.post("/api/v1/auth/sessions/scollega-altri",
                             headers={"Authorization": f"Bearer {api_token}"})
    assert remote_res.status_code == 403
    assert remote_res.json()["error"]["code"] == "local_only"
    assert other1.get("/api/v1/auth/me").status_code == 200

    # Da locale: scollega le altre 2, tiene la corrente e lascia invariato il token
    local_res = current.post("/api/v1/auth/sessions/scollega-altri",
                             headers={"X-CSRF-Token": csrf})
    assert local_res.status_code == 200
    assert local_res.json() == {"scollegati": 2}
    assert current.get("/api/v1/auth/me").status_code == 200
    assert other1.get("/api/v1/auth/me").status_code == 401
    assert other2.get("/api/v1/auth/me").status_code == 401
    assert current.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {api_token}"}).status_code == 200

    # Ripetuto senza altre sessioni: 0
    again = current.post("/api/v1/auth/sessions/scollega-altri",
                         headers={"X-CSRF-Token": csrf})
    assert again.status_code == 200 and again.json() == {"scollegati": 0}

    # Funzione diretta con keep_session_id=None rimuove anche l'ultima sessione attiva
    assert auth.drop_other_sessions(None) == 1
    assert current.get("/api/v1/auth/me").status_code == 401
    assert auth.verify_token(api_token) is True
