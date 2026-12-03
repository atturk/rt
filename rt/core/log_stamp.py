"""
rt.core.log_stamp
Data e ora all'inizio di ogni riga dei registri di API e worker (api.log, worker.log),
come in desktop.log: senza non si misura quanto durano le operazioni.
"""
import os
import sys
import threading
import time
from typing import Iterable, List, Optional

DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024  # 10 MiB


def stamp() -> str:
    """Prefisso di una riga del registro, con i millesimi per misurare le richieste brevi."""
    now = time.time()
    return f"{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(now))}.{int(now % 1 * 1000):03d} "


class StampedStream:
    """Avvolge uno stream di testo e scrive stamp() all'inizio di ogni riga."""

    def __init__(self, stream):
        self._stream = stream
        self._line_start = True
        self._lock = threading.Lock()

    def write(self, text: str) -> int:
        if not text:
            return 0
        with self._lock:
            out = []
            for part in text.splitlines(keepends=True):
                if self._line_start:
                    out.append(stamp())
                out.append(part)
                self._line_start = part.endswith(("\n", "\r"))
            self._stream.write("".join(out))
            if self._line_start:
                self._stream.flush()
        return len(text)

    def __getattr__(self, name):
        return getattr(self._stream, name)


def stamp_std_streams() -> None:
    """Data e ora su stdout e stderr quando finiscono in un file; nel terminale restano come sono."""
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name)
        if stream is None or isinstance(stream, StampedStream):
            continue
        try:
            if stream.isatty():
                continue
        except (AttributeError, ValueError):
            continue
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(line_buffering=True)
        except (AttributeError, ValueError, OSError):
            pass
        setattr(sys, name, StampedStream(stream))


def rotate_logs(logs_dir: str, max_bytes: int = DEFAULT_MAX_LOG_BYTES, keep: int = 1,
                names: Optional[Iterable[str]] = None) -> List[str]:
    """Rinomina ogni *.log più grande di `max_bytes` in `<nome>.1`, sovrascrivendo l'eventuale .1.
    `names` limita la rotazione a quei file: un processo che ha ancora il file aperto (su macOS
    il rename riesce) continuerebbe a scrivere nel .1, quindi si ruotano solo i registri dei
    processi fermi o che stanno per ripartire."""
    only = set(names) if names is not None else None
    if keep < 1 or not logs_dir or not os.path.isdir(logs_dir):
        return []
    rotated: List[str] = []
    try:
        names = sorted(os.listdir(logs_dir))
    except OSError:
        return []
    for name in names:
        if not name.endswith(".log") or (only is not None and name not in only):
            continue
        src = os.path.join(logs_dir, name)
        if not os.path.isfile(src):
            continue
        try:
            if os.path.getsize(src) <= max_bytes:
                continue
            if keep > 1:
                for idx in range(keep, 1, -1):
                    older = f"{src}.{idx - 1}"
                    newer = f"{src}.{idx}"
                    if os.path.isfile(older):
                        os.replace(older, newer)
            os.replace(src, f"{src}.1")
            rotated.append(name)
        except (PermissionError, OSError):
            continue
    return rotated
