import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from rt.core.config import JobRoutingConfig, RTConfig, RouteConfig
from rt.core.idempotency import compute_source_fingerprint
from rt.llm.jev_client import JevNoulAnswer
from rt.services import enrichment_service as es

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures" / "enrichment"
KIT_DIR = Path(__file__).resolve().parent.parent / "rt" / "assets" / "enrichment-kit"


def _has_capture_browser() -> bool:
    from rt.llm.enrichment_media import find_capture_browser_executable
    return bool(find_capture_browser_executable() or os.environ.get("RT_ENRICHMENT_CHROMIUM") or shutil.which("chromium"))


@pytest.fixture
def lesson(tmp_path, monkeypatch):
    rows = [
        {"id": "1.1", "macro_id": "1", "title": "Matrice", "content": "Matrice A: prima riga [1, 1, 0]."},
        {"id": "1.2", "macro_id": "1", "title": "Determinante", "content": "Determinante della matrice 2x2."},
        {"id": "2.1", "macro_id": "2", "title": "Anatomia", "content": "La struttura anatomica descritta."},
    ]
    monkeypatch.setattr(es, "units", lambda path: rows)
    cfg = RTConfig()
    monkeypatch.setattr(es, "load_config", lambda: cfg)
    # anche il costruttore legge la configurazione (Controllo visivo acceso se ha un modello): mai quella reale
    monkeypatch.setattr("rt.llm.enrichment_media.load_config", lambda: cfg)
    return str(tmp_path), rows, cfg


def test_migration_v1_to_v2_without_writing_on_load(lesson):
    path, _, _ = lesson
    long_prompt = "P" * 500
    v1_payload = {
        "schema_version": 1,
        "cap": {"mode": "fixed", "number": 4},
        "elements": [
            {
                "id": "e1",
                "unit_id": "1.1",
                "kind": "infographic",
                "title": "Infografica lunga " + ("X" * 80),
                "description": "Riga 1\nRiga 2 " + ("D" * 160),
                "prompt": long_prompt,
                "mode": "interactive",
                "status": "ready",
                "asset_image": "assets/enrichment/e1.png",
                "asset_html": "assets/enrichment/e1.html",
            },
            {
                "id": "e2",
                "unit_id": "1.2",
                "kind": "visualization",
                "title": "Visualizzazione",
                "description": "Descrizione vis",
                "prompt": "Mostra una matrice",
                "mode": "interactive",
                "status": "suggestion",
                "edited": True,
            },
            {
                "id": "e4",
                "unit_id": "1.2",
                "kind": "visualization",
                "title": "Mai generata",
                "description": "Idea automatica v1",
                "prompt": "Prompt v1",
                "mode": "interactive",
                "status": "suggestion",
            },
            {
                "id": "e3",
                "unit_id": "2.1",
                "kind": "image",
                "title": "Anatomia",
                "description": "Schema del cuore",
                "prompt": "Illustrazione cuore",
                "mode": "static",
                "status": "ready",
                "asset_image": "assets/enrichment/e3.png",
            },
        ],
    }
    enrichment_file = Path(path) / "enrichment.json"
    enrichment_file.write_text(json.dumps(v1_payload), encoding="utf-8")
    before = enrichment_file.read_text(encoding="utf-8")

    state = es.load(path)
    assert state.schema_version == 2
    # load() non riscrive il file su disco.
    assert enrichment_file.read_text(encoding="utf-8") == before

    # e4: idea v1 automatica mai generata né toccata, sparisce (l'esploratore la ripropone).
    e1, e2, e3 = state.elements
    assert e1.kind == "interactive" and e1.mode == "static" and e1.form == "schema"
    assert len(e1.concept) == 400 and e1.concept == long_prompt[:400]
    assert e1.prompt == long_prompt
    assert e1.asset_image == "assets/enrichment/e1.png" and e1.asset_html == "assets/enrichment/e1.html"
    assert len(e1.title) <= 60 and len(e1.description) <= 140 and "\n" not in e1.description

    assert e2.kind == "interactive" and e2.form is None and e2.mode == "interactive"
    assert e2.concept == "Mostra una matrice"

    assert e3.kind == "image" and e3.form is None and e3.concept == "Illustrazione cuore"

    # Salvando si persiste la versione 2.
    es.save(path, state)
    saved = json.loads(enrichment_file.read_text(encoding="utf-8"))
    assert saved["schema_version"] == 2


def test_cap_is_maximum_not_quota_and_allows_multiple_per_unit(lesson):
    path, rows, cfg = lesson
    state = es.EnrichmentState(
        elements=[
            es.Element(
                id=str(i),
                unit_id="1.1",
                kind=kind,
                form=form,
                title=f"Titolo {i}",
                description="Idea",
                concept="Concetto",
                utility=score,
            )
            for i, (kind, form, score) in enumerate(
                [("interactive", "grafico", 0.95), ("interactive", "schema", 0.9), ("image", None, 0.3)]
            )
        ]
    )
    es._rank(state, cfg.enrichment, len(rows))
    assert [e.status for e in state.elements] == ["suggestion", "suggestion", "suppressed"]
    state.cap = es.Cap(mode="fixed", number=1)
    es._rank(state, cfg.enrichment, len(rows))
    assert sum(e.status == "suggestion" for e in state.elements) == 1
    state.elements[0].status = "dismissed"
    state.cap = es.Cap(mode="off")
    es._rank(state, cfg.enrichment, len(rows))
    assert state.elements[0].status == "dismissed"
    assert state.elements[2].status == "suppressed"


