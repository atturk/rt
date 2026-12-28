"""
rt.desktop
'rt desktop': quello che parte facendo doppio clic su RT (RT.app sul Mac, il collegamento
nel menu Start su Windows).
- La prima volta, e dopo ogni aggiornamento dell'app, prepara cartella dati, database e
  archivio dei segreti (come l'ultimo passo di install.sh e di 'rt -u').
- Sul Mac installa (o riallinea all'app) i servizi in background di launchd, aspetta l'API e
  apre la finestra già autenticata.
- Su Windows avvia API e worker nascosti e apre la finestra, senza console.
- Chiudere la finestra lascia RT acceso. 'Esci da RT' nel menu ferma anche i servizi.
- Senza pywebview (o con --browser) apre il browser già autenticato.
- Usa la porta 8765; se la occupa un altro programma ne sceglie una libera e la ricorda.
- Scarica in background il browser per le catture delle visualizzazioni, se manca.
"""
import argparse
import os
import plistlib
import subprocess
import sys
import threading
import time
from typing import Callable, Optional

from rt.core import bundle, paths

STAMP_FILE = "app-version"
API_WAIT_SECONDS = 90


def _log_path() -> str:
    return os.path.join(paths.default_data_dir(), "logs", "desktop.log")


def _sayer() -> Callable[[str], None]:
    def say(message: str) -> None:
        print(message, flush=True)
        try:
            os.makedirs(os.path.dirname(_log_path()), exist_ok=True)
            with open(_log_path(), "a", encoding="utf-8") as f:
                f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {message}\n")
        except OSError:
            pass
    return say


def _stamp() -> str:
    return os.path.join(paths.default_data_dir(), STAMP_FILE)


