"""
tests/test_api_jobs.py
RT4-E3: scritture, job ed eventi live via API. Il worker gira in processo (Worker.run_once),
come farebbe 'rt worker'.

End-to-end in mock: upload → job → attesa outline → approve → review → decisioni → build.
"""
import json
import os

import pytest

from rt.services.jobs import DbJobQueue
from rt.services.worker import Worker
from tests.api_support import isolated_workspace, make_lesson
from tests.golden_support import AUDIO_FIXTURE


@pytest.fixture
def ws(tmp_path, monkeypatch, rt_db):
    return isolated_workspace(tmp_path, monkeypatch)


@pytest.fixture
def worker(rt_db):
    return Worker(DbJobQueue(rt_db), worker_id="test-worker")


def drain(worker, limit=10):
    """Esegue i job in coda finché ce ne sono."""
    done = 0
    while worker.run_once() is not None:
        done += 1
        assert done <= limit
    return done


def job(client, job_id):
    return client.get(f"/api/v1/jobs/{job_id}").json()


def upload(client, run=False, mock=True, with_review=True):
    with open(AUDIO_FIXTURE, "rb") as f:
        return client.post("/api/v1/lessons", files={"audio": ("lezione.wav", f, "audio/wav")},
                           data={"date": "2026-09-05", "materia": "BIOCHIMICA",
                                 "mock": str(mock).lower(), "run": str(run).lower(),
                                 "with_review": str(with_review).lower()})


def _set_outline_mode(mode: str, seconds: int = 10):
    import yaml
    path = os.path.join("config", "general.yaml")
    with open(path, encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    ui = data.setdefault("ui", {})
    ui["outline_mode"] = mode
    ui["outline_auto_approval_seconds"] = seconds
    with open(path, "w", encoding="utf-8") as f:
        yaml.safe_dump(data, f, sort_keys=False, allow_unicode=True)


def test_end_to_end_upload_outline_review_decisions_build(api_client, ws, worker):
    _set_outline_mode("manual")
    res = upload(api_client)
    assert res.status_code == 202, res.text
    accepted = res.json()
    assert accepted["type"] == "ingest_audio" and accepted["worker_available"] is False
    drain(worker)
    ingest = job(api_client, accepted["job_id"])
    assert ingest["state"] == "succeeded", ingest
    lesson_id = ingest["lesson_id"]
    assert lesson_id is not None
    assert not os.listdir(os.path.join(ws, ".rt", "uploads"))  # upload temporaneo rimosso

    res = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"type": "run_pipeline", "mock": True, "rename": False, "with_review": True})
    assert res.status_code == 202
    run_id = res.json()["job_id"]
    drain(worker)
    waiting = job(api_client, run_id)
    assert waiting["state"] == "waiting_for_decision" and waiting["decision"]["kind"] == "outline_approval"

    assert api_client.post(f"/api/v1/lessons/{lesson_id}/outline/approve").json()["approved"] is True
    assert job(api_client, run_id)["state"] == "queued"  # la decisione ha ripreso il job
    drain(worker)
    waiting = job(api_client, run_id)
    assert waiting["state"] == "waiting_for_decision" and waiting["decision"]["kind"] == "science_issue"

    pending = api_client.get(f"/api/v1/lessons/{lesson_id}/issues").json()["items"]
    assert pending
    for item in pending:
        issue = item["issue"]
        asr = issue["type"].startswith("ERR_ASR") or issue["type"] == "ERR_REWRITE_DRIFT"
        decision = "accepted" if asr else "rejected"
        res = api_client.post(f"/api/v1/lessons/{lesson_id}/issues/{issue['id']}/decision", json={"decision": decision})
        assert res.status_code == 200, res.text
        assert res.json()["channel"] == "api" and res.json()["actor"] == "api"
    assert job(api_client, run_id)["state"] == "queued"
    drain(worker)
    done = job(api_client, run_id)
    assert done["state"] == "succeeded", done
    detail = api_client.get(f"/api/v1/lessons/{lesson_id}").json()
    assert detail["phases"]["build"] == "VALID" and detail["pending_issues"] == 0
    assert api_client.get(f"/api/v1/lessons/{lesson_id}/document").json()["final"] is True


