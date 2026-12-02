"""
rt.services.audio_service
Audio della lezione per il browser (RT4-F2): una copia riproducibile quando il file non lo è
(AAC ADTS salvato come .m4a, che Safari e Chrome rifiutano) e la forma d'onda per il player.

Entrambe finiscono in <cartella dati>/cache/ con un nome che dipende da percorso, dimensione
e data del file, quindi si rigenerano da sole se l'audio cambia. Servono ffmpeg; senza, l'audio
resta quello originale e la forma d'onda è vuota.
"""
import array
import hashlib
import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
from typing import Dict, List, Optional

from rt.core.media_tools import require_ffmpeg
from rt.core.filelock import file_lock

CACHE_KINDS = ("audio", "waveform")
WAVEFORM_BARS = 300
_computing: Dict[str, threading.Thread] = {}
_lock = threading.Lock()
REMUX_SUFFIX = ".v2.m4a"
_remux_locks: Dict[str, threading.Lock] = {}


def _remux_lock(key: str) -> threading.Lock:
    with _lock:
        return _remux_locks.setdefault(key, threading.Lock())


def _cache_dir(kind: str) -> str:
    from rt.storage import fs
    path = os.path.join(fs.data_dir(), "cache", kind)
    os.makedirs(path, exist_ok=True)
    return path


def _cache_usage(remove: bool = False) -> Dict[str, Dict[str, int]]:
    from rt.storage import fs
    root = os.path.join(fs.data_dir(), "cache")
    usage = {kind: {"entries": 0, "bytes": 0} for kind in (*CACHE_KINDS, "total")}
    if os.path.islink(root):
        return usage
    for kind in CACHE_KINDS:
        directory = os.path.join(root, kind)
        if os.path.islink(directory):
            continue
        for current, dirs, files in os.walk(directory, followlinks=False):
            dirs[:] = [name for name in dirs if not os.path.islink(os.path.join(current, name))]
            for name in files:
                path = os.path.join(current, name)
                try:
                    file_stat = os.stat(path, follow_symlinks=False)
                    if not stat.S_ISREG(file_stat.st_mode):
                        continue
                    if remove:
                        os.remove(path)
                except FileNotFoundError:
                    # Un altro processo può aver già svuotato o rigenerato questa voce.
                    continue
                usage[kind]["entries"] += 1
                usage[kind]["bytes"] += file_stat.st_size
        for key in ("entries", "bytes"):
            usage["total"][key] += usage[kind][key]
    return usage


def cache_info() -> Dict[str, Dict[str, int]]:
    """Voci e byte dei soli tipi di cache rigenerabili, senza creare cartelle."""
    return _cache_usage()


def clear_cache() -> Dict[str, Dict[str, int]]:
    """Svuota i tipi noti e restituisce lo spazio liberato; conserva le cartelle per i worker."""
    with _lock:
        return _cache_usage(remove=True)


def _key(path: str) -> str:
    stat = os.stat(path)
    raw = f"{os.path.realpath(path)}:{stat.st_size}:{stat.st_mtime_ns}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def _is_mp4(path: str) -> bool:
    with open(path, "rb") as handle:
        return handle.read(8)[4:8] == b"ftyp"


def _moov_after_mdat(path: str) -> bool:
    """MP4 con l'indice in fondo (es. registratori Android: un solo chunk da decine di MB, WebKit si ferma)."""
    with open(path, "rb") as handle:
        while header := handle.read(8):
            if len(header) < 8:
                return False
            size, kind = int.from_bytes(header[:4], "big"), header[4:]
            if kind in (b"moov", b"mdat"):
                return kind == b"mdat"
            if size == 1:
                size = int.from_bytes(handle.read(8), "big") - 8
            if size < 8:
                return False
            handle.seek(size - 8, os.SEEK_CUR)
    return False


def _valid_remux(target: str, original_size: int) -> bool:
    try:
        return (os.path.isfile(target) and _is_mp4(target)
                and os.path.getsize(target) >= original_size * 0.9)
    except OSError:
        return False


def _probe_ok(path: str) -> bool:
    from rt.core.win_console import win_subprocess_kwargs
    try:
        if not _is_mp4(path):
            return False
        result = subprocess.run([require_ffmpeg(), "-nostdin", "-v", "error", "-i", path,
                                 "-map", "0:a:0", "-t", "1", "-f", "null", "-"],
                                capture_output=True, check=True, timeout=60, **win_subprocess_kwargs())
        return not result.stderr
    except (OSError, subprocess.SubprocessError):
        return False


