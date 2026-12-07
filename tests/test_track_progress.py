"""Test unitari per tracce parallele nei job, contatore aggregato materiali e rewrite macro parallelo."""
import os
import threading

import pytest

from rt.core.models import Outline, OutlineMacro, OutlineUnit
from rt.pipeline.outline import save_outline
from rt.pipeline.prepare import run_prepare
from rt.pipeline.rewrite import run_rewrite
from rt.services.context import RunContext
from rt.services.events import PhaseCompleted, PhaseProgress, PhaseStarted
from rt.services.jobs import DbJobQueue
from rt.services.worker import JobEventReporter


@pytest.fixture
def queue(rt_db, tmp_path, monkeypatch):
    (tmp_path / "config").mkdir()
    monkeypatch.chdir(tmp_path)
    return DbJobQueue(rt_db)


def test_reporter_interleaved_tracks_message_only_and_late_closed_track(queue):
    job_id = queue.enqueue("run_pipeline", None, {"inputs": ["lezione.m4a"], "options": {}})
    queue.claim("w1")
    rep = JobEventReporter(queue, job_id)

    rep.emit(PhaseStarted(phase="prepare"))
    rep.emit(PhaseProgress(phase="prepare", track="transcription", current=20, total=100, message="Trascrizione: 20%"))
    rep.emit(PhaseProgress(phase="prepare", track="materials", current=3, total=7, message="Lettura di slide.pdf: pagina 3 di 7"))

    prog = queue.get(job_id).progress
    assert prog["phase"] == "prepare"
    assert prog["tracks"]["transcription"] == {
        "label": "Trascrizione",
        "current": 20,
        "total": 100,
        "message": "Trascrizione: 20%",
        "state": "running",
    }
    assert prog["tracks"]["materials"] == {
        "label": "Foto e materiali",
        "current": 3,
        "total": 7,
        "message": "Lettura di slide.pdf: pagina 3 di 7",
        "state": "running",
    }

    # Evento solo-messaggio aggiorna message senza azzerare current/total
    rep.emit(PhaseProgress(phase="prepare", track="materials", message="Lettura di slide.pdf: finita in 2s"))
    rep.emit(PhaseProgress(phase="prepare", track="transcription", message="Unione degli audio"))
    prog = queue.get(job_id).progress
    assert prog["tracks"]["materials"]["current"] == 3
    assert prog["tracks"]["materials"]["total"] == 7
    assert prog["tracks"]["materials"]["message"] == "Lettura di slide.pdf: finita in 2s"
    assert prog["tracks"]["transcription"]["current"] == 20
    assert prog["tracks"]["transcription"]["total"] == 100
    assert prog["tracks"]["transcription"]["message"] == "Unione degli audio"

    # Chiusura di prepare e avvio di outline
    rep.emit(PhaseCompleted(phase="prepare"))
    rep.emit(PhaseStarted(phase="outline"))
    prog = queue.get(job_id).progress
    assert prog["phase"] == "outline"
    assert prog["tracks"]["transcription"]["state"] == "done"
    assert prog["tracks"]["materials"]["state"] == "done"
    assert prog["tracks"]["outline"]["state"] == "running"

    # Evento tardivo di traccia già chiusa non cambia phase né riapre la traccia
    rep.emit(PhaseProgress(phase="prepare", track="materials", message="Lettura di foto.jpg: finita in 1s"))
    prog_after = queue.get(job_id).progress
    assert prog_after["phase"] == "outline"
    assert prog_after["tracks"]["materials"]["state"] == "done"
    assert prog_after["tracks"]["materials"]["current"] == 7
    assert prog_after["tracks"]["materials"]["total"] == 7


def test_materials_parallel_aggregate_progress_and_finish_preserves_counts(rt_db, tmp_path, monkeypatch):
    from rt.core.sources import add_source
    from rt.pipeline.source_update import prepare_source_update
    from rt.services.events import ListReporter

    (tmp_path / "config").mkdir()
    monkeypatch.chdir(tmp_path)
    lesson_dir = str(tmp_path / "[2026-10-10] BIO - Materiali paralleli")
    os.makedirs(lesson_dir, exist_ok=True)
    with open(os.path.join(lesson_dir, "info.yaml"), "w", encoding="utf-8") as f:
        f.write("data: '2026-10-10'\nmateria: BIO\nargomenti: Test\ncartella: '[2026-10-10] BIO - Materiali paralleli'\nfase_corrente: setup_completato\nstato: setup_completato\n")

    for idx in range(1, 4):
        fname = f"appunti_{idx}.txt"
        add_source(lesson_dir, "materiale", fname, f"Contenuto pagina 1 di {fname}\n".encode("utf-8"), estrai="testo")
    add_source(lesson_dir, "appunti", "note.txt", b"Nota introduttiva di base.")

    rep = ListReporter()
    ctx = RunContext(lesson_dir=lesson_dir, force_mock=True, reporter=rep)
    prepare_source_update(lesson_dir, mock=True, ctx=ctx)

    mat_events = [e for e in rep.of_type(PhaseProgress) if e.track == "materials"]
    assert mat_events
    counted_events = [e for e in mat_events if e.current is not None or e.total is not None]
    assert counted_events
    assert all(e.total == 3 for e in counted_events)
    finished_events = [e for e in mat_events if "finita in" in e.message]
    assert len(finished_events) == 3
    # I messaggi "finita in..." mantengono current e total valorizzati (non azzerano la barra)
    assert all(e.current is not None and e.total == 3 for e in finished_events)
    assert mat_events[-1].current == 3 and mat_events[-1].total == 3


