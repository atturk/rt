"""
rt.pipeline.setup
Modulo unificato per l'ingest di file audio, trascrizione macparakeet-cli ASR e inizializzazione lezione.
Fornisce funzioni riusabili per la CLI nativa (`rt setup`, `rt run <audio>`).
"""

import os
import re
import shutil
import sys
import tempfile
import json
import subprocess
import datetime
import time
import yaml
from contextlib import suppress
from typing import Dict, Any, List, Optional, Tuple, Union, Callable, Protocol
from pydantic import BaseModel
from rich.console import Console
from rt.storage import fs

# Colori per il terminale
CYAN = "\033[1;36m"
GREEN = "\033[1;32m"
YELLOW = "\033[1;33m"
BLUE = "\033[1;34m"
MAGENTA = "\033[1;35m"
RED = "\033[1;31m"
BOLD = "\033[1m"
RESET = "\033[0m"

DEFAULT_MODEL = "parakeet-v3"
EFFICIENT_AUDIO_EXTENSIONS = {".m4a", ".mp3", ".aac", ".ogg"}
AAC_OUTPUT_OPTIONS = ["-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart"]
AUDIO_NORMALIZATION_FILTER = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono"
SUPPORTED_AUDIO_EXTENSIONS = {".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg", ".m4b", ".wma"}


def merge_audio_for_transcription(audios: List[str], output: str) -> None:
    """Normalize and join clips in their supplied order on one playback time line."""
    if len(audios) < 2:
        raise ValueError("Servono almeno due file audio")
    from rt.core.media_tools import ffmpeg_path
    ffmpeg = ffmpeg_path()
    if not ffmpeg:
        raise SetupError("Per importare più audio installa ffmpeg e riprova.")
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y"]
    for audio in audios:
        command.extend(["-i", os.path.abspath(audio)])
    filters = ";".join(f"[{i}:a]{AUDIO_NORMALIZATION_FILTER}[a{i}]"
                       for i in range(len(audios)))
    filters += ";" + "".join(f"[a{i}]" for i in range(len(audios))) + f"concat=n={len(audios)}:v=0:a=1[out]"
    # AAC in MP4 (.m4a): ~45 MB per ora invece dei ~345 di un WAV a 48 kHz, riproducibile nei
    # browser (faststart per lo streaming) e letto da macparakeet come gli .m4a registrati.
    command.extend(["-filter_complex", filters, "-map", "[out]", *AAC_OUTPUT_OPTIONS, output])
    from rt.core.win_console import win_subprocess_kwargs
    result = subprocess.run(command, capture_output=True, text=True, timeout=3600, **win_subprocess_kwargs())
    if result.returncode or not os.path.isfile(output) or os.path.getsize(output) == 0:
        # Il motivo di ffmpeg va nel registro: senza, l'errore non si può diagnosticare.
        import logging
        logging.getLogger(__name__).warning("Unione audio non riuscita (codice %s): %s",
                                            result.returncode, (result.stderr or "").strip()[-2000:])
        raise SetupError("Impossibile unire i file audio: controlla che siano leggibili e riprova.")


def transcode_audio_for_storage(audio: str, output: str) -> bool:
    """Riduce l'audio singolo; se ffmpeg non riesce l'import conserva l'originale."""
    from rt.core.media_tools import ffmpeg_path
    ffmpeg = ffmpeg_path()
    if not ffmpeg:
        return False
    try:
        from rt.core.win_console import win_subprocess_kwargs
        result = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
             "-i", os.path.abspath(audio), "-af", AUDIO_NORMALIZATION_FILTER,
             *AAC_OUTPUT_OPTIONS, output],
            capture_output=True, text=True, timeout=3600, **win_subprocess_kwargs(),
        )
        return result.returncode == 0 and os.path.isfile(output) and os.path.getsize(output) > 0
    except (OSError, subprocess.SubprocessError):
        return False


class SetupError(Exception):
    """Eccezione bloccante per errori irreversibili durante la fase di setup.

    Il messaggio vale per ogni canale (web, Telegram, terminale); cli_hint, se c'è, è il
    suggerimento con le opzioni della CLI che solo il terminale aggiunge (RT4-FA9)."""

    def __init__(self, message: str = "", cli_hint: str = ""):
        super().__init__(message)
        self.cli_hint = cli_hint

    def cli_message(self) -> str:
        return f"{self} {self.cli_hint}".strip()


class MissingSetupFields(SetupError):
    """Mancano metadati obbligatori e nessuno può chiederli (API, worker, stdin non TTY)."""

    def __init__(self, fields: List[str], message: Optional[str] = None):
        self.fields = list(fields)
        super().__init__(message or f"Metadati di setup mancanti: {', '.join(self.fields)}")


class SetupCancelled(SetupError):
    """L'utente ha annullato la raccolta dei metadati (Ctrl+C/EOF su un prompt)."""


class SetupPrompter(Protocol):
    """Chiede all'utente i metadati mancanti; ogni metodo può sollevare SetupCancelled."""

    def ask_audio(self) -> str: ...

    def ask_date(self, default: str) -> str: ...

    def invalid_date(self, raw: str) -> None: ...

    def ask_materia(self, default_guess: str) -> str: ...


class SetupRequest(BaseModel):
    """Metadati di setup completi e validati, pronti per l'esecuzione non interattiva."""
    audio: List[str]
    date: str
    materia: str
    docente: str = ""
    ora: str = ""
    commento_ia: str = ""


def is_audio_file(path: str) -> bool:
    """Verifica se il percorso corrisponde a un file esistente con estensione audio supportata."""
    if not path or not isinstance(path, str):
        return False
    clean = clean_input_path(path)
    if not fs.isfile(clean):
        return False
    _, ext = os.path.splitext(clean.lower())
    return ext in SUPPORTED_AUDIO_EXTENSIONS


def clean_input_path(raw_path: str) -> str:
    """Pulisce percorsi con escape o virgolette derivanti da drag-and-drop nel terminale."""
    if not raw_path:
        return ""
    p = raw_path.strip()
    if (p.startswith('"') and p.endswith('"')) or (p.startswith("'") and p.endswith("'")):
        p = p[1:-1]
    p = p.replace(r"\ ", " ").replace(r"\(", "(").replace(r"\)", ")").replace(r"\[", "[").replace(r"\]", "]").replace(r"\,", ",")
    return os.path.expanduser(p.strip())


_MACPARAKEET_SYSTEM_PATHS = (
    "/usr/local/bin/macparakeet-cli",
    "/opt/homebrew/bin/macparakeet-cli",
)


