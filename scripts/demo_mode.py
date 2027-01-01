"""
Modalità demo di scripts/e2e_server.py (--demo) e scripts/dev.sh (--demo): RT con dati finti ma
completi, per vedere e disegnare tutte le schermate senza lezioni vere e senza chiamate a pagamento.

Lezioni: una completa (testo in 8 unità, immagini, lavagna, audio, domande di ogni tipo, ripasso in scadenza,
previsioni), una con segnalazioni da decidere, una con la scaletta da approvare, una appena trascritta, una
fallita e quattro ferme per sempre a metà (trascrizione, scaletta, rielaborazione, verifica).

Le risposte finte dell'IA impiegano RT_DEMO_SECONDS secondi (predefinito 4). Per tenere una pagina in uno
stato basta aggiungere all'indirizzo:
    ?demo=caricamento   i dati non arrivano mai: scheletri e indicatori di caricamento
    ?demo=errore        ogni lettura fallisce
    ?demo=vuoto         gli elenchi sono vuoti
    ?demo=ia-ferma      ciò che si avvia da questa pagina resta «in corso»
    ?demo=ia-errore     ciò che si avvia da questa pagina fallisce
Lo stato resta finché la pagina non si ricarica: più riquadri affiancati, più stati.
"""
import contextvars
import json
import os
import shutil
import sys
import threading
import time
import unicodedata

STATES = {"ia-ferma", "ia-errore"}
HELD = "FERMA"  # nel nome della materia: il worker finto si ferma a metà della fase
HOLD_SECONDS = 24 * 3600
FULL = "[2026-12-28] DEMO COMPLETA - Lezione con tutto"
_page_state: "contextvars.ContextVar[str]" = contextvars.ContextVar("rt_demo_state", default="")


def _delay() -> float:
    return float(os.environ.get("RT_DEMO_SECONDS") or 4)


def _marks_dir() -> str:
    return os.environ["RT_DEMO_MARKS"]


# ---------------------------------------------------------------- dati

def _slide(number: int, title: str, color: str) -> bytes:
    """Una slide disegnata al momento: nessuna immagine vera nella repo."""
    import io
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new("RGB", (1280, 720), "white")
    draw = ImageDraw.Draw(image)
    # Il carattere incluso in Pillow non ha le lettere accentate.
    big, small = ImageFont.load_default(54), ImageFont.load_default(30)
    title = unicodedata.normalize("NFD", title).encode("ascii", "ignore").decode()
    draw.rectangle((0, 0, 1280, 120), fill=color)
    draw.text((50, 28), title, fill="white", font=big)
    if number % 3 == 0:  # grafico
        for i, height in enumerate((180, 310, 240, 400, 350)):
            draw.rectangle((160 + i * 200, 640 - height, 290 + i * 200, 640), fill=color)
        draw.line((120, 640, 1180, 640), fill="#444", width=4)
    elif number % 3 == 1:  # schema
        for i, text in enumerate(("Ingresso", "Passaggio", "Risultato")):
            x = 90 + i * 390
            draw.rounded_rectangle((x, 300, x + 300, 460), 24, outline=color, width=6)
            draw.text((x + 60, 360), text, fill="#222", font=small)
            if i < 2:
                draw.line((x + 305, 380, x + 385, 380), fill="#444", width=6)
    else:  # elenco
        for i in range(5):
            y = 190 + i * 95
            draw.ellipse((90, y, 114, y + 24), fill=color)
            draw.rounded_rectangle((150, y, 1050 - i * 90, y + 24), 12, fill="#d8dade")
    draw.text((1170, 670), str(number), fill="#666", font=small)
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


def _full_lesson(root: str) -> str:
    """Il testo della lezione di esempio inclusa in RT, come lezione normale con audio e Verifica."""
    from scripts.make_sample_lesson import TRANSCRIPT_MD
    from tests.api_support import add_audio, run_mock_pipeline
    folder = os.path.join(root, FULL)
    os.makedirs(folder)
    with open(os.path.join(folder, "info.yaml"), "w", encoding="utf-8") as f:
        f.write("data: '2026-12-28'\nmateria: DEMO COMPLETA\nargomenti: Lezione con tutto\ntitolo: Lezione con tutto\n"
                "docente: Docente di prova\nanno: 2026\n")
    with open(os.path.join(folder, "trascritto grezzo.md"), "w", encoding="utf-8") as f:
        f.write(TRANSCRIPT_MD.replace("materia: ESEMPIO", "materia: DEMO COMPLETA"))
    add_audio(folder)
    result = run_mock_pipeline(folder, with_review=True, auto_accept=True)
    if result.error:
        raise RuntimeError(result.error)
    return folder


