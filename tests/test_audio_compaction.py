"""Test per AU2d: alleggerimento audio delle lezioni e pulizia orfani."""
import json
import os
from unittest.mock import patch

from rt.core.idempotency import compute_file_sha256
from rt.core.source_selection import selection
from rt.core.sources import Source, _save, load_sources
from rt.pipeline.source_update import _write_state, prepare_source_update, sources_pending
from rt.services.audio_compaction import compact_audio_lessons, preview_compact_audio
from rt.storage import fs


def _setup_mock_lesson(lesson_dir):
    fs.makedirs(os.path.join(lesson_dir, "sources"), exist_ok=True)
    wav_path = os.path.join(lesson_dir, "sources", "registrazione.wav")
    with fs.open(wav_path, "wb") as f:
        f.write(b"RIFF" + b"\x00" * 2000)

    # Crea orphan audio file
    orphan_path = os.path.join(lesson_dir, "audio-abcdef1234567890abcdef1234567890.m4a")
    with fs.open(orphan_path, "wb") as f:
        f.write(b"ORPHAN_MERGED_AUDIO" * 50)

    # Info yaml
    info_path = os.path.join(lesson_dir, "info.yaml")
    with fs.open(info_path, "w", encoding="utf-8") as f:
        f.write("titolo: Lezione Test\nfile_audio: sources/registrazione.wav\n")

    # Sources.json
    s1 = Source(
        id="src_000001",
        file="sources/registrazione.wav",
        nome="registrazione.wav",
        tipo="audio",
        ordine=1,
        aggiunta_il="2026-01-01T10:00:00Z",
        impronta=compute_file_sha256(wav_path),
    )
    _save(lesson_dir, [s1])

    # source_update.json
    state = {
        "next_segment": 2,
        "used": ["src_000001"],
        "principale": "src_000001",
        "sources": {
            "src_000001": {
                "segments": [
                    {
                        "id": "seg_000001",
                        "index": 1,
                        "start_seconds": 0.0,
                        "end_seconds": 5.0,
                        "start_formatted": "00:00",
                        "end_formatted": "00:05",
                        "text_raw": "Trascrizione esistente",
                        "flags": [],
                    }
                ],
                "duration": 5.0,
                "fingerprint": s1.impronta,
            }
        },
    }
    _write_state(lesson_dir, state)

    # segments.json
    from rt.core.models import Segment
    from rt.core.segments import save_segments_json
    save_segments_json(
        [Segment(id="seg_000001", index=1, start_seconds=0.0, end_seconds=5.0,
                 start_formatted="00:00", end_formatted="00:05",
                 text_raw="Trascrizione esistente", flags=[])],
        os.path.join(lesson_dir, "segments.json"),
        lesson_id="test",
        audio_duration_seconds=5.0,
    )

    # History version con una fonte tolta in .wav
    hist_dir = os.path.join(lesson_dir, "history", "v1")
    fs.makedirs(hist_dir, exist_ok=True)
    hist_wav_path = os.path.join(lesson_dir, "sources", "vecchio_rimosso.wav")
    with fs.open(hist_wav_path, "wb") as f:
        f.write(b"RIFF" + b"\x00" * 1500)
    with fs.open(os.path.join(hist_dir, "sources.json"), "w", encoding="utf-8") as f:
        json.dump([
            {
                "id": "src_000002",
                "file": "sources/vecchio_rimosso.wav",
                "nome": "vecchio_rimosso.wav",
                "tipo": "audio",
                "ordine": 1,
                "aggiunta_il": "2026-01-01T10:00:00Z",
                "impronta": compute_file_sha256(hist_wav_path),
            }
        ], f)


