"""
tests/test_job_pipeline.py
RT4-D2: pipeline come job, pause per le decisioni e ripresa automatica.

- run completo in coda: pausa sull'outline, approvazione, ripresa, pausa sulle issue,
  decisioni, ripresa, build;
- job run_phase, ingest_audio (metadati mancanti → attesa → ripresa), recall_generate;
- ingest_audio fuori da macOS fallisce con un messaggio chiaro;
- 'rt run --queue' segue il job dagli eventi;
- senza worker, Telegram e i servizi eseguono in processo come prima.
"""
import os
import shutil
import threading

import pytest

from rt.services import outline_service
from rt.services.job_handlers import (
    INGEST_AUDIO, RECALL_GENERATE, RUN_PHASE, RUN_PIPELINE, pipeline_payload,
)
from rt.services.jobs import has_live_worker
from rt.services.pipeline_service import PipelineOptions
from rt.services.review_service import is_review_complete, list_pending_issues, record_review_decision
from rt.services.worker import Worker
from tests.golden_support import AUDIO_FIXTURE, AUDIO_LESSON_NAME
from tests.test_jobs import MOCK_OPTIONS, _payload, _worker, make_lesson, queue  # noqa: F401


def _write_outline_mode(mode: str = "manual"):
    with open(os.path.join("config", "general.yaml"), "w", encoding="utf-8") as f:
        f.write(f"ui:\n  outline_mode: {mode}\n")


def test_queued_run_pauses_for_outline_and_issues_then_builds(queue, tmp_path):
    _write_outline_mode("manual")
    lesson_dir = make_lesson(tmp_path / "lezioni")
    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir, auto_accept=False))
    worker = _worker(queue)

    job = worker.run_once()
    assert job.state == "waiting_for_decision" and job.decision["kind"] == "outline_approval"
    assert worker.run_once() is None  # nulla da fare finché non si decide

    # l'approvazione (da CLI, Telegram o API) rimette il job in coda da sola
    outline_service.approve_outline(lesson_dir, actor="user", channel="api")
    assert queue.get(job_id).state == "queued"

    job = worker.run_once()
    assert job.state == "waiting_for_decision" and job.decision["kind"] == "science_issue"
    pending = list_pending_issues(lesson_dir, with_context=False)
    assert pending
    for i, item in enumerate(pending):
        record_review_decision(lesson_dir, item["issue"]["id"], "rejected", channel="api")
        # il job riparte solo con l'ultima decisione
        assert queue.get(job_id).state == ("queued" if i == len(pending) - 1 else "waiting_for_decision")
    assert is_review_complete(lesson_dir)

    job = worker.run_once()
    assert job.state == "succeeded", job.error
    assert job.result["status"] == "completed"
    assert os.path.isfile(os.path.join(lesson_dir, "[2026-09-05] BIOCHIMICA - Lezione Accademica Rielaborata.md"))
    types = [e.type for e in queue.events(job_id)]
    assert types.count("job_waiting") == 2 and types.count("job_resumed") == 2
    assert types.count("decision_required") == 2


def test_run_phase_jobs(queue, tmp_path):
    lesson_dir = make_lesson(tmp_path / "lezioni")
    for phase in ("prepare", "outline"):
        job_id = queue.enqueue(RUN_PHASE, lesson_dir, {"phase": phase, "options": {"mock": True}})
        job = _worker(queue).run_once()
        assert job.state == "succeeded", job.error
        assert phase in job.result["phase_results"]
    assert os.path.isfile(os.path.join(lesson_dir, "_state", "outline.json"))
    bad = queue.enqueue(RUN_PHASE, lesson_dir, {"phase": "invalido", "options": {"mock": True}})
    _worker(queue).run_once()
    assert "Fase sconosciuta" in queue.get(bad).error


