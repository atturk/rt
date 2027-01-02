"""
Dati finti della demo (scripts/demo_mode.py): una lezione già studiata, le fonti nell'Archivio, l'orario,
i modelli collegati, Telegram e le impostazioni personali. Tutto inventato: nessun nome o corso vero.

Per aggiungere uno stato nuovo dell'app: se vive nei dati, si aggiunge qui; se dipende dal sistema o
dalla rete (aggiornamenti, permessi, RT spento…), in frontend/scripts/demo-states.js.
"""
import io
import json
import math
import os
import tempfile
import wave
from datetime import date, datetime, timedelta, timezone

TEACHER, OTHER_TEACHER = "Docente di prova", "Altra docente di prova"
STUDIED_SUBJECT = "SCIENZE DELLA TERRA"
STUDIED_TITLE = "Il ciclo dell'acqua"
AUDIO_SECONDS = 205  # quanto il trascritto della lezione di esempio


def day(offset: int) -> str:
    """Le date sono relative a oggi: il Calendario è sempre pieno intorno alla settimana in corso."""
    return (date.today() + timedelta(days=offset)).isoformat()


def next_weekday() -> str:
    """Il prossimo giorno dal lunedì al venerdì: gli altri il Calendario li nasconde."""
    return next(day(n) for n in range(1, 4) if (date.today() + timedelta(days=n)).weekday() < 5)


# (titolo della sezione, titolo dell'unità, testo): due unità per sezione, come la lezione di esempio.
STUDIED_UNITS = [
    ("L'acqua sulla Terra", "Dove si trova l'acqua",
     "L'acqua copre circa il 71% della superficie terrestre, ma quasi tutta è salata. "
     "L'acqua dolce è meno del 3% del totale, e la maggior parte è chiusa nei ghiacci.\n\n"
     "| Serbatoio | Quota dell'acqua totale | Tempo di residenza |\n| --- | --- | --- |\n"
     "| Oceani | 97% | circa 3000 anni |\n| Ghiacci | 2% | da 20 a 10 000 anni |\n"
     "| Acque sotterranee | 0,7% | da settimane a millenni |\n| Atmosfera | 0,001% | circa 9 giorni |\n\n"
     "Il **tempo di residenza** è il tempo medio che una molecola passa in un serbatoio prima di uscirne."),
    ("L'acqua sulla Terra", "L'energia che muove il ciclo",
     "Il motore del ciclo è il **Sole**. Per far evaporare l'acqua serve energia, il *calore latente*, "
     "che torna disponibile quando il vapore condensa.\n\n"
     "L'energia assorbita da una massa $m$ che evapora è\n\n$$Q = m \\cdot L_v$$\n\n"
     "dove $L_v \\approx 2{,}5 \\cdot 10^6\\ \\text{J/kg}$. Per questo evaporare un solo litro d'acqua richiede "
     "più energia che portarlo da 0 a 100 °C."),
    ("Dall'oceano alle nuvole", "Evaporazione e traspirazione",
     "L'acqua passa nell'atmosfera per due strade:\n\n"
     "1. **Evaporazione**, dalle superfici libere: mari, laghi, suolo bagnato.\n"
     "2. **Traspirazione**, dalle foglie delle piante.\n\n"
     "Insieme si chiamano *evapotraspirazione*. Dipendono da temperatura, vento e umidità dell'aria: "
     "con l'aria già satura l'evaporazione si ferma, anche se fa caldo."),
    ("Dall'oceano alle nuvole", "Come nasce una nuvola",
     "L'aria umida sale, si espande e si raffredda di circa 1 °C ogni 100 metri. Alla **temperatura di rugiada** "
     "il vapore condensa intorno a piccole particelle, i nuclei di condensazione.\n\n"
     "> Senza nuclei di condensazione l'aria resterebbe limpida anche oltre il 100% di umidità.\n\n"
     "Le gocce di una nuvola sono così piccole che restano sospese. Cadono solo quando si uniscono."),
    ("Il ritorno a terra", "Pioggia, neve e grandine",
     "Le precipitazioni dipendono dalla temperatura degli strati attraversati:\n\n"
     "- **pioggia**, se lo strato vicino al suolo è sopra lo zero;\n"
     "- **neve**, se tutta la colonna d'aria è sotto lo zero;\n"
     "- **grandine**, se correnti forti riportano le gocce più volte in quota.\n\n"
     "In media sulla Terra cade circa un metro di pioggia all'anno, distribuito in modo molto diverso."),
    ("Il ritorno a terra", "Scorrimento e infiltrazione",
     "Quando la pioggia tocca il suolo, una parte scorre in superficie e una parte si infiltra. "
     "Il rapporto fra le due dipende dalla pendenza, dal tipo di terreno e dalla vegetazione.\n\n"
     "L'acqua infiltrata scende fino a uno strato impermeabile e riempie la **falda**. "
     "Su un terreno asfaltato l'infiltrazione è quasi nulla: per questo in città le piene sono più rapide."),
    ("L'uomo e il ciclo", "Il bilancio idrologico",
     "Per un bacino, quello che entra è uguale a quello che esce più quello che resta:\n\n"
     "$$P = E + R + \\Delta S$$\n\n"
     "con $P$ precipitazioni, $E$ evapotraspirazione, $R$ deflusso e $\\Delta S$ variazione delle riserve. "
     "Su tempi lunghi $\\Delta S$ è vicino a zero. Se resta negativo, la falda si sta svuotando."),
    ("L'uomo e il ciclo", "Che cosa sta cambiando",
     "Un'atmosfera più calda contiene più vapore, circa il 7% in più per ogni grado. "
     "Le piogge diventano meno frequenti e più intense.\n\n"
     "I ghiacciai si ritirano e i fiumi che alimentano hanno meno acqua in estate. "
     "Prelievi e dighe spostano a loro volta grandi quantità d'acqua da un serbatoio all'altro."),
]

