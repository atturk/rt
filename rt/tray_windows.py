"""
rt.tray_windows
Icona di RT nell'area di notifica di Windows (accanto all'orologio).

Vive nel processo nascosto del server ('rt desktop --serve'): c'è finché RT lavora in background,
anche dopo la X sulla finestra, e sparisce quando RT si ferma. È l'equivalente dell'icona nella
barra dei menu di macOS (rt.menubar) e ne riusa il menu: Apri RT, elaborazioni in corso, Esci da RT.
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Sequence

TOOLTIP = "RT"
READY_WAIT_SECONDS = 120.0

MB_YESNO = 0x04
MB_ICONWARNING = 0x30
MB_SETFOREGROUND = 0x10000
MB_TOPMOST = 0x40000
IDYES = 6
ASFW_ANY = 0xFFFFFFFF
CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008


def supported() -> bool:
    if sys.platform != "win32" or os.environ.get("RT_NO_TRAY") == "1":
        return False
    try:
        import pystray  # noqa: F401
        from PIL import Image  # noqa: F401
    except Exception:
        return False
    return True


def tooltip(jobs: Optional[Sequence[Dict[str, Any]]], api_reachable: bool) -> str:
    """Testo al passaggio del mouse: dice se RT sta lavorando (Windows lo taglia a 127 caratteri)."""
    from rt.menubar import filter_active_jobs
    if not api_reachable or jobs is None:
        return f"{TOOLTIP} · si sta avviando…"
    count = len(filter_active_jobs(jobs))
    if not count:
        return f"{TOOLTIP} · attivo in background"
    return f"{TOOLTIP} · {count} elaborazion{'e' if count == 1 else 'i'} in corso"


def tray_model(jobs: Optional[Sequence[Dict[str, Any]]], api_reachable: bool) -> List[Any]:
    """Il menu della barra dei menu di macOS, senza «Avvia RT all'accesso»: su Windows l'avvio
    all'accesso è un'opzione dell'installazione (collegamento in Esecuzione automatica)."""
    from rt.menubar import menu_model
    items = [item for item in menu_model(jobs, api_reachable=api_reachable) if item.kind != "toggle"]
    # niente separatori doppi o in fondo dopo aver tolto la voce
    cleaned: List[Any] = []
    for item in items:
        if item.kind == "separator" and (not cleaned or cleaned[-1].kind == "separator"):
            continue
        cleaned.append(item)
    while cleaned and cleaned[-1].kind == "separator":
        cleaned.pop()
    return cleaned


def _confirm(message: str) -> bool:
    import ctypes
    flags = MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST
    return ctypes.windll.user32.MessageBoxW(None, message + "\n\nUscire comunque?", "Esci da RT", flags) == IDYES


def open_rt() -> None:
    """Apre la finestra come il collegamento del menu Start ('pythonw bin/rt desktop'):
    se è già aperta la riporta davanti senza lanciare un altro processo."""
    import ctypes
    from rt import window as rt_window
    from rt.core import paths
    try:
        ctypes.windll.user32.AllowSetForegroundWindow(ASFW_ANY)
    except Exception:
        pass
    if rt_window._activate_existing():
        return
    pythonw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    exe = pythonw if os.path.isfile(pythonw) else sys.executable
    subprocess.Popen([exe, os.path.join(paths.project_root(), "bin", "rt"), "desktop"],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=CREATE_NO_WINDOW | DETACHED_PROCESS, close_fds=True,
                     cwd=os.path.expanduser("~"))


def close_window() -> None:
    """Chiude la finestra di RT (processo separato) prima di fermare il server."""
    from rt import window as rt_window
    pid = rt_window._read_pid()
    if pid > 0 and pid != os.getpid() and rt_window._pid_alive(pid):
        if rt_window._send_window_signal("quit", pid=pid):
            deadline = time.monotonic() + 2.0
            while rt_window._pid_alive(pid) and time.monotonic() < deadline:
                time.sleep(0.1)
            if not rt_window._pid_alive(pid):
                return
        try:
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],
                           check=False, capture_output=True, stdin=subprocess.DEVNULL,
                           creationflags=CREATE_NO_WINDOW)
        except OSError:
            pass


def request_quit(base_url: str) -> None:
    """Chiede al server di questo stesso processo di fermarsi (come «Esci da RT» nella finestra)."""
    import secrets
    import urllib.request
    from rt.api import auth
    session = auth.create_session()
    csrf = secrets.token_urlsafe(24)
    request = urllib.request.Request(base_url + "/api/v1/system/quit", method="POST",
                                    headers={"Cookie": f"{auth.SESSION_COOKIE}={session}; {auth.CSRF_COOKIE}={csrf}",
                                             auth.CSRF_HEADER: csrf})
    try:
        with urllib.request.urlopen(request, timeout=5):
            pass
    finally:
        auth.drop_session(session)


def _icon_file(root: str) -> str:
    """rt.ico accanto al codice nell'app installata; nel repository sta in packaging/icons."""
    for candidate in (os.path.join(root, "rt.ico"), os.path.join(root, "packaging", "icons", "rt.ico")):
        if os.path.isfile(candidate):
            return candidate
    raise FileNotFoundError("rt.ico")


