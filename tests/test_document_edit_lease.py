from datetime import datetime, timedelta, timezone

import pytest

from rt.services.document_edit_lease import assert_editable
from tests.api_support import isolated_workspace, make_lesson


@pytest.fixture
def lesson(api_client, rt_db, tmp_path, monkeypatch):
    root = isolated_workspace(tmp_path, monkeypatch)
    make_lesson(root)
    return api_client.get("/api/v1/lessons").json()[0]["id"]


def test_lease_blocks_second_editor_and_jobs_until_released(api_client, lesson):
    endpoint = f"/api/v1/lessons/{lesson}/document/lease"
    lease = api_client.post(endpoint).json()
    assert len(lease["token"]) > 20
    assert lease["lease_id"] and lease["acquired_at"]
    assert api_client.post(endpoint).status_code == 409
    assert api_client.post(endpoint, params={"token": lease["token"]}).status_code == 200
    blocked = api_client.post(f"/api/v1/lessons/{lesson}/jobs", json={"type": "run_phase", "phase": "prepare"})
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "document_edit_busy"
    assert api_client.delete(endpoint, params={"token": lease["token"]}).status_code == 204
    assert api_client.post(f"/api/v1/lessons/{lesson}/jobs", json={"type": "run_phase", "phase": "prepare"}).status_code == 202


def test_explicit_recovery_identifies_the_replaced_edit_session(api_client, lesson):
    endpoint = f"/api/v1/lessons/{lesson}/document/lease"
    original = api_client.post(endpoint).json()
    recovered = api_client.post(endpoint, params={"recover": True}).json()
    assert recovered["recovered"] is True
    assert recovered["previous_lease_id"] == original["lease_id"]
    assert recovered["previous_acquired_at"] == original["acquired_at"]
    assert recovered["lease_id"] != original["lease_id"]
    assert api_client.post(endpoint, params={"token": original["token"]}).status_code == 409


def test_lease_requires_valid_token_to_save(api_client, lesson):
    endpoint = f"/api/v1/lessons/{lesson}/document/lease"
    token = api_client.post(endpoint).json()["token"]
    markdown = "### 1.1 Argomento\n00:00\nTesto"
    target = f"/api/v1/lessons/{lesson}/document/draft"
    assert api_client.put(target, json={"markdown": markdown}).status_code == 409
    assert api_client.put(target, json={"markdown": markdown, "lease_token": "wrong"}).status_code == 409
    assert_editable(lesson, token)


def test_abandoned_lease_expires_and_stops_blocking_jobs(api_client, lesson, monkeypatch):
    """Una scheda chiusa senza rilasciare il lease non blocca i job per sempre."""
    from rt.services import document_edit_lease
    endpoint = f"/api/v1/lessons/{lesson}/document/lease"
    lease = api_client.post(endpoint).json()
    assert datetime.fromisoformat(lease["expires"]) > datetime.now(timezone.utc)
    later = datetime.now(timezone.utc) + document_edit_lease.LEASE_TTL + timedelta(seconds=1)
    real_active = document_edit_lease._active
    monkeypatch.setattr(document_edit_lease, "_active", lambda value, now=None: real_active(value, later))
    assert api_client.post(f"/api/v1/lessons/{lesson}/jobs", json={"type": "run_phase", "phase": "prepare"}).status_code == 202


def test_renewal_keeps_the_session_alive(api_client, lesson):
    endpoint = f"/api/v1/lessons/{lesson}/document/lease"
    first = api_client.post(endpoint).json()
    renewed = api_client.post(endpoint, params={"token": first["token"]}).json()
    assert renewed["lease_id"] == first["lease_id"] and renewed["acquired_at"] == first["acquired_at"]
    assert renewed["expires"] >= first["expires"] and renewed["recovered"] is False


