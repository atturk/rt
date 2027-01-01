"""
Server per i test end-to-end della SPA (Playwright, fase F): API vera + worker + build della
SPA su una cartella lezioni di prova, isolata in una directory temporanea.

Uso (lo lancia frontend/playwright.config.ts):
    python scripts/e2e_server.py --port 8766 [--dir /tmp/rt-e2e]

Scrive frontend/e2e/.state/server.json con base_url e token API, che i test usano per
chiedere un link di accesso monouso (POST /api/v1/auth/login-link) e per rileggere dall'API.
Ogni avvio riparte da zero: lezioni, DB e configurazione vengono ricreati. Il worker gira con
--mock (LLM e risposte vocali finti), la Bot API di Telegram è finta
(tests/api_support.fake_telegram_server), la "Prova" dei modelli è in mock (RT_API_MOCK=1);
niente finestra di Finder per la scelta cartella. I download dei componenti sono simulati in memoria.
"""
import argparse
import json
import os
import shutil
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE_FILE = os.path.join(ROOT, "frontend", "e2e", ".state", "server.json")


def _workspace(base: str, telegram: bool = False, demo: bool = False) -> str:
    """cwd con config/ (da config.example) e lessons_root dentro base (chiave 3.x
    ancora rispettata, non più configurabile dalla SPA); HOME isolata."""
    import yaml
    if os.path.isdir(base):
        shutil.rmtree(base)
    work, lessons, home = (os.path.join(base, d) for d in ("work", "lessons", "home"))
    os.makedirs(lessons)
    os.makedirs(home)
    shutil.copytree(os.path.join(ROOT, "config.example"), os.path.join(work, "config"))
    with open(os.path.join(work, ".env"), "w", encoding="utf-8"):
        pass
    general_path = os.path.join(work, "config", "general.yaml")
    with open(general_path, encoding="utf-8") as f:
        general = yaml.safe_load(f) or {}
    general.setdefault("telegram", {})["lessons_root"] = lessons
    # Le notifiche Telegram sono spente di predefinito; gli e2e di Telegram le accendono (e le provano a spegnere)
    general["telegram"]["enabled"] = telegram
    general.setdefault("jev", {}).update(relevance_model="typesafe/jev-1.13", relevance_mode="shadow")
    # nessuna connessione nel config di esempio: senza questo ogni pagina porterebbe alla
    # configurazione guidata (la si prova in settings.spec.ts e nel job CI 'installer')
    general.setdefault("ui", {})["dismissed_notices"] = ["setup_wizard"]
    # gli e2e provano anche l'approvazione della scaletta: qui la lavorazione la aspetta sempre
    general["ui"]["outline_mode"] = "manual"
    if demo:
        from scripts.demo_data import config
        config(general)
    with open(general_path, "w", encoding="utf-8") as f:
        yaml.safe_dump(general, f, sort_keys=False, allow_unicode=True)
    os.environ["HOME"] = home
    os.environ["RT_NATIVE_FOLDER_PICKER"] = "0"
    os.environ["RT_COMPONENTS_AUTO"] = "0"
    os.environ["PYTHONPATH"] = os.pathsep.join(filter(None, [ROOT, os.environ.get("PYTHONPATH")]))
    os.environ.pop("RT_DATABASE_URL", None)
    os.environ.pop("RT_DATA_DIR", None)  # anche nell'ambiente cloud i dati degli e2e restano isolati
    os.environ["RT_SECRETS_FILE"] = os.path.join(work, "config", "secrets.enc")
    os.chdir(work)
    return lessons


