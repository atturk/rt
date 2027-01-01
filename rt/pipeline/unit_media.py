"""
rt.pipeline.unit_media
Immagini messe dall'utente nelle unità senza passare dalle fonti: pagine caricate nel
pannello dei media (pdf:<nome>#<n>, immagini singole) e immagini incollate nell'editor
(editor:<nome>). Stanno in assets/images/placement.json, separate dal testo.

- Come contesto della rielaborazione: il loro testo (o la descrizione) entra nel prompt
  dell'unità in cui stanno, e di tutte le sottounità se stanno sotto il titolo di una macro.
- Dopo una scaletta nuova (numeri o segmenti delle unità cambiati) si ricollocano per
  contenuto, prima della rielaborazione.
- Con «Tutto da capo» possono diventare fonti della lezione (become_sources).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
from contextlib import contextmanager
from typing import Any, Dict, List, Optional

from rt.core.lesson_paths import lesson_path
from rt.storage import fs

LOG = logging.getLogger(__name__)
STATE_FILE = "assets/images/user_media.json"
_TEXT_KEYS = ("slide_title", "ocr_text", "visual_elements", "summary_keywords", "contesto")
_PDF_LABEL = re.compile(r"^pdf:(?P<name>.+)#(?P<page>\d+)$")

_disabled: set = set()
_disabled_lock = threading.Lock()


def _key(lesson_dir: str) -> str:
    return os.path.realpath(lesson_dir)


@contextmanager
def context_scope(lesson_dir: str, enabled: bool):
    """«Usa come contesto» spento: per il job in corso le immagini non entrano nel prompt.
    Le unità si rielaborano in thread paralleli, per questo non si usa una contextvar."""
    if enabled:
        yield
        return
    key = _key(lesson_dir)
    with _disabled_lock:
        _disabled.add(key)
    try:
        yield
    finally:
        with _disabled_lock:
            _disabled.discard(key)


def context_enabled(lesson_dir: str) -> bool:
    with _disabled_lock:
        return _key(lesson_dir) not in _disabled


def is_user_media(description: Optional[Dict[str, Any]]) -> bool:
    """Le pagine delle fonti (material:) e le immagini generate dall'arricchimento non contano."""
    if not description:
        return False
    return not str(description.get("source") or "").startswith("material:")


def description_text(description: Dict[str, Any]) -> str:
    seen, parts = set(), []
    for key in _TEXT_KEYS:
        value = description.get(key)
        if isinstance(value, list):
            value = ", ".join(str(v) for v in value if v)
        value = str(value or "").strip()
        if value and value not in seen:
            seen.add(value)
            parts.append(value)
    return "\n".join(parts)


def user_media(lesson_dir: str) -> Dict[str, Dict[str, List[str]]]:
    """{"units": {id: [hash]}, "macros": {id: [hash]}} delle sole immagini dell'utente."""
    from rt.pipeline.add_images import load_image_descriptions
    from rt.pipeline.image_placement import load_image_placement
    placement = load_image_placement(lesson_dir) or {}
    descriptions = load_image_descriptions(lesson_dir)
    out: Dict[str, Dict[str, List[str]]] = {"units": {}, "macros": {}}
    for kind in ("units", "macros"):
        for section_id, hashes in (placement.get(kind) or {}).items():
            mine = [h for h in hashes if is_user_media(descriptions.get(h))]
            if mine:
                out[kind][section_id] = mine
    return out


def media_context_for_unit(lesson_dir: str, unit_id: str, macro_id: str) -> str:
    """Testo delle immagini dell'utente per una sottounità: prima quelle della macro, poi le sue."""
    if not context_enabled(lesson_dir):
        return ""
    media = user_media(lesson_dir)
    hashes: List[str] = []
    for h in media["macros"].get(str(macro_id), []) + media["units"].get(str(unit_id), []):
        if h not in hashes:
            hashes.append(h)
    if not hashes:
        return ""
    from rt.pipeline.add_images import load_image_descriptions
    descriptions = load_image_descriptions(lesson_dir)
    parts = []
    for h in hashes:
        description = descriptions.get(h) or {}
        text = description_text(description)
        # Le stampe della lavagna hanno solo il testo che hanno accanto: c'è già.
        if not text or str(description.get("source") or "").startswith("lavagna:"):
            continue
        name = description.get("alt_text") or os.path.basename(str(description.get("filename") or h[:12]))
        parts.append(f"[Immagine messa dallo studente in questa parte: {name}]\n{text}")
    return "\n\n".join(parts)


