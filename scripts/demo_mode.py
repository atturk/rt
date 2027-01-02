"""
Modalità demo di scripts/e2e_server.py (--demo) e scripts/dev.sh (--demo): RT con dati finti ma
completi, per vedere, usare e disegnare tutte le schermate senza lezioni vere e senza chiamate a pagamento.

L'elenco di tutte le schermate e di tutti gli stati, con i link, è su http://localhost:5173/demo
(frontend/scripts/demo-states.js). I dati sono in scripts/demo_data.py.

Lezioni: una completa e mai studiata (immagini, lavagna, audio, fonti, domande di ogni tipo), una già
studiata a metà (stati, previsioni, sessione in corso, chat, interattivi), una con segnalazioni da decidere, una con la
scaletta da approvare, una appena trascritta, una fallita, una con la spesa da confermare, una in programma per il prossimo giorno di lezione e quattro ferme per sempre a metà (trascrizione,
scaletta, rielaborazione, verifica).

Le risposte finte dell'IA impiegano RT_DEMO_SECONDS secondi (predefinito 4). Dal computer non esce nessuna
richiesta: i collegamenti verso l'esterno sono bloccati, anche quelli di controllo degli aggiornamenti.
"""
import contextvars
import json
import os
import shutil
import sys
import threading
import time
import unicodedata

from scripts import demo_data
from scripts.demo_data import day

STATES = {"ia-ferma", "ia-errore"}
HELD = "FERMA"  # nel nome della materia: il worker finto si ferma a metà della fase
HOLD_SECONDS = 24 * 3600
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
    from tests.api_support import run_mock_pipeline
    folder = os.path.join(root, f"[{day(-4)}] DEMO COMPLETA - Lezione con tutto")
    os.makedirs(folder)
    with open(os.path.join(folder, "info.yaml"), "w", encoding="utf-8") as f:
        f.write(f"data: '{day(-4)}'\nmateria: DEMO COMPLETA\nargomenti: Lezione con tutto\ntitolo: Lezione con tutto\n"
                f"docente: {demo_data.TEACHER}\nanno: 2026\n")
    with open(os.path.join(folder, "trascritto grezzo.md"), "w", encoding="utf-8") as f:
        f.write(TRANSCRIPT_MD.replace("materia: ESEMPIO", "materia: DEMO COMPLETA"))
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
    review = _plain_lesson(root, day(-11), "DEMO VERIFICA", "Dieci segnalazioni da decidere")
    add_audio(review)
    run_mock_pipeline(review, with_review=True, auto_accept=False)
    approve_outline(review, channel="api")
    run_mock_pipeline(review, with_review=True, auto_accept=False)
    script_llm()
    full = _full_lesson(root)
    slides = _add_slides(full)
    _board(full, slides)
    _questions(full)
    deck = [(raw, f"Slide {number}: unità {unit}") for number, (unit, raw) in enumerate(slides, start=1)]
    demo_data.add_sources(full, deck)
    studied = demo_data.studied_lesson(root)
    demo_data.add_sources(studied, deck[:3], unused=True)
    demo_data.questions(studied)
    demo_data.enrichment(studied, generated=True)
    demo_data.enrichment(full, generated=False)
    demo_data.archive_only()
    _plain_lesson(root, demo_data.next_weekday(), "DEMO IN PROGRAMMA", "Preparata prima della lezione")
    _plain_lesson(root, day(-12), "DEMO SCALETTA", "Scaletta da approvare")
    _plain_lesson(root, day(-13), "DEMO TRASCRITTA", "Pronta da rielaborare")
    _plain_lesson(root, day(-14), "DEMO ERRORE", "Rielaborazione fallita")
    _plain_lesson(root, day(-18), "DEMO SPESA", "Spesa da confermare")
    for date, phase in ((day(-15), "SCALETTA"), (day(-16), "RIELABORAZIONE"), (day(-17), "VERIFICA")):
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