def find_macparakeet_binary() -> str:
    """Individua il binario macparakeet-cli: prima <dati>/bin, poi PATH/Homebrew."""
    from rt.core import paths
    # macparakeet invia telemetria anonima di default: RT la spegne per tutti i processi figli
    os.environ.setdefault("MACPARAKEET_TELEMETRY", "0")
    local_bin = os.path.join(paths.data_dir(), "bin", "macparakeet-cli")
    if fs.exists(local_bin) and os.access(local_bin, os.X_OK):
        return local_bin
    # Un macparakeet-cli di Homebrew più vecchio può non leggere il database aggiornato da una
    # versione più nuova (errore «column not found»): RT usa la propria copia verificata (5.1.0)
    # e quella di sistema solo se richiesta esplicitamente.
    if sys.platform == "darwin" and os.environ.get("RT_USE_SYSTEM_MACPARAKEET", "") != "1":
        return ""
    which_bin = shutil.which("macparakeet-cli")
    if which_bin:
        return which_bin
    for c in _MACPARAKEET_SYSTEM_PATHS:
        if fs.exists(c) and os.access(c, os.X_OK):
            return c
    return ""


MONTHS_MAP = {
    "gennaio": 1, "gen": 1, "january": 1, "jan": 1,
    "febbraio": 2, "feb": 2, "february": 2,
    "marzo": 3, "mar": 3, "march": 3,
    "aprile": 4, "apr": 4, "april": 4,
    "maggio": 5, "mag": 5, "may": 5,
    "giugno": 6, "giu": 6, "june": 6, "jun": 6,
    "luglio": 7, "lug": 7, "july": 7, "jul": 7,
    "agosto": 8, "ago": 8, "august": 8, "aug": 8,
    "settembre": 9, "sett": 9, "set": 9, "september": 9, "sept": 9, "sep": 9,
    "ottobre": 10, "ott": 10, "october": 10, "oct": 10,
    "novembre": 11, "nov": 11, "november": 11,
    "dicembre": 12, "dic": 12, "december": 12, "dec": 12
}


def parse_flexible_date(raw_input: str) -> str:
    """
    Parsa una data da molteplici formati (italiano testuale, ISO, DD/MM/YYYY, oggi/ieri)
    e restituisce sempre una stringa nel formato canonico YYYY-MM-DD.
    """
    if not raw_input:
        return datetime.date.today().strftime("%Y-%m-%d")
    
    text = raw_input.strip().lower()
    text = re.sub(r'[,]', ' ', text)
    text = re.sub(r'\s+', ' ', text).strip()
    
    if not text or text in ("oggi", "today"):
        return datetime.date.today().strftime("%Y-%m-%d")
    if text in ("ieri", "yesterday"):
        return (datetime.date.today() - datetime.timedelta(days=1)).strftime("%Y-%m-%d")

    # 1. ISO YYYY-MM-DD
    iso_match = re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$", text)
    if iso_match:
        y, m, d = int(iso_match.group(1)), int(iso_match.group(2)), int(iso_match.group(3))
        return datetime.date(y, m, d).strftime("%Y-%m-%d")

    # 2. DD-MM-YYYY o DD/MM/YYYY o DD.MM.YYYY
    dmy_match = re.match(r"^(\d{1,2})[-/.](\d{1,2})[-/.](?:(\d{4})|(\d{2}))$", text)
    if dmy_match:
        d = int(dmy_match.group(1))
        m = int(dmy_match.group(2))
        y = int(dmy_match.group(3)) if dmy_match.group(3) else (2000 + int(dmy_match.group(4)))
        return datetime.date(y, m, d).strftime("%Y-%m-%d")

    # 3. Formato testuale es: "26 sett 2025", "3 marzo 2024", "14 maggio"
    textual_match = re.match(r"^(\d{1,2})\s+([a-zA-Zà-ú]+)(?:\s+(?:del\s+)?(\d{2,4}))?$", text)
    if textual_match:
        d = int(textual_match.group(1))
        month_str = textual_match.group(2).lower()
        raw_year = textual_match.group(3)
        if month_str in MONTHS_MAP:
            m = MONTHS_MAP[month_str]
            if raw_year:
                y = int(raw_year) if len(raw_year) == 4 else (2000 + int(raw_year))
            else:
                y = datetime.date.today().year
            return datetime.date(y, m, d).strftime("%Y-%m-%d")

    raise ValueError(f"Formato data non riconosciuto: '{raw_input}'")


def guess_subject_from_filename(filename: str) -> str:
    """Tenta di dedurre la materia dal nome del file audio se non è generico."""
    base = os.path.splitext(filename)[0]
    m = re.match(r"^(?:\[[^\]]+\]\s*)?([a-zA-Zà-ú0-9_]+)", base)
    if m:
        guess = m.group(1).strip().upper()
        if guess not in ("AUDIO", "REC", "RECORDING", "LEZIONE", "REGISTRAZIONE", "VOICE", "NOTA"):
            return guess
    return ""


def sanitize_filename_part(text: str) -> str:
    """Rimuove i caratteri non consentiti nei nomi dei file su macOS, Linux e Windows."""
    text = re.sub(r'[/\\:]', "-", text)
    text = re.sub(r'[*?"<>|\x00-\x1f]', "", text)
    return text.strip().rstrip(".").strip()


def generate_deterministic_mock_asr(
    audio_path: str,
    date_val: str,
    materia_val: str,
    argomenti_val: str,
    target_folder: str
) -> Tuple[str, str]:
    """
    Genera una trascrizione ASR mock deterministica offline a costo zero,
    senza invocare macparakeet-cli, adatta a validare l'intera pipeline E2E.
    """
    json_path = os.path.join(target_folder, "trascritto grezzo.json")
    md_path = os.path.join(target_folder, "trascritto grezzo.md")
    raw, markdown = _mock_asr(audio_path, date_val, materia_val, argomenti_val)
    _publish_raw_transcript(target_folder, json_path, md_path, raw, markdown)
    return json_path, md_path