def _add_slides(lesson: str) -> list:
    """Aggiunge le slide e restituisce quelle collocate: (unità, immagine)."""
    from rt.pipeline.add_images import compute_image_hash, load_image_descriptions, save_image_descriptions, save_raw_image
    from rt.pipeline.build import run_build
    from rt.pipeline.image_placement import save_image_placement
    from rt.pipeline.outline import load_outline
    descriptions, placement, placed = {}, {}, []
    units = [unit for macro in load_outline(lesson).macro_sections for unit in macro.units]
    colors = ("#2f6f5e", "#3b5b92", "#8a5a2b", "#7a3e6d")
    number = 0
    # Unità senza immagini, con una sola e con una striscia: i tre casi della pagina.
    for index, unit in enumerate(units):
        for _ in range((1, 4, 0, 2)[index % 4]):
            number += 1
            raw = _slide(number, unit.title[:38], colors[number % 4])
            digest = compute_image_hash(raw)
            descriptions[digest] = {
                "filename": save_raw_image(lesson, raw, digest, ext=".png"), "source": f"Slide di prova.pdf:{number}",
                "slide_title": f"{unit.title} · {number}", "alt_text": f"Slide {number}: {unit.title}",
                "summary_keywords": [unit.title],
            }
            placement.setdefault(unit.id, []).append(digest)
            placed.append((unit.id, raw))
    # Un'immagine che nessuna unità usa.
    raw = _slide(number + 1, "Materiale non collocato", colors[0])
    digest = compute_image_hash(raw)
    descriptions[digest] = {"filename": save_raw_image(lesson, raw, digest, ext=".png"),
                            "source": f"Slide di prova.pdf:{number + 1}", "slide_title": "Non collocata",
                            "alt_text": "Slide non collocata", "summary_keywords": []}
    save_image_descriptions(lesson, {**load_image_descriptions(lesson), **descriptions})
    save_image_placement(lesson, macros={}, carousel=False, units=placement)
    run_build(lesson, force=True, rename_folder=False)
    return placed


def _board(lesson: str, slides: list) -> None:
    """Una lavagna già usata: tre slide, scritte a mano sopra le slide, frecce, testo e una forma."""
    import math
    from rt.services import board_service
    elements = []

    def add(kind, x, y, width, height, group=None, **fields):
        number = len(elements) + 1
        elements.append({
            "id": f"demo-{number}", "type": kind, "x": x, "y": y, "width": width, "height": height, "angle": 0,
            "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid", "strokeWidth": 1,
            "strokeStyle": "solid", "roughness": 0, "opacity": 100, "groupIds": [group] if group else [], "frameId": None,
            "roundness": None, "seed": number, "version": 1, "versionNonce": number, "index": f"a{number:x}",
            "isDeleted": False, "boundElements": None, "updated": int(time.time() * 1000), "link": None, "locked": False,
            **fields})

    def ink(points, group=None, **fields):
        """Un tratto di penna, con i punti in coordinate della lavagna."""
        xs, ys = [p[0] for p in points], [p[1] for p in points]
        add("freedraw", points[0][0], points[0][1], max(xs) - min(xs), max(ys) - min(ys), group,
            points=[[round(x - points[0][0], 1), round(y - points[0][1], 1)] for x, y in points],
            pressures=[], simulatePressure=True, lastCommittedPoint=None, **fields)

    def text(x, y, content, size=20, color="#1e1e1e"):
        lines = content.split("\n")
        add("text", x, y, max(map(len, lines)) * size * 0.55, len(lines) * size * 1.25, strokeColor=color, text=content,
            originalText=content, fontSize=size, fontFamily=5, textAlign="left", verticalAlign="top", containerId=None,
            autoResize=True, lineHeight=1.25)

    for (x, y), (unit, raw) in zip(((0, 0), (560, 0), (280, 380)), slides):
        file_id = f"demo-slide-{len(elements) + 1}"
        board_service.save_file(lesson, file_id, raw)
        add("image", x, y, 460, 259, f"g-{file_id}", fileId=file_id, status="saved", scale=[1, 1], crop=None,
            customData={"rt": {"unit": unit, "label": f"Slide dell'unità {unit}"}})
    first, second = elements[0]["groupIds"][0], elements[1]["groupIds"][0]
    # Un cerchio a mano sulla prima slide, una sottolineatura ondulata sulla seconda: seguono le immagini.
    ink([(230 + 150 * math.cos(a / 12), 150 + 62 * math.sin(a / 12 + .08)) for a in range(80)], first, strokeColor="#e03131", strokeWidth=2)
    ink([(590 + i * 6, 62 + 3 * math.sin(i / 3)) for i in range(50)], second, strokeColor="#1971c2", strokeWidth=2)
    for start, end in (((240, 270), (400, 370)), ((780, 270), (640, 370))):
        dx, dy = end[0] - start[0], end[1] - start[1]
        add("arrow", *start, abs(dx), abs(dy), points=[[0, 0], [dx, dy]], lastCommittedPoint=None, startBinding=None,
            endBinding=None, startArrowhead=None, endArrowhead="arrow", elbowed=False)
    text(0, -70, "Da ripassare prima dell'esame", 28, "#6965db")
    add("rectangle", 790, 400, 270, 130, backgroundColor="#fff3bf", roundness={"type": 3})
    text(810, 420, "Chiedere al docente:\nperché il passaggio\nviene prima del risultato?", 18)
    with open(os.path.join(lesson, board_service.BOARD_FILE), "w", encoding="utf-8") as f:
        json.dump({"version": 1, "elements": elements, "background": None}, f, ensure_ascii=False)


