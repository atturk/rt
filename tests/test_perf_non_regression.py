"""Test di non regressione per le prestazioni (P1-P6)."""
from __future__ import annotations

import copy
import json
import os
from datetime import datetime, timezone

from rt.core import idempotency
from rt.core.lesson_paths import lesson_path
from rt.core.models import (
    Draft,
    DraftUnit,
    Manifest,
    Outline,
    OutlineMacro,
    OutlineUnit,
    RecallAnswer,
    RecallBank,
    RecallQuestion,
    RecallQuestionStatus,
    RecallQuestionType,
    Segment,
    SegmentsData,
)
from rt.core import sources as sources_mod
from rt.core.sources import Source
from rt.core.timestamp import format_timestamp
from rt.pipeline import recall as recall_pipeline
from rt.pipeline import source_update
from rt.services import lesson_service, recall_context, recall_service, recall_units, unit_relevance
from rt.storage import fs
from tests.api_support import isolated_workspace, make_lesson


def _build_large_lesson(root: str, *, with_classifier: bool = True) -> str:
    """Crea una lezione finta con 30 unità, 150 domande e source_update.json."""
    lesson_dir = make_lesson(root)
    segments = []
    macro_units = []
    draft_units = []
    for i in range(1, 31):
        uid = f"1.{i}"
        seg_id = f"seg_{i:06d}"
        start_s = float((i - 1) * 10)
        end_s = start_s + 9.0
        segments.append(
            Segment(
                id=seg_id,
                index=i,
                start_seconds=start_s,
                end_seconds=end_s,
                start_formatted=format_timestamp(start_s),
                end_formatted=format_timestamp(end_s),
                text_raw=f"Contenuto del segmento {i}.",
            )
        )
        macro_units.append(
            OutlineUnit(
                id=uid,
                title=f"Unità {i}",
                start_segment_id=seg_id,
                end_segment_id=seg_id,
                key_concepts=[f"concetto {i}"],
            )
        )
        draft_units.append(
            DraftUnit(
                unit_id=uid,
                title=f"Unità {i}",
                start_segment_id=seg_id,
                end_segment_id=seg_id,
                source_segment_ids=[seg_id],
                content=f"Testo rielaborato dell'unità {i}.",
            )
        )

    seg_path = lesson_path(lesson_dir, "segments.json")
    with fs.open(seg_path, "w", encoding="utf-8") as f:
        json.dump(SegmentsData(segments=segments, audio_duration_seconds=300.0).model_dump(mode="json"), f)
    with fs.open(lesson_path(lesson_dir, "transcript_normalized.md"), "w", encoding="utf-8") as f:
        f.write("# Trascritto\n")

    outline = Outline(
        lesson_title="Lezione di prova prestazioni",
        macro_sections=[OutlineMacro(id="1", title="Modulo unico", units=macro_units)],
    )
    with fs.open(lesson_path(lesson_dir, "outline.json"), "w", encoding="utf-8") as f:
        json.dump(outline.model_dump(mode="json"), f)

    draft = Draft(units=draft_units)
    with fs.open(lesson_path(lesson_dir, "draft.json"), "w", encoding="utf-8") as f:
        json.dump(draft.model_dump(mode="json"), f)

    md_lines = ["# Lezione di prova prestazioni\n"]
    for u in draft_units:
        md_lines.append(f"### {u.unit_id} {u.title}\n\n00:00\n\n{u.content}\n")
    doc_text = "\n".join(md_lines)
    for name in ("pre-elaborato.md", "rielaborato.md", "Errori concettuali.md"):
        with fs.open(lesson_path(lesson_dir, name), "w", encoding="utf-8") as f:
            f.write(doc_text)

    now_iso = datetime.now(timezone.utc).isoformat()
    manifest = Manifest(
        lesson_id="1",
        lesson_dir=lesson_dir,
        date="2026-09-05",
        subject="FISIOLOGIA",
        segment_count=len(segments),
        current_state="completato",
        created_at=now_iso,
        updated_at=now_iso,
        phase_records={
            "prepare": {"status": "VALID"},
            "outline": {"status": "VALID"},
            "rewrite": {"status": "VALID", "completed_items": [u.unit_id for u in draft_units]},
            "build": {"status": "VALID"},
        },
    )
    from rt.core.manifest import save_manifest
    save_manifest(manifest, lesson_dir)

    source_update._write_state(
        lesson_dir,
        {
            "next_segment": 31,
            "sources": {"src_000001": {"file": "lezione.m4a", "segment_ids": [s.id for s in segments]}},
            "unit_changed_at": {f"1.{i}": "2026-09-04T10:00:00+00:00" for i in range(1, 31)},
        },
    )

    questions = []
    answers = []
    for idx in range(1, 151):
        uid = f"1.{((idx - 1) % 30) + 1}"
        qtype = (RecallQuestionType.QUIZ, RecallQuestionType.MIRATA, RecallQuestionType.VASTA)[idx % 3]
        qid = f"recall_{idx:06d}"
        status = RecallQuestionStatus.ANSWERED if idx <= 50 else RecallQuestionStatus.PENDING
        questions.append(
            RecallQuestion(
                id=qid,
                type=qtype,
                unit_ids=[uid],
                question_text=f"Domanda {idx} su {uid}?",
                options=["A", "B", "C", "D"] if qtype == RecallQuestionType.QUIZ else None,
                correct_index=0 if qtype == RecallQuestionType.QUIZ else None,
                pregenerated_material="Spiegazione" if qtype != RecallQuestionType.MIRATA else None,
                status=status,
                created_at="2026-09-05T12:00:00+00:00",
            )
        )
        if status == RecallQuestionStatus.ANSWERED:
            answers.append(
                RecallAnswer(
                    question_id=qid,
                    answer_text="A",
                    outcome="corretta",
                    answered_at="2026-09-05T12:05:00+00:00",
                )
            )
    recall_pipeline.save_recall_bank(RecallBank(questions=questions, answers=answers), lesson_dir)

    if with_classifier:
        records = {}
        for u in draft_units:
            records[u.unit_id] = {
                "text_hash": unit_relevance._unit_hash(u, lesson_dir),
                "config_hash": "dummy",
                "prediction": "didactic",
                "mapped": True,
                "answer": {"type": "score", "score": 2.0, "confidence": 0.95},
            }
        unit_relevance._save(lesson_dir, records, "draft")
        unit_relevance._save(lesson_dir, records, "resolved")

    return lesson_dir


