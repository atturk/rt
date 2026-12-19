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
    SAVE_LOGS_LIMIT,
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
    assert "=== browser-install.log (200 di 250, senza orari: ultime 200 righe, file modificato alle " in text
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

    res_dl = api_client.get("/api/v1/system/logs/debug/download", params={"hours": 12})
    assert res_dl.status_code == 200
    assert res_dl.headers["content-type"].startswith("text/plain")
    disp = res_dl.headers.get("content-disposition", "")
    import re as _re
    assert _re.search(r"attachment; filename\*=UTF-8''rt-registri-\d{8}-\d{4}\.txt$", disp), disp
    assert "Componenti:" in res_dl.text
    assert "Motore di trascrizione:" in res_dl.text
    assert "Connessioni configurate:" in res_dl.text
    assert "Fasi configurate:" in res_dl.text
    assert "supersecret123" not in res_dl.text
    assert "code=[REDACTED]" in res_dl.text
    assert api_client.get("/api/v1/readonly/system/logs/debug/download").status_code == 404

    api_client.headers.pop("Authorization", None)
    assert api_client.get(f"/api/v1/lessons/{lesson_id}/debug-log").status_code == 401
    assert api_client.get("/api/v1/system/logs/debug").status_code == 401
    assert api_client.get("/api/v1/system/logs/debug/download").status_code == 401


def test_logs_debug_text_old_unstamped_noise_polling_and_summary(fake_rt_env):
    logs_dir = fake_rt_env / "logs"
    logs_dir.mkdir()
    now = datetime.now()
    old_mtime = (now - timedelta(hours=36)).timestamp()

    # File senza orari vecchio -> solo intestazione "non modificato dal", nessuna riga
    bot_log = logs_dir / "bot.log"
    bot_log.write_text("vecchio crash Traceback\nValueError: crash vecchio\n", encoding="utf-8")
    os.utime(bot_log, (old_mtime, old_mtime))

    # File ruotato .1 ignorato
    (logs_dir / "api.log.1").write_text("2026-12-02 10:00:00 RIGA_DA_IGNORARE\n", encoding="utf-8")

    # browser-install.log recente con barre di avanzamento Playwright
    (logs_dir / "browser-install.log").write_text(
        "\n".join([
            "Downloading Chromium 130.0",
            "|■■■■      |  40% of 140.0 MiB",
            "|■■■■■■■■■■| 100% of 140.0 MiB",
            "Chromium downloaded to /tmp/fake",
        ]),
        encoding="utf-8",
    )

    t0 = (now - timedelta(minutes=20)).strftime("%Y-%m-%d %H:%M:%S")
    t1 = (now - timedelta(minutes=19)).strftime("%Y-%m-%d %H:%M:%S")
    t2 = (now - timedelta(minutes=18)).strftime("%Y-%m-%d %H:%M:%S")
    t3 = (now - timedelta(minutes=17)).strftime("%Y-%m-%d %H:%M:%S")
    t4 = (now - timedelta(minutes=16)).strftime("%Y-%m-%d %H:%M:%S")
    t5 = (now - timedelta(minutes=15)).strftime("%Y-%m-%d %H:%M:%S")

    api_lines = [
        f'{t0} INFO:     127.0.0.1:51114 - "GET /api/v1/components HTTP/1.1" 200 OK',
        f'{t0} INFO:     127.0.0.1:51115 - "GET /api/v1/preferences HTTP/1.1" 200 OK',
        f'{t1} INFO:     127.0.0.1:51116 - "GET /api/v1/components HTTP/1.1" 304 Not Modified',
        f'{t1} INFO:     127.0.0.1:51117 - "POST /api/v1/jobs HTTP/1.1" 201 Created',
        f'{t2} INFO:     127.0.0.1:51118 - "GET /api/v1/components HTTP/1.1" 200 OK',
        # Righe consecutive uguali anche con porte diverse
        f'{t2} WARNING:  Connessione persa da 127.0.0.1:51114',
        f'{t3} WARNING:  Connessione persa da 127.0.0.1:52222',
        f'{t4} WARNING:  Connessione persa da 127.0.0.1:53333',
        # Richieste lente aggregate (con id numerico -> {id})
        f'{t2} WARNING:  Richiesta lenta GET /api/v1/lessons/42?full=1: 300 ms (stato 200)',
        f'{t3} WARNING:  Richiesta lenta GET /api/v1/lessons/99: 11794 ms (stato 200)',
        f'{t3} WARNING:  Richiesta lenta GET /api/v1/jobs: 632 ms (stato 200)',
        # Traceback -> solo ultima riga in "In breve"
        f'{t4} Traceback (most recent call last):',
        f'{t4}   File "/app/rt/api.py", line 10, in handle',
        f'{t4}     boom()',
        f'{t4} RuntimeError: errore finale traceback',
        # Download avviato senza esito
        f'{t5} [componenti] Download LibreOffice avviato (250.0 MB).',
    ]
    (logs_dir / "api.log").write_text("\n".join(api_lines), encoding="utf-8")

    text, _meta = logs_debug_text(hours=12)

    assert "Fuso orario:" in text
    assert "RIGA_DA_IGNORARE" not in text

    # bot.log vecchio -> solo intestazione non modificato dal
    expected_old = datetime.fromtimestamp(old_mtime).strftime("%d/%m %H:%M")
    assert f"=== bot.log (non modificato dal {expected_old}, nessuna riga) ===" in text
    assert "crash vecchio" not in text

    # Barre Playwright rimosse
    assert "% of 140.0 MiB" not in text
    assert "Downloading Chromium 130.0" in text
    assert "Chromium downloaded to /tmp/fake" in text

    # Righe consecutive uguali raggruppate (anche con porte diverse)
    t4_hms = t4.split(" ")[1]
    assert f"… (ripetuta altre 2 volte, fino alle {t4_hms})" in text

    # Polling raggruppato e POST preservato in mezzo
    assert 'POST /api/v1/jobs HTTP/1.1" 201 Created' in text
    assert "… polling: GET /api/v1/components ×2, GET /api/v1/preferences ×1" in text

    # Sezione "In breve" prima dei file
    in_breve_pos = text.index("=== In breve ===")
    api_pos = text.index("=== api.log")
    assert in_breve_pos < api_pos
    summary = text[in_breve_pos:api_pos]
    assert "Richieste lente: GET /api/v1/lessons/{id} ×2 (max 11794 ms" in summary
    assert "GET /api/v1/jobs ×1 (max 632 ms" in summary
    assert "RuntimeError: errore finale traceback" in summary
    assert 'File "/app/rt/api.py"' not in summary
    t5_hms = t5.split(" ")[1]
    assert f"Download LibreOffice avviato alle {t5_hms} senza esito registrato" in summary