def test_queue_refuses_jobs_while_document_is_edited(api_client, lesson, rt_db):
    """Anche chi accoda senza passare dall'API (CLI, bot) trova l'errore di dominio del lease."""
    from rt.services.document_edit_lease import DocumentBeingEdited
    from rt.services.jobs import DbJobQueue
    api_client.post(f"/api/v1/lessons/{lesson}/document/lease")
    with pytest.raises(DocumentBeingEdited) as busy:
        DbJobQueue(rt_db).enqueue("run_phase", lesson, {"phase": "prepare"})
    assert busy.value.code == "document_edit_busy" and busy.value.kind == "conflict"


@pytest.mark.parametrize("waiting", ["waiting_for_decision", "waiting_for_provider"])
@pytest.mark.parametrize("end_lease", ["release", "expire"])
def test_resumed_job_waits_for_editor_while_other_lessons_proceed(
    api_client, rt_db, tmp_path, monkeypatch, waiting, end_lease,
):
    from rt.services import document_edit_lease
    from rt.services.jobs import DbJobQueue

    root = isolated_workspace(tmp_path, monkeypatch)
    make_lesson(root)
    other_lesson = make_lesson(root, name="[2026-09-12] BIOCHIMICA - Proteine")
    lesson_id = next(item["id"] for item in api_client.get("/api/v1/lessons").json()
                     if "Proteine" not in item["path"])
    queue = DbJobQueue(rt_db)
    job = queue.enqueue("run_phase", lesson_id)
    assert queue.claim("worker").id == job
    assert queue.finish(job, "worker", waiting)
    lease = document_edit_lease.acquire(lesson_id)
    other_job = queue.enqueue("run_phase", other_lesson)

    resume = queue.resume if waiting == "waiting_for_decision" else queue.resume_after_provider
    assert resume(job).state == "queued"
    assert queue.claim("worker").id == other_job
    assert queue.claim("worker") is None
    assert queue.get(job).attempts == 0
    assert not queue.heartbeat(job, "worker").lease_kept
    renewed = document_edit_lease.acquire(lesson_id, lease["token"])
    assert renewed["lease_id"] == lease["lease_id"]

    now = datetime.fromisoformat(renewed["renewed_at"])
    if end_lease == "release":
        assert document_edit_lease.release(lesson_id, lease["token"])
    else:
        now += timedelta(minutes=15, seconds=1)
    assert queue.claim("worker", now=now).id == job


def test_documents_builds_latest_edit_once_with_a_resumed_phase(api_client, rt_db, tmp_path, monkeypatch):
    from rt.pipeline import build
    from rt.services import document_edit_lease, documents_service
    from rt.services.document_edit_service import save_document_edit
    from rt.services.jobs import DbJobQueue
    from rt.services.lesson_service import ensure_indexed, lesson_id_for_dir
    from tests.test_document_edit import _preview, _synthetic_lesson

    path = _synthetic_lesson(isolated_workspace(tmp_path, monkeypatch))
    ensure_indexed([path])
    lesson_id = lesson_id_for_dir(path)
    queue = DbJobQueue(rt_db)
    phase = queue.enqueue("run_phase", lesson_id)
    assert queue.claim("worker").id == phase
    assert queue.finish(phase, "worker", "waiting_for_provider")
    document_edit_lease.acquire(lesson_id)
    queue.resume_after_provider(phase)

    original = _preview(path)
    first = original.replace("Testo dell'unità 1.1.", "Prima modifica.")
    latest = first.replace("Prima modifica.", "Ultima modifica.")
    save_document_edit(path, first)
    save_document_edit(path, latest)
    due = documents_service._load(path)["due_at"] + 1
    monkeypatch.setattr(documents_service.time, "time", lambda: due)
    written = []
    write = build.write_automatic_documents

    def track_write(lesson_dir):
        written.append(_preview(lesson_dir))
        return write(lesson_dir)

    monkeypatch.setattr(build, "write_automatic_documents", track_write)
    claim_time = datetime.fromtimestamp(due, timezone.utc)
    documents = queue.claim("worker", now=claim_time)
    assert documents.type == "documents"
    documents_service.run_documents(path)
    assert queue.finish(documents.id, "worker", "succeeded")
    assert queue.claim("worker", now=claim_time) is None
    assert written == [latest]
