"""V5a: documenti reali, coda condivisa e cambi concorrenti durante il debounce."""
import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from rt.pipeline.anchors import make_anchor
from rt.core.idempotency import PhaseStatus, check_phase_status, compute_source_fingerprint, record_phase_fingerprint
from rt.core.lesson_paths import lesson_path
from rt.core.models import DecisionLedger, ScienceIssue, ScienceSeverity, ScienceType
from rt.core.state import WorkflowState, compute_effective_workflow_state
from rt.pipeline.ledger import write_ledger_file
from rt.pipeline.review import _draft_hashes, save_science_issues
from rt.pipeline.rewrite import load_draft
from rt.services.document_edit_service import save_document_edit
from datetime import datetime, timezone
from rt.services.documents_service import (
    DEBOUNCE_SECONDS,
    DocumentsDeferred,
    flush_pending_documents,
    request_documents,
    run_documents,
)
from rt.services.jobs import DbJobQueue
from rt.services.review_service import record_review_decision, undo_last_decision
from rt.services.worker import Worker
from tests.api_support import isolated_workspace
from tests.test_document_edit import _preview, _synthetic_lesson


@pytest.fixture
def lesson(tmp_path, monkeypatch, rt_db):
    path = _synthetic_lesson(isolated_workspace(tmp_path, monkeypatch))
    draft = load_draft(path)
    issues = [ScienceIssue(id=f"sci_{i:06d}", type=ScienceType.ERR_CONCETTUALE,
        severity=ScienceSeverity.HIGH, unit_id=unit.unit_id, claim=unit.content,
        reason="Testo da correggere", suggested_fix=f"Correzione {unit.unit_id}.",
        anchor=make_anchor(unit.content, 0, len(unit.content)))
        for i, unit in enumerate(draft.units, 1)]
    save_science_issues(issues, path)
    write_ledger_file(DecisionLedger(schema_version="2.0"), path)
    record_phase_fingerprint(path, "review", compute_source_fingerprint(path, "review"), {},
        metadata={"completed_items": [unit.unit_id for unit in draft.units], "unit_hashes": _draft_hashes(path)})
    return path


def decide(lesson, i):
    return record_review_decision(lesson, f"sci_{i:06d}", "accepted", channel="web", validate=True)


def state(lesson):
    return json.loads(Path(lesson_path(lesson, "documents.json")).read_text())


def final(lesson, name="rielaborato.md"):
    return Path(lesson_path(lesson, name)).read_text()


def fast_clock(monkeypatch, lesson):
    clock = SimpleNamespace(now=state(lesson)["changed_at"])
    clock.time = lambda: clock.now
    def advance_to_due():
        clock.now = state(lesson)["changed_at"] + DEBOUNCE_SECONDS + 0.01
    clock.advance_to_due = advance_to_due
    monkeypatch.setattr("rt.services.documents_service.time", clock)
    return clock


def claim_when_due(queue, lesson, clock):
    """Simula l'avanzare del tempo fino alla scadenza di not_before senza dormire."""
    clock.advance_to_due()
    due = datetime.fromtimestamp(clock.now, tz=timezone.utc).replace(tzinfo=None)
    worker = Worker(queue, job_types=["documents"])
    worker.register()
    job = queue.claim(worker.worker_id, ["documents"], now=due)
    if job is None:
        return None
    worker.execute(job)
    return queue.get(job.id)


