"""
rt.services.recommended_models
Carica, valida e aggiorna in background l'elenco dei modelli consigliati per fase.
"""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import tempfile
import threading
import time
from typing import Any

import requests
import yaml

from rt.core import paths

LOG = logging.getLogger(__name__)

REMOTE_URL = "https://raw.githubusercontent.com/atturk/rt/main/rt/assets/modelli-consigliati.yaml"
SUPPORTED_VERSION = 1
REFRESH_INTERVAL_SECONDS = 24 * 60 * 60
REQUEST_TIMEOUT_SECONDS = 4.0
MAX_BYTES = 64 * 1024
OFFLINE_ENV = "RT_RECOMMENDED_MODELS_OFFLINE"

KNOWN_SECTIONS: tuple[str, ...] = (
    "generico",
    "descrizione_immagini",
    "generazione_immagini",
    "decisionale",
)

PHASE_SECTIONS: dict[str, str] = {
    "image_description": "descrizione_immagini",
    "enrichment_image": "generazione_immagini",
    "classifier": "decisionale",
}

DEFAULT_DECISION_MODEL = "typesafe/jev-1.13"

CACHE_FILENAME = "modelli-consigliati.yaml"
META_FILENAME = "modelli-consigliati.meta.json"

_LOCK = threading.Lock()
_MEM_CACHE: dict[str, dict[str, list[str]]] = {}
_REFRESHING = False


def bundled_path() -> Path:
    import rt
    return Path(rt.__file__).resolve().parent / "assets" / "modelli-consigliati.yaml"


def _cache_dir() -> Path:
    return Path(paths.data_dir()) / "cache"


def cache_path() -> Path:
    return _cache_dir() / CACHE_FILENAME


def meta_path() -> Path:
    return _cache_dir() / META_FILENAME


def _is_offline() -> bool:
    return (
        os.environ.get(OFFLINE_ENV, "").strip() == "1"
        or os.environ.get("RT_API_MOCK", "").strip() == "1"
    )


