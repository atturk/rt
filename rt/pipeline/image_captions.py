"""
rt.pipeline.image_captions
Didascalie (testo alternativo) scritte dall'utente per le immagini della lezione.

Nel Markdown l'alt è '<didascalia> — <riferimento>': la didascalia si legge sotto l'immagine nel
PDF e nel visore, il riferimento è il file con la pagina. Quelle scritte a mano stanno in
assets/images/captions.json ({hash: testo}) e non in descriptions.json, che la descrizione e il
caricamento riscrivono: così restano, e togliendole torna quella automatica. Il file è un input
facoltativo del build (rt.core.idempotency.IMAGE_CAPTIONS_FILE).
"""
import json
import os
import re
from typing import Any, Dict, Optional

from rt.core.captions import ALT_SEPARATOR, clean_caption, page_alt
from rt.core.idempotency import IMAGE_CAPTIONS_FILE
from rt.core.lesson_lock import lesson_locked
from rt.core.lesson_paths import lesson_path
from rt.storage import fs

_PAGE_REF = re.compile(r",\s*pagina\s+\d+$", re.IGNORECASE)


def load_image_captions(lesson_dir: str) -> Dict[str, str]:
    path = lesson_path(lesson_dir, IMAGE_CAPTIONS_FILE)
    if not fs.isfile(path):
        return {}
    try:
        with fs.open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return {str(k): v for k, v in data.items() if isinstance(v, str) and v} if isinstance(data, dict) else {}


@lesson_locked
def save_image_caption(lesson_dir: str, image_hash: str, caption: Optional[str]) -> bool:
    """Scrive la didascalia dell'immagine; vuota la toglie. True se è cambiata."""
    captions = load_image_captions(lesson_dir)
    text = clean_caption(caption)
    if captions.get(image_hash) == text:
        return False
    if text:
        captions[image_hash] = text
    else:
        captions.pop(image_hash)
    path = lesson_path(lesson_dir, IMAGE_CAPTIONS_FILE)
    if not captions:
        fs.remove(path)
        return True
    fs.makedirs(os.path.dirname(path), exist_ok=True)
    with fs.open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(captions, f, ensure_ascii=False, indent=2, sort_keys=True)
    fs.replace(path + ".tmp", path)
    return True


def _reference(lesson_dir: str, description: Dict[str, Any]) -> str:
    """Da dove viene l'immagine, come nell'alt automatico: 'Lezione.pdf, pagina 3', 'foto.jpg'."""
    kind, _, target = str(description.get("source") or "").partition(":")
    if kind == "pdf" and "#" in target:
        name, page = target.rsplit("#", 1)
        return page_alt(name, int(page)) if page.isdigit() else os.path.basename(name)
    if kind in ("pdf", "folder", "editor") and target:
        return os.path.basename(target)
    if kind == "lavagna":
        return "Lavagna"
    if kind in ("web", "websearch"):
        return "Dal web"
    if kind == "material" and target.count(":") == 1:
        from rt.core.archive import file_type
        from rt.core.sources import load_sources
        source_id, page = target.split(":")
        source = next((s for s in load_sources(lesson_dir, readonly=True) if source_id in (s.id, s.impronta)), None)
        if source and page.isdigit():
            return page_alt(source.file, int(page), single_page=file_type(source.file) == "immagine")
    # Pagine d'archivio e fonti tolte: il file lo nomina solo l'alt automatico.
    alt = str(description.get("alt_text") or "")
    if ALT_SEPARATOR in alt:
        return alt.rsplit(ALT_SEPARATOR, 1)[1]
    return alt if _PAGE_REF.search(alt) else "Immagine"


def automatic_caption(lesson_dir: str, description: Dict[str, Any]) -> str:
    """La didascalia che l'immagine ha senza l'intervento dell'utente; vuota se ha solo il riferimento."""
    title = clean_caption(description.get("slide_title"))
    if title:
        return title
    alt = str(description.get("alt_text") or "")
    if ALT_SEPARATOR in alt:
        alt = alt.rsplit(ALT_SEPARATOR, 1)[0]
    elif _PAGE_REF.search(alt) or alt == _reference(lesson_dir, description):
        return ""
    return clean_caption(alt) or ""


def with_caption(lesson_dir: str, description: Dict[str, Any], caption: Optional[str]) -> Dict[str, Any]:
    """La descrizione con l'alt scritto dall'utente ('caption' la segna); invariata se non ce n'è uno."""
    if not caption:
        return description
    reference = re.sub(r"[\[\]\\\r\n]", " ", _reference(lesson_dir, description)).strip()
    return {**description, "alt_text": f"{caption}{ALT_SEPARATOR}{reference}", "caption": caption}


def with_captions(lesson_dir: str, descriptions: Dict[str, Any]) -> Dict[str, Any]:
    """Tutte le descrizioni con gli alt scritti dall'utente. Solo per leggere: non va salvato."""
    captions = load_image_captions(lesson_dir)
    if not captions:
        return descriptions
    return {h: with_caption(lesson_dir, d, captions.get(h)) for h, d in descriptions.items()}