def test_ingest_audio_waits_for_metadata_then_resumes(queue, tmp_path):
    shutil.copy(AUDIO_FIXTURE, tmp_path / "demo_lecture.wav")
    out_dir = str(tmp_path / "out")
    opts = {"mock": True, "dest_dir": out_dir, "rename": False}
    job_id = queue.enqueue(INGEST_AUDIO, None, {"inputs": [str(tmp_path / "demo_lecture.wav")], "options": opts})
    job = _worker(queue).run_once()
    assert job.state == "waiting_for_decision" and job.decision["kind"] == "setup_metadata"
    queue.resume(job_id, {"options": {"date": "2026-09-05", "materia": "BIOCHIMICA"}})
    job = _worker(queue).run_once()
    assert job.state == "succeeded", job.error
    assert job.lesson_path.endswith(AUDIO_LESSON_NAME)
    assert queue.get(job_id).payload["options"]["dest_dir"] == out_dir  # merge, non sostituzione


def test_ingest_audio_needs_macos(queue, tmp_path, monkeypatch):
    monkeypatch.setattr("sys.platform", "linux")
    monkeypatch.setattr("rt.core.onnx_stt.available", lambda: False)  # Linux senza il motore ONNX
    shutil.copy(AUDIO_FIXTURE, tmp_path / "demo_lecture.wav")
    for job_type, payload in (
        (INGEST_AUDIO, {"inputs": [str(tmp_path / "demo_lecture.wav")], "options": {"mock": False}}),
        (RUN_PIPELINE, pipeline_payload(str(tmp_path / "demo_lecture.wav"), PipelineOptions())),
    ):
        job_id = queue.enqueue(job_type, None, payload)
        # RT4-G1: un worker Linux senza motore STT non prende il job, che aspetta un worker sul Mac
        assert _worker(queue).run_once() is None
        assert queue.get(job_id).state == "queued"
        # un worker che si dichiara capace ma non lo è davvero fallisce con un messaggio chiaro
        Worker(queue, on_message=lambda m: None, stt="macparakeet").run_once()
        job = queue.get(job_id)
        assert job.state == "failed" and "non è installato" in job.error


def test_worker_stt_capability(queue, tmp_path, monkeypatch):
    from rt.services.jobs import detect_stt_capability, job_needs_stt
    monkeypatch.setattr("sys.platform", "linux")
    monkeypatch.setattr("rt.core.onnx_stt.available", lambda: False)  # Linux senza il motore ONNX
    audio = str(tmp_path / "a.wav")
    shutil.copy(AUDIO_FIXTURE, audio)
    assert job_needs_stt(INGEST_AUDIO, {"inputs": [audio], "options": {}})
    assert not job_needs_stt(INGEST_AUDIO, {"inputs": [audio], "options": {"mock": True}})
    assert not job_needs_stt(RECALL_GENERATE, {})
    assert detect_stt_capability("auto") is None
    assert detect_stt_capability("auto", mock=True) == "mock"
    assert detect_stt_capability("none") is None
    monkeypatch.setattr("sys.platform", "darwin")
    monkeypatch.setattr("rt.core.config.is_apple_silicon", lambda: True)  # CI Linux/Intel: simula Apple Silicon
    monkeypatch.setattr("rt.pipeline.setup.find_macparakeet_binary", lambda: "/opt/homebrew/bin/macparakeet-cli")
    assert detect_stt_capability("auto") == "macparakeet"
    linux = Worker(queue, on_message=lambda m: None, stt="none")
    linux.register()
    assert queue.live_workers(INGEST_AUDIO) and not queue.live_workers(INGEST_AUDIO, needs_stt=True)
    mac = Worker(queue, on_message=lambda m: None, stt="macparakeet")
    mac.register()
    assert [w["id"] for w in queue.live_workers(INGEST_AUDIO, needs_stt=True)] == [mac.worker_id]


def test_recall_generate_job(queue, tmp_path):
    lesson_dir = make_lesson(tmp_path / "lezioni")
    queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir))
    assert _worker(queue).run_once().state == "succeeded"
    queue.enqueue(RECALL_GENERATE, lesson_dir, {"force_mock": True})
    job = _worker(queue).run_once()
    assert job.state == "succeeded", job.error
    assert job.result["questions"] > 0
    # Riavviare una sessione (es. da Telegram) accoda di nuovo il job: senza una richiesta
    # esplicita di rigenerare, la riserva esistente non cresce.
    queue.enqueue(RECALL_GENERATE, lesson_dir, {"force_mock": True})
    again = _worker(queue).run_once()
    assert again.state == "succeeded" and again.result["questions"] == job.result["questions"]