# Un semplice segno, non un Event: lo mette il gestore dei segnali, che con due segnali di fila si bloccherebbe da solo.
_closing: list = []


def _exit_when_closing() -> None:
    """Se alla chiusura qualcosa resta appeso, il server si chiude lo stesso."""
    while not _closing:
        time.sleep(.5)
    time.sleep(8)
    os._exit(0)


def _wait(seconds: float) -> None:
    from rt.llm.cancel import raise_if_cancelled
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        raise_if_cancelled()
        time.sleep(0.1)
        if _closing:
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


VOICE = "Questa è la trascrizione finta di una risposta a voce: l'acqua evapora, condensa e torna a terra."


def _catalog() -> dict:
    """Il listino che darebbe il servizio di IA: modelli inventati, con e senza immagini."""
    def row(name, price, *, sees=False, draws=False):
        return {"id": f"demo/{name}", "name": name.replace("-", " ").capitalize(), "context_length": 200_000,
                "architecture": {"input_modalities": ["text", "image"] if sees else ["text"],
                                 "output_modalities": ["image", "text"] if draws else ["text"]},
                "pricing": {"prompt": str(price / 1e6), "completion": str(price * 4 / 1e6)},
                "supported_parameters": ["temperature", "structured_outputs", "response_format"]}
    return {"data": [row("modello-veloce", .1, sees=True), row("modello-accurato", 1.2, sees=True),
                     row("modello-immagini", .5, sees=True, draws=True), row("modello-economico", .04),
                     row("modello-molto-costoso-con-un-nome-lungo", 15)]}


def _decide(question: dict) -> dict:
    """La risposta di un modello decisionale: sempre la prima possibilità, con una confidenza credibile."""
    if question["type"] == "choice":
        names = list(question["criteria"])
        rest = .12 / max(1, len(names) - 1)
        return {"type": "choice", "choice": names[0], "confidence": .88,
                "probabilities": {name: .88 if index == 0 else rest for index, name in enumerate(names)}}
    if question["type"] == "score":
        levels = question["criteria"]
        return {"type": "score", "score": len(levels) - 1, "confidence": .81, "legend": {str(i): v for i, v in enumerate(levels)},
                "probabilities": {}}
    return {"type": "noul", "noul": .84}


def block_network() -> None:
    """Dal computer non esce niente. Il listino dei modelli, le prove delle chiavi e il modello decisionale
    hanno una risposta finta; tutto il resto (release di RT, download) risulta non raggiungibile."""
    import socket
    from urllib.parse import urlsplit
    import requests
    local = ("127.0.0.1", "::1", "localhost")

    def answer(request):
        reply = requests.Response()
        reply.status_code, reply.url, reply.request, reply.encoding = 200, request.url, request, "utf-8"
        path = urlsplit(request.url).path
        if "sbagliata" in str(request.headers.get("Authorization")):
            reply.status_code, body = 401, {"error": {"message": "Chiave non valida"}}
        elif path.endswith("/models"):
            body = _catalog()
        elif path.endswith("/decisions"):
            _answer(None)
            sent = json.loads(request.body)
            body = {"model": sent["model"], "usage": {"input_tokens": 400, "output_tokens": 20, "cost": 0},
                    "answers": {name: _decide(q) for name, q in sent["questions"].items()}}
        else:
            raise requests.ConnectionError("La demo non esce dal computer.")
        reply._content = json.dumps(body).encode()
        return reply

    send = requests.Session.send

    def guarded(self, request, **kwargs):
        parts = urlsplit(request.url)
        # La connessione «Server locale» della demo punta a una porta chiusa: risponde anche lei qui.
        return send(self, request, **kwargs) if parts.hostname in local and parts.port != 9 else answer(request)

    requests.Session.send = guarded
    connect = socket.socket.connect

    def only_local(self, address):
        if self.type & socket.SOCK_STREAM and self.family in (socket.AF_INET, socket.AF_INET6) and address[0] not in local:
            raise ConnectionRefusedError("La demo non esce dal computer.")
        return connect(self, address)

    socket.socket.connect = only_local