def _questions(lesson: str) -> None:
    """Domande di ogni tipo: mai viste, corrette, sbagliate, parziali e in scadenza oggi."""
    from datetime import datetime, timedelta
    from rt.core.models import RecallAnswer, RecallEvaluation, RecallQuestion, RecallQuestionStatus as Status, RecallQuestionType as Type
    from rt.pipeline.outline import load_outline
    from rt.pipeline.recall import load_recall_bank, save_recall_bank
    from rt.services.recall_context import POLICY_VERSION
    bank = load_recall_bank(lesson)
    now = datetime.now()
    units = [unit for macro in load_outline(lesson).macro_sections for unit in macro.units]
    number = bank.last_question_number or len(bank.questions)

    def add(kind, unit_ids, text, **fields):
        nonlocal number
        number += 1
        question = RecallQuestion(id=f"recall_{number:06d}", type=kind, unit_ids=unit_ids, question_text=text,
                                  generation_version=POLICY_VERSION, **fields)
        bank.questions.append(question)
        return question

    def answered(question, text, outcome, days, **fields):
        question.status = Status.ANSWERED
        question.asked_at = (now - timedelta(days=days, minutes=2)).isoformat()
        bank.answers.append(RecallAnswer(question_id=question.id, answer_text=text, outcome=outcome,
                                         answered_at=(now - timedelta(days=days)).isoformat(), **fields))

    for index, unit in enumerate(units):
        if unit.id == "2.1":  # ha la segnalazione da decidere: le sue domande restano bloccate
            continue
        quiz = add(Type.QUIZ, [unit.id], f"Quale affermazione su «{unit.title}» è corretta?",
                   options=["La prima alternativa", "La seconda, più lunga delle altre per vedere come va a capo su più righe "
                            "quando lo spazio non basta", "La terza", "La quarta con una formula $E = mc^2$"],
                   correct_index=0, pregenerated_material="La prima è corretta perché riprende il testo dell'unità.")
        open_ = add(Type.MIRATA, [unit.id], f"Spiega con parole tue: {unit.title.lower()}.",
                    risposta_attesa="Una spiegazione completa, con un esempio.")
        if index % 2 == 0:
            answered(quiz, "La terza", "sbagliata", 3)
            answered(open_, "Una mia spiegazione di prova.", "parziale", 5, correttezza=80, completezza=50, attinenza=90,
                     evaluation="Buona, ma manca un esempio concreto.")
        elif index % 4 == 1:
            answered(quiz, "La prima alternativa", "corretta", 1)
        else:  # due corrette di fila: la seconda vale 16 giorni, di nuovo in scadenza
            answered(quiz, "La prima alternativa", "corretta", 30)
            answered(quiz, "La prima alternativa", "corretta", 20)
    add(Type.VASTA, [unit.id for unit in units[:2]], "Descrivi le prime due unità e collegale fra loro.",
        punti=["Che cos'è la lezione", "Come si corregge il testo", "Che cosa resta legato all'audio"])
    bank.last_question_number = number
    save_recall_bank(bank, lesson)