def test_fresh_config_without_lessons_root_creates_and_lists_lessons(api_client, tmp_path, monkeypatch, rt_db, worker):
    """Installazione nuova (4.x): nessun telegram.lessons_root, che non serve:
    la lezione va nel database con prefisso <cartella dati>/lessons, cartella
    che non serve su disco."""
    isolated_workspace(tmp_path, monkeypatch, lessons_root=False)
    (tmp_path / "work" / "config" / "general.yaml").write_text(
        "telegram:\n  default_channel: terminal\n", encoding="utf-8")
    data_dir = tmp_path / "dati"
    monkeypatch.setattr("rt.core.paths.DEFAULT_DATA_DIR", str(data_dir))
    from rt.core.config import load_config
    assert load_config().telegram.lessons_root is None

    res = upload(api_client)
    assert res.status_code == 202, res.text
    drain(worker)
    ingest = job(api_client, res.json()["job_id"])
    assert ingest["state"] == "succeeded", ingest
    listed = api_client.get("/api/v1/lessons").json()
    items = listed["items"] if isinstance(listed, dict) else listed
    assert [item["id"] for item in items] == [ingest["lesson_id"]]
    from rt.db.models import Lesson
    from rt.db.session import session_scope
    with session_scope(rt_db) as session:
        path = session.get(Lesson, ingest["lesson_id"]).path
    assert os.path.dirname(path) == os.path.join(str(data_dir), "lessons")
    assert not os.path.exists(os.path.join(str(data_dir), "lessons"))
    assert not os.listdir(os.path.join(str(data_dir), "uploads"))  # upload temporaneo rimosso


def test_upload_with_run_runs_whole_pipeline(api_client, ws, worker):
    _set_outline_mode("manual")
    accepted = upload(api_client, run=True).json()
    assert accepted["type"] == "run_pipeline"
    drain(worker)
    waiting = job(api_client, accepted["job_id"])
    assert waiting["state"] == "waiting_for_decision" and waiting["decision"]["kind"] == "outline_approval"
    assert waiting["lesson_id"] is not None

    # Approvata la scaletta, lo stesso job riparte dalla lezione creata (non rifà il setup).
    assert api_client.post(f"/api/v1/lessons/{waiting['lesson_id']}/outline/approve").status_code == 200
    drain(worker)
    resumed = job(api_client, accepted["job_id"])
    assert resumed["state"] == "waiting_for_decision", resumed
    assert resumed["decision"]["kind"] == "science_issue"
    assert resumed["lesson_id"] == waiting["lesson_id"]


def test_pipeline_defaults_to_build_without_review(api_client, lesson, worker):
    lesson_id, _ = lesson
    accepted = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs",
                               json={"mock": True, "rename": False}).json()
    drain(worker)
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/outline/approve").status_code == 200
    drain(worker)
    assert job(api_client, accepted["job_id"])["state"] == "succeeded"
    phases = api_client.get(f"/api/v1/lessons/{lesson_id}").json()["phases"]
    assert phases["build"] == "VALID"
    assert phases["review"] != "VALID"


def test_upload_rejects_wrong_type_and_size(api_client, ws, monkeypatch):
    res = api_client.post("/api/v1/lessons", files={"audio": ("note.txt", b"ciao", "text/plain")},
                          data={"date": "2026-09-05", "materia": "X"})
    assert res.status_code == 415
    res = api_client.post("/api/v1/lessons", files={"audio": ("../../evil.m4a", b"", "audio/mp4")},
                          data={"date": "2026-09-05", "materia": "X"})
    assert res.status_code in (415, 422)
    monkeypatch.setenv("RT_API_MAX_UPLOAD_MB", "0.0001")
    with open(AUDIO_FIXTURE, "rb") as f:
        res = api_client.post("/api/v1/lessons", files={"audio": ("l.wav", f, "audio/wav")},
                              data={"date": "2026-09-05", "materia": "X"})
    assert res.status_code == 413
    assert os.listdir(os.path.join(ws, ".rt", "uploads")) == []  # niente file lasciati a metà


