"""
tests/test_jobs.py
RT4-D1: coda dei job su database e worker con lease.

- enqueue → worker → succeeded in mock;
- annullamento in coda e durante il rewrite;
- worker morto a metà rewrite: il lease scade, un altro worker riprende il job e le chiamate
  LLM (contatore del mock) sono le stesse di una run senza interruzioni;
- un solo job mutante per lezione (vincolo UNIQUE nel DB + lock della lezione);
- comandi 'rt worker' e 'rt jobs'.
"""
import os
import shutil
from datetime import timedelta, timezone

import pytest
from sqlalchemy.exc import IntegrityError

from rt.core.process_lock import lesson_work_lock
from rt.db.models import Job, utcnow
from rt.db.session import session_scope
from rt.services.context import RunContext
from rt.services.events import PhaseProgress
from rt.services.job_handlers import RUN_PIPELINE, run_pipeline_job
from rt.services.jobs import DbJobQueue, JobState
from rt.services.worker import JobOutcome, Worker
from tests.golden_support import INFO_YAML, LESSON_NAME, TRANSCRIPT_MD

MOCK_OPTIONS = {"mock": True, "auto_accept": True, "with_review": True, "rename": False, "channel": "terminal"}


def make_lesson(root, name=LESSON_NAME):
    lesson_dir = os.path.join(str(root), name)
    os.makedirs(lesson_dir)
    with open(os.path.join(lesson_dir, "info.yaml"), "w", encoding="utf-8") as f:
        f.write(INFO_YAML)
    with open(os.path.join(lesson_dir, "trascritto grezzo.md"), "w", encoding="utf-8") as f:
        f.write(TRANSCRIPT_MD)
    return lesson_dir


@pytest.fixture
def queue(rt_db, tmp_path, monkeypatch):
    # config vuota nella cwd: niente lessons_root o route della macchina di sviluppo
    (tmp_path / "config").mkdir()
    monkeypatch.chdir(tmp_path)
    return DbJobQueue(rt_db)


def three_unit_outline():
    """Outline mock con tre unità (il mock standard ne produce una): serve un rewrite che si
    possa interrompere a metà."""
    from rt.core.models import Outline, OutlineMacro, OutlineUnit
    units = [OutlineUnit(id=f"1.{i}", title=f"Unità {i}", start_segment_id=f"seg_{2 * i - 1:06d}",
                         end_segment_id=f"seg_{2 * i:06d}", key_concepts=["Concetto"]) for i in (1, 2, 3)]
    return Outline(schema_version="1.0", lesson_title="Lezione Accademica Rielaborata",
                   macro_sections=[OutlineMacro(id="1", title="Lipidi", units=units)])


@pytest.fixture
def mock_calls(monkeypatch):
    """Contatore delle chiamate LLM del mock deterministico (con outline a tre unità)."""
    from rt.llm.client import LLMClient
    original = LLMClient._generate_mock_response
    calls = []

    def counting(self, job_name, prompt, response_model):
        calls.append(job_name)
        if response_model.__name__ == "Outline":
            return three_unit_outline()
        return original(self, job_name, prompt, response_model)

    monkeypatch.setattr(LLMClient, "_generate_mock_response", counting)
    return calls


def _payload(lesson_dir, **overrides):
    return {"inputs": [lesson_dir], "options": dict(MOCK_OPTIONS, **overrides)}


def _worker(queue, **kwargs):
    kwargs.setdefault("poll_interval", 0)
    kwargs.setdefault("on_message", lambda msg: None)
    return Worker(queue, **kwargs)


def test_enqueue_worker_succeeded_in_mock(queue, tmp_path):
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir), created_by="test")
    assert queue.get(job_id).state == "queued"

    job = _worker(queue).run_once()
    assert job.id == job_id
    assert job.state == "succeeded", job.error
    assert job.result["status"] == "completed"
    assert job.attempts == 1 and job.finished_at is not None
    assert os.path.isfile(os.path.join(lesson_dir, "[2026-09-05] BIOCHIMICA - Lezione Accademica Rielaborata.md"))
    types = [e.type for e in queue.events(job_id)]
    assert types[0] == "job_queued" and types[1] == "job_started" and types[-1] == "job_finished"
    assert {"phase_started", "phase_progress", "phase_completed"} <= set(types)
    assert queue.get(job_id).progress["phase"] == "build"
    # la coda è vuota
    assert _worker(queue).run_once() is None