PREDICTIONS = {  # unità: (testo, a voce, copertura, correttezza, attinenza)
    "1.1": ("Parlerà di oceani e ghiacciai e di quanta acqua dolce c'è.", False, 78, 92, 95),
    "1.2": ("Il Sole scalda l'acqua e la fa evaporare.", True, 55, 90, 88),
    "2.1": ("Come l'acqua passa dal mare all'aria, e forse le piante.", False, 70, 85, 93),
    "2.2": ("Le nuvole sono vapore che si vede.", False, 30, 40, 72),
}


# ---------------------------------------------------------------- file finti

def audio_file(path: str, seconds: int = AUDIO_SECONDS, tone: int = 150) -> str:
    """Un audio lungo quanto la lezione, con frasi e pause: la forma d'onda sembra un parlato."""
    import numpy as np
    rate = 8000
    time = np.arange(seconds * rate) / rate
    syllables = np.clip(np.sin(2 * np.pi * 2.7 * time) + .35, 0, 1)
    phrases = np.clip(np.sin(2 * np.pi * time / 7.3) * 3 + 1.6, 0, 1)
    pitch = tone + 25 * np.sin(2 * np.pi * .4 * time)
    phase = 2 * np.pi * np.cumsum(pitch) / rate
    voice = np.sin(phase) + .5 * np.sin(2 * phase) + .25 * np.sin(3 * phase)
    loudness = .5 + .4 * np.sin(2 * np.pi * time / 31)
    data = (voice * syllables * phrases * loudness * 5000).astype("<i2")
    with wave.open(path, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(data.tobytes())
    return path


def slides_pdf(slides: list) -> bytes:
    """PDF orizzontale con le immagini date: RT lo riconosce come slide."""
    import pymupdf
    with pymupdf.open() as pdf:
        for raw, text in slides:
            page = pdf.new_page(width=960, height=540)
            page.insert_image(page.rect, stream=raw)
            page.insert_text((60, 520), text, fontsize=9, color=(.5, .5, .5))
        return pdf.tobytes()


def text_pdf(title: str, paragraphs: list) -> bytes:
    """PDF verticale di solo testo: una dispensa."""
    import pymupdf
    with pymupdf.open() as pdf:
        for number, text in enumerate(paragraphs, start=1):
            page = pdf.new_page()
            page.insert_text((60, 80), f"{title} - pagina {number}", fontsize=18)
            page.insert_textbox(pymupdf.Rect(60, 110, 535, 780), (text + "\n\n") * 5, fontsize=11)
        return pdf.tobytes()


def photo(seed: int = 1) -> bytes:
    """Una foto finta della lavagna: gesso su verde, un po' storta."""
    from PIL import Image, ImageDraw, ImageFilter
    image = Image.new("RGB", (1200, 900), "#2c4a3a")
    draw = ImageDraw.Draw(image)
    for row in range(5):
        y = 130 + row * 130
        points = [(110 + i * 9, y + 14 * math.sin(i * (.5 + seed * .07) + row) * (i % 7 > 1)) for i in range(70 + (row * 17) % 35)]
        draw.line(points, fill="#e9efe6", width=5)
    draw.ellipse((820, 480, 1080, 740), outline="#f3dc86", width=7)
    draw.line((700, 420, 850, 520), fill="#f3dc86", width=7)
    out = io.BytesIO()
    image.rotate(2, fillcolor="#6d5a45").filter(ImageFilter.GaussianBlur(1)).save(out, "JPEG", quality=82)
    return out.getvalue()


# ---------------------------------------------------------------- lezioni

def _set_texts(lesson: str, units: list, title: str) -> None:
    """Titoli e testi propri al posto di quelli della lezione di esempio (stessa struttura: 4 sezioni da 2 unità)."""
    from rt.pipeline.outline import load_outline, save_outline
    from rt.services.outline_service import approve_outline
    from rt.services.phase_validation_service import validate_phase
    outline = load_outline(lesson)
    outline.lesson_title = title
    flat = iter(units)
    for macro in outline.macro_sections:
        for unit in macro.units:
            macro.title, unit.title, _text = next(flat)
            unit.key_concepts = [unit.title]
    save_outline(outline, lesson)
    validate_phase(lesson, "outline", channel="api")
    approve_outline(lesson, channel="api")


def _set_drafts(lesson: str, units: list) -> None:
    from rt.pipeline.rewrite import load_draft, save_draft
    from rt.services.phase_validation_service import validate_phase
    draft = load_draft(lesson)
    for unit, (_macro, title, text) in zip(draft.units, units):
        unit.title, unit.content = title, text
    save_draft(draft, lesson, manual=True)
    validate_phase(lesson, "rewrite", channel="api")


def write_lesson(root: str, date_: str, subject: str, topic: str, units: list, teacher: str = TEACHER) -> str:
    """Una lezione finita con testi propri, passata dalla pipeline vera in mock."""
    from scripts.make_sample_lesson import TRANSCRIPT_MD
    from tests.api_support import run_mock_pipeline
    folder = os.path.join(root, f"[{date_}] {subject} - {topic}")
    os.makedirs(folder)
    with open(os.path.join(folder, "info.yaml"), "w", encoding="utf-8") as f:
        f.write(f"data: '{date_}'\nmateria: {subject}\nargomenti: \"{topic}\"\ntitolo: \"{topic}\"\ndocente: {teacher}\nanno: 2026\n")
    times = [line for line in TRANSCRIPT_MD.splitlines() if line.startswith("*")]
    with open(os.path.join(folder, "trascritto grezzo.md"), "w", encoding="utf-8") as f:
        f.write(f"---\ndata: '{date_}'\nmateria: {subject}\n---\n\n")
        for time, (_macro, _title, text) in zip(times, units):
            f.write(f"{time}\n{text.split(chr(10))[0].replace('**', '')}\n\n")
    run_mock_pipeline(folder, with_review=True, auto_accept=False)
    _set_texts(folder, units, topic)
    run_mock_pipeline(folder, with_review=True, auto_accept=True)
    _set_drafts(folder, units)
    result = run_mock_pipeline(folder, with_review=True, auto_accept=True)
    if result.error:
        raise RuntimeError(result.error)
    return folder


def studied_lesson(root: str) -> str:
    return write_lesson(root, day(-2), STUDIED_SUBJECT, STUDIED_TITLE, STUDIED_UNITS)


def add_sources(lesson: str, slides: list, *, unused: bool = False) -> None:
    """Audio, appunti, slide, dispensa e foto: le fonti di una lezione vera, già usate."""
    from rt.core.materials import material_pages
    from rt.core.source_selection import record_used_selection
    from rt.core.sources import add_source, load_sources
    from rt.pipeline.source_update import _read_state, _write_state
    with tempfile.TemporaryDirectory(prefix="rt-demo-") as temp:
        audio = add_source(lesson, "audio", "Registrazione della lezione.wav", None,
                           source_path=audio_file(os.path.join(temp, "lezione.wav")))
    with open(os.path.join(lesson, "info.yaml"), "a", encoding="utf-8") as f:
        f.write(f"file_audio: {audio.file}\n")
    add_source(lesson, "appunti", "Appunti presi in aula.md",
               "# Appunti presi in aula\n\n- il docente insiste sulle definizioni\n- rivedere lo schema della seconda slide\n".encode())
    deck = add_source(lesson, "materiale", "Slide della lezione.pdf", slides_pdf(slides), uso="integra", affidabilita="alta")
    notes = add_source(lesson, "materiale", "Dispensa del corso.pdf", text_pdf("Dispensa del corso", [
        "Il testo della dispensa riprende gli argomenti della lezione con qualche dettaglio in più.",
        "La seconda pagina contiene gli esercizi consigliati.", "La terza pagina è una bibliografia."]),
        estrai="testo", nota="Usare solo per le definizioni.")
    board = add_source(lesson, "materiale", "Foto della lavagna.jpg", photo(), affidabilita="bassa")
    for source in (deck, notes, board):
        material_pages(lesson, source, mock=True)
    state = _read_state(lesson)
    state["used"] = [s.id for s in load_sources(lesson)]
    _write_state(lesson, state)
    record_used_selection(lesson)
    if unused:
        add_source(lesson, "materiale", "Approfondimento arrivato dopo.txt",
                   "Un testo aggiunto dopo la rielaborazione: RT propone di aggiornare la lezione.".encode())


def archive_only() -> None:
    """File nell'Archivio che nessuna lezione usa: i «Non usati»."""
    from rt.core.archive import register_file
    from rt.core.materials import material_pages
    from rt.core.sources import Source
    with tempfile.TemporaryDirectory(prefix="rt-demo-") as temp:
        def put(name, data, kind):
            path = os.path.join(temp, name)
            if isinstance(data, bytes):
                with open(path, "wb") as f:
                    f.write(data)
            else:
                data(path)
            sha = register_file(path, nome=name, tipo=kind)["impronta"]
            if kind in ("slide", "immagine"):  # le pagine lette quando stava in una lezione
                material_pages(temp, Source(id="src_000001", tipo="materiale", file=name, impronta=sha,
                                            aggiunta_il=day(-20), ordine=1), mock=True)
        put("Registrazione da assegnare.wav", lambda path: audio_file(path, 64, tone=190), "audio")
        put("Capitolo 3 con gli esercizi.pdf", text_pdf("Capitolo 3", ["Esercizi svolti."] * 6), "slide")
        put("Lavagna del laboratorio.jpg", photo(2), "immagine")
        put("Programma del corso.txt", "Programma del corso di prova.\n".encode(), "testo")


def questions(lesson: str) -> None:
    """Una domanda di ogni tipo, compreso il personalizzato, e una risposta con correzione."""
    from rt.core.models import RecallAnswer, RecallQuestion, RecallQuestionStatus as Status, RecallQuestionType as Type
    from rt.pipeline.recall import load_recall_bank, save_recall_bank
    from rt.services.recall_context import POLICY_VERSION
    bank = load_recall_bank(lesson)
    now = datetime.now()
    rows = [
        (Type.QUIZ, ["1.1"], "Quale serbatoio contiene più acqua?", dict(
            options=["I ghiacci", "Le acque sotterranee", "Gli oceani", "L'atmosfera"], correct_index=2,
            pregenerated_material="Gli oceani contengono circa il 97% dell'acqua.")),
        (Type.MIRATA, ["1.2"], "Perché evaporare un litro d'acqua richiede più energia che scaldarlo?", dict(
            risposta_attesa="Per il calore latente di vaporizzazione, circa 2,5 MJ/kg.")),
        (Type.QUIZ, ["2.1"], "Quando si ferma l'evaporazione?", dict(
            options=["Con l'aria satura", "Di notte", "Sotto i 20 °C", "Senza vento"], correct_index=0,
            pregenerated_material="Con l'aria satura il passaggio netto di molecole è nullo.")),
        (Type.MIRATA, ["2.2"], "Che cosa sono i nuclei di condensazione?", dict(
            risposta_attesa="Particelle su cui il vapore condensa.")),
        (Type.VASTA, ["3.1", "3.2"], "Descrivi il ritorno dell'acqua dall'atmosfera alla falda.", dict(
            punti=["Tipi di precipitazione", "Scorrimento e infiltrazione", "Ruolo del terreno", "La falda"])),
    ]
    outcomes = {0: ("Gli oceani", "corretta", 8, {}), 1: ("Perché bolle a 100 gradi.", "sbagliata", 7,
                dict(correttezza=30, completezza=20, attinenza=70,
                     evaluation="La temperatura di ebollizione non spiega l'energia: manca il calore latente."))}
    number = bank.last_question_number or len(bank.questions)
    for index, (kind, units, text, fields) in enumerate(rows):
        number += 1
        question = RecallQuestion(id=f"recall_{number:06d}", type=kind, unit_ids=units, question_text=text,
                                  generation_version=POLICY_VERSION, **fields)
        bank.questions.append(question)
        if index in outcomes:
            answer, outcome, days, scores = outcomes[index]
            question.status = Status.ANSWERED
            question.asked_at = (now - timedelta(days=days, minutes=2)).isoformat()
            bank.answers.append(RecallAnswer(question_id=question.id, answer_text=answer, outcome=outcome,
                                             answered_at=(now - timedelta(days=days)).isoformat(), **scores))
    bank.last_question_number = number
    save_recall_bank(bank, lesson)


def enrichment(lesson: str, *, generated: bool) -> None:
    """Idee proposte, un interattivo e un'immagine già generati, una generazione fallita e un'idea ignorata."""
    from rt.services import enrichment_service as service
    service.analyze(lesson, mock=True)
    if not generated:
        return
    text = service.IdeaText
    ready = [
        service.create_manual(lesson, "1.2", "interactive", text(
            title="Energia per evaporare", description="Cambia la massa e guarda l'energia richiesta.",
            concept="Q = m · Lv", mode="interactive"), form="funzione"),
        service.create_manual(lesson, "2.2", "image", text(
            title="Sezione di una nuvola", description="Gocce, nuclei e correnti.", concept="Nascita di una nuvola", mode="static")),
    ]
    for element in ready:
        service.generate(lesson, element.id, mock=True)
    failed = service.create_manual(lesson, "3.2", "interactive", text(
        title="Quanta acqua si infiltra", description="Pendenza e terreno.", concept="Infiltrazione", mode="interactive"),
        form="simulazione")
    ignored = service.create_manual(lesson, "4.1", "image", text(
        title="Bacino idrografico", description="Entrate e uscite.", concept="Bilancio", mode="static"))
    service.mutate(lesson, ignored.id, "dismiss")
    with service.lesson_lock(lesson):
        state = service.load(lesson)
        broken = service.get_element(state, failed.id)
        broken.status, broken.error = "error", "Errore finto della demo: il modello non ha risposto"
        service.save(lesson, state)


# ---------------------------------------------------------------- impostazioni, orario e studio, dall'API

def config(general: dict) -> None:
    """Prima dell'avvio: risposte finte ovunque, anche se una chiamata si dimentica di chiederle."""
    general["mock_llm"] = True


MODELS = ("modello-veloce", "modello-accurato", "modello-immagini")
PHASES = {"outline": 1, "rewrite": 1, "review": 1, "recall": 0, "image_description": 0, "enrichment_writer": 1,
          "enrichment_visualizer": 1, "enrichment_judge": 0, "enrichment_image": 2, "study_chat": 0}


def _schedule() -> dict:
    lessons = [(0, "09:00", "11:00", STUDIED_SUBJECT, TEACHER), (0, "14:00", "16:00", "DEMO COMPLETA", TEACHER),
               (1, "11:00", "13:00", "STATISTICA DI PROVA", OTHER_TEACHER), (2, "09:00", "11:00", STUDIED_SUBJECT, TEACHER),
               (2, "11:00", "12:30", "LABORATORIO DI PROVA", OTHER_TEACHER), (3, "14:30", "17:00", "STATISTICA DI PROVA", OTHER_TEACHER),
               (4, "10:00", "12:00", "DEMO COMPLETA", TEACHER)]
    return {"format": "rt-calendar", "version": 1, "exported_at": datetime.now(timezone.utc).isoformat(),
            "subjects": [{"name": STUDIED_SUBJECT, "teachers": [TEACHER]}, {"name": "STATISTICA DI PROVA", "teachers": [OTHER_TEACHER]},
                         {"name": "LABORATORIO DI PROVA", "teachers": [OTHER_TEACHER, TEACHER]}],
            "template": [dict(day_of_week=d, start_time=a, end_time=b, materia=m, docente=t, valid_from=day(-42)) for d, a, b, m, t in lessons],
            "overrides": []}


def _calendar(call, lessons: dict) -> None:
    call("POST", "/calendar/import", {"data": _schedule(), "dry_run": False})
    call("PUT", "/preferences/lessons.pianificazione", True)
    for materia in ("DEMO COMPLETA", "SCIENZE DELLA TERRA", "DEMO IN PROGRAMMA"):  # un'ora nel giorno esatto della lezione
        lesson = lessons[materia]
        call("POST", "/calendar/override", {"date": lesson["data"], "action": "added", "start_time": "17:00", "end_time": "18:30",
                                            "materia": materia, "docente": TEACHER})
    statuses = iter(("nonseguita", "saltare", "annullata", "seguire", "seguita"))
    for offset in range(-6, 7):
        for event in call("GET", f"/calendar/day?date={day(offset)}")["events"]:
            lesson = lessons.get(event["materia"])
            entry = {"date": day(offset), "entry_key": event["key"],
                     **{k: event[k] for k in ("template_entry_id", "override_id") if event.get(k) is not None}}
            if lesson and lesson["data"] == day(offset) and event.get("override_id"):
                call("POST", "/calendar/link-lesson", {**entry, "lesson_id": lesson["id"]})
            elif event["materia"] in ("STATISTICA DI PROVA", "LABORATORIO DI PROVA"):
                status = next(statuses, None)
                if status:
                    call("POST", "/calendar/entry-state", {**entry, "status": status, "note": "Aula cambiata" if status == "seguire" else None})
    call("POST", "/calendar/day-state", {"date": day(8), "status": "annullata", "note": "Sospensione delle lezioni"})


def _settings(call) -> None:
    call("POST", "/settings/connections", {"name": "Servizio di prova", "provider": "openrouter", "api_keys": ["sk-or-v1-chiave-finta-della-demo"]})
    call("POST", "/settings/connections/Servizio di prova/credentials", {"api_key": "sk-or-v1-seconda-chiave-finta"})
    call("POST", "/settings/connections", {"name": "Server locale", "provider": "openai_compatible",
                                           "base_url": "http://127.0.0.1:9/v1", "api_keys": ["chiave-finta"]})
    for model in MODELS:
        call("POST", "/settings/connections/Servizio di prova/models", {"model": f"demo/{model}"})
    for job, index in PHASES.items():
        call("PUT", f"/settings/phases/{job}", {"connection": "Servizio di prova", "model": f"demo/{MODELS[index]}"})
    call("PUT", "/settings/study-statuses", {"stati_studio": [
        {"id": "da-rivedere", "nome": "Da rivedere", "colore": "#8b5cf6", "icona": "RotateCcw", "salta": False, "appresa": False}],
        "ordine_stati_studio": ["da-imparare", "in-apprendimento", "da-rivedere", "appreso", "ignorata"]})
    call("POST", "/settings/questions", {
        "nome": "Esercizio numerico", "icona": "Calculator", "materie": [STUDIED_SUBJECT],
        "cerca": "Passaggi con una formula e i valori da sostituire.",
        "chiedi": "Scrivi un esercizio con i dati, chiedi il risultato e i passaggi.", "correzione": "soluzione",
        "varianti": "dopo", "varianti_numero": 1})
    call("PUT", "/settings/telegram", {"bot_token": "123456:TOKEN-FINTO-DELLA-DEMO-000000000000", "chat_id": "555123"})
    call("PUT", "/settings/telegram/enabled", {"enabled": True})


def _study(call, lesson: dict) -> None:
    base = f"/lessons/{lesson['id']}"
    for unit, status in {"1.1": "appreso", "1.2": "appreso", "2.1": "in-apprendimento", "2.2": "da-rivedere", "4.2": "ignorata"}.items():
        call("POST", f"{base}/study/units/{unit}/read")
        call("PUT", f"{base}/study/units/{unit}", {"status": status})
    for unit, (text, voice, *_scores) in PREDICTIONS.items():
        call("PUT", f"{base}/study/predictions/{unit}", {"text": text, "is_voice": voice})
    call("PUT", f"{base}/study/predictions/1.1", {"text": "Quasi tutta l'acqua è salata, quella dolce è nei ghiacci.", "kind": "richiamo"})


# La lavagna della lezione studiata: lo stesso disegno in Excalidraw e, per le stampe, in immagine.
SUN, SEA = (60, 50, 90), (30, 230, 340, 60)  # centro e diametro; rettangolo


def _drawing() -> list:
    def element(kind: str, number: int, x: float, y: float, width: float, height: float, **extra) -> dict:
        return {"id": f"demo-{number}", "type": kind, "x": x, "y": y, "width": width, "height": height, "angle": 0,
                "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid", "strokeWidth": 2,
                "strokeStyle": "solid", "roughness": 0, "opacity": 100, "groupIds": [], "frameId": None, "roundness": None,
                "seed": number, "version": 1, "versionNonce": number, "isDeleted": False, "boundElements": None,
                "updated": 1, "link": None, "locked": False, **extra}

    def label(number: int, x: float, y: float, text: str) -> dict:
        return element("text", number, x, y, len(text) * 10, 25, text=text, originalText=text, fontSize=20, fontFamily=5,
                       textAlign="left", verticalAlign="top", containerId=None, lineHeight=1.25, autoResize=True)

    def arrow(number: int, x: float, y: float, dx: float, dy: float) -> dict:
        return element("arrow", number, x, y, abs(dx), abs(dy), points=[[0, 0], [dx, dy]], lastCommittedPoint=None,
                       startBinding=None, endBinding=None, startArrowhead=None, endArrowhead="arrow", elbowed=False)
    x, y, size = SUN
    return [
        element("ellipse", 1, x - size / 2 + 20, y - size / 2 + 20, size, size, backgroundColor="#ffec99", strokeColor="#f08c00"),
        element("rectangle", 2, *SEA, backgroundColor="#a5d8ff", strokeColor="#1971c2"),
        arrow(3, 130, 110, 60, 100), arrow(4, 260, 220, 0, -130),
        label(5, 275, 140, "vapore"), label(6, 165, 247, "mare"), label(7, 150, 60, "calore"),
    ]


def _print(dark: bool) -> bytes:
    """Il disegno come lo lascia «Stampa», chiaro o scuro."""
    from PIL import Image, ImageDraw, ImageFont
    ink, paper = ("#e3e3e8", "#121212") if dark else ("#1e1e1e", "#ffffff")
    image = Image.new("RGB", (800, 620), paper)
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(36)
    for item in _drawing():
        x, y, w, h = (round(2 * item[k]) for k in ("x", "y", "width", "height"))
        if item["type"] == "ellipse":
            draw.ellipse((x, y, x + w, y + h), fill="#5c4a12" if dark else "#ffec99", outline="#f08c00", width=4)
        elif item["type"] == "rectangle":
            draw.rectangle((x, y, x + w, y + h), fill="#163a5c" if dark else "#a5d8ff", outline="#1971c2", width=4)
        elif item["type"] == "text":
            draw.text((x, y), item["text"], fill=ink, font=font)
        else:
            dx, dy = (2 * v for v in item["points"][1])
            draw.line((x, y, x + dx, y + dy), fill=ink, width=4)
            draw.ellipse((x + dx - 7, y + dy - 7, x + dx + 7, y + dy + 7), fill=ink)
    stream = io.BytesIO()
    image.save(stream, "PNG")
    return stream.getvalue()


def _board(client, lesson: dict) -> None:
    """Lavagna con un disegno e due stampe: una con i suoi disegni, una di disegni poi eliminati."""
    base = f"/api/v1/lessons/{lesson['id']}"
    drawing = _drawing()
    gone = [{**e, "id": f"{e['id']}-tolto", "y": e["y"] + 600, "isDeleted": True, "version": 2} for e in drawing]
    replies = [client.post(f"{base}/board", json={"client": "demo", "elements": drawing + gone, "background": "#ffffff"})]
    for unit, offset, side, out, elements in (("1.2", 30, "right", 120, drawing), ("2.2", 60, "left", 0, gone)):
        data = {"unit_id": unit, "offset": offset, "side": side, "width": 400, "height": 310, "out": out,
                "view": {"x": 0, "y": 600 if elements is gone else 0, "width": 400, "height": 310},
                "elements": [{**e, "isDeleted": False, "version": 1} for e in elements]}
        replies.append(client.post(f"{base}/stamps",
                                   files={"data": ("dati.json", json.dumps(data), "application/json"), "light": ("stampa.png", _print(False), "image/png"), "dark": ("scura.png", _print(True), "image/png")}))
    for reply in replies:
        if reply.status_code >= 400:
            raise RuntimeError(f"Dati della demo: lavagna -> {reply.status_code} {reply.text}")


def seed_api(app, token: str) -> None:
    """Quello che farebbe una persona dall'interfaccia, con le stesse chiamate, prima che il server parta."""
    from fastapi.testclient import TestClient
    client = TestClient(app, headers={"Authorization": f"Bearer {token}"})

    def call(method, path, body=None):
        reply = client.request(method, f"/api/v1{path}", json=body)
        if reply.status_code >= 400:
            raise RuntimeError(f"Dati della demo: {method} {path} -> {reply.status_code} {reply.text}")
        return reply.json() if reply.content else None

    lessons = {lesson["materia"]: lesson for lesson in call("GET", "/lessons")}
    _board(client, lessons[STUDIED_SUBJECT])  # prima dei lavori in coda, che occupano la lezione
    _settings(call)
    _calendar(call, lessons)
    _study(call, lessons[STUDIED_SUBJECT])
    exported = client.get(f"/api/v1/lessons/{lessons[STUDIED_SUBJECT]['id']}/export?format=zip&scope=all")  # «Ultime esportazioni»
    if exported.status_code >= 400:
        raise RuntimeError(f"Dati della demo: esportazione -> {exported.status_code} {exported.text}")
    seed_database(lessons)


def seed_database(lessons: dict) -> None:
    """Cose che nascono solo con il tempo: sessioni passate, minuti letti, chat, costi, lavorazioni di ieri."""
    from rt.db.engine import get_database
    from rt.db.models import Job, LlmCall, StudyChatMessage
    from rt.db.session import session_scope
    from rt.services import study_prediction, study_sessions
    studied, full = lessons[STUDIED_SUBJECT], lessons["DEMO COMPLETA"]
    path = studied["path"]
    saved = study_prediction._load_all(path)
    for unit, (*_rest, covered, correct, relevant) in PREDICTIONS.items():
        saved["units"][unit]["scores"] = {"copertura": covered, "correttezza": correct, "attinenza": relevant}
    study_prediction._save(path, saved)

    now = datetime.now(timezone.utc)
    data = study_sessions._load(path)
    data["unit_seconds"].update({"1.1": 71.0, "1.2": 64.0, "2.1": 48.0, "2.2": 25.0})
    start = now - timedelta(days=1, hours=1)
    data["history"] = [{"id": "demo-ieri", "unit_ids": ["1.1", "1.2"], "created_at": study_sessions._iso(start),
                        "completed_at": study_sessions._iso(start + timedelta(minutes=24)), "active_seconds": 1180.0,
                        "estimate_minutes": 22.0, "pause_minutes": 10, "pause_done": True,
                        "pause_seconds": 600, "pause": {"state": "done", "seconds": 600, "started_at": study_sessions._iso(start + timedelta(minutes=24)),
                                  "ended_at": study_sessions._iso(start + timedelta(minutes=34))}}]
    study_sessions._save(path, data)
    study_sessions.set_session(studied["id"], path, "2.1", "3.1", 5)

    moment = now.replace(tzinfo=None)
    phases = (("outline", 9200, 800, .004), ("rewrite", 21000, 6400, .021), ("review", 18000, 2100, .012),
              ("recall", 7600, 1500, .006), ("study_chat", 3100, 420, .002))
    with session_scope(get_database()) as session:
        for lesson in (studied, full):
            for job, sent, received, cost in phases:
                stamp = (moment - timedelta(days=1)).isoformat()
                row = dict(job=job, provider="openrouter", model=f"demo/{MODELS[1]}", input_tokens=sent, output_tokens=received,
                           total_tokens=sent + received, estimated_cost=cost, status="success", timestamp=stamp)
                session.add(LlmCall(lesson_id=lesson["id"], payload=dict(row), **row))
        chat = (("user", "Perché evaporare costa così tanta energia?", None),
                ("assistant", "Perché bisogna **staccare** le molecole dal liquido, non solo scaldarle. Per un chilo d'acqua:\n\n"
                              "| Passaggio | Energia |\n| --- | --- |\n| da 0 a 100 °C | 0,42 MJ |\n| evaporazione | 2,5 MJ |\n\n"
                              "In formula $Q = m \\cdot L_v$.", None),
                ("user", "E quando il vapore condensa?", None),
                ("assistant", "", "Errore finto della demo: il modello non ha risposto"))
        for index, (role, content, error) in enumerate(chat):
            session.add(StudyChatMessage(lesson_id=studied["id"], role=role, content=content, error=error, unit_id="1.2",
                                         model=f"demo/{MODELS[0]}" if role == "assistant" else None,
                                         cost=.0004 if role == "assistant" and not error else None,
                                         created_at=moment - timedelta(minutes=30 - index)))
        past = (("run_pipeline", "succeeded", None, None), ("run_pipeline", "cancelled", None, None),
                ("recall_generate", "failed", "Errore finto della demo: credito esaurito", None),
                ("run_pipeline", "waiting_for_provider", None, None),
                ("run_pipeline", "waiting_for_decision", None,
                 {"kind": "lesson_spend_limit", "payload": {
                    "limit_usd": .5, "spent_usd": .48, "next_usd": .26, "next_unknown_calls": 2, "submitted_batches": 1, "submitted_requests": 3}}))
        for index, (kind, state, error, decision) in enumerate(past):
            begun = moment - timedelta(hours=20 - index * 3)
            lesson = lessons["DEMO SPESA"] if decision else lessons["DEMO VERIFICA"] if error else studied if index % 2 else full
            session.add(Job(id=f"demo{index:028d}", type=kind, state=state, lesson_path=lesson["path"],
                            payload={"options": {"mock": True}}, error=error, decision=decision, attempts=1, created_by="web",
                            created_at=begun, started_at=begun, finished_at=begun + timedelta(minutes=6) if state in
                            ("succeeded", "failed", "cancelled") else None, updated_at=begun + timedelta(minutes=6)))
