"""Il ripasso aperto, uguale su tutti i dispositivi: chi lo apre altrove riprende da dove era arrivato.

Solo in memoria: il ripasso scelto si azzera chiudendo RT, e le pagine aperte lo ripetono al primo
passo avanti. Le risposte stanno nel banco delle domande e non dipendono da qui.
"""
import threading
import time
from typing import Any, Dict, NamedTuple, Optional, Tuple

MAX_AGE = 24 * 3600.0
MAX_SCOPES = 50


class _Entry(NamedTuple):
    rev: int
    client: str
    saved_at: float
    review: Optional[Dict[str, Any]]


_entries: Dict[str, _Entry] = {}
_lock = threading.Lock()
# Parte dall'ora: dopo un riavvio i numeri restano più alti di quelli che le pagine conoscono già.
_rev = int(time.time() * 1000)


def _view(entry: Optional[_Entry], accepted: bool = True) -> Dict[str, Any]:
    if entry is None:
        return {"rev": 0, "client": "", "age_seconds": 0, "review": None, "accepted": accepted}
    return {"rev": entry.rev, "client": entry.client, "age_seconds": time.monotonic() - entry.saved_at,
            "review": entry.review, "accepted": accepted}


def _current(scope: str) -> Optional[_Entry]:
    entry = _entries.get(scope)
    if entry is not None and time.monotonic() - entry.saved_at > MAX_AGE:
        del _entries[scope]
        return None
    return entry


def read(scope: str) -> Dict[str, Any]:
    with _lock:
        return _view(_current(scope))


def save(scope: str, client: str, base: int, review: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Salva se chi scrive partiva dall'ultima versione o è lo stesso che l'ha scritta. Altrimenti non
    tocca niente e restituisce quella più nuova: la pagina riparte da lì."""
    global _rev
    with _lock:
        entry = _current(scope)
        if entry is not None and entry.review is not None and entry.client != client and entry.rev != base:
            return _view(entry, accepted=False)
        _rev += 1
        _entries.pop(scope, None)
        _entries[scope] = _Entry(_rev, client, time.monotonic(), review)
        while len(_entries) > MAX_SCOPES:
            del _entries[next(iter(_entries))]
        return _view(_entries[scope])


def version() -> int:
    """Cambia a ogni salvataggio: il canale live avvisa le altre pagine."""
    return _rev