def test_scout_mock_and_preserves_user_decisions_without_generating(lesson, monkeypatch):
    path, rows, cfg = lesson
    media = Mock(side_effect=AssertionError("analysis must not generate"))
    monkeypatch.setattr("rt.llm.enrichment_media.generate_media", media)
    before = compute_source_fingerprint(path, "build")
    es.analyze(path, mock=True)
    assert compute_source_fingerprint(path, "build") == before
    # Una chiamata per macro (2 macro -> 2 idee in mock).
    assert len(es.load(path).elements) == 2
    a, b = es.load(path).elements
    es.mutate(path, a.id, "dismiss")
    es.mutate(path, b.id, "edit", es.IdeaText(title="Titolo mio", description="Idea mia", concept="Concetto mio"))
    rows[0]["content"] += " Testo aggiornato."
    es.analyze(path, mock=True)
    state = es.load(path)
    assert len(state.elements) == 2
    assert es.get_element(state, a.id).status == "dismissed"
    assert es.get_element(state, b.id).concept == "Concetto mio"
    changed = [e for e in es.view(path)["elements"] if e.unit_id == rows[0]["id"]]
    assert changed and all(e.stale for e in changed)
    media.assert_not_called()


def test_scout_filters_foreign_unit_caps_max_3_normalizes_image_form_and_skips_protected(lesson, monkeypatch):
    path, rows, cfg = lesson
    cfg.enrichment.cap_mode = "off"
    cfg.enrichment.utility_threshold = 0.6
    # Default scout="llm": decision non deve mai essere chiamato.
    decide = Mock(side_effect=AssertionError("decision must not be called in llm scout mode"))
    monkeypatch.setattr(es, "decision", decide)

    # Pre-popola un'idea protetta per 1.1 interactive+schema.
    es.save(
        path,
        es.EnrichmentState(
            elements=[
                es.Element(
                    id="prot1",
                    unit_id="1.1",
                    kind="interactive",
                    form="schema",
                    title="Idea protetta",
                    description="Ignorata dallo studente",
                    concept="Originale",
                    status="dismissed",
                    utility=0.9,
                )
            ]
        ),
    )

    def fake_scout(**kwargs):
        if kwargs["unit_id"] == "1":
            # 4 idee: la 4a va tagliata, la 1a è protetta, la 2a ha unit_id estraneo, la 3a è image con form da normalizzare.
            return SimpleNamespace(
                ideas=[
                    es.ScoutIdea(
                        unit_id="1.1", kind="interactive", form="schema", mode="static",
                        title="Duplicata protetta", description="D", concept="C", utility=0.95, reason="r1",
                    ),
                    es.ScoutIdea(
                        unit_id="9.9", kind="interactive", form="grafico", mode="interactive",
                        title="Estranea", description="D", concept="C", utility=0.99, reason="r2",
                    ),
                    es.ScoutIdea(
                        unit_id="1.2", kind="image", form="schema", mode="interactive",
                        title="Immagine", description="D", concept="C", utility=0.9, reason="r3",
                    ),
                    es.ScoutIdea(
                        unit_id="1.1", kind="interactive", form="passaggi", mode="interactive",
                        title="Quarta scartata", description="D", concept="C", utility=0.9, reason="r4",
                    ),
                ]
            )
        return es.ScoutReply(ideas=[])

    writer = Mock(side_effect=fake_scout)
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", writer)

    es.analyze(path)
    state = es.load(path)
    assert decide.call_count == 0
    assert writer.call_count == 2
    by_id = {e.id: e for e in state.elements}
    assert by_id["prot1"].status == "dismissed" and by_id["prot1"].title == "Idea protetta"
    assert not any(e.unit_id == "9.9" for e in state.elements)
    assert not any(e.title == "Quarta scartata" for e in state.elements)
    img = next(e for e in state.elements if e.unit_id == "1.2")
    assert img.kind == "image" and img.form is None and img.mode == "static"

    # Seconda analisi identica: usa la cache per macro.
    es.analyze(path)
    assert writer.call_count == 2


def test_new_macro_analysis_replaces_untouched_auto_ideas(lesson, monkeypatch):
    path, rows, cfg = lesson
    cfg.enrichment.cap_mode = "off"
    forms = iter(["schema", "grafico"])

    def fake_scout(**kwargs):
        if kwargs["unit_id"] != "1":
            return es.ScoutReply(ideas=[])
        return es.ScoutReply(ideas=[es.ScoutIdea(
            unit_id="1.1", kind="interactive", form=next(forms), mode="interactive",
            title="Idea", description="D", concept="C", utility=0.9)])

    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", Mock(side_effect=fake_scout))
    es.analyze(path)
    es.analyze(path, force=True)
    auto = [e for e in es.load(path).elements if e.unit_id == "1.1"]
    assert [e.form for e in auto] == ["grafico"]


