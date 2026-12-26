#!/usr/bin/env python3
"""
Crea l'archivio di esempio rt/assets/esempio/lezione-esempio.rt.

La lezione si costruisce con la pipeline vera in modalità mock, ma con risposte "scritte a
mano" al posto di quelle generiche del mock: così i file (scaletta, draft, verifica,
domande) hanno sempre lo schema attuale di RT. Se lo schema cambia basta rilanciare lo
script (il test tests/test_sample_lesson.py controlla che l'archivio incluso sia valido).
"""
import os
import shutil
import sys
import tempfile
from typing import Optional
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

DEFAULT_SCREENSHOT_DIR = os.path.join(ROOT_DIR, "rt", "assets", "esempio", "screenshot")

FOLDER_NAME = "[2026-10-01] ESEMPIO - Introduzione a RT"
LESSON_TITLE = "Introduzione a RT"

INFO_YAML = """data: '2026-10-01'
materia: ESEMPIO
titolo: Introduzione a RT
docente: Team RT
anno: 2026
esempio: true
"""

TRANSCRIPT_MD = """---
data: '2026-10-01'
materia: ESEMPIO
titolo: Introduzione a RT
---

*00:00*
Questa è una lezione di esempio, già pronta: non costa niente e serve a provare RT. Una lezione vera parte dall'audio, che RT trascrive sul computer.

*00:25*
Il testo si legge e si corregge nello stesso posto: fai clic su una parola e riscrivila. Il timecode sotto ogni titolo dice il minuto dell'audio.

*00:50*
Per trascrivere, RT usa il motore sul computer e al servizio di IA manda solo il testo. La Verifica confronta il testo con il trascritto e con le fonti.

*01:15*
Finché un'unità ha segnalazioni da decidere, il Ripasso non pone le sue domande. La Verifica ha un costo, una chiamata per unità.

*01:40*
Nello Studio leggi un'unità alla volta e con il tasto S cambi il suo stato: da imparare, in apprendimento, appresa, ignorata.

*02:05*
Nel pannello Domande premi Ripassa e rispondi ai quiz uno alla volta. Le domande aperte le corregge il modello.

*02:30*
Per una lezione nuova premi il più in cima alla barra laterale, aggiungi l'audio e i materiali e premi Avvia.

*02:55*
Mentre RT lavora segui le fasi in Lavorazioni. Puoi chiudere la finestra: RT continua in background.
"""

