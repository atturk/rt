"""
tests/test_parallel_jobs.py
RT4-FA1: "Job in parallelo". 'rt web' avvia il worker con worker.concurrency thread (default 2,
1-4, da Impostazioni > Generali). Due job su lezioni diverse girano davvero insieme, due job
sulla stessa lezione no (active_lesson UNIQUE); il database SQLite in WAL regge le scritture
concorrenti di due pipeline complete.
"""
import threading
import time
from datetime import timedelta, timezone

import pytest

from rt.services.jobs import DbJobQueue
from rt.services.worker import JobOutcome, Worker
from rt.services.jobs import JobState
from tests.api_support import isolated_workspace, make_lesson


@pytest.fixture
def ws(tmp_path, monkeypatch, rt_db):
    return isolated_workspace(tmp_path, monkeypatch)


def _run_threads(workers, until, timeout=60.0):
    stop = threading.Event()
    threads = [threading.Thread(target=w.run, kwargs={"stop_event": stop}, daemon=True) for w in workers]
    for t in threads:
        t.start()
    deadline = time.monotonic() + timeout
    while not until() and time.monotonic() < deadline:
        time.sleep(0.05)
    stop.set()
    for t in threads:
        t.join(timeout=10)
    assert until(), "i job non sono finiti in tempo"


def _slow_handler(spans):
    def handler(job, ctx):
        start = time.monotonic()
        time.sleep(0.6)
        spans[job.id] = (start, time.monotonic())
        return JobOutcome(state=JobState.SUCCEEDED)
    return handler


def _overlap(a, b):
    return min(a[1], b[1]) - max(a[0], b[0])


def test_jobs_on_different_lessons_run_together(ws, rt_db):
    first, second = make_lesson(ws, "lezione A"), make_lesson(ws, "lezione B")
    spans = {}
    queue = DbJobQueue(rt_db)
    ids = [queue.enqueue("lento", first), queue.enqueue("lento", second)]
    workers = [Worker(DbJobQueue(rt_db), worker_id=f"w{i}", handlers={"lento": _slow_handler(spans)}, poll_interval=0.05)
               for i in range(2)]
    _run_threads(workers, lambda: all(queue.get(i).state == "succeeded" for i in ids))
    # si sovrappongono: sui runner Windows il secondo job può partire anche mezzo secondo dopo
    assert _overlap(spans[ids[0]], spans[ids[1]]) > 0


def test_jobs_on_same_lesson_never_overlap(ws, rt_db):
    lesson = make_lesson(ws, "lezione A")
    spans = {}
    queue = DbJobQueue(rt_db)
    ids = [queue.enqueue("lento", lesson), queue.enqueue("lento", lesson)]
    workers = [Worker(DbJobQueue(rt_db), worker_id=f"w{i}", handlers={"lento": _slow_handler(spans)}, poll_interval=0.05)
               for i in range(2)]
    _run_threads(workers, lambda: all(queue.get(i).state == "succeeded" for i in ids))
    assert _overlap(spans[ids[0]], spans[ids[1]]) <= 0