def playable_audio(path: str) -> str:
    """Il file da inviare al browser: l'originale, o un remux MP4 faststart per un .m4a in AAC ADTS o con moov in fondo."""
    if os.path.splitext(path)[1].lower() != ".m4a" or (_is_mp4(path) and not _moov_after_mdat(path)):
        return path
    key = _key(path)
    target = os.path.join(_cache_dir("audio"), key + REMUX_SUFFIX)
    original_size = os.path.getsize(path)
    if _valid_remux(target, original_size):
        return target
    try:
        # Le Range concorrenti aspettano lo stesso remux, anche con due server avviati.
        with _remux_lock(key), file_lock(target + ".lock", retries=750, backoff=0.1, stale_sec=600):
            if _valid_remux(target, original_size):
                return target
            fd, temporary = tempfile.mkstemp(prefix=key + ".", suffix=".tmp.m4a", dir=os.path.dirname(target))
            os.close(fd)
            try:
                from rt.core.win_console import win_subprocess_kwargs
                subprocess.run([require_ffmpeg(), "-nostdin", "-v", "error", "-y", "-i", path, "-c:a", "copy",
                                "-movflags", "+faststart", temporary], check=True, capture_output=True, timeout=300,
                               **win_subprocess_kwargs())
                if not _valid_remux(temporary, original_size) or not _probe_ok(temporary):
                    return path
                os.replace(temporary, target)
                try:
                    os.remove(os.path.join(os.path.dirname(target), key + ".m4a"))
                except OSError:
                    pass
                return target
            finally:
                try:
                    os.remove(temporary)
                except FileNotFoundError:
                    pass
    except (OSError, subprocess.SubprocessError):
        return path


def _percentile(sorted_values: List[float], q: float) -> float:
    if not sorted_values:
        return 0.0
    k = (len(sorted_values) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(sorted_values) - 1)
    return sorted_values[lo] + (sorted_values[hi] - sorted_values[lo]) * (k - lo)


def levels_from_samples(samples: "array.array", bars: int = WAVEFORM_BARS) -> List[int]:
    """Livelli 3-72 (RMS per barra, normalizzati tra il 10° e il 90° percentile)."""
    n = len(samples)
    if n == 0:
        return []
    bars = min(bars, n)
    levels = []
    for b in range(bars):
        chunk = samples[b * n // bars:(b + 1) * n // bars]
        levels.append((sum(v * v for v in chunk) / max(1, len(chunk))) ** 0.5)
    ordered = sorted(levels)
    quiet = _percentile(ordered, 0.10)
    loud = max(_percentile(ordered, 0.90), quiet + 1.0)
    return [int(3 + 69 * min(1.0, max(0.0, (lv - quiet) / (loud - quiet)))) for lv in levels]


def compute_waveform(path: str) -> List[int]:
    from rt.core.win_console import win_subprocess_kwargs
    try:
        result = subprocess.run([require_ffmpeg(), "-nostdin", "-v", "error", "-i", path, "-ac", "1", "-ar", "200",
                                 "-f", "s16le", "pipe:1"], capture_output=True, check=True, timeout=300,
                                **win_subprocess_kwargs())
    except (OSError, subprocess.SubprocessError):
        return []
    samples = array.array("h")
    samples.frombytes(result.stdout[: len(result.stdout) // 2 * 2])
    if sys.byteorder == "big":
        samples.byteswap()
    return levels_from_samples(samples)


def waveform(path: str) -> Optional[List[int]]:
    """Livelli della forma d'onda, o None se il calcolo è appena partito in background."""
    target = os.path.join(_cache_dir("waveform"), _key(path) + ".json")
    if os.path.isfile(target):
        with open(target, encoding="utf-8") as f:
            return json.load(f)

    def _run() -> None:
        peaks = compute_waveform(path)
        # La scrittura atomica e lo svuotamento non si interrompono a vicenda.
        with _lock:
            try:
                tmp = target + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(peaks, f)
                os.replace(tmp, target)
            finally:
                _computing.pop(target, None)

    with _lock:
        if target not in _computing:
            thread = threading.Thread(target=_run, name="rt-waveform", daemon=True)
            _computing[target] = thread
            thread.start()
    return None
