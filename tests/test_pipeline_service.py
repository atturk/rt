"""
tests/test_pipeline_service.py
RT4-A2: orchestratore della pipeline senza terminale (rt.services.pipeline_service).
"""
import os

import pytest

from rt.services.context import RunContext
from rt.services.events import DecisionRequired, ListReporter, PhaseCompleted
from rt.services.pipeline_service import PipelineOptions, PipelineStatus, run_pipeline
from tests.test_integration import temp_lesson_dir  # noqa: F401  (fixture)


@pytest.fixture(autouse=True)
def _no_stdin(monkeypatch):
    def _fail(*_a, **_k):
        raise AssertionError("il servizio non deve leggere da stdin")
    monkeypatch.setattr("builtins.input", _fail)


def _manual_outline(monkeypatch):
    from rt.core import config as config_mod
    real_load = config_mod.load_config

    def patched(*args, **kwargs):
        cfg = real_load(*args, **kwargs)
        cfg.ui.outline_mode = "manual"
        return cfg

    monkeypatch.setattr(config_mod, "load_config", patched)


def test_waits_for_outline_approval_without_provider(temp_lesson_dir, monkeypatch):
    _manual_outline(monkeypatch)
    rep = ListReporter()
    res = run_pipeline(temp_lesson_dir, PipelineOptions(mock=True), RunContext(reporter=rep))
    assert res.status == PipelineStatus.WAITING_FOR_DECISION
    assert res.decision.kind == "outline_approval"
    assert rep.of_type(DecisionRequired)[0].kind == "outline_approval"
    assert [e.phase for e in rep.of_type(PhaseCompleted)] == ["prepare", "outline"]
    assert not os.path.exists(os.path.join(temp_lesson_dir, "_state", "draft.json"))


def test_completes_with_auto_accept(temp_lesson_dir):
    rep = ListReporter()
    ctx = RunContext(reporter=rep)
    opts = PipelineOptions(mock=True, with_review=True, auto_accept=True, rename=False)
    res = run_pipeline(temp_lesson_dir, opts, ctx)
    assert res.status == PipelineStatus.COMPLETED, res.error
    assert [e.phase for e in rep.of_type(PhaseCompleted)] == ["prepare", "outline", "rewrite", "review", "build"]
    assert os.path.isfile(res.phase_results["build"]["rielaborato"])
    assert ctx.telemetry.get_summary()["total_requests"] == 3


def test_waits_for_science_review_without_auto_accept(temp_lesson_dir, monkeypatch):
    _manual_outline(monkeypatch)
    from rt.services import outline_service
    opts = PipelineOptions(mock=True, with_review=True, rename=False)
    res = run_pipeline(temp_lesson_dir, opts, RunContext())
    assert res.status == PipelineStatus.WAITING_FOR_DECISION
    assert res.decision.kind == "outline_approval"

    # l'outline si approva nella web; la pipeline poi si ferma sulle issue da decidere
    outline_service.approve_outline(temp_lesson_dir, actor="attilio", channel="web")
    res = run_pipeline(temp_lesson_dir, opts, RunContext())
    assert res.status == PipelineStatus.WAITING_FOR_DECISION
    assert res.decision.kind == "science_issue"
    assert res.decision.payload["pending"]


def test_failure_is_reported_not_exited(tmp_path):
    res = run_pipeline(str(tmp_path / "manca"), PipelineOptions(mock=True), RunContext())
    assert res.status == PipelineStatus.FAILED
    assert isinstance(res.error, FileNotFoundError)


def test_ingest_emits_lesson_created_before_setup_completes(tmp_path):
    from rt.services.events import PhaseProgress
    from rt.services.pipeline_service import ingest_audio

    audio = tmp_path / "lezione.m4a"
    audio.write_bytes(b"audio")
    rep = ListReporter()
    opts = PipelineOptions(mock=True, date="2026-10-05", materia="BIOCHIMICA",
                           dest_dir=str(tmp_path / "lessons"))
    result = ingest_audio(str(audio), opts, RunContext(reporter=rep))
    assert result.status == PipelineStatus.COMPLETED
    created = next(e for e in rep.events if isinstance(e, PhaseProgress) and e.lesson_dir)
    completed = next(e for e in rep.events if isinstance(e, PhaseCompleted) and e.phase == "setup")
    assert created.message == "Lezione creata"
    assert created.lesson_dir == completed.result["lesson_dir"]
    assert rep.events.index(created) < rep.events.index(completed)