def test_pipeline_waits_for_outline_decision(queue, tmp_path):
    with open(os.path.join("config", "general.yaml"), "w", encoding="utf-8") as f:
        f.write("ui:\n  outline_mode: manual\n")
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir, auto_accept=False))
    job = _worker(queue).run_once()
    assert job.state == "waiting_for_decision"
    assert job.decision["kind"] == "outline_approval"
    assert job.finished_at is None
    with session_scope(queue.db) as s:
        assert s.get(Job, job_id).active_lesson is None  # la lezione è libera mentre si aspetta


def test_cancel_queued_job(queue, tmp_path):
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    assert queue.cancel(job_id).state == "cancelled"
    assert _worker(queue).run_once() is None


def test_cancel_during_rewrite(queue, tmp_path, monkeypatch, mock_calls):
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    from rt.services import worker as worker_mod
    original_emit = worker_mod.JobEventReporter.emit

    def emit(self, event):
        original_emit(self, event)
        if isinstance(event, PhaseProgress) and event.phase == "rewrite":
            if event.current == 1:
                queue.cancel(job_id)  # come farebbero 'rt jobs cancel' o l'API

    monkeypatch.setattr(worker_mod.JobEventReporter, "emit", emit)
    job = _worker(queue).run_once()
    assert job.state == "cancelled"
    # richiesta durante l'unità 1: il worker la vede all'evento di fine unità 1 e si ferma prima
    # della 2 (l'unità in corso non si interrompe a metà: resta nel checkpoint)
    assert mock_calls.count("rewrite") == 1 and "review" not in mock_calls
    assert "build" not in {e.payload.get("phase") for e in queue.events(job_id)}
    with session_scope(queue.db) as s:
        assert s.get(Job, job_id).active_lesson is None


def test_cancel_requested_before_decision_ends_cancelled(queue):
    # annullato mentre gira, dopo l'ultimo punto di controllo: il job non resta fermo
    # su una decisione che nessuno prenderà
    job_id = queue.enqueue("slow", None, {})

    def handler(job, ctx):
        queue.cancel(job_id)
        return JobOutcome(state=JobState.WAITING_FOR_DECISION, decision={"kind": "outline_approval"})

    _worker(queue, handlers={"slow": handler}).run_once()
    job = queue.get(job_id)
    assert job.state == "cancelled" and job.decision is None and job.finished_at is not None


class _WorkerKilled(BaseException):
    """Simula la morte del processo worker (kill -9): nessuna pulizia, il job resta 'running'."""


def test_killed_worker_job_resumes_without_duplicate_llm_calls(queue, tmp_path, mock_calls):
    # run di riferimento senza interruzioni, su una copia identica della lezione
    reference = make_lesson(tmp_path / "riferimento")
    ref_id = queue.enqueue(RUN_PIPELINE, reference, _payload(reference))
    assert _worker(queue).run_once().state == "succeeded"
    expected_calls = len(mock_calls)
    rewrite_calls = mock_calls.count("rewrite")
    assert rewrite_calls == 3
    assert queue.get(ref_id).attempts == 1
    mock_calls.clear()

    # il primo worker prende il job e muore durante il rewrite (dopo la prima unità)
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    claimed = queue.claim("worker-morto", [RUN_PIPELINE], lease_seconds=30)
    assert claimed.id == job_id

    class DyingReporter:
        def emit(self, event):
            if isinstance(event, PhaseProgress) and event.phase == "rewrite" and event.current == 2:
                raise _WorkerKilled()

    with pytest.raises(_WorkerKilled):
        run_pipeline_job(claimed, RunContext(lesson_dir=lesson_dir, reporter=DyingReporter()))
    calls_before_crash = len(mock_calls)
    assert mock_calls.count("rewrite") == 1
    assert queue.get(job_id).state == "running"

    # finché il lease è valido nessuno lo tocca
    assert _worker(queue).run_once() is None
    # lease scaduto: il job torna in coda e un nuovo worker lo completa dai checkpoint
    assert queue.requeue_expired(now=utcnow() + timedelta(seconds=31)) == [job_id]
    job = _worker(queue).run_once()
    assert job.state == "succeeded", job.error
    assert job.attempts == 2
    assert len(mock_calls) == expected_calls, (calls_before_crash, mock_calls)
    assert mock_calls.count("rewrite") == rewrite_calls
    requeued = [e for e in queue.events(job_id) if e.type == "job_requeued"]
    assert requeued and requeued[0].payload["worker_id"] == "worker-morto"


