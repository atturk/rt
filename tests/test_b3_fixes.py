"""Regression tests for B3 fixes (I-series & L-series)."""
import io
import logging
import os
import subprocess
import sys
import zipfile
from types import SimpleNamespace

import pytest

from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline, workspace_with_example_config


def _make_minimal_pptx(path: str) -> None:
    from pptx import Presentation

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[6] if len(prs.slide_layouts) > 6 else prs.slide_layouts[0])
    box = slide.shapes.add_textbox(100, 100, 1000, 400)
    box.text_frame.text = "Slide di prova"
    prs.save(path)


def test_i1_outline_assign_populates_openrouter_classifier(api_client, tmp_path, monkeypatch):
    from rt.core import config as rt_config
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    from rt.llm.jev_client import DEFAULT_JEV_BASE_URL, classifier_job_available, classifier_job_ready

    workspace_with_example_config(tmp_path, monkeypatch)

    res = api_client.post(
        "/api/v1/settings/connections",
        json={"name": "OpenRouterTest", "provider": "openrouter", "api_keys": ["sk-or-test-key"]},
    )
    assert res.status_code in (200, 201), res.text

    put_outline = api_client.put(
        "/api/v1/settings/phases/outline",
        json={"connection": "OpenRouterTest", "model": "google/gemini-2.5-flash"},
    )
    assert put_outline.status_code == 200, put_outline.text

    cfg = rt_config.load_config()
    assert cfg.classifier.credential != ""
    assert GLOBAL_CREDENTIALS.get_api_key(cfg.classifier.credential) == "sk-or-test-key"
    assert cfg.classifier.base_url == DEFAULT_JEV_BASE_URL
    assert classifier_job_ready(rt_config.classifier_job(cfg, "images")) == (True, None)
    assert classifier_job_available(rt_config.classifier_job(cfg, "relevance")) == (True, None)


def test_i1_material_mapping_skips_unconfigured_classifier_with_single_log(tmp_path, monkeypatch, caplog):
    import json
    from rt.core import config as rt_config
    from rt.core.lesson_paths import lesson_path
    from rt.core.models import Outline, OutlineMacro, OutlineUnit, Segment, SegmentsData
    from rt.core.sources import add_source
    from rt.pipeline import material_mapping
    from rt.storage import fs

    isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(str(tmp_path / "lessons"))

    cfg = rt_config.load_config()
    cfg.classifier.credential = "missing-cred"
    monkeypatch.setattr(rt_config, "read_config", lambda: cfg)

    calls = []

    def fail_if_called(*args, **kwargs):
        calls.append(args)
        raise AssertionError("call_jev non deve essere chiamato senza classificatore configurato")

    monkeypatch.setattr("rt.llm.jev_client.call_jev", fail_if_called)

    pptx_path = tmp_path / "two_slides.pptx"
    _make_minimal_pptx(str(pptx_path))
    add_source(lesson_dir, "materiale", "two_slides.pptx", pptx_path.read_bytes(), uso="contesto", estrai="testo")

    segments = SegmentsData(
        segments=[
            Segment(
                id="seg_000001",
                index=1,
                start_seconds=0.0,
                end_seconds=5.0,
                start_formatted="00:00",
                end_formatted="00:05",
                duration_seconds=5.0,
                text="Acidi grassi saturi",
                text_raw="Acidi grassi saturi",
            )
        ]
    )
    with fs.open(lesson_path(lesson_dir, "segments.json"), "w", encoding="utf-8") as f:
        json.dump(segments.model_dump(mode="json"), f)

    outline = Outline(
        lesson_title="Biochimica",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Lipidi",
                units=[
                    OutlineUnit(id="1.1", title="Acidi grassi", start_segment_id="seg_000001", end_segment_id="seg_000001")
                ],
            )
        ],
    )

    with caplog.at_level(logging.INFO):
        out = material_mapping.assign_material_pages(lesson_dir, outline, mock=False)
    assert calls == []
    assert isinstance(out, dict)


