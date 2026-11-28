import pytest
"""Test per la divisione deterministica delle unità troppo lunghe della scaletta."""
import json
import logging

from rt.core.models import Outline, OutlineMacro, OutlineUnit, Segment, SegmentsData
from rt.core.segments import save_segments_json
from rt.core.timestamp import format_timestamp
from rt.llm.prompts import OUTLINE_SYSTEM_PROMPT
from rt.pipeline.outline import (
    get_outline_path,
    load_outline,
    run_outline,
    run_outline_revision,
    save_outline,
    split_long_units,
)
from rt.pipeline.outline_extension import extend_outline, validate_extension
from rt.pipeline.prepare import run_prepare
from rt.pipeline.validator import validate_outline
from rt.services.outline_service import approve_outline, get_outline_review, is_outline_approved



# I test dell'algoritmo usano una soglia fissa di 1800 parole; la soglia reale è controllata a parte.
MAX_UNIT_WORDS = 1800


@pytest.fixture(autouse=True)
def _fixed_threshold(monkeypatch, request):
    from rt.pipeline import outline
    if request.node.name == "test_real_threshold_catches_merged_exercise_unit":
        return
    monkeypatch.setattr(outline, "MAX_UNIT_WORDS", MAX_UNIT_WORDS)


def test_real_threshold_catches_merged_exercise_unit():
    # PGSS (28/11): l'unità che fondeva gli esempi svolti aveva 1371 parole; quella buona 924.
    from rt.pipeline import outline
    assert 924 < outline.MAX_UNIT_WORDS < 1371

def _make_words(count: int, prefix: str = "parola") -> str:
    return " ".join(f"{prefix}{i}" for i in range(count))


def _build_segments(specs):
    """specs: lista di (n_words, gap_before_seconds)."""
    segs = []
    t = 0.0
    for idx, (words, gap) in enumerate(specs, start=1):
        t += gap
        start = round(t, 3)
        end = round(t + 5.0, 3)
        segs.append(
            Segment(
                id=f"seg_{idx:06d}",
                index=idx,
                start_seconds=start,
                end_seconds=end,
                start_formatted=format_timestamp(start),
                end_formatted=format_timestamp(end),
                text_raw=_make_words(words, prefix=f"s{idx}w"),
            )
        )
        t = end
    return SegmentsData(schema_version="1.0", segments=segs)


def _setup_lesson_dir(tmp_path, segments_data: SegmentsData, *, argomenti: str = "Analisi"):
    lesson_dir = tmp_path / "[2026-11-28] TEST"
    lesson_dir.mkdir(parents=True, exist_ok=True)
    with open(lesson_dir / "info.yaml", "w", encoding="utf-8") as f:
        f.write(
            "data: '2026-11-28'\n"
            "materia: TEST\n"
            f"argomenti: '{argomenti}'\n"
            "cartella: '[2026-11-28] TEST'\n"
            "file_audio: a.m4a\n"
            "fase_corrente: setup_completato\n"
            "stato: setup_completato\n"
        )
    raw = {
        "segments": [
            {
                "id": s.id,
                "start": int(s.start_seconds * 1000),
                "end": int(s.end_seconds * 1000),
                "text": s.text_raw,
            }
            for s in segments_data.segments
        ]
    }
    with open(lesson_dir / "trascritto grezzo.json", "w", encoding="utf-8") as f:
        json.dump(raw, f)
    run_prepare(str(lesson_dir))
    return str(lesson_dir)