# (macro, titolo macro, unità, titolo unità, testo rielaborato — 80-150 parole per unità)
# Ogni unità dice cosa provare dentro questa lezione, con i nomi esatti dei pulsanti (docs/guida/).
UNITS = [
    (
        "1",
        "Leggere e correggere",
        "1.1",
        "Cos'è questa lezione",
        "Questa è una lezione di esempio, già elaborata. Non costa niente e funziona anche senza chiave. "
        "Ogni unità ti dice cosa provare: fallo mentre leggi.\n\n"
        "Una lezione vera nasce così. Dai a RT l'audio della lezione e, se li hai, slide, PDF o foto della lavagna. "
        "RT trascrive l'audio sul computer e divide il testo in sezioni e unità: la **scaletta**. "
        "Poi riscrive ogni unità in modo leggibile, la confronta con le fonti nella **Verifica** "
        "e prepara le domande per il ripasso.\n\n"
        "Quando non ti serve più, eliminala come ogni altra lezione. "
        "Per riaverla: **Impostazioni › Info e aggiornamenti › Lezione di esempio**.",
    ),
    (
        "1",
        "Leggere e correggere",
        "1.2",
        "Correggere il testo",
        "Leggi e correggi nello stesso posto. Prova adesso: fai clic su questa parola, **prova**, e riscrivila. "
        "Dopo un secondo, nella barra in alto il pallino diventa una spunta quando il testo è salvato "
        "(passandoci sopra si legge lo stato). **Esc** torna alla lettura.\n\n"
        "Puoi riscrivere titoli e testo. Non aggiungere, togliere o spostare sezioni e unità: "
        "sono legate all'audio e allo Studio.\n\n"
        "Sotto il titolo di ogni unità c'è il timecode, il minuto della registrazione in cui comincia. "
        "In una lezione con l'audio un clic lo fa partire da lì, e in basso compare la barra dell'audio. "
        "Questa lezione non ha audio: il clic non fa niente.\n\n"
        "La freccia accanto ai titoli chiude e riapre la sezione.",
    ),
    (
        "2",
        "Controllare con la Verifica",
        "2.1",
        "Una segnalazione da decidere",
        "La frase che segue è sbagliata apposta, finché non accetti la correzione.\n\n"
        "Per trascrivere, RT manda l'audio della lezione al servizio di IA.\n\n"
        "Apri **Verifica**, l'icona a scudo nella barra in alto. Trovi una segnalazione **Errore concettuale** "
        "su questa unità, con la **Correzione proposta** e il motivo. "
        "Con il pannello aperto la frase è evidenziata anche nel testo.\n\n"
        "Scegli:\n\n"
        "- **Accetta la correzione** (✓): la frase cambia.\n"
        "- **Mantieni il testo attuale** (✗): la frase resta com'è e la segnalazione si chiude.\n\n"
        "Dopo la scelta, in basso compare per qualche secondo **Annulla**, se cambi idea.",
    ),
    (
        "2",
        "Controllare con la Verifica",
        "2.2",
        "Perché decidere tutto",
        "Finché un'unità ha segnalazioni da decidere, il Ripasso non pone le sue domande. "
        "Nel pannello **Domande** quelle domande hanno un puntino arancione. "
        "Qui succede alla domanda dell'unità precedente: decidi la segnalazione e torna fra quelle da porre.\n\n"
        "In una lezione vera la Verifica parte da sola dopo la rielaborazione, se in **Nuova lezione** "
        "era acceso **Verifica**. Puoi farla anche dopo, con il pulsante **Verifica** del pannello. "
        "Oppure su un pezzo di testo: selezionalo, tasto destro › **Verifica questa parte**.\n\n"
        "Ogni unità verificata è una chiamata al modello e ha un costo. "
        "Con molte segnalazioni, **Accetta tutte le correzioni da decidere** le accetta in un colpo.",
    ),
    (
        "3",
        "Studiare e ripassare",
        "3.1",
        "Studiare un'unità alla volta",
        "Apri lo **Studio** con l'icona del libro nella barra in alto. Leggi un'unità alla volta e segni a che punto sei.\n\n"
        "Prova questi tasti:\n\n"
        "- **S** cambia lo stato dell'unità: **Da imparare**, **In apprendimento**, **Appresa**, **Ignorata**.\n"
        "- **Z** apre la modalità zen: resta solo il testo.\n"
        "- **L** mostra il testo una parola alla volta.\n"
        "- **D** apre le domande dell'unità.\n\n"
        "In **Strumenti** trovi evidenziatore e gomma. "
        "Quando riapri lo Studio, RT salta le unità **Appresa** e **Ignorata**. "
        "Nell'elenco delle lezioni l'anello accanto alla lezione mostra quanto hai studiato.",
    ),
    (
        "3",
        "Studiare e ripassare",
        "3.2",
        "Ripassare con le domande",
        "Apri **Domande**, l'icona a cervello, la prima nella barra in alto. "
        "Questa lezione ha cinque quiz. Premi **Ripassa**: arriva una domanda alla volta.\n\n"
        "Nei quiz il clic su un'alternativa è già la risposta, e RT mostra subito quella giusta. "
        "Nelle domande aperte scrivi o rispondi a voce, e il modello corregge: per quelle serve la chiave.\n\n"
        "In basso, **Salta** rimanda la domanda e **Termina** chiude la sessione.\n\n"
        "Nelle tue lezioni RT genera le domande con l'IA. Dal pannello ne generi altre, le correggi "
        "e scegli quali ripassare. Per ripassare più lezioni insieme, selezionale nell'elenco "
        "e premi **Ripasso sulle lezioni selezionate**.",
    ),
    (
        "4",
        "Le tue lezioni",
        "4.1",
        "La prima lezione vera",
        "Premi **+** in cima alla barra laterale: si apre **Nuova lezione**. "
        "La graffetta accanto al timecode mostra com'è fatta: un clic apre la miniatura, un clic sulla miniatura la ingrandisce.\n\n"
        "1. Trascina l'audio nel riquadro, o fai clic per sceglierlo. I video non vanno: estrai prima l'audio.\n"
        "2. Con **+ Materiali** aggiungi slide, PDF, foto della lavagna o appunti. Sono facoltativi.\n"
        "3. Controlla materia, docente, data e ora. Se hai un orario in **Calendario**, RT sceglie l'ora da solo.\n"
        "4. Premi **Avvia**.\n\n"
        "Puoi anche trascinare i file sulla finestra di RT: **Nuova lezione** si apre da sola.\n\n"
        "Per le lezioni nuove servono una chiave e un modello. "
        "Se mancano, riapri **Impostazioni › Info e aggiornamenti › Configurazione guidata**.",
    ),
    (
        "4",
        "Le tue lezioni",
        "4.2",
        "Mentre RT lavora",
        "Nell'elenco la lezione resta **In corso** finché RT lavora. "
        "Le fasi sono trascrizione, scaletta, rielaborazione, verifica e documento. "
        "Le segui in **Lavorazioni**, l'icona sopra le Impostazioni nella barra laterale.\n\n"
        "Puoi chiudere la finestra: RT continua in background. "
        "L'icona resta nella barra dei menu, o accanto all'orologio su Windows.\n\n"
        "Quando la lezione è **Pronta** o **Da verificare**, rifai quello che hai provato qui: "
        "leggi, decidi le segnalazioni, studia, ripassa.\n\n"
        "Quanto hai speso lo vedi in **Dettagli**, alla voce **Costo**. "
        "**Esporta** salva la lezione in Markdown, PDF o .rt. Per il resto c'è la **Guida**.",
    ),
]

