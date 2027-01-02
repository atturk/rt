"""
La finestra dell'app RT. API e worker continuano a lavorare quando si chiude.
pywebview viene caricato solo nell'app installata, mai per 'rt web'.
"""
import atexit
import ctypes
import importlib
import inspect
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.parse
import webbrowser
from typing import Optional

from rt.core import bundle, paths

INFO_PATH = "/impostazioni/info-aggiornamenti"
GUIDA_PATH = "/guida"
LOCALIZATION = {
    "global.ok": "OK", "global.cancel": "Annulla", "global.quit": "Esci",
    "global.saveFile": "Salva file", "global.quitConfirmation": "Uscire da RT?",
    "cocoa.menu.about": "Informazioni su", "cocoa.menu.services": "Servizi",
    "cocoa.menu.view": "Vista", "cocoa.menu.edit": "Modifica", "cocoa.menu.hide": "Nascondi",
    "cocoa.menu.hideOthers": "Nascondi altre", "cocoa.menu.showAll": "Mostra tutte",
    "cocoa.menu.quit": "Esci da", "cocoa.menu.fullscreen": "Attiva tutto schermo",
    "cocoa.menu.cut": "Taglia", "cocoa.menu.copy": "Copia", "cocoa.menu.paste": "Incolla",
    "cocoa.menu.selectAll": "Seleziona tutto", "windows.fileFilter.allFiles": "Tutti i file",
    "windows.fileFilter.otherFiles": "Altri tipi di file",
}


def _log(message: str) -> None:
    from rt.desktop import _sayer
    _sayer()(message)


def can_open() -> bool:
    """Controllo leggero (senza importare webview) per sapere se la finestra nativa è usabile."""
    if os.environ.get("RT_NO_WINDOW"):
        return False
    return bundle.kind() is not None and sys.platform in ("darwin", "win32")


def available() -> bool:
    if os.environ.get("RT_NO_WINDOW"):
        _log("Finestra disattivata con RT_NO_WINDOW: apro il browser.")
        return False
    if bundle.kind() is None or sys.platform not in ("darwin", "win32"):
        _log("Finestra disponibile solo nell'app per Mac e Windows: apro il browser.")
        return False
    try:
        importlib.import_module("webview")
    except Exception as exc:
        _log(f"Finestra non disponibile: {exc}. Apro il browser.")
        return False
    return True


def _pid_path() -> str:
    return os.path.join(paths.sub_dir("run", create=True), "window.pid")


def _signal_path(*, create: bool = True) -> str:
    run_dir = paths.sub_dir("run", create=create) if create else os.path.join(paths.data_dir(), "run")
    return os.path.join(run_dir, "window.signal.json")


def _read_pid() -> int:
    try:
        with open(_pid_path(), encoding="utf-8") as f:
            return int(f.read().strip())
    except (OSError, ValueError):
        return 0


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        from ctypes import wintypes
        kernel = ctypes.windll.kernel32
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            return bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _send_window_signal(action: str, pid: Optional[int] = None, timeout: float = 1.0) -> bool:
    """Invia un comando ('show' / 'quit') all'istanza finestra viva via socket locale."""
    import socket
    target_pid = pid if pid is not None else _read_pid()
    if not _pid_alive(target_pid):
        return False
    sig_file = _signal_path(create=False)
    try:
        with open(sig_file, encoding="utf-8") as f:
            info = json.load(f)
    except (OSError, ValueError):
        return False
    if not isinstance(info, dict) or info.get("pid") != target_pid:
        return False
    port = info.get("port")
    token = info.get("token")
    if not isinstance(port, int) or not token:
        return False
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout) as sock:
            sock.settimeout(timeout)
            payload = json.dumps({"action": action, "token": token}) + "\n"
            sock.sendall(payload.encode("utf-8"))
            reply = sock.recv(64)
            return reply.startswith(b"ok")
    except OSError:
        return False


def _bring_to_front_windows(window, title: str = "RT") -> None:
    """Su Windows (riapertura dopo --after-update) porta la finestra davanti alle altre.

    Tutto passa dal thread dell'interfaccia con BeginInvoke, che non aspetta: pywebview imposta
    TopMost direttamente dal thread chiamante, e quella chiamata incrociata, insieme agli Invoke
    sincroni di show/restore, poteva bloccare la finestra appena riaperta («Non risponde»).
    """
    if sys.platform != "win32":
        return
    try:
        from System import Action
        from System.Windows.Forms import FormWindowState
        form = window.native

        def front():
            try:
                form.Show()
                if form.WindowState == FormWindowState.Minimized:
                    form.WindowState = FormWindowState.Normal
                form.TopMost = True
                form.TopMost = False
                form.Activate()
            except Exception:
                pass

        form.BeginInvoke(Action(front))
    except Exception:
        pass
    try:
        # SetForegroundWindow non manda messaggi sincroni alla finestra: si può chiamare da qui.
        from ctypes import wintypes
        user = ctypes.windll.user32
        user.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
        user.FindWindowW.restype = wintypes.HWND
        user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user.SetForegroundWindow.argtypes = [wintypes.HWND]
        hwnd = user.FindWindowW(None, title)
        if hwnd:
            owner = wintypes.DWORD()
            user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            if owner.value == os.getpid():
                user.SetForegroundWindow(hwnd)
    except Exception:
        pass


def _show_window(window, pid: Optional[int] = None) -> None:
    """Rimostra una finestra nascosta o ridotta a icona e la porta davanti."""
    for method in ("show", "restore"):
        fn = getattr(window, method, None)
        if callable(fn):
            try:
                fn()
            except Exception:
                pass
    if sys.platform == "win32":
        try:
            from ctypes import wintypes
            user = ctypes.windll.user32
            user.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
            user.FindWindowW.restype = wintypes.HWND
            user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
            user.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
            user.SetForegroundWindow.argtypes = [wintypes.HWND]
            hwnd = user.FindWindowW(None, "RT")
            if hwnd:
                owner = wintypes.DWORD()
                user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
                if owner.value == (pid or os.getpid()):
                    user.ShowWindow(hwnd, 9)
                    user.SetForegroundWindow(hwnd)
        except Exception:
            pass
    elif sys.platform == "darwin":
        try:
            import AppKit
            AppKit.NSApplication.sharedApplication().activateIgnoringOtherApps_(True)
        except Exception:
            pass


def _start_signal_listener(window, wake_event: Optional[threading.Event] = None):
    """Apre un piccolo socket locale su 127.0.0.1:0 per ricevere 'show'/'quit' istantanei."""
    import secrets
    import socket
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.bind(("127.0.0.1", 0))
    srv.listen(4)
    srv.settimeout(0.5)
    port = srv.getsockname()[1]
    token = secrets.token_hex(16)
    sig_file = _signal_path(create=True)
    with open(sig_file, "w", encoding="utf-8", newline="\n") as f:
        json.dump({"pid": os.getpid(), "port": port, "token": token}, f)
    stopped = threading.Event()

    def serve():
        while not stopped.is_set():
            try:
                conn, _ = srv.accept()
            except OSError:
                continue
            with conn:
                try:
                    conn.settimeout(1.0)
                    raw = conn.recv(1024).decode("utf-8", errors="replace").strip()
                    msg = json.loads(raw) if raw else {}
                    if isinstance(msg, dict) and msg.get("token") == token:
                        action = msg.get("action")
                        if action == "show":
                            _show_window(window)
                            if wake_event is not None:
                                wake_event.set()
                            conn.sendall(b"ok\n")
                        elif action == "quit":
                            _destroy_window(window)
                            conn.sendall(b"ok\n")
                except Exception:
                    pass

    threading.Thread(target=serve, name="rt-window-signal", daemon=True).start()

    def cleanup():
        stopped.set()
        try:
            srv.close()
        except OSError:
            pass
        try:
            with open(sig_file, encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and data.get("pid") == os.getpid():
                os.remove(sig_file)
        except (OSError, ValueError):
            pass

    return cleanup


def _activate_existing() -> bool:
    """Riporta davanti solo la finestra appartenente al pid registrato."""
    pid = _read_pid()
    if not _pid_alive(pid):
        return False
    if sys.platform == "win32":
        try:
            ctypes.windll.user32.AllowSetForegroundWindow(pid)
        except Exception:
            pass
    if _send_window_signal("show", pid=pid):
        return True
    if sys.platform != "win32":
        return False
    from ctypes import wintypes
    user = ctypes.windll.user32
    user.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
    user.FindWindowW.restype = wintypes.HWND
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user.SetForegroundWindow.argtypes = [wintypes.HWND]
    hwnd = user.FindWindowW(None, "RT")
    owner = wintypes.DWORD()
    if not hwnd:
        return False
    user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
    if owner.value != pid:
        return False
    user.ShowWindow(hwnd, 9)  # SW_RESTORE
    user.SetForegroundWindow(hwnd)
    return True


def _open_path(path: str) -> None:
    if sys.platform == "win32":
        os.startfile(path)
    else:
        subprocess.Popen(["open", path])


_ui_action_tls = threading.local()


def _is_ui_action() -> bool:
    return bool(getattr(_ui_action_tls, "active", False))


def _notice(window, message: str) -> None:
    if not window:
        return
    try:
        handled = window.evaluate_js(
            f"Boolean(window.__rtNotice && (window.__rtNotice({json.dumps(message)}), true))"
        )
        if handled:
            return
    except Exception:
        pass
    window.evaluate_js(f"alert({json.dumps(message)})")


def close_existing_window(timeout: float = 2.0) -> None:
    """Chiude l'eventuale finestra desktop aperta in un altro processo (stessa sequenza del vassoio)."""
    pid = _read_pid()
    if pid <= 0 or pid == os.getpid() or not _pid_alive(pid):
        return
    if _send_window_signal("quit", pid=pid):
        deadline = time.monotonic() + timeout
        while _pid_alive(pid) and time.monotonic() < deadline:
            time.sleep(0.1)
        if not _pid_alive(pid):
            return
    if sys.platform == "win32":
        try:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                check=False,
                capture_output=True,
                stdin=subprocess.DEVNULL,
                creationflags=0x08000000,
            )
        except OSError:
            pass
    else:
        try:
            import signal
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass


def _command(command: str) -> subprocess.CompletedProcess:
    # pythonw non crea una console; le pipe raccolgono anche gli errori del comando.
    return subprocess.run([sys.executable, os.path.join(paths.project_root(), "bin", "rt"), command],
                          stdin=subprocess.DEVNULL,
                          capture_output=True, text=True, encoding="utf-8", errors="replace",
                          env={**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"},
                          **({"creationflags": 0x08000000} if sys.platform == "win32" else {}))


_window_start_time = 0.0
_announced_tokens = set()
_announce_lock = threading.Lock()  # file_in_attesa e il watcher non consegnano due volte lo stesso file
_programmatic_close = False
_guide_window = None
_guide_lock = threading.Lock()
_GUIDE_PATH_RE = re.compile(r"\A(?:\?cerca=1|[a-z0-9-]+(?:#[a-z0-9-]+)?)?\Z")


def _validate_guide_path(percorso: str) -> bool:
    return isinstance(percorso, str) and bool(_GUIDE_PATH_RE.match(percorso))


def _guide_route_to_percorso(route: str) -> str:
    """Converte una rotta /guida del menu Aiuto nel percorso accettato da apri_guida."""
    if not isinstance(route, str):
        return ""
    clean = route.strip()
    if clean in ("/guida", "/guida/"):
        return ""
    if clean.startswith("/guida/?"):
        return clean[len("/guida/"):]
    if clean.startswith("/guida?"):
        return clean[len("/guida"):]
    if clean.startswith("/guida#"):
        return "index" + clean[len("/guida"):]
    if clean.startswith("/guida/"):
        return clean[len("/guida/"):]
    return clean


def _show_side_window(win, title: str) -> None:
    if sys.platform == "win32":
        threading.Thread(
            target=_bring_to_front_windows,
            args=(win,),
            kwargs={"title": title},
            name="rt-window-front",
            daemon=True,
        ).start()
        return
    fn = getattr(win, "show", None)
    if callable(fn):
        try:
            fn()
        except Exception:
            pass


def _clear_guide_window(win) -> None:
    global _guide_window
    with _guide_lock:
        if _guide_window is win:
            _guide_window = None


def _destroy_guide_window() -> None:
    global _guide_window
    with _guide_lock:
        guide_win = _guide_window
        _guide_window = None
    if guide_win is not None:
        try:
            guide_win.destroy()
        except Exception:
            pass


# ---- Lavagna in una finestra separata, per un secondo monitor

BOARD_TITLE = "Lavagna · RT"
BOARD_SIZE = (1000, 720)
BOARD_MIN_SIZE = (420, 360)
_board_window = None
_board_lesson = None
_board_lock = threading.Lock()
_MAIN_ROUTE_RE = re.compile(r"\A/(?:studio/lezione/\d+(?:\?unita=[\w.%-]+)?|lezioni/\d+)\Z", re.ASCII)


def _board_place_path() -> str:
    return os.path.join(paths.data_dir(), "finestra-lavagna.json")


def _numbers(*values) -> bool:
    return all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in values)