def test_split_long_unit_64_segments_3400_words_pause_boundary_and_renumber(caplog):
    # 5 unità brevi in macro 5 (seg 1..5), poi unità 5.6 di 64 segmenti e esattamente 3400 parole
    # (56*53 + 8*54 = 3400), poi 5.7, 5.8 e macro 6.
    specs = [(20, 0.0) for _ in range(5)]  # seg 1..5 -> 5.1..5.5
    long_word_counts = [53] * 56 + [54] * 8  # sum == 3400
    assert sum(long_word_counts) == 3400 and len(long_word_counts) == 64

    for i, wc in enumerate(long_word_counts):
        # Pausa lunga fuori finestra (±15% di 1700 = [1445, 1955]): seg 11 (indice locale 10, ~530 parole)
        # Pausa lunga dentro finestra: seg 35 (indice locale 29 -> 29*53 = 1537 parole, dentro [1445, 1955])
        if i == 10:
            gap = 15.0
        elif i == 29:
            gap = 8.0
        else:
            gap = 0.2
        specs.append((wc, gap))

    specs.extend([(20, 0.2), (20, 0.2), (20, 0.2)])  # seg 70, 71, 72 -> 5.7, 5.8, 6.1
    segments = _build_segments(specs)

    outline = Outline(
        lesson_title="Lezione di prova",
        macro_sections=[
            OutlineMacro(
                id="5",
                title="Applicazioni ed esempi",
                units=[
                    OutlineUnit(id=f"5.{k}", title=f"Concetto {k}", start_segment_id=f"seg_{k:06d}", end_segment_id=f"seg_{k:06d}")
                    for k in range(1, 6)
                ]
                + [
                    OutlineUnit(
                        id="5.6",
                        title="Esempi svolti dal docente",
                        start_segment_id="seg_000006",
                        end_segment_id="seg_000069",
                        key_concepts=["k=1..3", "paziente 4 sedute"],
                    ),
                    OutlineUnit(id="5.7", title="Sintesi", start_segment_id="seg_000070", end_segment_id="seg_000070"),
                    OutlineUnit(id="5.8", title="Conclusione", start_segment_id="seg_000071", end_segment_id="seg_000071"),
                ],
            ),
            OutlineMacro(
                id="6",
                title="Chiusura",
                units=[OutlineUnit(id="6.1", title="Riepilogo finale", start_segment_id="seg_000072", end_segment_id="seg_000072")],
            ),
        ],
    )

    with caplog.at_level(logging.INFO, logger="rt.pipeline.outline"):
        result = split_long_units(outline, segments)

    m5 = result.macro_sections[0]
    assert [u.id for u in m5.units] == [f"5.{k}" for k in range(1, 10)]
    assert m5.units[5].title == "Esempi svolti dal docente (1/2)"
    assert m5.units[6].title == "Esempi svolti dal docente (2/2)"
    assert m5.units[5].start_segment_id == "seg_000006"
    # Il confine cade alla pausa lunga di 8.0s prima del segmento locale 29 -> seg_000034 / seg_000035
    assert m5.units[5].end_segment_id == "seg_000034"
    assert m5.units[6].start_segment_id == "seg_000035"
    assert m5.units[6].end_segment_id == "seg_000069"
    assert m5.units[5].key_concepts == ["k=1..3", "paziente 4 sedute"]
    assert m5.units[6].key_concepts == ["k=1..3", "paziente 4 sedute"]

    # Le successive nella macro scalano correttamente
    assert m5.units[7].id == "5.8" and m5.units[7].title == "Sintesi"
    assert m5.units[8].id == "5.9" and m5.units[8].title == "Conclusione"
    # La macro successiva resta invariata
    assert result.macro_sections[1].units[0].id == "6.1"

    report = validate_outline(result, segments)
    assert report["coverage_percentage"] == 100.0
    assert report["duplicate_count"] == 0
    assert "Scaletta: unità 5.6 divisa in 2 (3400 parole)" in caplog.text


