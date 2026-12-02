"""Test per commento generale della lezione (commento_ia), nota per allegato e segnaposto cambio fonte."""
import io
import os
import wave
from unittest.mock import patch

import pymupdf as fitz
import pytest

from rt.core.idempotency import PhaseStatus, check_phase_status, compute_source_fingerprint
from rt.core.image_extract import ExtractedImage
from rt.core.lesson_paths import lesson_path
from rt.core.models import DraftUnit, Outline, OutlineMacro, OutlineUnit, Segment, SegmentsData
from rt.core.sources import add_source, load_sources, update_source
from rt.core.state import read_info_yaml
from rt.llm.client import LLMClient
from rt.llm.prompts import (
    ReviewFindingList,
    SecondPassReviewResponse,
    build_rewrite_prefix_parts,
)
from rt.pipeline.add_images import compute_image_hash, describe_new_images
from rt.pipeline.material_mapping import material_context_for_unit
from rt.pipeline.outline import _run_outline, run_outline_revision, save_outline, segments_summary
from rt.pipeline.outline_extension import extend_outline
from rt.pipeline.prepare import run_prepare
from rt.pipeline.review import _apply_second_pass_review, _review_unit, run_review_part
from rt.pipeline.rewrite import _run_rewrite
from rt.services.jobs import DbJobQueue
from rt.services.prompt_settings import lesson_comment_block
from rt.services.source_index import SourcePageMatch
from rt.services.worker import Worker
from rt.storage.export import export_zip
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


@pytest.fixture(autouse=True)
def _isolated_env(tmp_path, monkeypatch):
    home_dir = tmp_path / "env" / "home"
    home_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("HOME", str(home_dir))
    monkeypatch.setenv("USERPROFILE", str(home_dir))


@pytest.fixture
def lesson(tmp_path, monkeypatch, rt_db):
    return make_lesson(isolated_workspace(tmp_path, monkeypatch))


def _wav_bytes() -> bytes:
    stream = io.BytesIO()
    with wave.open(stream, "wb") as audio:
        audio.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        audio.writeframes(b"\0\0" * 16000)
    return stream.getvalue()


def _pdf_bytes(text: str = "Contenuto PDF") -> bytes:
    doc = fitz.open()
    doc.new_page().insert_text((50, 50), text)
    data = doc.tobytes()
    doc.close()
    return data


def _png_bytes() -> bytes:
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), "red").save(buf, format="PNG")
    return buf.getvalue()


def test_create_lesson_commento_ia_all_branches_and_validation(api_client, rt_db, tmp_path, monkeypatch):
    isolated_workspace(tmp_path, monkeypatch)

    # > 4000 caratteri -> 422
    too_long = "x" * 4001
    res_422 = api_client.post(
        "/api/v1/lessons",
        data={"date": "2026-10-12", "materia": "Biologia", "appunti": "Appunti base", "commento_ia": too_long},
    )
    assert res_422.status_code == 422

    # 1. Ramo ingest_notes (solo appunti)
    comment_notes = "  Riga uno\nRiga due: dettaglio  "
    res_notes = api_client.post(
        "/api/v1/lessons",
        data={"date": "2026-10-12", "materia": "Biologia", "appunti": "Testo appunti", "commento_ia": comment_notes},
    )
    assert res_notes.status_code == 202, res_notes.text
    assert res_notes.json()["type"] == "ingest_notes"
    job_notes = Worker(DbJobQueue(rt_db), job_types=["ingest_notes"], mock=True, on_message=lambda *_: None).run_once()
    assert job_notes is not None and job_notes.state == "succeeded"
    info_notes = read_info_yaml(lesson_path(job_notes.lesson_path, "info.yaml"))
    assert info_notes["commento_ia"] == "Riga uno\nRiga due: dettaglio"

    # 2. Ramo ingest_sources (materiali)
    comment_src = "Prima riga\nSeconda riga"
    res_src = api_client.post(
        "/api/v1/lessons",
        data={"date": "2026-10-13", "materia": "Biologia", "mock": "true", "commento_ia": comment_src},
        files=[("materiali", ("slide.pdf", _pdf_bytes(), "application/pdf"))],
    )
    assert res_src.status_code == 202, res_src.text
    assert res_src.json()["type"] == "ingest_sources"
    job_src = Worker(DbJobQueue(rt_db), job_types=["ingest_sources"], mock=True, on_message=lambda *_: None).run_once()
    assert job_src is not None and job_src.state == "succeeded"
    info_src = read_info_yaml(lesson_path(job_src.lesson_path, "info.yaml"))
    assert info_src["commento_ia"] == comment_src

    # 3. Ramo ingest_audio / run_pipeline (solo audio)
    comment_audio = "Nota audio multiriga\nSeconda riga audio"
    res_audio = api_client.post(
        "/api/v1/lessons",
        data={"date": "2026-10-14", "materia": "Biologia", "mock": "true", "run": "false", "commento_ia": comment_audio},
        files=[("audio", ("lezione.wav", _wav_bytes(), "audio/wav"))],
    )
    assert res_audio.status_code == 202, res_audio.text
    assert res_audio.json()["type"] == "ingest_audio"
    job_audio = Worker(DbJobQueue(rt_db), job_types=["ingest_audio"], mock=True, on_message=lambda *_: None).run_once()
    assert job_audio is not None and job_audio.state == "succeeded"
    info_audio = read_info_yaml(lesson_path(job_audio.lesson_path, "info.yaml"))
    assert info_audio["commento_ia"] == comment_audio

    # Commento vuoto: chiave assente in info.yaml
    res_empty = api_client.post(
        "/api/v1/lessons",
        data={"date": "2026-10-15", "materia": "Biologia", "appunti": "Solo appunti", "commento_ia": "   "},
    )
    assert res_empty.status_code == 202
    job_empty = Worker(DbJobQueue(rt_db), job_types=["ingest_notes"], mock=True, on_message=lambda *_: None).run_once()
    assert "commento_ia" not in read_info_yaml(lesson_path(job_empty.lesson_path, "info.yaml"))