def describe_missing(lesson_dir: str, *, force_mock: bool = False) -> int:
    """Le immagini dell'utente senza testo né descrizione si descrivono prima della rielaborazione."""
    if not context_enabled(lesson_dir):
        return 0
    from rt.core.image_extract import ExtractedImage
    from rt.pipeline.add_images import describe_new_images, load_image_descriptions
    media = user_media(lesson_dir)
    wanted = {h for kind in media.values() for hashes in kind.values() for h in hashes}
    if not wanted:
        return 0
    descriptions = load_image_descriptions(lesson_dir)
    pending = []
    for h in sorted(wanted):
        description = descriptions.get(h) or {}
        if description_text(description):
            continue
        path = os.path.join(lesson_dir, str(description.get("filename") or ""))
        if not description.get("filename") or not fs.isfile(path):
            continue
        with fs.open(path, "rb") as stream:
            data = stream.read()
        pending.append((ExtractedImage(image_bytes=data, source_label=str(description.get("source") or f"asset:{h}")), h))
    if pending:
        describe_new_images(lesson_dir, pending, force_mock=force_mock)
    return len(pending)


# ---------------------------------------------------------------------------
# Scaletta nuova → ricollocazione
# ---------------------------------------------------------------------------

def outline_fingerprint(outline) -> str:
    """Numeri e segmenti delle unità: un titolo cambiato a mano non sposta le immagini."""
    items = [(str(m.id), [(u.id, u.start_segment_id, u.end_segment_id) for u in m.units])
             for m in outline.macro_sections]
    return hashlib.sha256(json.dumps(items).encode()).hexdigest()


def _read_state(lesson_dir: str) -> Dict[str, Any]:
    path = lesson_path(lesson_dir, STATE_FILE)
    if not fs.isfile(path):
        return {}
    try:
        with fs.open(path, "r", encoding="utf-8") as stream:
            data = json.load(stream)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_state(lesson_dir: str, data: Dict[str, Any]) -> None:
    path = lesson_path(lesson_dir, STATE_FILE)
    fs.makedirs(os.path.dirname(path), exist_ok=True)
    with fs.open(path + ".tmp", "w", encoding="utf-8") as stream:
        json.dump(data, stream)
    fs.replace(path + ".tmp", path)


def outline_replaced(lesson_dir: str, previous, new) -> None:
    """Da save_outline: se cambiano numeri o segmenti e ci sono immagini dell'utente,
    la prossima rielaborazione le ricolloca."""
    try:
        if previous is None or outline_fingerprint(previous) == outline_fingerprint(new):
            return
        media = user_media(lesson_dir)
        if not any(media["units"].values()) and not any(media["macros"].values()):
            return
        state = _read_state(lesson_dir)
        state["replace_pending"] = True
        _write_state(lesson_dir, state)
    except Exception:  # noqa: BLE001 - la scaletta si salva comunque
        LOG.exception("Segno di ricollocazione delle immagini non scritto")