def test_scout_decision_prefilter_skips_low_utility_macro(lesson, monkeypatch):
    path, rows, cfg = lesson
    cfg.enrichment.scout = "decision"
    cfg.classifier.jobs["enrichment"].mode = "manual"
    cfg.enrichment.utility_threshold = 0.7

    def fake_decision(text, questions, **kwargs):
        assert set(questions) == {"interactive", "image"}
        if kwargs["unit_id"] == "1.1":
            return SimpleNamespace(answers={"interactive": JevNoulAnswer(noul=0.9), "image": JevNoulAnswer(noul=0.1)})
        return SimpleNamespace(answers={"interactive": JevNoulAnswer(noul=0.1), "image": JevNoulAnswer(noul=0.2)})

    decide = Mock(side_effect=fake_decision)
    writer = Mock(return_value=es.ScoutReply(ideas=[]))
    monkeypatch.setattr(es, "decision", decide)
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", writer)

    es.analyze(path)
    assert decide.call_count == 3
    # Solo la macro 1 ha una subunità sopra soglia (1.1), quindi 1 sola chiamata all'esploratore.
    assert writer.call_count == 1
    assert writer.call_args.kwargs["unit_id"] == "1"
    assert "Subunità 1.1" in writer.call_args.kwargs["prompt"]
    assert "Subunità 1.2" not in writer.call_args.kwargs["prompt"]


def test_brief_written_once_reused_on_regenerate_and_cleared_on_edit(lesson, monkeypatch):
    path, rows, cfg = lesson
    item = es.create_manual(
        path,
        "1.1",
        "interactive",
        es.IdeaText(title="Matrice", description="Esplora", concept="Rappresenta A", mode="interactive"),
    )
    fake_brief = es.InteractiveBrief(
        goal="Capire la matrice A",
        form="schema",
        mode="static",
        facts=[es.BriefFact(text="Prima riga [1, 1, 0]", source_quote="prima riga [1, 1, 0]")],
        default_state="Matrice visibile",
        controls=[],
        labels=["Matrice A"],
        unknowns=[],
    )
    director = Mock(return_value=fake_brief)
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", director)
    media = Mock(return_value=("assets/enrichment/a.png", "assets/enrichment/a.html", {"errors": [], "attempts": 1, "best_attempt": 1}))
    monkeypatch.setattr("rt.llm.enrichment_media.generate_media", media)

    es.generate(path, item.id)
    assert director.call_count == 1
    el = es.get_element(es.load(path), item.id)
    assert el.brief is not None and el.form == "schema" and el.mode == "static"

    # Rigenera: il brief viene riusato (nessuna nuova chiamata al regista).
    es.generate(path, item.id)
    assert director.call_count == 1

    # Modifica di sola description: brief resta.
    es.mutate(path, item.id, "edit", es.IdeaText(title="Matrice", description="Nuova desc", concept="Rappresenta A", mode="static"))
    assert es.get_element(es.load(path), item.id).brief is not None

    # Modifica di concept/title: brief azzerato e riscritto al prossimo Genera.
    es.mutate(path, item.id, "edit", es.IdeaText(title="Matrice B", description="Nuova desc", concept="Nuovo concetto", mode="static"))
    assert es.get_element(es.load(path), item.id).brief is None
    es.generate(path, item.id)
    assert director.call_count == 2


def test_generation_failed_regeneration_preserves_result(lesson, monkeypatch):
    path, rows, cfg = lesson
    item = es.create_manual(path, "1.1", "interactive", es.IdeaText(title="A", description="D", concept="Matrice"))
    es.generate(path, item.id, mock=True)
    first = es.get_element(es.load(path), item.id)
    assert first.asset_html and first.asset_image
    blocks = es.document_blocks(path)["1.1"]
    assert first.asset_html in blocks[0] and first.asset_image in blocks[0]

    fail = Mock(side_effect=RuntimeError("offline"))
    monkeypatch.setattr("rt.llm.enrichment_media.generate_media", fail)
    with pytest.raises(RuntimeError, match="offline"):
        es.generate(path, item.id)
    second = es.get_element(es.load(path), item.id)
    assert second.status == "error" and second.asset_image == first.asset_image
    assert fail.call_args.args[2] == rows[0]
    assert es.document_blocks(path) == {"1.1": blocks}
    es.mutate(path, item.id, "delete")
    assert es.document_blocks(path) == {}


def test_standalone_includes_only_form_libs_and_keeps_csp_and_kit_sha256():
    from rt.llm.enrichment_media import _CSP, libs_for_brief, standalone

    assert libs_for_brief("schema") == ["dagre", "rtschema"]
    assert libs_for_brief("schema", {"facts": [{"text": "Formula $E=mc^2$"}]}) == ["katex", "dagre", "rtschema"]
    assert libs_for_brief("grafico") == ["chartjs"]
    assert libs_for_brief("funzione") == ["jsxgraph", "katex"]
    assert libs_for_brief("passaggi") == ["katex"]
    assert libs_for_brief("simulazione") == ["katex"]

    html_plain = standalone('<div id="visualization">Testo</div>', libs=[])
    assert _CSP in html_plain
    assert "rt-kit-libs" not in html_plain
    assert "RTSchema" not in html_plain and "dagre" not in html_plain

    html_schema = standalone('<div id="visualization">Schema</div>', libs=libs_for_brief("schema"))
    assert _CSP in html_schema
    assert "var(--rt-bg)" in html_schema
    assert 'content="dagre,rtschema"' in html_schema
    assert "window.RTSchema" in html_schema and ".rts-node-label" in html_schema
    assert "chart.js" not in html_schema.lower()
    assert "jxg.jsxgraph" not in html_schema.lower()
    assert "data:font/woff2;base64," not in html_schema

    html_chart = standalone('<div id="visualization"></div>', libs=libs_for_brief("grafico"))
    assert 'content="chartjs"' in html_chart
    assert "jxg.jsxgraph" not in html_chart.lower()
    assert "data:font/woff2;base64," not in html_chart

    html_fn = standalone('<div id="visualization"></div>', libs=libs_for_brief("funzione"))
    assert 'content="jsxgraph,katex"' in html_fn
    assert "JXG" in html_fn and "katex" in html_fn and "data:font/woff2;base64," in html_fn

    with pytest.raises(ValueError):
        standalone('<script src="https://example.org/x.js"></script>')

    # Verifica gli sha256 del kit vendorizzato contro LICENSES.md e scripts/update_enrichment_kit.py.
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "update_enrichment_kit",
        Path(__file__).resolve().parent.parent / "scripts" / "update_enrichment_kit.py",
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.EXPECTED_SHA256
    assert mod.parse_licenses_checksums() == mod.EXPECTED_SHA256
    assert mod.verify_local(mod.EXPECTED_SHA256) == []
    for fname, digest in mod.EXPECTED_SHA256.items():
        actual = hashlib.sha256((KIT_DIR / fname).read_bytes()).hexdigest()
        assert actual == digest