def test_patch_metadata_commento_ia_set_edit_clear_and_keeps_fingerprints(api_client, lesson):
    pipeline_res = run_mock_pipeline(lesson)
    assert pipeline_res.status.value == "completed"
    lesson = pipeline_res.lesson_dir
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]

    outline_fp_before = compute_source_fingerprint(lesson, "outline")
    rewrite_fp_before = compute_source_fingerprint(lesson, "rewrite")
    build_fp_before = compute_source_fingerprint(lesson, "build")

    # Imposta (multiriga con strip)
    res_set = api_client.patch(
        f"/api/v1/lessons/{lid}/metadata",
        json={"commento_ia": "  Prima riga\nSeconda riga  "},
    )
    assert res_set.status_code == 200, res_set.text
    lesson = res_set.json()["path"]
    assert res_set.json()["commento_ia"] == "Prima riga\nSeconda riga"
    assert read_info_yaml(lesson_path(lesson, "info.yaml"))["commento_ia"] == "Prima riga\nSeconda riga"

    # Le impronte e gli stati fase NON cambiano
    assert compute_source_fingerprint(lesson, "outline") == outline_fp_before
    assert compute_source_fingerprint(lesson, "rewrite") == rewrite_fp_before
    assert compute_source_fingerprint(lesson, "build") == build_fp_before
    for ph in ("prepare", "outline", "rewrite", "build"):
        assert check_phase_status(lesson, ph)[0] == PhaseStatus.VALID

    # Modifica
    res_edit = api_client.patch(
        f"/api/v1/lessons/{lid}/metadata",
        json={"commento_ia": "Testo aggiornato"},
    )
    assert res_edit.status_code == 200
    assert res_edit.json()["commento_ia"] == "Testo aggiornato"

    # Svuota -> rimuove la chiave da info.yaml
    res_clear = api_client.patch(
        f"/api/v1/lessons/{lid}/metadata",
        json={"commento_ia": "   "},
    )
    assert res_clear.status_code == 200
    assert res_clear.json()["commento_ia"] == ""
    assert "commento_ia" not in read_info_yaml(lesson_path(lesson, "info.yaml"))
    for ph in ("prepare", "outline", "rewrite", "build"):
        assert check_phase_status(lesson, ph)[0] == PhaseStatus.VALID

    # Oltre 4000 -> 422
    assert api_client.patch(f"/api/v1/lessons/{lid}/metadata", json={"commento_ia": "a" * 4001}).status_code == 422