# Testo alternativo delle schermate in rt/assets/esempio/screenshot/<unità>.webp
SCREENSHOT_ALT = {
    "4.1": "La finestra Nuova lezione con un audio, una slide, materia, docente, data e ora",
}

TOPICS = [
    "Leggere e correggere",
    "Verifica e segnalazioni",
    "Studio e stati delle unità",
    "Ripasso con le domande",
    "Nuova lezione e Lavorazioni",
]

ISSUE = {
    "unit": "2.1",
    "citazione": "Per trascrivere, RT manda l'audio della lezione al servizio di IA.",
    "sostituzione": "Per trascrivere, RT usa il motore sul computer: al servizio di IA manda solo il testo.",
    "motivazione": "Nel trascritto l'audio si trascrive sul computer e al servizio di IA arriva solo il testo.",
}

QUESTIONS = {
    "1.2": (
        "Come correggi una parola nel testo di una lezione?",
        [
            "Esporti in Markdown, correggi e reimporti",
            "Fai clic sulla parola e la riscrivi: RT salva da solo",
            "Apri le Impostazioni e cerchi la parola",
            "Non si può: il testo è di sola lettura",
        ],
        1,
    ),
    "2.1": (
        "Dove viene trascritto l'audio di una lezione?",
        [
            "Sul servizio di IA che hai scelto",
            "Su un server di RT",
            "Sul tuo computer",
            "Sul telefono",
        ],
        2,
    ),
    "2.2": (
        "Cosa succede alle domande di un'unità con segnalazioni ancora da decidere?",
        [
            "Vengono cancellate",
            "Il Ripasso non le pone finché non decidi",
            "Il Ripasso le pone per prime",
            "Diventano domande aperte",
        ],
        1,
    ),
    "3.1": (
        "Nello Studio, quale tasto cambia lo stato dell'unità?",
        ["Z", "L", "D", "S"],
        3,
    ),
    "4.1": (
        "Come apri la finestra Nuova lezione?",
        [
            "Con il + in cima alla barra laterale",
            "Da Impostazioni › Avanzate",
            "Con un doppio clic sul titolo di una lezione",
            "Dal Calendario soltanto",
        ],
        0,
    ),
}