def test_expired_job_fails_after_max_attempts(queue, tmp_path):
    job_id = queue.enqueue("noop", None, {}, max_attempts=2)
    future = utcnow() + timedelta(hours=1)
    for attempt in (1, 2):
        assert queue.claim(f"w{attempt}", ["noop"], lease_seconds=1).attempts == attempt
        queue.requeue_expired(now=future + timedelta(minutes=attempt))
    job = queue.get(job_id)
    assert job.state == "failed" and "interrotto 2 volte" in job.error


def test_one_running_job_per_lesson(queue, tmp_path):
    lesson_a = make_lesson(tmp_path / "a")
    lesson_b = make_lesson(tmp_path / "b")
    first = queue.enqueue("noop", lesson_a, {})
    second = queue.enqueue("noop", lesson_a, {})
    other = queue.enqueue("noop", lesson_b, {})
    assert queue.claim("w1", ["noop"]).id == first
    # il secondo job della stessa lezione aspetta; quello dell'altra lezione parte
    assert queue.claim("w2", ["noop"]).id == other
    assert queue.claim("w3", ["noop"]) is None
    assert queue.finish(first, "w1", JobState.SUCCEEDED)
    assert queue.claim("w3", ["noop"]).id == second


def test_database_rejects_two_running_jobs_on_same_lesson(queue, tmp_path):
    lesson_dir = make_lesson(tmp_path / "a")
    ids = [queue.enqueue("noop", lesson_dir, {}) for _ in range(2)]
    with session_scope(queue.db) as s:
        s.get(Job, ids[0]).active_lesson = s.get(Job, ids[0]).lesson_path
    with pytest.raises(IntegrityError):
        with session_scope(queue.db) as s:
            s.get(Job, ids[1]).active_lesson = s.get(Job, ids[1]).lesson_path


def test_worker_releases_job_when_lesson_is_busy(queue, tmp_path, monkeypatch):
    now = utcnow()
    monkeypatch.setattr("rt.services.jobs.utcnow", lambda: now)
    monkeypatch.setattr("rt.services.worker.time.time", lambda: now.replace(tzinfo=timezone.utc).timestamp())
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    with lesson_work_lock(lesson_dir):  # come un 'rt run' in processo sulla stessa lezione
        _worker(queue).run_once()
    job = queue.get(job_id)
    assert job.state == "queued" and job.attempts == 0
    assert any(e.type == "job_requeued" and e.payload["reason"] == "lesson_busy" for e in queue.events(job_id))
    assert _worker(queue).run_once() is None
    now += timedelta(seconds=5)
    assert _worker(queue).run_once().state == "succeeded"


def test_lost_lease_does_not_publish_progress_or_attach_lesson(queue, tmp_path):
    job_id = queue.enqueue("slow")

    def handler(job, ctx):
        queue.requeue_expired(now=utcnow() + timedelta(hours=1))
        assert queue.claim("altro", ["slow"]).id == job_id
        queue.add_event(job_id, "phase_started", progress={"phase": "prepare"})
        ctx.progress("setup", message="Lezione creata", lesson_dir=str(tmp_path))
        return JobOutcome(state=JobState.SUCCEEDED)

    _worker(queue, handlers={"slow": handler}, lease_seconds=60).run_once()
    job = queue.get(job_id)
    assert job.lesson_path is None
    assert job.progress == {"phase": "prepare"}
    assert queue.events(job_id)[-1].type == "phase_started"


