"""Stampe della lavagna: immagini ferme lasciate nel testo dell'unità, in stampe.json.

Nella lezione e nel PDF la stampa è un normale media dell'unità: sta in assets/images e in
placement.json, e da lì si sa anche in quale unità si trova. stampe.json aggiunge quello che serve
allo Studio: il punto del testo, il lato, la larghezza, la versione scura, il riquadro di lavagna
inquadrato e una copia modificabile dei disegni, perché la lavagna dimentica quelli eliminati.
"""
import io
import json
import os
import uuid
from contextlib import contextmanager
from typing import Any, Dict, List, Optional

from PIL import Image, UnidentifiedImageError
from PIL.PngImagePlugin import PngInfo

from rt.core.lesson_paths import lesson_path
from rt.core.process_lock import LessonBusy, lesson_work_lock
from rt.db.session import session_scope
from rt.pipeline.add_images import (compute_image_hash, get_images_dir, load_image_descriptions,
                                    save_image_descriptions, save_raw_image)
from rt.pipeline.image_captions import load_image_captions, save_image_caption
from rt.pipeline.image_placement import load_image_placement, save_image_placement
from rt.services import board_service
from rt.services.editor_media_service import MAX_IMAGE_BYTES, _guard, _strip_placement
from rt.services.errors import Conflict, Invalid, NotFound, TooLarge
from rt.services.lesson_service import _require_db
from rt.storage import fs

STAMP_FILE = "stampe.json"
ALT = "Stampa della lavagna"
MAX_SIDE = 4096
SOURCE = "lavagna:"  # in descriptions.json: lavagna:<id della stampa>


def load(lesson_dir: str) -> Dict[str, dict]:
    path = lesson_path(lesson_dir, STAMP_FILE)
    if not fs.isfile(path):
        return {}
    try:
        with fs.open(path, encoding="utf-8") as stream:
            rows = json.load(stream).get("stamps") or []
    except (ValueError, AttributeError):
        # Mai scrivere sopra un file che non si riesce a leggere.
        raise Invalid("stamps_unreadable", "Il file delle stampe è danneggiato: non lo sovrascrivo.") from None
    return {row["id"]: row for row in rows if isinstance(row, dict) and row.get("id") and row.get("hash")}


def _save(lesson_dir: str, stamps: Dict[str, dict], known: Dict[str, Any]) -> None:
    """Le stampe la cui immagine è stata eliminata dai media della lezione non si conservano."""
    path = lesson_path(lesson_dir, STAMP_FILE)
    with fs.open(path + ".tmp", "w", encoding="utf-8") as stream:
        json.dump({"version": 1, "stamps": [s for s in stamps.values() if s["hash"] in known]}, stream,
                  ensure_ascii=False, separators=(",", ":"))
    fs.replace(path + ".tmp", path)


def _view(stamp: dict, unit_id: str, name: str) -> dict:
    return {**{k: v for k, v in stamp.items() if k not in ("elements", "hash")}, "unit_id": unit_id, "image": name}


def by_unit(lesson_dir: str) -> Dict[str, List[dict]]:
    """Le stampe ancora in un'unità, nell'ordine in cui sono state lasciate."""
    try:
        stamps = load(lesson_dir)
    except Invalid:
        return {}
    if not stamps:
        return {}
    descriptions = load_image_descriptions(lesson_dir)
    where = {h: unit for unit, hashes in ((load_image_placement(lesson_dir) or {}).get("units") or {}).items() for h in hashes}
    out: Dict[str, List[dict]] = {}
    for stamp in stamps.values():
        unit, description = where.get(stamp["hash"]), descriptions.get(stamp["hash"])
        if unit and description:
            out.setdefault(unit, []).append(_view(stamp, unit, os.path.basename(description["filename"])))
    return out


def read(lesson_dir: str, stamp_id: str) -> dict:
    stamp = load(lesson_dir).get(stamp_id)
    if stamp is None:
        raise NotFound("stamp_not_found", "Stampa non trovata.")
    return {"elements": stamp["elements"]}


def _picture(content: bytes, stamp_id: str) -> bytes:
    """PNG o JPEG con il nome della stampa dentro: due stampe uguali restano due immagini diverse.
    Il JPEG non si ricomprime: il nome entra come commento."""
    if len(content) > MAX_IMAGE_BYTES:
        raise TooLarge("image_too_large", "Immagine troppo grande: massimo 10 MB.")
    try:
        with Image.open(io.BytesIO(content)) as image:
            if image.format not in ("PNG", "JPEG") or max(image.size) > MAX_SIDE:
                raise Invalid("image_invalid", "Immagine non valida.")
            if image.format == "JPEG":
                image.load()
                note = f"rt-stampa {stamp_id}".encode("ascii")
                return content[:2] + b"\xff\xfe" + (len(note) + 2).to_bytes(2, "big") + note + content[2:]
            info, out = PngInfo(), io.BytesIO()
            info.add_text("rt-stampa", stamp_id)
            image.save(out, "PNG", pnginfo=info)
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise Invalid("image_invalid", "Immagine non valida.") from None
    return out.getvalue()