def test_compact_audio_preview_and_conversion(tmp_path):
    lesson_dir = str(tmp_path / "lezione1")
    _setup_mock_lesson(lesson_dir)

    preview = preview_compact_audio([lesson_dir])
    assert preview["file_convertibili"] == 2
    assert preview["file_orfani"] == 1
    assert preview["spazio_stimato_liberato"] > 0

    assert not sources_pending(lesson_dir)
    sel_before = selection(lesson_dir)

    def fake_transcode(in_path, out_path):
        with fs.open(out_path, "wb") as out_f:
            out_f.write(b"M4A_COMPACTED_AUDIO_BYTES")
        return True

    with patch("rt.services.audio_compaction.transcode_audio_for_storage", side_effect=fake_transcode):
        res = compact_audio_lessons([lesson_dir])

    assert res["file_convertiti"] == 2
    assert res["file_orfani_cancellati"] == 1

    # File originali eliminati, file m4a presenti
    assert not fs.isfile(os.path.join(lesson_dir, "sources", "registrazione.wav"))
    assert fs.isfile(os.path.join(lesson_dir, "sources", "registrazione.m4a"))
    assert not fs.isfile(os.path.join(lesson_dir, "sources", "vecchio_rimosso.wav"))
    assert fs.isfile(os.path.join(lesson_dir, "sources", "vecchio_rimosso.m4a"))
    assert not fs.isfile(os.path.join(lesson_dir, "audio-abcdef1234567890abcdef1234567890.m4a"))

    # Verifica fonti e info.yaml
    sources = load_sources(lesson_dir)
    assert len(sources) == 1
    s = sources[0]
    assert s.file == "sources/registrazione.m4a"
    assert s.impronta == compute_file_sha256(os.path.join(lesson_dir, "sources", "registrazione.m4a"))

    from rt.core.state import read_info_yaml
    info = read_info_yaml(os.path.join(lesson_dir, "info.yaml"))
    assert info.get("file_audio") == "sources/registrazione.m4a"

    # sources_pending e selection non cambiano
    assert not sources_pending(lesson_dir)
    sel_after = selection(lesson_dir)
    assert sel_after == sel_before

    # prepare_source_update non deve ritrascrivere
    with patch("rt.pipeline.source_update._transcribe") as mock_transcribe:
        prepare_source_update(lesson_dir, mock=True)
        assert not mock_transcribe.called
    assert not sources_pending(lesson_dir)


def test_compact_audio_failure_retains_original(tmp_path):
    lesson_dir = str(tmp_path / "lezione_fail")
    _setup_mock_lesson(lesson_dir)

    def fail_transcode(in_path, out_path):
        return False

    with patch("rt.services.audio_compaction.transcode_audio_for_storage", side_effect=fail_transcode):
        res = compact_audio_lessons([lesson_dir])

    assert res["file_convertiti"] == 0
    # Originale conservato
    assert fs.isfile(os.path.join(lesson_dir, "sources", "registrazione.wav"))
    sources = load_sources(lesson_dir)
    assert sources[0].file == "sources/registrazione.wav"


def test_compact_audio_api_endpoints(api_client, tmp_path, monkeypatch):
    lesson_dir = str(tmp_path / "lezione_api")
    _setup_mock_lesson(lesson_dir)

    monkeypatch.setattr("rt.services.audio_compaction.all_lessons_list", lambda explicit=None: [lesson_dir])

    # Preview GET
    resp = api_client.get("/api/v1/system/compact-audio/preview")
    assert resp.status_code == 200
    data = resp.json()
    assert data["file_convertibili"] == 2
    assert data["file_orfani"] == 1
    assert data["spazio_stimato_liberato"] > 0

    # Start POST
    post_resp = api_client.post("/api/v1/system/compact-audio")
    assert post_resp.status_code == 202
    job_info = post_resp.json()
    assert job_info["type"] == "compact_audio"
    assert job_info["state"] in ("queued", "running", "done")


def test_preview_skips_registered_lesson_without_info(tmp_path, monkeypatch):
    """Una lezione nel DB senza info.yaml (resto di una prova in /tmp) non manda in 500 l'anteprima."""
    lesson_dir = str(tmp_path / "lezione1")
    _setup_mock_lesson(lesson_dir)
    ghost = tmp_path / "fantasma"
    (ghost / "_state").mkdir(parents=True)
    monkeypatch.setattr("rt.services.audio_compaction.known_lesson_dirs", lambda: [lesson_dir, str(ghost)])
    monkeypatch.setattr("rt.services.audio_compaction.lessons_root", lambda: str(tmp_path / "vuota"))
    assert preview_compact_audio()["file_convertibili"] == 2