@pytest.fixture
def background_worker(queue):
    stop = threading.Event()
    # come il worker sul Mac: sa trascrivere (le capability sono provate a parte)
    worker = Worker(queue, poll_interval=0.05, on_message=lambda m: None, stt="macparakeet")
    worker.register()
    thread = threading.Thread(target=worker.run, kwargs={"stop_event": stop}, daemon=True)
    thread.start()
    yield worker
    stop.set()
    thread.join(timeout=10)


def test_cli_run_queue_follows_job(queue, tmp_path, background_worker, capsys):
    from rt.cli import main
    lesson_dir = make_lesson(tmp_path / "lezioni")
    main(["run", lesson_dir, "--mock", "--auto-accept", "--with-review",
          "--no-rename", "--queue"])
    out = capsys.readouterr().out
    assert "in coda" in out and "▶ rewrite" in out and "✔ build" in out and "✅ Job completato" in out
    assert queue.list()[0].state == "succeeded"


def test_cli_run_queue_without_worker_warns(queue, tmp_path, capsys, monkeypatch):
    from rt import cli_jobs
    lesson_dir = make_lesson(tmp_path / "lezioni")

    def cancel_and_stream(self, job_id, after_id=0, **kw):
        self.cancel(job_id)  # l'utente annulla da un altro terminale
        return iter(())

    monkeypatch.setattr("rt.services.jobs.DbJobQueue.stream_events", cancel_and_stream)
    with pytest.raises(SystemExit) as exc:
        cli_jobs.run_queued([lesson_dir], PipelineOptions(mock=True))
    assert exc.value.code == 1
    out = capsys.readouterr()
    assert "Nessun worker attivo" in out.out and "cancelled" in out.err




def test_forced_run_resumes_after_outline_approval_without_regenerating_it(queue, tmp_path, monkeypatch):
    """4.3.1: 'Rifare tutte le fasi' (run_pipeline con force) ripreso dopo l'approvazione
    rifaceva la scaletta, che tornava da approvare: loop infinito con l'approvazione automatica."""
    _write_outline_mode("manual")
    from rt.llm.client import LLMClient
    from tests.test_jobs import three_unit_outline
    original = LLMClient._generate_mock_response
    calls = []

    def varying(self, job_name, prompt, response_model):
        calls.append(job_name)
        if response_model.__name__ == "Outline":
            # ogni generazione dà una scaletta diversa, come un LLM vero
            outline = three_unit_outline()
            outline.lesson_title = f"Lezione {sum(1 for c in calls if c == job_name)}"
            return outline
        return original(self, job_name, prompt, response_model)

    monkeypatch.setattr(LLMClient, "_generate_mock_response", varying)
    lesson_dir = make_lesson(tmp_path / "lezioni")
    queue.enqueue(RUN_PIPELINE, lesson_dir, _payload(lesson_dir, with_review=False))
    assert _worker(queue).run_once().state == "succeeded"

    job_id = queue.enqueue(RUN_PIPELINE, lesson_dir,
                           _payload(lesson_dir, with_review=False, auto_accept=False, force=True))
    worker = _worker(queue)
    job = worker.run_once()
    assert job.state == "waiting_for_decision" and job.decision["kind"] == "outline_approval"
    outlines = calls.count("outline")
    rewrites = calls.count("rewrite")

    outline_service.approve_outline(lesson_dir, actor="server", channel="server")
    assert queue.get(job_id).state == "queued"
    job = worker.run_once()
    assert job.state == "succeeded", (job.state, job.decision, job.error)
    assert calls.count("outline") == outlines  # la scaletta approvata non si rifà
    assert calls.count("rewrite") > rewrites   # la rielaborazione sì, sulla nuova scaletta
    assert queue.get(job_id).payload["options"]["force"] is False