def test_lesson_comment_block_and_prompt_injection_across_phases(tmp_path, monkeypatch):
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson = make_lesson(root, index=False)
    run_prepare(lesson)

    # 1. Helper lesson_comment_block: vuoto se assente
    assert lesson_comment_block(lesson, "outline") == ""
    assert lesson_comment_block(lesson, "rewrite") == ""
    assert lesson_comment_block(lesson, "review") == ""

    # Cattura prompt identici senza commento vs con commento
    captured_outline = []
    orig_call = LLMClient.call_structured

    def fake_outline_call(self, **kwargs):
        if kwargs.get("response_model") is Outline:
            captured_outline.append(kwargs["prompt"])
        return orig_call(self, **kwargs)

    monkeypatch.setattr(LLMClient, "call_structured", fake_outline_call)
    _run_outline(lesson, force=True, force_mock=True)
    prompt_without = captured_outline[-1]

    # Imposta commento_ia
    from rt.core.state import update_info_yaml
    update_info_yaml(lesson_path(lesson, "info.yaml"), {"commento_ia": "Unisci le parti iniziali.\nUsa stile chiaro."})

    b_out = lesson_comment_block(lesson, "outline")
    b_rew = lesson_comment_block(lesson, "rewrite")
    b_rev = lesson_comment_block(lesson, "review")
    assert "NOTE DELLO STUDENTE SULLA LEZIONE." in b_out and "divisione in parti" in b_out
    assert "NOTE DELLO STUDENTE SULLA LEZIONE." in b_rew and "Non citare mai le note" in b_rew
    assert "NOTE DELLO STUDENTE SULLA LEZIONE." in b_rev and "Tienine conto per errori" in b_rev
    for blk in (b_out, b_rew, b_rev):
        assert "\n\nIl testo seguente è scritto dallo studente:\n«Unisci le parti iniziali.\nUsa stile chiaro.»" in blk

    # Outline e revisione outline
    _run_outline(lesson, force=True, force_mock=True)
    prompt_with = captured_outline[-1]
    assert prompt_with == prompt_without + "\n\n" + b_out

    captured_rev_history = []
    def fake_rev_call(self, **kwargs):
        if kwargs.get("history"):
            captured_rev_history.append(kwargs["history"][0]["content"])
        return orig_call(self, **kwargs)

    monkeypatch.setattr(LLMClient, "call_structured", fake_rev_call)
    run_outline_revision(lesson, "Sistema i titoli", force_mock=True)
    assert b_out in captured_rev_history[-1]

    # Extend outline
    from rt.core.segments import load_segments_json
    from rt.pipeline.outline import load_outline
    segs = load_segments_json(lesson_path(lesson, "segments.json")).segments
    prev_outline = load_outline(lesson)
    prev_outline.macro_sections[0].units[0].end_segment_id = segs[-2].id
    save_outline(prev_outline, lesson)
    extended_outline = prev_outline.model_copy(deep=True)
    extended_outline.macro_sections[0].units[0].end_segment_id = segs[-1].id
    captured_ext = []

    def fake_ext_call(self, **kwargs):
        captured_ext.append(kwargs["prompt"])
        return extended_outline

    monkeypatch.setattr(LLMClient, "call_structured", fake_ext_call)
    extend_outline(lesson, segs[:-1], mock=False)
    assert captured_ext[-1].endswith("\n\n" + b_out)

    # Rewrite: nel prefisso fisso, NON nel prompt per unità
    captured_rewrite = []
    def fake_rewrite_call(self, **kwargs):
        captured_rewrite.append((kwargs.get("prompt_prefix", ""), kwargs.get("prompt", "")))
        return orig_call(self, **kwargs)

    monkeypatch.setattr(LLMClient, "call_structured", fake_rewrite_call)
    _run_rewrite(lesson, force=True, force_mock=True)
    assert captured_rewrite
    for prefix, unit_prompt in captured_rewrite:
        assert b_rew in str(prefix)
        assert b_rew not in unit_prompt
        # Identico se rimosso
    update_info_yaml(lesson_path(lesson, "info.yaml"), {"commento_ia": None})
    captured_rewrite.clear()
    _run_rewrite(lesson, force=True, force_mock=True)
    for prefix, _ in captured_rewrite:
        assert "NOTE DELLO STUDENTE SULLA LEZIONE" not in str(prefix)
    assert str(build_rewrite_prefix_parts("SCALETTA", [], "MAT", "GLOS")) == str(
        build_rewrite_prefix_parts("SCALETTA", [], "MAT", "GLOS", notes_text="")
    )

    # Review (_review_unit e run_review_part): identico senza commento, contiene blocco con commento
    draft_unit = DraftUnit(
        unit_id="1.1",
        title="Unità 1",
        start_segment_id=segs[0].id,
        end_segment_id=segs[0].id,
        source_segment_ids=[segs[0].id],
        content="Testo della prima unità per la verifica.",
    )
    from rt.core.models import Draft
    from rt.pipeline.rewrite import save_draft
    save_draft(Draft(schema_version="1.0", lesson_id="test", units=[draft_unit]), lesson)

    captured_review = []
    def fake_review_call(self, **kwargs):
        captured_review.append(kwargs["prompt"])
        return ReviewFindingList(issues=[])

    monkeypatch.setattr(LLMClient, "call_structured", fake_review_call)
    cfg = load_config_for_test()
    _review_unit(
        client=LLMClient(force_mock=True),
        unit=draft_unit,
        idx=1,
        total_units=1,
        lesson_dir=lesson,
        seg_by_id={s.id: s for s in segs},
        st_issues_by_unit={},
        asr_llm=False,
        shadow_jev=True,
        _cfg=cfg,
        all_science_issues=[],
    )
    review_without = captured_review[-1]

    update_info_yaml(lesson_path(lesson, "info.yaml"), {"commento_ia": "Controlla i numeri."})
    b_rev = lesson_comment_block(lesson, "review")
    _review_unit(
        client=LLMClient(force_mock=True),
        unit=draft_unit,
        idx=1,
        total_units=1,
        lesson_dir=lesson,
        seg_by_id={s.id: s for s in segs},
        st_issues_by_unit={},
        asr_llm=False,
        shadow_jev=True,
        _cfg=cfg,
        all_science_issues=[],
    )
    assert captured_review[-1] == review_without + "\n\n" + b_rev

    captured_review.clear()
    run_review_part(
        lesson,
        {"unit_id": "1.1", "anchor": {"quote": "prima unità", "prefix": "Testo della ", "suffix": " per la", "start": 12, "end": 23}},
        force_mock=True,
    )
    assert captured_review[-1].endswith("\n\n" + b_rev)