def test_lost_lease_does_not_record_result(queue, monkeypatch):
    job_id = queue.enqueue("slow", None, {})
    notifications = []
    monkeypatch.setattr("rt.services.worker._notify_job_outcome", lambda *args: notifications.append(args))

    def handler(job, ctx):
        # un altro worker ha ripreso il job (lease scaduto) mentre questo lavorava
        queue.requeue_expired(now=utcnow() + timedelta(hours=1))
        queue.claim("altro", ["slow"])
        ctx.check_cancelled()
        return JobOutcome(state=JobState.SUCCEEDED, result={"x": 1})

    worker = _worker(queue, handlers={"slow": handler}, lease_seconds=60)
    worker.run_once()
    job = queue.get(job_id)
    assert job.state == "running" and job.worker_id == "altro" and job.result is None
    assert notifications == []


@pytest.mark.parametrize("intervening_claim", [None, "stranger", "same_job", "other_job", "shared_job"])
def test_expired_lease_can_only_be_recovered_by_owner_on_free_lesson(
    queue, tmp_path, monkeypatch, intervening_claim,
):
    now = utcnow()
    monkeypatch.setattr("rt.services.jobs.utcnow", lambda: now)
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue("slow", lesson_dir)
    assert queue.claim("A", ["slow"], lease_seconds=10).id == job_id
    now += timedelta(seconds=11)
    assert queue.requeue_expired() == [job_id]
    queue.add_event(job_id, "phase_progress")

    if intervening_claim == "same_job":
        assert queue.claim("B", ["slow"]).id == job_id
        assert queue.release(job_id, "B", reason="lesson_busy")
        assert not queue.heartbeat(job_id, "B").lease_kept
    elif intervening_claim in ("other_job", "shared_job"):
        job_type = "recall_refill" if intervening_claim == "shared_job" else "other"
        other_id = queue.enqueue(job_type, lesson_dir)
        assert queue.claim("B", [job_type]).id == other_id

    worker_id = "estraneo" if intervening_claim == "stranger" else "A"
    assert queue.heartbeat(job_id, worker_id).lease_kept is (intervening_claim is None)
    job = queue.get(job_id)
    if intervening_claim is None:
        assert (job.state, job.worker_id, job.attempts) == ("running", "A", 1)
        assert queue.events(job_id)[-1].type == "job_resumed_by_owner"
    else:
        assert (job.state, job.worker_id) == ("queued", None)


def test_heartbeat_stops_job_and_does_not_reacquire_lost_lease(queue, monkeypatch):
    from rt.services.context import CancelToken, RunCancelled
    from rt.services.worker import _Heartbeat

    now = utcnow()
    monkeypatch.setattr("rt.services.jobs.utcnow", lambda: now)
    job_id = queue.enqueue("slow")
    assert queue.claim("A", ["slow"], lease_seconds=10).id == job_id
    now += timedelta(seconds=11)
    assert queue.claim("B", ["slow"], lease_seconds=10).id == job_id
    token = CancelToken()
    heartbeat = _Heartbeat(queue, job_id, "A", 10, token)

    def fail_worker_update(*args):
        raise RuntimeError("Scrittura presenza worker non riuscita")

    monkeypatch.setattr(queue, "beat_worker", fail_worker_update)
    heartbeat.beat()
    assert heartbeat.lease_lost
    with pytest.raises(RunCancelled):
        token.raise_if_cancelled()

    assert queue.release(job_id, "B", reason="lesson_busy")
    monkeypatch.setattr(queue, "heartbeat", lambda *args: pytest.fail("Rinnovo dopo la perdita del lease"))
    heartbeat.beat()
    assert queue.get(job_id).state == "queued"