def test_logs_debug_text_no_errors_message(fake_rt_env):
    logs_dir = fake_rt_env / "logs"
    logs_dir.mkdir()
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    (logs_dir / "worker.log").write_text(f"{ts} INFO: tutto regolare\n", encoding="utf-8")
    text, _ = logs_debug_text(hours=12)
    assert "=== In breve ===\nNessun errore o avviso nelle ultime 12 ore." in text


def test_lesson_debug_text_second_round_features(fake_rt_env, tmp_path, monkeypatch, rt_db):
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root, name="[2026-12-02] BIOCHIMICA - Enzimi")

    from rt.services.lesson_service import ensure_indexed
    ids = ensure_indexed([lesson_dir])
    lesson_id = ids[os.path.realpath(lesson_dir)]

    # pipeline_version.json grande (> 50 KB) + fonti attuali + prepare_timing.json
    big_draft = json.dumps({"text": "D" * 52000})
    with fs.open(lesson_path(lesson_dir, "pipeline_version.json"), "w", encoding="utf-8") as f:
        f.write(json.dumps({"files": {"draft.json": big_draft, "outline.json": "O" * 12000}, "source": "fp123"}))
    with fs.open(lesson_path(lesson_dir, "prepare_timing.json"), "w", encoding="utf-8") as f:
        f.write('{"seconds": 4.2}')

    from rt.core.sources import add_source
    add_source(lesson_dir, "appunti", "appunti.md", b"Testo degli appunti")

    # Job diretto con molti phase_progress + job con lesson_path NULL agganciato tramite payload
    from rt.db.models import Job, JobEvent, Lesson
    from rt.db.repositories import normalize_lesson_path
    from rt.db.session import session_scope

    direct_job_id = "cccc3333-0000-0000-0000-000000000003"
    null_job_id = "dddd4444-0000-0000-0000-000000000004"
    old_null_job_id = "eeee5555-0000-0000-0000-000000000005"
    with session_scope(rt_db) as s:
        lesson_row = s.get(Lesson, lesson_id)
        created_base = lesson_row.created_at
        s.add(Job(
            id=direct_job_id, type="run_pipeline", state="succeeded",
            lesson_path=normalize_lesson_path(lesson_dir),
            attempts=1, max_attempts=3,
            created_at=created_base,
        ))
        s.add(JobEvent(job_id=direct_job_id, type="job_started", payload={"message": "Avvio"}))
        for idx in range(1, 5):
            s.add(JobEvent(job_id=direct_job_id, type="phase_progress", payload={"message": f"Colloco {idx}/4"}))
        s.add(JobEvent(job_id=direct_job_id, type="job_finished", payload={"message": "Completato"}))

        # Job con lesson_path NULL entro 48h dalla lezione, con lesson_id nel payload
        s.add(Job(
            id=null_job_id, type="ingest_audio", state="failed",
            lesson_path=None,
            payload={"lesson_id": lesson_id, "audio": ["lezione.m4a"]},
            error="Trascrizione fallita",
            attempts=1, max_attempts=3,
            created_at=created_base - timedelta(hours=2),
        ))
        # Job con lesson_path NULL troppo vecchio (> 48h prima) -> escluso
        s.add(Job(
            id=old_null_job_id, type="ingest_audio", state="succeeded",
            lesson_path=None,
            payload={"lesson_id": lesson_id},
            attempts=1, max_attempts=3,
            created_at=created_base - timedelta(hours=72),
        ))

    # llm_debug.log: image_unit_judge prima nel file, più rewrite ok ed error
    llm_lines = [
        json.dumps({"job": "image_unit_judge", "status": "success", "unit_id": "u1", "model": "m-judge"}),
        json.dumps({"job": "rewrite", "status": "success", "unit_id": "u1", "model": "m-main"}),
        json.dumps({
            "job": "outline", "status": "error", "unit_id": None,
            "model": "m-outline", "error_message": "Schema non valido " + ("X" * 400),
        }),
    ]
    with fs.open(lesson_path(lesson_dir, "llm_debug.log"), "w", encoding="utf-8") as f:
        f.write("\n".join(llm_lines) + "\n")

    text, meta = lesson_debug_text(lesson_dir, lesson_id)
    assert meta["troncato"] is False
    assert "Fuso orario:" in text

    # Sezione Lezione: pipeline_version.json riassunto, nessuna riga > 1000 car
    lezione_start = text.index("=== Lezione ===")
    in_breve_start = text.index("=== In breve ===")
    lezione_sec = text[lezione_start:in_breve_start]
    assert "pipeline_version.json: 2 file salvati (" in lezione_sec
    assert "draft.json " in lezione_sec and "outline.json " in lezione_sec
    assert "source: fp123" in lezione_sec
    assert all(len(line) <= 1000 for line in lezione_sec.splitlines())

    # Sezione In breve della lezione: conteggi per job, chiamata error troncata, job failed
    lav_start = text.index("=== Lavorazioni ===")
    in_breve_sec = text[in_breve_start:lav_start]
    assert "image_unit_judge: 1 ok" in in_breve_sec
    assert "rewrite: 1 ok" in in_breve_sec
    assert "outline: 1 error" in in_breve_sec
    assert "m-outline" in in_breve_sec
    assert "Schema non valido " in in_breve_sec
    assert "X" * 350 not in in_breve_sec
    assert "dddd4444" in in_breve_sec and "Trascrizione fallita" in in_breve_sec

    # Orari locali senza 'Z', solo l'ultimo phase_progress, job NULL incluso/vecchio escluso
    worker_start = text.index("=== worker.log ===")
    lav_sec = text[lav_start:worker_start]
    assert "creato=" in lav_sec
    assert "Z |" not in lav_sec and "Z]" not in lav_sec
    assert "Colloco 4/4" in lav_sec
    assert "Colloco 1/4" not in lav_sec
    assert "dddd4444" in lav_sec
    assert "eeee5555" not in lav_sec

    # Fonti attuali prima di prepare_timing.json e nota dopo
    avvisi_start = text.index("=== Avvisi e tempi ===")
    llm_start = text.index("=== llm_debug.log ===")
    avvisi_sec = text[avvisi_start:llm_start]
    assert "--- fonti attuali ---" in avvisi_sec
    assert avvisi_sec.index("--- fonti attuali ---") < avvisi_sec.index("--- prepare_timing.json ---")
    assert "prepare_timing.json è scritto alla prima elaborazione" in avvisi_sec

    # image_unit_judge spostato in fondo sotto il suo sottotitolo
    llm_sec = text[llm_start:]
    assert "--- classificatore immagini (image_unit_judge) ---" in llm_sec
    assert llm_sec.index('"job": "rewrite"') < llm_sec.index("--- classificatore immagini (image_unit_judge) ---")
    assert llm_sec.index("--- classificatore immagini (image_unit_judge) ---") < llm_sec.index('"job": "image_unit_judge"')