def load_config_for_test():
    from rt.core.config import load_config
    return load_config()


def test_source_nota_does_not_invalidate_used_or_cache(api_client, rt_db, tmp_path, monkeypatch):
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson = make_lesson(root)
    src = add_source(lesson, "materiale", "slide.pdf", _pdf_bytes("Slide 1"))
    from rt.pipeline.source_update import _read_state, _write_state
    state = _read_state(lesson)
    state["used"] = [src.id]
    state.setdefault("sources", {})[src.id] = {"segments": [{"text_raw": "cached"}]}
    _write_state(lesson, state)

    lid = api_client.get("/api/v1/lessons").json()[0]["id"]
    res = api_client.patch(f"/api/v1/lessons/{lid}/sources/{src.id}", json={"nota": "  Slide 12 segno invertito  "})
    assert res.status_code == 200, res.text
    assert res.json()["nota"] == "Slide 12 segno invertito"

    after_state = _read_state(lesson)
    assert src.id in after_state["used"]
    assert src.id in after_state["sources"]
    assert next(s for s in load_sources(lesson) if s.id == src.id).nota == "Slide 12 segno invertito"

    # Solo nota passata anche con altre opzioni uguali non invalida
    update_source(lesson, src.id, estrai=src.estrai, nota="Nota 2")
    assert src.id in _read_state(lesson)["used"]
    assert src.id in _read_state(lesson)["sources"]