def _plain_lesson(root: str, date: str, materia: str, argomenti: str) -> str:
    """Cartella con info.yaml e trascritto, come dopo 'rt setup'."""
    from tests.golden_support import INFO_YAML, TRANSCRIPT_MD
    folder = os.path.join(root, f"[{date}] {materia} - {argomenti}")
    os.makedirs(folder)
    with open(os.path.join(folder, "info.yaml"), "w", encoding="utf-8") as f:
        f.write(INFO_YAML.replace("2026-09-05", date).replace("BIOCHIMICA", materia).replace("Lipidi", argomenti))
    with open(os.path.join(folder, "trascritto grezzo.md"), "w", encoding="utf-8") as f:
        f.write(TRANSCRIPT_MD.replace("2026-09-05", date).replace("BIOCHIMICA", materia))
    return folder


def _stale_review(lesson: str) -> None:
    """Review come nelle lezioni revisionate prima di RT 3.3.2: impronta calcolata con
    review_v1.1, quindi STALE (il caso di Patologia del primo test reale, RT4-FA2)."""
    from rt.core.manifest import load_manifest, save_manifest
    manifest = load_manifest(lesson)
    record = manifest.phase_records["review"]
    record["processor_version"] = "review_v1.1"
    record["source_fingerprint"] = "0" * 64
    record.pop("input_hashes", None)
    save_manifest(manifest, lesson)


def _lessons(root: str) -> None:
    """BIOCHIMICA completa con audio; FISIOLOGIA solo setup; FARMACOLOGIA e PATOLOGIA con
    l'outline approvata e 10 issue della review da decidere (per la review contestuale);
    ANATOMIA come PATOLOGIA ma con la review non aggiornata e senza documento finale (build
    con conferma, recall e immagini prima del build); CHIRURGIA completa come BIOCHIMICA, solo
    per la modifica dell'anteprima (RT4-FA3), che rende il documento da ricreare."""
    from rt.services.outline_service import approve_outline
    from tests.api_support import add_audio, make_lesson, run_mock_pipeline
    done = make_lesson(root)
    add_audio(done)
    run_mock_pipeline(done, with_review=True, auto_accept=True)
    _plain_lesson(root, "2026-09-12", "FISIOLOGIA", "Il rene")
    for date, materia, argomenti in (("2026-09-19", "FARMACOLOGIA", "Recettori"),
                                     ("2026-09-20", "PATOLOGIA", "Infiammazione"),
                                     ("2026-09-03", "REVISIONE", "Verifica di prova")):
        lesson = _plain_lesson(root, date, materia, argomenti)
        add_audio(lesson)
        run_mock_pipeline(lesson, with_review=True, auto_accept=False)  # si ferma sull'outline
        approve_outline(lesson, channel="api")
        run_mock_pipeline(lesson, with_review=True, auto_accept=False)  # si ferma sulle issue
        if materia == "REVISIONE":
            from rt.pipeline.review import load_science_issues, save_science_issues
            from rt.core.models import ScienceIssue, ScienceType, ScienceSeverity
            from rt.services.phase_validation_service import validate_phase
            issues = load_science_issues(lesson)
            issues.append(ScienceIssue(id="sci_asr_test", type=ScienceType.ERR_ASR_ST,
                                      severity=ScienceSeverity.MEDIUM, unit_id=issues[0].unit_id,
                                      claim="Qualità dell’intera unità", reason="Issue ASR di prova"))
            save_science_issues(issues, lesson)
            # V5: soddisfa il job derivato prima della validazione della fixture.
            from rt.pipeline.build import write_automatic_documents
            from rt.services.documents_service import mark_documents_written
            write_automatic_documents(lesson)
            mark_documents_written(lesson)
            validate_phase(lesson, "review", channel="api")
    anatomia = _plain_lesson(root, "2026-09-21", "ANATOMIA", "Cuore")
    run_mock_pipeline(anatomia, with_review=True, auto_accept=False)
    approve_outline(anatomia, channel="api")
    run_mock_pipeline(anatomia, with_review=True, auto_accept=False)
    _stale_review(anatomia)
    chirurgia = _plain_lesson(root, "2026-09-01", "CHIRURGIA", "Suture")
    add_audio(chirurgia)
    run_mock_pipeline(chirurgia, with_review=True, auto_accept=True)
    # Lezione con due unità reali per navigazione e stato di studio, senza mock delle API.
    _study_lesson(root)
    # Vicina pronta e indipendente dalle prove che modificano CHIRURGIA.
    _study_lesson(root, materia="STUDIO_NAV", argomenti="Navigazione di prova")
    _study_lesson(root, materia="VERIFICA PARTE", argomenti="Selezione di prova", date="2026-08-09")
    _study_lesson(root, materia="VERIFICA LIVE", argomenti="Risultati progressivi", date="2026-08-10")
    os.environ["RT_E2E_REVIEW_LIVE_LESSON"] = os.path.join(root, "[2026-08-10] VERIFICA LIVE - Risultati progressivi")
    _recall_review_lesson(root)
    _comparison_lesson(root)
    # Come le lezioni reali da RT 4.0: testi nel DB, media in media/ (le cartelle vanno nel backup).
    from rt.storage.migrate import migrate_storage
    report = migrate_storage(root)
    if report.errors:
        raise RuntimeError("; ".join(report.errors))