@pytest.mark.parametrize("progress_first", [False, True])
def test_owner_resumes_its_job_after_sleep_if_nobody_took_it(queue, progress_first):
    """Mac in stop: il lease scade e il job torna in coda; al risveglio chi lo eseguiva lo
    riprende e registra il risultato una volta sola (niente seconda esecuzione)."""
    job_id = queue.enqueue("slow", None, {})

    def handler(job, ctx):
        queue.requeue_expired(now=utcnow() + timedelta(hours=1))
        if progress_first:
            ctx.progress("prepare", message="Ripresa")
            assert queue.get(job.id).progress["message"] == "Ripresa"
        else:
            assert queue.heartbeat(job.id, worker.worker_id).lease_kept
        ctx.check_cancelled()
        return JobOutcome(state=JobState.SUCCEEDED, result={"x": 1})

    worker = _worker(queue, handlers={"slow": handler}, lease_seconds=60)
    worker.run_once()
    job = queue.get(job_id)
    assert job.state == "succeeded" and job.result == {"x": 1} and job.attempts == 1
    assert queue.claim("altro", ["slow"]) is None


def test_unknown_job_type_fails(queue):
    job_id = queue.enqueue("sconosciuto", None, {})
    worker = _worker(queue, handlers={"x": lambda j, c: None}, job_types=["sconosciuto"])
    assert worker.run_once().state == "failed"
    assert "sconosciuto" in queue.get(job_id).error


def test_handler_exception_marks_failed_with_sanitized_error(queue):
    def boom(job, ctx):
        raise ValueError("chiave sk-segretissima non valida")

    job_id = queue.enqueue("boom", None, {})
    _worker(queue, handlers={"boom": boom}).run_once()
    job = queue.get(job_id)
    assert job.state == "failed" and job.error.startswith("ValueError")


def test_live_workers_registry(queue):
    worker = _worker(queue, handlers={"noop": lambda j, c: JobOutcome(state=JobState.SUCCEEDED)})
    assert queue.live_workers() == []
    worker.register()
    assert [w["id"] for w in queue.live_workers("noop")] == [worker.worker_id]
    assert queue.live_workers("altro") == []
    queue.stop_worker(worker.worker_id)
    assert queue.live_workers() == []


def test_stream_events_until_finished(queue):
    job_id = queue.enqueue("noop", None, {})
    _worker(queue, handlers={"noop": lambda j, c: JobOutcome(state=JobState.SUCCEEDED)}).run_once()
    events = list(queue.stream_events(job_id, poll_interval=0.01, timeout=5))
    assert [e.type for e in events] == ["job_queued", "job_started", "job_finished"]
    assert list(queue.stream_events(job_id, after_id=events[-1].id, timeout=1)) == []


def test_cli_worker_once_and_jobs(queue, tmp_path, capsys):
    from rt.cli import main
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    main(["jobs"])
    out = capsys.readouterr().out
    assert job_id[:12] in out and "queued" in out and "Worker attivi: 0" in out
    main(["worker", "--once"])
    assert "succeeded" in capsys.readouterr().out
    main(["jobs", "show", job_id[:8]])
    assert "job_finished" in capsys.readouterr().out
    main(["worker", "--once"])
    assert "Nessun job in coda" in capsys.readouterr().out
    other = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    main(["jobs", "cancel", other])
    assert queue.get(other).state == "cancelled"