def test_source_nota_in_material_context_second_pass_and_image_description(tmp_path, monkeypatch):
    (tmp_path / "info.yaml").write_text("materia: BIO\n", encoding="utf-8")
    lesson = str(tmp_path)
    src1 = add_source(lesson, "materiale", "slide.pdf", _pdf_bytes("Pag 1"), nota="Errore di segno a pag 2")
    src2 = add_source(lesson, "materiale", "altro.pdf", _pdf_bytes("Altro"))

    # 1. material_context_for_unit: nota una sola volta per file anche con 2 pagine dello stesso file
    from rt.pipeline.material_mapping import STATE_FILE, _write_json
    _write_json(
        lesson,
        STATE_FILE,
        {
            "pages_by_macro": {},
            "pages_by_unit": {
                "1.1": [
                    {"source_id": src1.id, "source_file": "slide.pdf", "page": 1, "text": "Testo 1"},
                    {"source_id": src1.id, "source_file": "slide.pdf", "page": 2, "text": "Testo 2"},
                    {"source_id": src2.id, "source_file": "altro.pdf", "page": 1, "text": "Testo 3"},
                ]
            },
        },
    )
    ctx_text = material_context_for_unit(lesson, "1.1", "1")
    expected_line = "Nota dello studente su questo file: «Errore di segno a pag 2»"
    assert ctx_text.count(expected_line) == 1
    assert f"[Fonte: slide.pdf, pag. 1]\n{expected_line}\nTesto 1" in ctx_text
    assert "[Fonte: slide.pdf, pag. 2]\nTesto 2" in ctx_text

    # 2. Seconda passata review: nota una volta sola per file
    captured_pass2 = []
    client = LLMClient(force_mock=True)
    matches = [
        SourcePageMatch(fonte="slide.pdf", pagina=1, testo="Testo 1", da_descrizione=False, score=10.0, source_id=src1.id, nota="Errore di segno a pag 2"),
        SourcePageMatch(fonte="slide.pdf", pagina=2, testo="Testo 2", da_descrizione=False, score=9.0, source_id=src1.id, nota="Errore di segno a pag 2"),
    ]
    from rt.core.models import ScienceIssue, ScienceSeverity, ScienceType
    issue = ScienceIssue(id="iss1", type=ScienceType.ERR_CONCETTUALE, severity=ScienceSeverity.HIGH, claim="x", reason="y")
    unit = DraftUnit(unit_id="1.1", title="U", start_segment_id="seg_000001", end_segment_id="seg_000001", source_segment_ids=["seg_000001"], content="x")
    with patch("rt.services.source_index.SourceIndex.search", return_value=matches), \
         patch("rt.services.source_index.SourceIndex._build_index", lambda self: None), \
         patch.object(client, "call_structured", side_effect=lambda **kw: captured_pass2.append(kw["prompt"]) or SecondPassReviewResponse(classificazione="errore_della_rielaborazione", prova="p")):
        _apply_second_pass_review(client, [issue], unit, "", "ctx", lesson, "1.1")
    assert captured_pass2[-1].count(expected_line) == 1
    assert f"[Fonte: slide.pdf, pag. 1]\n{expected_line}\nTesto 1" in captured_pass2[-1]

    # 3. describe_new_images: aggiunge nota della fonte al prompt utente dell'immagine
    captured_img_prompts = []
    orig_call = LLMClient.call_structured

    def fake_img_call(self, **kwargs):
        captured_img_prompts.append(kwargs["prompt"])
        return orig_call(self, **kwargs)

    monkeypatch.setattr(LLMClient, "call_structured", fake_img_call)
    png = _png_bytes()
    img = ExtractedImage(image_bytes=png, source_label=f"material:{src1.id}:1", file_fingerprint=src1.impronta)
    describe_new_images(lesson, [(img, compute_image_hash(png))], lesson_context="BIO", force_mock=True)
    assert len(captured_img_prompts) == 1
    assert expected_line in captured_img_prompts[0]