def _screens(webview_mod) -> list:
    """Gli schermi di pywebview. `webview.screens` è un proxy, non una lista: un controllo con isinstance lo scarta."""
    try:
        return list(webview_mod.screens)
    except Exception:  # noqa: BLE001 - senza schermi la finestra si apre comunque, al centro
        return []


def _screen_rects(webview_mod) -> list[tuple]:
    """Schermi come (x, y, larghezza, altezza), con y verso il basso dallo schermo principale: su Mac l'origine è in basso."""
    rects = [(s.x, s.y, s.width, s.height) for s in _screens(webview_mod)]
    if sys.platform == "darwin" and rects:
        top = rects[0][3]
        rects = [(x, top - y - h, w, h) for x, y, w, h in rects]
    return rects


def _contains(rect: tuple, x: float, y: float) -> bool:
    return rect[0] <= x < rect[0] + rect[2] and rect[1] <= y < rect[1] + rect[3]


def _guide_window_position(main_window, webview_mod, width: int, height: int) -> dict:
    """La guida accanto al bordo destro di RT, se su quello schermo c'è spazio; altrimenti decide il sistema."""
    x, y, main_width = (getattr(main_window, k, None) for k in ("x", "y", "width"))
    if not _numbers(x, y, main_width):
        return {}
    screen = next((r for r in _screen_rects(webview_mod) if _contains(r, x + main_width / 2, y + 50)), None)
    left = int(x + main_width) + 12
    if screen is None or left + width > screen[0] + screen[2]:
        return {}
    top = int(max(screen[1], min(y, screen[1] + screen[3] - height)))
    return {"x": left, "y": top, "screen": _screens(webview_mod)[0]}  # su Mac x e y partono dallo schermo indicato


def _board_place(main_window, webview_mod) -> dict:
    """Dov'era l'ultima volta, se quello schermo c'è ancora; altrimenti sul secondo monitor, se collegato."""
    rects = _screen_rects(webview_mod)
    try:
        with open(_board_place_path(), encoding="utf-8") as f:
            saved = json.load(f)
        x, y, width, height = (int(saved[k]) for k in ("x", "y", "width", "height"))
    except (OSError, ValueError, KeyError, TypeError):
        pass
    else:
        size = {"width": max(BOARD_MIN_SIZE[0], width), "height": max(BOARD_MIN_SIZE[1], height)}
        # Si deve poter afferrare la barra del titolo.
        return {**size, "x": x, "y": y} if any(_contains(r, x + width / 2, y + 15) for r in rects) else size
    size = {"width": BOARD_SIZE[0], "height": BOARD_SIZE[1]}
    mx, my, mw = (getattr(main_window, k, None) for k in ("x", "y", "width"))
    if len(rects) > 1 and _numbers(mx, my, mw):
        other = next((r for r in rects if not _contains(r, mx + mw / 2, my + 50)), None)
        if other:
            width, height = (min(a, int(b * 0.9)) for a, b in zip(BOARD_SIZE, other[2:]))
            return {"width": width, "height": height,
                    "x": int(other[0] + (other[2] - width) / 2), "y": int(other[1] + (other[3] - height) / 2)}
    return size


def _save_board_place(win) -> None:
    try:
        place = {k: getattr(win, k) for k in ("x", "y", "width", "height")}
        # Ridotta a icona su Windows: sta a -32000, non è una posizione da ricordare.
        if not _numbers(*place.values()) or min(place["x"], place["y"]) <= -32000:
            return
        path = _board_place_path()
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            json.dump(place, f)
        os.replace(path + ".tmp", path)
    except Exception as exc:
        _log(f"Posizione della lavagna non salvata: {exc}")


def _clear_board_window(win) -> None:
    global _board_window, _board_lesson
    with _board_lock:
        if _board_window is win:
            _board_window = _board_lesson = None


def _destroy_side_windows() -> None:
    """Guida e lavagna si chiudono insieme a RT."""
    global _board_window, _board_lesson
    _destroy_guide_window()
    with _board_lock:
        win = _board_window
        _board_window = _board_lesson = None
    if win is not None:
        _save_board_place(win)
        try:
            win.destroy()
        except Exception:
            pass


class BoardWindowApi:
    """Quello che può fare la finestra della lavagna. Non è DesktopApi: notifiche, file aperti e numero
    nel Dock restano alla finestra principale, altrimenti arriverebbero due volte."""
    def __init__(self, desktop: "DesktopApi"):
        self._desktop = desktop

    def apri_guida(self, percorso: str = "") -> dict:
        return self._desktop.apri_guida(percorso)

    def apri_in_rt(self, percorso: str) -> dict:
        """Apre Studio o lezione nella finestra principale e la porta davanti."""
        main = self._desktop._window
        if not isinstance(percorso, str) or not _MAIN_ROUTE_RE.match(percorso) or main is None:
            return {"errore": "Pagina non valida."}
        _navigate_to(main, self._desktop._resolved_base_url(), percorso)
        _show_side_window(main, "RT")
        return {"ok": True}


def _destroy_window(window) -> None:
    global _programmatic_close
    _programmatic_close = True
    _destroy_side_windows()
    window.destroy()


ACTIVE_QUIT_JOB_STATES = frozenset({"running", "queued", "waiting_for_provider"})


def active_jobs_quit_message(jobs) -> Optional[str]:
    """Costruisce il testo dell'avviso di chiusura dal riepilogo dei job attivi (0, 1, N, batch)."""
    if not jobs:
        return None
    count = sum(1 for job in jobs if isinstance(job, dict) and job.get("state") in ACTIVE_QUIT_JOB_STATES)
    if count == 0:
        return None
    if count == 1:
        return "C'è 1 lavoro in corso. Uscendo si interrompe e riprende alla prossima apertura di RT."
    return f"Ci sono {count} lavori in corso. Uscendo si interrompono e riprendono alla prossima apertura di RT."


def _fetch_active_jobs(base_url: str, timeout: float = 2.0) -> Optional[list]:
    """Chiede all'API locale i job recenti entro timeout; se non risponde restituisce None."""
    if not base_url:
        return None
    import urllib.request
    from rt.api import auth

    session = auth.create_session()
    try:
        request = urllib.request.Request(
            base_url.rstrip("/") + "/api/v1/jobs?limit=200",
            method="GET",
            headers={"Cookie": f"{auth.SESSION_COOKIE}={session}"},
        )
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.loads(response.read().decode("utf-8"))
        return payload if isinstance(payload, list) else None
    except Exception as exc:
        _log(f"Controllo job attivi alla chiusura non riuscito: {exc}")
        return None
    finally:
        auth.drop_session(session)


def _confirm_quit_with_jobs(window, message: str) -> bool:
    """Mostra il dialogo compatto con Esci comunque / Annulla (default Annulla e icona RT su macOS)."""
    if sys.platform == "darwin" and getattr(window, "native", None) is not None:
        try:
            import AppKit

            AppKit.NSApplication.sharedApplication()
            AppKit.NSRunningApplication.currentApplication().activateWithOptions_(
                AppKit.NSApplicationActivateIgnoringOtherApps
            )
            alert = AppKit.NSAlert.alloc().init()
            alert.addButtonWithTitle_("Annulla")
            alert.addButtonWithTitle_("Esci comunque")
            alert.setMessageText_("Esci da RT")
            alert.setInformativeText_(message)
            alert.setAlertStyle_(AppKit.NSWarningAlertStyle)
            img = _load_macos_icon()
            if img:
                alert.setIcon_(img)
            return alert.runModal() == AppKit.NSAlertSecondButtonReturn
        except Exception as exc:
            _log(f"Dialogo macOS di conferma uscita non riuscito: {exc}")
    return bool(window.create_confirmation_dialog("Esci da RT", message))


def _allow_quit_close(window, base_url: str) -> bool:
    """Alla chiusura della finestra (X) in modalità quit avvisa se ci sono job attivi."""
    try:
        from rt.core.config import load_config
        close_action = load_config().ui.close_action
    except Exception:
        return True
    if close_action != "quit":
        return True
    jobs = _fetch_active_jobs(base_url)
    if jobs is None:
        return True
    warning = active_jobs_quit_message(jobs)
    if not warning:
        return True
    return bool(_confirm_quit_with_jobs(window, warning))


def _quit_rt(window, base_url: str) -> None:
    if not _is_ui_action():
        jobs = _fetch_active_jobs(base_url)
        warning = active_jobs_quit_message(jobs) if jobs is not None else None
        if warning:
            confirmed = _confirm_quit_with_jobs(window, warning)
        else:
            confirmed = window.create_confirmation_dialog("Esci da RT", "RT smetterà di lavorare in background. Uscire?")
        if not confirmed:
            return

    def stop():
        # Prima si chiude la finestra (come Esci dal vassoio), poi si fermano server e worker.
        try:
            _destroy_window(window)
        except Exception as exc:
            _log(f"Chiusura finestra non riuscita: {exc}")
        try:
            from rt.desktop import stop_background
            stop_background(base_url)
        except Exception as exc:
            _log(f"RT non si è fermato: {exc}")

    threading.Thread(target=stop, name="rt-quit", daemon=False).start()


def _open_in_browser(base_url: str) -> None:
    from rt.api import auth
    webbrowser.open(f"{base_url}/login?code={auth.create_login_code()}")


ADVANCED_ACTIONS = (
    "apri_cartella_dati",
    "mostra_registri",
    "backup",
    "esporta_tutto",
    "importa",
    "ripristina_pre_aggiornamento",
    "diagnostica",
    "controlla_permessi",
    "copia_token",
    "scollega_dispositivi",
    "apri_nel_browser",
    "esci",
)