def _patch_both() -> None:
    """Server e worker: niente rete e nessun motore di trascrizione."""
    block_network()
    from rt.core import recall_stt

    def transcribe(audio_path, stt_engine="local"):
        _wait(_delay() / 2)
        return VOICE

    from rt.services import study_chat_service
    recall_stt.transcribe_voice_answer = study_chat_service.transcribe_voice_answer = transcribe


def patch_worker() -> None:
    from rt.pipeline import setup
    _patch_both()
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
                elif lesson["materia"] == "DEMO SCALETTA":
                    body["auto_accept"] = False  # si ferma e aspetta l'approvazione
                elif not lesson["materia"].startswith(HELD):
                    continue
                job = client.post(f"/lessons/{lesson['id']}/jobs", json=body)
                if job.status_code != 202:
                    print(f"Demo: {lesson['materia']} non avviata: {job.text}", file=sys.stderr, flush=True)
            with open(AUDIO_FIXTURE, "rb") as f:
                audio = f.read() + b"\0\0\0\x08free"  # le altre lezioni hanno già lo stesso audio
            job = client.post("/lessons", files={"audio": ("lezione.m4a", audio, "audio/mp4")},
                              data={"date": day(-18), "materia": f"{HELD} IN TRASCRIZIONE", "run": "true", "mock": "true"})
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
        if scope["type"] == "http" and scope["path"] == "/api/v1/system/quit":
            # «Esci da RT»: la pagina mostra RT chiuso, ma il server della demo resta acceso.
            await send({"type": "http.response.start", "status": 204, "headers": []})
            return await send({"type": "http.response.body", "body": b""})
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


def mock_components() -> None:
    """Componenti in stati diversi, con download finti ma completi: avanzamento, pausa, ripresa, errore, eliminazione."""
    from rt.core import components
    lock = threading.Lock()
    engine = components.engine_component_id() or components.TRANSCRIPTION_ID
    other = {components.TRANSCRIPTION_ID, components.MACPARAKEET_ID} - {engine}
    # stato, parte già scaricata, istante in cui il download è (ri)partito
    rows = {engine: ["ready", 1.0, 0.0], components.BROWSER_ID: ["paused", .46, 0.0], components.LIBREOFFICE_ID: ["error", .2, 0.0],
            **{name: ["not_downloaded", 0.0, 0.0] for name in other}}
    seconds = 25

    def status(component_id: str) -> dict:
        if component_id not in components.VALID_COMPONENT_IDS:
            raise components.ComponentNotFound("Componente sconosciuto.")
        meta = components._component_meta(component_id)
        with lock:
            row = rows[component_id]
            done = row[1]
            if row[0] == "downloading":
                done += (time.monotonic() - row[2]) / seconds
                if done >= 1:
                    row[0], row[1], done = "ready", 1.0, 1.0
            state = row[0]
        if component_id not in other:
            meta.update(available=True, unavailable_reason=None)
        if component_id in (components.BROWSER_ID, components.LIBREOFFICE_ID):
            meta["in_use"] = "component" if state == "ready" else None
            meta["system_browser" if component_id == components.BROWSER_ID else "system_app"] = None
        total, left = meta["approx_bytes"], max(1, round((1 - done) * seconds))
        return {**meta, "state": state, "downloaded_bytes": int(total * done), "total_bytes": total if done else None,
                "percent": min(99, int(done * 100)) if state != "ready" and done else 100 if state == "ready" else None,
                "eta_seconds": left if state == "downloading" else None,
                "eta_label": f"circa {left} s" if state == "downloading" else None,
                "download_bytes": total if state == "ready" else None, "disk_bytes": total * 3 if state == "ready" else None,
                "error": "Download interrotto: la connessione è caduta." if state == "error" else None,
                "error_detail": "ConnectionResetError: errore finto della demo" if state == "error" else None}

    def change(component_id: str, state: str) -> dict:
        before = status(component_id)
        with lock:
            done = 0.0 if state == "not_downloaded" else (before["downloaded_bytes"] / before["approx_bytes"])
            rows[component_id] = [state, done, time.monotonic()]
        return status(component_id)

    components.get_component = status
    components.start_download = lambda component_id: change(component_id, "downloading")
    components.cancel_download = lambda component_id: change(component_id, "paused")
    components.delete_component = lambda component_id: change(component_id, "not_downloaded")