@contextmanager
def _editing(lesson_id: int, lesson_dir: str):
    try:
        with lesson_work_lock(lesson_dir):
            with session_scope(_require_db()) as session:
                _guard(session, lesson_id, lesson_dir, None, document=True)
            yield
    except LessonBusy:
        raise Conflict("lesson_busy", "La lezione è in lavorazione.") from None


def _remove_image(lesson_dir: str, descriptions: Dict[str, Any], image_hash: str) -> None:
    description = descriptions.pop(image_hash, None)
    save_image_descriptions(lesson_dir, descriptions)
    path = os.path.join(get_images_dir(lesson_dir), os.path.basename(str((description or {}).get("filename") or "")))
    if description and fs.isfile(path):
        fs.remove(path)


def save(lesson_id: int, lesson_dir: str, data: dict, light: bytes, dark: bytes, stamp_id: Optional[str] = None) -> dict:
    """Lascia una stampa nel testo, o con stamp_id sostituisce quella che c'è."""
    if not all(board_service._valid_element(e) for e in data["elements"]):
        raise Invalid("board_element_invalid", "Elementi della lavagna non validi.")
    new_id = stamp_id or uuid.uuid4().hex[:16]
    light = _picture(light, f"{new_id}:{uuid.uuid4().hex}")
    dark = _picture(dark, new_id)
    image_hash = compute_image_hash(light)
    with _editing(lesson_id, lesson_dir):
        from rt.pipeline.outline import load_outline
        try:
            units = {u.id for m in load_outline(lesson_dir).macro_sections for u in m.units}
        except FileNotFoundError:
            units = set()
        if data["unit_id"] not in units:
            raise NotFound("unit_not_found", "Unità non trovata.")
        stamps = load(lesson_dir)
        previous = stamps.get(stamp_id) if stamp_id else None
        if stamp_id and previous is None:
            raise NotFound("stamp_not_found", "Stampa non trovata.")
        descriptions = load_image_descriptions(lesson_dir)
        relative = save_raw_image(lesson_dir, light, image_hash)
        # Il testo accanto serve a ritrovare l'unità se la scaletta cambia: niente descrizione a pagamento.
        descriptions[image_hash] = {"filename": relative, "source": f"{SOURCE}{new_id}", "slide_title": "", "ocr_text": "",
                                    "visual_elements": [], "summary_keywords": [], "alt_text": ALT,
                                    "contesto": (data["before"] + data["after"]).strip() or ALT}
        save_image_descriptions(lesson_dir, descriptions)
        dark_id = f"stampa-{uuid.uuid4().hex}"
        board_service.save_file(lesson_dir, dark_id, dark)
        stamp = {**data, "id": new_id, "hash": image_hash, "dark": dark_id}
        stamps[new_id] = stamp
        _save(lesson_dir, stamps, descriptions)
        if previous:
            _strip_placement(lesson_dir, {previous["hash"]}, replacement=image_hash)
        placement = load_image_placement(lesson_dir) or {"macros": {}, "units": {}, "carousel": False}
        if not any(image_hash in hashes for hashes in placement["units"].values()):
            placement["units"].setdefault(data["unit_id"], []).append(image_hash)
            save_image_placement(lesson_dir, placement["macros"], placement["carousel"], units=placement["units"])
        if previous:
            # La didascalia scritta dall'utente segue la stampa, che ora è un'altra immagine.
            caption = load_image_captions(lesson_dir).get(previous["hash"])
            if caption:
                save_image_caption(lesson_dir, image_hash, caption)
                save_image_caption(lesson_dir, previous["hash"], None)
            _remove_image(lesson_dir, descriptions, previous["hash"])
    return _view(stamp, data["unit_id"], os.path.basename(relative))


def delete(lesson_id: int, lesson_dir: str, stamp_id: str) -> None:
    with _editing(lesson_id, lesson_dir):
        stamps = load(lesson_dir)
        stamp = stamps.pop(stamp_id, None)
        if stamp is None:
            raise NotFound("stamp_not_found", "Stampa non trovata.")
        descriptions = load_image_descriptions(lesson_dir)
        _strip_placement(lesson_dir, {stamp["hash"]})
        _remove_image(lesson_dir, descriptions, stamp["hash"])
        _save(lesson_dir, stamps, descriptions)


def used_files(lesson_dir: str) -> Optional[set]:
    """File della cartella lavagna/ che servono alle stampe; None se non si sa."""
    try:
        stamps = load(lesson_dir).values()
    except Invalid:
        return None
    return {s.get("dark") for s in stamps} | {e.get("fileId") for s in stamps for e in s["elements"]}
