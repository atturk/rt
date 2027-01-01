"""Lavagna della lezione: elementi Excalidraw in lavagna.json, immagini in lavagna/<id>.<ext>.

Il computer con RT è la fonte unica. Ogni dispositivo invia gli elementi cambiati; qui si
uniscono uno per uno con la regola di Excalidraw (versione più alta; a parità, versionNonce più
basso) e si girano subito agli altri dispositivi aperti sulla stessa lavagna.

La scena resta in memoria e si scrive su disco SAVE_DELAY secondi dopo la prima modifica non
salvata: durante la scrittura a mano arrivano più modifiche al secondo e il file può pesare
qualche MB. Se RT si chiude male si perde al massimo quell'intervallo, e il dispositivo ancora
aperto rimanda alla riconnessione quello che manca.
"""
import asyncio
import io
import json
import logging
import os
import re
import threading
import time
import warnings
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from rt.core.lesson_paths import lesson_path
from rt.services.errors import Invalid, NotFound, TooLarge
from rt.storage import fs

BOARD_FILE = "lavagna.json"
BOARD_DIR = "lavagna"
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_ELEMENTS = 20_000
SAVE_DELAY = 1.0
TOMBSTONE_DAYS = 7  # quanto si ricordano gli elementi eliminati, per i dispositivi rimasti indietro
UNUSED_FILE_SECONDS = 3600
_ID = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
_BACKGROUND = re.compile(r"^(#[0-9a-fA-F]{3,8}|transparent)$")
_FORMATS = {"PNG": ".png", "JPEG": ".jpg", "GIF": ".gif", "WEBP": ".webp"}
MEDIA_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
               ".svg": "image/svg+xml"}