def _read(path: str) -> str:
    try:
        with open(path, encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return ""


def needs_setup(version: str) -> bool:
    """Prima apertura o app aggiornata: dati, database e servizi vanno (ri)preparati."""
    if not paths.is_initialized() or _read(_stamp()) != version:
        return True
    try:
        # cartella dati copiata su un altro computer o in un altro posto: va riallineata
        from rt.services.data_service import data_dir_relocation
        return data_dir_relocation() is not None
    except Exception:  # noqa: BLE001 - l'app parte comunque
        return False


def _move_pending() -> bool:
    """Spostamento della cartella dati rimasto da fare (rimandato o saltato da una beta)."""
    try:
        from rt.services import data_service
        return data_service.platform_move_pending()
    except Exception:  # noqa: BLE001 - l'app parte comunque
        return False


def prepare(version: str, say: Callable[[str], None]) -> bool:
    """Cartella dati, database (migrazioni comprese), lezioni da importare, segreti."""
    from rt.services import data_service
    t0 = time.monotonic()
    say("⚙️  Preparo RT (solo alla prima apertura e dopo un aggiornamento)...")
    os.environ["RT_NONINTERACTIVE"] = "1"
    ok = data_service.post_update(say=say)
    from rt.security.secrets import default_store_path, resolve_master_key
    if default_store_path().is_file():
        resolve_master_key()
    ensure_secrets(say)
    if ok:
        try:
            with open(_stamp(), "w", encoding="utf-8") as f:
                f.write(version + "\n")
        except OSError as exc:
            say(f"⚠️  {exc}")
    say(f"⏱ Dati preparati in {time.monotonic() - t0:.1f} s.")
    return ok


def ensure_secrets(say: Callable[[str], None]) -> None:
    """Archivio cifrato con la chiave master nel portachiavi (Portachiavi del Mac, Gestione
    credenziali di Windows). Senza portachiavi non si crea: una chiave da trascrivere a mano
    non ha senso in un'app, e le chiavi restano nel file .env della cartella dati."""
    from rt.security.secrets import default_store_path
    from rt.services import secrets_service
    path = default_store_path()
    if path.is_file():
        return
    try:
        result = secrets_service.init_store()
    except Exception as exc:  # noqa: BLE001 - l'app parte comunque
        say(f"⚠️  Archivio dei segreti non creato: {exc}")
        return
    if result.master_key_to_show:
        try:
            os.remove(result.path)
        except OSError:
            pass
        say("ℹ️  Portachiavi non disponibile: le chiavi API restano nel file .env della cartella dati.")
        return
    say("🔐 Archivio cifrato per chiavi API e token pronto.")


def _browsers_dir() -> Optional[str]:
    return os.environ.get("PLAYWRIGHT_BROWSERS_PATH") if bundle.kind() else None


def ensure_capture_browser(say: Optional[Callable[[str], None]] = None) -> None:
    """Non scarica più il browser all'avvio: ripulisce in background eventuali vecchie
    installazioni di Chromium completo o di revisioni obsolete di headless shell."""
    target = _browsers_dir()
    if not target:
        # Fuori dall'app impacchettata la cartella può essere la cache condivisa di Playwright: non si tocca.
        return
    from rt.core import components

    def _cleanup() -> None:
        try:
            components.cleanup_old_browsers(target)
        except Exception:
            pass

    threading.Thread(target=_cleanup, name="rt-browser-cleanup", daemon=True).start()


def _services_match_app() -> bool:
    """I servizi launchd usano il Python di questa app (non quello di un'altra installazione)."""
    from rt.services import service_manager as sm
    for name in sm.default_services():
        try:
            with open(sm.plist_path(name), "rb") as f:
                program = plistlib.load(f)["ProgramArguments"][0]
        except (OSError, KeyError, IndexError, plistlib.InvalidFileException):
            return False
        if os.path.realpath(program) != os.path.realpath(sys.executable):
            return False
    return True


def _service_port() -> Optional[int]:
    """La porta scritta nel servizio api di launchd."""
    from rt.services import service_manager as sm
    try:
        with open(sm.plist_path("api"), "rb") as f:
            args = plistlib.load(f)["ProgramArguments"]
        return int(args[args.index("--port") + 1])
    except (OSError, KeyError, ValueError, IndexError, plistlib.InvalidFileException):
        return None


def _log_size() -> int:
    try:
        return os.path.getsize(_log_path())
    except OSError:
        return 0


def _timing_lines_since(offset: int) -> list[str]:
    try:
        with open(_log_path(), "rb") as f:
            f.seek(max(0, offset))
            chunk = f.read().decode("utf-8", errors="replace")
        return [line for line in chunk.splitlines() if "⏱" in line]
    except OSError:
        return []


def _wait_for_api(port: int, seconds: float = API_WAIT_SECONDS,
                  stop_event: Optional[threading.Event] = None,
                  on_tick: Optional[Callable[[], None]] = None) -> bool:
    from rt.services.service_manager import api_is_up
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if stop_event is not None and stop_event.is_set():
            return False
        if api_is_up(port):
            return True
        if on_tick is not None:
            on_tick()
        if stop_event is not None:
            stop_event.wait(0.5)
        else:
            time.sleep(0.5)
    return False


def _icon_path() -> Optional[str]:
    app = bundle.app_path()
    if app:
        candidate = os.path.join(app, "Contents", "Resources", "rt.icns")
        if os.path.isfile(candidate):
            return candidate
    fallback = os.path.join(paths.project_root(), "packaging", "icons", "rt.icns")
    return fallback if os.path.isfile(fallback) else None


def _applescript_dialog(
    message: str,
    title: str = "RT",
    buttons: tuple[str, ...] = ("OK",),
    default_button: str = "OK",
    icon_path: Optional[str] = None,
) -> str:
    """Costruisce uno script osascript `display dialog` con l'icona di RT (o caution se assente)."""
    buttons_as = ", ".join(_applescript_string(b) for b in buttons)
    icon_clause = (
        f"with icon (POSIX file {_applescript_string(icon_path)})"
        if icon_path and os.path.isfile(icon_path)
        else "with icon caution"
    )
    return (
        f"display dialog {_applescript_string(message)} "
        f"with title {_applescript_string(title)} "
        f"buttons {{{buttons_as}}} "
        f"default button {_applescript_string(default_button)} "
        f"{icon_clause}"
    )


def _alert(message: str) -> None:
    """Gli errori dell'app si mostrano anche quando non c'è una console."""
    if sys.platform == "darwin":
        script = _applescript_dialog(message, title="RT", icon_path=_icon_path())
        subprocess.run(["osascript", "-e", script], check=False, capture_output=True)
    elif sys.platform == "win32":
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, message, "RT", 0x10)