def _study_lesson(root: str, *, materia: str = "STUDIO", argomenti: str = "Unità di prova", date: str = "2026-09-02") -> str:
    from rt.core.lesson_paths import lesson_path
    from rt.core.segments import load_segments_json
    from rt.pipeline.outline import load_outline, save_outline
    from rt.services.outline_service import approve_outline
    from rt.services.phase_validation_service import validate_phase
    from tests.api_support import run_mock_pipeline
    path = _plain_lesson(root, date, materia, argomenti)
    run_mock_pipeline(path, with_review=False, auto_accept=False)
    segments = load_segments_json(lesson_path(path, "segments.json")).segments
    middle = len(segments) // 2
    outline = load_outline(path)
    first = outline.macro_sections[0].units[0]
    outline.macro_sections = outline.macro_sections[:1]
    outline.macro_sections[0].units = [
        first.model_copy(update={"id": "1.1", "title": "Prima unità", "end_segment_id": segments[middle - 1].id}),
        first.model_copy(update={"id": "1.2", "title": "Seconda unità", "start_segment_id": segments[middle].id}),
    ]
    save_outline(outline, path)
    validate_phase(path, "outline", channel="api")
    approve_outline(path, channel="api")
    result = run_mock_pipeline(path, with_review=False, auto_accept=True)
    if result.error:
        raise RuntimeError(result.error)

    from rt.pipeline.rewrite import load_draft, save_draft
    draft = load_draft(path)
    draft.units[0].content = "Formula $z$. un’impostazione un'impostazione. " + draft.units[0].content
    draft.units[1].content += '\n\n' + r'$$\sum_{i=1}^{6} x_i$$'
    save_draft(draft, path, manual=True)
    validate_phase(path, "rewrite", channel="api")
    result = run_mock_pipeline(path, with_review=False, auto_accept=True)
    if result.error:
        raise RuntimeError(result.error)
    return path


def _recall_review_lesson(root: str) -> None:
    from rt.core.models import RecallBank, RecallQuestion, RecallQuestionType, ScienceIssue, ScienceSeverity, ScienceType
    from rt.pipeline.recall import save_recall_bank
    from rt.pipeline.review import save_science_issues
    from rt.services.recall_context import POLICY_VERSION

    path = _study_lesson(root, materia="RIEPILOGO RIPASSO", argomenti="Punti da rivedere", date="2026-08-11")
    save_recall_bank(RecallBank(questions=[
        RecallQuestion(id="recall_000001", type=RecallQuestionType.QUIZ, unit_ids=["1.1"],
                       question_text="Quale simbolo compare nella formula?",
                       options=["z", "r", "q", "v"], correct_index=0,
                       pregenerated_material="La formula contiene z.", generation_version=POLICY_VERSION),
        RecallQuestion(id="recall_000002", type=RecallQuestionType.MIRATA, unit_ids=["1.1"],
                       question_text="Come definisci un lipide?", risposta_attesa="Una molecola idrofoba.",
                       generation_version=POLICY_VERSION),
        RecallQuestion(id="recall_000003", type=RecallQuestionType.VASTA, unit_ids=["1.1", "1.2"],
                       question_text="Descrivi le due unità e collegale.",
                       punti=["Definizione di lipide", "Struttura", "Funzioni"],
                       generation_version=POLICY_VERSION),
    ], last_question_number=3), path)
    save_science_issues([
        ScienceIssue(id="sci_recap", type=ScienceType.ERR_ASR_ST, severity=ScienceSeverity.MEDIUM,
                     unit_id="1.2", claim="Trascrizione da controllare", reason="Il passaggio nell’audio è poco chiaro."),
    ], path)