class _Board:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.elements: Dict[str, dict] = {}
        self.background: Optional[str] = None
        self.disk_key: Any = None
        self.path: Optional[str] = None
        self.loaded = False
        self.dirty = False
        self.timer: Optional[threading.Timer] = None
        # client → (event loop dello stream, coda dei messaggi)
        self.clients: Dict[str, Tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = {}


_boards: Dict[int, _Board] = {}
_boards_lock = threading.Lock()


def _board(lesson_id: int) -> _Board:
    with _boards_lock:
        return _boards.setdefault(lesson_id, _Board())


def _valid_element(e: Any) -> bool:
    return (isinstance(e, dict) and isinstance(e.get("id"), str) and 0 < len(e["id"]) <= 100
            and isinstance(e.get("type"), str)
            and type(e.get("version")) is int and type(e.get("versionNonce")) is int)


def _load(board: _Board, lesson_dir: str) -> None:
    """Rilegge dal disco solo se il file è cambiato fuori da qui (importazione, ripristino)."""
    path = lesson_path(lesson_dir, BOARD_FILE)
    if board.dirty:
        return
    key = fs.file_cache_key(path) if fs.isfile(path) else None
    if board.loaded and board.path == path and board.disk_key == key:
        return
    data: dict = {}
    if key is not None:
        try:
            with fs.open(path, encoding="utf-8") as stream:
                data = json.load(stream)
        except ValueError:
            # Mai scrivere sopra una lavagna che non si riesce a leggere.
            raise Invalid("board_unreadable", "Il file della lavagna è danneggiato: non lo sovrascrivo.") from None
    oldest = (time.time() - TOMBSTONE_DAYS * 86400) * 1000
    rows = [e for e in (data.get("elements") or []) if _valid_element(e)]
    board.elements = {e["id"]: e for e in rows
                      if not e.get("isDeleted") or (e.get("updated") or 0) > oldest}
    background = data.get("background")
    board.background = background if isinstance(background, str) and _BACKGROUND.match(background) else None
    board.path, board.disk_key, board.loaded, board.dirty = path, key, True, False
    _drop_unused_files(board, lesson_dir)


def _drop_unused_files(board: _Board, lesson_dir: str) -> None:
    folder = lesson_path(lesson_dir, BOARD_DIR) if board.elements else None
    if folder is None or not fs.isdir(folder):
        return
    from rt.services.stamp_service import used_files
    stamps = used_files(lesson_dir)
    if stamps is None:
        return
    used = {e.get("fileId") for e in board.elements.values()} | stamps
    for name in fs.listdir(folder):
        path = os.path.join(folder, name)
        try:
            if os.path.splitext(name)[0] not in used and time.time() - fs.getmtime(path) > UNUSED_FILE_SECONDS:
                fs.remove(path)
        except OSError:
            continue


def _snapshot(board: _Board) -> dict:
    return {"elements": list(board.elements.values()), "background": board.background}


def read_board(lesson_id: int, lesson_dir: str) -> dict:
    board = _board(lesson_id)
    with board.lock:
        _load(board, lesson_dir)
        return _snapshot(board)


# lezione → (chiave del file, riassunto): l'Archivio non rilegge ogni volta tutte le lavagne
_summaries: Dict[str, Tuple[Any, Optional[dict]]] = {}


def _summary(rows: List[dict], changed_at: float) -> Optional[dict]:
    live = [e for e in rows if not e.get("isDeleted")]
    if not live:
        return None
    updated = max((e["updated"] for e in rows if isinstance(e.get("updated"), (int, float))), default=0) / 1000
    return {"updated_at": datetime.fromtimestamp(updated or changed_at, timezone.utc),
            "element_count": len(live), "image_count": sum(1 for e in live if e["type"] == "image")}


def list_boards() -> List[dict]:
    """Le lavagne con qualcosa dentro, dalla più recente."""
    from rt.services.lesson_service import list_lessons
    out = []
    with fs.read_snapshot():
        for lesson in list_lessons():
            path = lesson_path(lesson["path"], BOARD_FILE)
            board = _boards.get(lesson["id"])
            if board is not None and board.dirty:  # ultimo secondo, non ancora su disco
                with board.lock:
                    summary = _summary(list(board.elements.values()), time.time())
            else:
                if not fs.isfile(path):
                    _summaries.pop(path, None)
                    continue
                key = fs.file_cache_key(path)
                cached = _summaries.get(path)
                if cached is None or cached[0] != key:
                    try:
                        with fs.open(path, encoding="utf-8") as stream:
                            rows = [e for e in (json.load(stream).get("elements") or []) if _valid_element(e)]
                        cached = (key, _summary(rows, fs.getmtime(path)))
                    except (OSError, ValueError, AttributeError):
                        cached = (key, None)  # illeggibile: l'errore lo dice la lavagna quando si apre
                    _summaries[path] = cached
                summary = cached[1]
            if summary:
                out.append({"lesson_id": lesson["id"], **{k: lesson[k] for k in ("titolo", "argomenti", "materia", "data", "is_sample")}, **summary})
    return sorted(out, key=lambda b: b["updated_at"], reverse=True)


def _newer(incoming: dict, current: Optional[dict]) -> bool:
    if current is None:
        return True
    return (incoming["version"] > current["version"]
            or (incoming["version"] == current["version"] and incoming["versionNonce"] < current["versionNonce"]))


def apply_changes(lesson_id: int, lesson_dir: str, elements: List[dict], background: Optional[str] = None,
                  client: str = "") -> int:
    """Unisce gli elementi e li gira agli altri dispositivi. Restituisce quanti sono stati accettati."""
    if not all(_valid_element(e) for e in elements):
        raise Invalid("board_element_invalid", "Elementi della lavagna non validi.")
    if background is not None and not _BACKGROUND.match(background):
        raise Invalid("board_background_invalid", "Colore di sfondo non valido.")
    board = _board(lesson_id)
    with board.lock:
        _load(board, lesson_dir)
        changed = [e for e in elements if _newer(e, board.elements.get(e["id"]))]
        added = len({e["id"] for e in changed} - board.elements.keys())
        if added and len(board.elements) + added > MAX_ELEMENTS:
            raise TooLarge("board_too_large", "La lavagna è piena.")
        message: dict = {}
        if changed:
            board.elements.update({e["id"]: e for e in changed})
            message["elements"] = changed
        if background is not None and background != board.background:
            board.background = message["background"] = background
        if message:
            board.dirty = True
            if board.timer is None:
                board.timer = threading.Timer(SAVE_DELAY, _save_later, (lesson_id,))
                board.timer.daemon = True
                board.timer.start()
            _publish(board, "changes", message, skip=client)
        return len(changed)


def _save_later(lesson_id: int) -> None:
    try:
        flush(lesson_id)
    except Exception:  # noqa: BLE001 - la scena resta in memoria: si ritenta alla prossima modifica
        logging.getLogger(__name__).exception("Lavagna non salvata")


def flush(lesson_id: int) -> None:
    """Scrive su disco le modifiche in sospeso."""
    board = _board(lesson_id)
    with board.lock:
        if board.timer is not None:
            board.timer.cancel()
            board.timer = None
        if not board.dirty:
            return
        from rt.services.lesson_service import LessonNotFound, resolve_lesson_dir
        try:
            lesson_dir = resolve_lesson_dir(lesson_id)  # la lezione può essere stata rinominata nel frattempo
        except LessonNotFound:
            board.dirty = board.loaded = False
            return
        path = lesson_path(lesson_dir, BOARD_FILE)
        with fs.open(path + ".tmp", "w", encoding="utf-8") as stream:
            json.dump({"version": 1, **_snapshot(board)}, stream, ensure_ascii=False, separators=(",", ":"))
        fs.replace(path + ".tmp", path)
        board.path, board.disk_key, board.dirty = path, fs.file_cache_key(path), False


def flush_all() -> None:
    with _boards_lock:
        ids = list(_boards)
    for lesson_id in ids:
        _save_later(lesson_id)


def flush_path(lesson_dir: str) -> None:
    """Prima di un export: le modifiche dell'ultimo secondo entrano nel file."""
    real = os.path.realpath(lesson_dir)
    with _boards_lock:
        ids = [i for i, b in _boards.items() if b.dirty and b.path and os.path.realpath(b.path).startswith(real + os.sep)]
    for lesson_id in ids:
        flush(lesson_id)


# ---- Immagini

def _check_id(file_id: str) -> None:
    if not _ID.match(file_id):
        raise Invalid("board_file_invalid", "Identificativo dell'immagine non valido.")


def _find_file(lesson_dir: str, file_id: str) -> Optional[str]:
    folder = lesson_path(lesson_dir, BOARD_DIR)
    return next((path for ext in MEDIA_TYPES if fs.isfile(path := os.path.join(folder, file_id + ext))), None)


def save_file(lesson_dir: str, file_id: str, content: bytes) -> None:
    """Conserva l'immagine com'è; i formati che i browser non condividono (BMP, ICO, AVIF, TIFF) diventano PNG."""
    from PIL import Image, UnidentifiedImageError
    _check_id(file_id)
    if len(content) > MAX_FILE_BYTES:
        raise TooLarge("image_too_large", "Immagine troppo grande: massimo 10 MB.")
    if _find_file(lesson_dir, file_id):
        return
    if re.match(rb"^(\xef\xbb\xbf)?\s*(<\?xml|<!--|<!DOCTYPE svg|<svg)", content[:200], re.IGNORECASE) and b"<svg" in content:
        extension = ".svg"
    else:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(content)) as image:
                    extension = _FORMATS.get(image.format or "", "")
                    if extension:
                        image.verify()
                    else:
                        out = io.BytesIO()
                        image.convert("RGBA").save(out, "PNG")
                        content, extension = out.getvalue(), ".png"
        except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError,
                Image.DecompressionBombWarning):
            raise Invalid("image_invalid", "Immagine non valida.") from None
    folder = lesson_path(lesson_dir, BOARD_DIR)
    fs.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, file_id + extension)
    with fs.open(path, "wb") as stream:
        stream.write(content)