@pytest.mark.parametrize(
    "fixture_name,form,brief",
    [
        ("good_grafico.html", "grafico", {"mode": "static", "controls": []}),
        ("good_funzione.html", "funzione", {"mode": "interactive", "controls": [{"type": "slider", "label": "Pendenza m", "effect": "aggiorna retta"}]}),
        ("good_schema.html", "schema", {"mode": "static", "controls": []}),
        ("good_passaggi.html", "passaggi", {"mode": "interactive", "controls": [{"type": "button", "label": "Indietro", "effect": "passo prec"}, {"type": "button", "label": "Avanti", "effect": "passo succ"}]}),
        ("good_simulazione.html", "simulazione", {"mode": "interactive", "controls": [{"type": "slider", "label": "Massa", "effect": "aggiorna forza"}]}),
        ("good_richiami.html", "simulazione", {"mode": "static", "controls": []}),
    ],
)
def test_check_and_snapshot_good_fixtures(fixture_name, form, brief):
    if not _has_capture_browser():
        pytest.skip("Browser per catture non installato")
    from rt.llm.enrichment_media import check_and_snapshot, libs_for_brief, standalone

    body = (FIXTURES_DIR / fixture_name).read_text(encoding="utf-8")
    libs = libs_for_brief(form, brief)
    html = standalone(body, libs=libs)
    png, errors = check_and_snapshot(html, brief=brief, libs=libs)
    assert png.startswith(b"\x89PNG")
    assert errors == [], f"{fixture_name}: {errors}"


@pytest.mark.parametrize(
    "fixture_name,brief,expected_fragment",
    [
        ("bad_js_error.html", {"mode": "static", "controls": []}, "errore JS"),
        ("bad_dead_slider.html", {"mode": "interactive", "controls": [{"type": "slider", "label": "Parametro fermo", "effect": "nulla"}]}, "non cambia nulla"),
        ("bad_overlap.html", {"mode": "static", "controls": []}, "sovrapposti"),
        ("bad_undefined.html", {"mode": "static", "controls": []}, "undefined"),
        ("bad_richiami.html", {"mode": "static", "controls": []}, "«Lume» punta alla parte «media»"),
        ("bad_richiami.html", {"mode": "static", "controls": []}, "«Lume» e «Tonaca media» si incrociano"),
    ],
)
def test_check_and_snapshot_bad_fixtures(fixture_name, brief, expected_fragment):
    if not _has_capture_browser():
        pytest.skip("Browser per catture non installato")
    from rt.llm.enrichment_media import check_and_snapshot, standalone

    body = (FIXTURES_DIR / fixture_name).read_text(encoding="utf-8")
    html = standalone(body, libs=[])
    png, errors = check_and_snapshot(html, brief=brief, libs=[])
    assert png.startswith(b"\x89PNG")
    assert any(expected_fragment in err for err in errors), f"{fixture_name}: atteso {expected_fragment!r} in {errors}"


def test_correction_loop_saves_clean_second_attempt(lesson, monkeypatch):
    from rt.llm.enrichment_media import Visualization

    path, rows, cfg = lesson
    item = es.create_manual(path, "1.1", "interactive", es.IdeaText(title="Visual", description="D", concept="Simula"), form="simulazione")
    # Pre-salva il brief così generate() passa subito al costruttore.
    with es.lesson_lock(path):
        st = es.load(path)
        es.get_element(st, item.id).brief = {"goal": "G", "form": "simulazione", "mode": "static", "facts": [], "default_state": "ok", "controls": [], "labels": [], "unknowns": []}
        es.save(path, st)

    bad = Visualization(body='<div id="visualization"><p>Valore: undefined</p></div>')
    good = Visualization(body='<div id="visualization"><p>Valore: 42</p></div>')
    mock_llm = Mock(side_effect=[bad, good])
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", mock_llm)

    def fake_check(html, brief=None, libs=None):
        if "Valore: undefined" in html:
            return b"\x89PNGbad", ['etichette "undefined"']
        return b"\x89PNGgood", []

    monkeypatch.setattr("rt.llm.enrichment_media.check_and_snapshot", fake_check)

    es.generate(path, item.id)
    assert mock_llm.call_count == 2
    assert "Il tentativo precedente aveva questi problemi:" in mock_llm.call_args_list[1].kwargs["prompt"]
    el = es.get_element(es.load(path), item.id)
    assert el.status == "ready"
    assert el.check == {"errors": [], "attempts": 2, "best_attempt": 2}
    assert el.asset_image and el.asset_html
    assert (Path(path) / el.asset_image).read_bytes() == b"\x89PNGgood"