class DesktopApi:
    """API esposta da pywebview alla pagina JavaScript (window.pywebview.api)."""
    def __init__(self, window=None, base_url: str = ""):
        self._window = window
        self._base_url = base_url.rstrip("/")

    def file_in_attesa(self) -> list:
        from rt.core import opened_files
        with _announce_lock:
            items = opened_files.get_unannounced_tokens(since=_window_start_time, exclude=_announced_tokens)
            for it in items:
                _announced_tokens.add(it["token"])
        return items

    def importa_collezione(self, token: str) -> dict:
        from rt.core import opened_files
        path = opened_files.consume_token(token)
        if not path:
            return {"errore": "File non trovato o token scaduto."}
        _import_collection(self._window, self._base_url, chosen=path)
        return {"ok": True}

    def _resolved_base_url(self) -> str:
        base = self._base_url
        if not base and hasattr(self._window, "get_current_url"):
            curr = self._window.get_current_url()
            if isinstance(curr, str) and "://" in curr:
                parts = curr.split("/", 3)
                base = f"{parts[0]}//{parts[2]}"
        return base.rstrip("/") if isinstance(base, str) else ""

    def apri_aggiornamento(self):
        if not self._window:
            return None
        base = self._resolved_base_url()
        if hasattr(self._window, "show"):
            try:
                self._window.show()
            except Exception:
                pass
        _navigate_to(self._window, base, f"{INFO_PATH}#aggiornamenti")
        return self._window

    def apri_guida(self, percorso: str = "") -> dict:
        """Apre la guida in una finestra separata, o la porta in primo piano sulla pagina chiesta."""
        global _guide_window
        if not _validate_guide_path(percorso):
            return {"errore": "Percorso della guida non valido."}
        base = self._resolved_base_url()
        target_route = f"/aiuto/{percorso}"
        with _guide_lock:
            existing = _guide_window
            if existing is None:
                if not base:
                    return {"errore": "Indirizzo locale non ancora disponibile."}
                import webview
                kwargs = {
                    "width": 460,
                    "height": 720,
                    "min_size": (360, 400),
                    "text_select": True,
                    "zoomable": True,
                    "js_api": self,
                }
                kwargs.update(_guide_window_position(self._window, webview, kwargs["width"], kwargs["height"]))
                if sys.platform == "win32":
                    ico_path = os.path.join(paths.project_root(), "rt.ico")
                    if os.path.isfile(ico_path):
                        try:
                            if "icon" in inspect.signature(webview.create_window).parameters:
                                kwargs["icon"] = ico_path
                        except (ValueError, TypeError):
                            pass
                win = webview.create_window("Guida di RT", f"{base}{target_route}", **kwargs)
                if hasattr(win, "events") and hasattr(win.events, "closed"):
                    win.events.closed += lambda: _clear_guide_window(win)
                _guide_window = win
                return {"ok": True}
        _navigate_to(existing, base, target_route)
        _show_side_window(existing, "Guida di RT")
        return {"ok": True}

    def apri_lavagna(self, lesson_id: int) -> dict:
        """Apre la lavagna della lezione in una finestra separata; se c'è già, passa a quella lezione."""
        global _board_window, _board_lesson
        if not isinstance(lesson_id, int) or isinstance(lesson_id, bool) or lesson_id < 1:
            return {"errore": "Lezione non valida."}
        base = self._resolved_base_url()
        if not base:
            return {"errore": "Indirizzo locale non ancora disponibile."}
        with _board_lock:
            existing = _board_window
            if existing is None:
                import webview
                kwargs = _board_place(self._window, webview)
                if "x" in kwargs and (screens := _screens(webview)):
                    kwargs["screen"] = screens[0]  # su Mac x e y partono dallo schermo indicato
                win = webview.create_window(BOARD_TITLE, f"{base}/lavagna/{lesson_id}", min_size=BOARD_MIN_SIZE,
                                            text_select=True, js_api=BoardWindowApi(self), **kwargs)
                win.events.closing += lambda: _save_board_place(win)
                win.events.closed += lambda: _clear_board_window(win)
                _board_window, _board_lesson = win, lesson_id
                return {"ok": True}
        self.segui_lavagna(lesson_id)
        _show_side_window(existing, BOARD_TITLE)
        return {"ok": True}

    def segui_lavagna(self, lesson_id: int) -> None:
        """Lo Studio ha aperto un'altra lezione: la finestra della lavagna, se c'è, la segue."""
        global _board_lesson
        if not isinstance(lesson_id, int) or isinstance(lesson_id, bool) or lesson_id < 1:
            return
        with _board_lock:
            win = _board_window
            if win is None or _board_lesson == lesson_id:
                return
            _board_lesson = lesson_id
        _navigate_to(win, self._resolved_base_url(), f"/lavagna/{lesson_id}")

    def badge(self, count: int) -> None:
        from rt import window_signals
        window_signals.badge(count)

    def notifica(self, titolo: str, testo: str, percorso: str | None = None) -> None:
        from rt import window_signals
        window_signals.notifica(titolo, testo, percorso=percorso, window=self._window, base_url=self._base_url)

    def riavvia_dopo_importazione(self) -> None:
        global _import_ready
        if _import_ready:
            _import_ready = False
            _restart_after_import(self._window)

    def mostra_esportazione(self) -> None:
        if _last_export_path and os.path.isfile(_last_export_path):
            from rt import window_reveal
            window_reveal.reveal([os.path.realpath(_last_export_path)])

    def chiave_backup(self, copia: bool = False) -> dict:
        """La chiave che apre le chiavi API del backup; con copia=True la mette negli appunti."""
        from rt.services import secrets_service
        try:
            key = secrets_service.backup_key()
            if not key:
                return {"errore": "Chiave non disponibile."}
            if copia:
                _copy_to_clipboard(key)
                return {"ok": True}
            return {"chiave": key}
        except Exception as exc:
            _log(f"Chiave del backup non disponibile: {type(exc).__name__}")
            return {"errore": "Non riesco a copiare la chiave." if copia else "Chiave non disponibile."}

    def usa_chiave_backup(self, chiave: str) -> dict:
        """Dopo un'importazione su un altro computer: riapre le chiavi API arrivate col backup."""
        from rt.security.secrets import SecretStoreError
        from rt.services import secrets_service
        try:
            secrets_service.use_backup_key(str(chiave or ""))
            return {"ok": True}
        except SecretStoreError as exc:
            return {"errore": str(exc)}
        except Exception as exc:
            _log(f"Chiave del backup non salvata: {type(exc).__name__}")
            return {"errore": "Non riesco a salvare la chiave."}

    def salva_copia_backup(self, percorso_snapshot: str) -> dict:
        from rt.services import backup_service
        import webview

        if not self._window:
            return {"errore": "Finestra non disponibile."}

        dest_root = os.path.realpath(backup_service.default_dest())
        target_path = os.path.realpath(os.path.expanduser(percorso_snapshot))
        name = os.path.basename(target_path)
        parent = os.path.dirname(target_path)
        if not (name.startswith(backup_service.BACKUP_PREFIX) and parent == dest_root and os.path.isdir(target_path)):
            return {"errore": "Percorso snapshot non valido."}

        save_name = f"{name}.rtdb"
        try:
            import webview
            dialog_type = webview.FileDialog.SAVE
            chosen = self._window.create_file_dialog(
                dialog_type,
                save_filename=save_name,
                file_types=("Collezione RT (*.rtdb)", "Archivio zip (*.zip)"),
            )
        except Exception as exc:
            _log(f"Errore create_file_dialog: {exc}")
            return {"errore": str(exc)}

        if not chosen:
            return {"annullato": True}
        if isinstance(chosen, (list, tuple)):
            chosen = chosen[0] if chosen else None
        if not chosen:
            return {"annullato": True}

        if not (chosen.lower().endswith(".rtdb") or chosen.lower().endswith(".zip")):
            chosen += ".rtdb"

        from rt import window_reveal
        if not _stream_backup(self._window, ["backup", "--export", target_path, "--to", chosen, "--progress-json"], tipo="copia",
                              on_success=lambda: window_reveal.saved([chosen])):
            return {"errore": "Un backup è già in corso."}
        return {"avviato": True}

    def condividi(self, percorso_api: str) -> dict:
        """Scarica una risorsa di export dall'API e apre il menu di condivisione nativo (macOS)."""
        import requests
        from rt.api import auth

        if not isinstance(percorso_api, str) or not (
            (percorso_api.startswith("/api/v1/lessons/") and "/export?" in percorso_api)
            or re.fullmatch(r"/api/v1/lesson-exports/recent/[A-Za-z0-9_-]+/file", percorso_api)
        ):
            return {"errore": "Percorso non ammesso per la condivisione."}

        base = self._base_url.rstrip('/')
        url = f"{base}{percorso_api}"
        http = requests.Session()
        try:
            # Il token salvato può mancare (es. archivio dei segreti di un altro Mac dopo un ripristino):
            # allora si apre una sessione con un codice monouso, come il link di accesso del browser.
            token = auth.saved_token()
            if token:
                http.headers["Authorization"] = f"Bearer {token}"
            else:
                http.get(f"{base}/login", params={"code": auth.create_login_code()}, allow_redirects=False, timeout=15)
        except Exception:
            pass

        try:
            resp = http.get(url, timeout=60)
            if not resp.ok:
                try:
                    data = resp.json()
                    err = data.get("error", {}).get("message") or f"Errore server ({resp.status_code})"
                except Exception:
                    err = f"Errore server ({resp.status_code})"
                return {"errore": err}
        except Exception as exc:
            return {"errore": f"Download fallito: {exc}"}

        disposition = getattr(resp, "headers", {}).get("Content-Disposition") or getattr(resp, "headers", {}).get("content-disposition") or ""
        filename = ""
        m = re.search(r"filename\*=UTF-8''([^;]+)", disposition, re.IGNORECASE)
        if m:
            try:
                filename = urllib.parse.unquote(m.group(1))
            except Exception:
                filename = m.group(1)
        if not filename:
            m = re.search(r'filename="?([^";]+)"?', disposition, re.IGNORECASE)
            if m:
                filename = m.group(1)
        if not filename:
            filename = "lezione.rt"

        temp_dir = tempfile.mkdtemp(prefix="rt-condividi-")
        _condividi_temp_dirs.append(temp_dir)
        file_path = os.path.join(temp_dir, filename)
        try:
            with open(file_path, "wb") as f:
                f.write(resp.content)
        except Exception as exc:
            return {"errore": f"Impossibile salvare il file temporaneo: {exc}"}

        if sys.platform != "darwin":
            return {"errore": "Condivisione non supportata su questo sistema operativo."}

        try:
            from AppKit import NSSharingServicePicker
            from Foundation import NSURL, NSMakeRect
            from PyObjCTools import AppHelper
        except ImportError:
            return {"errore": "AppKit non disponibile per la condivisione."}

        def _open_picker():
            try:
                file_url = NSURL.fileURLWithPath_(file_path)
                picker = NSSharingServicePicker.alloc().initWithItems_([file_url])
                native = getattr(self._window, "native", None)
                content_view = getattr(native, "contentView", None)
                view = content_view() if callable(content_view) else getattr(native, "contentView", None)
                if view is not None:
                    bounds = view.bounds() if callable(getattr(view, "bounds", None)) else getattr(view, "bounds", None)
                    w = bounds.size.width if hasattr(bounds, "size") else 800
                    h = bounds.size.height if hasattr(bounds, "size") else 600
                    rect = NSMakeRect(w - 150, h - 40, 100, 30)
                    picker.showRelativeToRect_ofView_preferredEdge_(rect, view, 3)
            except Exception as exc:
                _log(f"Errore apertura picker condivisione: {exc}")

        AppHelper.callAfter(_open_picker)
        return {"ok": True}

    def salva_esportazione(self, job_id: str) -> dict:
        """Salva tutti i singoli file di un job di esportazione in una cartella scelta dall'utente."""
        if not self._window:
            return {"errore": "Finestra non disponibile."}
        from rt.services.api_jobs import exports_root
        from rt.api.jobs import queue
        info = queue().get(job_id)
        job_dir = os.path.join(exports_root(), os.path.basename(job_id))
        if not os.path.isdir(job_dir):
            return {"errore": "Esportazione non trovata."}

        main_zip = (info.result or {}).get("file") if info else None
        files = (info.result or {}).get("files") if info else None
        if not files:
            files = [f for f in sorted(os.listdir(job_dir)) if f != main_zip and not f.startswith(".")]

        if not files:
            return {"errore": "Nessun file da salvare."}

        try:
            import webview
            dialog_type = getattr(getattr(webview, "FileDialog", None), "FOLDER", getattr(webview, "FOLDER_DIALOG", 20))
            chosen = self._window.create_file_dialog(dialog_type)
        except Exception as exc:
            _log(f"Errore create_file_dialog: {exc}")
            return {"errore": str(exc)}

        if not chosen:
            return {"annullato": True}
        if isinstance(chosen, (list, tuple)):
            chosen = chosen[0] if chosen else None
        if not chosen or not os.path.isdir(chosen):
            return {"annullato": True}

        copied = []
        for fname in files:
            src = os.path.join(job_dir, fname)
            if os.path.isfile(src):
                copied.append(shutil.copy2(src, os.path.join(chosen, fname)))
        from rt import window_reveal
        window_reveal.saved(copied)

        _cleanup_share_dirs()
        shutil.rmtree(job_dir, ignore_errors=True)
        return {"ok": True, "count": len(files)}

    def condividi_esportazione(self, job_id: str) -> dict:
        """Condivide tutti i singoli file di un job di esportazione aprendo il picker nativo (macOS)."""
        if sys.platform != "darwin":
            return {"errore": "Condivisione non supportata su questo sistema operativo."}

        from rt.services.api_jobs import exports_root
        from rt.api.jobs import queue
        info = queue().get(job_id)
        job_dir = os.path.join(exports_root(), os.path.basename(job_id))
        if not os.path.isdir(job_dir):
            return {"errore": "Esportazione non trovata."}

        main_zip = (info.result or {}).get("file") if info else None
        files = (info.result or {}).get("files") if info else None
        if not files:
            files = [f for f in sorted(os.listdir(job_dir)) if f != main_zip and not f.startswith(".")]

        if not files:
            return {"errore": "Nessun file da condividere."}

        _cleanup_share_dirs()
        temp_dir = tempfile.mkdtemp(prefix="rt-condividi-")
        _condividi_temp_dirs.append(temp_dir)

        copied = []
        for fname in files:
            src = os.path.join(job_dir, fname)
            if os.path.isfile(src):
                dst = os.path.join(temp_dir, fname)
                shutil.copy2(src, dst)
                copied.append(dst)

        if not copied:
            return {"errore": "Nessun file da condividere."}

        try:
            from AppKit import NSSharingServicePicker
            from Foundation import NSURL, NSMakeRect
            from PyObjCTools import AppHelper
        except ImportError:
            return {"errore": "AppKit non disponibile per la condivisione."}

        def _open_picker():
            try:
                file_urls = [NSURL.fileURLWithPath_(p) for p in copied]
                picker = NSSharingServicePicker.alloc().initWithItems_(file_urls)
                native = getattr(self._window, "native", None)
                content_view = getattr(native, "contentView", None)
                view = content_view() if callable(content_view) else getattr(native, "contentView", None)
                if view is not None:
                    bounds = view.bounds() if callable(getattr(view, "bounds", None)) else getattr(view, "bounds", None)
                    w = bounds.size.width if hasattr(bounds, "size") else 800
                    h = bounds.size.height if hasattr(bounds, "size") else 600
                    rect = NSMakeRect(w - 150, h - 40, 100, 30)
                    picker.showRelativeToRect_ofView_preferredEdge_(rect, view, 3)
            except Exception as exc:
                _log(f"Errore apertura picker condivisione: {exc}")

        AppHelper.callAfter(_open_picker)
        return {"ok": True}

    def pulisci_condivisione(self) -> dict:
        """Pulisce le cartelle temporanee create per la condivisione."""
        _cleanup_share_dirs()
        return {"ok": True}

    def stato_microfono(self) -> str:
        from rt import window_permissions
        return window_permissions.mic_status() if sys.platform == "darwin" else "unknown"

    def richiedi_microfono(self) -> dict:
        from rt import window_permissions
        return window_permissions.request_mic_sync()

    def stato_permessi(self) -> dict:
        from rt import window_permissions
        return window_permissions.permissions_status()

    def apri_impostazioni_sistema(self, chiave: str) -> dict:
        from rt import window_permissions
        return window_permissions.open_system_settings(chiave)

    def set_zoom(self, factor: float) -> dict:
        """Imposta il fattore di zoom nativo della webview (macOS WKWebView, Windows WebView2)."""
        try:
            factor = float(factor)
        except (TypeError, ValueError):
            return {"errore": "Fattore di zoom non valido."}

        factor = max(0.5, min(3.0, factor))

        if not self._window:
            return {"ok": False, "errore": "Finestra non disponibile."}

        native = getattr(self._window, "native", None)

        if sys.platform == "darwin":
            wv = None
            if native is not None:
                if hasattr(native, "webview"):
                    wv = native.webview
                elif hasattr(native, "contentView"):
                    cv = native.contentView
                    view = cv() if callable(cv) else cv
                    if hasattr(view, "setPageZoom_"):
                        wv = view
                    elif hasattr(view, "subviews"):
                        subviews = view.subviews() if callable(view.subviews) else view.subviews
                        for sv in subviews or []:
                            if hasattr(sv, "setPageZoom_"):
                                wv = sv
                                break
            if wv is None and hasattr(self._window, "webview"):
                wv = self._window.webview

            if wv is not None and hasattr(wv, "setPageZoom_"):
                try:
                    from PyObjCTools import AppHelper
                    AppHelper.callAfter(lambda: wv.setPageZoom_(factor))
                except Exception:
                    wv.setPageZoom_(factor)
                return {"ok": True, "factor": factor}
            elif native is not None and hasattr(native, "setPageZoom_"):
                native.setPageZoom_(factor)
                return {"ok": True, "factor": factor}

        if sys.platform == "win32":
            # Il controllo WebView2 si tocca solo dal thread dell'interfaccia: le chiamate della
            # js_api arrivano da un altro thread e un accesso diretto blocca la finestra.
            webview = getattr(native, "webview", None) if native is not None else None
            if webview is None:
                return {"ok": False, "errore": "Zoom non disponibile."}

            def apply():
                try:
                    webview.ZoomFactor = factor
                except Exception as exc:
                    _log(f"Zoom non applicato: {exc}")
            try:
                from System import Action
                native.BeginInvoke(Action(apply))
            except Exception as exc:
                _log(f"Zoom non applicato: {exc}")
                return {"ok": False, "errore": "Zoom non disponibile."}
            return {"ok": True, "factor": factor}

        if hasattr(self._window, "set_zoom"):
            self._window.set_zoom(factor)
            return {"ok": True, "factor": factor}
        if hasattr(native, "set_zoom"):
            native.set_zoom(factor)
            return {"ok": True, "factor": factor}

        return {"ok": True, "factor": factor}

    def nuovo_accesso(self) -> dict:
        """Crea un codice monouso per il rientro automatico nella finestra dell'app."""
        try:
            from rt.api import auth
            return {"login_code": auth.create_login_code()}
        except Exception as exc:
            _log(f"Nuovo accesso non creato: {exc}")
            return {"errore": str(exc)}

    def azioni_avanzate(self) -> list[str]:
        """Nomi delle azioni avanzate disponibili su questo sistema (contratto Impostazioni)."""
        return [
            name for name in ADVANCED_ACTIONS
            if name != "controlla_permessi" or sys.platform in ("darwin", "win32")
        ]

    def azione_avanzata(self, nome: str) -> dict:
        """Esegue un'azione della sezione Avanzate riusando le funzioni del menu nativo."""
        if nome not in ADVANCED_ACTIONS:
            return {"ok": False, "messaggio": f"Azione sconosciuta: {nome}"}
        if nome == "controlla_permessi" and sys.platform not in ("darwin", "win32"):
            return {"ok": False, "messaggio": "Controllo permessi non disponibile su questo sistema."}
        window_required = {
            "backup", "esporta_tutto", "importa", "ripristina_pre_aggiornamento",
            "diagnostica", "controlla_permessi", "copia_token", "scollega_dispositivi", "esci",
        }
        if nome in window_required and not self._window:
            return {"ok": False, "messaggio": "Finestra non disponibile."}
        try:
            actions = {
                "apri_cartella_dati": lambda: _open_path(paths.data_dir()),
                "mostra_registri": lambda: _open_path(paths.sub_dir("logs", create=True)),
                "backup": lambda: _maintenance(self._window, "backup"),
                "esporta_tutto": lambda: _export_collection(self._window),
                "importa": lambda: _import_collection(self._window, self._base_url),
                "ripristina_pre_aggiornamento": lambda: _restore_pre_update(self._window, self._base_url),
                "diagnostica": lambda: _maintenance(self._window, "doctor"),
                "controlla_permessi": lambda: _check_permissions(self._window, self._base_url),
                "copia_token": lambda: _copy_token(self._window),
                "scollega_dispositivi": lambda: _disconnect_other_devices(self._window, self._base_url),
                "apri_nel_browser": lambda: _open_in_browser(self._base_url),
                "esci": lambda: _quit_rt(self._window, self._base_url),
            }
            prev_ui = getattr(_ui_action_tls, "active", False)
            _ui_action_tls.active = True
            try:
                res = actions[nome]()
            finally:
                _ui_action_tls.active = prev_ui
            return res if isinstance(res, dict) else {"ok": True}
        except Exception as exc:
            _log(f"Azione avanzata '{nome}' non riuscita: {exc}")
            return {"ok": False, "messaggio": str(exc)}

    def conferma_azione(self, azione: str, percorso: str) -> dict:
        """Completa esportazione o importazione già confermata nel dialogo in pagina (senza modali nativi)."""
        if not self._window:
            return {"ok": False, "errore": "Finestra non disponibile."}
        if not percorso or not isinstance(percorso, str):
            return {"ok": False, "errore": "Percorso non valido."}
        if azione == "esporta_tutto":
            from rt import window_reveal
            started = _stream_backup(
                self._window, ["export", percorso, "--yes", "--json"], tipo="esporta",
                on_success=lambda: window_reveal.saved([percorso]),
            )
            return {"ok": True} if started else {"ok": False, "errore": "Un trasferimento è già in corso."}
        if azione == "importa":
            def stop():
                from rt.desktop import stop_background
                from rt.db.engine import reset_database_cache
                stop_background(self._base_url)
                reset_database_cache()

            def ready():
                global _import_ready
                _import_ready = True

            started = _stream_backup(
                self._window, ["restore", percorso, "--yes", "--json"], tipo="importa",
                before_start=stop, on_success=ready, on_failure=ready,
            )
            return {"ok": True} if started else {"ok": False, "errore": "Un trasferimento è già in corso."}
        return {"ok": False, "errore": f"Azione non supportata: {azione}"}

    def copia_diagnostica(self) -> dict:
        """Copia negli appunti versione, piattaforma e ultime righe dei registri di avvio/API/worker."""
        try:
            text = collect_diagnostic_text()
            _copy_to_clipboard(text)
            return {"ok": True}
        except Exception as exc:
            _log(f"Copia diagnostica non riuscita: {exc}")
            return {"ok": False, "messaggio": str(exc)}