def test_outline_segments_summary_source_change_placeholders(tmp_path):
    (tmp_path / "info.yaml").write_text("materia: BIO\n", encoding="utf-8")
    lesson = str(tmp_path)
    s1 = add_source(lesson, "audio", "parte1.wav", _wav_bytes())
    s2 = add_source(lesson, "audio", "parte2.wav", _wav_bytes())
    s3 = add_source(lesson, "appunti", "appunti.txt", b"Appunti extra")
    s4 = add_source(lesson, "materiale", "dispensa.pdf", _pdf_bytes())

    # Una sola fonte: identico byte per byte al vecchio formato
    single_segs = SegmentsData(segments=[
        Segment(id="seg_000001", index=1, start_seconds=0, end_seconds=5, start_formatted="00:00", end_formatted="00:05", text_raw="Primo segmento", source_file=s1.id),
        Segment(id="seg_000002", index=2, start_seconds=5, end_seconds=10, start_formatted="00:05", end_formatted="00:10", text_raw="Secondo segmento", source_file=s1.id),
    ])
    expected_single = (
        "[seg_000001] 00:00 - 00:05: Primo segmento\n"
        "[seg_000002] 00:05 - 00:10: Secondo segmento"
    )
    assert segments_summary(lesson, single_segs) == expected_single

    # Due fonti audio + appunti + materiale + fonte non trovata
    multi_segs = SegmentsData(segments=[
        Segment(id="seg_000001", index=1, start_seconds=0, end_seconds=5, start_formatted="00:00", end_formatted="00:05", text_raw="Uno", source_file=s1.id),
        Segment(id="seg_000002", index=2, start_seconds=5, end_seconds=10, start_formatted="00:05", end_formatted="00:10", text_raw="Due", source_file=s1.id),
        Segment(id="seg_000003", index=3, start_seconds=10, end_seconds=15, start_formatted="00:10", end_formatted="00:15", text_raw="Tre", source_file=s2.id),
        Segment(id="seg_000004", index=4, start_seconds=15, end_seconds=20, start_formatted="00:15", end_formatted="00:20", text_raw="Quattro", source_file=s3.id),
        Segment(id="seg_000005", index=5, start_seconds=20, end_seconds=25, start_formatted="00:20", end_formatted="00:25", text_raw="Cinque", source_file=s4.id),
        Segment(id="seg_000006", index=6, start_seconds=25, end_seconds=30, start_formatted="00:25", end_formatted="00:30", text_raw="Sei", source_file="src_missing"),
    ])
    summary = segments_summary(lesson, multi_segs)
    lines = summary.splitlines()
    assert lines[0] == f"--- Registrazione 1: {os.path.basename(s1.file)} ---"
    assert lines[1].startswith("[seg_000001]")
    assert lines[2].startswith("[seg_000002]")
    assert lines[3] == f"--- Registrazione 2: {os.path.basename(s2.file)} ---"
    assert lines[4].startswith("[seg_000003]")
    assert lines[5] == "--- Appunti: appunti.txt ---"
    assert lines[6].startswith("[seg_000004]")
    assert lines[7] == "--- Materiale: dispensa.pdf ---"
    assert lines[8].startswith("[seg_000005]")
    assert lines[9] == "--- src_missing ---"
    assert lines[10].startswith("[seg_000006]")


def test_export_and_import_rt_preserves_commento_ia_and_source_nota(api_client, lesson, rt_db):
    pipeline_res = run_mock_pipeline(lesson)
    assert pipeline_res.status.value == "completed"
    lesson = pipeline_res.lesson_dir
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]

    add_source(lesson, "materiale", "slide.pdf", _pdf_bytes("Slide"), nota="Nota allegato export")
    patch_res = api_client.patch(
        f"/api/v1/lessons/{lid}/metadata",
        json={"commento_ia": "Commento generale\nsu più righe"},
    )
    assert patch_res.status_code == 200
    lesson = patch_res.json()["path"]

    archive_bytes = export_zip(lesson, scope="all")
    # Rimuovi la lezione originale e reimporta dal .rt/.zip
    assert api_client.delete(f"/api/v1/lessons/{lid}").status_code == 204
    res = api_client.post(
        "/api/v1/lessons/import-zip",
        files=[("archives", ("lezione.rt", archive_bytes, "application/zip"))],
    )
    assert res.status_code == 202, res.text
    job = Worker(DbJobQueue(rt_db), worker_id="rt-import-worker").run_once()
    assert job is not None and job.state == "succeeded", job.error

    new_lid = job.result["results"][0]["lesson_id"]
    detail = api_client.get(f"/api/v1/lessons/{new_lid}").json()
    assert detail["commento_ia"] == "Commento generale\nsu più righe"
    sources_res = api_client.get(f"/api/v1/lessons/{new_lid}/sources").json()
    mat = next(s for s in sources_res["sources"] if s["nome"] == "slide.pdf")
    assert mat["nota"] == "Nota allegato export"