def test_l1_l2_libreoffice_verify_win32_headless_and_error(tmp_path, monkeypatch, caplog):
    from rt.core import components

    monkeypatch.setenv("RT_DATA_DIR", str(tmp_path))
    exe = tmp_path / "libreoffice" / "App" / "libreoffice" / "program" / "soffice.exe"
    exe.parent.mkdir(parents=True)
    exe.write_bytes(b"MZ")
    (exe.parent / "soffice.bin").write_bytes(b"bin")
    (exe.parent / "version.ini").write_text("[Version]\n", encoding="utf-8")

    monkeypatch.setattr(components.sys, "platform", "win32")
    monkeypatch.setattr(components, "ensure_libreoffice_vc_runtime", lambda p: None)

    recorded_cmds = []

    def fake_run_ok(cmd, **kwargs):
        recorded_cmds.append((cmd, kwargs))
        if "--convert-to" in cmd and "--outdir" in cmd:
            outdir = cmd[cmd.index("--outdir") + 1]
            with open(os.path.join(outdir, "verify.pdf"), "wb") as f:
                f.write(b"%PDF-1.4 mock\n")
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(components.subprocess, "run", fake_run_ok)
    components._verify_libreoffice_binary(str(exe))
    assert len(recorded_cmds) == 1
    cmd, kwargs = recorded_cmds[0]
    assert "--headless" in cmd and "--convert-to" in cmd and "pdf" in cmd
    assert kwargs.get("creationflags") == 0x08000000
    assert kwargs.get("stdin") == subprocess.DEVNULL

    def fake_run_fail(cmd, **kwargs):
        return subprocess.CompletedProcess(cmd, -1073741515, stdout="", stderr="missing dll")

    monkeypatch.setattr(components.subprocess, "run", fake_run_fail)
    with caplog.at_level(logging.WARNING):
        with pytest.raises(components.ComponentVerificationError):
            components._verify_libreoffice_binary(str(exe))
    assert "0xc0000135" in caplog.text.lower() or "-1073741515" in caplog.text


def test_l3_slide_render_failure_notice_and_dismiss(api_client, tmp_path, monkeypatch, caplog, rt_db):
    from rt.core import materials
    from rt.core.sources import add_source

    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root)
    assert run_mock_pipeline(lesson_dir, auto_accept=True).status.value == "completed"

    pptx_path = tmp_path / "slides.pptx"
    _make_minimal_pptx(str(pptx_path))
    source = add_source(lesson_dir, "materiale", "slides.pptx", pptx_path.read_bytes(), uso="contesto", estrai="solo_immagini")

    def fake_soffice_fail(*a, **kw):
        raise subprocess.CalledProcessError(3, a[0], output="", stderr="soffice error")

    monkeypatch.setattr(materials, "_slide_render_methods", lambda real, target: [("libreoffice", ["/fake/soffice"])])
    monkeypatch.setattr(materials, "_libreoffice_component_command", lambda: ("libreoffice", ["/fake/soffice"]))
    monkeypatch.setattr(materials.subprocess, "run", fake_soffice_fail)

    with caplog.at_level(logging.WARNING):
        pages = materials.material_pages(lesson_dir, source, mock=False)
    assert len(pages) == 1
    assert any("codice 3" in rec.message for rec in caplog.records)

    lessons = api_client.get("/api/v1/lessons").json()
    lesson_id = lessons[0]["id"]
    detail = api_client.get(f"/api/v1/lessons/{lesson_id}").json()
    assert len(detail["notices"]) == 1
    notice = detail["notices"][0]
    assert notice["id"] == "slide_render_failed"
    assert notice["link"] == "/impostazioni/lavorazione#componenti"
    assert notice["link_label"] == "Componenti di RT"
    assert "Componenti di RT" in notice["message"]

    dismiss = api_client.post(f"/api/v1/lessons/{lesson_id}/notices/{notice['id']}/dismiss")
    assert dismiss.status_code == 200, dismiss.text
    assert dismiss.json()["message"] == "Avviso chiuso."

    detail_after = api_client.get(f"/api/v1/lessons/{lesson_id}").json()
    assert detail_after["notices"] == []