def test_upload_rejects_fake_audio_file(api_client, ws):
    fake_audio = b"Questo non e' un file audio ma puro testo."
    res = api_client.post("/api/v1/lessons", files={"audio": ("fake.mp3", fake_audio, "audio/mpeg")},
                          data={"date": "2026-09-05", "materia": "BIOLOGIA"})
    assert res.status_code == 422
    err = res.json()["error"]
    assert err["code"] == "invalid_audio"
    assert '"fake.mp3" non è un file audio leggibile.' in err["message"]
    assert len(api_client.get("/api/v1/lessons").json()) == 0
    assert os.listdir(os.path.join(ws, ".rt", "uploads")) == []


def test_upload_allows_audio_when_ffprobe_missing_or_timed_out(api_client, ws, monkeypatch):
    import subprocess
    fake_audio = b"Qualunque audio."
    # 1. FileNotFoundError (ffprobe missing)
    monkeypatch.setattr("rt.core.media_tools.audio_duration", lambda path: (_ for _ in ()).throw(FileNotFoundError("ffprobe not found")))
    res = api_client.post("/api/v1/lessons", files={"audio": ("audio.mp3", fake_audio, "audio/mpeg")},
                          data={"date": "2026-09-05", "materia": "BIOLOGIA", "mock": "true"})
    assert res.status_code == 202

    # 2. TimeoutExpired (ffprobe slow)
    monkeypatch.setattr("rt.core.media_tools.audio_duration", lambda path: (_ for _ in ()).throw(subprocess.TimeoutExpired(["ffprobe"], 5.0)))
    res = api_client.post("/api/v1/lessons", files={"audio": ("audio2.mp3", fake_audio, "audio/mpeg")},
                          data={"date": "2026-09-06", "materia": "BIOLOGIA", "mock": "true"})
    assert res.status_code == 202


def test_upload_rejects_duplicate_names_without_overwriting(api_client, ws):
    res = api_client.post("/api/v1/lessons", files=[
        ("audio", ("same.wav", b"first", "audio/wav")),
        ("audio", ("same.wav", b"second", "audio/wav")),
    ], data={"date": "2026-09-05", "materia": "X"})
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "duplicate_filename"
    assert os.listdir(os.path.join(ws, ".rt", "uploads")) == []


def test_upload_duplicate_audio_warning_and_override(api_client, ws, worker):
    with open(AUDIO_FIXTURE, "rb") as f:
        audio_content = f.read()
    # Primo upload con creazione lezione
    res1 = api_client.post("/api/v1/lessons", files={"audio": ("lezione1.wav", audio_content, "audio/wav")},
                          data={"date": "2026-09-05", "materia": "ANATOMIA", "mock": "true"})
    assert res1.status_code == 202
    drain(worker)
    assert len(api_client.get("/api/v1/lessons").json()) == 1

    # Secondo upload dello stesso file audio senza consenti_duplicato -> 409 audio_duplicate
    res2 = api_client.post("/api/v1/lessons", files={"audio": ("lezione2.wav", audio_content, "audio/wav")},
                          data={"date": "2026-09-06", "materia": "FISIOLOGIA", "mock": "true"})
    assert res2.status_code == 409
    err = res2.json()["error"]
    assert err["code"] == "audio_duplicate"
    assert err["details"]["titolo"]
    assert err["details"]["data"] == "2026-09-05"

    # Terzo upload dello stesso file audio con consenti_duplicato=true -> 202
    res3 = api_client.post("/api/v1/lessons", files={"audio": ("lezione3.wav", audio_content, "audio/wav")},
                          data={"date": "2026-09-06", "materia": "FISIOLOGIA", "consenti_duplicato": "true", "mock": "true"})
    assert res3.status_code == 202
    drain(worker)
    assert len(api_client.get("/api/v1/lessons").json()) == 2