def test_lesson_debug_text_reduction_drops_judge_before_main(fake_rt_env, tmp_path, monkeypatch, rt_db):
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root, name="[2026-12-02] FISIOLOGIA - Cuore")

    from rt.services.lesson_service import ensure_indexed
    ids = ensure_indexed([lesson_dir])
    lesson_id = ids[os.path.realpath(lesson_dir)]

    big = "M" * 9000
    llm_lines = [
        json.dumps({"id": i, "job": "image_unit_judge", "status": "success", "content_text": big, "extra": big})
        for i in range(260)
    ] + [
        json.dumps({"id": 1000, "job": "rewrite", "status": "success", "content_text": "REWRITE_PRESERVATO"}),
    ]
    with fs.open(lesson_path(lesson_dir, "llm_debug.log"), "w", encoding="utf-8") as f:
        f.write("\n".join(llm_lines) + "\n")

    text, meta = lesson_debug_text(lesson_dir, lesson_id)
    assert meta["troncato"] is True
    assert meta["bytes"] <= LESSON_LIMIT
    assert "REWRITE_PRESERVATO" in text
    assert '"id": 0,' not in text  # le righe judge più vecchie vengono tolte per prime


def test_save_logs_bundle_includes_system_header_abbreviates_home_and_5mb_cap(tmp_path, monkeypatch):
    home_dir = tmp_path / "utente_test"
    data_dir = home_dir / "Library" / "Application Support" / "RT"
    config_dir = data_dir / "config"
    logs_dir = data_dir / "logs"
    logs_dir.mkdir(parents=True)
    config_dir.mkdir(parents=True)

    monkeypatch.setenv("HOME", str(home_dir))
    monkeypatch.setenv("USERPROFILE", str(home_dir))
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RT_FAKE_SECRET_ENV", "super-secret-api-key-test-999")

    import yaml
    (config_dir / "general.yaml").write_text(
        yaml.safe_dump({
            "credentials": [{"name": "openrouter_key", "provider": "openrouter", "env_var": "RT_FAKE_SECRET_ENV"}],
            "connections": [{
                "name": "ConnTest",
                "provider": "openrouter",
                "credentials": ["openrouter_key"],
                "models": ["google/gemini-2.5-pro", "openai/gpt-5"],
            }],
        }),
        encoding="utf-8",
    )
    (config_dir / "rewrite.yaml").write_text(
        yaml.safe_dump({
            "primary": {
                "provider": "openrouter",
                "credential": "openrouter_key",
                "model": "google/gemini-2.5-pro",
            }
        }),
        encoding="utf-8",
    )
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    monkeypatch.setattr(
        GLOBAL_CREDENTIALS,
        "sanitize_secrets",
        lambda t: t.replace("super-secret-api-key-test-999", "***"),
    )

    now = datetime.now()
    ts = (now - timedelta(minutes=15)).strftime("%Y-%m-%d %H:%M:%S")
    # ~1.5 MB di log: oltre 1 MB (LOGS_LIMIT) ma ampiamente dentro 5 MB (SAVE_LOGS_LIMIT)
    payload = "L" * 800
    log_lines = [f"{ts} riga {i:04d} {payload}" for i in range(1800)]
    log_lines.append(f"{ts} errore token 123456789:ABCdefGHIjklMNOpqrsTUVwxyz0123456789 super-secret-api-key-test-999")
    (logs_dir / "api.log").write_text("\n".join(log_lines), encoding="utf-8")

    text, meta = logs_debug_text(hours=12, include_system_info=True, max_bytes=SAVE_LOGS_LIMIT)
    assert meta["troncato"] is False
    assert LOGS_LIMIT < meta["bytes"] <= SAVE_LOGS_LIMIT
    assert f"Cartella dati: ~{os.sep}Library{os.sep}Application Support{os.sep}RT" in text
    assert "(canale " in text
    assert "Componenti:" in text
    assert "Motore di trascrizione:" in text
    assert "Connessioni configurate:" in text
    assert "provider=openrouter" in text
    assert "google/gemini-2.5-pro" in text
    assert "Fasi configurate:" in text
    assert "Rielaborazione (rewrite): openrouter / google/gemini-2.5-pro" in text
    assert "openrouter_key" not in text
    assert "super-secret-api-key-test-999" not in text
    assert "123456789:ABCdefGHIjklMNOpqrsTUVwxyz0123456789" not in text
    assert "[REDACTED_TELEGRAM]" in text

    # Verifica rispetto del tetto 5 MB quando i log lo superano
    huge_payload = "H" * 2000
    huge_lines = [f"{ts} huge-{i:04d} {huge_payload}" for i in range(3000)]  # > 6 MB
    (logs_dir / "api.log").write_text("\n".join(huge_lines), encoding="utf-8")
    capped_text, capped_meta = logs_debug_text(hours=12, include_system_info=True, max_bytes=SAVE_LOGS_LIMIT)
    assert capped_meta["troncato"] is True
    assert capped_meta["bytes"] <= SAVE_LOGS_LIMIT
    assert len(capped_text.encode("utf-8")) <= SAVE_LOGS_LIMIT


