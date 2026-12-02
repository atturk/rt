"""
tests/test_debug_bundle.py
Test per rt.services.debug_bundle e gli endpoint /lessons/{id}/debug-log e /system/logs/debug.
"""
from datetime import datetime, timedelta
import json
import os

import pytest

from rt.core.lesson_paths import lesson_path
from rt.services.debug_bundle import (
    LESSON_LIMIT,
    LOGS_LIMIT,
    REDUCED_NOTICE,
    lesson_debug_text,
    logs_debug_text,
    mask_secrets,
)
from rt.storage import fs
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
    return data_dir


def test_mask_secrets():
    raw = (
        "Chiave sk-proj-abc1234567890xyz e Google AIzaSyDummyKey123456789012345678901234\n"
        "Authorization: Bearer super_secret_token_999\n"
        "X-Api-Key: secret_header_val\n"
        "x-goog-api-key: goog_secret_val\n"
        "Telegram 123456789:ABCdefGHIjklMNOpqrsTUVwxyz0123456789\n"
        "GET /login?code=mylogincode123&next=/\n"
        "URL https://example.com?token=tok123456&api_key=key987654\n"
        'JSON {"api_key": "jsonsecret123", "token": "jsontok12345"}\n'
        "Testo normale: lezione di biochimica su lipidi e membrane, code=123."
    )
    masked = mask_secrets(raw)
    assert "sk-proj-abc1234567890xyz" not in masked
    assert "AIzaSyDummyKey123456789012345678901234" not in masked
    assert "super_secret_token_999" not in masked
    assert "secret_header_val" not in masked
    assert "goog_secret_val" not in masked
    assert "123456789:ABCdefGHIjklMNOpqrsTUVwxyz0123456789" not in masked
    assert "mylogincode123" not in masked
    assert "tok123456" not in masked
    assert "key987654" not in masked
    assert "jsonsecret123" not in masked
    assert "jsontok12345" not in masked
    assert "[REDACTED_TELEGRAM]" in masked
    assert "code=[REDACTED]" in masked
    assert '"api_key": "[REDACTED]"' in masked
    assert "Testo normale: lezione di biochimica su lipidi e membrane, code=123." in masked


def test_logs_debug_text_filters_and_fallback(fake_rt_env):
    logs_dir = fake_rt_env / "logs"
    logs_dir.mkdir()
    now = datetime.now()
    recent_ts = (now - timedelta(hours=2)).strftime("%Y-%m-%d %H:%M:%S.123")
    old_ts = (now - timedelta(hours=20)).strftime("%Y-%m-%d %H:%M:%S")

    (logs_dir / "desktop.log").write_text(
        "\n".join([
            "riga prima della prima data (vecchia)",
            f"{old_ts} vecchia riga",
            "continuazione vecchia",
            f"{recent_ts} riga recente ok",
            "riga senza data che eredita recente",
        ]),
        encoding="utf-8",
    )
    # File senza date -> ultime 200 righe
    no_dates = [f"riga senza data {i:03d}" for i in range(250)]
    (logs_dir / "browser-install.log").write_text("\n".join(no_dates), encoding="utf-8")

    # api.log e worker.log mancanti -> ignorati senza errori
    text, meta = logs_debug_text(hours=12)
    assert meta["troncato"] is False
    assert meta["bytes"] == len(text.encode("utf-8"))
    assert "=== desktop.log (2 di 5, ultime 12 ore) ===" in text
    assert "riga recente ok" in text
    assert "riga senza data che eredita recente" in text
    assert "vecchia riga" not in text
    assert "continuazione vecchia" not in text
    assert "riga prima della prima data" not in text
    assert "=== browser-install.log (200 di 250, ultime 200 righe) ===" in text
    assert "riga senza data 049" not in text
    assert "riga senza data 050" in text
    assert "riga senza data 249" in text
    assert "worker.log" not in text


def test_logs_debug_text_respects_1mb_cap_and_min_50_lines(fake_rt_env):
    logs_dir = fake_rt_env / "logs"
    logs_dir.mkdir()
    now = datetime.now()
    ts = (now - timedelta(minutes=30)).strftime("%Y-%m-%d %H:%M:%S")

    # ~700 KB ciascuno -> ~1.4 MB totali > 1 MB
    big_payload = "X" * 900
    for fname in ("desktop.log", "api.log"):
        lines = [f"{ts} {fname} line-{i:04d} {big_payload}" for i in range(750)]
        (logs_dir / fname).write_text("\n".join(lines), encoding="utf-8")

    updates_dir = fake_rt_env / "updates"
    updates_dir.mkdir()
    (updates_dir / "install.log").write_text(
        "\n".join(f"{ts} install line-{i:04d}" for i in range(80)),
        encoding="utf-8",
    )

    text, meta = logs_debug_text(hours=12)
    assert meta["troncato"] is True
    assert meta["bytes"] <= LOGS_LIMIT
    assert len(text.encode("utf-8")) <= LOGS_LIMIT
    assert "ridotto" in text
    # Ogni file mantiene almeno le sue ultime 50 righe
    for fname, last_idx in (("desktop.log", 749), ("api.log", 749)):
        for i in range(last_idx - 49, last_idx + 1):
            assert f"{fname} line-{i:04d}" in text
    for i in range(30, 80):
        assert f"install line-{i:04d}" in text