@pytest.fixture
def lesson(api_client, ws):
    lesson_dir = make_lesson(ws)
    lesson_id = api_client.get("/api/v1/lessons").json()[0]["id"]
    return lesson_id, lesson_dir


def test_run_phase_jobs_and_events_sse(api_client, lesson, worker):
    lesson_id, _ = lesson
    ids = []
    for phase in ("prepare", "outline"):
        res = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"type": "run_phase", "phase": phase, "mock": True})
        assert res.status_code == 202
        ids.append(res.json()["job_id"])
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"type": "run_phase"}).status_code == 422
    drain(worker)
    assert [job(api_client, i)["state"] for i in ids] == ["succeeded", "succeeded"]
    assert api_client.get(f"/api/v1/lessons/{lesson_id}").json()["phases"]["outline"] == "VALID"

    with api_client.stream("GET", f"/api/v1/jobs/{ids[1]}/events") as res:
        assert res.headers["content-type"].startswith("text/event-stream")
        body = "".join(res.iter_text())
    blocks = [b for b in body.split("\n\n") if b.startswith("id:")]
    types = [b.split("\n")[1][len("event: "):] for b in blocks]
    assert types[0] == "job_queued" and "phase_started" in types and types[-1] == "job_finished"
    assert "event: end" in body
    # ripresa da Last-Event-ID: solo gli eventi successivi
    last_but_one = int(blocks[-2].split("\n")[0][len("id: "):])
    with api_client.stream("GET", f"/api/v1/jobs/{ids[1]}/events", headers={"Last-Event-ID": str(last_but_one)}) as res:
        resumed = [b for b in "".join(res.iter_text()).split("\n\n") if b.startswith("id:")]
    assert len(resumed) == 1 and json.loads(resumed[0].split("data: ", 1)[1])["type"] == "job_finished"


def test_app_events_sse_all_jobs(api_client, lesson, worker, monkeypatch):
    """Canale live della web app: eventi di tutti i job con lezione e tipo del job, senza
    payload; senza after parte da adesso, con Last-Event-ID riprende da lì."""
    from rt.api.routers import jobs as jobs_router
    monkeypatch.setattr(jobs_router, "SSE_APP_STREAM_SECONDS", 0.05)
    lesson_id, _ = lesson

    def read(**kwargs):
        with api_client.stream("GET", "/api/v1/events", **kwargs) as res:
            assert res.status_code == 200 and res.headers["content-type"].startswith("text/event-stream")
            return "".join(res.iter_text())

    start = read()
    assert start.startswith("retry: 3000\nid: ")
    first_id = int(start.split("\n")[1][len("id: "):])
    assert "event: job" not in start

    job_id = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"type": "run_phase", "phase": "prepare", "mock": True}).json()["job_id"]
    drain(worker)
    blocks = [b for b in read(params={"after": first_id}).split("\n\n") if "event: job" in b]
    events = [json.loads(b.split("data: ", 1)[1]) for b in blocks]
    assert events[0]["type"] == "job_queued" and events[-1]["type"] == "job_finished"
    assert {(e["job_id"], e["job_type"], e["lesson_id"]) for e in events} == {(job_id, "run_phase", lesson_id)}
    assert set(events[0]) == {"id", "job_id", "job_type", "lesson_id", "type"}
    # da adesso: niente eventi vecchi, ma l'id da cui riprendere
    now = read()
    assert "event: job" not in now and f"id: {events[-1]['id']}\n" in now
    # ripresa da Last-Event-ID
    resumed = [b for b in read(headers={"Last-Event-ID": str(events[-2]["id"])}).split("\n\n") if "event: job" in b]
    assert len(resumed) == 1 and json.loads(resumed[0].split("data: ", 1)[1])["type"] == "job_finished"


