"""Test per rt.core.feedback, anonymize_text e GET /api/v1/system/feedback/bundle."""
from datetime import datetime, timedelta
import getpass
import hashlib
import io
import os
import platform
import re
import urllib.parse
import zipfile

import pytest

from rt.core import bundle, feedback
from rt.services import debug_bundle
from rt.services.debug_bundle import anonymize_text, feedback_bundle_zip, logs_debug_text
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


def test_feedback_url_params_percent_encoded_and_no_personal_data(fake_rt_env, monkeypatch):
    _data_dir, home_dir = fake_rt_env
    monkeypatch.setattr(feedback, "FEEDBACK_URL", "https://tally.so/r/OQAMpk")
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

    bug_url = feedback.feedback_url("bug")
    feature_url = feedback.feedback_url("feature")

    for url, expected_scelta in (
        (bug_url, feedback.SCELTA_BUG),
        (feature_url, feedback.SCELTA_FEATURE),
    ):
        parsed = urllib.parse.urlsplit(url)
        assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == "https://tally.so/r/OQAMpk"
        assert "+" not in parsed.query
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
        assert set(qs.keys()) == {"scelta", "versione", "build", "sistema", "canale"}
        for key, vals in qs.items():
            assert len(vals) == 1
            assert len(vals[0]) <= 60, key
        assert qs["scelta"][0] == expected_scelta
        assert qs["sistema"][0] == "macOS 15.2 arm64"
        assert qs["canale"][0] in ("stabile", "beta")
        assert "build 912" in qs["build"][0]
        assert str(home_dir) not in url
        assert "studente_prova" not in url
        assert "host-prova" not in url

    assert "scelta=Segnalare%20un%20Bug" in bug_url
    assert "scelta=Feature%20Request" in feature_url
    assert "sistema=macOS%2015.2%20arm64" in bug_url
    assert feedback.feedback_url("bug", "") == ""
    assert feedback.feedback_url("feature", "   ") == ""
    with pytest.raises(ValueError):
        feedback.feedback_url("altro")


def test_feedback_url_windows_and_long_values_clipped(fake_rt_env, monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Windows")
    monkeypatch.setattr(platform, "release", lambda: "10")
    monkeypatch.setattr(platform, "version", lambda: "10.0.22631")
    monkeypatch.setattr(platform, "machine", lambda: "AMD64")
    monkeypatch.setattr(feedback, "get_current_version", lambda _root: "V" * 100)

    url = feedback.feedback_url("bug", "https://example.com/form")
    assert "+" not in url
    qs = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query, keep_blank_values=True)
    assert qs["scelta"][0] == feedback.SCELTA_BUG
    assert qs["sistema"][0] == "Windows 11 AMD64"
    assert len(qs["versione"][0]) == 60


def test_system_info_exposes_bug_and_feature_urls(api_client, monkeypatch):
    monkeypatch.setattr(feedback, "FEEDBACK_URL", "")
    res_empty = api_client.get("/api/v1/system/info")
    assert res_empty.status_code == 200
    data_empty = res_empty.json()
    assert data_empty["feedback_bug_url"] == ""
    assert data_empty["feedback_feature_url"] == ""

    monkeypatch.setattr(feedback, "FEEDBACK_URL", "https://tally.so/r/OQAMpk")
    res = api_client.get("/api/v1/system/info")
    assert res.status_code == 200
    data = res.json()
    assert data["feedback_bug_url"].startswith("https://tally.so/r/OQAMpk?")
    assert "scelta=Segnalare%20un%20Bug" in data["feedback_bug_url"]
    assert data["feedback_feature_url"].startswith("https://tally.so/r/OQAMpk?")
    assert "scelta=Feature%20Request" in data["feedback_feature_url"]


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
        "lesson folder: [2026-12-02] Materia Alfa - Argomento Lungo Uno",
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
    assert f"lesson title: lezione-{lid} e argomento lungo uno" in anon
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