def seed(root: str) -> None:
    """Le lezioni della demo, nella cartella isolata del server di prova."""
    from rt.services.outline_service import approve_outline
    from rt.storage.migrate import migrate_storage
    from scripts.e2e_server import _plain_lesson
    from tests.api_support import add_audio, run_mock_pipeline
    review = _plain_lesson(root, "2026-12-21", "DEMO VERIFICA", "Dieci segnalazioni da decidere")
    add_audio(review)
    outline = _plain_lesson(root, "2026-12-20", "DEMO SCALETTA", "Scaletta da approvare")
    for lesson in (review, outline):
        run_mock_pipeline(lesson, with_review=True, auto_accept=False)
    approve_outline(review, channel="api")
    run_mock_pipeline(review, with_review=True, auto_accept=False)
    script_llm()
    full = _full_lesson(root)
    _board(full, _add_slides(full))
    _questions(full)
    _plain_lesson(root, "2026-12-19", "DEMO TRASCRITTA", "Pronta da rielaborare")
    _plain_lesson(root, "2026-12-18", "DEMO ERRORE", "Rielaborazione fallita")
    for date, phase in (("2026-12-17", "SCALETTA"), ("2026-12-16", "RIELABORAZIONE"), ("2026-12-15", "VERIFICA")):
        _plain_lesson(root, date, f"{HELD} IN {phase}", "Lavorazione in corso")
    report = migrate_storage(root)
    if report.errors:
        raise RuntimeError("; ".join(report.errors))


# ---------------------------------------------------------------- lavorazioni ferme e risposte lente