def test_correction_loop_keeps_best_with_errors_when_all_fail(lesson, monkeypatch):
    from rt.llm.enrichment_media import Visualization

    path, rows, cfg = lesson
    item = es.create_manual(path, "1.1", "interactive", es.IdeaText(title="Visual", description="D", concept="Simula"), form="simulazione")
    with es.lesson_lock(path):
        st = es.load(path)
        es.get_element(st, item.id).brief = {"goal": "G", "form": "simulazione", "mode": "static", "facts": [], "default_state": "ok", "controls": [], "labels": [], "unknowns": []}
        es.save(path, st)

    v1 = Visualization(body='<div id="visualization">v1</div>')
    v2 = Visualization(body='<div id="visualization">v2</div>')
    v3 = Visualization(body='<div id="visualization">v3</div>')
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", Mock(side_effect=[v1, v2, v3]))

    def fake_check(html, brief=None, libs=None):
        if '<div id="visualization">v2</div>' in html:
            return b"\x89PNGv2", ["err1"]
        return b"\x89PNGother", ["err1", "err2"]

    monkeypatch.setattr("rt.llm.enrichment_media.check_and_snapshot", fake_check)

    es.generate(path, item.id)
    el = es.get_element(es.load(path), item.id)
    assert el.status == "ready"
    assert el.check == {"errors": ["err1"], "attempts": 3, "best_attempt": 2}
    assert (Path(path) / el.asset_image).read_bytes() == b"\x89PNGv2"


def test_build_image_prompt_fixed_order_and_quotes():
    from rt.llm.prompts import build_image_prompt

    prompt = build_image_prompt(
        {
            "style": "spaccato scientifico",
            "subject": "nefrone renale",
            "composition": "vista laterale completa",
            "labels": ["Glomerulo", "Tubulo prossimale"],
            "facts": ["Filtrazione nel glomerulo", "Riassorbimento nel tubulo"],
            "aspect_ratio": "16:9",
        }
    )
    assert prompt == (
        'Crea un\'illustrazione didattica spaccato scientifico di nefrone renale. '
        'vista laterale completa. '
        'Sfondo chiaro uniforme, colori sobri ad alto contrasto, stile pulito. '
        'Scrivi solo queste etichette, in italiano, carattere sans-serif leggibile: "Glomerulo", "Tubulo prossimale". '
        'Rappresenta fedelmente: Filtrazione nel glomerulo; Riassorbimento nel tubulo. '
        'Proporzioni 16:9.'
    )

    no_labels = build_image_prompt(
        {
            "style": "scena",
            "subject": "cella elettrolitica",
            "composition": "frontale",
            "labels": [],
            "facts": [],
            "aspect_ratio": "4:3",
        }
    )
    assert "Nessun testo nell'immagine." in no_labels
    assert no_labels.endswith("Proporzioni 4:3.")


def test_generate_image_aspect_ratio_retry_once_and_rejects_url(lesson, monkeypatch):
    from PIL import Image
    from rt.llm.enrichment_media import generate_image

    path, _, cfg = lesson
    cfg.jobs["enrichment_image"] = JobRoutingConfig(primary=RouteConfig(provider="openrouter", model="image-model"))
    monkeypatch.setattr("rt.llm.enrichment_media.load_config", lambda: cfg)
    monkeypatch.setattr("rt.llm.enrichment_media.GLOBAL_CREDENTIALS.get_api_key", lambda _: "test-key")

    output = io.BytesIO()
    Image.new("RGB", (20, 20)).save(output, format="PNG")
    good_resp = Mock(status_code=200)
    good_resp.json.return_value = {"data": [{"b64_json": base64.b64encode(output.getvalue()).decode()}], "usage": {"cost": 0.02}}

    bad_400 = Mock(status_code=400, text='{"error":"unknown parameter: aspect_ratio"}')
    post = Mock(side_effect=[bad_400, good_resp])
    monkeypatch.setattr("rt.llm.enrichment_media.requests.post", post)

    png = generate_image("Una cellula", path, aspect_ratio="16:9")
    assert png.startswith(b"\x89PNG")
    assert post.call_count == 2
    assert post.call_args_list[0].kwargs["json"]["aspect_ratio"] == "16:9"
    assert "aspect_ratio" not in post.call_args_list[1].kwargs["json"]

    url_only = Mock(status_code=200)
    url_only.json.return_value = {"data": [{"url": "https://example.invalid/img.png"}]}
    monkeypatch.setattr("rt.llm.enrichment_media.requests.post", Mock(return_value=url_only))
    with pytest.raises(RuntimeError, match="b64_json"):
        generate_image("Una cellula", path)


def test_analysis_policy_changes_when_enrichment_prompt_changes(lesson, rt_db):
    from rt.services import prompt_settings

    _, _, cfg = lesson
    before = es.analysis_policy(cfg, mock=False)
    prompt_settings.set_prompt("enrichment_scout", "Testo esploratore personalizzato.")
    try:
        after = es.analysis_policy(cfg, mock=False)
        assert after != before
    finally:
        prompt_settings.reset_prompt("enrichment_scout")