def test_feedback_bundle_endpoint_contains_only_single_anonymized_txt(fake_rt_env, tmp_path, monkeypatch, rt_db, api_client):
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
    from rt.storage import fs

    ids = ensure_indexed([lesson_dir])
    lid = ids[os.path.realpath(lesson_dir)]
    with session_scope(rt_db) as s:
        lesson = s.get(Lesson, lid)
        assert lesson is not None
        lesson.titolo = "Titolo Riservato"
        lesson.materia = "Materia Prova"

    # Crea file di lezione, audio, immagine e PDF che NON devono mai finire nello zip
    with fs.open(os.path.join(lesson_dir, "audio.m4a"), "wb") as f:
        f.write(b"AUDIO_SENTINEL")
    with fs.open(os.path.join(lesson_dir, "slide.pdf"), "wb") as f:
        f.write(b"%PDF-1.4 PDF_SENTINEL")
    with fs.open(os.path.join(lesson_dir, "img.png"), "wb") as f:
        f.write(b"PNG_SENTINEL")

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
    assert resp.headers.get("x-rt-ore") == "12"
    disp = resp.headers.get("content-disposition", "")
    assert "rt-segnalazione-" in disp
    assert disp.endswith(".zip")

    with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
        names = zf.namelist()
        assert len(names) == 1
        assert names == ["registri.txt"]
        assert names[0].endswith(".txt")
        content = zf.read("registri.txt").decode("utf-8")

    assert content.splitlines()[0] == "Registri delle ultime 12 ore"
    assert str(home_dir) not in content
    assert "studente_prova" not in content
    assert "host-prova" not in content
    assert "Titolo Riservato" not in content
    assert "Materia Prova" not in content
    assert "192.168.10.20" not in content
    assert "utente@example.net" not in content
    assert "segreto_bearer_12345" not in content
    assert "AUDIO_SENTINEL" not in content
    assert "PDF_SENTINEL" not in content
    assert "PNG_SENTINEL" not in content
    assert f"lezione-{lid}" in content
    assert "[REDACTED]" in content
    assert "[email]" in content
    assert "[ip]" in content

    plain, _ = logs_debug_text(hours=12, anonymize=False)
    assert "Titolo Riservato" in plain


def test_feedback_bundle_huge_incompressible_log_stays_under_9mb_and_steps_hours(fake_rt_env, monkeypatch, api_client):
    data_dir, _home_dir = fake_rt_env
    logs_dir = data_dir / "logs"
    logs_dir.mkdir()

    # ~50 MB di testo poco comprimibile (righe con hash SHA-256 distinti) spalmati su 12 ore
    now = datetime.now()
    line_template = "{} INFO h={}\n"
    sample_digest = hashlib.sha256(b"0").hexdigest() * 2  # 128 char hex poco comprimibili
    per_line = len(line_template.format("2026-12-15 00:00:00", sample_digest))
    total_lines = (50 * 1024 * 1024) // per_line + 1

    log_path = logs_dir / "api.log"
    with open(log_path, "w", encoding="utf-8") as f:
        for i in range(total_lines):
            # Distribuisce le righe dalle ultime 11.5 ore fino a pochi secondi fa
            minutes_ago = 690 - int((i / total_lines) * 690)
            ts = (now - timedelta(minutes=minutes_ago)).strftime("%Y-%m-%d %H:%M:%S")
            digest = hashlib.sha256(f"riga-{i}".encode("ascii")).hexdigest() * 2
            f.write(f"{ts} INFO h={digest}\n")

    assert os.path.getsize(log_path) >= 50 * 1024 * 1024

    resp = api_client.get("/api/v1/system/feedback/bundle")
    assert resp.status_code == 200
    assert len(resp.content) < debug_bundle.FEEDBACK_ZIP_LIMIT
    with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
        assert zf.namelist() == ["registri.txt"]
        first_line = zf.read("registri.txt").decode("utf-8").splitlines()[0]
        assert first_line == f"Registri delle ultime {resp.headers['x-rt-ore']} ore"

    # Verifica che quando lo zip supera FEEDBACK_ZIP_LIMIT le ore scendano 12 -> 6 -> 3 -> 1 e max_bytes si dimezzi
    small_limit = 180 * 1024
    monkeypatch.setattr(debug_bundle, "FEEDBACK_ZIP_LIMIT", small_limit)
    # 55 righe nell'ultima ora (sopra MIN_KEPT_LINES=50) + altre nelle ore precedenti
    with open(log_path, "w", encoding="utf-8") as f:
        for hours_ago in (10, 5, 2):
            ts = (now - timedelta(hours=hours_ago)).strftime("%Y-%m-%d %H:%M:%S")
            for j in range(1500):
                digest = hashlib.sha256(f"{hours_ago}-{j}".encode("ascii")).hexdigest() * 4
                f.write(f"{ts} INFO h={digest}\n")
        ts_recent = (now - timedelta(minutes=15)).strftime("%Y-%m-%d %H:%M:%S")
        for j in range(2500):
            digest = hashlib.sha256(f"recent-{j}".encode("ascii")).hexdigest() * 4
            f.write(f"{ts_recent} INFO h={digest}\n")

    zip_bytes, used_hours = feedback_bundle_zip(hours=12)
    assert len(zip_bytes) <= small_limit
    assert used_hours < 12
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        assert zf.namelist() == ["registri.txt"]
        first_line = zf.read("registri.txt").decode("utf-8").splitlines()[0]
        assert first_line == f"Registri delle ultime {used_hours} ore"