class Tray:
    """Icona pystray in un thread suo; il menu si ricostruisce a ogni controllo dei job."""

    def __init__(self, base_url: str, *, say: Callable[[str], None] = print,
                 is_ready: Optional[Callable[[], bool]] = None):
        self.base_url = base_url.rstrip("/")
        self.say = say
        self._is_ready = is_ready
        self._icon: Any = None
        self._thread: Optional[threading.Thread] = None
        self._lock = threading.Lock()
        self._jobs: Optional[List[Dict[str, Any]]] = None
        self._reachable = False
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._quitting = False

    # --- stato ---------------------------------------------------------------------------
    def _state(self):
        with self._lock:
            return self._jobs, self._reachable

    def _menu(self):
        import pystray
        jobs, reachable = self._state()
        entries = []
        for item in tray_model(jobs, reachable):
            if item.kind == "separator":
                entries.append(pystray.Menu.SEPARATOR)
            elif item.kind == "status":
                entries.append(pystray.MenuItem(item.title, None, enabled=False))
            else:
                action = {"open": self._on_open, "quit": self._on_quit}.get(item.action_id or "")
                entries.append(pystray.MenuItem(item.title, action, enabled=item.enabled,
                                                default=item.action_id == "open"))
        return entries

    # --- azioni --------------------------------------------------------------------------
    def _on_open(self, _icon=None, _item=None) -> None:
        try:
            open_rt()
        except Exception as exc:
            self.say(f"⚠️  Area di notifica: RT non si è aperto: {exc}")

    def _on_quit(self, _icon=None, _item=None) -> None:
        # Il clic arriva nel thread dell'icona: la conferma e l'arresto vanno in un altro thread,
        # così il menu non resta bloccato.
        threading.Thread(target=self._quit, name="rt-tray-quit", daemon=True).start()

    def _quit(self) -> None:
        from rt.menubar import fetch_active_jobs
        from rt.window import active_jobs_quit_message
        if self._quitting:
            return
        jobs, _ = fetch_active_jobs(self.base_url)
        warning = active_jobs_quit_message(jobs)
        if warning and not _confirm(warning):
            return
        self._quitting = True
        try:
            close_window()
            request_quit(self.base_url)
            self.say("⏹ Esci da RT dall'area di notifica.")
        except Exception as exc:
            self._quitting = False
            self.say(f"⚠️  Area di notifica: RT non si è fermato: {exc}")
            return
        self.stop()

    # --- ciclo ---------------------------------------------------------------------------
    def _poll(self) -> None:
        from rt.menubar import fetch_active_jobs, poll_interval
        while not self._stop.is_set():
            jobs, reachable = fetch_active_jobs(self.base_url)
            with self._lock:
                changed = (jobs, reachable) != (self._jobs, self._reachable)
                self._jobs, self._reachable = jobs, reachable
            icon = self._icon
            if icon is not None and changed:
                try:
                    icon.title = tooltip(jobs, reachable)
                    icon.update_menu()
                except Exception:
                    pass
            self._wake.wait(poll_interval(jobs, api_reachable=reachable))
            self._wake.clear()

    def _wait_ready(self) -> bool:
        if self._is_ready is None:
            return True
        deadline = time.monotonic() + READY_WAIT_SECONDS
        while not self._stop.is_set() and time.monotonic() < deadline:
            if self._is_ready():
                return True
            self._stop.wait(0.5)
        return False

    def _run(self) -> None:
        try:
            if not self._wait_ready():
                return
            import pystray
            from PIL import Image
            from rt.core import paths
            if self._stop.is_set():
                return
            image = Image.open(_icon_file(paths.project_root()))
            icon = pystray.Icon("RT", image, tooltip(None, False), menu=pystray.Menu(self._menu))
            self._icon = icon
            threading.Thread(target=self._poll, name="rt-tray-poll", daemon=True).start()
            if self._stop.is_set():
                return
            icon.run()
        except Exception as exc:
            self.say(f"⚠️  Icona nell'area di notifica non disponibile: {exc}")

    def start(self) -> "Tray":
        thread = threading.Thread(target=self._run, name="rt-tray", daemon=True)
        self._thread = thread
        thread.start()
        return self

    def stop(self, timeout: float = 3.0) -> None:
        self._stop.set()
        self._wake.set()
        icon = self._icon
        if icon is not None:
            try:
                icon.stop()
            except Exception:
                pass
        thread = self._thread
        if thread is not None and thread is not threading.current_thread() and thread.is_alive():
            thread.join(timeout=timeout)


def start(base_url: str, *, say: Callable[[str], None] = print,
          is_ready: Optional[Callable[[], bool]] = None) -> Optional[Tray]:
    """Mostra l'icona quando il server risponde. None fuori da Windows o senza pystray."""
    if not supported():
        return None
    return Tray(base_url, say=say, is_ready=is_ready).start()