def replace_if_needed(lesson_dir: str, outline, *, force_mock: bool = False, ctx=None) -> int:
    """Ricolloca per contenuto le immagini dell'utente sulla scaletta attuale. Ritorna quante."""
    state = _read_state(lesson_dir)
    if not state.get("replace_pending"):
        return 0
    from rt.pipeline.add_images import compute_image_hash, load_image_descriptions, place_uploaded_images
    from rt.core.image_extract import ExtractedImage
    from rt.pipeline.image_placement import load_image_placement, save_image_placement
    from rt.pipeline.material_mapping import append_page_placements
    media = user_media(lesson_dir)
    hashes = []
    for kind in ("macros", "units"):
        for section_hashes in media[kind].values():
            for h in section_hashes:
                if h not in hashes:
                    hashes.append(h)
    moved = 0
    if hashes:
        # Senza testo la collocazione per contenuto non ha appigli: prima la descrizione.
        with context_scope(lesson_dir, True):
            describe_missing(lesson_dir, force_mock=force_mock)
        descriptions = load_image_descriptions(lesson_dir)
        images = []
        for h in hashes:
            description = descriptions.get(h) or {}
            path = os.path.join(lesson_dir, str(description.get("filename") or ""))
            if not description.get("filename") or not fs.isfile(path):
                continue
            with fs.open(path, "rb") as stream:
                data = stream.read()
            if compute_image_hash(data) != h:
                continue
            images.append(ExtractedImage(image_bytes=data, source_label=str(description.get("source") or ""),
                                         text=description_text(description), file_fingerprint=h))
        placed_units, placed_macros = place_uploaded_images(
            lesson_dir, outline, images, force_mock=force_mock, ctx=ctx, by_text=True) if images else ({}, {})
        movable = {img.file_fingerprint for img in images}
        previous = load_image_placement(lesson_dir) or {}
        units = {k: [h for h in v if h not in movable] for k, v in (previous.get("units") or {}).items()}
        macros = {k: [h for h in v if h not in movable] for k, v in (previous.get("macros") or {}).items()}
        for section_id, section_hashes in placed_units.items():
            for h in section_hashes:
                append_page_placements(units, macros, h, [section_id], [])
        for section_id, section_hashes in placed_macros.items():
            for h in section_hashes:
                append_page_placements(units, macros, h, [], [section_id])
        save_image_placement(lesson_dir, macros, previous.get("carousel", False), units=units)
        moved = len(movable)
    state.pop("replace_pending", None)
    _write_state(lesson_dir, state)
    return moved


# ---------------------------------------------------------------------------
# Riepilogo per il frontend e passaggio a fonti
# ---------------------------------------------------------------------------

def _archive_document(name: str, pages: Dict[int, str]) -> Optional[Dict[str, Any]]:
    """L'archivio tiene il PDF caricato nel pannello: lo si ritrova dal nome e dalle pagine."""
    from rt.core.archive import archive_dir, entry_dir, read_json
    try:
        root = archive_dir()
        names = os.listdir(root)
    except OSError:
        return None
    for sha in names:
        if not re.fullmatch(r"[a-f0-9]{64}", sha):
            continue
        meta = read_json(os.path.join(root, sha, "meta.json"))
        if not meta or meta.get("nome") != name or meta.get("eliminato_il"):
            continue
        listed = read_json(os.path.join(entry_dir(sha), "pages.json"), {}) or {}
        files = {int(p.get("numero", 0)): (p.get("immagini") or [None])[0] for p in listed.get("pages") or []}
        for number, image_hash in pages.items():
            image = files.get(number)
            if not image:
                continue
            path = os.path.join(entry_dir(sha), image)
            try:
                with open(path, "rb") as stream:
                    if hashlib.sha256(stream.read()).hexdigest() == image_hash:
                        original = os.path.join(entry_dir(sha), "originale" + str(meta.get("estensione") or ""))
                        if os.path.isfile(original):
                            return {"impronta": sha, "nome": name, "pagine_totali": meta.get("pagine_totali")}
            except OSError:
                continue
    return None