def _comparison_lesson(root: str) -> None:
    import pymupdf

    from rt.core.materials import material_pages
    from rt.core.models import ScienceIssue, ScienceSeverity, ScienceType
    from rt.core.sources import add_source
    from rt.pipeline.build import write_automatic_documents
    from rt.pipeline.review import run_review, save_science_issues
    from rt.pipeline.rewrite import load_draft, save_draft
    from rt.services.documents_service import mark_documents_written
    from rt.services.phase_validation_service import validate_phase

    lesson = _study_lesson(root, materia="VERIFICA CONFRONTO", argomenti="Confronto di prova", date="2026-08-11")
    name = "Dispensa confronto.pdf"
    with pymupdf.open() as pdf:
        for number in (1, 2):
            pdf.new_page().insert_text((45, 50), f"Pagina {number} della dispensa di verifica.")
        source = add_source(lesson, "materiale", name, pdf.tobytes(), estrai="testo")
    material_pages(lesson, source, mock=True)

    draft = load_draft(lesson)
    for number, unit in enumerate(draft.units, start=1):
        unit.content = f"Passaggio {number}\n\n" + "Contesto del paragrafo da confrontare. " * 130
    draft.units[1].content += "\n\nPassaggio 3"
    save_draft(draft, lesson, manual=True)
    validate_phase(lesson, "rewrite", channel="api")
    run_review(lesson, force_mock=True)
    # Il file assente ha come suffisso il nome completo del PDF disponibile.
    proofs = (f"[Fonte: {name}, pag. 1]", "slide 2: seconda pagina", f"[Fonte: Altra {name}, pag. 2]")
    save_science_issues([
        ScienceIssue(id=f"sci_confronto_{number}",
                     type=ScienceType.ERR_REWRITE_DRIFT if number < 3 else ScienceType.ERR_CONCETTUALE,
                     severity=ScienceSeverity.HIGH, unit_id="1.1" if number == 1 else "1.2",
                     claim=f"Passaggio {number}", reason="Segnalazione di prova", prova=proof)
        for number, proof in enumerate(proofs, start=1)
    ], lesson)
    write_automatic_documents(lesson)
    mark_documents_written(lesson)
    validate_phase(lesson, "review", channel="api")


def _worker(args):
    """Solo e2e: una unità della fixture aspetta il segnale del test nel suo tmpdir."""
    import time
    from rt.pipeline import review
    from rt.cli import main as cli_main
    original = review._validated_review_issues
    live = os.environ.get("RT_E2E_REVIEW_LIVE_LESSON")

    def controlled(client, unit, prompt, lesson_dir, *rest, **kwargs):
        if live and os.path.realpath(lesson_dir) == live and unit.unit_id == "1.2":
            release = os.path.join(os.path.dirname(live), ".review-live.release")
            deadline = time.monotonic() + 120
            while not os.path.isfile(release):
                if time.monotonic() > deadline:
                    raise TimeoutError("L'e2e non ha liberato la seconda unità")
                time.sleep(.05)
        return original(client, unit, prompt, lesson_dir, *rest, **kwargs)

    review._validated_review_issues = controlled
    if os.environ.get("RT_DEMO"):
        from scripts.demo_mode import patch_worker
        patch_worker()
    cli_main(["worker", *args])
    return 0