def test_p6_no_repeated_source_update_or_lesson_context_reads(tmp_path, monkeypatch, rt_db):
    """P6: lezione con 150 domande e 30 unità non rilegge source_update.json né ricalcola lesson_context più di 1 volta."""
    from rt.core.config import ClassifierConfig, ClassifierJobConfig, CustomQuestionType, RTConfig, RecallConfig

    root = isolated_workspace(tmp_path, monkeypatch)
    cfg = RTConfig(
        classifier=ClassifierConfig(
            model="typesafe/jev-1.14",
            jobs={"relevance": ClassifierJobConfig(mode="pipeline", model="typesafe/jev-1.14")},
        ),
        recall=RecallConfig(
            custom_types=[
                CustomQuestionType(
                    id="caso-clinico",
                    nome="Caso clinico",
                    materie=["FISIOLOGIA"],
                    cerca="Casi",
                    chiedi="Chiedi",
                )
            ]
        ),
    )
    monkeypatch.setattr("rt.core.config.load_config", lambda *_a, **_kw: cfg)
    monkeypatch.setattr(unit_relevance, "load_config", lambda *_a, **_kw: cfg)
    import rt.services.custom_question_types as cqt
    monkeypatch.setattr(cqt, "load_config", lambda *_a, **_kw: cfg)

    lesson_dir = _build_large_lesson(root, with_classifier=True)

    counts = {"source_open": 0, "read_state": 0, "lesson_context": 0}
    real_open = fs.open
    real_read_state = source_update._read_state
    real_lesson_context = recall_context.lesson_context

    def spy_open(path, *args, **kwargs):
        if os.path.basename(os.fspath(path)) == "source_update.json":
            counts["source_open"] += 1
        return real_open(path, *args, **kwargs)

    def spy_read_state(*args, **kwargs):
        counts["read_state"] += 1
        return real_read_state(*args, **kwargs)

    def spy_lesson_context(*args, **kwargs):
        counts["lesson_context"] += 1
        return real_lesson_context(*args, **kwargs)

    monkeypatch.setattr(fs, "open", spy_open)
    monkeypatch.setattr(source_update, "_read_state", spy_read_state)
    monkeypatch.setattr(recall_context, "lesson_context", spy_lesson_context)
    monkeypatch.setattr(unit_relevance, "lesson_context", spy_lesson_context)

    for label, fn in (
        ("recall_history", lambda: recall_service.recall_history(lesson_dir)),
        ("selection_view", lambda: recall_units.selection_view(lesson_dir)),
        ("next_question_for", lambda: recall_service.next_question_for(lesson_dir, "mista")),
        ("lesson_document", lambda: lesson_service.lesson_document(lesson_dir)),
    ):
        counts["source_open"] = 0
        counts["read_state"] = 0
        counts["lesson_context"] = 0
        with source_update._state_cache_lock:
            source_update._state_cache.clear()
        fn()
        assert counts["source_open"] <= 1, f"{label}: source_update.json aperto {counts['source_open']} volte"
        assert counts["read_state"] <= 1, f"{label}: _read_state chiamato {counts['read_state']} volte"
        assert counts["lesson_context"] <= 1, f"{label}: lesson_context chiamato {counts['lesson_context']} volte"


