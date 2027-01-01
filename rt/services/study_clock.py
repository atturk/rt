"""Il tempo di studio passa una volta sola, anche con lo Studio aperto su più dispositivi.

Ogni pagina manda i suoi secondi attivi: quelli già contati da un'altra pagina nello stesso momento
si tolgono. Solo in memoria: bastano gli ultimi minuti.
"""
import threading
import time
from typing import List, NamedTuple

KEEP = 600.0


class _Span(NamedTuple):
    client: str
    start: float
    end: float


_spans: List[_Span] = []
_lock = threading.Lock()
_now = time.monotonic


def new_seconds(client: str, seconds: float, ago: float = 0.0) -> float:
    """Quanti dei `seconds` finiti `ago` secondi fa non erano già contati da un'altra pagina."""
    with _lock:
        now = _now()
        end = now - ago
        start = end - seconds
        _spans[:] = [span for span in _spans if now - span.end < KEEP]
        counted, reached = 0.0, start
        for span in sorted((s for s in _spans if s.client != client), key=lambda s: s.start):
            low, high = max(span.start, reached), min(span.end, end)
            if high > low:
                counted += high - low
                reached = high
        _spans.append(_Span(client, start, end))
        return seconds - counted