SETTINGS_FILES_AND_FOLDERS = "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders"
SETTINGS_LOGIN_ITEMS = "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"


def _lessons_root() -> Optional[str]:
    try:
        from rt.core.config import load_config
        return load_config().telegram.lessons_root or None
    except Exception:  # noqa: BLE001 - senza configurazione non c'è nulla da controllare
        return None


def check_folder_access(say: Callable[[str], None]) -> bool:
    """Mac: la cartella delle lezioni (spesso sulla Scrivania o in Documenti) è protetta da
    macOS. Leggerla fa comparire la richiesta di permesso; l'app non è firmata da Apple,
    quindi la richiesta torna dopo ogni aggiornamento. Se il permesso è negato macOS non la
    ripropone: si spiega cosa fare, si offre di aprire Impostazioni e si esce senza toccare
    database e servizi (prima l'aggiornamento si fermava a metà e lasciava i servizi spenti)."""
    if sys.platform != "darwin":
        return True
    root = _lessons_root()
    if not root:
        return True
    try:
        os.listdir(root)
        return True
    except PermissionError as exc:
        say(f"🔒 macOS non permette a RT di aprire la cartella delle lezioni: {exc}")
        _permission_alert(root)
        return False
    except OSError:  # cartella sparita o disco esterno scollegato: ci pensa il resto dell'app
        return True


def _permission_alert(root: str) -> None:
    message = (f"RT non ha il permesso di aprire la cartella delle lezioni:\n{root}\n\n"
               "macOS chiede di nuovo il permesso dopo ogni aggiornamento di RT. "
               "In Impostazioni di Sistema → Privacy e sicurezza → File e cartelle, "
               "attiva per RT la cartella che contiene le lezioni (es. Scrivania), poi riapri RT.\n\n"
               "Se RT non compare nell'elenco, da Terminale: "
               "tccutil reset SystemPolicyDesktopFolder com.atturk.rt e riapri RT.")
    script = _applescript_dialog(
        message,
        title="RT non può aprire le lezioni",
        buttons=("Esci", "Apri Impostazioni"),
        default_button="Apri Impostazioni",
        icon_path=_icon_path(),
    )
    result = subprocess.run(["osascript", "-e", script], check=False, capture_output=True, text=True)
    if "Apri Impostazioni" in (result.stdout or ""):
        subprocess.run(["open", SETTINGS_FILES_AND_FOLDERS], check=False, capture_output=True)


def _background_disabled_alert() -> None:
    message = (
        "RT ha bisogno di lavorare in background. Attivalo in Impostazioni di Sistema → "
        "Generali → Elementi login ed estensioni → Consenti in background."
    )
    script = _applescript_dialog(
        message,
        title="RT non può lavorare in background",
        buttons=("Esci", "Apri Impostazioni"),
        default_button="Apri Impostazioni",
        icon_path=_icon_path(),
    )
    result = subprocess.run(["osascript", "-e", script], check=False, capture_output=True, text=True)
    if "Apri Impostazioni" in (result.stdout or ""):
        subprocess.run(["open", SETTINGS_LOGIN_ITEMS], check=False, capture_output=True)


def _applescript_string(text: str) -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _ensure_services_running(say: Callable[[str], None]) -> None:
    """Con l'API già su, worker o icona della barra dei menu possono essere fermi (chiusi,
    caduti): all'apertura di RT si riavviano, così l'icona c'è sempre mentre RT è aperta."""
    from rt.services import service_manager as sm
    try:
        stopped = [name for name in sm.default_services() if name != "api" and not sm.status(name).running]
        if stopped:
            sm.start(stopped)
            say(f"▶️  Riavviati: {', '.join(stopped)}.")
    except sm.ServiceError as exc:
        say(f"⚠️  Servizi non riavviati: {exc}")


