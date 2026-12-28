"""
rt.api.launcher
'rt web' (RT4-F1): un solo comando che avvia l'API (con la SPA su /) e un 'rt worker'
figlio, apre il browser già autenticato con un link monouso e ferma tutto con Ctrl+C.
Senza worker i job resterebbero in coda, quindi i due processi vivono e muoiono insieme.
"""
import os
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from typing import Callable, List, Optional

from rt.api.server import DEFAULT_HOST, DEFAULT_PORT, LOOPBACK

_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def worker_command(extra: Optional[List[str]] = None) -> List[str]:
    return [sys.executable, os.path.join(_PROJECT_ROOT, "bin", "rt"), "worker"] + list(extra or [])


def _physical_cores() -> int:
    """Numero di core fisici della CPU (con ripiego su os.cpu_count())."""
    if sys.platform == "darwin":
        try:
            out = subprocess.check_output(
                ["sysctl", "-n", "hw.physicalcpu"],
                text=True, timeout=2, stderr=subprocess.DEVNULL,
            ).strip()
            if out.isdigit() and int(out) > 0:
                return int(out)
        except Exception:
            pass
    elif sys.platform == "win32":
        try:
            import ctypes
            import struct
            from ctypes import wintypes

            # SYSTEM_LOGICAL_PROCESSOR_INFORMATION: ULONG_PTR mask, int Relationship, union da
            # 16 byte. Buffer grezzo della dimensione chiesta da Windows (niente overflow) e
            # passo calcolato qui: 32 byte a 64 bit, 24 a 32 bit.
            k32 = ctypes.windll.kernel32
            size = wintypes.DWORD(0)
            k32.GetLogicalProcessorInformation(None, ctypes.byref(size))
            if size.value:
                buf = ctypes.create_string_buffer(size.value)
                if k32.GetLogicalProcessorInformation(buf, ctypes.byref(size)):
                    ptr = ctypes.sizeof(ctypes.c_void_p)
                    stride = ptr + 8 + 16 if ptr == 8 else ptr + 4 + 16
                    raw = buf.raw[:size.value]
                    cores = sum(1 for off in range(0, len(raw) - stride + 1, stride)
                                if struct.unpack_from("<i", raw, off + ptr)[0] == 0)
                    if cores > 0:
                        return cores
        except Exception:
            pass
    elif sys.platform.startswith("linux"):
        try:
            pairs = set()
            phys = None
            core = None
            with open("/proc/cpuinfo", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    stripped = line.strip()
                    if not stripped:
                        if phys is not None and core is not None:
                            pairs.add((phys, core))
                        phys = core = None
                    elif stripped.startswith("physical id"):
                        phys = stripped.split(":", 1)[1].strip()
                    elif stripped.startswith("core id"):
                        core = stripped.split(":", 1)[1].strip()
                if phys is not None and core is not None:
                    pairs.add((phys, core))
            if pairs:
                return len(pairs)
        except Exception:
            pass
    return max(1, os.cpu_count() or 1)


def worker_concurrency() -> int:
    """Job in parallelo del worker: min(4, core fisici) per default."""
    from rt.services.settings_service import WORKER_CONCURRENCY
    return max(1, min(WORKER_CONCURRENCY, _physical_cores()))


def _open_when_ready(base: str, url: str, say: Callable[[str], None], open_browser: bool) -> None:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{base}/api/v1/health", timeout=2):
                break
        except Exception:
            time.sleep(0.3)
    say(f"🌐 Apri RT nel browser: {url}")
    say("   (link monouso, valido 5 minuti; poi usa il token nella pagina di accesso)")
    if open_browser:
        webbrowser.open(url)


def _legacy_layout_hint(say: Callable[[str], None]) -> None:
    """Chi è passato alla 4.0 con il 'rt -u' di una 3.x ha ancora config e dati nei posti
    vecchi: un secondo 'rt -u' (codice nuovo) sposta tutto nella cartella dati."""
    from rt.core import paths
    if paths.active_data_dir() is None and os.path.isdir(os.path.join(_PROJECT_ROOT, "config")):
        say("ℹ️  Completa l'aggiornamento a RT 4.0 con 'rt -u': sposta configurazione e dati nella "
            "cartella dati di RT e installa i servizi in background.")


def _already_running(port: int) -> bool:
    from rt.services.service_manager import api_is_up
    return api_is_up(port)


def run_spa(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT, open_browser: bool = True,
            worker: bool = True, worker_args: Optional[List[str]] = None,
            say: Callable[[str], None] = print, verbose: bool = False,
            worker_log: Optional[str] = None) -> int:
    import uvicorn
    from rt.api import auth
    from rt.api.app import create_app
    from rt.api.server import prepare
    from rt.api.spa import find_spa_dir

    _legacy_layout_hint(say)
    if os.environ.pop("RT_RESTARTED", None):
        open_browser = False
    if host in LOOPBACK and _already_running(port):
        # fase G: API e worker girano già come servizi (launchd): basta aprire il browser
        shown = f"[{host}]" if ":" in host else host
        base = f"http://{shown}:{port}"
        prepare(host=host, say=say)
        say("✅ RT è già in funzione in background (servizi).")
        _open_when_ready(base, f"{base}/login?code={auth.create_login_code()}", say, open_browser)
        if verbose:
            from rt.services.logs_service import show_logs
            show_logs(lines=50, follow=True)
        return 0
    # 'Stessa rete locale' (Impostazioni): l'indirizzo per questo computer resta 127.0.0.1
    from rt.core.lan import bind_host
    bind = bind_host() if host == DEFAULT_HOST else host
    if bind not in LOOPBACK:
        say(f"⚠️  RT sarà raggiungibile da altri dispositivi su {bind}:{port}. Proteggi il token.")
    if not prepare(host=bind, say=say):
        return 1
    spa_dir = find_spa_dir()
    if not spa_dir:
        say("⚠️  Interfaccia web non compilata: esegui 'npm install && npm run build' in frontend/ "
            "(o aggiorna RT con 'rt -u'). L'API funziona comunque.")
    shown = f"[{host}]" if ":" in host else host
    base = f"http://{shown}:{port}"
    login_url = f"{base}/login?code={auth.create_login_code()}"

    child = None
    if worker:
        args = list(worker_args or [])
        concurrency = worker_concurrency() if "--concurrency" not in args else None
        if concurrency:
            args += ["--concurrency", str(concurrency)]
        from rt.core.win_console import win_subprocess_kwargs
        cmd = worker_command(args)
        if worker_log is not None:
            os.makedirs(os.path.dirname(os.path.abspath(worker_log)), exist_ok=True)
            with open(worker_log, "a", encoding="utf-8", newline="\n") as log_stream:
                child = subprocess.Popen(cmd, stdout=log_stream, stderr=subprocess.STDOUT,
                                         env={**os.environ, "PYTHONUNBUFFERED": "1"},
                                         **win_subprocess_kwargs())
        elif sys.platform == "win32":
            child = subprocess.Popen(cmd, env={**os.environ, "PYTHONUNBUFFERED": "1"},
                                     **win_subprocess_kwargs())
        else:
            child = subprocess.Popen(cmd, **win_subprocess_kwargs(include_stdin=False))
        say(f"👷 Worker avviato (pid {child.pid}" + (f", {concurrency} job in parallelo)." if concurrency else ")."))
    threading.Thread(target=_open_when_ready, args=(base, login_url, say, open_browser), daemon=True).start()
    say(f"🚀 RT su {base}  ·  API {base}/api/v1  ·  Ctrl+C per fermare API e worker")
    try:
        # Gli stream SSE della pagina aperta non fanno aspettare Ctrl+C più di qualche secondo.
        app = create_app(spa_dir=spa_dir)
        from rt.core.win_asyncio import patch_proactor_accept
        patch_proactor_accept()
        from rt.api.server import log_config
        # stessi filtri del server: niente traceback di WinError 10054 quando la pagina chiude lo streaming audio
        server = uvicorn.Server(uvicorn.Config(app, host=bind, port=port, log_level="warning",
                                             timeout_graceful_shutdown=5, log_config=log_config()))
        app.state.uvicorn_server = server
        app.state.bind_host = bind
        from rt.api.server import watch_lan, warm_caches_async
        watch_lan(app, server)
        warm_caches_async()
        server.run()
    finally:
        if child is not None and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=15)
            except subprocess.TimeoutExpired:
                child.kill()
        say("⏹ RT fermato.")
    if getattr(app.state, "restart_requested", False):
        from rt.api.server import restart_process
        restart_process()
    return 0
