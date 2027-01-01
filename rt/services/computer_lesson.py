"""La lezione aperta adesso sul computer: gli altri dispositivi propongono di aprirne la lavagna.

Solo in memoria: lo dicono le pagine aperte sul computer quando cambiano lezione, e lo ripetono
quando RT riparte (il canale live si ricollega e la pagina si ripresenta).
"""
import threading
import time
from typing import Dict, NamedTuple, Optional

MAX_AGE = 12 * 3600.0  # una pagina chiusa male (browser terminato) non saluta: dopo un po' non conta più


class _Page(NamedTuple):
    lesson_id: Optional[int]
    active_at: float
    seq: int
    open: bool  # False: uscita, ricordata per scartare un avviso partito prima e arrivato dopo


_pages: Dict[str, _Page] = {}
_lock = threading.Lock()
_version = 0


def _current() -> Optional[int]:
    now = time.monotonic()
    for client in [c for c, page in _pages.items() if now - page.active_at > MAX_AGE]:
        del _pages[client]
    open_pages = [page for page in _pages.values() if page.open]
    return max(open_pages, key=lambda page: page.active_at).lesson_id if open_pages else None


def report(client: str, lesson_id: Optional[int], seq: int, active: bool = False, open: bool = True) -> None:
    """Una pagina del computer mostra questa lezione (None: nessuna). `active`: è tornata davanti.
    Conta l'ultima pagina usata, anche se non mostra una lezione: una pagina morta senza salutare
    smette così di valere. `seq` cresce a ogni avviso della pagina: quelli arrivati in ritardo non contano."""
    global _version
    with _lock:
        before = _current()
        page = _pages.get(client)
        if page is not None and seq <= page.seq:
            return
        moved = active or page is None or page.lesson_id != lesson_id
        _pages[client] = _Page(lesson_id, time.monotonic() if moved else page.active_at, seq, open)
        if _current() != before:
            _version += 1


def current() -> Optional[int]:
    """La lezione della pagina usata per ultima."""
    with _lock:
        return _current()


def version() -> int:
    """Cambia quando cambia la lezione: il canale live avvisa le altre pagine."""
    return _version