def _atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _read_meta(path: Path) -> dict[str, Any]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_meta(path: Path, meta: dict[str, Any]) -> None:
    try:
        _atomic_write_text(path, json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
    except OSError as exc:
        LOG.warning("Impossibile salvare i metadati dei modelli consigliati: %s", exc)


def _clean_list(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    result: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        cleaned = item.strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        result.append(cleaned)
    return result


def _load_bundled() -> dict[str, list[str]]:
    empty = {section: [] for section in KNOWN_SECTIONS}
    path = bundled_path()
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        LOG.warning("File modelli consigliati incluso non leggibile: %s", exc)
        return empty
    parsed = parse_recommended(text, defaults=empty)
    if parsed is None:
        LOG.warning("File modelli consigliati incluso non valido.")
        return empty
    return parsed


def parse_recommended(
    text: str,
    *,
    defaults: dict[str, list[str]] | None = None,
) -> dict[str, list[str]] | None:
    """Analizza in modo tollerante il YAML dei modelli consigliati.

    Restituisce None solo se il documento non è YAML valido, non è un dizionario
    o ha una versione non supportata.
    """
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError:
        return None
    if not isinstance(data, dict):
        return None
    version = data.get("versione")
    if isinstance(version, bool) or version != SUPPORTED_VERSION:
        return None

    fallback = defaults if defaults is not None else _load_bundled()
    parsed: dict[str, list[str]] = {}
    for section in KNOWN_SECTIONS:
        if section not in data or not isinstance(data.get(section), list):
            parsed[section] = list(fallback.get(section, []))
        else:
            parsed[section] = _clean_list(data.get(section))
    return parsed


def _clone(data: dict[str, list[str]]) -> dict[str, list[str]]:
    return {section: list(data.get(section, [])) for section in KNOWN_SECTIONS}


def clear_cache() -> None:
    """Svuota la cache in memoria dei modelli consigliati."""
    with _LOCK:
        _MEM_CACHE.clear()


def load_recommended() -> dict[str, list[str]]:
    """Restituisce le sezioni dei modelli consigliati (cache remota se valida, altrimenti inclusa)."""
    cpath = cache_path()
    key = str(cpath)
    with _LOCK:
        cached = _MEM_CACHE.get(key)
        if cached is not None:
            return _clone(cached)

    bundled = _load_bundled()
    chosen = bundled
    if cpath.is_file():
        try:
            size = cpath.stat().st_size
            if size > MAX_BYTES:
                LOG.warning("Cache modelli consigliati oltre il limite di %d byte; uso copia inclusa.", MAX_BYTES)
            else:
                cache_defaults = {**bundled, "decisionale": []}
                parsed = parse_recommended(cpath.read_text(encoding="utf-8"), defaults=cache_defaults)
                if parsed is not None:
                    chosen = parsed
                else:
                    LOG.warning("Cache modelli consigliati non valida; uso copia inclusa.")
        except (OSError, UnicodeDecodeError) as exc:
            LOG.warning("Impossibile leggere la cache dei modelli consigliati: %s", exc)

    with _LOCK:
        _MEM_CACHE[key] = _clone(chosen)
    return _clone(chosen)


def recommended_for_phase(phase: str | None) -> list[str]:
    """Elenco dei modelli consigliati nell'ordine definito per la fase richiesta."""
    section = PHASE_SECTIONS.get(phase, "generico") if phase else "generico"
    return load_recommended().get(section, [])


def match_rank(provider: str, model_id: str, recommended_ids: list[str]) -> int | None:
    """Posizione del modello nella lista consigliata, oppure None.

    Per OpenRouter il confronto è esatto sull'ID; per i provider diretti rimuove
    l'eventuale `~` iniziale e il prefisso `<provider>/` prima del confronto.
    """
    clean_model = (model_id or "").strip()
    if not clean_model:
        return None
    prov = (provider or "").strip().lower()
    prefix = f"{prov}/" if prov else ""

    for idx, raw_rec in enumerate(recommended_ids):
        rec = (raw_rec or "").strip()
        if not rec:
            continue
        if prov == "openrouter":
            if clean_model == rec:
                return idx
            continue
        rec_no_tilde = rec.lstrip("~")
        if clean_model == rec or clean_model == rec_no_tilde:
            return idx
        if prefix and rec_no_tilde.lower().startswith(prefix):
            short = rec_no_tilde[len(prefix):]
            if clean_model == short:
                return idx
    return None


def _is_stale(meta: dict[str, Any], now: float) -> bool:
    last = meta.get("last_attempt")
    if not isinstance(last, (int, float)):
        return True
    return (now - float(last)) >= REFRESH_INTERVAL_SECONDS


def refresh_remote() -> bool:
    """Scarica la copia aggiornata da GitHub rispettando limite 24 h, timeout 4 s e 64 KB."""
    if _is_offline():
        return False

    cpath = cache_path()
    mpath = meta_path()
    now = time.time()
    meta = _read_meta(mpath)
    if not _is_stale(meta, now):
        return False

    updated_meta = dict(meta)
    updated_meta["last_attempt"] = now

    headers: dict[str, str] = {"User-Agent": "RT-recommended-models"}
    if cpath.is_file():
        if isinstance(meta.get("etag"), str) and meta["etag"]:
            headers["If-None-Match"] = meta["etag"]
        if isinstance(meta.get("last_modified"), str) and meta["last_modified"]:
            headers["If-Modified-Since"] = meta["last_modified"]

    try:
        with requests.get(
            REMOTE_URL,
            headers=headers,
            timeout=REQUEST_TIMEOUT_SECONDS,
            stream=True,
        ) as resp:
            status = int(getattr(resp, "status_code", 0) or 0)
            if status == 304:
                _write_meta(mpath, updated_meta)
                return True
            if status >= 400:
                LOG.warning("Aggiornamento modelli consigliati non riuscito (HTTP %s).", status)
                _write_meta(mpath, updated_meta)
                return False

            raw_length = (getattr(resp, "headers", None) or {}).get("Content-Length")
            if raw_length is not None:
                try:
                    if int(raw_length) > MAX_BYTES:
                        LOG.warning("Aggiornamento modelli consigliati scartato: supera %d byte.", MAX_BYTES)
                        _write_meta(mpath, updated_meta)
                        return False
                except ValueError:
                    pass

            chunks: list[bytes] = []
            total = 0
            for chunk in resp.iter_content(chunk_size=8192):
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_BYTES:
                    LOG.warning("Aggiornamento modelli consigliati scartato: supera %d byte.", MAX_BYTES)
                    _write_meta(mpath, updated_meta)
                    return False
                chunks.append(chunk)

            text = b"".join(chunks).decode("utf-8")
            parsed = parse_recommended(text)
            if parsed is None:
                LOG.warning("Aggiornamento modelli consigliati scartato: YAML non valido o versione non supportata.")
                _write_meta(mpath, updated_meta)
                return False

            _atomic_write_text(cpath, text)
            resp_headers = getattr(resp, "headers", None) or {}
            etag = resp_headers.get("ETag")
            last_mod = resp_headers.get("Last-Modified")
            if isinstance(etag, str) and etag:
                updated_meta["etag"] = etag
            if isinstance(last_mod, str) and last_mod:
                updated_meta["last_modified"] = last_mod
            _write_meta(mpath, updated_meta)

            with _LOCK:
                _MEM_CACHE[str(cpath)] = _clone(parsed)
            return True
    except (requests.RequestException, OSError, UnicodeDecodeError) as exc:
        LOG.warning("Impossibile aggiornare i modelli consigliati: %s", exc)
        _write_meta(mpath, updated_meta)
        return False


def _refresh_worker() -> None:
    global _REFRESHING
    try:
        refresh_remote()
    finally:
        with _LOCK:
            _REFRESHING = False


def maybe_refresh_in_background() -> bool:
    """Avvia il download in background se non offline e la cache è più vecchia di 24 h."""
    global _REFRESHING
    if _is_offline():
        return False
    meta = _read_meta(meta_path())
    if not _is_stale(meta, time.time()):
        return False
    with _LOCK:
        if _REFRESHING:
            return False
        _REFRESHING = True
    thread = threading.Thread(target=_refresh_worker, name="rt-recommended-models", daemon=True)
    thread.start()
    return True