def summary(lesson_dir: str) -> Dict[str, Any]:
    """Cosa mostrano i popup: unità con immagini, documenti e immagini singole dell'arricchimento."""
    from rt.pipeline.add_images import load_image_descriptions
    media = user_media(lesson_dir)
    descriptions = load_image_descriptions(lesson_dir)
    where: Dict[str, List[str]] = {}
    for kind in ("macros", "units"):
        for section_id, hashes in media[kind].items():
            for h in hashes:
                where.setdefault(h, [])
                if section_id not in where[h]:
                    where[h].append(section_id)
    by_doc: Dict[str, Dict[int, str]] = {}
    loose = []
    for h, sections in where.items():
        description = descriptions.get(h) or {}
        match = _PDF_LABEL.match(str(description.get("source") or ""))
        if match:
            by_doc.setdefault(match.group("name"), {})[int(match.group("page"))] = h
        else:
            loose.append({"chiave": h, "nome": description.get("alt_text")
                          or os.path.basename(str(description.get("filename") or h[:12])), "unita": sections})
    documents, orphan_pages = [], []
    for name, pages in sorted(by_doc.items()):
        found = None
        cached = next((descriptions[h].get("archivio") for h in pages.values() if descriptions.get(h, {}).get("archivio")), None)
        if cached:
            from rt.core.archive import find
            meta = find(cached)
            if meta:
                found = {"impronta": meta["impronta"], "nome": meta.get("nome") or name,
                         "pagine_totali": meta.get("pagine_totali")}
        found = found or _archive_document(name, pages)
        if found:
            documents.append({**found, "pagine": [{"pagina": n, "unita": where[h]} for n, h in sorted(pages.items())]})
        else:
            # Archivio svuotato: le pagine entrano come immagini singole.
            for n, h in sorted(pages.items()):
                orphan_pages.append({"chiave": h, "nome": f"{name}, pag. {n}", "unita": where[h]})
    return {
        "unita": {k: len(v) for k, v in media["units"].items()},
        "macro": {k: len(v) for k, v in media["macros"].items()},
        "documenti": documents,
        "immagini": loose + orphan_pages,
    }


def become_sources(lesson_dir: str, items: List[Dict[str, Any]]) -> List[str]:
    """«Usa come fonti»: documenti (impronta d'archivio) e immagini singole (impronta dell'immagine)
    diventano fonti; le loro copie lasciano il posizionamento, come se l'utente le avesse tolte
    dal pannello e aggiunte alle fonti. Ritorna gli id delle fonti aggiunte."""
    from rt.core.archive import find, original_path
    from rt.core.sources import add_source
    from rt.pipeline.add_images import load_image_descriptions
    from rt.pipeline.image_placement import load_image_placement, save_image_placement
    info = summary(lesson_dir)
    documents = {d["impronta"]: d for d in info["documenti"]}
    images = {i["chiave"]: i for i in info["immagini"]}
    descriptions = load_image_descriptions(lesson_dir)
    added, removed = [], set()
    for item in items:
        key = str(item.get("chiave") or "")
        options = {k: item.get(k) for k in ("pagine", "estrai", "uso", "affidabilita", "nota") if item.get(k) is not None}
        if key in documents:
            meta = find(key)
            source = add_source(lesson_dir, "materiale", meta["nome"], None, source_path=original_path(key), **options)
            added.append(source.id)
            name = meta["nome"]
            for h, description in descriptions.items():
                match = _PDF_LABEL.match(str(description.get("source") or ""))
                if match and match.group("name") == name:
                    removed.add(h)
        elif key in images:
            description = descriptions.get(key) or {}
            path = os.path.join(lesson_dir, str(description.get("filename") or ""))
            if not fs.isfile(path):
                continue
            with fs.open(path, "rb") as stream:
                data = stream.read()
            filename = _image_filename(images[key]["nome"], path)
            options.pop("pagine", None)
            source = add_source(lesson_dir, "materiale", filename, data, **options)
            added.append(source.id)
            removed.add(key)
    if removed:
        previous = load_image_placement(lesson_dir) or {}
        units = {k: [h for h in v if h not in removed] for k, v in (previous.get("units") or {}).items()}
        macros = {k: [h for h in v if h not in removed] for k, v in (previous.get("macros") or {}).items()}
        save_image_placement(lesson_dir, macros, previous.get("carousel", False), units=units)
    return added


def _image_filename(name: str, path: str) -> str:
    ext = os.path.splitext(path)[1] or ".png"
    base = re.sub(r"[\\/:*?\"<>|]+", " ", str(name or "")).strip() or "immagine"
    base = os.path.splitext(base)[0] if os.path.splitext(base)[1].lower() == ext.lower() else base
    return f"{base[:80]}{ext}"