def test_lesson_debug_zip_excludes_media_and_source_contents_and_masks_secrets(
    fake_rt_env, tmp_path, monkeypatch, rt_db, api_client
):
    import io
    import zipfile
    from rt.core.sources import Source, _save as save_sources
    from rt.db.models import Job, JobEvent, LlmCall
    from rt.db.repositories import normalize_lesson_path
    from rt.db.session import session_scope
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    from rt.services.lesson_service import ensure_indexed
    from tests.api_support import run_mock_pipeline

    monkeypatch.setattr(
        GLOBAL_CREDENTIALS,
        "sanitize_secrets",
        lambda t: t.replace("CUSTOM_SECRET_VALUE_888", "***"),
    )

    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root, name="[2026-12-02] BIOCHIMICA - Lipidi e Membrane")
    assert not run_mock_pipeline(lesson_dir).error
    lid = ensure_indexed([lesson_dir])[os.path.realpath(lesson_dir)]

    # Aggiunge media (audio, immagine, PDF) e una fonte testuale: nessuna di queste può entrare nello zip
    with fs.open(os.path.join(lesson_dir, "audio.m4a"), "wb") as f:
        f.write(b"AUDIO_BINARY_SENTINEL")
    fs.makedirs(os.path.join(lesson_dir, "assets", "images"), exist_ok=True)
    with fs.open(os.path.join(lesson_dir, "assets", "images", "slide.jpg"), "wb") as f:
        f.write(b"JPG_BINARY_SENTINEL")
    with fs.open(os.path.join(lesson_dir, "slides.pdf"), "wb") as f:
        f.write(b"%PDF-1.4 PDF_BINARY_SENTINEL")
    with fs.open(os.path.join(lesson_dir, "appunti_sorgente.txt"), "w", encoding="utf-8") as f:
        f.write("CONTENUTO_FONTE_SEGRETO_NON_ESPORTARE")

    save_sources(
        lesson_dir,
        [
            Source(
                id="src_1",
                tipo="audio",
                file="audio.m4a",
                impronta="sha-audio",
                aggiunta_il="2026-12-02T09:00:00Z",
                ordine=1,
            ),
            Source(
                id="src_2",
                tipo="materiale",
                file="slides.pdf",
                impronta="sha-pdf",
                aggiunta_il="2026-12-02T09:01:00Z",
                ordine=2,
                pagine=[1, 2, 5],
            ),
            Source(
                id="src_3",
                tipo="appunti",
                file="appunti_sorgente.txt",
                impronta="sha-txt",
                aggiunta_il="2026-12-02T09:02:00Z",
                ordine=3,
            ),
        ],
    )

    # Aggiunge segreti in llm_debug.log, Job, JobEvent e LlmCall nel DB, più pipeline_version e recall
    with fs.open(lesson_path(lesson_dir, "pipeline_version.json"), "w", encoding="utf-8") as f:
        f.write(json.dumps({"version": 1}))
    with fs.open(lesson_path(lesson_dir, "recall_questions.json"), "w", encoding="utf-8") as f:
        f.write(json.dumps({
            "version": 1,
            "questions": [{"id": "q1", "unit_ids": ["1.1"], "type": "quiz", "prompt": "Domanda?", "status": "pending"}],
        }))
    with fs.open(lesson_path(lesson_dir, "llm_debug.log"), "w", encoding="utf-8") as f:
        f.write(
            json.dumps({
                "job": "rewrite",
                "status": "error",
                "error": "Authorization: Bearer bearer_secret_12345 e CUSTOM_SECRET_VALUE_888",
            })
            + "\n"
        )

    job_id = "dddd8b00-0000-0000-0000-000000000001"
    with session_scope(rt_db) as s:
        s.add(
            Job(
                id=job_id,
                type="run_pipeline",
                state="failed",
                lesson_path=normalize_lesson_path(lesson_dir),
                error="Errore 123456789:ABCdefGHIjklMNOpqrsTUVwxyz0123456789 CUSTOM_SECRET_VALUE_888",
                attempts=1,
                max_attempts=3,
            )
        )
        s.add(
            JobEvent(
                job_id=job_id,
                type="phase_failed",
                payload={"message": "Fallito con ?api_key=secretquery999"},
            )
        )
        s.add(
            LlmCall(
                lesson_id=lid,
                execution_id="exec-1",
                job="rewrite",
                provider="openrouter",
                model="google/gemini-2.5-pro",
                input_tokens=100,
                output_tokens=50,
                total_tokens=150,
                status="error",
                timestamp="2026-12-02T10:00:00",
                payload={"api_key": "jsonsecretvalue999"},
            )
        )

    resp = api_client.get(f"/api/v1/lessons/{lid}/export", params={"format": "zip", "scope": "debug"})
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/zip")
    disp = resp.headers.get("content-disposition", "")
    assert disp.endswith("-debug.zip")
    assert "Lezione%20Accademica%20Rielaborata-debug.zip" in disp

    media_exts = {
        ".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg", ".opus", ".mp4", ".mov",
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".pdf", ".pptx", ".zip",
    }
    with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
        names = zf.namelist()
        assert names
        for name in names:
            assert os.path.splitext(name)[1].lower() not in media_exts, name

        joined_all = ""
        for name in names:
            raw_bytes = zf.read(name)
            assert b"AUDIO_BINARY_SENTINEL" not in raw_bytes
            assert b"JPG_BINARY_SENTINEL" not in raw_bytes
            assert b"PDF_BINARY_SENTINEL" not in raw_bytes
            text_val = raw_bytes.decode("utf-8")
            assert "CONTENUTO_FONTE_SEGRETO_NON_ESPORTARE" not in text_val
            assert "CUSTOM_SECRET_VALUE_888" not in text_val
            assert "bearer_secret_12345" not in text_val
            assert "123456789:ABCdefGHIjklMNOpqrsTUVwxyz0123456789" not in text_val
            assert "secretquery999" not in text_val
            assert "jsonsecretvalue999" not in text_val
            joined_all += f"\n--- {name} ---\n{text_val}"

        # Verifica file chiave presenti nel pacchetto debug
        assert any(n.endswith("/LEGGIMI.txt") for n in names)
        assert any(n.endswith("/info.yaml") for n in names)
        assert any(n.endswith("/outline.json") for n in names)
        assert any(n.endswith("/draft.json") for n in names)
        assert any(n.endswith("/pipeline_version.json") for n in names)
        assert any(n.endswith("/recall_questions.json") for n in names)
        assert any(n.endswith("/llm_debug.log") for n in names)
        assert any(n.endswith("/debug/phase_statuses.json") for n in names)
        assert any(n.endswith("/debug/sources_metadata.json") for n in names)
        assert any(n.endswith("/debug/jobs.json") for n in names)
        assert any(n.endswith("/debug/llm_calls.jsonl") for n in names)
        assert any(n.endswith("/debug/worker.log") for n in names)
        assert not any("/history/" in n for n in names)

        sources_entry = next(n for n in names if n.endswith("/debug/sources_metadata.json"))
        sources_json = json.loads(zf.read(sources_entry).decode("utf-8"))
        pdf_meta = next(item for item in sources_json if item["name"] == "slides.pdf")
        assert pdf_meta["tipo"] == "materiale"
        assert pdf_meta["hash"] == "sha-pdf"
        assert pdf_meta["pagine"] == [1, 2, 5]
        assert pdf_meta["size_bytes"] == len(b"%PDF-1.4 PDF_BINARY_SENTINEL")

        jobs_entry = next(n for n in names if n.endswith("/debug/jobs.json"))
        jobs_json = json.loads(zf.read(jobs_entry).decode("utf-8"))
        assert any(j["id"] == job_id and "[REDACTED_TELEGRAM]" in (j["error"] or "") for j in jobs_json)

        llm_calls_entry = next(n for n in names if n.endswith("/debug/llm_calls.jsonl"))
        llm_calls_text = zf.read(llm_calls_entry).decode("utf-8")
        assert '"model": "google/gemini-2.5-pro"' in llm_calls_text
        assert "[REDACTED]" in llm_calls_text
