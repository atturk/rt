"""Test per rt.core.feedback, anonymize_text e GET /api/v1/system/feedback/bundle."""
from datetime import datetime, timedelta
import getpass
import io
import os
import platform
import re
import urllib.parse
import zipfile

import pytest

from rt.core import bundle, feedback
from rt.services.debug_bundle import anonymize_text, logs_debug_text
from tests.api_support import isolated_workspace, make_lesson


@pytest.fixture
def fake_rt_env(tmp_path, monkeypatch):
    data_dir = tmp_path / "rt-data"
    home_dir = tmp_path / "home"
    data_dir.mkdir()
    home_dir.mkdir()
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.setenv("HOME", str(home_dir))
    monkeypatch.setenv("USERPROFILE", str(home_dir))
    return data_dir, home_dir


def test_feedback_url_params_encoded_and_no_personal_data(fake_rt_env, monkeypatch):
    _data_dir, home_dir = fake_rt_env
    monkeypatch.setattr(feedback, "FEEDBACK_URL", "https://tally.so/r/PR64W1")
    monkeypatch.setattr(getpass, "getuser", lambda: "studente_prova")
    monkeypatch.setattr(platform, "node", lambda: "host-prova.local")
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    monkeypatch.setattr(platform, "mac_ver", lambda: ("15.2", ("", "", ""), "arm64"))
    monkeypatch.setattr(platform, "machine", lambda: "arm64")
    monkeypatch.setattr(bundle, "build_info", lambda _root=None: {
        "run": 912,
        "commit": "abcdef1",
        "built_at": "2026-12-10T10:00:00Z",
    })

    url = feedback.feedback_url()
    parsed = urllib.parse.urlsplit(url)
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == "https://tally.so/r/PR64W1"

    qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
    assert set(qs.keys()) == {"versione", "build", "sistema", "canale"}
    for key, vals in qs.items():
        assert len(vals) == 1
        assert len(vals[0]) <= 60, key

    assert qs["sistema"][0] == "macOS 15.2 arm64"
    assert qs["canale"][0] in ("stabile", "beta")
    assert "build 912" in qs["build"][0]

    assert str(home_dir) not in url
    assert "studente_prova" not in url
    assert "host-prova" not in url
    assert feedback.feedback_url("") == ""
    assert feedback.feedback_url("   ") == ""


def test_feedback_url_windows_and_long_values_clipped(fake_rt_env, monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Windows")
    monkeypatch.setattr(platform, "release", lambda: "10")
    monkeypatch.setattr(platform, "version", lambda: "10.0.22631")
    monkeypatch.setattr(platform, "machine", lambda: "AMD64")
    monkeypatch.setattr(feedback, "get_current_version", lambda _root: "V" * 100)

    url = feedback.feedback_url("https://example.com/form")
    qs = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query, keep_blank_values=True)
    assert qs["sistema"][0] == "Windows 11 AMD64"
    assert len(qs["versione"][0]) == 60


def test_system_info_exposes_feedback_url(api_client, monkeypatch):
    monkeypatch.setattr(feedback, "FEEDBACK_URL", "")
    res_empty = api_client.get("/api/v1/system/info")
    assert res_empty.status_code == 200
    assert res_empty.json()["feedback_url"] == ""

    monkeypatch.setattr(feedback, "FEEDBACK_URL", "https://tally.so/r/PR64W1")
    res = api_client.get("/api/v1/system/info")
    assert res.status_code == 200
    fb_url = res.json()["feedback_url"]
    assert fb_url.startswith("https://tally.so/r/PR64W1?")
    assert "versione=" in fb_url
    assert "sistema=" in fb_url