def _tail_lines(path: str, limit: int = 60) -> list[str]:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()
        return lines[-limit:]
    except OSError:
        return []


def collect_diagnostic_text() -> str:
    """Raccoglie informazioni essenziali e ultime righe di desktop.log, api.log e worker.log."""
    from rt.services.debug_bundle import mask_secrets, rt_header

    logs_dir = os.path.join(paths.data_dir(), "logs")
    sections = rt_header()
    for fname, limit in (("desktop.log", 60), ("api.log", 60), ("worker.log", 40)):
        tail = _tail_lines(os.path.join(logs_dir, fname), limit=limit)
        sections.append(f"\n--- {fname} ---")
        sections.append("\n".join(tail) if tail else "(vuoto o assente)")
    return mask_secrets("\n".join(sections))


def _is_shift_pressed() -> bool:
    """True se il tasto Shift è tenuto premuto durante l'avvio."""
    if sys.platform == "win32":
        try:
            return bool(ctypes.windll.user32.GetAsyncKeyState(0x10) & 0x8000)
        except Exception:
            return False
    if sys.platform == "darwin":
        try:
            import AppKit
            return bool(AppKit.NSEvent.modifierFlags() & AppKit.NSEventModifierFlagShift)
        except Exception:
            return False
    return False


def _window_background() -> Optional[str]:
    """Colore della finestra prima che WebView2 disegni la pagina (Windows): con il bianco di base
    la finestra resta bianca per qualche secondo sui PC lenti. Stesso fondo dello splash, chiaro
    o scuro come Windows. None altrove (il fondo di base va bene)."""
    if sys.platform != "win32":
        return None
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize") as key:
            light, _ = winreg.QueryValueEx(key, "AppsUseLightTheme")
        return "#fafafa" if light else "#141414"
    except Exception:
        return "#fafafa"