def test_cancel_queued_job(api_client, lesson):
    lesson_id, _ = lesson
    job_id = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"mock": True}).json()["job_id"]
    assert api_client.post(f"/api/v1/jobs/{job_id}/cancel").json()["state"] == "cancelled"
    assert api_client.get("/api/v1/jobs", params={"state": "cancelled"}).json()[0]["id"] == job_id
    assert api_client.get("/api/v1/jobs/nope").status_code == 404


def test_close_job_waiting_for_review_keeps_issues_for_later(api_client, lesson, worker, monkeypatch):
    """Una pipeline ferma sulle issue della review si chiude senza perdere nulla: il job finisce
    con il messaggio, le issue restano da valutare in Revisione e deciderle non la fa ripartire."""
    monkeypatch.setattr("rt.services.documents_service.DEBOUNCE_SECONDS", 0)
    lesson_id, _ = lesson
    run_id = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs",
                             json={"mock": True, "rename": False, "with_review": True}).json()["job_id"]
    drain(worker)
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/outline/approve").status_code == 200
    drain(worker)
    assert job(api_client, run_id)["decision"]["kind"] == "science_issue"
    pending_before = api_client.get(f"/api/v1/lessons/{lesson_id}/issues").json()["pending"]
    assert pending_before > 0

    res = api_client.post(f"/api/v1/jobs/{run_id}/close")
    assert res.status_code == 200, res.text
    closed = res.json()
    assert closed["state"] == "succeeded" and closed["decision"] is None
    assert closed["result"]["closed"] == {
        "kind": "science_issue", "message": "Chiuso: le segnalazioni restano da valutare nel pannello Verifica"}
    assert closed["result"]["phase_results"]  # il risultato delle fasi fatte resta
    events = api_client.get(f"/api/v1/jobs/{run_id}/events/list").json()
    assert events[-1]["type"] == "job_finished" and events[-1]["payload"]["closed"] is True

    detail = api_client.get(f"/api/v1/lessons/{lesson_id}").json()
    assert detail["pending_issues"] == pending_before
    assert detail["state"] == "in_attesa_revisione_umana"
    assert detail["phases"]["review"] == "VALID" and detail["phases"]["build"] == "VALID"

    # Decidere dalla Revisione non riprende il job chiuso; aggiorna i documenti automaticamente.
    for item in api_client.get(f"/api/v1/lessons/{lesson_id}/issues").json()["items"]:
        api_client.post(f"/api/v1/lessons/{lesson_id}/issues/{item['issue']['id']}/decision",
                        json={"decision": "rejected" if not item["issue"]["type"].startswith("ERR_ASR") else "accepted"})
    assert job(api_client, run_id)["state"] == "succeeded"
    queued = worker.queue.list(lesson_id=lesson[1], state="queued")
    assert len(queued) == 1 and queued[0].type == "documents"
    assert drain(worker) == 1
    assert job(api_client, run_id)["state"] == "succeeded"
    assert api_client.get(f"/api/v1/lessons/{lesson_id}").json()["state"] == "completato"
    from rt.core.lesson_paths import lesson_path
    assert os.path.isfile(lesson_path(lesson[1], "rielaborato.md"))
    assert os.path.isfile(lesson_path(lesson[1], "Errori concettuali.md"))

    # Chiuso una volta, non si chiude di nuovo.
    res = api_client.post(f"/api/v1/jobs/{run_id}/close")
    assert res.status_code == 409 and res.json()["error"]["code"] == "job_not_closable"