def test_setup_progress_reports_model_download_to_phase_progress():
    from rt.services.events import Notice, PhaseProgress
    from rt.services.pipeline_service import _setup_progress

    rep = ListReporter()
    ctx = RunContext(reporter=rep)
    _setup_progress(ctx, "✔ Cartella lezione: /tmp/x")
    _setup_progress(ctx, "Scarico il modello di trascrizione (circa 700 MB, solo la prima volta)...")
    _setup_progress(ctx, "Scarico il modello di trascrizione: 63% (410 di 652 MB, circa 20 minuti)")

    notices = [e for e in rep.events if isinstance(e, Notice)]
    progresses = [e for e in rep.events if isinstance(e, PhaseProgress)]
    assert [n.message for n in notices] == ["✔ Cartella lezione: /tmp/x"]
    assert len(progresses) == 2
    assert progresses[0].phase == "setup" and "700 MB" in progresses[0].message
    assert progresses[1].phase == "setup" and progresses[1].current == 63 and progresses[1].total == 100
    assert "circa 20 minuti" in progresses[1].message


def _routes(monkeypatch, **fields):
    from rt.core import config as config_mod
    from rt.core.config import RouteConfig
    real_load = config_mod.load_config

    def patched(*args, **kwargs):
        cfg = real_load(*args, **kwargs)
        for job in ("outline", "rewrite", "review"):
            cfg.jobs[job].primary = RouteConfig(**fields)
        return cfg

    monkeypatch.setattr(config_mod, "load_config", patched)


def test_without_models_does_what_it_can_then_says_what_is_missing(temp_lesson_dir, monkeypatch):
    """Senza modelli: i materiali si leggono, poi la run si ferma prima della scaletta (nessuna
    chiamata) con un messaggio che elenca cosa manca."""
    from rt.services.model_readiness import LessonSetupIncomplete
    _routes(monkeypatch)
    from rt.llm import client as client_mod

    def _no_call(*_a, **_k):
        raise AssertionError("nessuna chiamata a un modello senza configurazione")
    monkeypatch.setattr(client_mod.LLMClient, "call_structured", _no_call)
    rep = ListReporter()
    res = run_pipeline(temp_lesson_dir, PipelineOptions(), RunContext(reporter=rep))
    assert res.status == PipelineStatus.FAILED
    assert isinstance(res.error, LessonSetupIncomplete)
    assert res.error.code == "missing_model"
    assert [e.phase for e in rep.of_type(PhaseCompleted)] == ["prepare"]
    msg = res.error.message
    assert msg.startswith("Materiali letti.")
    assert "il modello per la scaletta e la rielaborazione" in msg
    assert "Impostazioni › Modelli" in msg and "Riprova" in msg
    assert res.error.details["missing_models"] == ["la scaletta", "la rielaborazione"]


def test_missing_key_is_reported_by_provider(monkeypatch):
    from rt.services.model_readiness import LessonSetupIncomplete, missing_lesson_setup
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    _routes(monkeypatch, provider="openrouter", model="x/y")
    monkeypatch.setattr(GLOBAL_CREDENTIALS, "get_api_key", lambda _ref: None)
    missing = missing_lesson_setup(with_review=True)
    assert missing.models == [] and missing.keys == ["OpenRouter"]
    msg = LessonSetupIncomplete(missing, "Trascrizione e materiali pronti.").message
    assert "manca la chiave API di OpenRouter" in msg
    assert msg.endswith("RT riparte da qui, senza rifare questa parte.")


def test_mock_skips_the_model_check(monkeypatch):
    from rt.core import config as config_mod
    from rt.services.model_readiness import missing_lesson_setup
    real_load = config_mod.load_config

    def patched(*args, **kwargs):
        cfg = real_load(*args, **kwargs)
        cfg.mock_llm = True
        return cfg

    monkeypatch.setattr(config_mod, "load_config", patched)
    assert not missing_lesson_setup(with_review=True)