def test_busy_recall_job_waits_while_worker_serves_another_lesson(ws, rt_db, monkeypatch):
    from pathlib import Path

    from rt.core.models import RecallBank, RecallQuestion
    from rt.core.process_lock import lesson_work_lock
    from rt.db.models import utcnow
    from rt.pipeline.recall import load_recall_bank, save_recall_bank
    from tests.test_document_edit import _synthetic_lesson

    now = utcnow()
    sleeps = []
    monkeypatch.setattr("rt.services.jobs.utcnow", lambda: now)
    monkeypatch.setattr("rt.services.worker.time.time", lambda: now.replace(tzinfo=timezone.utc).timestamp())
    monkeypatch.setattr("rt.services.worker.time.sleep", sleeps.append)
    queue = DbJobQueue(rt_db)
    worker = Worker(queue, job_types=["recall_comment"], mock=True)
    lesson_a, lesson_b = [_synthetic_lesson(Path(ws) / name) for name in ("A", "B")]
    question = RecallQuestion(id="recall_000001", type="quiz", unit_ids=["1.1"],
                              question_text="Quale risposta è corretta?", options=["A", "B", "C", "D"],
                              correct_index=0, pregenerated_material="Commento iniziale")
    for lesson in (lesson_a, lesson_b):
        save_recall_bank(RecallBank(questions=[question]), lesson)

    with lesson_work_lock(lesson_a):
        refill = queue.enqueue("recall_refill", lesson_a)
        assert queue.claim("generatore", ["recall_refill"]).id == refill
        job_a, job_b = [queue.enqueue("recall_comment", lesson, {"question_id": question.id})
                        for lesson in (lesson_a, lesson_b)]
        assert worker.run_once().state == "queued"
        assert worker.run_once().id == job_b
        assert queue.get(job_b).state == "succeeded"
        assert load_recall_bank(lesson_a).questions == [question]
        assert queue.finish(refill, "generatore", JobState.SUCCEEDED)

    assert sleeps == []
    assert worker.run_once() is None
    now += timedelta(seconds=5)
    assert worker.run_once().state == "succeeded"
    assert queue.get(job_a).attempts == 1
    events = queue.events(job_a)
    assert sum(e.type == "job_requeued" for e in events) == 1
    assert sum(e.type == "job_finished" for e in events) == 1
    for lesson in (lesson_a, lesson_b):
        updated, = load_recall_bank(lesson).questions
        assert updated.question_text == question.question_text
        assert updated.options == question.options
        assert updated.pregenerated_material.startswith(f"Commento rigenerato per {question.id}")


def test_two_mock_pipelines_in_parallel_on_sqlite_wal(ws, rt_db):
    """Due pipeline complete (mock) su due lezioni con due worker in thread: stesso DB SQLite in
    WAL, eventi, lease e checkpoint scritti insieme senza 'database is locked'."""
    from sqlalchemy import text
    with rt_db.engine.connect() as conn:
        assert conn.execute(text("PRAGMA journal_mode")).scalar().lower() == "wal"
    lessons = [make_lesson(ws, "lezione A"), make_lesson(ws, "lezione B")]
    queue = DbJobQueue(rt_db)
    options = {"mock": True, "auto_accept": True, "with_review": True, "rename": False}
    ids = [queue.enqueue("run_pipeline", d, {"inputs": [d], "options": options}) for d in lessons]
    workers = [Worker(DbJobQueue(rt_db), worker_id=f"w{i}", poll_interval=0.05, mock=True) for i in range(2)]
    _run_threads(workers, lambda: all(queue.get(i).state in ("succeeded", "failed") for i in ids), timeout=120)
    jobs = [queue.get(i) for i in ids]
    assert [j.state for j in jobs] == ["succeeded", "succeeded"], [j.error for j in jobs]
    assert {j.worker_id for j in jobs} == {"w0", "w1"}  # uno per worker: sono girati insieme
    for job_id in ids:
        types = [e.type for e in queue.events(job_id)]
        assert types[-1] == "job_finished" and "phase_completed" in types


def test_worker_concurrency_returns_capped_physical_cores_and_loads_config(ws, monkeypatch):
    import rt.api.launcher as launcher
    from rt.api.launcher import worker_concurrency
    from rt.core.config import load_config
    from rt.services.settings_service import general_config_path
    from pathlib import Path
    import yaml
    cfg_file = general_config_path(Path(ws).parent)
    cfg_file.parent.mkdir(parents=True, exist_ok=True)
    cfg_file.write_text(yaml.safe_dump({"worker": {"concurrency": 2}}), encoding="utf-8")
    cfg = load_config(str(Path(ws).parent))
    assert cfg.worker is not None
    monkeypatch.setattr(launcher, "_physical_cores", lambda: 8)
    assert worker_concurrency() == 4
    monkeypatch.setattr(launcher, "_physical_cores", lambda: 2)
    assert worker_concurrency() == 2