def test_close_refuses_jobs_not_waiting(api_client, lesson, rt_db):
    lesson_id, _ = lesson
    job_id = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"mock": True}).json()["job_id"]
    res = api_client.post(f"/api/v1/jobs/{job_id}/close")
    assert res.status_code == 409 and res.json()["error"]["code"] == "job_not_closable"
    assert job(api_client, job_id)["state"] == "queued"
    assert api_client.post("/api/v1/jobs/nope/close").status_code == 404
    # Dati della lezione mancanti (import senza metadati): si decide solo lì, si può solo annullare.
    q = DbJobQueue(rt_db)
    api_client.post(f"/api/v1/jobs/{job_id}/cancel")
    setup = q.enqueue("ingest_audio", None, {})
    q.claim("w")
    q.finish(setup, "w", "waiting_for_decision", decision={"kind": "setup_metadata"})
    assert api_client.post(f"/api/v1/jobs/{setup}/close").status_code == 409


def test_decisions_refused_while_job_runs(api_client, lesson, rt_db):
    lesson_id, lesson_dir = lesson
    q = DbJobQueue(rt_db)
    q.enqueue("run_pipeline", lesson_dir, {})
    assert q.claim("someone") is not None  # ora è running
    res = api_client.post(f"/api/v1/lessons/{lesson_id}/outline/approve")
    assert res.status_code == 409 and res.json()["error"]["code"] == "lesson_busy"
    res = api_client.post(f"/api/v1/lessons/{lesson_id}/issues/x/decision", json={"decision": "accepted"})
    assert res.status_code == 409
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/decisions/undo", json={"issue_id": "x"}).status_code == 409


def test_decision_undo_and_errors(api_client, lesson, worker):
    lesson_id, lesson_dir = lesson
    api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"mock": True, "rename": False, "with_review": True})
    drain(worker)
    api_client.post(f"/api/v1/lessons/{lesson_id}/outline/approve")
    drain(worker)
    items = api_client.get(f"/api/v1/lessons/{lesson_id}/issues").json()["items"]
    concept = next(i["issue"] for i in items if i["issue"]["type"] == "ERR_CONCETTUALE")
    url = f"/api/v1/lessons/{lesson_id}/issues/{concept['id']}/decision"
    assert api_client.post(url, json={"decision": "edited"}).status_code == 409  # testo mancante
    assert api_client.post(url, json={"decision": "rejected"}).status_code == 200
    assert api_client.post(url, json={"decision": "rejected"}).status_code == 409  # già decisa
    undone = api_client.post(f"/api/v1/lessons/{lesson_id}/decisions/undo", json={"issue_id": concept["id"]})
    assert undone.status_code == 200 and undone.json()["decision"] == "rejected"
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/decisions/undo", json={"issue_id": concept["id"]}).status_code == 404
    pending_ids = [i["issue"]["id"] for i in api_client.get(f"/api/v1/lessons/{lesson_id}/issues").json()["items"]]
    assert concept["id"] in pending_ids


def test_outline_revision_job(api_client, lesson, worker):
    _set_outline_mode("timer", seconds=60)
    lesson_id, _ = lesson
    api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"mock": True})
    drain(worker)
    suspended = api_client.post(f"/api/v1/lessons/{lesson_id}/outline/suspend")
    assert suspended.status_code == 200
    previous = api_client.get(f"/api/v1/lessons/{lesson_id}/outline").json()
    assert previous["timer_suspended"] is True
    res = api_client.post(f"/api/v1/lessons/{lesson_id}/outline/revise", json={"feedback": "Dividi in due unità", "mock": True})
    assert res.status_code == 202
    drain(worker)
    done = job(api_client, res.json()["job_id"])
    assert done["state"] == "succeeded", done
    assert done["result"]["outline"]["approved"] is False
    revised = api_client.get(f"/api/v1/lessons/{lesson_id}/outline").json()
    assert revised["timer_suspended"] is False
    assert revised["expires_at"] != previous["expires_at"]