def test_visual_judge_triggers_retry_for_interactive_and_image(lesson, monkeypatch):
    from rt.llm.enrichment_media import Visualization, VisualJudgeResult

    path, rows, cfg = lesson
    # acceso perché ha un modello (il vecchio flag non conta più)
    cfg.jobs["enrichment_judge"].primary.provider = "openrouter"
    cfg.jobs["enrichment_judge"].primary.model = "vision/model"
    monkeypatch.setattr("rt.llm.enrichment_media.load_config", lambda: cfg)

    item = es.create_manual(path, "1.1", "interactive", es.IdeaText(title="Schema", description="D", concept="C"), form="simulazione")
    with es.lesson_lock(path):
        st = es.load(path)
        es.get_element(st, item.id).brief = {"goal": "G", "form": "simulazione", "mode": "static", "facts": [], "default_state": "ok", "controls": [], "labels": [], "unknowns": []}
        es.save(path, st)

    mock_llm = Mock(
        side_effect=[
            Visualization(body='<div id="visualization">1</div>'),
            VisualJudgeResult(ok=False, problems=["testo tagliato"]),
            Visualization(body='<div id="visualization">2</div>'),
            VisualJudgeResult(ok=True, problems=[]),
        ]
    )
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", mock_llm)
    monkeypatch.setattr("rt.llm.enrichment_media.check_and_snapshot", lambda html, brief=None, libs=None: (b"\x89PNGok", []))

    es.generate(path, item.id)
    el = es.get_element(es.load(path), item.id)
    assert el.check == {"errors": [], "attempts": 2, "best_attempt": 2}
    assert mock_llm.call_count == 4

    # Test immagine con giudice visivo: massimo 1 rigenerazione.
    img_item = es.create_manual(path, "1.1", "image", es.IdeaText(title="Cuore", description="D", concept="Cuore"))
    with es.lesson_lock(path):
        st = es.load(path)
        es.get_element(st, img_item.id).brief = {"subject": "cuore", "style": "schema anatomico", "composition": "frontale", "labels": ["Atrio"], "aspect_ratio": "4:3", "facts": ["4 camere"]}
        es.save(path, st)

    gen_img = Mock(return_value=b"\x89PNGimg")
    judge_img = Mock(side_effect=[VisualJudgeResult(ok=False, problems=["etichetta illeggibile"]), VisualJudgeResult(ok=True, problems=[])])
    monkeypatch.setattr("rt.llm.enrichment_media.generate_image", gen_img)
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", judge_img)
    es.generate(path, img_item.id)
    assert gen_img.call_count == 2
    assert "etichetta illeggibile" in gen_img.call_args_list[1].args[0]
    assert es.get_element(es.load(path), img_item.id).check == {"errors": [], "attempts": 2, "best_attempt": 2}


def test_generated_blocks_are_not_saved_as_canonical_unit_text(lesson):
    path, rows, cfg = lesson
    item = es.create_manual(path, "1.1", "interactive", es.IdeaText(title="A", description="D", concept="P"))
    es.generate(path, item.id, mock=True)
    text = "### 1.1 Matrice\n00:00\n\nTesto originale.\n\n" + es.document_blocks(path)["1.1"][0]
    from rt.services.document_edit_service import _parse_structure
    macros, errors = _parse_structure("## 1. Macro\n" + text)
    assert not errors
    assert "assets/enrichment" not in "\n".join(line for _, line in macros[0].units[0].content_lines)


def test_export_references_both_poster_and_interactive_html(lesson):
    path, _, _ = lesson
    item = es.create_manual(path, "1.1", "interactive", es.IdeaText(title="A", description="D", concept="P"))
    es.generate(path, item.id, mock=True)
    current = es.get_element(es.load(path), item.id)
    from rt.storage.export import referenced_assets
    refs = referenced_assets(es.document_blocks(path)["1.1"][0], {n: n for n in (current.asset_image, current.asset_html)})
    assert set(refs) == {current.asset_image, current.asset_html}


# ---------------------------------------------------------------- schemi a specifica (rt-schema.js)

def _spec(**over):
    from rt.llm.enrichment_media import SchemaSpec
    data = {
        "title": "Via dei polioli",
        "groups": [{"id": "via", "label": "Via dei polioli"}],
        "nodes": [
            {"id": "glu", "label": "Glucosio", "kind": "condizione", "group": "via"},
            {"id": "sor", "label": "Sorbitolo", "kind": "entita", "group": "via", "sub": "accumulo"},
        ],
        "edges": [{"id": "e1", "from": "glu", "to": "sor", "kind": "trasforma", "label": "Aldosoreduttasi", "sub": "NADPH → NADP⁺"}],
        "views": [{"label": "Eccesso", "set": [{"id": "sor", "sub": "↑ accumulato", "state": "alto"}], "caption": "Si accumula"}],
    }
    data.update(over)
    return SchemaSpec.model_validate(data)


def test_schema_spec_for_renderer_and_problems():
    from rt.llm.enrichment_media import schema_body

    spec = _spec()
    data = spec.for_renderer()
    assert data["edges"][0]["from"] == "glu" and "source" not in data["edges"][0]
    assert data["views"][0]["set"] == {"sor": {"sub": "↑ accumulato", "state": "alto"}}
    assert "direction" not in data  # auto: sceglie il renderer
    assert spec.problems() == []
    body = schema_body(_spec(caption="chiude </script> qui"))
    assert body.startswith('<div id="visualization"></div><script>RTSchema.mount(')
    assert "</script> qui" not in body

    bad = _spec(edges=[{"id": "e1", "from": "glu", "to": "x"}], views=[{"label": "V", "nodes": ["y"]}])
    assert "arco e1: nodo sconosciuto x" in bad.problems()
    assert "«V»: nodo sconosciuto y" in bad.problems()