def build_splash_html(
    first_open: bool = False,
    show_details: bool = False,
    initial_phase: str = "Avvio il motore…",
) -> str:
    """Pagina HTML statica locale per la schermata di avvio stile app Adobe."""
    import html as html_lib
    phase_esc = html_lib.escape(initial_phase)
    first_style = "" if first_open else "display:none;"
    details_style = "display:block;" if show_details else "display:none;"
    details_label = "Nascondi dettagli" if show_details else "Dettagli"
    return f"""<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>RT</title>
<style>
  :root {{
    color-scheme: light dark;
    --bg: #fafafa;
    --card: #ffffff;
    --fg: #171717;
    --muted: #666666;
    --border: #e5e5e5;
    --accent: #19a07f;
    --danger: #c62828;
    --danger-bg: #fdecea;
  }}
  @media (prefers-color-scheme: dark) {{
    :root {{
      --bg: #141414;
      --card: #1c1c1c;
      --fg: #f3f3f3;
      --muted: #a3a3a3;
      --border: #2e2e2e;
      --danger: #f87171;
      --danger-bg: #2f1515;
    }}
  }}
  * {{ box-sizing: border-box; }}
  html, body {{
    margin: 0; height: 100%; background: var(--bg); color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }}
  body {{
    display: flex; align-items: center; justify-content: center; padding: 24px;
  }}
  .wrap {{
    width: 100%; max-width: 460px; text-align: center;
  }}
  .logo {{
    width: 88px; height: 88px; margin: 0 auto 20px; border-radius: 20px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, .14);
  }}
  .phase {{
    font-size: 16px; font-weight: 600; margin: 0 0 8px;
  }}
  .first-open {{
    font-size: 13px; color: var(--muted); margin: 0 0 16px;
  }}
  .bar {{
    width: 220px; height: 4px; margin: 14px auto 16px; border-radius: 999px;
    background: var(--border); overflow: hidden; position: relative;
  }}
  .bar-fill {{
    position: absolute; top: 0; bottom: 0; width: 42%; border-radius: 999px;
    background: var(--accent); animation: slide 1.2s ease-in-out infinite;
  }}
  @keyframes slide {{
    0% {{ left: -42%; }}
    100% {{ left: 100%; }}
  }}
  .link-btn {{
    background: none; border: none; padding: 4px 8px; font-size: 13px;
    color: var(--muted); text-decoration: underline; cursor: pointer;
  }}
  .link-btn:hover {{ color: var(--fg); }}
  .details {{
    margin-top: 14px; text-align: left; background: var(--card);
    border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px;
    max-height: 200px; overflow-y: auto; font-size: 12px; line-height: 1.45;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: var(--muted); white-space: pre-wrap;
  }}
  .error-box {{
    display: none; margin-top: 14px; text-align: left; background: var(--danger-bg);
    border: 1px solid var(--danger); border-radius: 10px; padding: 12px;
    font-size: 13px; color: var(--danger);
  }}
  .diag-row {{ margin-top: 10px; display: flex; align-items: center; gap: 10px; }}
  .copy-btn {{
    background: var(--fg); color: var(--bg); border: none; border-radius: 8px;
    padding: 7px 12px; font-size: 13px; font-weight: 500; cursor: pointer;
  }}
  .copy-status {{ font-size: 12px; color: var(--muted); }}
</style>
</head>
<body>
  <main class="wrap">
    <svg class="logo" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" aria-label="RT">
      <rect width="32" height="32" rx="7" fill="#171717"/>
      <text x="7" y="23" font-family="Helvetica,Arial,sans-serif" font-size="19" font-weight="700" fill="#fff">rt</text>
      <circle cx="26" cy="21" r="2.4" fill="#19a07f"/>
    </svg>
    <p id="rt-phase" class="phase">{phase_esc}</p>
    <p id="rt-first-open" class="first-open" style="{first_style}">La prima apertura richiede circa un minuto</p>
    <div id="rt-bar" class="bar"><div class="bar-fill"></div></div>
    <button id="rt-details-toggle" class="link-btn" type="button">{details_label}</button>
    <div id="rt-error-box" class="error-box" role="alert">
      <div id="rt-error-msg"></div>
      <div class="diag-row">
        <button id="rt-copy-diag" class="copy-btn" type="button">Copia diagnostica</button>
        <span id="rt-copy-status" class="copy-status"></span>
      </div>
    </div>
    <pre id="rt-details" class="details" style="{details_style}"></pre>
  </main>
  <script>
    (function() {{
      var toggle = document.getElementById('rt-details-toggle');
      var details = document.getElementById('rt-details');
      var phaseEl = document.getElementById('rt-phase');
      var firstEl = document.getElementById('rt-first-open');
      var barEl = document.getElementById('rt-bar');
      var errBox = document.getElementById('rt-error-box');
      var errMsg = document.getElementById('rt-error-msg');
      var copyBtn = document.getElementById('rt-copy-diag');
      var copyStatus = document.getElementById('rt-copy-status');
      function setOpen(open) {{
        details.style.display = open ? 'block' : 'none';
        toggle.textContent = open ? 'Nascondi dettagli' : 'Dettagli';
      }}
      toggle.addEventListener('click', function() {{
        setOpen(details.style.display === 'none');
      }});
      copyBtn.addEventListener('click', function() {{
        var api = window.pywebview && window.pywebview.api;
        if (!api || !api.copia_diagnostica) {{
          copyStatus.textContent = 'Diagnostica non disponibile.';
          return;
        }}
        api.copia_diagnostica().then(function(res) {{
          copyStatus.textContent = (res && res.ok) ? 'Diagnostica copiata negli appunti.' : ((res && res.messaggio) || 'Copia non riuscita.');
        }}).catch(function() {{
          copyStatus.textContent = 'Copia non riuscita.';
        }});
      }});
      window.__rtSplashUpdate = function(data) {{
        if (!data) return;
        if (data.phase) phaseEl.textContent = data.phase;
        if (typeof data.firstOpen === 'boolean') firstEl.style.display = data.firstOpen ? 'block' : 'none';
        if (data.showDetails) setOpen(true);
        if (Array.isArray(data.lines) && data.lines.length) {{
          details.textContent = data.lines.join('\\n');
          details.scrollTop = details.scrollHeight;
        }}
      }};
      window.__rtSplashError = function(data) {{
        barEl.style.display = 'none';
        phaseEl.textContent = 'RT non risponde';
        errMsg.textContent = (data && data.message) || 'Avvio non riuscito.';
        errBox.style.display = 'block';
        setOpen(true);
        if (data && Array.isArray(data.lines) && data.lines.length) {{
          details.textContent = data.lines.join('\\n');
        }}
      }};
    }})();
  </script>
</body>
</html>"""


_condividi_temp_dirs: list[str] = []


def _cleanup_share_dirs():
    for d in _condividi_temp_dirs:
        shutil.rmtree(d, ignore_errors=True)
    _condividi_temp_dirs.clear()


def _cleanup_old_share_dirs():
    now = time.time()
    tmp = tempfile.gettempdir()
    try:
        for entry in os.listdir(tmp):
            if entry.startswith("rt-condividi-"):
                full = os.path.join(tmp, entry)
                try:
                    if os.path.isdir(full) and (now - os.path.getmtime(full) > 86400):
                        shutil.rmtree(full, ignore_errors=True)
                except OSError:
                    pass
    except OSError:
        pass


atexit.register(_cleanup_share_dirs)
_cleanup_old_share_dirs()


_backup_lock = threading.Lock()
_backup_running = False


def _stream_backup(window, args: list[str], tipo: str = "backup", *, before_start=None, on_success=None,
                   on_failure=None) -> bool:
    global _backup_running
    with _backup_lock:
        if _backup_running:
            # Un backup o una copia è già in corso: il popup resta su quello, il nuovo non parte.
            if not _is_ui_action():
                _notice(window, "Un backup è già in corso.")
            return False
        _backup_running = True

    def work():
        global _backup_running
        has_client = False
        fallback_lines = []
        last_sent_time = 0.0
        pending_event = None

        def send_event(event: dict, immediate: bool = False):
            nonlocal has_client, last_sent_time, pending_event
            event.setdefault("tipo", tipo)
            now = time.monotonic()
            if not immediate and (now - last_sent_time < 0.1):
                pending_event = event
                return
            pending_event = None
            last_sent_time = now
            try:
                res = window.evaluate_js(f"Boolean(window.__rtBackup && (window.__rtBackup({json.dumps(event)}), true))")
                if res:
                    has_client = True
            except Exception as exc:
                _log(f"evaluate_js errore: {exc}")

        try:
            send_event({"inizio": True, "tipo": tipo}, immediate=True)

            if before_start:
                before_start()
            cmd = [sys.executable, os.path.join(paths.project_root(), "bin", "rt"), *args]
            kwargs = {}
            if sys.platform == "win32":
                kwargs["creationflags"] = 0x08000000
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env={**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"},
                **kwargs,
            )

            final_event_sent = False
            succeeded = False
            for line in iter(proc.stdout.readline, ""):
                line = line.strip()
                if not line:
                    continue
                try:
                    event = json.loads(line)
                except Exception:
                    fallback_lines.append(line)
                    continue

                if "fine" in event or "errore" in event:
                    succeeded = bool(event.get("fine"))
                    if succeeded and tipo == "esporta":
                        global _last_export_path
                        _last_export_path = event.get("percorso")
                    if pending_event:
                        send_event(pending_event, immediate=True)
                    send_event(event, immediate=True)
                    final_event_sent = True
                    if not has_client:
                        if "riepilogo" in event:
                            _notice(window, "\n".join(event["riepilogo"]))
                        elif "errore" in event:
                            _notice(window, event["errore"])
                else:
                    send_event(event, immediate=False)

            proc.wait()
            if proc.returncode == 0 and succeeded and on_success:
                on_success()
            elif on_failure:
                on_failure()
            if pending_event and not final_event_sent:
                send_event(pending_event, immediate=True)

            if proc.returncode != 0 and not final_event_sent:
                err_msg = "\n".join(fallback_lines).strip() or "Operazione non riuscita."
                send_event({"errore": err_msg, "tipo": tipo}, immediate=True)
                if not has_client:
                    _notice(window, err_msg)
        except Exception as exc:
            _log(f"Backup {tipo} eccezione: {exc}")
            if on_failure:
                try:
                    on_failure()
                except Exception as failure_exc:
                    _log(f"Backup {tipo}: on_failure non riuscito: {failure_exc}")
            send_event({"errore": str(exc), "tipo": tipo}, immediate=True)
            if not has_client:
                _notice(window, str(exc))
        finally:
            with _backup_lock:
                _backup_running = False

    threading.Thread(target=work, name=f"rt-stream-{tipo}", daemon=True).start()
    return True