def test_anonymize_text_home_user_host_db_email_ip_and_edge_cases(tmp_path, monkeypatch, rt_db):
    real_base = tmp_path / "real_home"
    real_base.mkdir()
    symlink_home = tmp_path / "link_home"
    symlink_home.symlink_to(real_base)

    monkeypatch.setenv("HOME", str(symlink_home))
    monkeypatch.setenv("USERPROFILE", r"C:\Users\studente_prova")
    monkeypatch.setattr(getpass, "getuser", lambda: "studente_prova")
    monkeypatch.setattr(platform, "node", lambda: "host-prova.local")

    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root, name="[2026-12-02] Materia Alfa - Argomento Lungo Uno")
    from rt.db.models import Lesson, SubjectTeacher
    from rt.db.session import session_scope
    from rt.services.lesson_service import ensure_indexed

    ids = ensure_indexed([lesson_dir])
    lid = ids[os.path.realpath(lesson_dir)]
    with session_scope(rt_db) as s:
        lesson = s.get(Lesson, lid)
        assert lesson is not None
        lesson.materia = "Materia Alfa"
        lesson.titolo = "Argomento Lungo Uno"
        lesson.docente = "Docente Beta"
        s.add(SubjectTeacher(materia="Mat", nome="Docente Beta"))
        s.add(SubjectTeacher(materia="Materia Alfa", nome="Doc"))

    sample = "\n".join([
        f"path raw: {symlink_home}/cartella/file.txt",
        f"path real: {os.path.realpath(real_base)}/cartella/file.txt",
        r"win back: C:\Users\studente_prova\AppData\Local\RT\logs",
        "win slash: C:/Users/studente_prova/AppData/Local/RT/logs",
        "user: studente_prova vs studente_prova_altro",
        "host: host-prova.local and host-prova",
        f"lesson folder: [2026-12-02] Materia Alfa - Argomento Lungo Uno",
        "lesson title: Argomento Lungo Uno e argomento lungo uno",
        "subject: Materia Alfa e Mat",
        "teacher: Docente Beta e Doc",
        "mail: persona@example.org",
        "ips: 127.0.0.1 e 192.168.1.42:8000 e 10.0.0.5",
    ])

    anon = anonymize_text(sample)
    assert str(symlink_home) not in anon
    assert os.path.realpath(real_base) not in anon
    assert r"C:\Users\studente_prova" not in anon
    assert "C:/Users/studente_prova" not in anon
    assert "path raw: ~/cartella/file.txt" in anon
    assert "path real: ~/cartella/file.txt" in anon
    assert r"win back: ~\AppData\Local\RT\logs" in anon
    assert "win slash: ~/AppData/Local/RT/logs" in anon

    assert "user: utente vs studente_prova_altro" in anon
    assert "host: computer and computer" in anon

    assert f"lesson folder: lezione-{lid}" in anon
    # Case-sensitive: il titolo esatto viene sostituito, la variante minuscola resta
    assert f"lesson title: lezione-{lid} e argomento lungo uno" in anon
    # Stringhe < 4 caratteri ("Mat", "Doc") restano intatte
    assert "Materia Alfa" not in anon
    assert "Docente Beta" not in anon
    assert re.search(r"subject: materia-\d+ e Mat\b", anon)
    assert re.search(r"teacher: docente-\d+ e Doc\b", anon)

    assert "persona@example.org" not in anon
    assert "mail: [email]" in anon
    assert "127.0.0.1" in anon
    assert "192.168.1.42" not in anon
    assert "10.0.0.5" not in anon
    assert "ips: 127.0.0.1 e [ip]:8000 e [ip]" in anon


def test_anonymize_text_ignores_short_username_and_survives_broken_db(tmp_path, monkeypatch):
    home_dir = tmp_path / "h"
    home_dir.mkdir()
    monkeypatch.setenv("HOME", str(home_dir))
    monkeypatch.delenv("USERPROFILE", raising=False)
    monkeypatch.setattr(getpass, "getuser", lambda: "ab")
    monkeypatch.setattr(platform, "node", lambda: "localhost")

    def _boom():
        raise RuntimeError("db rotto")

    monkeypatch.setattr("rt.db.engine.get_database", _boom)

    raw = "ab resta ab, contatto@example.com e 172.16.0.9"
    anon = anonymize_text(raw)
    assert "ab resta ab" in anon
    assert "[email]" in anon
    assert "[ip]" in anon


def test_feedback_bundle_endpoint_returns_anonymized_zip(fake_rt_env, tmp_path, monkeypatch, rt_db, api_client):
    data_dir, home_dir = fake_rt_env
    logs_dir = data_dir / "logs"
    logs_dir.mkdir()

    monkeypatch.setattr(getpass, "getuser", lambda: "studente_prova")
    monkeypatch.setattr(platform, "node", lambda: "host-prova.local")

    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root, name="[2026-12-02] Materia Prova - Titolo Riservato")
    from rt.db.models import Lesson
    from rt.db.session import session_scope
    from rt.services.lesson_service import ensure_indexed

    ids = ensure_indexed([lesson_dir])
    lid = ids[os.path.realpath(lesson_dir)]
    with session_scope(rt_db) as s:
        lesson = s.get(Lesson, lid)
        assert lesson is not None
        lesson.titolo = "Titolo Riservato"
        lesson.materia = "Materia Prova"

    ts = (datetime.now() - timedelta(minutes=10)).strftime("%Y-%m-%d %H:%M:%S")
    (logs_dir / "api.log").write_text(
        "\n".join([
            f"{ts} ERROR apertura {home_dir}/file per studente_prova su host-prova.local",
            f"{ts} INFO elaboro Titolo Riservato (Materia Prova)",
            f"{ts} INFO peer 192.168.10.20 mail utente@example.net",
            f"{ts} INFO Authorization: Bearer segreto_bearer_12345",
        ]),
        encoding="utf-8",
    )

    resp = api_client.get("/api/v1/system/feedback/bundle")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/zip")
    disp = resp.headers.get("content-disposition", "")
    assert "rt-segnalazione-" in disp
    assert disp.endswith(".zip")

    with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
        assert zf.namelist() == ["registri.txt"]
        content = zf.read("registri.txt").decode("utf-8")

    assert str(home_dir) not in content
    assert "studente_prova" not in content
    assert "host-prova" not in content
    assert "Titolo Riservato" not in content
    assert "Materia Prova" not in content
    assert "192.168.10.20" not in content
    assert "utente@example.net" not in content
    assert "segreto_bearer_12345" not in content
    assert f"lezione-{lid}" in content
    assert "[REDACTED]" in content
    assert "[email]" in content
    assert "[ip]" in content

    # Verifica che logs_debug_text con anonymize=False mantenga compatibilità
    plain, _ = logs_debug_text(hours=12, anonymize=False)
    assert "Titolo Riservato" in plain