def test_schema_form_uses_spec_builder_and_retries_with_problems(lesson, monkeypatch):
    from rt.llm.enrichment_media import SchemaSpec

    path, rows, cfg = lesson
    item = es.create_manual(path, "1.1", "interactive", es.IdeaText(title="Schema", description="D", concept="C"), form="schema")
    with es.lesson_lock(path):
        st = es.load(path)
        es.get_element(st, item.id).brief = {"goal": "G", "form": "schema", "mode": "interactive", "facts": [], "default_state": "ok", "controls": [], "labels": [], "unknowns": []}
        es.save(path, st)

    first, second = _spec(), _spec(title="Seconda")
    mock_llm = Mock(side_effect=[first, second])
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", mock_llm)
    seen = []

    def fake_check(html, brief=None, libs=None):
        seen.append((html, libs))
        if '"title": "Seconda"' in html:
            return b"\x89PNGok", []
        return b"\x89PNGbad", ["resa: testo fuori dal riquadro o a meno di 2px dal bordo: nodo sor «accumulo» (stato iniziale)"]

    monkeypatch.setattr("rt.llm.enrichment_media.check_and_snapshot", fake_check)
    es.generate(path, item.id)

    assert mock_llm.call_count == 2
    assert all(call.kwargs["response_model"] is SchemaSpec for call in mock_llm.call_args_list)
    retry = mock_llm.call_args_list[1].kwargs["prompt"]
    assert "Specifica precedente:" in retry and "nodo sor «accumulo»" in retry
    assert seen[0][1] == ["dagre", "rtschema"] and "RTSchema.mount" in seen[0][0]
    el = es.get_element(es.load(path), item.id)
    assert el.check == {"errors": [], "attempts": 2, "best_attempt": 2}
    assert "RTSchema.mount" in (Path(path) / el.asset_html).read_text(encoding="utf-8")


def test_visual_judge_off_without_model_and_only_after_clean_checks(lesson, monkeypatch):
    from rt.llm.enrichment_media import VisualJudgeResult, visual_judge_enabled

    path, rows, cfg = lesson
    cfg.enrichment.visual_judge = True  # il vecchio flag da solo non accende nulla
    assert not visual_judge_enabled(cfg)
    monkeypatch.setattr("rt.llm.enrichment_media.load_config", lambda: cfg)
    item = es.create_manual(path, "1.1", "interactive", es.IdeaText(title="Schema", description="D", concept="C"), form="schema")
    with es.lesson_lock(path):
        st = es.load(path)
        es.get_element(st, item.id).brief = {"goal": "G", "form": "schema", "mode": "static", "facts": [], "default_state": "ok", "controls": [], "labels": [], "unknowns": []}
        es.save(path, st)
    llm = Mock(side_effect=[_spec()])
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", llm)
    monkeypatch.setattr("rt.llm.enrichment_media.check_and_snapshot", lambda html, brief=None, libs=None: (b"\x89PNG", []))
    es.generate(path, item.id)
    assert llm.call_count == 1  # nessuna chiamata al controllo visivo

    cfg.jobs["enrichment_judge"].primary.provider = "openrouter"
    cfg.jobs["enrichment_judge"].primary.model = "vision/model"
    assert visual_judge_enabled(cfg)
    checks = iter([(b"\x89PNG1", ["resa: titolo del gruppo via attraversato dalla freccia e1 (stato iniziale)"]), (b"\x89PNG2", [])])
    monkeypatch.setattr("rt.llm.enrichment_media.check_and_snapshot", lambda html, brief=None, libs=None: next(checks))
    llm = Mock(side_effect=[_spec(), _spec(), VisualJudgeResult(ok=True, problems=[])])
    monkeypatch.setattr("rt.llm.client.LLMClient.call_structured", llm)
    es.generate(path, item.id)
    # 1° tentativo con errori automatici: niente controllo visivo; 2° pulito: un solo giro del controllo visivo
    assert [c.kwargs["job_name"] for c in llm.call_args_list] == ["enrichment_visualizer", "enrichment_visualizer", "enrichment_judge"]