def _mock_components() -> None:
    from rt.core import components

    installed: set[str] = set()

    def status(component_id: str) -> dict:
        if component_id not in components.VALID_COMPONENT_IDS:
            raise components.ComponentNotFound("Componente sconosciuto.")
        meta = components._component_meta(component_id)
        if component_id in (components.TRANSCRIPTION_ID, components.MACPARAKEET_ID):
            meta.update(available=True, unavailable_reason=None)
        ready = component_id in installed
        return {
            **meta,
            "state": "ready" if ready else "not_downloaded",
            "downloaded_bytes": meta["approx_bytes"] if ready else 0,
            "percent": 100 if ready else None,
        }

    def download(component_id: str) -> dict:
        if not status(component_id)["available"]:
            raise components.ComponentUnavailable("Componente non disponibile.")
        installed.add(component_id)
        return status(component_id)

    def remove(component_id: str) -> dict:
        installed.discard(component_id)
        return status(component_id)

    components.get_component = status
    components.start_download = download
    components.cancel_download = status  # i download simulati terminano subito
    components.delete_component = remove


def main() -> int:
    if sys.argv[1:2] == ["--worker"]:
        sys.path.insert(0, ROOT)
        return _worker(sys.argv[2:])
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--dir", default=os.path.join(tempfile.gettempdir(), "rt-e2e"))
    parser.add_argument("--demo", action="store_true",
                        help="Lezioni complete, risposte lente e stati ?demo=… per vedere tutte le schermate (scripts/demo_mode.py)")
    parser.add_argument("--telegram", action="store_true",
                        help="Notifiche Telegram accese (gli e2e di Telegram); senza, il predefinito: spente")
    args = parser.parse_args()
    sys.path.insert(0, ROOT)

    # realpath: su macOS la cartella temporanea è un link (/var -> /private/var) e l'API salva
    # la cartella delle lezioni risolta; i test la confrontano con quella di server.json.
    root = _workspace(os.path.realpath(args.dir), telegram=args.telegram, demo=args.demo)
    from rt.api import auth
    from rt.api.launcher import run_spa
    from rt.db.bootstrap import ensure_database
    from rt.db.engine import get_database

    ensure_database()
    if args.demo:
        from scripts import demo_mode
        demo_mode.prepare(os.path.realpath(args.dir))
        demo_mode.seed(root)
    else:
        _lessons(root)
    # Bot API finta per "Collega la chat" e per le notifiche: API e worker la ereditano dall'ambiente.
    from tests.api_support import fake_telegram_server
    _telegram, os.environ["RT_TELEGRAM_API_URL"] = fake_telegram_server()
    # "Prova" dei modelli in mock (nessuna chiamata LLM).
    os.environ["RT_API_MOCK"] = "1"
    token = auth.reset_token(get_database())
    base_url = f"http://127.0.0.1:{args.port}"
    os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
    with open(STATE_FILE, "w", encoding="utf-8") as f:
        json.dump({"base_url": base_url, "token": token, "lessons_root": root}, f)
    print(f"Server e2e su {base_url} (lezioni in {root})", flush=True)
    if args.demo:
        demo_mode.mock_components()
    else:
        _mock_components()
    # Il wrapper appartiene solo al server di prova, non al worker di produzione.
    import rt.api.launcher as launcher
    launcher.worker_command = lambda extra=None: [sys.executable, __file__, "--worker", *(extra or [])]
    worker_args = ["--mock"]
    if args.demo:
        demo_mode.patch_server()
        demo_mode.seed_api(token)
        demo_mode.start_jobs(base_url, token)
        worker_args += ["--concurrency", "8"]  # quattro lavorazioni restano ferme apposta
    return run_spa(port=args.port, open_browser=False, worker_args=worker_args)


if __name__ == "__main__":
    sys.exit(main())