def run_macos(port: int, open_browser: bool, say: Callable[[str], None], browser: bool = False,
              *, needs_prepare: bool = False, prepare_cb: Optional[Callable[[Callable[[str], None]], bool]] = None) -> int:
    from rt.api.launcher import run_spa
    from rt.services import service_manager as sm
    from rt import window

    if open_browser and not browser and window.can_open() and window.open_window is window._ORIGINAL_OPEN_WINDOW:
        log_offset = _log_size()
        started = time.monotonic()

        def prepare_fn(report, stop_event):
            if needs_prepare and prepare_cb is not None:
                report("Preparo i dati…", _timing_lines_since(log_offset))
                t0 = time.monotonic()
                if not prepare_cb(say):
                    say("⚠️  Preparazione incompleta: RT parte lo stesso, i dettagli sono qui sopra.")
                say(f"⏱ Dati preparati in {time.monotonic() - t0:.1f} s.")
            ensure_capture_browser(say)
            report("Avvio il motore…", _timing_lines_since(log_offset))
            try:
                if not sm.installed() or not _services_match_app() or _service_port() != port:
                    sm.install(port=port, say=say)
                elif not sm.api_is_up(port):
                    sm.start()
            except sm.ServiceError as exc:
                say(f"❌ {exc}")
                if sm.background_disabled():
                    raise RuntimeError("RT ha bisogno di lavorare in background: attivalo in Impostazioni di Sistema → Generali → Elementi login ed estensioni → Consenti in background.") from exc
                raise RuntimeError(f"Non riesco ad avviare RT in background: {exc}") from exc
            if not _wait_for_api(port, stop_event=stop_event,
                                 on_tick=lambda: report(None, _timing_lines_since(log_offset))):
                log = os.path.join(paths.data_dir(), "logs", "api.log")
                say(f"❌ RT non risponde: controlla {log}.")
                if sm.background_disabled():
                    raise RuntimeError("RT ha bisogno di lavorare in background: attivalo in Impostazioni di Sistema → Generali → Elementi login ed estensioni.")
                raise TimeoutError(f"RT non risponde entro {API_WAIT_SECONDS} secondi. Controlla {log}.")
            say(f"⏱ API pronta in {time.monotonic() - started:.1f} s.")
            _ensure_services_running(say)
            report("Apro l'interfaccia…", _timing_lines_since(log_offset))
            return f"http://127.0.0.1:{port}"

        return window.open_splash_window(prepare_fn, first_open=needs_prepare)

    if needs_prepare and prepare_cb is not None and not prepare_cb(say):
        say("⚠️  Preparazione incompleta: RT parte lo stesso, i dettagli sono qui sopra.")
    ensure_capture_browser(say)
    try:
        if not sm.installed() or not _services_match_app() or _service_port() != port:
            sm.install(port=port, say=say)
        elif not sm.api_is_up(port):
            sm.start()
    except sm.ServiceError as exc:
        say(f"❌ {exc}")
        if sm.background_disabled():
            _background_disabled_alert()
        else:
            _alert(f"Non riesco ad avviare RT in background: {exc}")
        return 1
    if not _wait_for_api(port):
        log = os.path.join(paths.data_dir(), "logs", "api.log")
        say(f"❌ RT non risponde: controlla {log}.")
        if sm.background_disabled():
            _background_disabled_alert()
        else:
            _alert(f"RT non risponde. Il registro è in {log}.")
        return 1
    _ensure_services_running(say)
    if open_browser and not browser:
        if window.available():
            return window.open_window(f"http://127.0.0.1:{port}")
        if os.environ.get("RT_WINDOW_SMOKE") == "1":
            return 1
    # print, non say: il token API mostrato alla prima apertura non va nel registro
    return run_spa(port=port, open_browser=open_browser, worker=False, say=print)


