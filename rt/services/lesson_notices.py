"""Avvisi persistenti sulla singola lezione (es. resa slide fallita), chiudibili dall'utente."""
from __future__ import annotations

import json
import os
from typing import Any, Dict, List, Optional

from rt.core.lesson_paths import lesson_path
from rt.storage import fs

SLIDE_RENDER_NOTICE_ID = "slide_render_failed"
SLIDE_RENDER_NOTICE_MESSAGE = (
    "Non sono riuscito a convertire le slide in immagini: RT ha usato solo il testo. "
    "Controlla Componenti di RT."
)
SLIDE_RENDER_NOTICE_LINK = "/impostazioni/lavorazione#componenti"
SLIDE_RENDER_NOTICE_LINK_LABEL = "Componenti di RT"

NOTICES_FILE = "lesson_notices.json"


def _load(lesson_dir: str) -> List[Dict[str, Any]]:
    path = lesson_path(lesson_dir, NOTICES_FILE)
    if not fs.isfile(path):
        return []
    try:
        with fs.open(path, "r", encoding="utf-8") as stream:
            data = json.load(stream)
        return [item for item in data if isinstance(item, dict) and item.get("id")] if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _save(lesson_dir: str, items: List[Dict[str, Any]]) -> None:
    path = lesson_path(lesson_dir, NOTICES_FILE)
    parent = os.path.dirname(path)
    if parent and not fs.is_db_lesson(lesson_dir):
        fs.makedirs(parent, exist_ok=True)
    tmp = path + ".tmp"
    with fs.open(tmp, "w", encoding="utf-8") as stream:
        json.dump(items, stream, ensure_ascii=False, indent=2)
    fs.replace(tmp, path)


def add_lesson_notice(
    lesson_dir: str,
    notice_id: str,
    message: str,
    *,
    link: Optional[str] = None,
    link_label: Optional[str] = None,
) -> None:
    """Registra o riattiva un avviso sulla lezione."""
    items = [item for item in _load(lesson_dir) if item.get("id") != notice_id]
    items.append({
        "id": notice_id,
        "message": message,
        "link": link,
        "link_label": link_label,
        "dismissed": False,
    })
    _save(lesson_dir, items)


def clear_lesson_notice(lesson_dir: str, notice_id: str) -> None:
    """Rimuove un avviso (es. dopo un nuovo tentativo riuscito)."""
    items = _load(lesson_dir)
    kept = [item for item in items if item.get("id") != notice_id]
    if len(kept) != len(items):
        _save(lesson_dir, kept)


def active_lesson_notices(lesson_dir: str) -> List[Dict[str, Any]]:
    """Avvisi non chiusi dall'utente per la schermata della lezione."""
    return [
        {
            "id": str(item["id"]),
            "message": str(item.get("message") or ""),
            "link": item.get("link"),
            "link_label": item.get("link_label"),
        }
        for item in _load(lesson_dir)
        if not item.get("dismissed") and item.get("message")
    ]


def dismiss_lesson_notice(lesson_dir: str, notice_id: str) -> bool:
    """Chiude l'avviso senza segnare errori sulla lezione."""
    items = _load(lesson_dir)
    changed = False
    for item in items:
        if item.get("id") == notice_id and not item.get("dismissed"):
            item["dismissed"] = True
            changed = True
    if changed:
        _save(lesson_dir, items)
    return changed
