"""Lettura e scrittura dei file JSON dello studio (sessioni, previsioni) dentro la lezione.

Passano da rt.storage.fs: per le lezioni con storage "db" i file stanno nel database (e quindi
nei backup), non in una cartella ricreata al vecchio percorso della lezione. Fino alla 4.3.15b6
le lezioni nel database scrivevano invece un file vero a quel percorso: se nel database il file
non c'è ancora, si legge quello, e la prossima scrittura lo porta nel database.
"""
import io
import json
import os
from typing import Any

from rt.core.filelock import file_lock
from rt.storage import fs


def lock(path: str):
    return file_lock(fs.lock_path(path + ".lock"))


def read_json(path: str) -> Any:
    """Contenuto del file, o None se manca o non è JSON valido."""
    try:
        with fs.open(path, encoding="utf-8") as stream:
            return json.load(stream)
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        return None
    if fs.is_db_path(path) and os.path.isfile(path):
        try:
            with io.open(path, encoding="utf-8") as stream:
                return json.load(stream)
        except (OSError, ValueError):
            return None
    return None


def write_json(path: str, data: Any, indent=None) -> None:
    tmp = path + ".tmp"
    with fs.open(tmp, "w", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=indent)
    fs.replace(tmp, path)