def test_p2_next_question_endpoint_calls_selected_unit_ids_once(tmp_path, monkeypatch, rt_db, api_client):
    """P2: POST /lessons/{id}/recall/next chiama selected_unit_ids una volta sola tra next_question_for e pending_count."""
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = _build_large_lesson(root, with_classifier=False)
    lid = lesson_service.lesson_id_for_dir(lesson_dir)

    calls = []
    real_selected = recall_units.selected_unit_ids

    def spy_selected(*args, **kwargs):
        calls.append(1)
        return real_selected(*args, **kwargs)

    monkeypatch.setattr(recall_units, "selected_unit_ids", spy_selected)
    res = api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "mista"})
    assert res.status_code == 200
    assert len(calls) == 1


def test_p3_get_segments_data_no_deepcopy_and_caches(tmp_path, monkeypatch, rt_db):
    """P3: _get_segments_data non usa copy.deepcopy e riutilizza la cache per mtime/size."""
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = _build_large_lesson(root, with_classifier=False)
    seg_path = lesson_path(lesson_dir, "segments.json")

    with idempotency._segments_ro_lock:
        idempotency._segments_ro_cache.clear()

    deepcopy_calls = []
    real_deepcopy = copy.deepcopy

    def spy_deepcopy(obj, *args, **kwargs):
        deepcopy_calls.append(type(obj).__name__)
        return real_deepcopy(obj, *args, **kwargs)

    monkeypatch.setattr(copy, "deepcopy", spy_deepcopy)
    d1 = idempotency._get_segments_data(seg_path)
    d2 = idempotency._get_segments_data(seg_path)
    assert d1 is d2
    assert len(d1.segments) == 30
    assert "SegmentsData" not in deepcopy_calls


def test_p4_count_lesson_images_58_photos_and_detail_reuses_cache(tmp_path, monkeypatch, rt_db):
    """P4: count_lesson_images non usa cached_pages (legge i soli numeri pagina) e lesson_detail riusa la cache."""
    from rt.core import archive, materials

    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root)

    sources = []
    for idx in range(1, 59):
        sha = f"{idx:064x}"
        folder = archive.entry_dir(sha)
        os.makedirs(folder, exist_ok=True)
        archive.write_json(
            os.path.join(folder, "meta.json"),
            {"impronta": sha, "tipo": "immagine", "ignorate": [], "eliminate": []},
        )
        archive.write_json(
            os.path.join(folder, "pages.json"),
            {"impronta": sha, "pages": [{"numero": 1, "testo": f"Foto {idx}", "immagini": ["page-1-1.webp"]}]},
        )
        sources.append(Source(id=f"src_{idx:06d}", file=f"foto_{idx}.jpg", tipo="materiale", impronta=sha, aggiunta_il="2026-09-05T12:00:00+00:00", ordine=idx))
    sources_mod._save(lesson_dir, sources)

    cached_pages_calls = []
    monkeypatch.setattr(materials, "cached_pages", lambda *a, **k: cached_pages_calls.append(1))
    assert lesson_service.count_lesson_images(lesson_dir) == 58
    assert cached_pages_calls == []

    lesson_service.clear_summary_cache()
    lesson_service.list_lessons()
    lid = lesson_service.lesson_id_for_dir(lesson_dir)

    summary_calls = []
    real_summary = lesson_service._lesson_summary
    monkeypatch.setattr(lesson_service, "_lesson_summary", lambda *a, **k: (summary_calls.append(1), real_summary(*a, **k))[1])
    detail = lesson_service.lesson_detail(lid, lesson_dir)
    assert detail["media_count"] == 58
    assert summary_calls == []


def test_p5_running_lesson_not_recomputed_in_list_lessons(tmp_path, monkeypatch, rt_db):
    """P5: mentre una lezione ha un job running, GET /lessons non ricalcola il riepilogo e serve 'in_lavorazione'."""
    from rt.db.models import Job
    from rt.db.repositories import normalize_lesson_path
    from rt.db.session import session_scope

    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = make_lesson(root)
    lesson_service.clear_summary_cache()
    first = lesson_service.list_lessons()
    assert len(first) == 1

    norm_path = normalize_lesson_path(lesson_dir)
    with session_scope(rt_db) as s:
        s.add(Job(id="job-running-1", type="run_pipeline", state="running", lesson_path=norm_path, active_lesson=norm_path, payload={}))

    # Simula file modificato dal worker in corso: senza P5 scatterebbe il ricalcolo.
    with fs.open(lesson_path(lesson_dir, "extra.txt"), "w", encoding="utf-8") as f:
        f.write("parziale")

    recomputed = []
    real_summary = lesson_service._lesson_summary
    monkeypatch.setattr(lesson_service, "_lesson_summary", lambda *a, **k: (recomputed.append(1), real_summary(*a, **k))[1])

    during = lesson_service.list_lessons()
    assert during[0]["state"] == "in_lavorazione"
    assert recomputed == []