def test_recall_flow(api_client, lesson, worker):
    lesson_id, _ = lesson
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/recall/generate", json={"mock": True}).status_code == 409
    api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"mock": True, "auto_accept": True, "rename": False})
    drain(worker)
    res = api_client.post(f"/api/v1/lessons/{lesson_id}/recall/generate", json={"mock": True})
    assert res.status_code == 202
    drain(worker)
    overview = api_client.get(f"/api/v1/lessons/{lesson_id}/recall").json()
    assert overview["questions"]["quiz"]["pending"] >= 1

    quiz = api_client.post(f"/api/v1/lessons/{lesson_id}/recall/next", params={"qtype": "quiz"}).json()
    assert "correct_index" not in quiz or quiz["correct_index"] is None
    result = api_client.post(f"/api/v1/lessons/{lesson_id}/recall/answer", json={"question_id": quiz["id"], "choice": 0}).json()
    assert result["question"]["status"] == "answered" and isinstance(result["correct"], bool)
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/recall/vote", json={"question_id": quiz["id"], "vote": "up"}).status_code == 200

    open_q = api_client.post(f"/api/v1/lessons/{lesson_id}/recall/next", params={"qtype": "mirata"}).json()
    res = api_client.post(f"/api/v1/lessons/{lesson_id}/recall/answer",
                          json={"question_id": open_q["id"], "answer": "I lipidi sono nel tessuto adiposo", "mock": True})
    assert res.status_code == 202
    drain(worker)
    evaluated = job(api_client, res.json()["job_id"])
    assert evaluated["state"] == "succeeded" and evaluated["result"]["evaluation"]

    skipped = api_client.post(f"/api/v1/lessons/{lesson_id}/recall/next", params={"qtype": "vasta"}).json()
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/recall/skip", json={"question_id": skipped["id"]}).status_code == 200


def test_credential_test_job_mock(api_client, ws, worker):
    res = api_client.post("/api/v1/settings/test-credential", json={"credential": "x", "model": "m", "mock": True})
    assert res.status_code == 202
    drain(worker)
    assert job(api_client, res.json()["job_id"])["result"]["ok"] is True


def test_images_upload_validation(api_client, lesson):
    lesson_id, _ = lesson
    assert api_client.post(f"/api/v1/lessons/{lesson_id}/images").status_code == 422
    res = api_client.post(f"/api/v1/lessons/{lesson_id}/images", files={"files": ("x.exe", b"MZ", "application/octet-stream")})
    assert res.status_code == 415
    res = api_client.post(f"/api/v1/lessons/{lesson_id}/images",
                          files={"files": ("slide.png", b"\x89PNG....", "image/png")},
                          data={"mock": "true"})
    assert res.status_code == 202 and res.json()["type"] == "add_images"


def test_workers_listed(api_client, ws, worker):
    worker.register()
    assert [w["id"] for w in api_client.get("/api/v1/workers").json()] == ["test-worker"]


def test_dismiss_failed_job_and_rejects_other_states(api_client, lesson, worker, rt_db):
    lesson_id, _ = lesson
    # Job riuscito non può essere chiuso come avviso di errore
    ok_id = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"type": "run_phase", "phase": "prepare", "mock": True}).json()["job_id"]
    drain(worker)
    assert api_client.post(f"/api/v1/jobs/{ok_id}/dismiss").status_code == 409

    # Job in coda non può essere chiuso
    queued_id = api_client.post(f"/api/v1/lessons/{lesson_id}/jobs", json={"type": "run_phase", "phase": "prepare", "mock": True}).json()["job_id"]
    assert api_client.post(f"/api/v1/jobs/{queued_id}/dismiss").status_code == 409

    # Job fallito sì: resta nello storico con dismissed=True
    from rt.services.jobs import DbJobQueue
    queue = DbJobQueue(rt_db)
    claimed = queue.claim("test-worker")
    assert claimed and claimed.id == queued_id
    queue.finish(queued_id, "test-worker", "failed", error="Errore di prova")

    res = api_client.post(f"/api/v1/jobs/{queued_id}/dismiss")
    assert res.status_code == 200, res.text
    assert res.json()["dismissed"] is True
    assert job(api_client, queued_id)["dismissed"] is True
    listed = api_client.get(f"/api/v1/jobs", params={"lesson_id": lesson_id}).json()
    assert next(j for j in listed if j["id"] == queued_id)["dismissed"] is True