def run_foreground(port: int, open_browser: bool, say: Callable[[str], None]) -> int:
    """Windows (e Linux): API e worker in questo processo, come 'rt web'."""
    from rt.api.launcher import run_spa
    from rt.services.service_manager import api_is_up
    if sys.platform == "win32":
        os.system("title RT")
    if not api_is_up(port):
        say("💡 RT resta acceso finché questa finestra è aperta: chiudila per spegnerlo.")
    return run_spa(port=port, open_browser=open_browser, say=print)


def _server_pid_path() -> str:
    return os.path.join(paths.sub_dir("run", create=True), "server.pid")


def _server_pid() -> int:
    try:
        return int(_read(_server_pid_path()))
    except ValueError:
        return 0


def _serve(port: int) -> int:
    from rt.api.launcher import run_spa
    from rt.api.server import _without_token
    from rt.core.log_stamp import stamp_std_streams
    stamp_std_streams()
    filtered = _without_token(print)

    def say(message: str) -> None:
        # In background non serve conservare link monouso nel registro.
        if "/login?code=" not in message:
            filtered(message)
    with open(_server_pid_path(), "w", encoding="utf-8", newline="\n") as f:
        f.write(f"{os.getpid()}\n")
    # Windows: icona nell'area di notifica finché RT lavora in background (anche dopo la X).
    tray = None
    try:
        from rt import tray_windows
        from rt.services.service_manager import api_is_up
        tray = tray_windows.start(f"http://127.0.0.1:{port}", say=_sayer(), is_ready=lambda: api_is_up(port))
    except Exception as exc:
        _sayer()(f"⚠️  Icona nell'area di notifica non avviata: {exc}")
    try:
        worker_log = os.path.join(paths.sub_dir("logs", create=True), "worker.log")
        return run_spa(port=port, open_browser=False, say=say, worker_log=worker_log)
    finally:
        if tray is not None:
            tray.stop()
        if _server_pid() == os.getpid():
            try:
                os.remove(_server_pid_path())
            except OSError:
                pass


def _spawn_windows_server(port: Optional[int], say: Callable[[str], None]) -> tuple[int, bool, float]:
    """Sceglie la porta e avvia 'desktop --serve' sotto lock rilasciato subito dopo lo spawn."""
    from rt.core.portable import lock_file
    from rt.services.service_manager import api_is_up, choose_port
    with open(os.path.join(paths.sub_dir("run", create=True), "server-start.lock"), "a+b") as lock:
        lock_file(lock)
        resolved = port or choose_port(say)
        started = time.monotonic()
        spawned = not api_is_up(resolved)
        if spawned:
            from rt.core.log_stamp import rotate_logs
            logs_dir = paths.sub_dir("logs", create=True)
            rotate_logs(logs_dir, names=["api.log"])
            pythonw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
            if not os.path.isfile(pythonw):
                raise RuntimeError("Manca pythonw.exe nell'app: reinstalla RT.")
            with open(os.path.join(logs_dir, "api.log"),
                      "a", encoding="utf-8", newline="\n") as log:
                proc = subprocess.Popen(
                    [pythonw, os.path.join(paths.project_root(), "bin", "rt"),
                     "desktop", "--serve", "--port", str(resolved)],
                    stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                    env={**os.environ, "PYTHONUNBUFFERED": "1"},
                    creationflags=0x08000000 | 0x00000008 | 0x00000200, close_fds=True)
            with open(_server_pid_path(), "w", encoding="utf-8", newline="\n") as f:
                f.write(f"{proc.pid}\n")
    return resolved, spawned, started