def _scripted_response(original):
    """Risposte del mock sostituite con il contenuto della lezione di esempio."""
    import re
    from rt.core.models import DraftUnit, LessonTopics, Outline, OutlineMacro, OutlineUnit, RecallQuestion

    def unit_segments(prompt):
        return list(dict.fromkeys(re.findall(r"seg_\d{6,}", prompt)))

    def fake(self, job_name, prompt, response_model):
        name = response_model.__name__
        if name == "Outline":
            segs = unit_segments(prompt) or [f"seg_{i + 1:06d}" for i in range(len(UNITS))]
            while len(segs) < len(UNITS):
                segs.append(segs[-1])
            groups = {}
            for i, (mid, mtitle, uid, utitle, _text) in enumerate(UNITS):
                groups.setdefault((mid, mtitle), []).append(OutlineUnit(
                    id=uid, title=utitle, start_segment_id=segs[i], end_segment_id=segs[i], key_concepts=[utitle]))
            macros = [OutlineMacro(id=mid, title=mtitle, units=units) for (mid, mtitle), units in groups.items()]
            return Outline(lesson_title=LESSON_TITLE, macro_sections=macros)
        if name == "LessonTopics":
            return LessonTopics(argomenti=TOPICS)
        if name == "DraftUnit":
            match = re.search(r"ID:\s*([0-9.]+)", prompt)
            uid = match.group(1) if match else UNITS[0][2]
            unit = next(u for u in UNITS if u[2] == uid)
            segs = unit_segments(prompt) or ["seg_000001"]
            return DraftUnit(unit_id=uid, title=unit[3], start_segment_id=segs[0], end_segment_id=segs[-1],
                             source_segment_ids=segs, content=unit[4])
        if name == "ReviewFindingList":
            match = re.search(r"UNITÀ:\s*([0-9.]+)", prompt)
            if match and match.group(1) == ISSUE["unit"] and ISSUE["citazione"] in prompt:
                return response_model(issues=[{"tipo": "concettuale", "gravita": "media",
                                               "citazione": ISSUE["citazione"],
                                               "motivazione": ISSUE["motivazione"],
                                               "sostituzione": ISSUE["sostituzione"]}])
            return response_model(issues=[])
        if name == "RecallQuestion":
            match = re.search(r"UNIT[ÀA]:\s*([\w.]+)", prompt)
            uid = match.group(1) if match else ""
            if uid in QUESTIONS:
                text, options, correct = QUESTIONS[uid]
                return RecallQuestion(id="recall_mock", type="quiz", unit_ids=[uid], question_text=text,
                                      options=options, correct_index=correct)
        return original(self, job_name, prompt, response_model)
    return fake


def _rewrite_questions(path: str) -> None:
    """Il mock del recall scrive domande generiche: tiene una domanda per le unità di QUESTIONS
    e le dà testo e opzioni veri."""
    import json
    with open(path, encoding="utf-8") as f:
        bank = json.load(f)
    kept, seen = [], set()
    for question in bank.get("questions", []):
        uid = (question.get("unit_ids") or [""])[0]
        if uid in QUESTIONS and uid not in seen:
            seen.add(uid)
            text, options, correct = QUESTIONS[uid]
            question.update(question_text=text, options=options, correct_index=correct,
                            pregenerated_material=f"La risposta corretta è «{options[correct]}».")
            kept.append(question)
    bank["questions"] = kept
    with open(path, "w", encoding="utf-8") as f:
        json.dump(bank, f, ensure_ascii=False, indent=2)


def _attach_screenshots(lesson_dir: str, screenshot_dir: Optional[str]) -> None:
    """Allega alle unità gli screenshot WebP trovati in <screenshot_dir>/<unit_id>.webp.
    Se i file mancano non fa nulla e non solleva errori."""
    if not screenshot_dir or not os.path.isdir(screenshot_dir):
        return
    from rt.pipeline.add_images import (
        compute_image_hash,
        load_image_descriptions,
        save_image_descriptions,
        save_raw_image,
    )
    from rt.pipeline.build import run_build
    from rt.pipeline.image_placement import save_image_placement

    descriptions = load_image_descriptions(lesson_dir)
    placement_units = {}
    for _mid, _mtitle, uid, utitle, _text in UNITS:
        shot_path = os.path.join(screenshot_dir, f"{uid}.webp")
        if not os.path.isfile(shot_path):
            continue
        with open(shot_path, "rb") as f:
            raw_bytes = f.read()
        img_hash = compute_image_hash(raw_bytes)
        rel_path = save_raw_image(lesson_dir, raw_bytes, img_hash, ext=".webp")
        descriptions[img_hash] = {
            "filename": rel_path,
            "source": f"sample:{uid}",
            "slide_title": utitle,
            "alt_text": SCREENSHOT_ALT.get(uid, f"Schermata di RT: {utitle}"),
            "summary_keywords": [utitle],
        }
        placement_units[uid] = [img_hash]

    if not placement_units:
        return
    save_image_descriptions(lesson_dir, descriptions)
    save_image_placement(lesson_dir, macros={}, carousel=False, units=placement_units)
    run_build(lesson_dir, force=True, rename_folder=False)