def test_cli_jobs_close_like_the_api(queue, tmp_path, capsys):
    """'rt jobs close' ⇔ POST /jobs/{id}/close: il job in attesa delle issue finisce, quello
    in coda no (stesso messaggio di rifiuto)."""
    from rt.cli import main
    lesson_dir = make_lesson(tmp_path / "lezioni")
    waiting = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    queue.claim("w")
    queue.finish(waiting, "w", JobState.WAITING_FOR_DECISION, result={"status": "waiting_for_decision"},
                 decision={"kind": "science_issue", "payload": {}})
    main(["jobs", "close", waiting[:10]])
    assert "le segnalazioni restano da valutare nel pannello Verifica" in capsys.readouterr().out
    job = queue.get(waiting)
    assert job.state == "succeeded" and job.result["closed"]["kind"] == "science_issue"
    assert job.result["status"] == "waiting_for_decision"

    queued = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    with pytest.raises(SystemExit):
        main(["jobs", "close", queued])
    assert "Si può chiudere solo un job in attesa" in capsys.readouterr().err
    assert queue.get(queued).state == "queued"


def test_stopped_worker_puts_job_back_in_queue(queue):
    def interrupted(job, ctx):
        raise KeyboardInterrupt  # Ctrl+C o SIGTERM su 'rt worker'

    job_id = queue.enqueue("lungo", None, {})
    with pytest.raises(KeyboardInterrupt):
        _worker(queue, handlers={"lungo": interrupted}).run_once()
    job = queue.get(job_id)
    assert job.state == "queued" and job.attempts == 0 and job.worker_id is None


def test_audio_job_points_to_the_lesson_as_soon_as_setup_creates_it(queue, tmp_path):
    """4.2: la web app apre la pagina della lezione mentre la pipeline continua: il job partito
    dall'audio indica la lezione prima della trascrizione."""
    from rt.db.repositories import normalize_lesson_path
    from rt.services.events import PhaseCompleted
    from rt.services.worker import JobEventReporter
    job_id = queue.enqueue(RUN_PIPELINE, None, {"inputs": ["lezione.wav"], "options": {}})
    queue.claim("w1")
    lesson_dir = make_lesson(tmp_path / "lessons")
    reporter = JobEventReporter(queue, job_id)
    reporter.emit(PhaseCompleted(phase="prepare", result={"lesson_dir": "/altrove"}))
    assert queue.get(job_id).lesson_path is None  # solo il setup crea la lezione
    reporter.emit(PhaseProgress(phase="setup", message="Lezione creata", lesson_dir=lesson_dir))
    info = queue.get(job_id)
    assert info.lesson_path == normalize_lesson_path(lesson_dir)
    assert queue.list(state=JobState.RUNNING.value, lesson_id=lesson_dir)[0].id == job_id
    with session_scope(queue.db) as s:
        assert s.get(Job, job_id).active_lesson == normalize_lesson_path(lesson_dir)  # lezione occupata
    reporter.emit(PhaseCompleted(phase="setup", result={"lesson_dir": lesson_dir}))
    reporter.emit(PhaseCompleted(phase="setup", result={"lesson_dir": "/altrove"}))
    assert queue.get(job_id).lesson_path == normalize_lesson_path(lesson_dir)  # non si sposta più


def test_recall_evaluate_not_blocked_by_running_recall_refill(queue, tmp_path):
    """Con recall_refill RUNNING sulla lezione, claim prende subito recall_evaluate sulla stessa
    lezione, mentre una rielaborazione (run_pipeline / rewrite_unit) resta bloccata."""
    lesson_dir = make_lesson(tmp_path / "lezioni")
    refill_id = queue.enqueue("recall_refill", lesson_dir, {"qtype": "mirata", "mock": True})
    eval_id = queue.enqueue("recall_evaluate", lesson_dir, {"question_id": "q1", "answer": "ok"})
    rewrite_id = queue.enqueue("rewrite_unit", lesson_dir, {"unit_id": "1.1"})

    refill_job = queue.claim("w-refill", ["recall_refill"])
    assert refill_job is not None and refill_job.id == refill_id
    with session_scope(queue.db) as s:
        assert s.get(Job, refill_id).active_lesson is None

    # Una rielaborazione della stessa lezione resta bloccata finché refill gira
    assert queue.claim("w-rewrite", ["rewrite_unit"]) is None

    # La valutazione della stessa lezione viene presa subito, e anche comment/regenerate
    eval_job = queue.claim("w-eval", ["recall_evaluate"])
    assert eval_job is not None and eval_job.id == eval_id
    with session_scope(queue.db) as s:
        assert s.get(Job, eval_id).active_lesson is None

    # Scadenza / rilascio / completamento funzionano con active_lesson=None
    assert queue.release(eval_id, "w-eval", "test_release")
    eval_job2 = queue.claim("w-eval2", ["recall_evaluate"])
    assert eval_job2 is not None and eval_job2.id == eval_id
    assert queue.requeue_expired(now=utcnow() + timedelta(hours=1)) == [refill_id, eval_id]
    assert queue.claim("w-rewrite", ["rewrite_unit"]).id == rewrite_id