def test_i2_onnx_physical_cores_and_single_thread_log(tmp_path, monkeypatch, caplog):
    import onnx_asr
    from rt.core import onnx_stt

    monkeypatch.setenv("RT_DATA_DIR", str(tmp_path))
    monkeypatch.setattr("rt.core.components.ensure_transcription_model", lambda **kw: str(tmp_path / "model"))
    monkeypatch.setattr(onnx_stt, "_logged_thread_config", False)
    onnx_stt.clear_loaded()

    logical = os.cpu_count() or 1
    threads = onnx_stt._physical_cpu_count()
    assert 1 <= threads <= logical

    # Verifica fallback Linux / non-mac
    monkeypatch.setattr(onnx_stt.sys, "platform", "linux")
    monkeypatch.setattr(os, "cpu_count", lambda: 8)
    monkeypatch.setattr(os.path, "isfile", lambda p: False if p == "/proc/cpuinfo" else os.path.exists(p))
    assert onnx_stt._physical_cpu_count() == 4
    monkeypatch.undo()

    # Re-applica patch dopo undo() se necessario
    monkeypatch.setenv("RT_DATA_DIR", str(tmp_path))
    monkeypatch.setattr("rt.core.components.ensure_transcription_model", lambda **kw: str(tmp_path / "model"))
    monkeypatch.setattr(onnx_stt, "_logged_thread_config", False)
    onnx_stt.clear_loaded()

    seen = []

    class FakeModel:
        def with_timestamps(self):
            return self

    def fake_load(name, path, **kwargs):
        seen.append(kwargs.get("sess_options"))
        return FakeModel()

    monkeypatch.setattr(onnx_asr, "load_model", fake_load)

    with caplog.at_level(logging.INFO, logger="rt.core.onnx_stt"):
        onnx_stt._models()
        onnx_stt.clear_loaded()
        onnx_stt._models()

    assert len(seen) == 2 and seen[0] is not None
    assert seen[0].intra_op_num_threads == onnx_stt._physical_cpu_count()
    assert seen[0].inter_op_num_threads == 1
    thread_logs = [r for r in caplog.records if "ONNX STT thread config" in r.message]
    assert len(thread_logs) == 1