def test_model_not_configured_returns_409_without_queueing_job(api_client, lesson, monkeypatch):
    from rt.core.config import RTConfig
    from tests.api_support import run_mock_pipeline
    lesson_id, lesson_dir = lesson
    run_mock_pipeline(lesson_dir)
    monkeypatch.setattr("rt.core.config.load_config", lambda *a, **k: RTConfig())
    jobs_before = len(api_client.get("/api/v1/jobs").json())

    for url, kwargs in [
        (f"/api/v1/lessons/{lesson_id}/jobs", {"json": {"type": "run_phase", "phase": "outline"}}),
        (f"/api/v1/lessons/{lesson_id}/recall/generate", {"json": {}}),
        (f"/api/v1/lessons/{lesson_id}/enrichment/analyze", {"json": {}}),
        (f"/api/v1/lessons/{lesson_id}/images", {"files": {"files": ("slide.png", b"\x89PNG....", "image/png")}}),
        (f"/api/v1/lessons/{lesson_id}/chat", {"data": {"text": "ciao"}}),
    ]:
        res = api_client.post(url, **kwargs)
        assert res.status_code == 409, (url, res.text)
        err = res.json()["error"]
        assert err["code"] == "model_not_configured", (url, err)
        assert "Impostazioni" in err["message"] or "servizio di IA" in err["message"], (url, err)

    assert len(api_client.get("/api/v1/jobs").json()) == jobs_before


def test_recent_jobs_load_lesson_references_in_bulk(api_client, ws, rt_db):
    from sqlalchemy import event

    from rt.db.models import Lesson
    from rt.db.session import session_scope
    from rt.services.lesson_service import lesson_id_for_dir

    queue = DbJobQueue(rt_db)
    paths = [make_lesson(ws, f"2026-10-10_BIO_Lezione-{i}") for i in range(3)]
    ids = [lesson_id_for_dir(path) for path in paths]
    queue.enqueue("run_phase", paths[0], {})

    def history(limit):
        statements = []

        def count(conn, cursor, statement, parameters, context, executemany):
            if "FROM lessons" in statement:
                statements.append(statement)

        event.listen(rt_db.engine, "before_cursor_execute", count)
        try:
            response = api_client.get("/api/v1/jobs", params={"limit": limit})
        finally:
            event.remove(rt_db.engine, "before_cursor_execute", count)
        assert response.status_code == 200
        assert len(statements) == 1
        return response.json()

    assert history(1)[0]["lesson_id"] == ids[0]
    with session_scope(rt_db) as session:
        for i, lesson_id in enumerate(ids):
            session.get(Lesson, lesson_id).titolo = f"Titolo aggiornato {i}"
    for i in range(1, 100):
        queue.enqueue("run_phase", paths[i % 3], {})
    listed = history(100)
    assert len(listed) == 100
    assert {(item["lesson_id"], item["lesson_title"]) for item in listed} == {
        (lesson_id, f"Titolo aggiornato {i}") for i, lesson_id in enumerate(ids)
    }


def test_app_events_resolve_lesson_created_during_import(ws, rt_db):
    from rt.api.routers.jobs import _app_events
    from rt.services.lesson_service import lesson_id_for_dir

    queue = DbJobQueue(rt_db)
    job_id = queue.enqueue("ingest_audio", None, {})
    assert queue.claim("import-worker").id == job_id

    def read(after):
        blocks = _app_events(after)
        return blocks[-1][0], [json.loads(block.split("data: ", 1)[1]) for _, block in blocks]

    cursor, initial = read(0)
    assert {item["lesson_id"] for item in initial} == {None}
    path = make_lesson(ws, index=False)
    queue.attach_lesson(job_id, path)
    queue.add_event(job_id, "phase_started")
    _, updated = read(cursor)
    assert len(updated) == 1
    assert updated[0]["lesson_id"] is not None
    assert updated[0]["lesson_id"] == lesson_id_for_dir(path)