def test_compact_audio_removes_unreferenced_raw_wav_flac_keeps_recall_clips_and_history(tmp_path, monkeypatch):
    from rt.db.engine import get_database, reset_database_cache
    from rt.services import data_service

    data_dir = tmp_path / "data"
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.delenv("RT_DATABASE_URL", raising=False)
    reset_database_cache()
    data_service.init_data_dir(say=lambda _m: None)
    get_database(create=True)

    try:
        lesson_dir = fs.create_db_lesson(str(tmp_path / "lessons" / "lezione_db"))
        with fs.open(os.path.join(lesson_dir, "audio completo.m4a"), "wb") as f:
            f.write(b"M4A_MAIN" * 20)
        with fs.open(os.path.join(lesson_dir, "info.yaml"), "w", encoding="utf-8") as f:
            f.write("titolo: Lezione DB\nfile_audio: audio completo.m4a\n")
        _save(lesson_dir, [
            Source(
                id="src_000001",
                file="audio completo.m4a",
                tipo="audio",
                ordine=1,
                aggiunta_il="2026-01-01T10:00:00Z",
                impronta=compute_file_sha256(os.path.join(lesson_dir, "audio completo.m4a")),
            )
        ])

        # Registrazioni grezze non referenziate (da mostrare in anteprima ed eliminare con fs.remove)
        raw_wav = os.path.join(lesson_dir, "01_registratore.wav")
        raw_flac = os.path.join(lesson_dir, "grezzi", "02_registratore.flac")
        with fs.open(raw_wav, "wb") as f:
            f.write(b"WAV_RAW" * 100)
        with fs.open(raw_flac, "wb") as f:
            f.write(b"FLAC_RAW" * 100)

        # Esclusi: recall_audio_clips/ e history/
        clip_wav = os.path.join(lesson_dir, "recall_audio_clips", "q1.wav")
        hist_wav = os.path.join(lesson_dir, "history", "v1", "backup.wav")
        with fs.open(clip_wav, "wb") as f:
            f.write(b"CLIP" * 50)
        with fs.open(hist_wav, "wb") as f:
            f.write(b"HIST" * 50)

        # Anche una sottocartella history/v1/sources.json che cita un file fuori history
        hist_ref_wav = os.path.join(lesson_dir, "sources", "storico.wav")
        with fs.open(hist_ref_wav, "wb") as f:
            f.write(b"HIST_REF" * 50)
        with fs.open(os.path.join(lesson_dir, "history", "v1", "sources.json"), "w", encoding="utf-8") as f:
            json.dump([{"id": "src_old", "file": "sources/storico.wav", "tipo": "appunti"}], f)

        expected_raw_bytes = fs.getsize(raw_wav) + fs.getsize(raw_flac)
        preview = preview_compact_audio([lesson_dir])
        assert preview["file_grezzi"] == 2
        assert preview["bytes_grezzi"] == expected_raw_bytes
        assert preview["spazio_stimato_liberato"] >= expected_raw_bytes

        res = compact_audio_lessons([lesson_dir])
        assert res["file_grezzi_cancellati"] == 2
        assert res["bytes_liberati"] >= expected_raw_bytes

        assert not fs.isfile(raw_wav)
        assert not fs.isfile(raw_flac)
        assert fs.isfile(os.path.join(lesson_dir, "audio completo.m4a"))
        assert fs.isfile(clip_wav)
        assert fs.isfile(hist_wav)
        assert fs.isfile(hist_ref_wav)
    finally:
        reset_database_cache()