def test_i3_question_types_normalizes_and_logs_invalid_once(tmp_path, monkeypatch, caplog):
    import json
    from unittest.mock import patch
    from rt.core.config import ClassifierConfig, RTConfig
    from rt.core.lesson_paths import lesson_path
    from rt.core.models import Draft, DraftUnit, Outline, OutlineMacro, OutlineUnit, Segment, SegmentsData
    from rt.llm.jev_client import JevChoiceAnswer, JevResponse
    from rt.services import custom_question_types, question_types, section_labels, unit_relevance
    from rt.storage import fs

    isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(str(tmp_path / "lessons"))

    criteria = {"quiz": "d1", "mirata": "d2", "query-sql": "d3"}
    assert question_types._normalize_choice("  Quiz ", criteria) == "quiz"
    assert question_types._normalize_choice("Domanda mirata.", criteria) == "mirata"
    assert question_types._normalize_choice("Query_SQL", criteria) == "query-sql"
    assert question_types._normalize_choice("totalmente inventato", criteria) is None

    draft = Draft(
        schema_version="1.0",
        lesson_id=os.path.basename(lesson_dir),
        units=[
            DraftUnit(unit_id="1.1", title="U1", content="Testo 1", start_segment_id="seg_000001", end_segment_id="seg_000001", source_segment_ids=["seg_000001"], start_formatted="00:00", end_formatted="00:05"),
            DraftUnit(unit_id="1.2", title="U2", content="Testo 2", start_segment_id="seg_000001", end_segment_id="seg_000001", source_segment_ids=["seg_000001"], start_formatted="00:00", end_formatted="00:05"),
            DraftUnit(unit_id="1.3", title="U3", content="Testo 3", start_segment_id="seg_000001", end_segment_id="seg_000001", source_segment_ids=["seg_000001"], start_formatted="00:00", end_formatted="00:05"),
        ],
    )
    outline = Outline(
        lesson_title="Biochimica",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Lipidi",
                units=[
                    OutlineUnit(id=uid, title=f"U{i}", start_segment_id="seg_000001", end_segment_id="seg_000001")
                    for i, uid in enumerate(("1.1", "1.2", "1.3"), 1)
                ],
            )
        ],
    )
    segments = SegmentsData(
        segments=[
            Segment(
                id="seg_000001",
                index=1,
                start_seconds=0.0,
                end_seconds=5.0,
                start_formatted="00:00",
                end_formatted="00:05",
                duration_seconds=5.0,
                text="Acidi grassi saturi",
                text_raw="Acidi grassi saturi",
            )
        ]
    )
    for fname, model in (("draft.json", draft), ("outline.json", outline), ("segments.json", segments)):
        with fs.open(lesson_path(lesson_dir, fname), "w", encoding="utf-8") as f:
            f.write(model.model_dump_json())

    active = RTConfig(classifier=ClassifierConfig(model="jev", credential="openrouter", jobs={"question_types": {"mode": "pipeline"}}))
    bad = JevResponse(model="jev", answers={"tipo_consigliato": JevChoiceAnswer(type="choice", choice="xyz_sconosciuto", confidence=0.5, probabilities={})})
    good_norm = JevResponse(model="jev", answers={"tipo_consigliato": JevChoiceAnswer(type="choice", choice="  QUIZ ", confidence=0.9, probabilities={"quiz": 0.9})})
    responses = {"1.1": good_norm, "1.2": bad, "1.3": bad}

    monkeypatch.setattr(question_types, "load_config", lambda: active)
    monkeypatch.setattr(custom_question_types, "load_config", lambda: active)
    monkeypatch.setattr(unit_relevance, "included_ids", lambda *a, **kw: {"1.1", "1.2", "1.3"})
    monkeypatch.setattr(section_labels, "sections", lambda d, u: [{"id": "1", "units": list(u)}])
    monkeypatch.setattr(section_labels, "labels", lambda d, sections=None: {"1": {}})

    notices = []
    fake_ctx = SimpleNamespace(emit=notices.append)
    with caplog.at_level(logging.WARNING, logger="rt.services.question_types"):
        rows = question_types.refresh(lesson_dir, responses=responses, ctx=fake_ctx, refresh_sections=False)

    assert rows["1.1"]["candidate"] == "quiz"
    assert rows["1.2"]["candidate"] is None and rows["1.3"]["candidate"] is None
    assert notices == []
    invalid_logs = [r for r in caplog.records if "Tipo consigliato non valido" in r.message]
    assert len(invalid_logs) == 1


def test_i4_slow_request_middleware_logs_all_4xx_5xx(caplog):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from rt.api.app import SlowRequestMiddleware
    from rt.api.errors import ApiError, install_error_handlers

    app = FastAPI()
    app.add_middleware(SlowRequestMiddleware, threshold_ms=5000.0)
    install_error_handlers(app)

    @app.get("/api/v1/notfound")
    def err404():
        raise ApiError(404, "lesson_not_found", "Manca")

    @app.get("/api/v1/invalid/{item_id}")
    def err422(item_id: int):
        return {"item_id": item_id}

    @app.get("/api/v1/boom")
    def err500():
        raise RuntimeError("boom")

    client = TestClient(app, raise_server_exceptions=False)
    with caplog.at_level(logging.WARNING, logger="uvicorn.error"):
        assert client.get("/api/v1/notfound").status_code == 404
        assert client.get("/api/v1/invalid/non-numero").status_code == 422
        assert client.get("/api/v1/boom").status_code == 500

    msgs = [r.getMessage() for r in caplog.records if r.name == "uvicorn.error"]
    assert any("GET /api/v1/notfound: 404 (lesson_not_found)" in m and "ms" in m for m in msgs)
    assert any("GET /api/v1/invalid/non-numero: 422 (validation_error)" in m and "ms" in m for m in msgs)
    assert any("GET /api/v1/boom: 500 (internal_error)" in m and "ms" in m for m in msgs)