def test_lesson_debug_text_size_cap_jobs_and_worker_log(fake_rt_env, tmp_path, monkeypatch, rt_db):
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root, name="[2026-12-02] BIOCHIMICA - Lipidi")
    other_dir = make_lesson(root, name="[2026-12-02] ANATOMIA - Ossa")

    from rt.services.lesson_service import ensure_indexed
    ids = ensure_indexed([lesson_dir, other_dir])
    lesson_id = ids[os.path.realpath(lesson_dir)]

    # File ausiliari della lezione
    for fname, content in (
        ("pipeline_version.json", '{"version": 1}'),
        ("lesson_notices.json", '[{"id": "n1", "message": "avviso test"}]'),
        ("prepare_timing.json", '{"seconds": 12.5}'),
        ("telemetry_summary.json", '{"tokens": 42}'),
    ):
        with fs.open(lesson_path(lesson_dir, fname), "w", encoding="utf-8") as f:
            f.write(content)

    # Job nel DB per questa lezione e per un'altra lezione
    from rt.db.models import Job, JobEvent
    from rt.db.repositories import normalize_lesson_path
    from rt.db.session import session_scope

    our_job_id = "aaaa1111-0000-0000-0000-000000000001"
    other_job_id = "bbbb2222-0000-0000-0000-000000000002"
    with session_scope(rt_db) as s:
        s.add(Job(
            id=our_job_id, type="run_pipeline", state="failed",
            lesson_path=normalize_lesson_path(lesson_dir),
            error="Errore test con sk-secretkey1234567890",
            attempts=1, max_attempts=3,
        ))
        s.add(JobEvent(job_id=our_job_id, type="phase_started", payload={"message": "Avvio scaletta"}))
        s.add(Job(
            id=other_job_id, type="run_pipeline", state="succeeded",
            lesson_path=normalize_lesson_path(other_dir),
            error=None, attempts=1, max_attempts=3,
        ))

    # worker.log con blocco del nostro job interrotto da un altro job e poi ripreso
    logs_dir = fake_rt_env / "logs"
    logs_dir.mkdir(exist_ok=True)
    (logs_dir / "worker.log").write_text(
        "\n".join([
            f"2026-12-02 10:00:00 ▶ job {our_job_id[:8]} run_pipeline · [2026-12-02] BIOCHIMICA - Lipidi",
            "2026-12-02 10:00:01 riga interna del nostro job",
            f"2026-12-02 10:00:02 ▶ job {other_job_id[:8]} run_pipeline · [2026-12-02] ANATOMIA - Ossa",
            "2026-12-02 10:00:03 riga di un altro job da escludere",
            f"2026-12-02 10:00:04 ■ job {other_job_id[:8]} succeeded",
            f"2026-12-02 10:00:05 ■ job {our_job_id[:8]} failed: boom",
        ]),
        encoding="utf-8",
    )

    # llm_debug.log > 2 MB con chiamate success grandi e una riga error intatta
    big_content = "C" * 5000
    llm_lines = [
        json.dumps({"id": i, "status": "success", "content_text": big_content, "reasoning_text": big_content})
        for i in range(260)
    ]
    error_record = json.dumps({"id": 999, "status": "error", "error": "ERRORE_PRESERVATO_INTATTO_" + ("E" * 2000)})
    llm_lines.append(error_record)
    with fs.open(lesson_path(lesson_dir, "llm_debug.log"), "w", encoding="utf-8") as f:
        f.write("\n".join(llm_lines) + "\n")

    text, meta = lesson_debug_text(lesson_dir, lesson_id)
    assert meta["troncato"] is True
    assert meta["bytes"] <= LESSON_LIMIT
    assert len(text.encode("utf-8")) == meta["bytes"]
    assert text.startswith(REDUCED_NOTICE)
    assert "ERRORE_PRESERVATO_INTATTO_" + ("E" * 2000) in text
    assert "aaaa1111" in text
    assert "Avvio scaletta" in text
    assert "sk-secretkey1234567890" not in text
    assert "riga interna del nostro job" in text
    assert "■ job aaaa1111 failed: boom" in text
    assert "bbbb2222" not in text
    assert "riga di un altro job da escludere" not in text
    assert "avviso test" in text
    assert '"seconds": 12.5' in text


def test_debug_endpoints(fake_rt_env, api_client, tmp_path, monkeypatch):
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root)
    lessons = api_client.get("/api/v1/lessons").json()
    lesson_id = lessons[0]["id"]

    logs_dir = fake_rt_env / "logs"
    logs_dir.mkdir(exist_ok=True)
    (logs_dir / "api.log").write_text("2026-12-02 22:00:00 GET /login?code=supersecret123\n", encoding="utf-8")

    res_lesson = api_client.get(f"/api/v1/lessons/{lesson_id}/debug-log")
    assert res_lesson.status_code == 200
    body = res_lesson.json()
    assert set(body.keys()) == {"testo", "bytes", "troncato"}
    assert body["bytes"] == len(body["testo"].encode("utf-8"))
    assert body["troncato"] is False

    res_sys = api_client.get("/api/v1/system/logs/debug", params={"hours": 12})
    assert res_sys.status_code == 200
    sys_body = res_sys.json()
    assert set(sys_body.keys()) == {"testo", "bytes", "troncato"}
    assert "supersecret123" not in sys_body["testo"]
    assert "code=[REDACTED]" in sys_body["testo"]

    assert api_client.get("/api/v1/system/logs/debug", params={"hours": 0}).status_code == 422
    assert api_client.get("/api/v1/system/logs/debug", params={"hours": 73}).status_code == 422
    assert api_client.get("/api/v1/readonly/system/logs/debug").status_code == 404

    api_client.headers.pop("Authorization", None)
    assert api_client.get(f"/api/v1/lessons/{lesson_id}/debug-log").status_code == 401
    assert api_client.get("/api/v1/system/logs/debug").status_code == 401