def test_compact_images_assets_and_archive_updates_all_references(tmp_path, monkeypatch):
    import io
    import random
    from PIL import Image, ImageDraw
    from rt.core import archive
    from rt.core.idempotency import PhaseStatus, check_phase_status, record_phase_fingerprint
    from rt.core.manifest import init_or_update_manifest
    from rt.core.models import Draft, DraftUnit, Outline, OutlineMacro, OutlineUnit, Segment
    from rt.core.segments import save_segments_json
    from rt.db.engine import get_database, reset_database_cache
    from rt.pipeline.add_images import load_image_descriptions
    from rt.pipeline.image_placement import save_image_placement
    from rt.pipeline.outline import save_outline
    from rt.pipeline.rewrite import save_draft
    from rt.services import data_service

    data_dir = tmp_path / "data"
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.delenv("RT_DATABASE_URL", raising=False)
    reset_database_cache()
    data_service.init_data_dir(say=lambda _m: None)
    get_database(create=True)

    def make_png(width: int, height: int) -> bytes:
        im = Image.new("RGB", (width, height))
        px = im.load()
        for y in range(height):
            for x in range(width):
                px[x, y] = (
                    (x * 255 // max(1, width) + (y % 7)) % 256,
                    (y * 255 // max(1, height) + (x % 5)) % 256,
                    ((x + y) * 128 // max(1, width + height)) % 256,
                )
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        return buf.getvalue()

    try:
        lesson_dir = fs.create_db_lesson(str(tmp_path / "lessons" / "lezione_img"))
        with fs.open(os.path.join(lesson_dir, "info.yaml"), "w", encoding="utf-8") as f:
            f.write("titolo: Lezione Immagini\nmateria: FISICA\ndata: 2026-10-20\n")

        big_png = make_png(300, 200)
        tiny_png = make_png(32, 32)
        with fs.open(os.path.join(lesson_dir, "assets", "images", "abcd1234.png"), "wb") as f:
            f.write(big_png)
        with fs.open(os.path.join(lesson_dir, "assets", "images", "tiny.png"), "wb") as f:
            f.write(tiny_png)

        img_hash = "a" * 64
        tiny_hash = "b" * 64
        desc_payload = {
            img_hash: {"filename": "assets/images/abcd1234.png", "source": "editor:slide.png", "alt_text": "Figura 1"},
            tiny_hash: {"filename": "assets/images/tiny.png", "source": "editor:icon.png", "alt_text": "Icona"},
        }
        with fs.open(os.path.join(lesson_dir, "assets", "images", "descriptions.json"), "w", encoding="utf-8") as f:
            json.dump(desc_payload, f)
        save_image_placement(lesson_dir, {"1": [img_hash]}, False, units={"1.1": [img_hash]})

        seg = Segment(id="seg_000001", index=1, start_seconds=0.0, end_seconds=10.0,
                      start_formatted="00:00", end_formatted="00:10", text_raw="Testo", flags=[])
        save_segments_json([seg], os.path.join(lesson_dir, "segments.json"), lesson_id="lezione_img", audio_duration_seconds=10.0)
        with fs.open(os.path.join(lesson_dir, "transcript_normalized.md"), "w", encoding="utf-8") as f:
            f.write("[00:00] Testo\n")
        outline = Outline(lesson_title="Lezione Immagini", macro_sections=[
            OutlineMacro(id="1", title="Intro", units=[OutlineUnit(id="1.1", title="Base", start_segment_id="seg_000001", end_segment_id="seg_000001")])
        ])
        save_outline(outline, lesson_dir)
        draft = Draft(units=[DraftUnit(
            unit_id="1.1", title="Base",
            start_segment_id="seg_000001", end_segment_id="seg_000001",
            content="Testo con ![Fig](assets/images/abcd1234.png#w=240) e ![Icona](assets/images/tiny.png).",
            source_segment_ids=["seg_000001"],
        )])
        save_draft(draft, lesson_dir)
        with fs.open(os.path.join(lesson_dir, "rielaborato.md"), "w", encoding="utf-8") as f:
            f.write("## 1. Intro\n![Fig](assets/images/abcd1234.png)\n")
        with fs.open(os.path.join(lesson_dir, "pre-elaborato.md"), "w", encoding="utf-8") as f:
            f.write("## 1. Intro\n")
        with fs.open(os.path.join(lesson_dir, "Errori concettuali.md"), "w", encoding="utf-8") as f:
            f.write("## Errori concettuali\n")
        with fs.open(os.path.join(lesson_dir, "Lezione Immagini.md"), "w", encoding="utf-8") as f:
            f.write("## 1. Intro\n![Fig](assets/images/abcd1234.png)\n")

        # Anche in history/
        hist_dir = os.path.join(lesson_dir, "history", "v1")
        with fs.open(os.path.join(hist_dir, "assets", "images", "descriptions.json"), "w", encoding="utf-8") as f:
            json.dump(desc_payload, f)
        with fs.open(os.path.join(hist_dir, "draft.json"), "w", encoding="utf-8") as f:
            json.dump({"units": [{"unit_id": "1.1", "content": "Vecchia ![Fig](assets/images/abcd1234.png)"}]}, f)
        with fs.open(os.path.join(hist_dir, "rielaborato.md"), "w", encoding="utf-8") as f:
            f.write("![Fig](assets/images/abcd1234.png)\n")

        init_or_update_manifest(lesson_dir, "lezione_img", "2026-10-20", "FISICA", "completed")
        from rt.core.idempotency import compute_source_fingerprint
        record_phase_fingerprint(
            lesson_dir, "prepare",
            compute_source_fingerprint(lesson_dir, "prepare"),
            artifact_fingerprints={"segments.json": compute_file_sha256(os.path.join(lesson_dir, "segments.json"))},
        )
        record_phase_fingerprint(
            lesson_dir, "outline",
            compute_source_fingerprint(lesson_dir, "outline"),
            artifact_fingerprints={"outline.json": compute_file_sha256(os.path.join(lesson_dir, "outline.json"))},
        )
        record_phase_fingerprint(
            lesson_dir, "rewrite",
            compute_source_fingerprint(lesson_dir, "rewrite"),
            artifact_fingerprints={"draft.json": compute_file_sha256(os.path.join(lesson_dir, "draft.json"))},
        )
        record_phase_fingerprint(
            lesson_dir, "build",
            compute_source_fingerprint(lesson_dir, "build"),
            artifact_fingerprints={"rielaborato.md": compute_file_sha256(os.path.join(lesson_dir, "rielaborato.md"))},
        )
        assert check_phase_status(lesson_dir, "rewrite")[0] == PhaseStatus.VALID
        assert check_phase_status(lesson_dir, "build")[0] == PhaseStatus.VALID

        # Voce in archivio/ con page-1-1.png + originale.png
        orig_file = tmp_path / "slide.png"
        orig_file.write_bytes(big_png)
        meta = archive.register_file(str(orig_file), nome="slide.png", tipo="immagine")
        sha = meta["impronta"]
        entry = archive.entry_dir(sha)
        (os.path.join(entry, "page-1-1.png"))
        with open(os.path.join(entry, "page-1-1.png"), "wb") as f:
            f.write(big_png)
        archive.write_json(os.path.join(entry, "pages.json"), {
            "impronta": sha,
            "pages": [{"numero": 1, "testo": "Pagina", "immagini": ["page-1-1.png"]}],
        })
        archive.write_json(os.path.join(entry, "page-1.json"), {
            "numero": 1, "testo": "Pagina", "immagini": ["page-1-1.png"],
        })

        monkeypatch.setattr("rt.services.audio_compaction.all_lessons_list", lambda explicit=None: [lesson_dir])

        preview = preview_compact_audio()
        assert preview["immagini_png"] == 3  # abcd1234.png, tiny.png, archivio page-1-1.png
        assert preview["bytes_immagini_png"] > 0

        res = compact_audio_lessons()
        assert res["immagini_convertite"] == 2  # tiny.png resta PNG
        assert res["bytes_liberati"] > 0

        # File in assets/images
        assert not fs.isfile(os.path.join(lesson_dir, "assets", "images", "abcd1234.png"))
        assert fs.isfile(os.path.join(lesson_dir, "assets", "images", "abcd1234.webp"))
        assert fs.isfile(os.path.join(lesson_dir, "assets", "images", "tiny.png"))

        # Riferimenti aggiornati nella lezione e in history
        descs = load_image_descriptions(lesson_dir)
        assert descs[img_hash]["filename"] == "assets/images/abcd1234.webp"
        assert descs[tiny_hash]["filename"] == "assets/images/tiny.png"
        with fs.open(os.path.join(lesson_dir, "draft.json"), "r", encoding="utf-8") as f:
            draft_text = f.read()
        assert "assets/images/abcd1234.webp#w=240" in draft_text
        assert "assets/images/tiny.png" in draft_text
        with fs.open(os.path.join(lesson_dir, "rielaborato.md"), "r", encoding="utf-8") as f:
            assert "assets/images/abcd1234.webp" in f.read()
        with fs.open(os.path.join(lesson_dir, "Lezione Immagini.md"), "r", encoding="utf-8") as f:
            assert "assets/images/abcd1234.webp" in f.read()
        with fs.open(os.path.join(hist_dir, "assets", "images", "descriptions.json"), "r", encoding="utf-8") as f:
            assert json.load(f)[img_hash]["filename"] == "assets/images/abcd1234.webp"
        with fs.open(os.path.join(hist_dir, "draft.json"), "r", encoding="utf-8") as f:
            assert "assets/images/abcd1234.webp" in f.read()
        with fs.open(os.path.join(hist_dir, "rielaborato.md"), "r", encoding="utf-8") as f:
            assert "assets/images/abcd1234.webp" in f.read()

        # Stato delle fasi resta VALID
        assert check_phase_status(lesson_dir, "rewrite")[0] == PhaseStatus.VALID
        assert check_phase_status(lesson_dir, "build")[0] == PhaseStatus.VALID

        # File e riferimenti in archivio/
        assert os.path.isfile(os.path.join(entry, "originale.png"))  # originale intatto
        assert not os.path.exists(os.path.join(entry, "page-1-1.png"))
        assert os.path.isfile(os.path.join(entry, "page-1-1.webp"))
        assert archive.read_json(os.path.join(entry, "pages.json"))["pages"][0]["immagini"] == ["page-1-1.webp"]
        assert archive.read_json(os.path.join(entry, "page-1.json"))["immagini"] == ["page-1-1.webp"]
    finally:
        reset_database_cache()