def _mock_asr(audio_path, date_val, materia_val, argomenti_val):
    argomenti_text_mock = argomenti_val if argomenti_val else "argomenti da definire"

    # Creiamo 4 segmenti realistici coerenti con la materia e gli argomenti
    mock_segments = [
        {
            "id": 1,
            "seek": 0,
            "start": 0,
            "end": 8500,
            "text": f"Buongiorno a tutti. Oggi iniziamo la lezione di {materia_val.lower()} trattando {argomenti_text_mock.lower()}."
        },
        {
            "id": 2,
            "seek": 0,
            "start": 8500,
            "end": 24000,
            "text": f"Nel dettaglio analizzeremo i meccanismi molecolari e i principi fondamentali che regolano questo processo biologico."
        },
        {
            "id": 3,
            "seek": 24000,
            "start": 24000,
            "end": 45000,
            "text": f"È opportuno osservare che la reazione avviene in condizioni fisiologiche precise con l'intervento di specifici cofattori enzimatici."
        },
        {
            "id": 4,
            "seek": 45000,
            "start": 45000,
            "end": 62000,
            "text": f"In conclusione, questo passaggio metabolico si rivela essenziale per il bilancio energetico e l'omeostasi cellulare complessiva."
        }
    ]

    mock_json_payload = {
        "text": " ".join(s["text"] for s in mock_segments),
        "segments": mock_segments,
        "language": "it"
    }

    # Trascritto Markdown derivato
    md_lines = [
        "---",
        f"data: '{date_val}'",
        f"materia: '{materia_val}'",
        f"argomenti: '{argomenti_val}'",
        f"file_audio: '{os.path.basename(audio_path)}'",
        "modello: 'mock-asr'",
        f"data_trascrizione: '{datetime.datetime.now().isoformat()}'",
        "fase: trascritto_grezzo",
        "stato: pronto_per_rielaborazione",
        "---",
        "",
        "# Trascritto Grezzo (Mock ASR)",
        ""
    ]
    for s in mock_segments:
        start_min = int(s["start"] // 60000)
        start_sec = int((s["start"] % 60000) // 1000)
        end_min = int(s["end"] // 60000)
        end_sec = int((s["end"] % 60000) // 1000)
        tc = f"{start_min:02d}:{start_sec:02d} - {end_min:02d}:{end_sec:02d}"
        md_lines.append(f"**[{tc}]** {s['text']}\n")

    return mock_json_payload, "\n".join(md_lines)


def _run_transcribe_with_spinner(cmd: List[str], label: str,
                                 on_percent: Optional[Callable[[int], None]] = None,
                                 on_message: Optional[Callable[[str], None]] = None,
                                 cancel_token=None) -> subprocess.CompletedProcess:
    """on_percent riceve la percentuale che macparakeet-cli stampa (solo quando cambia):
    l'interfaccia web la mostra nella barra del job."""
    console = Console()
    from rt.core.win_console import win_subprocess_kwargs
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        **win_subprocess_kwargs(),
    )
    start = time.monotonic()
    unsubscribe = cancel_token.on_cancel(proc.terminate) if cancel_token else lambda: None
    try:
        return _read_transcription(proc, cmd, label, console, start, on_percent, on_message)
    finally:
        unsubscribe()
        if proc.poll() is None:
            proc.terminate()
        proc.wait()
        if cancel_token:
            cancel_token.raise_if_cancelled()


def _read_transcription(proc, cmd, label, console, start, on_percent, on_message):
    last_pct = None
    last_status_text = label
    tail: List[str] = []
    with console.status(f"[cyan]{label}...", spinner="dots") as status:
        if proc.stdout:
            while True:
                line = proc.stdout.readline()
                if not line and proc.poll() is not None:
                    break
                if line:
                    line_str = line.strip()
                    if line_str:
                        tail = (tail + [line_str])[-20:]
                        if on_message:
                            on_message(line_str)
                        match = re.search(r"(\d+)%", line_str)
                        if match:
                            pct = match.group(1)
                            last_status_text = f"{label} ({pct}%)"
                            if on_percent is not None and int(pct) != last_pct and 0 <= int(pct) <= 100:
                                last_pct = int(pct)
                                try:
                                    on_percent(last_pct)
                                except Exception:  # l'avanzamento non deve fermare la trascrizione
                                    pass
                        else:
                            last_status_text = f"{label} - {line_str}"
                    elapsed = int(time.monotonic() - start)
                    status.update(f"[cyan]{last_status_text} ({elapsed}s)")
    proc.wait()
    # Se macparakeet stampa un JSON con "error", quello è il messaggio da mostrare
    for line_str in reversed(tail):
        try:
            err = json.loads(line_str).get("error") if line_str.startswith("{") else None
        except (ValueError, AttributeError):
            err = None
        if err:
            return subprocess.CompletedProcess(cmd, proc.returncode, stdout="", stderr=str(err))
    return subprocess.CompletedProcess(cmd, proc.returncode, stdout="\n".join(tail[-5:]), stderr="")


def resolve_setup_request(
    audio: Union[str, List[str], None],
    date: Optional[str] = None,
    materia: Optional[str] = None,
    prompter: Optional[SetupPrompter] = None,
    strict: bool = False,
    docente: Optional[str] = None,
    ora: Optional[str] = None,
    commento_ia: Optional[str] = None,
) -> SetupRequest:
    """Raccoglie e valida i metadati di setup senza mai leggere da stdin.

    Con un prompter chiede all'utente i campi mancanti o non validi. Senza prompter:
    audio mancante -> MissingSetupFields; data/materia mancanti -> default (oggi, materia
    dedotta dal nome del file o 'LEZIONE'), oppure MissingSetupFields se strict=True.
    """
    audio_list = [audio] if isinstance(audio, str) else list(audio or [])
    cleaned_audios = [clean_input_path(a) for a in audio_list if a]

    if not cleaned_audios:
        if prompter is None:
            raise MissingSetupFields(["audio"], "Nessun file audio specificato.")
        cleaned_audios = [clean_input_path(prompter.ask_audio())]

    for a in cleaned_audios:
        if not fs.isfile(a):
            raise SetupError(f"File audio non trovato: '{a}'")

    missing: List[str] = []

    today_str = datetime.date.today().strftime("%Y-%m-%d")
    date_val = ""
    if date:
        try:
            date_val = parse_flexible_date(date)
        except ValueError as e:
            if prompter is None:
                raise SetupError(str(e))
    while not date_val:
        if prompter is not None:
            raw_date = prompter.ask_date(today_str)
            try:
                date_val = parse_flexible_date(raw_date)
            except ValueError:
                prompter.invalid_date(raw_date)
        elif strict:
            missing.append("date")
            break
        else:
            date_val = today_str

    guess_subject = guess_subject_from_filename(os.path.basename(cleaned_audios[0]))
    materia_val = materia.strip() if materia else ""
    while not materia_val:
        if prompter is not None:
            materia_val = prompter.ask_materia(guess_subject)
        elif strict:
            missing.append("materia")
            break
        else:
            materia_val = guess_subject if guess_subject else "LEZIONE"

    if missing:
        raise MissingSetupFields(missing)

    if ora and not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", ora.strip()):
        raise ValueError("Ora non valida: usa HH:MM.")
    return SetupRequest(
        audio=cleaned_audios,
        date=date_val,
        materia=sanitize_filename_part(materia_val.upper()),
        # Il docente non entra nel nome della cartella: resta com'è scritto (una riga).
        docente=" ".join((docente or "").split()),
        ora=(ora or "").strip(),
        commento_ia=(commento_ia or "").replace("\r\n", "\n").strip(),
    )


def _raw_paths(path: str) -> Tuple[str, str]:
    from rt.core.idempotency import find_raw_transcript_source
    from rt.core.lesson_paths import lesson_path
    source = find_raw_transcript_source(path)
    md_path = lesson_path(path, "trascritto grezzo.md")
    return (
        source if source and source.endswith(".json") else os.path.join(path, "trascritto grezzo.json"),
        md_path if fs.isfile(md_path) else os.path.join(path, "trascritto grezzo.md"),
    )


def _metadata_placeholder(path: str) -> bool:
    if not fs.isfile(path):
        return False
    with fs.open(path, encoding="utf-8") as stream:
        markdown = stream.read()
    frontmatter = re.fullmatch(r"---\n(.*?)\n---\s*", markdown, re.DOTALL)
    return bool(frontmatter and re.search(r"^stato: in_attesa_di_trascrizione$", frontmatter[1], re.MULTILINE))


def _copy_setup_audio(source: str, target: str) -> None:
    from rt.core.lesson_lock import lesson_lock

    lesson_dir = os.path.dirname(target)
    with lesson_lock(lesson_dir):
        if fs.isfile(target):
            if fs.sha256(source) != fs.sha256(target):
                raise SetupError("La lezione contiene già un audio diverso con lo stesso nome.")
            return
        if fs.is_db_lesson(lesson_dir):
            fs.copy2(source, target)
            return
        fd, temporary = tempfile.mkstemp(prefix=".rt-audio-", suffix=".tmp", dir=lesson_dir)
        os.close(fd)
        try:
            fs.copy2(source, temporary)
            fs.replace(temporary, target)
        finally:
            with suppress(FileNotFoundError):
                fs.remove(temporary)


def _publish_raw_transcript(lesson_dir, json_path, md_path, raw, markdown):
    from rt.core.lesson_lock import lesson_lock
    from rt.core.segments import parse_segments_from_json

    json_tmp, md_tmp = json_path + ".tmp", md_path + ".tmp"
    # I buffer DB scrivono al close anche se si verifica un'eccezione: fino a replace sono temporanei.
    with lesson_lock(lesson_dir):
        if (raw is not None and fs.isfile(json_path)) or (fs.isfile(md_path) and not _metadata_placeholder(md_path)):
            raise SetupError("Il trascritto grezzo è già presente.")
        try:
            if raw is not None:
                with fs.open(json_tmp, "w", encoding="utf-8") as stream:
                    json.dump(raw, stream, ensure_ascii=False, indent=2)
                parse_segments_from_json(json_tmp)
            with fs.open(md_tmp, "w", encoding="utf-8") as stream:
                if not markdown.strip() or stream.write(markdown) != len(markdown):
                    raise SetupError("Scrittura incompleta del trascritto Markdown.")
            if raw is not None:
                fs.replace(json_tmp, json_path)
            fs.replace(md_tmp, md_path)
        finally:
            for path in (json_tmp, md_tmp):
                with suppress(FileNotFoundError):
                    fs.remove(path)


def _raw_markdown(request, folder, audio_name, model, segments):
    def timecode(seconds):
        minutes, seconds = divmod(int(seconds), 60)
        return f"{minutes:02d}:{seconds:02d}"

    heading = f"""---
data: '{request.date}'
materia: '{request.materia}'
argomenti: ''
cartella: '{folder}'
file_audio: '{audio_name}'
modello: '{model}'
data_trascrizione: '{datetime.datetime.now().isoformat()}'
fase: trascritto_grezzo
stato: pronto_per_rielaborazione
---

"""
    return heading + "\n".join(
        f"**[{timecode(start)} - {timecode(end)}]** {text}\n" for start, end, text in segments
    )


def _setup_result(path, request, status, audio_names, info_file, json_path, md_path):
    return {
        "status": status, "lesson_dir": path, "folder_name": os.path.basename(path),
        "date": request.date, "materia": request.materia, "argomenti": "",
        "docente": request.docente, "ora": request.ora,
        "audio_files": [os.path.join(path, name) for name in audio_names],
        "info_yaml": info_file, "trascritto_json": json_path if fs.isfile(json_path) else None,
        "trascritto_md": md_path,
    }


def _write_setup_info(path, info_file, request, audio_name, created_at, state, status):
    info_content = f"""data: '{request.date}'
materia: {request.materia}
argomenti:
cartella: '{os.path.basename(path)}'
file_audio: {audio_name}
creato_il: '{created_at}'
fase_corrente: {state}
stato: {status}
"""
    if request.ora:
        info_content += yaml.safe_dump({"ora": request.ora}, allow_unicode=True, default_flow_style=False)
    if request.docente:
        info_content += yaml.safe_dump({"docente": request.docente}, allow_unicode=True, default_flow_style=False)
    if request.commento_ia:
        from rt.core.state import info_yaml_line
        info_content += info_yaml_line("commento_ia", request.commento_ia)
    tmp_info = info_file + ".tmp"
    with fs.open(tmp_info, "w", encoding="utf-8") as stream:
        stream.write(info_content)
    fs.replace(tmp_info, info_file)
    if fs.is_db_lesson(path):
        from rt.db.sync import dual_write_lesson
        dual_write_lesson(path)


def _reuse_raw_transcript(path, request, model, info_file, info, json_path, md_path):
    from rt.core.segments import parse_segments_from_json
    from rt.core.state import update_info_yaml

    audio_names = [os.path.basename(audio) for audio in request.audio]
    primary = info.get("file_audio")
    pending = info.get("stato") == "in_attesa_di_trascrizione"
    if not primary:
        primary = audio_names[0]
        if pending:
            # Il setup precedente poteva pubblicare il JSON prima di registrare il nome dell'audio.
            legacy_audio = ("audio completo.m4a" if len(audio_names) > 1
                            else os.path.splitext(primary)[0] + ".m4a")
            if fs.isfile(os.path.join(path, legacy_audio)):
                primary = legacy_audio
    if primary != audio_names[0]:
        audio_names = [primary]  # Audio convertito, recuperato dall'archivio o unito.
    elif pending:
        for audio, name in zip(request.audio, audio_names):
            _copy_setup_audio(audio, os.path.join(path, name))
    if not fs.isfile(md_path) or _metadata_placeholder(md_path):
        segments = parse_segments_from_json(json_path)
        markdown = _raw_markdown(request, os.path.basename(path), primary, model, (
            (s.start_seconds, s.end_seconds, s.text_raw) for s in segments
        ))
        _publish_raw_transcript(path, json_path, md_path, None, markdown)
    if not fs.isfile(info_file):
        _write_setup_info(path, info_file, request, primary, datetime.datetime.now().isoformat(),
                          "setup_completato", "pronto_per_rielaborazione")
    elif pending:
        update_info_yaml(info_file, {"fase_corrente": "setup_completato",
                                     "stato": "pronto_per_rielaborazione", "file_audio": primary})
    return _setup_result(path, request, "setup_completato", audio_names, info_file, json_path, md_path)


def _resumable_setup_folder(path: str, *, require_transcript: bool = False,
                            validate_transcript: bool = True) -> bool:
    """Riconosce un setup provvisorio, anche dopo la pubblicazione del JSON."""
    from rt.core.lesson_paths import lesson_path
    from rt.core.segments import parse_segments_from_json
    from rt.core.state import read_info_yaml
    names = ("review_decisions.json", "draft.json", "rielaborato.md")
    if any(fs.isfile(lesson_path(path, name)) for name in names):
        return False
    info_file = lesson_path(path, "info.yaml")
    try:
        if not fs.isfile(info_file) or read_info_yaml(info_file).get("stato") != "in_attesa_di_trascrizione":
            return False
        json_path, md_path = _raw_paths(path)
        if not fs.isfile(json_path):
            return not require_transcript and not fs.isfile(md_path)
        return not validate_transcript or bool(parse_segments_from_json(json_path))
    except Exception:  # noqa: BLE001 - un grezzo illeggibile resta protetto.
        return False


def run_setup(
    audio: Union[str, List[str]],
    date: Optional[str] = None,
    materia: Optional[str] = None,
    dest_dir: Optional[str] = None,
    model: str = DEFAULT_MODEL,
    skip_transcribe: bool = False,
    force: bool = False,
    mock_asr: bool = False,
    interactive: bool = True,
    on_progress: Optional[Callable[[str], None]] = None,
    prompter: Optional[SetupPrompter] = None,
    strict: bool = False,
    docente: Optional[str] = None,
    ora: Optional[str] = None,
    commento_ia: Optional[str] = None,
    on_transcription_progress: Optional[Callable[[int], None]] = None,
    on_lesson_created: Optional[Callable[[str], None]] = None,
    cancel_token: Optional[Any] = None,
    resume_lesson_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Esegue l'ingest audio e il setup strutturato della lezione.
    Garantisce:
    - Controllo cartella esistente e protezione dati (review_decisions.json non viene mai distrutto)
    - Hard-fail se macparakeet-cli o l'export ASR fallisce
    - Inizializzazione pulita dei soli artefatti necessari (audio, info.yaml, trascritto grezzo.json, trascritto grezzo.md)
    - Gestione coerente di --skip-transcribe (stato METADATA_ONLY)
    - Supporto a file audio singolo o lista di file audio (concatenazione deterministica con offset temporale cumulativo)
    """
    # 1-2. Metadati (audio, data, materia) validati, eventualmente chiesti al prompter
    if not model:
        model = DEFAULT_MODEL
    request = resolve_setup_request(
        audio, date=date, materia=materia,
        prompter=prompter if interactive else None, strict=strict, docente=docente, ora=ora,
        commento_ia=commento_ia,
    )
    audio_dir = os.path.dirname(os.path.abspath(request.audio[0]))

    # 3. Risoluzione cartella di destinazione
    if dest_dir:
        clean_dest = clean_input_path(dest_dir)
        if not clean_dest:
            default_base = audio_dir if (audio_dir and fs.isdir(audio_dir)) else os.getcwd()
        elif fs.isfile(clean_dest):
            raise SetupError(
                f"La directory di destinazione specificata '{clean_dest}' è un file, non una directory."
            )
        else:
            # La cartella si crea solo per una lezione a cartelle (più sotto): per una lezione
            # nel database è solo il prefisso del percorso e può non esistere.
            default_base = clean_dest
    else:
        default_base = audio_dir if (audio_dir and fs.isdir(audio_dir)) else os.getcwd()

    from rt.core.idempotency import compute_string_sha256
    from rt.core.paths import sub_dir
    from rt.core.portable import lock_file
    from rt.services.lesson_conflicts import lesson_folder, numbered_folder

    folder = lesson_folder(request.date, request.materia, request.ora)
    resume = resume_lesson_dir if resume_lesson_dir and _resumable_setup_folder(resume_lesson_dir) else None
    fixed = bool(resume or force or request.ora)
    number = 0
    while True:
        number += 1
        target = resume or os.path.join(default_base, numbered_folder(folder, number))
        if not fixed and fs.isdir(target) and not _resumable_setup_folder(target):
            continue
        # Anche una cartella con metadati provvisori può avere un altro setup in corso.
        digest = compute_string_sha256(os.path.normcase(os.path.realpath(target)))
        lock = os.path.join(sub_dir("locks", create=True), f"setup-{digest}.lock")
        # La chiusura del file (anche per arresto del processo) rilascia subito il lock.
        with open(lock, "a") as handle:
            if not lock_file(handle, blocking=False):
                if fixed:
                    raise SetupError("Importazione già in corso per questa lezione.")
                continue
            if fs.isdir(target) and not force:
                if not _resumable_setup_folder(target):
                    if not fixed:
                        continue
                elif not _same_setup_audio(target, request.audio, bool(resume)):
                    if fixed:
                        raise SetupError("L’audio è diverso da quello dell’importazione interrotta.")
                    continue
            return _setup_in_folder(target, request, model, skip_transcribe, force, mock_asr, on_progress,
                                    on_transcription_progress, on_lesson_created, cancel_token)


def _same_setup_audio(path, audios, resume):
    """Una seconda registrazione dello stesso giorno non deve ereditare il grezzo della prima."""
    from rt.core.lesson_paths import lesson_path
    from rt.core.state import read_info_yaml

    primary = read_info_yaml(lesson_path(path, "info.yaml")).get("file_audio")
    if not primary:  # Vecchi setup senza audio o interruzione prima della copia.
        return True
    stored = os.path.join(path, primary)
    merged = len(audios) > 1 and primary == "audio completo.m4a"
    if not merged and primary == os.path.basename(audios[0]):
        return all(fs.sha256(os.path.join(path, os.path.basename(audio))) == fs.sha256(audio) for audio in audios)
    if resume:
        return fs.isfile(stored)
    # Per un nuovo import senza riferimento al job confronta anche l'audio unito o convertito.
    with tempfile.TemporaryDirectory(prefix="rt-confronto-") as directory:
        candidate = os.path.join(directory, "audio.m4a")
        if merged:
            merge_audio_for_transcription(audios, candidate)
        elif len(audios) == 1 and primary == os.path.splitext(os.path.basename(audios[0]))[0] + ".m4a":
            from rt.core.archive import find
            archived = find(fs.sha256(audios[0]))
            if archived:
                return fs.sha256(stored) == archived["impronta"]
            if not transcode_audio_for_storage(audios[0], candidate):
                return False
        else:
            return False
        return fs.sha256(stored) == fs.sha256(candidate)


def _setup_in_folder(target_folder_path, request, model, skip_transcribe, force, mock_asr, on_progress,
                     on_transcription_progress, on_lesson_created, cancel_token):
    cleaned_audios = request.audio
    primary_audio = cleaned_audios[0]
    primary_audio_name = os.path.basename(primary_audio)
    date_val = request.date
    materia_val = request.materia
    # Gli argomenti non si chiedono più: li genera l'IA e il build li scrive in info.yaml.
    argomenti_val = ""
    docente_val = request.docente
    ora_val = request.ora
    commento_val = request.commento_ia

    folder_name = os.path.basename(target_folder_path)
    info_yaml_path = os.path.join(target_folder_path, "info.yaml")
    json_path = os.path.join(target_folder_path, "trascritto grezzo.json")
    md_path = os.path.join(target_folder_path, "trascritto grezzo.md")

    # 4. CONTROLLO DI SICUREZZA CARTELLA ESISTENTE (Parte Q)
    if fs.isdir(target_folder_path):
        from rt.core.lesson_paths import lesson_path
        from rt.core.state import read_info_yaml
        existing_info = lesson_path(target_folder_path, "info.yaml")
        existing_decisions = lesson_path(target_folder_path, "review_decisions.json")
        existing_draft = lesson_path(target_folder_path, "draft.json")
        existing_rielab = lesson_path(target_folder_path, "rielaborato.md")

        has_protected_work = any(fs.isfile(p) for p in [existing_decisions, existing_draft, existing_rielab])

        if has_protected_work and not force:
            raise SetupError(
                f"La cartella '{target_folder_path}' esiste già e contiene una lezione RT con avanzamenti "
                f"o decisioni umane protette. Operazione rifiutata per prevenire perdite di dati.",
                cli_hint="Usa il flag --force per confermare la ripreparazione.",
            )
        if fs.isfile(existing_info) and not force and not _resumable_setup_folder(target_folder_path):
            raise SetupError(
                f"La cartella '{target_folder_path}' è già inizializzata come lezione RT: apri la lezione "
                f"esistente o importa con un'altra ora.",
                cli_hint=f"Avvia 'rt run {target_folder_path}'.",
            )
        json_path, md_path = _raw_paths(target_folder_path)
        if fs.isfile(existing_info):
            info_yaml_path = existing_info
        if fs.isfile(json_path) or (fs.isfile(md_path) and not _metadata_placeholder(md_path)):
            info = read_info_yaml(info_yaml_path) if fs.isfile(info_yaml_path) else {}
            result = _reuse_raw_transcript(target_folder_path, request, "mock-asr" if mock_asr else model,
                                           info_yaml_path, info, json_path, md_path)
            if on_lesson_created:
                on_lesson_created(target_folder_path)
            return result
        if (force and fs.isfile(md_path) and fs.isfile(info_yaml_path)
                and not _same_setup_audio(target_folder_path, cleaned_audios, False)):
            raise SetupError("L’audio è diverso da quello della lezione.")

    from rt.core.archive import find, original_path, register_file, cached_transcript, store_transcript, transcript_engine
    from rt.core.idempotency import compute_file_sha256
    upload_sha = compute_file_sha256(primary_audio) if len(cleaned_audios) == 1 else None
    archived = find(upload_sha) if upload_sha else None
    engine = transcript_engine(mock_asr)
    cached = cached_transcript(archived['impronta'], engine) if archived else None

    # Controllo motore prima di creare la lezione, così un fallimento iniziale non lascia una lezione vuota.
    # Se l'audio è già nell'archivio per il motore attivo, la trascrizione si riusa senza controllare il binario.
    if not mock_asr and not skip_transcribe and not cached:
        from rt.core.config import effective_engine, is_apple_silicon, load_config
        stt_cfg = load_config().transcription
        resolved_precheck = effective_engine(stt_cfg)
        if resolved_precheck == "parakeet":
            from rt.core import onnx_stt
            if not onnx_stt.available():
                raise SetupError(
                    "Il motore di trascrizione di RT non è disponibile su questo sistema: "
                    f"{onnx_stt.unavailable_reason()} In alternativa scegli un server personalizzato in Impostazioni."
                )
        elif resolved_precheck == "macparakeet" and not is_apple_silicon() and not find_macparakeet_binary():
            raise SetupError(
                "Il motore di trascrizione di RT non è disponibile su questo sistema: "
                "reinstalla RT oppure scegli un server personalizzato in Impostazioni."
            )

    if fs.is_db_lesson(target_folder_path) or (not os.path.isdir(target_folder_path) and fs.new_lessons_use_db()):
        # Lezione nel database: nessuna cartella, i media vanno nella cartella media di RT.
        target_folder_path = fs.create_db_lesson(target_folder_path)
        if on_progress:
            on_progress(f"✔ Lezione nel database: {folder_name}")
    else:
        try:
            fs.makedirs(target_folder_path, exist_ok=True)
        except OSError as e:
            raise SetupError(f"Impossibile creare la cartella della lezione '{target_folder_path}': {e}")
        if on_progress:
            on_progress(f"✔ Cartella lezione: {target_folder_path}")
    now_iso = datetime.datetime.now().isoformat()
    provisional_info = {
        "data": date_val, "ora": ora_val, "materia": materia_val,
        "argomenti": argomenti_val, "docente": docente_val, "cartella": folder_name,
        "creato_il": now_iso, "fase_corrente": "metadata_only",
        "stato": "in_attesa_di_trascrizione",
    }
    with fs.open(info_yaml_path + ".tmp", "w", encoding="utf-8") as f:
        yaml.safe_dump(provisional_info, f, allow_unicode=True, sort_keys=False)
        if commento_val:
            from rt.core.state import info_yaml_line
            f.write(info_yaml_line("commento_ia", commento_val))
    fs.replace(info_yaml_path + ".tmp", info_yaml_path)
    if on_lesson_created:
        on_lesson_created(target_folder_path)

    # La conversione è opzionale e non modifica mai il file sorgente. Il nome definitivo
    # serve anche nei metadati del trascritto, compresi i rami mock e skip-transcribe.
    transcoded_audio = False
    if archived:
        primary_audio_name = os.path.splitext(primary_audio_name)[0] + archived['estensione']
        cached_original = original_path(archived['impronta'])
        _copy_setup_audio(cached_original, os.path.join(target_folder_path, primary_audio_name))
        transcoded_audio = True
    elif len(cleaned_audios) == 1 and os.path.splitext(primary_audio_name)[1].lower() not in EFFICIENT_AUDIO_EXTENSIONS:
        with tempfile.TemporaryDirectory(prefix="rt_audio_") as audio_temp_dir:
            converted_name = os.path.splitext(primary_audio_name)[0] + ".m4a"
            converted_path = os.path.join(audio_temp_dir, converted_name)
            if transcode_audio_for_storage(primary_audio, converted_path):
                _copy_setup_audio(converted_path, os.path.join(target_folder_path, converted_name))
                primary_audio_name = converted_name
                transcoded_audio = True

    # 5. ESECUZIONE TRASCRIZIONE ASR
    merged_audio = None
    raw = None
    if cached and not skip_transcribe:
        raw = cached.get('raw')
        if raw is None:
            raw = {'segments': [{'startMs': item['start_seconds'] * 1000, 'endMs': item['end_seconds'] * 1000,
                                'text': item['text_raw']} for item in cached['segments']]}
        markdown = cached.get('markdown')
        if markdown:
            header, separator, body = markdown.partition('\n---\n')
            for key, value in {'data': date_val, 'materia': materia_val, 'argomenti': argomenti_val,
                               'file_audio': primary_audio_name, 'cartella': folder_name,
                               'data_trascrizione': datetime.datetime.now().isoformat()}.items():
                header = re.sub(r'^' + key + r':.*$', lambda _: f"{key}: '{value}'", header, flags=re.MULTILINE)
            markdown = header + separator + body
        else:
            lines = ["---", f"data: '{date_val}'", f"materia: '{materia_val}'", f"argomenti: '{argomenti_val}'",
                     f"file_audio: '{primary_audio_name}'", f"modello: '{engine}'", "fase: trascritto_grezzo", "---", ""]
            from rt.core.timestamp import format_timestamp
            lines.extend(f"**[{format_timestamp(s['start_seconds'])} - {format_timestamp(s['end_seconds'])}]** {s['text_raw']}\n"
                         for s in cached['segments'])
            markdown = '\n'.join(lines)
        current_state, current_status = 'setup_completato', 'pronto_per_rielaborazione'
    elif mock_asr:
        # Mock ASR deterministico offline
        raw, markdown = _mock_asr(
            audio_path=primary_audio_name,
            date_val=date_val,
            materia_val=materia_val,
            argomenti_val=argomenti_val,
        )
        current_state = "setup_completato"
        current_status = "pronto_per_rielaborazione"

    elif not skip_transcribe:
        from rt.core.config import effective_engine, load_config, load_env_file
        from rt.core.custom_stt import transcribe_custom

        stt = load_config().transcription
        resolved_engine = effective_engine(stt)
        use_custom_stt = resolved_engine == "custom"
        use_onnx = resolved_engine == "parakeet"
        macparakeet_fallback = use_onnx and stt.engine == "macparakeet"
        parakeet_bin = None
        if not use_custom_stt and not use_onnx:
            from rt.core import components
            try:
                parakeet_bin = components.ensure_macparakeet(
                    on_progress=on_progress,
                    cancel_token=cancel_token,
                )
            except RuntimeError as exc:
                raise SetupError(str(exc)) from None
            if not parakeet_bin:
                raise SetupError(
                    "Il motore di trascrizione di RT non è pronto. Scaricalo da Impostazioni → Componenti "
                    "oppure scegli un server personalizzato in Impostazioni."
                )
        if use_custom_stt:
            model = stt.model or ""
            load_env_file()
        if use_onnx:
            from rt.core.onnx_stt import MODEL_LABEL
            model = MODEL_LABEL

        import logging
        logging.getLogger(__name__).info(
            "[2/9] TRASCRIZIONE STT CUSTOM..." if use_custom_stt
            else "[2/9] TRASCRIZIONE PARAKEET ONNX (macparakeet-cli non trovato)..." if macparakeet_fallback
            else "[2/9] TRASCRIZIONE PARAKEET ONNX..." if use_onnx
            else "[2/9] MACPARAKEET TRANSCRIPTION (ASR Timecoded)..."
        )

        # Se sono presenti file audio multipli, gestiamo la concatenazione deterministica con offset cumulativo
        all_segments_combined = []
        all_word_timestamps_combined = []
        cumulative_offset_ms = 0.0
        cumulative_word_offset = 0
        combined_text_parts = []

        temp_dir = tempfile.mkdtemp(prefix="rt_stt_")
        try:
            if len(cleaned_audios) > 1:
                # Both STT and playback use the same file; trailing silence stays on the timeline.
                merged_audio = os.path.join(temp_dir, "audio completo.m4a")
                merge_audio_for_transcription(cleaned_audios, merged_audio)
                primary_audio_name = "audio completo.m4a"
            for audio_idx, aud_file in enumerate([merged_audio] if merged_audio else cleaned_audios, start=1):
                aud_abs = os.path.abspath(aud_file)
                temp_audio_dir = os.path.join(temp_dir, f"audio_{audio_idx}")
                fs.makedirs(temp_audio_dir, exist_ok=True)

                if use_custom_stt:
                    try:
                        raw_data = transcribe_custom(aud_abs, stt.base_url, stt.model, stt.timeout_seconds)
                    except (RuntimeError, ValueError) as exc:
                        raise SetupError(str(exc)) from None
                elif use_onnx:
                    from rt.core.onnx_stt import transcribe_onnx
                    from rt.core.stt_slot import local_transcription_slot
                    try:
                        with local_transcription_slot(on_wait=on_progress, cancel_token=cancel_token):
                            onnx_kw = {"on_percent": on_transcription_progress, "on_progress": on_progress}
                            if cancel_token is not None:
                                onnx_kw["cancel_token"] = cancel_token
                            raw_data = transcribe_onnx(aud_abs, **onnx_kw)
                    except RuntimeError as exc:
                        raise SetupError(str(exc)) from None
                else:
                    cmd_json = [
                        parakeet_bin, "transcribe", "--format", "json", "--no-diarize", "--no-history",
                        "--output-dir", temp_audio_dir,
                    ]
                    if model:
                        model_param = model.replace("parakeet-", "") if model.startswith("parakeet-") else model
                        cmd_json.extend(["--parakeet-model", model_param])
                    cmd_json.append(aud_abs)
                    progress_kw = {"on_percent": on_transcription_progress} if on_transcription_progress else {}
                    if cancel_token is not None:
                        progress_kw["cancel_token"] = cancel_token
                    from rt.core.stt_slot import local_transcription_slot
                    with local_transcription_slot(on_wait=on_progress, cancel_token=cancel_token):
                        res_json = _run_transcribe_with_spinner(cmd_json, "Trascrizione macparakeet-cli (JSON)", **progress_kw)
                    json_files = [f for f in fs.listdir(temp_audio_dir) if f.endswith(".json")]
                    raw_data = None
                    if json_files:
                        try:
                            with fs.open(os.path.join(temp_audio_dir, json_files[0]), "r", encoding="utf-8") as f:
                                raw_data = json.load(f)
                        except (OSError, ValueError):
                            raw_data = None
                    if res_json.returncode != 0 or raw_data is None:
                        err_detail = (
                            res_json.stderr.strip()
                            if res_json.stderr and res_json.stderr.strip()
                            else res_json.stdout.strip()
                            if res_json.stdout and res_json.stdout.strip()
                            else "Il file audio non è leggibile o è danneggiato."
                        )
                        raise SetupError(
                            f"Trascrizione macparakeet-cli JSON fallita per '{os.path.basename(aud_file)}' "
                            f"(codice uscita: {res_json.returncode}). Dettagli errore: {err_detail}"
                        )

                word_ts = raw_data.get("wordTimestamps", [])
                if isinstance(word_ts, list):
                    for wt in word_ts:
                        if isinstance(wt, dict):
                            wt_copy = dict(wt)
                            if "startMs" in wt_copy and isinstance(wt_copy["startMs"], (int, float)):
                                wt_copy["startMs"] = float(wt_copy["startMs"]) + cumulative_offset_ms
                            if "endMs" in wt_copy and isinstance(wt_copy["endMs"], (int, float)):
                                wt_copy["endMs"] = float(wt_copy["endMs"]) + cumulative_offset_ms
                            all_word_timestamps_combined.append(wt_copy)

                segs = raw_data.get("transcriptSegments", raw_data.get("segments", []))
                max_seg_end = 0.0
                for s in segs:
                    s_copy = dict(s)
                    start_val = float(s_copy.get("startMs", s_copy.get("start", 0)))
                    end_val = float(s_copy.get("endMs", s_copy.get("end", 0)))
                    s_copy["startMs"] = start_val + cumulative_offset_ms
                    s_copy["endMs"] = end_val + cumulative_offset_ms
                    s_copy["start"] = s_copy["startMs"]
                    s_copy["end"] = s_copy["endMs"]
                    if "wordRange" in s_copy and isinstance(s_copy["wordRange"], dict) and cumulative_word_offset > 0:
                        wr = dict(s_copy["wordRange"])
                        if "startIndex" in wr and isinstance(wr["startIndex"], int):
                            wr["startIndex"] += cumulative_word_offset
                        if "endIndexExclusive" in wr and isinstance(wr["endIndexExclusive"], int):
                            wr["endIndexExclusive"] += cumulative_word_offset
                        s_copy["wordRange"] = wr
                    all_segments_combined.append(s_copy)
                    if s_copy["endMs"] > max_seg_end:
                        max_seg_end = s_copy["endMs"]

                if isinstance(word_ts, list):
                    cumulative_word_offset += len(word_ts)

                raw_txt = raw_data.get("rawTranscript", raw_data.get("text"))
                if raw_txt:
                    combined_text_parts.append(raw_txt)

                cumulative_offset_ms = max_seg_end
            if merged_audio:
                _copy_setup_audio(merged_audio, os.path.join(target_folder_path, primary_audio_name))
        finally:
            fs.rmtree(temp_dir, ignore_errors=True)

        # Salvataggio deterministico unificato del JSON primario
        raw = {
            "rawTranscript": " ".join(combined_text_parts),
            "text": " ".join(combined_text_parts),
            "transcriptSegments": all_segments_combined,
            "segments": all_segments_combined,
            "language": "it"
        }
        if all_word_timestamps_combined:
            raw["wordTimestamps"] = all_word_timestamps_combined

        # Generazione trascritto grezzo.md con frontmatter
        markdown = _raw_markdown(request, folder_name, primary_audio_name, model, (
            (s["startMs"] / 1000, s["endMs"] / 1000, s.get("text", "").strip())
            for s in all_segments_combined
        ))

        current_state = "setup_completato"
        current_status = "pronto_per_rielaborazione"

    else:
        # Trascrizione saltata (--skip-transcribe): stato rigoroso METADATA_ONLY (Parte P)
        markdown = f"""---
data: '{date_val}'
materia: '{materia_val}'
argomenti: '{argomenti_val}'
cartella: '{folder_name}'
file_audio: '{primary_audio_name}'
stato: in_attesa_di_trascrizione
---

"""
        current_state = "metadata_only"
        current_status = "in_attesa_di_trascrizione"

    # 6. Copia protetta dei file audio nella cartella della lezione
    for aud_file in ([] if merged_audio or transcoded_audio else cleaned_audios):
        _copy_setup_audio(aud_file, os.path.join(target_folder_path, os.path.basename(aud_file)))

    # Il JSON diventa visibile solo quando il suo audio è già presente e identificato.
    from rt.core.state import update_info_yaml
    update_info_yaml(info_yaml_path, {"file_audio": primary_audio_name})
    if raw is not None or not fs.isfile(md_path):
        _publish_raw_transcript(target_folder_path, json_path, md_path, raw, markdown)

    stored_audio = os.path.join(target_folder_path, primary_audio_name)
    if fs.isfile(stored_audio):
        meta = register_file(stored_audio, nome=primary_audio_name, tipo='audio', alias=[upload_sha] if upload_sha else [])
        if not skip_transcribe and fs.isfile(json_path):
            from rt.core.segments import parse_segments_from_json
            with fs.open(json_path, encoding='utf-8') as stream:
                raw = json.load(stream)
            segments = parse_segments_from_json(json_path)
            with fs.open(md_path, encoding='utf-8') as stream:
                markdown = stream.read()
            store_transcript(meta['impronta'], engine, {'raw': raw, 'markdown': markdown,
                'segments': [segment.model_dump() for segment in segments],
                'duration': max((segment.end_seconds for segment in segments), default=0)})

    # 7. Creazione atomica di info.yaml (Parte N)
    _write_setup_info(target_folder_path, info_yaml_path, request, primary_audio_name, now_iso, current_state, current_status)

    audio_names = [primary_audio_name] if merged_audio or transcoded_audio else [
        os.path.basename(audio) for audio in cleaned_audios
    ]
    return _setup_result(target_folder_path, request, current_state, audio_names, info_yaml_path, json_path, md_path)


def configure_setup_parser(parser: Any) -> Any:
    """Configura la definizione unificata degli argomenti CLI per il comando setup."""
    parser.add_argument("audio", nargs="*", help="Uno o più percorsi di file audio da trascrivere")
    parser.add_argument("-d", "--date", help="Data della lezione (es. '2026-09-05', '26 sett 2025', '3 marzo 2024')")
    parser.add_argument("-m", "--materia", help="Nome della materia (es. BIOCHIMICA, BIOINFORMATICA)")
    parser.add_argument("--docente", help="Nome del docente (facoltativo)")
    parser.add_argument("-o", "--dest-dir", help="Directory base di destinazione")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Modello macparakeet-cli (default: {DEFAULT_MODEL})")
    parser.add_argument("--skip-transcribe", action="store_true", help="Salta trascrizione e crea segnaposto METADATA_ONLY")
    parser.add_argument("--force", action="store_true", help="Forza la riscrittura della cartella se già esistente")
    parser.add_argument("--mock", action="store_true", help="Usa mock deterministico ASR per test offline")
    return parser