def seed_api(token: str) -> None:
    """Le impostazioni, l'orario e lo studio si preparano con le chiamate della web app, prima dell'avvio."""
    import rt.api.app as api
    os.environ["RT_DEMO_SECONDS"], seconds = "0.01", os.environ.get("RT_DEMO_SECONDS")
    try:
        demo_data.seed_api(api.create_app(), token)
    finally:
        os.environ.pop("RT_DEMO_SECONDS")
        if seconds:
            os.environ["RT_DEMO_SECONDS"] = seconds


def _harmless_system(app) -> None:
    """Rete locale e chiusura dell'app: si vede tutto, ma il server di prova resta acceso e solo su questo computer."""
    from rt.core import lan, tailscale
    tailscale.tailnet_address = lambda port: None  # gli stati ?demo=tailscale hanno un indirizzo inventato
    enable = lan.set_lan_enabled

    def enabled(value: bool) -> None:
        enable(value)
        app.state.bind_host = lan.ALL_HOSTS if value else lan.LOCAL_HOST  # solo l'etichetta: nessun riavvio

    lan.set_lan_enabled = enabled
    lan.network_id = lambda: "rete-di-prova"
    lan.lan_addresses = lambda port: [f"http://computer-di-prova.local:{port}", f"http://192.168.1.20:{port}"]


def patch_server() -> None:
    import rt.api.app as api
    from rt.services import archive_backfill
    # I trascritti seminati non hanno un file nell'archivio: la lavorazione d'avvio fallirebbe sempre.
    archive_backfill.start_backfill = lambda *args, **kwargs: None
    _patch_both()
    patch_llm()
    # Il controllo degli aggiornamenti trova la versione che c'è già: quelle nuove sono in ?demo=aggiornamento.
    from rt.core import app_update
    from rt.core.config import _default_project_root
    from rt.core.version import get_current_version
    current = get_current_version(_default_project_root())

    def releases(url, _timeout):
        latest = {"tag_name": f"v{current}", "html_url": app_update.RELEASES_PAGE, "assets": [],
                  "draft": False, "prerelease": True}
        return latest if url.endswith("/latest") else [latest]

    app_update._fetch_json = releases
    # Una risposta tenuta ferma non deve impedire a Ctrl+C di chiudere il server.
    import uvicorn
    handle_exit = uvicorn.Server.handle_exit

    def closing(self, *args):
        _closing.append(True)
        handle_exit(self, *args)

    uvicorn.Server.handle_exit = closing
    threading.Thread(target=_exit_when_closing, daemon=True).start()
    # Anche le previsioni hanno punteggi finti senza passare dal modello.
    from rt.services import study_prediction
    scores = study_prediction._mock_scores

    def predict(*args, **kwargs):
        _answer(None)
        return scores(*args, **kwargs)

    study_prediction._mock_scores = predict
    create = api.create_app

    def create_demo(*args, **kwargs):
        app = create(*args, **kwargs)
        _harmless_system(app)
        return DemoStates(app)

    api.create_app = create_demo


def prepare(base: str) -> None:
    os.environ["RT_DEMO"] = "1"
    os.environ["RT_DEMO_MARKS"] = os.path.join(base, "demo-marks")
    shutil.rmtree(os.environ["RT_DEMO_MARKS"], ignore_errors=True)
    os.makedirs(os.environ["RT_DEMO_MARKS"])