def test_rt_worker_concurrency_cli(monkeypatch):
    import argparse
    import rt.api.launcher as launcher
    from rt.cli_jobs import cmd_worker
    called = []

    def fake_run_workers(queue_factory, concurrency, **kwargs):
        called.append(concurrency)

    monkeypatch.setattr(launcher, "_physical_cores", lambda: 8)
    monkeypatch.setattr("rt.services.worker.run_workers", fake_run_workers)
    monkeypatch.setattr("rt.cli_jobs._queue", lambda: None)
    monkeypatch.setattr("rt.cli_jobs.prepare_worker_process", lambda q: None)
    monkeypatch.setattr("rt.services.worker.registered_handlers", lambda: {"prepare": None})
    monkeypatch.setattr("rt.services.jobs.detect_stt_capability", lambda *a, **k: "mock")

    args = argparse.Namespace(concurrency=None, types="prepare", lease=None, poll=1.0, mock=True, stt="none", once=False)
    cmd_worker(args)
    assert called == [4]

    called.clear()
    args_1 = argparse.Namespace(concurrency=1, types="prepare", lease=None, poll=1.0, mock=True, stt="none", once=False)
    cmd_worker(args_1)
    assert called == [1]


def test_local_transcription_slot():
    from rt.core.stt_slot import local_transcription_slot
    from rt.services.context import CancelToken, RunCancelled

    events = []
    wait_messages = []

    def task1():
        with local_transcription_slot():
            events.append("t1_start")
            time.sleep(0.3)
            events.append("t1_end")

    def task2():
        time.sleep(0.05)
        with local_transcription_slot(on_wait=wait_messages.append):
            events.append("t2_start")
            events.append("t2_end")

    t1 = threading.Thread(target=task1)
    t2 = threading.Thread(target=task2)
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    assert events == ["t1_start", "t1_end", "t2_start", "t2_end"]
    assert len(wait_messages) == 1
    assert "In attesa" in wait_messages[0]

    cancel_token = CancelToken()
    cancelled_raised = []
    hold_event = threading.Event()

    def task_occupy():
        with local_transcription_slot():
            hold_event.wait(3.0)

    def task_cancel():
        time.sleep(0.05)
        try:
            with local_transcription_slot(cancel_token=cancel_token):
                pass
        except RunCancelled:
            cancelled_raised.append(True)
        finally:
            hold_event.set()

    to = threading.Thread(target=task_occupy)
    tc = threading.Thread(target=task_cancel)
    to.start()
    tc.start()
    time.sleep(0.15)
    cancel_token.cancel()
    to.join()
    tc.join()
    assert cancelled_raised == [True]


def test_launcher_passes_concurrency_to_worker(ws, monkeypatch):
    import rt.api.launcher as launcher
    started = {}

    class FakePopen:
        pid = 1

        def __init__(self, cmd, **_kwargs):
            started["cmd"] = cmd

        def poll(self):
            return 0

    monkeypatch.setattr(launcher.subprocess, "Popen", FakePopen)
    monkeypatch.setattr(launcher, "worker_concurrency", lambda: 8)
    monkeypatch.setattr(launcher, "_already_running", lambda *a: False)
    monkeypatch.setattr("uvicorn.Server.run", lambda *a, **k: None)
    monkeypatch.setattr("rt.api.server.prepare", lambda **k: True)
    monkeypatch.setattr(launcher, "_open_when_ready", lambda *a: None)
    assert launcher.run_spa(open_browser=False, worker_args=["--mock"], say=lambda m: None) == 0
    assert started["cmd"][-3:] == ["--mock", "--concurrency", "8"]


def test_app_event_stream_closes_when_the_server_is_exiting():
    """Esci con la pagina aperta: lo stream live si chiude da solo invece di farsi cancellare
    da uvicorn allo scadere del timeout (traceback CancelledError in api.log)."""
    import asyncio
    from types import SimpleNamespace
    from rt.api.routers import jobs as jobs_router

    server = SimpleNamespace(should_exit=False)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(uvicorn_server=server)))

    async def collect():
        out = []
        async for block in jobs_router.app_sse_stream(10**12, keepalive=60, poll=0.01, lifetime=30, request=request):
            out.append(block)
            server.should_exit = True
        return out

    blocks = asyncio.run(asyncio.wait_for(collect(), timeout=5))
    assert blocks[0].startswith("retry:")