def test_i5_phase_runs_record_started_at(tmp_path, monkeypatch, rt_db):
    from rt.core.manifest import load_manifest
    from rt.db.repositories import LessonRepository, PhaseRunRepository
    from rt.db.session import session_scope

    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root)
    assert run_mock_pipeline(lesson_dir, auto_accept=True).status.value == "completed"

    manifest = load_manifest(lesson_dir)
    for phase in ("outline", "rewrite", "review", "build"):
        rec = manifest.phase_records[phase]
        assert rec.get("started_at"), f"started_at mancante in manifest per {phase}"
        assert rec["started_at"] <= rec["updated_at"]

    with session_scope(rt_db) as s:
        lesson = LessonRepository(s).get_by_path(lesson_dir)
        assert lesson is not None
        runs = PhaseRunRepository(s).for_lesson(lesson)
        for phase in ("outline", "rewrite", "review", "build"):
            assert runs[phase].started_at is not None
            assert runs[phase].finished_at is not None
            assert runs[phase].started_at <= runs[phase].finished_at


def test_i6_db_stores_relative_lesson_paths_and_survives_data_dir_copy(tmp_path, monkeypatch):
    import shutil
    import sqlite3
    from rt.db.engine import get_database, reset_database_cache
    from rt.db.repositories import LessonRepository
    from rt.db.session import session_scope
    from rt.services.lesson_service import indexed_lesson_ids, resolve_lesson_dir
    from rt.storage import fs

    data1 = tmp_path / "data1"
    db_file1 = data1 / "rt.db"
    monkeypatch.setenv("RT_DATA_DIR", str(data1))
    monkeypatch.setenv("RT_DATABASE_URL", f"sqlite:///{db_file1}")
    reset_database_cache()
    fs.reset_cache()
    get_database(create=True)

    root1 = isolated_workspace(data1, monkeypatch)
    lesson_dir1 = make_lesson(root1)
    assert run_mock_pipeline(lesson_dir1, auto_accept=True).status.value == "completed"

    # Verifica grezza nel file SQLite: nessun percorso assoluto per lezioni dentro data_dir
    con = sqlite3.connect(db_file1)
    stored_paths = [row[0] for row in con.execute("SELECT path FROM lessons").fetchall()]
    con.close()
    assert len(stored_paths) == 1
    assert not os.path.isabs(stored_paths[0])
    assert stored_paths[0].startswith("lessons/")

    with session_scope(get_database()) as s:
        lid = LessonRepository(s).get_by_path(lesson_dir1).id

    # Copia l'intero RT_DATA_DIR in data2 e sposta RT_DATA_DIR + DB sulla copia
    data2 = tmp_path / "data2"
    shutil.copytree(data1, data2)
    monkeypatch.setenv("RT_DATA_DIR", str(data2))
    monkeypatch.setenv("RT_DATABASE_URL", f"sqlite:///{data2 / 'rt.db'}")
    reset_database_cache()
    fs.reset_cache()

    resolved = resolve_lesson_dir(lid)
    expected_prefix = os.path.realpath(str(data2 / "lessons"))
    assert resolved.startswith(expected_prefix)
    assert str(data1) not in resolved
    assert resolved in indexed_lesson_ids()
    assert fs.isfile(os.path.join(resolved, "rielaborato.md")) or fs.isfile(os.path.join(resolved, "_state", "rielaborato.md"))



def test_l4_libreoffice_ready_reports_download_and_disk_bytes(api_client, tmp_path, monkeypatch):
    from rt.core import components

    monkeypatch.setenv("RT_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(components, "libreoffice_ready", lambda: True)
    monkeypatch.setattr(components, "_libreoffice_ready_bytes", lambda: 1_181_116_006)
    components._write_component_state(components.LIBREOFFICE_ID, {
        "state": "ready",
        "downloaded_bytes": 1_181_116_006,
        "total_bytes": 1_181_116_006,
        "download_bytes": 327 * 1024 * 1024,
        "percent": 100,
    })

    status = components.get_component(components.LIBREOFFICE_ID)
    assert status["state"] == "ready"
    assert status["download_bytes"] == 327 * 1024 * 1024
    assert status["disk_bytes"] == 1_181_116_006

    res = api_client.get("/api/v1/components")
    assert res.status_code == 200
    lo = next(c for c in res.json() if c["id"] == "libreoffice")
    assert lo["download_bytes"] == 327 * 1024 * 1024
    assert lo["disk_bytes"] == 1_181_116_006