def test_three_decisions_share_job_and_real_debounce_writes_final_files(lesson, rt_db, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("Una decisione o il documento automatico non rifanno la verifica")
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", forbidden)
    before = _draft_hashes(lesson)
    queue = DbJobQueue(rt_db)
    for i in (1, 2, 3):
        decide(lesson, i)
    assert len(queue.list(lesson_id=lesson, job_type="documents")) == 1
    assert state(lesson)["version"] == 3
    changed_at = state(lesson)["changed_at"]
    assert DEBOUNCE_SECONDS >= 25
    # Prima della scadenza il job non occupa il worker: run_once ritorna subito None.
    started = time.time()
    assert Worker(queue, job_types=["documents"]).run_once() is None
    assert time.time() - started < 1.0
    # Dopo la scadenza di not_before il worker scrive i documenti finali.
    clock = fast_clock(monkeypatch, lesson)
    job = claim_when_due(queue, lesson, clock)
    assert job is not None and job.state == "succeeded"
    assert clock.now >= changed_at + DEBOUNCE_SECONDS
    for uid in ("1.1", "1.2", "2.1"):
        assert f"Correzione {uid}." in final(lesson)
    assert "`accepted`" in final(lesson, "Errori concettuali.md")
    assert check_phase_status(lesson, "build")[0] == PhaseStatus.VALID
    assert check_phase_status(lesson, "review")[0] == PhaseStatus.VALID
    assert _draft_hashes(lesson) == before
    assert compute_effective_workflow_state(lesson) == WorkflowState.COMPLETED


def test_undo_rewrites_files_and_reopens_workflow_without_new_review(lesson, rt_db, monkeypatch):
    for i in (1, 2, 3):
        decide(lesson, i)
    clock = fast_clock(monkeypatch, lesson)
    queue = DbJobQueue(rt_db)
    claim_when_due(queue, lesson, clock)
    undo_last_decision(lesson, "sci_000001")
    claim_when_due(queue, lesson, clock)
    assert "Correzione 1.1." not in final(lesson)
    assert "Testo dell'unità 1.1." in final(lesson)
    assert check_phase_status(lesson, "build")[0] == PhaseStatus.VALID
    assert check_phase_status(lesson, "review")[0] == PhaseStatus.VALID
    assert compute_effective_workflow_state(lesson) == WorkflowState.HUMAN_REVIEW_REQUIRED


def test_saved_editor_changes_update_both_documents_while_lease_is_active(lesson, rt_db, api_client, monkeypatch):
    lesson_id = api_client.get("/api/v1/lessons").json()[0]["id"]
    from rt.services.document_edit_lease import acquire
    lease = acquire(lesson_id)
    changed = save_document_edit(lesson, _preview(lesson).replace("Testo dell'unità 1.1.", "Paragrafo salvato nell'editor."))
    assert changed["changed"]
    assert "Paragrafo salvato nell'editor." in changed["markdown"]
    clock = fast_clock(monkeypatch, lesson)
    queue = DbJobQueue(rt_db)
    job = claim_when_due(queue, lesson, clock)
    assert job is not None and job.state == "succeeded"
    assert "Paragrafo salvato nell'editor." in final(lesson)
    assert Path(lesson_path(lesson, "Errori concettuali.md")).is_file()
    assert check_phase_status(lesson, "build")[0] == PhaseStatus.VALID
    assert lease["token"]
    assert compute_effective_workflow_state(lesson) != WorkflowState.COMPLETED


def test_last_change_restarts_debounce_without_holding_worker_or_lock(lesson, rt_db, monkeypatch):
    decide(lesson, 1)
    clock = fast_clock(monkeypatch, lesson)
    queue = DbJobQueue(rt_db)
    # Prima della scadenza, run_documents solleva DocumentsDeferred senza dormire né tenere lock.
    with pytest.raises(DocumentsDeferred) as exc_info:
        run_documents(lesson)
    assert exc_info.value.not_before >= clock.now + DEBOUNCE_SECONDS
    # Un nuovo cambio sposta in avanti not_before sullo stesso job in coda.
    clock.now += 10
    decide(lesson, 2)
    second_changed = state(lesson)["changed_at"]
    jobs = queue.list(lesson_id=lesson, job_type="documents")
    assert len(jobs) == 1
    assert jobs[0].payload["not_before"] >= second_changed + DEBOUNCE_SECONDS
    # Alla scadenza scrive entrambe le decisioni.
    job = claim_when_due(queue, lesson, clock)
    assert job is not None and job.state == "succeeded"
    assert clock.now >= second_changed + DEBOUNCE_SECONDS
    assert "Correzione 1.1." in final(lesson) and "Correzione 1.2." in final(lesson)
    assert state(lesson)["written_version"] == state(lesson)["version"] == 2
    assert len(DbJobQueue(rt_db).list(lesson_id=lesson, job_type="documents")) == 1


def test_change_between_render_and_job_finish_is_not_lost(lesson, rt_db, monkeypatch):
    decide(lesson, 1)
    clock = fast_clock(monkeypatch, lesson)
    queue = DbJobQueue(rt_db)
    original = queue.finish
    changed = []
    def finish(*args, **kwargs):
        if not changed:
            changed.append(True)
            decide(lesson, 2)
        return original(*args, **kwargs)
    monkeypatch.setattr(queue, "finish", finish)
    claim_when_due(queue, lesson, clock)
    pending = queue.list(lesson_id=lesson, job_type="documents", state=["queued"])
    assert len(pending) == 1
    claim_when_due(queue, lesson, clock)
    assert "Correzione 1.2." in final(lesson)
    assert state(lesson)["written_version"] == 2


def test_running_documents_allow_api_decisions_and_editor_saves(lesson, rt_db, api_client, monkeypatch):
    decide(lesson, 1)
    queue = DbJobQueue(rt_db)
    worker = Worker(queue, job_types=["documents"])
    worker.register()
    due = datetime.fromtimestamp(state(lesson)["changed_at"] + DEBOUNCE_SECONDS + 0.01, tz=timezone.utc).replace(tzinfo=None)
    job = queue.claim(worker.worker_id, ["documents"], now=due)
    assert job is not None
    lesson_id = api_client.get("/api/v1/lessons").json()[0]["id"]
    decided = api_client.post(f"/api/v1/lessons/{lesson_id}/issues/sci_000002/decision", json={"decision": "accepted"})
    assert decided.status_code == 200, decided.text
    lease = api_client.post(f"/api/v1/lessons/{lesson_id}/document/lease", json={})
    assert lease.status_code == 200, lease.text
    markdown = _preview(lesson).replace("Testo dell'unità 2.1.", "Modifica mentre i documenti lavorano.")
    saved = api_client.put(f"/api/v1/lessons/{lesson_id}/document/draft", json={"markdown": markdown, "lease_token": lease.json()["token"]})
    assert saved.status_code == 200, saved.text
    assert len(queue.list(lesson_id=lesson, job_type="documents")) == 1
    # Il cambio appena salvato rimette il job in coda con not_before senza bloccare il worker.
    worker.execute(job)
    requeued = queue.get(job.id)
    assert requeued.state == "queued"
    assert requeued.attempts == 0
    assert requeued.payload["not_before"] >= state(lesson)["changed_at"] + DEBOUNCE_SECONDS
    clock = fast_clock(monkeypatch, lesson)
    done = claim_when_due(queue, lesson, clock)
    assert done.state == "succeeded"
    assert "Modifica mentre i documenti lavorano." in final(lesson)


def test_unchanged_editor_save_does_not_queue_documents(lesson, rt_db):
    assert not save_document_edit(lesson, _preview(lesson))["changed"]
    assert not DbJobQueue(rt_db).list(lesson_id=lesson, job_type="documents")


def test_placed_images_update_final_files_without_manual_build(lesson, rt_db, monkeypatch):
    from rt.pipeline.add_images import save_image_descriptions
    from rt.pipeline.image_placement import save_image_placement
    save_image_descriptions(lesson, {"image-1": {"filename": "assets/images/test.png", "alt_text": "Lipidi"}})
    assert save_image_placement(lesson, {"1": ["image-1"]}, False)
    clock = fast_clock(monkeypatch, lesson)
    job = claim_when_due(DbJobQueue(rt_db), lesson, clock)
    assert job is not None and job.state == "succeeded"
    assert "assets/images/test.png" in final(lesson)
    assert check_phase_status(lesson, "build")[0] == PhaseStatus.VALID


def test_explicit_build_completes_queued_documents_without_second_execution(lesson, rt_db):
    from rt.pipeline.build import run_build
    decide(lesson, 1)
    result = run_build(lesson)
    assert result['lesson_dir'] == lesson
    assert 'Correzione 1.1.' in final(lesson)
    assert state(lesson)['written_version'] == state(lesson)['version']
    queue = DbJobQueue(rt_db)
    assert Worker(queue, job_types=['documents']).run_once() is None
    jobs = queue.list(lesson_id=lesson, job_type='documents')
    assert len(jobs) == 1 and jobs[0].state == 'succeeded'
    assert jobs[0].result['reason'] == 'documents_already_written'


def test_explicit_build_after_automatic_preserves_historical_build_manifest(lesson, rt_db, monkeypatch):
    from rt.pipeline.build import run_build
    from rt.core.manifest import load_manifest
    decide(lesson, 1)
    clock = fast_clock(monkeypatch, lesson)
    queue = DbJobQueue(rt_db)
    claim_when_due(queue, lesson, clock)
    assert load_manifest(lesson).phase_records["build"]["automatic_documents"]
    result = run_build(lesson)
    assert not result["skipped"]
    record = load_manifest(lesson).phase_records["build"]
    assert "automatic_documents" not in record
    assert set(record["artifact_fingerprints"]) == {"rielaborato.md"}
    assert "Correzione 1.1." in final(lesson)
    assert Worker(queue, job_types=["documents"]).run_once() is None


def test_restore_during_running_documents_restarts_debounce_and_writes_restored_text(lesson, rt_db, monkeypatch):
    from rt.services.document_restore_service import restore_pipeline_version
    save_document_edit(lesson, _preview(lesson).replace("Testo dell'unità 1.1.", "Modifica da annullare."))
    clock = fast_clock(monkeypatch, lesson)
    queue = DbJobQueue(rt_db)
    worker = Worker(queue, job_types=["documents"])
    worker.register()
    due = datetime.fromtimestamp(state(lesson)["changed_at"] + DEBOUNCE_SECONDS + 0.01, tz=timezone.utc).replace(tzinfo=None)
    job = queue.claim(worker.worker_id, ["documents"], now=due)
    assert job is not None
    result = restore_pipeline_version(None, lesson)
    assert result["modified_units"] == 1
    restored_at = state(lesson)["changed_at"]
    worker.execute(job)
    assert queue.get(job.id).state == "queued"
    assert queue.get(job.id).payload["not_before"] >= restored_at + DEBOUNCE_SECONDS
    done = claim_when_due(queue, lesson, clock)
    assert done.state == "succeeded"
    assert "Modifica da annullare." not in final(lesson)
    assert "Testo dell'unità 1.1." in final(lesson)
    assert state(lesson)["written_version"] == state(lesson)["version"]
    assert len(queue.list(lesson_id=lesson, job_type="documents")) == 1


def test_three_close_draft_saves_create_one_job_and_export_flushes_immediately(lesson, rt_db, api_client):
    lesson_id = api_client.get("/api/v1/lessons").json()[0]["id"]
    lease = api_client.post(f"/api/v1/lessons/{lesson_id}/document/lease").json()["token"]
    queue = DbJobQueue(rt_db)

    base = _preview(lesson)
    for n in (1, 2, 3):
        updated = base.replace("Testo dell'unità 1.1.", f"Salvataggio bozza {n}.")
        res = api_client.put(
            f"/api/v1/lessons/{lesson_id}/document/draft",
            json={"markdown": updated, "lease_token": lease},
        )
        assert res.status_code == 200, res.text
        assert f"Salvataggio bozza {n}." in res.json()["markdown"]

    docs_jobs = queue.list(lesson_id=lesson, job_type="documents")
    assert len(docs_jobs) == 1
    assert docs_jobs[0].state == "queued"
    # Il worker non prende il job durante la finestra di debounce.
    assert Worker(queue, job_types=["documents"]).run_once() is None

    # L'export chiesto prima che il job giri scrive subito i documenti e restituisce il testo aggiornato.
    exported = api_client.get(f"/api/v1/lessons/{lesson_id}/export", params={"format": "markdown"})
    assert exported.status_code == 200
    assert "Salvataggio bozza 3." in exported.text
    assert "Salvataggio bozza 3." in final(lesson)
    assert state(lesson)["written_version"] == state(lesson)["version"]
    assert queue.get(docs_jobs[0].id).state == "succeeded"


def test_release_lease_flushes_pending_documents(lesson, rt_db, api_client):
    lesson_id = api_client.get("/api/v1/lessons").json()[0]["id"]
    lease = api_client.post(f"/api/v1/lessons/{lesson_id}/document/lease").json()["token"]
    updated = _preview(lesson).replace("Testo dell'unità 1.1.", "Modifica fine sessione.")
    res = api_client.put(
        f"/api/v1/lessons/{lesson_id}/document/draft",
        json={"markdown": updated, "lease_token": lease},
    )
    assert res.status_code == 200
    assert "Modifica fine sessione." not in final(lesson) if Path(lesson_path(lesson, "rielaborato.md")).exists() else True
    rel = api_client.delete(f"/api/v1/lessons/{lesson_id}/document/lease", params={"token": lease})
    assert rel.status_code == 204
    assert "Modifica fine sessione." in final(lesson)
    assert state(lesson)["written_version"] == state(lesson)["version"]


def test_jobs_list_excludes_non_failed_documents_and_includes_failed(lesson, rt_db, api_client):
    queue = DbJobQueue(rt_db)
    ok_id = queue.enqueue("documents", lesson, {})
    queue.claim("w1", ["documents"])
    queue.finish(ok_id, "w1", "succeeded", result={})
    queued_id = queue.enqueue("documents", lesson, {})
    failed_id = queue.enqueue("documents", lesson, {})
    queue.claim("w2", ["documents"])
    # Riusa la coda per forzare lo stato failed sul secondo job
    failed_info = queue.get(failed_id)
    if failed_info.state != "running":
        queue.finish(queued_id, "w2", "cancelled")
        queue.claim("w2", ["documents"])
    queue.finish(failed_id, "w2", "failed", error="Errore di scrittura")

    default_list = api_client.get("/api/v1/jobs").json()
    default_ids = {j["id"] for j in default_list}
    assert ok_id not in default_ids
    assert queued_id not in default_ids
    assert failed_id in default_ids

    all_list = api_client.get("/api/v1/jobs", params={"include_documents": "true"}).json()
    all_ids = {j["id"] for j in all_list}
    assert ok_id in all_ids
    assert failed_id in all_ids