def run_windows(port: Optional[int], open_browser: bool, say: Callable[[str], None], browser: bool = False,
                *, needs_prepare: bool = False, prepare_cb: Optional[Callable[[Callable[[str], None]], bool]] = None,
                bring_to_front: bool = False) -> int:
    """Il server vive in un processo nascosto, separato dalla finestra. Lancia --serve
    subito (in parallelo alla preparazione dati e al caricamento di webview)."""
    from rt import window

    # Percorso con schermata di avvio immediata: lancia --serve subito (anche alla prima apertura),
    # poi apre la finestra splash prima degli import pesanti e attende l'API in parallelo.
    if open_browser and not browser and window.can_open() and window.open_window is window._ORIGINAL_OPEN_WINDOW:
        log_offset = _log_size()
        pre_spawned = _spawn_windows_server(port, say)

        def prepare_fn(report, stop_event):
            from rt.core.config import load_env_file
            try:
                load_env_file(override=True)
            except OSError:
                pass
            if needs_prepare and prepare_cb is not None:
                report("Preparo i dati…", _timing_lines_since(log_offset))
                if not prepare_cb(say):
                    say("⚠️  Preparazione incompleta: RT parte lo stesso, i dettagli sono qui sopra.")
            ensure_capture_browser(say)
            resolved, spawned, started = pre_spawned
            phase_holder = {"phase": "Preparo i dati…" if (needs_prepare and prepare_cb is None) else "Avvio il motore…"}
            if phase_holder["phase"] == "Avvio il motore…":
                report("Avvio il motore…", _timing_lines_since(log_offset))

            def on_tick() -> None:
                lines = _timing_lines_since(log_offset)
                if phase_holder["phase"] != "Avvio il motore…" and any("Dati preparati" in line for line in lines):
                    phase_holder["phase"] = "Avvio il motore…"
                    report("Avvio il motore…", lines)
                else:
                    report(None, lines)

            ready = _wait_for_api(
                resolved,
                stop_event=stop_event,
                on_tick=on_tick,
            )
            if ready and spawned:
                say(f"⏱ API pronta in {time.monotonic() - started:.1f} s.")
            if not ready:
                say("❌ RT non risponde: controlla logs/api.log nella cartella dati.")
                raise TimeoutError(
                    f"RT non risponde entro {API_WAIT_SECONDS} secondi. Controlla api.log nella cartella dei registri."
                )
            report("Apro l'interfaccia…", _timing_lines_since(log_offset))
            return f"http://127.0.0.1:{resolved}"

        if bring_to_front:
            return window.open_splash_window(prepare_fn, first_open=needs_prepare, bring_to_front=True)
        return window.open_splash_window(prepare_fn, first_open=needs_prepare)

    from rt.api.launcher import run_spa
    from rt.core.portable import lock_file
    from rt.services.service_manager import api_is_up, choose_port
    if needs_prepare and prepare_cb is not None and not prepare_cb(say):
        say("⚠️  Preparazione incompleta: RT parte lo stesso, i dettagli sono qui sopra.")
    ensure_capture_browser(say)
    # Due aperture insieme devono scegliere la stessa porta e avviare un solo server.
    with open(os.path.join(paths.sub_dir("run", create=True), "server-start.lock"), "a+b") as lock:
        lock_file(lock)
        port = port or choose_port(say)
        started = time.monotonic()
        spawned = not api_is_up(port)
        if spawned:
            from rt.core.log_stamp import rotate_logs
            logs_dir = paths.sub_dir("logs", create=True)
            rotate_logs(logs_dir, names=["api.log"])
            pythonw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
            if not os.path.isfile(pythonw):
                raise RuntimeError("Manca pythonw.exe nell'app: reinstalla RT.")
            with open(os.path.join(logs_dir, "api.log"),
                      "a", encoding="utf-8", newline="\n") as log:
                proc = subprocess.Popen(
                    [pythonw, os.path.join(paths.project_root(), "bin", "rt"),
                     "desktop", "--serve", "--port", str(port)],
                    stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                    env={**os.environ, "PYTHONUNBUFFERED": "1"},
                    creationflags=0x08000000 | 0x00000008 | 0x00000200, close_fds=True)
            with open(_server_pid_path(), "w", encoding="utf-8", newline="\n") as f:
                f.write(f"{proc.pid}\n")
        ready = _wait_for_api(port)
    if ready and spawned:
        say(f"⏱ API pronta in {time.monotonic() - started:.1f} s.")
    if not ready:
        say("❌ RT non risponde: controlla logs/api.log nella cartella dati.")
        _alert("RT non risponde. Controlla api.log nella cartella dei registri.")
        return 1
    if not open_browser:
        return 0
    if not browser:
        if window.available():
            if bring_to_front:
                return window.open_window(f"http://127.0.0.1:{port}", bring_to_front=True)
            return window.open_window(f"http://127.0.0.1:{port}")
        if os.environ.get("RT_WINDOW_SMOKE") == "1":
            return 1
    return run_spa(port=port, open_browser=True, worker=False, say=print)


