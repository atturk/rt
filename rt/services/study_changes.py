"""Avviso agli altri dispositivi: è cambiato lo stato di un'unità o la sessione di studio (canale live)."""
import threading

_lock = threading.Lock()
_version = 0


def announce() -> None:
    global _version
    with _lock:
        _version += 1


def version() -> int:
    return _version