def test_split_long_unit_idempotency_and_under_threshold_unchanged():
    # Anche se la pausa sposta la seconda metà leggermente sopra 1800 (1537 vs 1863 parole),
    # rieseguire split_long_units NON deve ridividere.
    specs = [(53, 8.0 if i == 29 else 0.0) for i in range(56)] + [(54, 0.0) for _ in range(8)]
    specs.append((MAX_UNIT_WORDS, 1.0))  # seg 65: esattamente 1800 parole (sotto/alla soglia)
    segments = _build_segments(specs)

    outline = Outline(
        lesson_title="Idempotenza",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Macro",
                units=[
                    OutlineUnit(id="1.1", title="Lunga", start_segment_id="seg_000001", end_segment_id="seg_000064"),
                    OutlineUnit(id="1.2", title="Esatta soglia", start_segment_id="seg_000065", end_segment_id="seg_000065"),
                ],
            )
        ],
    )
    once = split_long_units(outline, segments)
    assert len(once.macro_sections[0].units) == 3
    assert [u.title for u in once.macro_sections[0].units] == ["Lunga (1/2)", "Lunga (2/2)", "Esatta soglia"]

    twice = split_long_units(once, segments)
    assert twice == once


def test_split_three_parts_without_pauses():
    # 4500 parole in 45 segmenti da 100 parole -> ceil(4500/1800) = 3 parti uguali
    segments = _build_segments([(100, 0.0) for _ in range(45)])
    outline = Outline(
        lesson_title="Tre parti",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Unica",
                units=[OutlineUnit(id="1.1", title="Blocco unico", start_segment_id="seg_000001", end_segment_id="seg_000045")],
            )
        ],
    )
    res = split_long_units(outline, segments)
    units = res.macro_sections[0].units
    assert [u.id for u in units] == ["1.1", "1.2", "1.3"]
    assert [u.title for u in units] == ["Blocco unico (1/3)", "Blocco unico (2/3)", "Blocco unico (3/3)"]
    assert (units[0].start_segment_id, units[0].end_segment_id) == ("seg_000001", "seg_000015")
    assert (units[1].start_segment_id, units[1].end_segment_id) == ("seg_000016", "seg_000030")
    assert (units[2].start_segment_id, units[2].end_segment_id) == ("seg_000031", "seg_000045")


def test_existing_approved_outline_is_untouched(tmp_path):
    specs = [(53, 0.2) for _ in range(56)] + [(54, 0.2) for _ in range(8)]
    segments = _build_segments(specs)
    lesson_dir = _setup_lesson_dir(tmp_path, segments)

    # Primo run normale, poi sovrascriviamo outline.json come se fosse di una lezione preesistente approvata
    run_outline(lesson_dir, force_mock=True)
    legacy = Outline(
        lesson_title="Lezione esistente",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Macro",
                units=[OutlineUnit(id="1.1", title="Vecchia unità lunga", start_segment_id="seg_000001", end_segment_id="seg_000064")],
            )
        ],
    )
    save_outline(legacy, lesson_dir)
    # Aggiorna impronta della fase outline per simulare una lezione già completata/approvata
    from rt.core.idempotency import compute_file_sha256, compute_source_fingerprint, record_phase_fingerprint
    record_phase_fingerprint(
        lesson_dir,
        "outline",
        compute_source_fingerprint(lesson_dir, "outline"),
        {"outline.json": compute_file_sha256(get_outline_path(lesson_dir))},
    )
    approve_outline(lesson_dir, actor="user", channel="cli", resume=False)
    assert is_outline_approved(lesson_dir)

    res = run_outline(lesson_dir, force=False, force_mock=True)
    assert res["action"] == "SKIP"
    loaded = load_outline(lesson_dir)
    assert len(loaded.macro_sections[0].units) == 1
    assert loaded.macro_sections[0].units[0].title == "Vecchia unità lunga"
    assert is_outline_approved(lesson_dir)