def _mark(job_id: str) -> str:
    try:
        with open(os.path.join(_marks_dir(), job_id), encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


_closing = threading.Event()


def _wait(seconds: float) -> None:
    from rt.llm.cancel import raise_if_cancelled
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        raise_if_cancelled()
        if _closing.wait(0.1):
            raise RuntimeError("La demo si sta chiudendo.")


def _answer(job_id) -> None:
    """Il tempo di una risposta dell'IA, oppure l'attesa o l'errore scelti dalla pagina."""
    from rt.llm.errors import SchemaFailure
    _wait(_delay())  # prima dell'attesa il segno della lavorazione può non esserci ancora
    state = _page_state.get() or (_mark(job_id) if job_id else "")
    if state == "ia-ferma":
        _wait(HOLD_SECONDS)
    if state == "ia-errore":
        raise SchemaFailure("Errore finto della demo: il modello non ha risposto", provider="mock", model="demo")


def _held(job_name: str, unit_id, lesson_dir) -> bool:
    folder = os.path.basename(lesson_dir or "")
    if f"{HELD} IN SCALETTA" in folder:
        return job_name == "outline"
    if f"{HELD} IN RIELABORAZIONE" in folder:
        return job_name == "rewrite" and unit_id not in ("1.1", "1.2", "2.1")
    return f"{HELD} IN VERIFICA" in folder and job_name == "review" and unit_id not in ("1.1", "1.2", "2.1", "2.2")


def script_llm() -> None:
    """Risposte finte con il testo della lezione di esempio: 8 unità invece di una."""
    from rt.llm.client import LLMClient
    from scripts.make_sample_lesson import _scripted_response
    LLMClient._generate_mock_response = _scripted_response(LLMClient._generate_mock_response)


def patch_llm() -> None:
    """Nel server e nel worker: risposte finte a più unità, lente, ferme o in errore secondo la pagina."""
    from rt.llm.client import LLMClient
    from rt.llm.deferred import current_job_id
    original = LLMClient.call_structured

    def call(self, *args, **kwargs):
        if not self.force_mock:
            raise RuntimeError("La demo non chiama modelli veri.")
        _answer(current_job_id())
        if _held(kwargs.get("job_name") or "", kwargs.get("unit_id"), kwargs.get("lesson_dir")):
            _wait(HOLD_SECONDS)
        return original(self, *args, **kwargs)

    LLMClient.call_structured = call


def _exit_with_parent(parent: int) -> None:
    """Le lavorazioni ferme apposta non devono tenere vivo il worker dopo la chiusura del server."""
    while os.getppid() == parent:
        time.sleep(1)
    os._exit(0)


def patch_worker() -> None:
    from rt.pipeline import setup
    script_llm()
    patch_llm()
    original = setup._mock_asr

    def transcribe(audio_path, date_val, materia_val, argomenti_val):
        _wait(HOLD_SECONDS if HELD in materia_val else _delay())
        return original(audio_path, date_val, materia_val, argomenti_val)

    setup._mock_asr = transcribe

    # Con le risposte finte il ripasso salta il modello: lo stato si applica alla lavorazione intera.
    from rt.services.worker import Worker
    run_handler = Worker._run_handler

    def run(self, handler, job, ctx):
        if job.type.startswith("recall_"):
            _answer(job.id)
        return run_handler(self, handler, job, ctx)

    Worker._run_handler = run
    threading.Thread(target=_exit_with_parent, args=(os.getppid(),), daemon=True).start()


def start_jobs(base_url: str, token: str) -> None:
    """Appena il server risponde avvia, come farebbe la web app, le lavorazioni da lasciare a metà."""
    import httpx
    from tests.golden_support import AUDIO_FIXTURE

    def run() -> None:
        with httpx.Client(base_url=f"{base_url}/api/v1", headers={"Authorization": f"Bearer {token}"}, timeout=60,
                          trust_env=False) as client:
            for _ in range(120):
                try:
                    if client.get("/health").status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                time.sleep(0.5)
            for lesson in client.get("/lessons").json():
                body = {"type": "run_pipeline", "mock": True, "auto_accept": True, "with_review": True}
                if lesson["materia"] == "DEMO ERRORE":
                    body["mock_fail_once"] = "rewrite"
                elif not lesson["materia"].startswith(HELD):
                    continue
                job = client.post(f"/lessons/{lesson['id']}/jobs", json=body)
                if job.status_code != 202:
                    print(f"Demo: {lesson['materia']} non avviata: {job.text}", file=sys.stderr, flush=True)
            with open(AUDIO_FIXTURE, "rb") as f:
                audio = f.read() + b"\0\0\0\x08free"  # le altre lezioni hanno già lo stesso audio
            job = client.post("/lessons", files={"audio": ("lezione.m4a", audio, "audio/mp4")},
                              data={"date": "2026-12-14", "materia": f"{HELD} IN TRASCRIZIONE", "run": "true", "mock": "true"})
            if job.status_code != 202:
                print(f"Demo: trascrizione non avviata: {job.text}", file=sys.stderr, flush=True)

    threading.Thread(target=run, daemon=True).start()


# ---------------------------------------------------------------- stato della pagina (?demo=…)

class DemoStates:
    """Le chiamate all'IA avviate da una pagina con ?demo=ia-… (intestazione X-RT-Demo): gli altri stati
    li applica la web app in sviluppo, frontend/scripts/demo-states.js."""

    def __init__(self, app):
        self.app = app

    def __getattr__(self, name):
        return getattr(self.app, name)

    async def __call__(self, scope, receive, send):
        state = next((v.decode("latin-1") for k, v in scope.get("headers") or [] if k == b"x-rt-demo"), "")
        if state not in STATES:
            return await self.app(scope, receive, send)
        chunks = []

        async def follow(message):
            chunks.append(message.get("body", b""))
            await send(message)

        token = _page_state.set(state)
        try:
            await self.app(scope, receive, follow)
        finally:
            _page_state.reset(token)
        try:
            data = json.loads(b"".join(chunks))
        except ValueError:
            return
        if isinstance(data, dict) and data.get("job_id"):
            # Le lavorazioni avviate da questa pagina seguono il suo stato anche nel worker.
            with open(os.path.join(_marks_dir(), os.path.basename(data["job_id"])), "w", encoding="utf-8") as f:
                f.write(state)


def patch_server() -> None:
    import rt.api.app as api
    from rt.services import archive_backfill
    # I trascritti seminati non hanno un file nell'archivio: la lavorazione d'avvio fallirebbe sempre.
    archive_backfill.start_backfill = lambda *args, **kwargs: None
    patch_llm()
    # Una risposta tenuta ferma non deve impedire a Ctrl+C di chiudere il server.
    import uvicorn
    handle_exit = uvicorn.Server.handle_exit

    def closing(self, *args):
        _closing.set()
        handle_exit(self, *args)

    uvicorn.Server.handle_exit = closing
    # Anche le previsioni hanno punteggi finti senza passare dal modello.
    from rt.services import study_prediction
    scores = study_prediction._mock_scores

    def predict(*args, **kwargs):
        _answer(None)
        return scores(*args, **kwargs)

    study_prediction._mock_scores = predict
    create = api.create_app
    api.create_app = lambda *args, **kwargs: DemoStates(create(*args, **kwargs))


def prepare(base: str) -> None:
    os.environ["RT_DEMO"] = "1"
    os.environ["RT_DEMO_MARKS"] = os.path.join(base, "demo-marks")
    shutil.rmtree(os.environ["RT_DEMO_MARKS"], ignore_errors=True)
    os.makedirs(os.environ["RT_DEMO_MARKS"])