def stop_background(base_url: str) -> None:
    """Ferma RT dal menu. Su Windows aspetta anche la chiusura del worker."""
    if sys.platform == "darwin":
        from rt.services import service_manager as sm
        sm.stop()
        return
    import secrets
    import urllib.request
    from rt.api import auth
    from rt.window import _pid_alive
    pid = _server_pid()
    session = auth.create_session()
    csrf = secrets.token_urlsafe(24)
    request = urllib.request.Request(base_url + "/api/v1/system/quit", method="POST",
                                    headers={"Cookie": f"{auth.SESSION_COOKIE}={session}; {auth.CSRF_COOKIE}={csrf}",
                                             auth.CSRF_HEADER: csrf})
    try:
        try:
            with urllib.request.urlopen(request, timeout=3):
                pass
        except OSError:
            pass
        deadline = time.monotonic() + 15
        while pid and _pid_alive(pid) and time.monotonic() < deadline:
            time.sleep(0.2)
        if pid and _pid_alive(pid):
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],
                           check=True, capture_output=True, stdin=subprocess.DEVNULL,
                           creationflags=0x08000000)
    finally:
        auth.drop_session(session)


def _current_version() -> str:
    """Legge VERSION senza importare rt.core.version (e tarfile/urllib) prima della splash."""
    version_file = os.path.join(paths.project_root(), "VERSION")
    try:
        with open(version_file, encoding="utf-8") as f:
            text = f.read().strip()
        if text:
            return text
    except OSError:
        pass
    from rt.core.version import get_current_version
    return get_current_version(paths.project_root())


def check_installing() -> bool:
    """Se l'helper di aggiornamento è vivo mostra l'avviso nativo e restituisce True."""
    marker = os.path.join(paths.data_dir(), "updates", "installing.json")
    if not os.path.isfile(marker):
        return False
    from rt.core import app_update
    if app_update.is_installing():
        _alert("RT si sta aggiornando: si riapre da solo tra poco.")
        return True
    return False


_pending_after_update = False


def run(port: Optional[int] = None, open_browser: bool = True, browser: bool = False,
        serve: bool = False, after_update: bool = False) -> int:
    global _pending_after_update
    bring_to_front = bool(after_update or _pending_after_update)
    _pending_after_update = False
    say = _sayer()
    if not serve and check_installing():
        return 0
    version = _current_version()
    if not serve and not check_folder_access(say):
        return 1
    if not serve and sys.platform == "win32" and bundle.kind() and os.environ.get("RT_NO_SERVICES") != "1":
        first_open = needs_setup(version)
        return run_windows(
            port, open_browser, say, browser=browser,
            needs_prepare=first_open,
            prepare_cb=None if (open_browser and not browser) else (lambda s: prepare(version, s)),
            bring_to_front=bring_to_front,
        )
    from rt.core.config import load_env_file
    load_env_file(override=True)
    from rt.services import service_manager as sm
    first_open = needs_setup(version) or _move_pending()
    # la 8765, o un'altra libera (ricordata) se la occupa un altro programma
    port = port or sm.choose_port(say)
    if serve:
        if first_open and not prepare(version, say):
            say("⚠️  Preparazione incompleta: RT parte lo stesso, i dettagli sono qui sopra.")
        return _serve(port)
    if sm.supported() and os.environ.get("RT_NO_SERVICES") != "1":
        return run_macos(
            port, open_browser, say, browser=browser,
            needs_prepare=first_open,
            prepare_cb=lambda s: prepare(version, s),
        )
    if first_open and not prepare(version, say):
        say("⚠️  Preparazione incompleta: RT parte lo stesso, i dettagli sono qui sopra.")
    ensure_capture_browser(say)
    return run_foreground(port, open_browser, say)