def test_schema_renders_clean_in_real_browser():
    """(se Chromium è disponibile) lo schema reso da rt-schema.js passa i controlli di RT, compreso quello
    geometrico in ogni vista: sottotitoli diversi per vista, gruppi, etichette sulle frecce."""
    from playwright.sync_api import sync_playwright
    from rt.llm.enrichment_media import (FORM_LIBS, check_and_snapshot, find_capture_browser_executable,
                                         schema_body, standalone)

    try:
        with sync_playwright() as p:
            if not find_capture_browser_executable(p):
                pytest.skip("Chromium non disponibile in questo ambiente")
    except Exception:
        pytest.skip("Playwright non disponibile")
    spec = _spec(
        groups=[{"id": "via", "label": "Via dei polioli"}, {"id": "redox", "label": "Ramo redox e glutatione"}],
        nodes=[
            {"id": "glu", "label": "Glucosio intracellulare", "kind": "condizione", "group": "via", "sub": "fisiologico"},
            {"id": "sor", "label": "Sorbitolo", "kind": "entita", "group": "via"},
            {"id": "fru", "label": "Fruttosio", "kind": "entita", "group": "via"},
            {"id": "nadph", "label": "Disponibilità NADPH", "kind": "entita", "group": "redox", "detail": "Cofattore."},
            {"id": "gsh", "label": "Rigenerazione GSH", "kind": "protezione", "group": "redox"},
            {"id": "ros", "label": "ROS", "kind": "effetto", "group": "redox"},
        ],
        edges=[
            {"id": "e1", "from": "glu", "to": "sor", "kind": "trasforma", "label": "Aldosoreduttasi", "sub": "NADPH → NADP⁺"},
            {"id": "e2", "from": "sor", "to": "fru", "kind": "trasforma", "label": "Sorbitolo deidrogenasi", "sub": "NAD⁺ → NADH"},
            {"id": "e3", "from": "glu", "to": "nadph", "kind": "consuma"},
            {"id": "e4", "from": "nadph", "to": "gsh", "kind": "trasforma", "label": "Glutatione reduttasi"},
            {"id": "e5", "from": "gsh", "to": "ros", "kind": "riduce"},
        ],
        views=[
            {"label": "Glucosio fisiologico", "set": [{"id": "sor", "sub": "accumulo limitato"}, {"id": "fru", "sub": "accumulo limitato"},
                                                      {"id": "gsh", "sub": "rigenerazione efficiente"}], "caption": "Flusso ridotto"},
            {"label": "Eccesso di glucosio", "set": [{"id": "sor", "sub": "↑ accumulato", "state": "alto"}, {"id": "ros", "sub": "↑ aumentati", "state": "alto"},
                                                     {"id": "e4", "state": "debole"}], "caption": "Meno NADPH"},
        ],
    )
    html = standalone(schema_body(spec), libs=list(FORM_LIBS["schema"]))
    png, errors = check_and_snapshot(html, {"mode": "interactive", "controls": []}, libs=list(FORM_LIBS["schema"]))
    assert png.startswith(b"\x89PNG")
    assert errors == []



def test_schema_geometry_check_flags_text_on_border_and_crossed_group_label():
    """(se Chromium è disponibile) il controllo geometrico vede un testo che esce dal riquadro e un titolo di
    gruppo attraversato da una freccia, senza bisogno del controllo visivo."""
    from playwright.sync_api import sync_playwright
    from rt.llm.enrichment_media import _SCHEMA_GEOMETRY_JS, find_capture_browser_executable, launch_capture_browser

    try:
        with sync_playwright() as p:
            if not find_capture_browser_executable(p):
                pytest.skip("Chromium non disponibile in questo ambiente")
    except Exception:
        pytest.skip("Playwright non disponibile")
    page_html = """<!doctype html><body><script>window.RTSchema = {};</script>
<svg class="rts-svg" viewBox="0 0 400 200" width="400" height="200" style="font:14px sans-serif">
 <g class="rts-group" data-id="g"><rect x="10" y="10" width="300" height="180"/></g>
 <g class="rts-glabel" data-id="g"><text class="rts-group-label" x="20" y="28">RAMO REDOX</text></g>
 <g class="rts-edge" data-id="e1"><path class="rts-edge-line" d="M50,0 L50,120" fill="none" stroke="#000"/></g>
 <g class="rts-node" data-id="n"><rect x="150" y="60" width="60" height="30"/><text class="rts-node-label" x="180" y="88" text-anchor="middle">accumulo limitato</text></g>
</svg></body>"""
    with sync_playwright() as p:
        browser = launch_capture_browser(p)
        try:
            page = browser.new_page()
            page.set_content(page_html)
            issues = page.evaluate(_SCHEMA_GEOMETRY_JS)
        finally:
            browser.close()
    assert any("testo fuori dal riquadro" in i and "nodo n" in i for i in issues)
    assert any("titolo del gruppo g attraversato dalla freccia e1" in i for i in issues)


def test_scout_reply_trims_overlong_fields_and_extra_ideas():
    from rt.services.enrichment_service import ScoutReply
    idea = {"unit_id": "1.1", "kind": "interactive", "form": "schema", "mode": "interactive",
            "title": "T" * 80, "description": "riga uno\nriga due " + "d" * 200, "concept": "c" * 500,
            "utility": 0.9, "reason": "r" * 300}
    reply = ScoutReply.model_validate({"ideas": [idea] * 5})
    assert len(reply.ideas) == 3
    first = reply.ideas[0]
    assert len(first.title) <= 60 and len(first.description) <= 140 and "\n" not in first.description
    assert len(first.concept) <= 400 and len(first.reason) <= 200


def test_scout_clip_never_cuts_mid_word():
    from rt.services.enrichment_service import _clip
    text = "Mostra la via dei polioli. " + "Il sorbitolo si accumula nelle cellule " * 20
    assert _clip(text, 60) == "Mostra la via dei polioli."
    clipped = _clip("parola " * 30, 50)
    assert clipped.endswith("parola…") and len(clipped) <= 50


def test_standalone_and_ensure_view_bridge():
    from rt.llm.enrichment_media import VIEW_BRIDGE_MARKER, ensure_view_bridge, standalone

    html = standalone("<p>Contenuto</p>")
    assert html.count(VIEW_BRIDGE_MARKER) == 1
    assert html.index(VIEW_BRIDGE_MARKER) < html.rindex("</body>")

    # Idempotente: nessuna doppia iniezione.
    raw = html.encode("utf-8")
    assert ensure_view_bridge(raw) == raw

    legacy = b"<!doctype html><html><body><main id=\"rt-visualization-root\"></main></body></html>"
    injected = ensure_view_bridge(legacy)
    assert injected.count(VIEW_BRIDGE_MARKER.encode("utf-8")) == 1
    assert injected.index(VIEW_BRIDGE_MARKER.encode("utf-8")) < injected.rindex(b"</body>")
    assert ensure_view_bridge(injected) == injected