def read_file(lesson_dir: str, file_id: str) -> Tuple[bytes, str]:
    _check_id(file_id)
    path = _find_file(lesson_dir, file_id)
    if path is None:
        raise NotFound("board_file_not_found", "Immagine della lavagna non trovata.")
    with fs.open(path, "rb") as stream:
        return stream.read(), MEDIA_TYPES[os.path.splitext(path)[1]]


# ---- Canale live: un messaggio per modifica, senza passare dal database

def _publish(board: _Board, event: str, data: dict, skip: str = "") -> None:
    message = (event, data)
    for client, (loop, queue) in list(board.clients.items()):
        if client != skip:
            try:
                loop.call_soon_threadsafe(queue.put_nowait, message)
            except RuntimeError:  # loop chiuso: RT sta uscendo
                board.clients.pop(client, None)


def announce_unit(lesson_id: int, unit_id: str) -> None:
    """Lo Studio ha aperto un'unità: le lavagne aperte altrove aggiornano i media dell'unità."""
    if board := _boards.get(lesson_id):
        _publish(board, "unit", {"unit_id": unit_id})


def subscribe(lesson_id: int, lesson_dir: str, client: str, loop: asyncio.AbstractEventLoop) -> asyncio.Queue:
    """La coda parte dalla scena intera: chi si ricollega non ha buchi."""
    board = _board(lesson_id)
    queue: asyncio.Queue = asyncio.Queue()
    with board.lock:
        _load(board, lesson_dir)
        board.clients[client] = (loop, queue)
        loop.call_soon_threadsafe(queue.put_nowait, ("scene", _snapshot(board)))
        _publish(board, "devices", {"count": len(board.clients)})
    return queue


def unsubscribe(lesson_id: int, client: str, queue: asyncio.Queue) -> None:
    board = _board(lesson_id)
    with board.lock:
        if (entry := board.clients.get(client)) and entry[1] is queue:
            del board.clients[client]
            _publish(board, "devices", {"count": len(board.clients)})