def test_worker_idle_backoff_and_reset_on_job(queue, monkeypatch):
    from rt.services import worker as worker_mod

    assert worker_mod.idle_poll_interval(1.0, 0.0) == 1.0
    assert worker_mod.idle_poll_interval(1.0, 30.0) == 2.0
    assert worker_mod.idle_poll_interval(1.0, 61.0) == 5.0

    clock = {"now": 100.0}
    waits = []
    monkeypatch.setattr(worker_mod.time, "monotonic", lambda: clock["now"])

    class FakeStop:
        def __init__(self):
            self.stopped = False

        def is_set(self):
            return self.stopped

        def wait(self, seconds):
            waits.append(seconds)
            if len(waits) == 1:
                clock["now"] += 35.0
            elif len(waits) == 2:
                clock["now"] += 30.0
            elif len(waits) == 3:
                queue.enqueue("noop", None, {})
            elif len(waits) == 4:
                self.stopped = True
            return self.stopped

    w = _worker(queue, handlers={"noop": lambda j, c: JobOutcome(state=JobState.SUCCEEDED)})
    w.poll_interval = 1.0
    stop_event = FakeStop()
    done = w.run(stop_event=stop_event)
    assert done == 1
    # 1 -> 2 -> 5 a coda vuota, poi torna a 1 dopo aver eseguito il job
    assert waits == [1.0, 2.0, 5.0, 1.0]


@pytest.mark.parametrize("needs_stt", [False, True])
def test_claim_pages_past_200_delayed_jobs_at_same_timestamp(queue, tmp_path, monkeypatch, needs_stt):
    from types import SimpleNamespace

    from sqlalchemy import event

    now = utcnow()
    available_at = now + timedelta(minutes=1)
    ids = iter(f"{i:032x}" for i in range(201))
    monkeypatch.setattr("rt.services.jobs._enqueue_time", lambda: now)
    monkeypatch.setattr("rt.services.jobs.uuid", SimpleNamespace(uuid4=lambda: SimpleNamespace(hex=next(ids))))
    delayed_path = str(tmp_path / "importazioni")
    ready_path = str(tmp_path / "pronta")
    audio = tmp_path / "lezione.wav"
    audio.touch()
    job_type = "ingest_audio" if needs_stt else "run_phase"
    payload = {"not_before": available_at.replace(tzinfo=timezone.utc).timestamp(), "inputs": [str(audio)]}
    first = [queue.enqueue(job_type, delayed_path, payload) for _ in range(200)]
    ready = queue.enqueue("run_phase", ready_path, {})
    pages = []

    def record(conn, cursor, statement, parameters, context, executemany):
        if "ORDER BY jobs.created_at, jobs.id" in statement:
            pages.append((statement, parameters))

    event.listen(queue.db.engine, "before_cursor_execute", record)
    try:
        claim_at = available_at if needs_stt else now
        assert queue.claim("worker", now=claim_at, can_transcribe=not needs_stt).id == ready
    finally:
        event.remove(queue.db.engine, "before_cursor_execute", record)
    assert len(pages) == 2
    assert all("LIMIT" in statement and parameters[-2:] == (200, 0) for statement, parameters in pages)

    if needs_stt:
        assert queue.claim("worker", now=available_at, can_transcribe=False) is None
    assert queue.claim("worker", now=available_at, can_transcribe=True).id == first[0]
