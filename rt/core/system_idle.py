"""
rt.core.system_idle
Da quanti secondi l'utente non usa mouse e tastiera, in qualunque app del computer.
Serve allo Studio: con RT visibile ma un'altra app in primo piano (per esempio Anki, per
scrivere le carte) il tempo conta come studio finché l'utente usa il computer.
None dove non si sa (Linux, errori).
"""
import re
import subprocess
import sys
from typing import Optional

_HID_IDLE = re.compile(r'"HIDIdleTime"\s*=\s*(\d+)')


def _mac_idle() -> Optional[float]:
    from rt.core.win_console import win_subprocess_kwargs
    out = subprocess.run(["/usr/sbin/ioreg", "-c", "IOHIDSystem", "-d", "4"], capture_output=True,
                         text=True, timeout=3, **win_subprocess_kwargs()).stdout
    match = _HID_IDLE.search(out)
    return int(match.group(1)) / 1e9 if match else None


def _windows_idle() -> Optional[float]:
    import ctypes
    from ctypes import wintypes

    class LASTINPUTINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]

    info = LASTINPUTINFO()
    info.cbSize = ctypes.sizeof(LASTINPUTINFO)
    if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info)):  # type: ignore[attr-defined]
        return None
    now = ctypes.windll.kernel32.GetTickCount() & 0xFFFFFFFF  # type: ignore[attr-defined]
    return ((now - info.dwTime) & 0xFFFFFFFF) / 1000.0


def idle_seconds() -> Optional[float]:
    try:
        if sys.platform == "darwin":
            return _mac_idle()
        if sys.platform == "win32":
            return _windows_idle()
    except Exception:  # noqa: BLE001 - è solo un aiuto alle misure dei tempi
        return None
    return None