def test_rewrite_macro_parallel_tracks_and_force_does_not_inherit_old_units(queue, tmp_path, monkeypatch):
    from rt.core import config as config_mod
    from rt.llm.client import LLMClient

    lesson_dir = str(tmp_path / "[2026-10-11] BIO - Macro Parallelo")
    os.makedirs(lesson_dir, exist_ok=True)
    with open(os.path.join(lesson_dir, "info.yaml"), "w", encoding="utf-8") as f:
        f.write("data: '2026-10-11'\nmateria: BIO\nargomenti: Macro\ncartella: '[2026-10-11] BIO - Macro Parallelo'\nfase_corrente: setup_completato\nstato: setup_completato\n")
    with open(os.path.join(lesson_dir, "trascritto grezzo.md"), "w", encoding="utf-8") as f:
        f.write(
            "---\ndata: '2026-10-11'\nmateria: BIO\n---\n\n"
            + "\n\n".join(f"*{i // 6:02d}:{(i * 10) % 60:02d}*\nSegmento numero {i} della lezione." for i in range(1, 9))
        )
    run_prepare(lesson_dir)

    outline = Outline(
        schema_version="1.0",
        lesson_title="Lezione Macro",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Capitolo 1",
                units=[
                    OutlineUnit(id="1.1", title="Uno", start_segment_id="seg_000001", end_segment_id="seg_000002", key_concepts=["A"]),
                    OutlineUnit(id="1.2", title="Due", start_segment_id="seg_000003", end_segment_id="seg_000004", key_concepts=["B"]),
                ],
            ),
            OutlineMacro(
                id="2",
                title="Capitolo 2",
                units=[
                    OutlineUnit(id="2.1", title="Tre", start_segment_id="seg_000005", end_segment_id="seg_000006", key_concepts=["C"]),
                    OutlineUnit(id="2.2", title="Quattro", start_segment_id="seg_000007", end_segment_id="seg_000008", key_concepts=["D"]),
                ],
            ),
        ],
    )
    save_outline(outline, lesson_dir)
    from rt.core.state import transition_to, WorkflowState
    transition_to(os.path.join(lesson_dir, "info.yaml"), WorkflowState.OUTLINE_VALIDATED)

    real_load = config_mod.load_config

    def patched_load(*args, **kwargs):
        cfg = real_load(*args, **kwargs)
        cfg.rewrite.context_mode = "macro"
        cfg.rewrite.parallel_macros = 2
        return cfg

    monkeypatch.setattr(config_mod, "load_config", patched_load)

    barrier = threading.Barrier(2, timeout=5)
    orig_mock = LLMClient._generate_mock_response

    def synced_mock(self, job_name, prompt, response_model):
        if job_name == "rewrite" and ("1.1" in prompt or "2.1" in prompt):
            try:
                barrier.wait()
            except threading.BrokenBarrierError:
                pass
        return orig_mock(self, job_name, prompt, response_model)

    monkeypatch.setattr(LLMClient, "_generate_mock_response", synced_mock)

    job_id = queue.enqueue("run_phase", lesson_dir, {"phase": "rewrite", "options": {"mock": True}})
    queue.claim("w1")
    snapshots = []
    rep = JobEventReporter(queue, job_id)
    orig_emit = rep.emit

    def recording_emit(event):
        orig_emit(event)
        prog = queue.get(job_id).progress
        if prog and "tracks" in prog and "rewrite" in prog["tracks"]:
            snapshots.append(prog["tracks"]["rewrite"])

    rep.emit = recording_emit
    run_rewrite(lesson_dir, force_mock=True, ctx=RunContext(lesson_dir=lesson_dir, force_mock=True, reporter=rep))

    assert any(len(s["running_units"]) == 2 for s in snapshots)
    currents = [s["current"] for s in snapshots]
    assert currents == sorted(currents)
    for s in snapshots:
        assert s["current"] == len(s["done_units"])
        assert not (set(s["running_units"]) & set(s["done_units"]))
    final_track = queue.get(job_id).progress["tracks"]["rewrite"]
    assert final_track["state"] == "done"
    assert final_track["running_units"] == []
    assert set(final_track["done_units"]) == {"1.1", "1.2", "2.1", "2.2"}
    assert final_track["current"] == 4 and final_track["total"] == 4

    # force=True su lezione già rielaborata non eredita unità vecchie dal draft
    job_force = queue.enqueue("run_phase", lesson_dir, {"phase": "rewrite", "options": {"mock": True, "force": True}})
    queue.claim("w2")
    force_snapshots = []
    rep_force = JobEventReporter(queue, job_force)
    orig_force_emit = rep_force.emit

    def recording_force_emit(event):
        orig_force_emit(event)
        prog = queue.get(job_force).progress
        if prog and "tracks" in prog and "rewrite" in prog["tracks"]:
            force_snapshots.append(prog["tracks"]["rewrite"])

    rep_force.emit = recording_force_emit
    run_rewrite(lesson_dir, force=True, force_mock=True, ctx=RunContext(lesson_dir=lesson_dir, force=True, force_mock=True, reporter=rep_force))

    # All'avvio (prima che la prima unità finisca), done_units e current sono vuoti / 0
    assert force_snapshots[0]["done_units"] == []
    assert force_snapshots[0]["current"] == 0
    assert force_snapshots[1]["done_units"] == []
    assert force_snapshots[1]["current"] == 0
    final_force = queue.get(job_force).progress["tracks"]["rewrite"]
    assert final_force["state"] == "done"
    assert set(final_force["done_units"]) == {"1.1", "1.2", "2.1", "2.2"}
    assert final_force["current"] == 4