def test_run_outline_and_revision_split_before_save_and_approval(tmp_path, monkeypatch):
    specs = [(53, 8.0 if i == 32 else 0.1) for i in range(56)] + [(54, 0.1) for _ in range(8)]
    segments = _build_segments(specs)
    lesson_dir = _setup_lesson_dir(tmp_path, segments)

    model_outline = Outline(
        lesson_title="Lezione completa",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Sezione",
                units=[OutlineUnit(id="1.1", title="Unità gigante", start_segment_id="seg_000001", end_segment_id="seg_000064")],
            )
        ],
    )
    monkeypatch.setattr(
        "rt.pipeline.outline._generate_validated_outline",
        lambda *args, **kwargs: (model_outline.model_copy(deep=True), {"valid": True, "units_count": 1}),
    )

    res = run_outline(lesson_dir)
    assert res["validation_report"]["units_count"] == 2
    saved = load_outline(lesson_dir)
    assert [u.id for u in saved.macro_sections[0].units] == ["1.1", "1.2"]
    assert [u.title for u in saved.macro_sections[0].units] == ["Unità gigante (1/2)", "Unità gigante (2/2)"]

    review_payload = get_outline_review(lesson_dir)
    assert [u["title"] for u in review_payload["macro_sections"][0]["units"]] == [
        "Unità gigante (1/2)",
        "Unità gigante (2/2)",
    ]

    # Revisione con feedback che produce una nuova unità lunga -> divisa prima di salvare
    revised_model = Outline(
        lesson_title="Lezione rivista",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Sezione",
                units=[OutlineUnit(id="1.1", title="Unità rivista lunga", start_segment_id="seg_000001", end_segment_id="seg_000064")],
            )
        ],
    )
    monkeypatch.setattr(
        "rt.pipeline.outline._generate_validated_outline",
        lambda *args, **kwargs: (revised_model.model_copy(deep=True), {"valid": True, "units_count": 1}),
    )
    rev_res = run_outline_revision(lesson_dir, feedback="Unisci tutto")
    assert rev_res["validation_report"]["units_count"] == 2
    rev_saved = load_outline(lesson_dir)
    assert [u.title for u in rev_saved.macro_sections[0].units] == [
        "Unità rivista lunga (1/2)",
        "Unità rivista lunga (2/2)",
    ]


def test_extend_outline_splits_new_long_unit_and_keeps_existing_units(tmp_path):
    # Vecchi segmenti (anche sopra soglia) NON si toccano; i nuovi segmenti >1800 parole si dividono.
    old_specs = [(1900, 0.0), (100, 1.0)]
    new_specs = [(53, 8.0 if i == 32 else 0.1) for i in range(56)] + [(54, 0.1) for _ in range(8)]
    all_data = _build_segments(old_specs + new_specs)
    old_segs = all_data.segments[:2]

    (tmp_path / "_state").mkdir(parents=True, exist_ok=True)
    save_segments_json(all_data.segments, str(tmp_path / "_state" / "segments.json"))
    previous = Outline(
        lesson_title="Estensione",
        macro_sections=[
            OutlineMacro(
                id="1",
                title="Macro",
                units=[
                    OutlineUnit(id="1.1", title="Esistente lunga", start_segment_id="seg_000001", end_segment_id="seg_000001"),
                    OutlineUnit(id="1.2", title="Esistente breve", start_segment_id="seg_000002", end_segment_id="seg_000002"),
                ],
            )
        ],
    )
    save_outline(previous, str(tmp_path))

    res = extend_outline(str(tmp_path), old_segs, mock=True)
    assert res["validation_report"]["units_count"] == 4
    extended = load_outline(str(tmp_path))
    units = extended.macro_sections[0].units
    assert [(u.id, u.title) for u in units] == [
        ("1.1", "Esistente lunga"),
        ("1.2", "Esistente breve"),
        ("1.3", "Nuova parte (1/2)"),
        ("1.4", "Nuova parte (2/2)"),
    ]
    validate_extension(extended, previous, old_segs, all_data)


def test_outline_prompt_mentions_max_words_and_separate_examples():
    assert "800 parole" in OUTLINE_SYSTEM_PROMPT
    assert "esercitazioni" in OUTLINE_SYSTEM_PROMPT.lower()
    assert "esempi svolti" in OUTLINE_SYSTEM_PROMPT.lower()