def test_create_lesson_opzioni_and_archive_add_to_lesson_preserve_nota(api_client, rt_db, tmp_path, monkeypatch):
    import json
    from rt.core import archive as archive_mod
    from rt.core.materials import material_context_parts

    isolated_workspace(tmp_path, monkeypatch)
    pdf = _pdf_bytes("Testo archivio")
    res = api_client.post(
        "/api/v1/lessons",
        data={
            "date": "2026-10-16",
            "materia": "Biologia",
            "mock": "true",
            "opzioni": json.dumps({"slide.pdf": {"nota": "Nota da opzioni create_lesson"}}),
        },
        files=[("materiali", ("slide.pdf", pdf, "application/pdf"))],
    )
    assert res.status_code == 202, res.text
    job = Worker(DbJobQueue(rt_db), job_types=["ingest_sources"], mock=True, on_message=lambda *_: None).run_once()
    assert job is not None and job.state == "succeeded"
    lesson = job.lesson_path
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]
    sources = load_sources(lesson)
    assert sources[0].nota == "Nota da opzioni create_lesson"

    # Anche archive add-to-lesson salva la nota, e material_context_parts la include una volta per file
    other_pdf = _pdf_bytes("Secondo materiale archivio")
    other_path = tmp_path / "extra.pdf"
    other_path.write_bytes(other_pdf)
    entry = archive_mod.register_file(str(other_path), nome="extra.pdf", tipo="slide")
    add_res = api_client.post(
        f"/api/v1/archive/{entry['impronta']}/add-to-lesson",
        json={"lesson_id": lid, "uso": "contesto", "estrai": "testo", "nota": "Nota da archivio"},
    )
    assert add_res.status_code == 201, add_res.text
    assert add_res.json()["nota"] == "Nota da archivio"

    # Appunti secondari in material_context_parts
    add_source(lesson, "appunti", "extra.txt", b"Appunti secondari", nota="Nota appunti")
    parts = material_context_parts(lesson, mock=True, include_materials=True)
    joined = "\n".join(parts)
    assert joined.count("Nota dello studente su questo file: «Nota da archivio»") == 1



def test_info_yaml_multiline_comment_keeps_line_parser_values(tmp_path):
    """Il commento multiriga si scrive come stringa JSON su una riga: gli altri valori non quotati
    (es. nomi di file con # o [ ]) restano letti come prima."""
    from rt.core.state import info_yaml_line, read_info_yaml, update_info_yaml
    path = tmp_path / "info.yaml"
    path.write_text("file_audio: [2026-11-25] Lezione #3.m4a\nmateria: BIO\n"
                    + info_yaml_line("commento_ia", 'Riga "uno"\nRiga due: l\'altra'), encoding="utf-8")
    info = read_info_yaml(str(path))
    assert info["file_audio"] == "[2026-11-25] Lezione #3.m4a"
    assert info["commento_ia"] == 'Riga "uno"\nRiga due: l\'altra'
    update_info_yaml(str(path), {"commento_ia": None})
    assert "commento_ia" not in read_info_yaml(str(path))
    assert read_info_yaml(str(path))["file_audio"] == "[2026-11-25] Lezione #3.m4a"


def test_outline_segments_summary_merged_audio_parts(tmp_path):
    """Audio unito (unisci=true, il predefinito): segnaposto a ogni giunzione tra le registrazioni."""
    (tmp_path / "info.yaml").write_text("materia: BIO\n", encoding="utf-8")
    lesson = str(tmp_path)
    merged = add_source(lesson, "audio", "audio completo.m4a", _wav_bytes(), parti=[
        {"nome": "reg1.m4a", "durata_s": 10.0}, {"nome": "reg2.m4a", "durata_s": 10.0}])

    def seg(i, start, text):
        return Segment(id=f"seg_{i:06d}", index=i, start_seconds=start, end_seconds=start + 4,
                       start_formatted=f"00:{start:02d}", end_formatted=f"00:{start + 4:02d}",
                       text_raw=text, source_file=merged.id)

    lines = segments_summary(lesson, SegmentsData(segments=[
        seg(1, 0, "Uno"), seg(2, 5, "Due"), seg(3, 10, "Tre"), seg(4, 15, "Quattro")])).splitlines()
    assert lines[0] == "--- Registrazione 1: reg1.m4a ---"
    assert lines[3] == "--- Registrazione 2: reg2.m4a ---"
    assert lines[4].startswith("[seg_000003]")
    assert len(lines) == 6