def _run_doctor_report() -> dict:
    """Esegue la diagnostica, salva diagnostica.txt e restituisce un riassunto strutturato."""
    from rt.services.doctor_service import FAIL, OK, WARN, run_checks, summary

    checks = run_checks()
    worst = summary(checks)
    icons = {OK: "✅", WARN: "⚠️ ", FAIL: "❌"}
    lines = []
    for c in checks:
        lines.append(f"{icons[c.status]} {c.name}: {c.message}")
        if c.fix and c.status != OK:
            lines.append(f"   → {c.fix}")
    lines.append("")
    lines.append({
        None: "Tutto a posto.",
        WARN: "Funziona, con qualche avviso.",
        FAIL: "Ci sono problemi da sistemare (vedi →).",
    }[worst])
    target = os.path.join(paths.sub_dir("logs", create=True), "diagnostica.txt")
    with open(target, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")
    _open_path(target)
    problems = [c for c in checks if c.status != OK]
    fail_count = sum(1 for c in checks if c.status == FAIL)
    warn_count = sum(1 for c in checks if c.status == WARN)
    if not problems:
        riassunto = "Tutto a posto"
    else:
        labels = [f"{c.name}: {c.message}" for c in problems[:3]]
        extra = f" (+{len(problems) - 3})" if len(problems) > 3 else ""
        if fail_count:
            count_label = "1 problema" if fail_count == 1 else f"{fail_count} problemi"
        else:
            count_label = "1 avviso" if warn_count == 1 else f"{warn_count} avvisi"
        riassunto = f"{count_label}: {'; '.join(labels)}{extra}"
    return {
        "ok": True,
        "diagnostica": {
            "status": worst or OK,
            "riassunto": riassunto,
            "percorso": target,
            "controlli": [c.as_dict() for c in checks],
        },
    }


def _maintenance(window, command: str):
    if command == "backup":
        started = _stream_backup(window, ["backup", "--progress-json"], tipo="backup")
        if _is_ui_action() and not started:
            return {"ok": False, "errore": "Un backup è già in corso."}
        return {"ok": True} if _is_ui_action() else None

    if command == "doctor" and _is_ui_action():
        try:
            return _run_doctor_report()
        except Exception as exc:
            _log(f"doctor: {exc}")
            return {"ok": False, "errore": str(exc)}

    def work():
        try:
            result = _command(command)
            output = result.stdout + result.stderr
            if command == "doctor":
                target = os.path.join(paths.sub_dir("logs", create=True), "diagnostica.txt")
                with open(target, "w", encoding="utf-8", newline="\n") as f:
                    f.write(output)
                _open_path(target)
                return
            if result.returncode:
                raise RuntimeError(output.strip() or f"{command} non riuscito.")
            _notice(window, output.strip())
        except Exception as exc:
            _log(f"{command}: {exc}")
            _notice(window, str(exc))
    threading.Thread(target=work, name=f"rt-{command}", daemon=True).start()


def _check_permissions(window, base_url: str = ""):
    from rt import window_permissions
    try:
        window_permissions.check(window, base_url)
    except Exception as exc:
        _log(f"Controllo dei permessi non riuscito: {exc}")
        if _is_ui_action():
            return {"ok": False, "errore": f"Non riesco a controllare i permessi: {exc}"}
        _notice(window, f"Non riesco a controllare i permessi: {exc}")


def _copy_to_clipboard(text: str) -> None:
    if sys.platform == "darwin":
        from AppKit import NSPasteboard, NSPasteboardTypeString
        board = NSPasteboard.generalPasteboard()
        board.clearContents()
        if not board.setString_forType_(text, NSPasteboardTypeString):
            raise RuntimeError("appunti non disponibili")
    elif sys.platform == "win32":
        subprocess.run(["clip"], input=text.encode("utf-16-le"), check=True, creationflags=0x08000000)
    else:
        raise RuntimeError("appunti non disponibili su questo sistema")


def _copy_token(window):
    from rt.api import auth
    token = auth.saved_token()
    if not token:
        msg = ("Il token attuale non è salvato, quindi non posso copiarlo (è stato creato da "
               "una versione precedente di RT o senza portachiavi). Esegui 'rt api --reset-token' "
               "nel Terminale per generarne uno nuovo.")
        if _is_ui_action():
            return {"ok": False, "errore": msg}
        _notice(window, msg)
        return
    try:
        _copy_to_clipboard(token)
    except Exception as exc:
        _log(f"Token non copiato: {exc}")
        if _is_ui_action():
            return {"ok": False, "errore": f"Non riesco a copiare il token negli appunti: {exc}"}
        _notice(window, f"Non riesco a copiare il token negli appunti: {exc}")
        return
    if _is_ui_action():
        return {"ok": True, "copiato": True}
    _notice(window, "Token copiato negli appunti.")


def _disconnect_other_devices(window, base_url: str):
    from rt.api import auth
    via_ui = _is_ui_action()
    if not via_ui and not window.create_confirmation_dialog(
            "Scollega gli altri dispositivi",
            "Telefoni e browser collegati dovranno inquadrare un nuovo QR. Continuare?"):
        return
    try:
        removed = auth.drop_other_sessions(None)
    except Exception as exc:
        _log(f"Altri dispositivi non scollegati: {exc}")
        if via_ui:
            return {"ok": False, "errore": f"Non riesco a scollegare gli altri dispositivi: {exc}"}
        _notice(window, f"Non riesco a scollegare gli altri dispositivi: {exc}")
        return
    msg = "Altri dispositivi scollegati." if removed else "Nessun altro dispositivo collegato."
    if via_ui:
        return {"ok": True, "messaggio": msg, "login_code": auth.create_login_code()}
    _notice(window, msg)
    # La sessione di questa finestra non è leggibile dal processo nativo: si riapre con un link monouso.
    window.load_url(f"{base_url}/login?code={auth.create_login_code()}&app=1")


def _guide_slugify(text: str) -> str:
    nfd = unicodedata.normalize("NFD", text)
    no_accents = "".join(c for c in nfd if unicodedata.category(c) != "Mn")
    hyphenated = re.sub(r"[^a-z0-9]+", "-", no_accents.lower())
    return hyphenated.strip("-")


def _navigate_to(window, base_url: str, route: str) -> None:
    """Naviga dentro l'app senza ricaricare la pagina; ripiega su load_url se l'app non risponde."""
    try:
        if window.evaluate_js(f"Boolean(window.rtNavigate && (window.rtNavigate({json.dumps(route)}), true))"):
            return
    except Exception as exc:
        _log(f"Navigazione interna non riuscita: {exc}")
    window.load_url(f"{base_url}{route}")


def _open_guide(window, base_url: str, route: str, api=None) -> dict:
    """Apre la guida nella finestra dedicata, convertendo le rotte /guida del menu Aiuto."""
    percorso = _guide_route_to_percorso(route)
    target_api = api
    if target_api is None:
        js_api = getattr(window, "js_api", None)
        if isinstance(js_api, DesktopApi):
            target_api = js_api
        else:
            target_api = DesktopApi(window, base_url=base_url)
    return target_api.apri_guida(percorso)


def _build_guide_menu(window, base_url: str, api=None):
    from webview.menu import Menu, MenuAction
    import yaml

    items = [
        MenuAction("Cerca nella guida…", lambda: _open_guide(window, base_url, "/guida?cerca=1", api=api))
    ]

    guide_dir = os.path.join(paths.project_root(), "docs", "guida")
    index_file = os.path.join(guide_dir, "indice.yml")
    file_order = []
    if os.path.isfile(index_file):
        try:
            with open(index_file, "r", encoding="utf-8") as f:
                data = yaml.safe_load(f)
                if isinstance(data, list):
                    for entry in data:
                        if isinstance(entry, dict) and "file" in entry:
                            file_order.append(str(entry["file"]))
                        elif isinstance(entry, str):
                            file_order.append(entry)
        except Exception:
            pass

    if not file_order and os.path.isdir(guide_dir):
        file_order = sorted(
            [f[:-3] for f in os.listdir(guide_dir) if f.endswith(".md") and f not in ("COME-MODIFICARE.md", "STILE.md")]
        )

    for slug in file_order:
        md_path = os.path.join(guide_dir, f"{slug}.md")
        if not os.path.isfile(md_path):
            continue
        page_title = slug
        sections = []
        try:
            with open(md_path, "r", encoding="utf-8") as f:
                for line in f:
                    trimmed = line.strip()
                    if trimmed.startswith("# ") and page_title == slug:
                        page_title = trimmed[2:].strip()
                    elif trimmed.startswith("## "):
                        sec_title = trimmed[3:].strip()
                        if sec_title:
                            anchor = _guide_slugify(sec_title)
                            sections.append((sec_title, anchor))
        except Exception:
            continue

        page_actions = []
        for sec_title, anchor in sections:
            route = f"/guida/{slug}#{anchor}" if slug != "index" else f"/guida#{anchor}"
            def make_handler(target_route):
                return lambda: _open_guide(window, base_url, target_route, api=api)
            page_actions.append(MenuAction(sec_title, make_handler(route)))

        if page_actions:
            items.append(Menu(page_title, page_actions))
        else:
            route = f"/guida/{slug}" if slug != "index" else "/guida"
            items.append(MenuAction(page_title, lambda r=route: _open_guide(window, base_url, r, api=api)))

    return Menu("Aiuto", items)


def _menu(window, base_url: str, api=None):
    from webview.menu import Menu, MenuAction, MenuSeparator

    def _base() -> str:
        target_api = api or getattr(window, "js_api", None)
        val = getattr(target_api, "_base_url", "") if target_api else ""
        resolved = val if isinstance(val, str) and val else base_url
        return resolved.rstrip("/")

    def _open_update():
        target_api = api or getattr(window, "js_api", None)
        if target_api and hasattr(target_api, "apri_aggiornamento"):
            target_api.apri_aggiornamento()
        else:
            DesktopApi(window, base_url=_base()).apri_aggiornamento()

    def quit_rt():
        _quit_rt(window, _base())

    def browser():
        _open_in_browser(_base())

    # pywebview 6.2.1 inserisce __app__ nel menu dell'applicazione su macOS.
    actions = []
    if sys.platform == "win32":
        actions.append(MenuAction("Informazioni su RT", lambda: window.load_url(_base() + INFO_PATH)))
    actions.extend([
        MenuAction("Controlla aggiornamenti…", _open_update),
        MenuSeparator(),
        MenuAction("Apri cartella dati", lambda: _open_path(paths.data_dir())),
        MenuAction("Mostra registri", lambda: _open_path(paths.sub_dir("logs", create=True))),
        MenuAction("Backup…", lambda: _maintenance(window, "backup")),
        MenuAction("Esporta tutto…", lambda: _export_collection(window)),
        MenuAction("Importa…", lambda: _import_collection(window, _base())),
        MenuAction("Ripristina dati prima di un aggiornamento…", lambda: _restore_pre_update(window, _base())),
        MenuAction("Diagnostica", lambda: _maintenance(window, "doctor")),
        *([MenuAction("Controlla permessi", lambda: _check_permissions(window, _base()))]
          if sys.platform in ("darwin", "win32") else []),
        MenuSeparator(),
        Menu("Autenticazione", [
            MenuAction("Copia token", lambda: _copy_token(window)),
            MenuAction("Scollega gli altri dispositivi…", lambda: _disconnect_other_devices(window, _base())),
        ]),
        MenuAction("Apri nel browser", browser),
        MenuAction("Ricarica", lambda: window.load_url(window.get_current_url() or _base())),
        MenuSeparator(),
        MenuAction("Ingrandisci", lambda: window.evaluate_js("window.rtZoom && window.rtZoom('in')")),
        MenuAction("Riduci", lambda: window.evaluate_js("window.rtZoom && window.rtZoom('out')")),
        MenuAction("Dimensioni reali", lambda: window.evaluate_js("window.rtZoom && window.rtZoom('reset')")),
        MenuSeparator(),
        MenuAction("Esci da RT", quit_rt),
    ])
    return [Menu("__app__" if sys.platform == "darwin" else "RT", actions),
            _build_guide_menu(window, _base(), api=api)]


def about_options(info: dict, versions: dict | None = None) -> dict:
    """Opzioni per il pannello Informazioni su RT del Mac."""
    from datetime import datetime
    import platform
    versions = versions or {}
    version = info.get("version") or versions.get("version")
    if not version:
        try:
            from rt.core.version import get_current_version
            version = get_current_version(paths.project_root())
        except Exception:
            version = None
        if version == "sconosciuta":
            version = None

    options: dict = {"ApplicationName": "RT"}
    if version:
        options["ApplicationVersion"] = version

    run = info.get("run")
    commit = info.get("commit")
    if run and commit:
        options["Version"] = f"build {run} · {commit}"
    elif commit:
        options["Version"] = str(commit)
    elif run:
        options["Version"] = f"build {run}"

    channel = versions.get("channel")
    if not channel:
        try:
            from rt.core.version import get_update_channel
            channel = get_update_channel()
        except Exception:
            channel = "stable"
    channel_label = "beta" if channel == "beta" else "stabile"
    credits_lines = [f"Canale aggiornamenti: {channel_label}"]

    built_at = info.get("built_at")
    if built_at:
        try:
            dt = datetime.fromisoformat(built_at.replace("Z", "+00:00"))
            credits_lines.append(f"Compilata il {dt.strftime('%d/%m/%Y')}")
        except Exception:
            credits_lines.append(f"Compilata il {built_at}")

    py_ver = versions.get("python") or platform.python_version()
    webview_ver = versions.get("webview")
    if not webview_ver:
        try:
            from importlib.metadata import version as package_version
            webview_ver = package_version("pywebview")
        except Exception:
            webview_ver = None
    credits_lines.append(f"Python {py_ver}" + (f" · pywebview {webview_ver}" if webview_ver else ""))

    mac_ver = versions.get("macos") or platform.mac_ver()[0]
    arch = versions.get("arch") or platform.machine()
    credits_lines.append(f"macOS {mac_ver} · {arch}")

    options["credits_lines"] = credits_lines
    return options


def _macos_icon_path() -> str | None:
    app = bundle.app_path()
    if app:
        candidate = os.path.join(app, "Contents", "Resources", "rt.icns")
        if os.path.isfile(candidate):
            return candidate
    fallback = os.path.join(paths.project_root(), "packaging", "icons", "rt.icns")
    return fallback if os.path.isfile(fallback) else None


def _load_macos_icon():
    icon_path = _macos_icon_path()
    if not icon_path:
        return None
    try:
        from AppKit import NSImage
        return NSImage.alloc().initWithContentsOfFile_(icon_path)
    except Exception:
        return None


def _install_macos_dialog_icon() -> None:
    """Imposta subito l'icona di RT sull'app e sui dialoghi NSAlert di pywebview.

    Il processo dell'app è python3, quindi senza questa configurazione prima di webview.start
    macOS mostra l'icona generica (cartella blu) nei dialoghi di conferma e di input."""
    try:
        import AppKit
        img = _load_macos_icon()
        if not img:
            return
        AppKit.NSApplication.sharedApplication().setApplicationIconImage_(img)
    except Exception as exc:
        _log(f"Icona macOS non impostata: {exc}")
        return

    try:
        from webview.platforms import cocoa
        browser_view = cocoa.BrowserView
        if getattr(browser_view, "_rt_icon_patched", False):
            return

        # Metodi ricopiati da pywebview 6.2.1 aggiungendo alert.setIcon_(img);
        # se il wrapping fallisce restano i metodi originali di pywebview.
        def display_confirmation_dialog(first_button, second_button, message):
            AppKit.NSApplication.sharedApplication()
            AppKit.NSRunningApplication.currentApplication().activateWithOptions_(
                AppKit.NSApplicationActivateIgnoringOtherApps
            )
            alert = AppKit.NSAlert.alloc().init()
            alert.addButtonWithTitle_(first_button)
            alert.addButtonWithTitle_(second_button)
            alert.setMessageText_(message)
            alert.setAlertStyle_(AppKit.NSWarningAlertStyle)
            alert.setIcon_(img)
            return alert.runModal() == AppKit.NSAlertFirstButtonReturn

        def display_input_dialog(first_button, second_button, prompt, default_text):
            AppKit.NSApplication.sharedApplication()
            AppKit.NSRunningApplication.currentApplication().activateWithOptions_(
                AppKit.NSApplicationActivateIgnoringOtherApps
            )
            alert = AppKit.NSAlert.alloc().init()
            text_field = AppKit.NSTextField.alloc().initWithFrame_(AppKit.NSMakeRect(0, 0, 240, 24))
            text_field.cell().setScrollable_(True)
            text_field.setStringValue_(default_text)
            alert.setAccessoryView_(text_field)
            alert.addButtonWithTitle_(first_button)
            alert.addButtonWithTitle_(second_button)
            alert.setMessageText_(prompt)
            alert.setAlertStyle_(AppKit.NSWarningAlertStyle)
            alert.setIcon_(img)
            if alert.runModal() == AppKit.NSAlertFirstButtonReturn:
                return text_field.stringValue()
            return None

        browser_view.display_confirmation_dialog = staticmethod(display_confirmation_dialog)
        browser_view.display_input_dialog = staticmethod(display_input_dialog)
        browser_view._rt_icon_patched = True
    except Exception as exc:
        _log(f"Icona nei dialoghi macOS non configurata: {exc}")


def _show_macos_about() -> None:
    from AppKit import (NSApplication, NSAttributedString, NSColor, NSFont,
                        NSFontAttributeName, NSForegroundColorAttributeName)
    from rt.core import bundle
    info = bundle.build_info()
    opts = about_options(info)
    credits_text = "\n".join(opts.get("credits_lines", []))
    attributes = {
        NSFontAttributeName: NSFont.systemFontOfSize_(11.0),
        NSForegroundColorAttributeName: NSColor.secondaryLabelColor(),
    }
    credits_attr = NSAttributedString.alloc().initWithString_attributes_(credits_text, attributes)
    panel_opts = {
        "ApplicationName": opts["ApplicationName"],
        "ApplicationVersion": opts["ApplicationVersion"],
        "Credits": credits_attr,
    }
    if "Version" in opts:
        panel_opts["Version"] = opts["Version"]

    img = _load_macos_icon()
    if img:
        panel_opts["ApplicationIcon"] = img
    NSApplication.sharedApplication().orderFrontStandardAboutPanelWithOptions_(panel_opts)


_about_target = None


def _get_about_target():
    global _about_target
    if _about_target is None:
        try:
            from Foundation import NSObject

            class _AboutHandler(NSObject):
                def showAbout_(self, sender):
                    _show_macos_about()

            _about_target = _AboutHandler.alloc().init()
        except ImportError:
            _about_target = object()
    return _about_target


def _macos_menu() -> None:
    """Mantiene Modifica, collega Informazioni su RT e assegna Cmd+Q all'uscita."""
    from AppKit import NSApplication
    from PyObjCTools import AppHelper

    def configure():
        img = _load_macos_icon()
        if img:
            NSApplication.sharedApplication().setApplicationIconImage_(img)

        about_target = _get_about_target()
        main_menu = NSApplication.sharedApplication().mainMenu()
        menu = main_menu.itemAtIndex_(0).submenu()
        for item in list(menu.itemArray()):
            title = item.title() if callable(item.title) else getattr(item, "title", "")
            if item.keyEquivalent() == "q" and item.target() is None:
                menu.removeItem_(item)
            elif title == "Esci da RT":
                item.setKeyEquivalent_("q")
            elif title.startswith("Informazioni su") or title.startswith("About "):
                if hasattr(item, "setTarget_"):
                    item.setTarget_(about_target)
                if hasattr(item, "setAction_"):
                    item.setAction_("showAbout:")

        if hasattr(main_menu, "itemArray"):
            for item in list(main_menu.itemArray()):
                submenu = item.submenu() if hasattr(item, "submenu") and callable(item.submenu) else getattr(item, "submenu", None)
                sub_title = ""
                if submenu:
                    sub_title = submenu.title() if callable(submenu.title) else getattr(submenu, "title", "")
                item_title = item.title() if callable(item.title) else getattr(item, "title", "")
                if sub_title == "Aiuto" or item_title == "Aiuto":
                    target_help = submenu if submenu else item
                    if hasattr(NSApplication.sharedApplication(), "setHelpMenu_"):
                        NSApplication.sharedApplication().setHelpMenu_(target_help)
                    if hasattr(target_help, "setTitle_"):
                        target_help.setTitle_("Aiuto")
                    if hasattr(item, "setTitle_"):
                        item.setTitle_("Aiuto")
    AppHelper.callAfter(configure)


def _smoke(window) -> None:
    """La CI deve provare una pagina autenticata dentro il motore nativo."""
    result = {}
    try:
        result["page"] = window.evaluate_js("document.getElementById('root') !== null && document.title")
        result["authenticated"] = window.evaluate_js(
            "(() => { const r = new XMLHttpRequest(); r.open('GET', '/api/v1/auth/me', false); "
            "r.send(); return r.status === 200; })()")
        result["url"] = window.get_current_url()
        if result["page"] and result["authenticated"]:
            from rt._window_smoke import downloads, macos_menu
            result["downloads"] = downloads(window)
            if sys.platform == "darwin":
                result["menu"] = macos_menu()
    except Exception as exc:
        result["error"] = str(exc)
    finally:
        target = os.path.join(paths.sub_dir("logs", create=True), "window-smoke.json")
        with open(target, "w", encoding="utf-8", newline="\n") as f:
            json.dump(result, f, ensure_ascii=False)
            f.write("\n")
        _destroy_window(window)


_dock_menu_target = None


def _get_dock_menu_target(window, base_url: str):
    global _dock_menu_target
    from Foundation import NSObject

    class _DockMenuHandler(NSObject):
        def onOpenRT_(self, _sender):
            try:
                from AppKit import NSApplication
                NSApplication.sharedApplication().activateIgnoringOtherApps_(True)
                native = getattr(window, "native", None)
                if native is not None and hasattr(native, "makeKeyAndOrderFront_"):
                    native.makeKeyAndOrderFront_(None)
            except Exception as exc:
                _log(f"Dock menu Apri RT non riuscito: {exc}")

        def onToggleLogin_(self, _sender):
            try:
                from rt.menubar import toggle_start_at_login
                toggle_start_at_login(base_url)
            except Exception as exc:
                _log(f"Dock menu avvio all'accesso non riuscito: {exc}")

        def onQuitRT_(self, _sender):
            def _confirm(message: str) -> bool:
                return _confirm_quit_with_jobs(window, message)

            def _stop_and_close():
                try:
                    from rt.desktop import stop_background
                    stop_background(base_url)
                    _destroy_window(window)
                except Exception as exc:
                    _log(f"Dock menu Esci da RT non riuscito: {exc}")

            try:
                from rt.menubar import fetch_active_jobs
                jobs, _ = fetch_active_jobs(base_url, timeout=1.0)
                warning = active_jobs_quit_message(jobs) if jobs is not None else None
                if warning and not _confirm(warning):
                    return
                threading.Thread(target=_stop_and_close, name="rt-dock-quit", daemon=True).start()
            except Exception as exc:
                _log(f"Dock menu Esci da RT non riuscito: {exc}")

    alloc_fn = getattr(_DockMenuHandler, "alloc", None)
    _dock_menu_target = alloc_fn().init() if alloc_fn is not None else _DockMenuHandler()
    return _dock_menu_target


def install_macos_dock_menu(window=None, base_url: str = "") -> None:
    """Registra applicationDockMenu: sul delegato di pywebview con le stesse azioni della barra dei menu."""
    try:
        import objc
        from webview.platforms import cocoa

        target = _get_dock_menu_target(window, base_url)
        selector = b"applicationDockMenu:"

        def dock_menu(self, _app):
            from rt.menubar import build_nsmenu, fetch_active_jobs, menu_model, read_start_at_login
            jobs, reachable = fetch_active_jobs(base_url, timeout=0.5)
            model = menu_model(jobs, start_at_login=read_start_at_login(), api_reachable=reachable)
            return build_nsmenu(model, target)

        objc.classAddMethods(
            cocoa.BrowserView.AppDelegate,
            [objc.selector(dock_menu, selector=selector, signature=b"@@:@")],
        )
    except Exception as exc:
        _log(f"Metodo applicationDockMenu non registrato: {exc}")


def install_macos_open_files(window=None) -> None:
    """Registra application:openFiles: sul delegato dell'applicazione di pywebview."""
    try:
        import objc
        from webview.platforms import cocoa

        selector = b"application:openFiles:"

        def open_files(self, app, filenames):
            # Gira sul thread principale: evaluate_js qui aspetterebbe il thread principale stesso
            # (rotellina). Si registrano i file e li annuncia _watch_opened_files, tutti insieme.
            from rt.core import opened_files
            for p in filenames or []:
                opened_files.register_file(str(p))
            if hasattr(app, "replyToOpenOrPrint_"):
                app.replyToOpenOrPrint_(0)

        objc.classAddMethods(
            cocoa.BrowserView.AppDelegate,
            [objc.selector(open_files, selector=selector, signature=b"v@:@@")],
        )
    except Exception as exc:
        _log(f"Metodo openFiles non registrato: {exc}")


def _run_window(
    base_url: Optional[str],
    path: str = "/",
    *,
    prepare_fn=None,
    first_open: bool = False,
    shift_pressed: Optional[bool] = None,
    bring_to_front: bool = False,
) -> int:
    """Apre una sessione nella finestra (o prima lo splash locale, poi la SPA); se non riesce usa il browser."""
    global _window_start_time, _programmatic_close
    _window_start_time = time.time()
    _programmatic_close = False
    window = None
    owns_pid = False
    lock = None
    cleanup_signal = None
    stop_watcher = threading.Event()
    wake_watcher = threading.Event()
    navigated_to_spa = prepare_fn is None
    splash_loaded = threading.Event()
    resolved_base: list[str] = [base_url.rstrip("/")] if base_url else []
    try:
        if sys.platform == "win32" and _activate_existing():
            return 0
        if sys.platform == "win32":
            from rt.core.portable import lock_file
            # Il pid da solo non copre due doppi clic prima che compaia la finestra.
            lock = open(os.path.join(paths.sub_dir("run", create=True), "window.lock"), "a+b")
            if not lock_file(lock, blocking=False):
                deadline = time.monotonic() + 10
                while time.monotonic() < deadline:
                    if _activate_existing():
                        return 0
                    time.sleep(0.2)
                _log("La finestra RT è già in apertura: riprova tra qualche secondo.")
                return 1
        import webview
        if sys.platform == "darwin":
            from Foundation import NSBundle
            NSBundle.mainBundle().infoDictionary()["CFBundleName"] = "RT"
        elif sys.platform == "win32":
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("atturk.RT")
        webview.settings["ALLOW_DOWNLOADS"] = True
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
        webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = False
        api = DesktopApi(None, base_url=base_url or "")
        background = _window_background()
        bg_kwargs = {"background_color": background} if background else {}
        if prepare_fn is None:
            from rt.api import auth
            url = f"{base_url}/login?code={auth.create_login_code()}&app=1"
            window = webview.create_window("RT", url, width=1280, height=820, min_size=(480, 500),
                                           text_select=True, zoomable=True, js_api=api, **bg_kwargs)
        else:
            show_details = _is_shift_pressed() if shift_pressed is None else bool(shift_pressed)
            initial_phase = "Preparo i dati…" if first_open else "Avvio il motore…"
            splash_html = build_splash_html(
                first_open=first_open,
                show_details=show_details,
                initial_phase=initial_phase,
            )
            window = webview.create_window("RT", html=splash_html, width=1280, height=820, min_size=(480, 500),
                                           text_select=True, zoomable=True, js_api=api, **bg_kwargs)
        api._window = window
        from rt import window_reveal
        window_reveal.install_download_hooks()
        from rt.core import opened_files
        try:
            opened_files.cleanup_expired(600)
        except Exception:
            pass
        pending_path = path if path.startswith("/") and not path.startswith("//") else "/"
        smoke_done = False
        permissions_ready = False
        engine_error = []

        opened_at = time.monotonic()
        first_load = []
        splash_state = {
            "phase": "Preparo i dati…" if first_open else "Avvio il motore…",
            "lines": [],
            "firstOpen": first_open,
            "showDetails": _is_shift_pressed() if shift_pressed is None else bool(shift_pressed),
        }

        def _push_splash(phase: Optional[str] = None, lines: Optional[list[str]] = None) -> None:
            if phase is not None:
                splash_state["phase"] = phase
            if lines is not None:
                splash_state["lines"] = list(lines)
            if not splash_loaded.is_set() or navigated_to_spa:
                return
            try:
                window.evaluate_js(f"window.__rtSplashUpdate && window.__rtSplashUpdate({json.dumps(splash_state)})")
            except Exception:
                pass

        def initialized(renderer):
            _log(f"⏱ Finestra: motore {renderer} pronto in {time.monotonic() - opened_at:.1f} s.")
            if sys.platform == "win32" and renderer != "edgechromium":
                engine_error.append("WebView2 Runtime non disponibile")
                return False

        def loaded():
            nonlocal pending_path, smoke_done, permissions_ready
            if not navigated_to_spa:
                splash_loaded.set()
                _push_splash()
                return
            # Un 'loaded' tardivo della schermata di avvio può arrivare dopo load_url della SPA:
            # finché la pagina non è quella dell'API (http) non è ancora l'interfaccia.
            try:
                current_url = window.get_current_url() or ""
            except Exception:
                current_url = ""
            if not current_url:
                # Su Windows get_current_url può tornare vuoto per la schermata di avvio:
                # chiedi l'indirizzo alla pagina, se no la prova della CI gira sullo splash.
                try:
                    current_url = str(window.evaluate_js("location.href") or "")
                except Exception:
                    current_url = ""
            if current_url and not current_url.startswith("http"):
                return
            current_base = api._base_url or (base_url or "")
            if not first_load:
                first_load.append(True)
                _log(f"⏱ Finestra: prima pagina caricata in {time.monotonic() - opened_at:.1f} s.")
                if bring_to_front and sys.platform == "win32":
                    # In un thread a parte: show/on_top passano dal thread dell'interfaccia e,
                    # chiamati dentro l'evento loaded, possono bloccarlo.
                    threading.Thread(target=_bring_to_front_windows, args=(window,),
                                     name="rt-front", daemon=True).start()
            if sys.platform == "win32" and not permissions_ready and current_base:
                permissions_ready = True
                try:
                    from rt import window_permissions
                    window_permissions.install_windows(window, current_base)
                except Exception as exc:
                    _log(f"Permesso del microfono non configurato: {exc}")
            if pending_path != "/" and current_base:
                target, pending_path = pending_path, "/"
                window.load_url(current_base + target)
                return
            if os.environ.get("RT_WINDOW_SMOKE") == "1" and not smoke_done:
                smoke_done = True
                _smoke(window)

        def closing():
            if _programmatic_close:
                _destroy_side_windows()
                return True
            if sys.platform == "win32":
                try:
                    from rt.core.config import load_config
                    if load_config().ui.close_action == "background":
                        window.hide()
                        return False
                except Exception:
                    pass
            allow = _allow_quit_close(window, api._base_url or (base_url or ""))
            if allow:
                _destroy_side_windows()
            return allow

        window.events.loaded += loaded
        window.events.initialized += initialized
        window.events.closing += closing
        if sys.platform == "darwin":
            _install_macos_dialog_icon()
            window.events.shown += _macos_menu
            try:
                from rt import window_permissions
                window_permissions.install_macos()
            except Exception as exc:
                _log(f"Microfono non configurato nella finestra: {exc}")
            try:
                install_macos_open_files(window)
            except Exception as exc:
                _log(f"Open files macOS non configurato: {exc}")
            try:
                install_macos_dock_menu(window, base_url or "")
            except Exception as exc:
                _log(f"Menu Dock macOS non configurato: {exc}")

        def _watch_opened_files():
            while not stop_watcher.is_set():
                wake_watcher.wait(1)
                wake_watcher.clear()
                if stop_watcher.is_set():
                    break
                try:
                    from rt.core import opened_files
                    with _announce_lock:
                        items = opened_files.get_unannounced_tokens(since=_window_start_time, exclude=_announced_tokens)
                        if not items:
                            continue
                        # Segnati come annunciati solo se la pagina li ha ricevuti: all'avvio da Finder
                        # la pagina non è ancora pronta e li prende poi con file_in_attesa.
                        if window.evaluate_js(
                                f"!!window.rtOpenedFiles && (window.rtOpenedFiles({json.dumps(items)}), true)"):
                            for it in items:
                                _announced_tokens.add(it["token"])
                except Exception as exc:
                    _log(f"Errore controllo file aperti: {exc}")

        threading.Thread(target=_watch_opened_files, name="rt-opened-watcher", daemon=True).start()
        with open(_pid_path(), "w", encoding="utf-8", newline="\n") as f:
            f.write(f"{os.getpid()}\n")
        owns_pid = True
        cleanup_signal = _start_signal_listener(window, wake_watcher)

        if prepare_fn is not None:
            def _run_prepare():
                nonlocal navigated_to_spa
                try:
                    ready_url = prepare_fn(_push_splash, stop_watcher)
                except Exception as exc:
                    _log(f"Avvio non riuscito nella schermata iniziale: {exc}")
                    splash_loaded.wait(timeout=3.0)
                    try:
                        lines = list(splash_state.get("lines") or [])
                        if not lines:
                            from rt.desktop import _log_path
                            lines = _tail_lines(_log_path(), limit=30)
                        window.evaluate_js(
                            f"window.__rtSplashError && window.__rtSplashError({json.dumps({'message': str(exc), 'lines': lines})})"
                        )
                    except Exception:
                        pass
                    return
                if stop_watcher.is_set() or not ready_url:
                    return
                ready_clean = ready_url.rstrip("/")
                resolved_base[:] = [ready_clean]
                api._base_url = ready_clean
                _push_splash("Apro l'interfaccia…")
                navigated_to_spa = True
                try:
                    from rt.api import auth
                    window.load_url(f"{ready_clean}/login?code={auth.create_login_code()}&app=1")
                except Exception as exc:
                    _log(f"Apertura interfaccia non riuscita: {exc}")

            threading.Thread(target=_run_prepare, name="rt-splash-prepare", daemon=True).start()

        options = {}
        if sys.platform == "win32":
            options["icon"] = os.path.join(paths.project_root(), "rt.ico")
        else:
            options["menu"] = _menu(window, base_url or "", api=api)
        webview.start(private_mode=False,
                      localization=LOCALIZATION,
                      storage_path=os.path.join(paths.data_dir(), "webview"),
                      gui="cocoa" if sys.platform == "darwin" else "edgechromium", **options)
        if engine_error:
            raise RuntimeError(engine_error[0])
        if not _programmatic_close:
            active_base = api._base_url or (base_url or "")
            if active_base:
                try:
                    from rt.core.config import load_config
                    if load_config().ui.close_action == "quit":
                        from rt.desktop import stop_background
                        stop_background(active_base)
                except Exception as exc:
                    _log(f"Arresto in background alla chiusura non riuscito: {exc}")
        return 0
    except Exception as exc:
        _log(f"Non riesco ad aprire la finestra: {exc}. Apro il browser.")
        if window is not None and window.events.shown.is_set():
            try:
                _destroy_window(window)
            except Exception:
                pass
        if os.environ.get("RT_WINDOW_SMOKE") == "1":
            return 1
        fallback_base = resolved_base[0] if resolved_base else base_url
        if not fallback_base and prepare_fn is not None:
            try:
                fallback_base = prepare_fn(lambda *_a, **_kw: None, stop_watcher)
            except Exception:
                fallback_base = None
        if fallback_base:
            # Il primo caricamento potrebbe avere già consumato il codice.
            from rt.api import auth
            webbrowser.open(f"{fallback_base.rstrip('/')}/login?code={auth.create_login_code()}")
        return 0
    finally:
        _destroy_side_windows()
        stop_watcher.set()
        wake_watcher.set()
        if cleanup_signal is not None:
            cleanup_signal()
        if owns_pid and _read_pid() == os.getpid():
            try:
                os.remove(_pid_path())
            except OSError:
                pass
        if lock is not None:
            lock.close()


def open_window(base_url: str, path: str = "/", *, bring_to_front: bool = False) -> int:
    """Apre una sessione nella finestra; se non riesce usa il browser."""
    return _run_window(base_url, path=path, bring_to_front=bring_to_front)


_ORIGINAL_OPEN_WINDOW = open_window


def open_splash_window(
    prepare_fn,
    *,
    path: str = "/",
    first_open: bool = False,
    shift_pressed: Optional[bool] = None,
    bring_to_front: bool = False,
) -> int:
    """Apre subito la schermata di avvio locale, prepara in parallelo e poi carica la SPA."""
    return _run_window(
        None,
        path=path,
        prepare_fn=prepare_fn,
        first_open=first_open,
        shift_pressed=shift_pressed,
        bring_to_front=bring_to_front,
    )


_last_export_path = None
_import_ready = False


def _chosen_file(window, *, save=False):
    import webview
    chosen = window.create_file_dialog(webview.FileDialog.SAVE if save else webview.FileDialog.OPEN,
        **({'save_filename': f'RT-{time.strftime("%Y-%m-%d")}.rtdb'} if save else {}),
        file_types=('Collezione RT (*.rtdb)', 'Archivio zip (*.zip)') if save else ('Collezione RT (*.rtdb;*.zip)', 'Archivio zip (*.zip)'))
    if isinstance(chosen, (list, tuple)):
        chosen = chosen[0] if chosen else None
    if chosen and save and not (chosen.lower().endswith('.rtdb') or chosen.lower().endswith('.zip')):
        chosen += '.rtdb'
    return chosen


def _export_collection(window):
    via_ui = _is_ui_action()
    if _backup_running:
        if via_ui:
            return {"ok": False, "errore": "Un trasferimento è già in corso."}
        _notice(window, "Un trasferimento è già in corso.")
        return
    from rt.db.engine import require_database
    from rt.services.lesson_service import configured_lessons_root
    from rt.storage.migrate import folder_lessons
    try:
        chosen = _chosen_file(window, save=True)
        if not chosen:
            return {"ok": True} if via_ui else None
        folders = folder_lessons(require_database(), configured_lessons_root())
        if folders:
            msg = f'{len(folders)} lezioni sono ancora in una cartella: le sposto nel database e continuo?'
            if via_ui:
                return {"ok": True, "conferma": {"titolo": "Esporta tutto", "messaggio": msg,
                                                  "azione": "esporta_tutto", "percorso": chosen}}
            if not window.create_confirmation_dialog('Esporta tutto', msg):
                return
        from rt import window_reveal
        _stream_backup(window, ['export', chosen, '--yes', '--json'], tipo='esporta',
                       on_success=lambda: window_reveal.saved([chosen]))
    except Exception as exc:
        if via_ui:
            return {"ok": False, "errore": str(exc)}
        _notice(window, str(exc))


def _restart_after_import(window, *, via_ui: bool = False):
    """Il nuovo launcher aspetta la chiusura di questa finestra prima di avviare i servizi."""
    app = bundle.app_path() if sys.platform == 'darwin' else None
    if app:
        command = ['open', '-n', app]
    elif sys.platform == 'win32' and bundle.kind():
        command = [sys.executable, os.path.join(paths.project_root(), 'bin', 'rt'), 'desktop']
    else:
        if not via_ui:
            _notice(window, 'Riapri RT')
        _destroy_window(window)
        return
    script = (
        'import sys, time, subprocess; '
        'sys.path.insert(0, sys.argv[1]); '
        'from rt.window import _pid_alive; '
        'pid=int(sys.argv[2]); '
        '\nwhile _pid_alive(pid): time.sleep(0.2)\n'
        'kw = {"creationflags": 0x08000000} if sys.platform == "win32" else {}; '
        'subprocess.Popen(sys.argv[3:], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kw)'
    )
    kwargs = {'creationflags': 0x08000000 | 0x00000008} if sys.platform == 'win32' else {'start_new_session': True}
    subprocess.Popen([sys.executable, '-c', script, paths.project_root(), str(os.getpid()), *command],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kwargs)
    _destroy_window(window)


def _import_collection(window, base_url, chosen=None):
    via_ui = _is_ui_action()
    if _backup_running:
        if via_ui:
            return {"ok": False, "errore": "Un trasferimento è già in corso."}
        _notice(window, "Un trasferimento è già in corso.")
        return
    from rt.services import backup_service as bs
    try:
        if not chosen:
            chosen = _chosen_file(window)
        if not chosen:
            return {"ok": True} if via_ui else None
        manifest = bs.inspect_backup_zip(chosen)
        if manifest.get('segreti') is not False:
            raise bs.BackupError('Per importare una collezione usa un file creato con «Esporta tutto».')
        created = manifest.get('created', '').split('T')[0]
        version = manifest.get('rt_version', '')
        msg = (f'Sostituisce tutte le lezioni, il database e il calendario attuali. '
               f'Quelli attuali vengono messi da parte. Collezione del {created} (RT {version}).')
        if via_ui:
            return {"ok": True, "conferma": {"titolo": "Importa", "messaggio": msg,
                                              "azione": "importa", "percorso": chosen}}
        if not window.create_confirmation_dialog('Importa', msg):
            return
        def stop():
            from rt.desktop import stop_background
            from rt.db.engine import reset_database_cache
            stop_background(base_url)
            reset_database_cache()
        def ready():
            global _import_ready
            _import_ready = True
        # I servizi sono fermi anche se l'importazione fallisce: RT va riavviato comunque.
        _stream_backup(window, ['restore', chosen, '--yes', '--json'], tipo='importa',
                       before_start=stop, on_success=ready, on_failure=ready)
    except Exception as exc:
        if via_ui:
            return {"ok": False, "errore": str(exc)}
        _notice(window, str(exc))


def _restore_pre_update(window, base_url):
    via_ui = _is_ui_action()
    from rt.services import backup_service as bs
    backups = bs.list_pre_update_backups()
    if not backups:
        msg = "Nessun backup trovato prima di un aggiornamento."
        if via_ui:
            return {"ok": False, "errore": msg}
        _notice(window, msg)
        return
    most_recent = backups[0]
    ver = most_recent.get("version", "?")
    created = most_recent.get("created", "").replace("T", " ")[:16]
    msg = (f"Ripristinare i dati salvati con RT {ver} il {created}, prima dell'aggiornamento?\n\n"
           f"Il database e i file di testo attuali verranno messi da parte. I file audio e le immagini resteranno intatti.")
    if not via_ui and not window.create_confirmation_dialog("Ripristina dati prima di un aggiornamento", msg):
        return

    def stop():
        from rt.desktop import stop_background
        from rt.db.engine import reset_database_cache
        stop_background(base_url)
        reset_database_cache()

    try:
        stop()
        aside = bs.restore_pre_update_backup(most_recent["path"])
        if not via_ui:
            _notice(window, f"Ripristino completato.\nI dati precedenti sono stati messi da parte in:\n{aside}\n\nRT si riavvia.")
        _restart_after_import(window, via_ui=via_ui)
    except Exception as exc:
        if via_ui:
            return {"ok": False, "errore": f"Ripristino non riuscito: {exc}"}
        _notice(window, f"Ripristino non riuscito: {exc}")