def build_sample_lesson(output_path: str, screenshot_dir: Optional[str] = DEFAULT_SCREENSHOT_DIR) -> str:
    from rt.llm.client import LLMClient
    from rt.llm.jev_client import JevError
    from rt.services.context import RunContext
    from rt.services.pipeline_service import PipelineOptions, run_pipeline
    from rt.storage.export import export_zip

    temp_root = tempfile.mkdtemp(prefix="rt-sample-lesson-")
    lesson_dir = os.path.join(temp_root, FOLDER_NAME)
    os.makedirs(lesson_dir)
    try:
        with open(os.path.join(lesson_dir, "info.yaml"), "w", encoding="utf-8") as f:
            f.write(INFO_YAML)
        with open(os.path.join(lesson_dir, "trascritto grezzo.md"), "w", encoding="utf-8") as f:
            f.write(TRANSCRIPT_MD)
        original = LLMClient._generate_mock_response
        secrets_env = {} if os.environ.get("RT_SECRETS_FILE") else {
            "RT_SECRETS_FILE": os.path.join(temp_root, "absent-secrets.enc"),
        }
        with (
            mock.patch.dict(os.environ, secrets_env),
            mock.patch.object(LLMClient, "_generate_mock_response", _scripted_response(original)),
            mock.patch("rt.llm.jev_client.call_jev", side_effect=JevError("disabilitato nella generazione esempio")),
            mock.patch("rt.security.secrets.keyring_get_master_key", return_value=None),
        ):
            # La lezione si fa senza Verifica: le domande nascono prima della segnalazione (il recall
            # salta le unità con segnalazioni aperte). Poi la Verifica, senza auto_accept: la
            # segnalazione dell'unità ISSUE resta da decidere, è l'esercizio proposto dalla lezione.
            options = PipelineOptions(mock=True, with_review=False, rename=False)
            result = run_pipeline([lesson_dir], options, RunContext())
            if result.error:
                raise RuntimeError(f"Pipeline della lezione di esempio fallita: {result.error}")
            try:
                from rt.services.recall_service import generate_pool
                generate_pool(lesson_dir, force_mock=True, qtypes=["quiz"])
                _rewrite_questions(os.path.join(lesson_dir, "_state", "recall_questions.json"))
            except Exception as exc:  # noqa: BLE001 - le domande sono un di più
                print(f"⚠️  Domande di esempio non generate: {exc}")
            from rt.pipeline.build import run_build
            from rt.pipeline.review import run_review
            run_review(lesson_dir, force_mock=True)
            run_build(lesson_dir, force=True, rename_folder=False)

        _attach_screenshots(lesson_dir, screenshot_dir)

        for noise in ("llm_debug.log", "telemetry_summary.json"):
            path = os.path.join(lesson_dir, "_state", noise)
            if os.path.exists(path):
                os.remove(path)
        archive_bytes = export_zip(lesson_dir, scope="all")
        os.makedirs(os.path.dirname(output_path), exist_ok=True)
        with open(output_path, "wb") as f:
            f.write(archive_bytes)
        size_kb = os.path.getsize(output_path) / 1024
        print(f"✅ Lezione di esempio creata in {output_path} ({size_kb:.1f} KB)")
        if size_kb > 3072:
            raise ValueError(f"L'archivio supera 3 MB: {size_kb:.1f} KB")
        return output_path
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)


if __name__ == "__main__":
    # Mai i dati veri: cartella dati temporanea (database, lock, segreti) anche se RT_DATA_DIR è già impostata.
    # Il 27/11 una versione dello script senza questo isolamento ha migrato il database vero del Mac di prova.
    sandbox = tempfile.mkdtemp(prefix="rt-sample-data-")
    os.environ["RT_DATA_DIR"] = sandbox
    os.environ["RT_DATABASE_URL"] = "off"
    os.environ.setdefault("RT_SECRETS_FILE", os.path.join(tempfile.gettempdir(), "rt-sample-absent-secrets.enc"))
    try:
        build_sample_lesson(os.path.join(ROOT_DIR, "rt", "assets", "esempio", "lezione-esempio.rt"))
    finally:
        shutil.rmtree(sandbox, ignore_errors=True)
