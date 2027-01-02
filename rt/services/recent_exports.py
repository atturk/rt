"""Esportazioni già pronte, da ritrovare per 24 ore se il popup «Salva / Condividi» si chiude.

Ogni esportazione sta in una cartella di exports_root() con una scheda nascosta: quelle di gruppo le
crea il job, quelle di una lezione sola le deposita qui la rotta di esportazione."""
import json
import logging
import os
import re
import shutil
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Union

from rt.services.api_jobs import exports_root, sweep_stale_exports

MAX_SINGLE_EXPORTS = 5
_CARD = ".rt-export.json"
_ID = re.compile(r"[A-Za-z0-9_-]+")
logger = logging.getLogger(__name__)


def export_dir(export_id: str) -> Optional[str]:
    """Cartella dell'esportazione, o None se l'id non è valido o la cartella non c'è più."""
    if not _ID.fullmatch(export_id):
        return None
    path = os.path.join(exports_root(), export_id)
    return path if os.path.isdir(path) else None


def write_card(job_dir: str, **data: Any) -> None:
    card = {**data, "created_at": datetime.now(timezone.utc).isoformat()}
    with open(os.path.join(job_dir, _CARD), "w", encoding="utf-8") as f:
        json.dump(card, f, ensure_ascii=False)


def _read_card(job_dir: str) -> Optional[Dict[str, Any]]:
    try:
        with open(os.path.join(job_dir, _CARD), "r", encoding="utf-8") as f:
            card = json.load(f)
    except (OSError, ValueError):
        return None
    return card if isinstance(card, dict) else None


def recent_exports() -> List[Dict[str, Any]]:
    """Le esportazioni ancora disponibili, dalla più recente."""
    sweep_stale_exports()
    root = exports_root()
    out = []
    for name in os.listdir(root) if os.path.isdir(root) else []:
        job_dir = os.path.join(root, name)
        card = _read_card(job_dir)
        if card is None:
            continue
        try:
            sizes = [os.path.getsize(os.path.join(job_dir, f)) for f in card["files"]]
        except OSError:  # tolta nel frattempo
            continue
        out.append({"id": name, "lesson_id": card.get("lesson_id"), "format": card["format"],
                    "name": card["name"], "files": len(sizes), "skipped": card.get("skipped") or 0,
                    "size": sum(sizes),
                    "created_at": card["created_at"]})
    return sorted(out, key=lambda item: item["created_at"], reverse=True)


def keep_export(source: Union[str, bytes], filename: str, *, lesson_id: int, fmt: str) -> Optional[str]:
    """Conserva il file di una lezione (contenuto, o percorso temporaneo da spostare) e ne restituisce l'id.
    Prende il posto della precedente esportazione uguale; restano le ultime MAX_SINGLE_EXPORTS.
    None se non si riesce (es. disco pieno): l'esportazione in corso prosegue lo stesso."""
    job_dir = ""
    try:
        export_id = f"lezione-{uuid.uuid4().hex}"
        job_dir = os.path.join(exports_root(), export_id)
        os.makedirs(job_dir, mode=0o700)
        target = os.path.join(job_dir, os.path.basename(filename))
        # La scheda prima del file: se lo spostamento riesce, non c'è più niente che possa fallire.
        write_card(job_dir, lesson_id=lesson_id, format=fmt, name=os.path.basename(filename),
                   files=[os.path.basename(filename)])
        if isinstance(source, bytes):
            with open(target, "wb") as f:
                f.write(source)
        else:
            shutil.move(source, target)
    except OSError as exc:
        logger.warning("Esportazione non conservata: %s", exc)
        if job_dir:
            shutil.rmtree(job_dir, ignore_errors=True)
        return None
    singles = [e for e in recent_exports() if e["lesson_id"] is not None and e["id"] != export_id]
    same = [e for e in singles if e["lesson_id"] == lesson_id and e["format"] == fmt]
    others = [e for e in singles if e not in same]
    for old in same + others[MAX_SINGLE_EXPORTS - 1:]:
        shutil.rmtree(os.path.join(exports_root(), old["id"]), ignore_errors=True)
    return export_id


def kept_file(export_id: str) -> Optional[str]:
    """Percorso del file di un'esportazione di una lezione sola."""
    job_dir = export_dir(export_id)
    card = _read_card(job_dir) if job_dir else None
    if not job_dir or not card or card.get("lesson_id") is None:
        return None
    path = os.path.join(job_dir, os.path.basename(str(card.get("name") or "")))
    return path if os.path.isfile(path) else None