def configure_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("--port", type=int, default=None, help="Porta locale (default: 8765)")
    p.add_argument("--no-browser", action="store_true", help="Avvia solo il server, senza finestra o browser")
    p.add_argument("--browser", action="store_true", help="Apri RT nel browser")
    p.add_argument("--serve", action="store_true", help=argparse.SUPPRESS)
    p.add_argument("--after-update", action="store_true",
                   help="Riapre RT dopo un aggiornamento dell'app")
    p.add_argument("--update-failed", action="store_true",
                   help="Riapre RT dopo un aggiornamento non riuscito")
    p.add_argument("--open", nargs="*", default=None,
                   help="Apre uno o più file con RT")


def _try_fast_activate(args: argparse.Namespace) -> bool:
    """Se c'è già una finestra RT viva, registra eventuali file --open e la rimostra subito
    prima di caricare config, dotenv, webview o altro."""
    open_files = getattr(args, "open", None)
    if open_files is not None:
        from rt.core import opened_files
        for p in open_files:
            opened_files.register_file(p)
        from rt import window
        return window._activate_existing()
    if (not getattr(args, "serve", False)
            and not getattr(args, "browser", False)
            and not getattr(args, "no_browser", False)
            and not getattr(args, "after_update", False)
            and not getattr(args, "update_failed", False)):
        from rt import window
        return window._activate_existing()
    return False


def cmd_desktop(args: argparse.Namespace) -> None:
    if _try_fast_activate(args):
        return

    if not getattr(args, "serve", False):
        from rt.core.log_stamp import rotate_logs
        # Solo desktop.log: api/worker/menubar girano come servizi e li ruota service_manager a processi fermi.
        rotate_logs(os.path.join(paths.default_data_dir(), "logs"), names=["desktop.log"])

    if getattr(args, "after_update", False):
        try:
            from rt.core import app_update
            app_update.cleanup(None)
            app_update.clear_last_error()
        except Exception:
            pass
    if getattr(args, "update_failed", False):
        _sayer()("⚠️  Aggiornamento non riuscito: riapro RT.")
    # pythonw può partire senza stream: uvicorn e i messaggi hanno comunque un registro.
    if sys.platform == "win32":
        for name in ("stdout", "stderr"):
            if getattr(sys, name) is None:
                log = "api.log" if getattr(args, "serve", False) else "desktop.log"
                setattr(sys, name, open(os.path.join(paths.sub_dir("logs", create=True), log),
                                        "a", encoding="utf-8", buffering=1, newline="\n"))
    global _pending_after_update
    _pending_after_update = bool(getattr(args, "after_update", False))
    try:
        code = run(port=args.port, open_browser=not args.no_browser,
                   browser=getattr(args, "browser", False), serve=getattr(args, "serve", False))
    except Exception as exc:
        _sayer()(f"❌ RT non si è avviato: {exc}")
        _alert(f"RT non si è avviato: {exc}")
        code = 1
    finally:
        _pending_after_update = False
    if code and sys.platform == "win32" and sys.stdin and sys.stdin.isatty():
        input("\nPremi Invio per chiudere questa finestra.")
    if code:
        sys.exit(code)


def main(argv: Optional[list[str]] = None) -> int:
    """Ingresso diretto per 'rt desktop' senza importare rt.cli (ricerca/riapertura < 1 s)."""
    raw_args = sys.argv[1:] if argv is None else list(argv)
    if os.path.lexists(os.path.join(paths.project_root(), "MOVED_TO_APP")):
        from rt.core.app_switch import forward_to_app
        forward_to_app(paths.project_root(), ["desktop", *raw_args])
    bundle.utf8_console()
    bundle.apply_env()
    parser = argparse.ArgumentParser(prog="rt desktop")
    configure_parser(parser)
    args = parser.parse_args(raw_args)
    if _try_fast_activate(args):
        return 0
    if args.serve or args.browser or args.no_browser:
        from rt.core.config import load_env_file
        load_env_file(override=True)
    cmd_desktop(args)
    return 0
