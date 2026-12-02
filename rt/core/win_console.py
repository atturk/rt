"""
rt.core.win_console
Su Windows RT gira con pythonw.exe, senza console. Ogni programma a riga di comando lanciato
da lì (ffmpeg, ffprobe, soffice, route, ...) riceverebbe una console nuova: una finestra nera
che resta aperta finché il programma lavora o lampeggia a ogni chiamata breve, e chiuderla
interrompe il lavoro. Qui ogni subprocess.Popen (anche quelli di asyncio e delle librerie)
parte con CREATE_NO_WINDOW, salvo chi chiede esplicitamente una console nuova.
Con una console già aperta ('rt web' dal Prompt dei comandi) non cambia nulla: lì i figli
devono scrivere nella stessa finestra.
"""
import subprocess
import sys

CREATE_NEW_CONSOLE = 0x00000010
CREATE_NO_WINDOW = 0x08000000


def console_flags(flags: int) -> int:
    """I flag con cui lanciare un processo: CREATE_NO_WINDOW in più, se non serve una console."""
    if flags & CREATE_NEW_CONSOLE:
        return flags
    return flags | CREATE_NO_WINDOW


def win_subprocess_kwargs(flags: int = 0, *, include_stdin: bool = True) -> dict:
    """Argomenti per subprocess.run/Popen: nessuna console su Windows e stdin chiuso."""
    kwargs: dict = {}
    if sys.platform == "win32":
        kwargs["creationflags"] = console_flags(flags)
    if include_stdin:
        kwargs["stdin"] = subprocess.DEVNULL
    return kwargs


def _has_console() -> bool:
    try:
        import ctypes
        return bool(ctypes.windll.kernel32.GetConsoleWindow())  # type: ignore[attr-defined]
    except Exception:
        return False


def hide_child_consoles(platform: str = sys.platform, has_console=_has_console) -> bool:
    """Applica console_flags a ogni Popen di questo processo (una volta sola). True se attivo."""
    if platform != "win32" or has_console():
        return False
    popen_init = subprocess.Popen.__init__
    if getattr(popen_init, "_rt_hidden_console", False):
        return True

    def __init__(self, *args, **kwargs):
        if len(args) > 13:  # creationflags passato per posizione (non succede in RT)
            return popen_init(self, *args, **kwargs)
        kwargs["creationflags"] = console_flags(kwargs.get("creationflags") or 0)
        return popen_init(self, *args, **kwargs)

    __init__._rt_hidden_console = True  # type: ignore[attr-defined]
    subprocess.Popen.__init__ = __init__  # type: ignore[method-assign]
    return True
