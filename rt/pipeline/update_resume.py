"""Ripresa di un aggiornamento fonti (Estendi/Ricostruisci) fallito a metà.

Un aggiornamento che fallisce rimette la lezione com'era (abort_update). Il lavoro già pagato,
cioè la nuova scaletta e le unità già rielaborate, resta però da parte in history/: «Riprendi»
lo rimette al suo posto e rifà solo le unità mancanti, senza rileggere le fonti né rifare la
scaletta. Vale solo per la lezione e le fonti di quel momento: se cambiano (fonte aggiunta,
tolta, riordinata, Annulla, Versioni) il lavoro messo da parte non vale più e si cancella.
"""
import hashlib
import json
import logging
import os
from datetime import datetime, timezone

from rt.core.lesson_paths import lesson_path
from rt.storage import fs

LOG = logging.getLogger(__name__)

STAMP = "ripresa-aggiornamento"
META = "ripresa.json"
# Ciò che definisce la lezione di partenza: se uno di questi cambia, il lavoro non si riprende.
_BASE_FILES = ("sources.json", "outline.json", "draft.json")


def _folder(lesson_dir):
    return os.path.join(lesson_dir, "history", STAMP)


def base_fingerprint(lesson_dir):
    digest = hashlib.sha256()
    for name in _BASE_FILES:
        path = lesson_path(lesson_dir, name)
        digest.update(name.encode())
        if fs.isfile(path):
            with fs.open(path, "rb") as stream:
                digest.update(stream.read())
        else:
            digest.update(b"\0missing")
    return digest.hexdigest()


def _units(lesson_dir):
    """(unità della scaletta, unità già nel draft) della lezione così com'è su disco."""
    from rt.pipeline.outline import load_outline
    from rt.pipeline.rewrite import load_draft
    outline = load_outline(lesson_dir)
    ids = [u.id for m in outline.macro_sections for u in m.units]
    done = set()
    if fs.isfile(lesson_path(lesson_dir, "draft.json")):
        done = {u.unit_id for u in load_draft(lesson_dir).units if u.content.strip()}
    return ids, [uid for uid in ids if uid in done]


def save_progress(lesson_dir, *, mode, reingest, with_review, selected):
    """Prima del ripristino: copia il lavoro dell'aggiornamento fallito. Torna il riepilogo
    o None se non c'è nulla che valga la pena riprendere."""
    from rt.core.update_history import _capture
    try:
        ids, done = _units(lesson_dir)
    except Exception as exc:
        LOG.warning("Ripresa aggiornamento: scaletta o testo non leggibili, niente da mettere da parte (%s)", exc)
        return None
    # Il conteggio è sulle sole unità da scrivere in questo aggiornamento: con Estendi le
    # unità vecchie non contano («1 di 5», non «41 di 45»).
    todo = [uid for uid in ids if uid in set(selected)] if selected else ids
    done = [uid for uid in done if uid in set(todo)]
    ids = todo
    discard(lesson_dir)
    snapshot = _capture(lesson_dir, STAMP)
    meta = {"mode": mode, "reingest": bool(reingest), "with_review": bool(with_review),
            "selected": list(selected), "done": len(done), "total": len(ids),
            "snapshot": snapshot, "il": datetime.now(timezone.utc).isoformat()}
    _write_meta(lesson_dir, meta)
    return meta


def seal(lesson_dir, meta):
    """Dopo il ripristino: lega il lavoro alla lezione tornata com'era."""
    meta = {**meta, "base": base_fingerprint(lesson_dir)}
    _write_meta(lesson_dir, meta)
    return meta


def _write_meta(lesson_dir, meta):
    path = os.path.join(_folder(lesson_dir), META)
    fs.makedirs(os.path.dirname(path), exist_ok=True)
    with fs.open(path + ".tmp", "w", encoding="utf-8") as stream:
        json.dump(meta, stream, ensure_ascii=False, indent=2)
    fs.replace(path + ".tmp", path)


def load(lesson_dir):
    """Il lavoro messo da parte, se vale ancora per questa lezione; altrimenti None."""
    path = os.path.join(_folder(lesson_dir), META)
    if not fs.isfile(path):
        return None
    try:
        with fs.open(path, encoding="utf-8") as stream:
            meta = json.load(stream)
    except (OSError, ValueError):
        return None
    if not meta.get("base") or meta["base"] != base_fingerprint(lesson_dir):
        return None
    return meta


def summary(lesson_dir):
    """Per la vista delle fonti: modalità e unità già fatte, o None."""
    meta = load(lesson_dir)
    if meta is None:
        return None
    return {"modo": meta["mode"], "unita_fatte": meta["done"], "unita_totali": meta["total"],
            "il": meta.get("il")}


def discard(lesson_dir):
    folder = _folder(lesson_dir)
    if fs.isdir(folder):
        fs.rmtree(folder, ignore_errors=True)


def restore_progress(lesson_dir, meta):
    """Rimette nella lezione il lavoro messo da parte; torna le unità ancora da fare."""
    from rt.core.update_history import _restore_snapshot
    _restore_snapshot(lesson_dir, meta["snapshot"])
    ids, done = _units(lesson_dir)
    return [uid for uid in ids if uid not in set(done)]
