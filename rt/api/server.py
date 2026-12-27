"""
rt.api.server
Avvio dell'API con Uvicorn ('rt api'). Per default ascolta solo su 127.0.0.1: un host
diverso va chiesto in modo esplicito e produce un avviso, perché espone l'API alla rete.
"""
import collections
import re
import threading
import time
from typing import Callable, List, Optional

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
DEV_SPA_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


def prepare(reset_token: bool = False, no_auth: bool = False, host: str = DEFAULT_HOST,
            say: Callable[[str], None] = print) -> bool:
    """Crea/aggiorna il DB e il token. False se l'avvio non è possibile."""
    from rt.api import auth
    from rt.db.engine import get_database
    db = get_database(create=True)
    if db is None:
        say("❌ Database non disponibile: l'API ne ha bisogno (controlla RT_DATABASE_URL o database_url).")
        return False
    if no_auth and host not in LOOPBACK:
        say("❌ --no-auth è permesso solo su 127.0.0.1.")
        return False
    token = auth.reset_token(db) if reset_token else auth.ensure_token(db)
    if token:
        say("🔑 Token API (mostrato una sola volta, conservalo):")
        say(f"   {token}")
        say("   Nella pagina /docs premi 'Authorize' e incollalo. Per generarne uno nuovo: rt api --reset-token")
    return True


def run(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT, reset_token: bool = False,
        no_auth: bool = False, dev_cors: bool = False, say: Callable[[str], None] = print,
        service: bool = False) -> int:
    import os
    import uvicorn
    from rt.api.app import create_app
    from rt.services import service_manager as sm
    # Come servizio (launchd, docker) il token non va nel log: si entra con il link monouso
    # di 'rt web' oppure si genera un token da mostrare con 'rt api --reset-token'.
    prepare_say = say if not service else _without_token(say)
    if not prepare(reset_token=reset_token, no_auth=no_auth, host=host, say=prepare_say):
        return 1
    if service and not os.environ.get(sm.PORT_ENV, "").strip():
        if sm.port_busy(port) and not sm.api_is_up(port):
            port = sm.choose_port(say)
    if host not in LOOPBACK:
        say(f"⚠️  L'API sarà raggiungibile da altri dispositivi su {host}:{port}. Proteggi il token.")
    origins: Optional[List[str]] = DEV_SPA_ORIGINS if dev_cors else None
    app = create_app(auth_disabled=no_auth, cors_origins=origins)
    shown = f"[{host}]" if ":" in host else host
    say(f"🚀 API RT su http://{shown}:{port}/api/v1  ·  documentazione: http://{shown}:{port}/docs")
    if no_auth:
        say("⚠️  Autenticazione disattivata (--no-auth).")
    # Gli stream SSE (canale live della web app) restano aperti: allo stop si chiudono dopo pochi secondi.
    from rt.core.win_asyncio import patch_proactor_accept
    patch_proactor_accept()
    server = uvicorn.Server(uvicorn.Config(app, host=host, port=port, log_level="info", timeout_graceful_shutdown=5,
                                         log_config=log_config()))
    app.state.uvicorn_server = server
    app.state.bind_host = host
    watch_lan(app, server)
    warm_caches_async()
    server.run()
    if getattr(app.state, "restart_requested", False):
        restart_process()
    return 0


def warm_caches_async() -> None:
    """Precarica in background stato componenti e controlli STT così la prima apertura è istantanea."""
    import threading

    def _warm() -> None:
        try:
            from rt.api.routers.components import warm_components_cache
            warm_components_cache()
        except Exception:
            pass

    threading.Thread(target=_warm, name="rt-warm-caches", daemon=True).start()


def watch_lan(app, server) -> None:
    """Accesso dalla rete locale acceso: se il computer cambia rete, riavvia solo su 127.0.0.1."""
    from rt.core.lan import ALL_HOSTS, lan_enabled, watch_network
    if app.state.bind_host != ALL_HOSTS or not lan_enabled():
        return

    def restart() -> None:
        app.state.restart_requested = True
        server.should_exit = True
    watch_network(restart)


def restart_process() -> None:
    """Riavvia questo processo con gli stessi argomenti (es. per ascoltare anche in rete locale).
    Su macOS/Linux exec mantiene il PID (launchd non se ne accorge); su Windows parte un nuovo
    processo nascosto che scrive di nuovo server.pid e il registro api.log."""
    import os
    import subprocess
    import sys
    os.environ["RT_RESTARTED"] = "1"  # 'rt web' non riapre il browser
    os.environ["RT_LAN_KEEP"] = "1"  # rt.core.lan: il riavvio non spegne l'accesso dalla rete locale
    args = list(sys.argv) if sys.argv[0].lower().endswith(".exe") else [sys.executable] + list(sys.argv)
    if sys.platform != "win32":
        os.execv(args[0], args)
    from rt.core import paths
    with open(os.path.join(paths.sub_dir("logs", create=True), "api.log"), "a", encoding="utf-8", newline="\n") as log:
        subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                         env={**os.environ, "PYTHONUNBUFFERED": "1"},
                         creationflags=0x08000000 | 0x00000008 | 0x00000200, close_fds=True)


# Richieste che la web app ripete da sola ogni pochi secondi: riuscite non dicono nulla e
# riempivano api.log (il 70% delle righe). Errori e lentezze restano: cambiano lo status.
POLLING_PATHS = ("/api/v1/jobs", "/api/v1/workers", "/api/v1/system/update")
POLLING_SUFFIXES = ("/classifier",)


class PollingAccessFilter:
    """Toglie dall'access log di uvicorn i GET di polling andati a buon fine (200/304)."""

    def filter(self, record) -> bool:
        args = record.args
        if not isinstance(args, tuple) or len(args) < 5:
            return True
        _client, method, full_path, _version, status = args[:5]
        if method != "GET" or status not in (200, 304):
            return True
        path = str(full_path).split("?", 1)[0]
        return not (path in POLLING_PATHS or (path.startswith("/api/v1/lessons/") and path.endswith(POLLING_SUFFIXES)))


_QUERY_SECRET_RE = re.compile(r"([?&](?:code|token|key)=)[^&\s]*", re.IGNORECASE)


def _redact_query_secrets(full_path: str) -> str:
    if "?" not in full_path:
        return full_path
    path, query = full_path.split("?", 1)
    redacted = _QUERY_SECRET_RE.sub(r"\1***", "?" + query)
    return path + redacted


class QuerySecretFilter:
    """Sostituisce code/token/key nella query dell'access log con ***, tenendo la riga."""

    def filter(self, record) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 5:
            full_path = str(args[2])
            redacted = _redact_query_secrets(full_path)
            if redacted != full_path:
                record.args = (args[0], args[1], redacted, *args[3:])
        elif isinstance(record.msg, str) and "?" in record.msg:
            record.msg = _QUERY_SECRET_RE.sub(r"\1***", record.msg)
        return True


class BurstSummaryAccessFilter:
    """Riassume i picchi (>100 req/min sullo stesso path) in UNA riga/min con path, conteggio e User-Agent."""

    def __init__(self, threshold: int = 100, window_seconds: float = 60.0, clock: Optional[Callable[[], float]] = None):
        self.threshold = threshold
        self.window_seconds = window_seconds
        self._clock = clock or time.monotonic
        self._lock = threading.Lock()
        self._buckets: dict[str, dict] = {}

    def filter(self, record) -> bool:
        import logging
        args = record.args
        if not isinstance(args, tuple) or len(args) < 5:
            return True
        path = str(args[2]).split("?", 1)[0]
        ua = getattr(record, "user_agent", None)
        if not ua:
            from rt.api.app import current_user_agent
            ua = current_user_agent() or "-"

        emit_info = None
        now = self._clock()
        with self._lock:
            if len(self._buckets) > 1000:
                cutoff = now - self.window_seconds
                stale = [k for k, v in self._buckets.items() if not v["ts"] or v["ts"][-1] < cutoff]
                for k in stale:
                    del self._buckets[k]
            bucket = self._buckets.get(path)
            if bucket is None:
                bucket = {"ts": collections.deque(), "in_burst": False, "last_summary": 0.0, "suppressed": 0}
                self._buckets[path] = bucket
            ts = bucket["ts"]
            cutoff = now - self.window_seconds
            while ts and ts[0] < cutoff:
                ts.popleft()
            ts.append(now)
            count = len(ts)
            if count <= self.threshold:
                bucket["in_burst"] = False
                return True
            bucket["suppressed"] += 1
            if not bucket["in_burst"] or (now - bucket["last_summary"]) >= self.window_seconds:
                bucket["in_burst"] = True
                bucket["last_summary"] = now
                emit_info = (path, count, bucket["suppressed"], ua)
                bucket["suppressed"] = 0

        if emit_info is not None:
            logging.getLogger("uvicorn.error").warning(
                "Picco di richieste %s: %d req/min (soppresse %d, user-agent=%s)",
                *emit_info,
            )
        return False


class DisconnectNoiseFilter:
    """Toglie o declassa i traceback ConnectionResetError/WinError 10054 da chiusura socket client."""

    def filter(self, record) -> bool:
        exc = record.exc_info[1] if record.exc_info else None
        if exc is not None:
            from rt.api.routers.lessons import _is_client_disconnect
            if _is_client_disconnect(exc):
                return False
        msg = record.getMessage()
        if "WinError 10054" in msg or "ConnectionResetError" in msg:
            return False
        return True


def log_config() -> dict:
    import copy
    import logging
    from uvicorn.config import LOGGING_CONFIG
    config = copy.deepcopy(LOGGING_CONFIG)
    config.setdefault("filters", {})["polling"] = {"()": "rt.api.server.PollingAccessFilter"}
    config["filters"]["redact_query"] = {"()": "rt.api.server.QuerySecretFilter"}
    config["filters"]["burst_summary"] = {"()": "rt.api.server.BurstSummaryAccessFilter"}
    config["filters"]["disconnect_noise"] = {"()": "rt.api.server.DisconnectNoiseFilter"}
    config["handlers"]["access"].setdefault("filters", []).extend(["polling", "redact_query", "burst_summary"])
    config["handlers"]["default"].setdefault("filters", []).append("disconnect_noise")
    logging.getLogger("asyncio").addFilter(DisconnectNoiseFilter())
    return config


def _without_token(say: Callable[[str], None]) -> Callable[[str], None]:
    """Filtra le righe di prepare() che mostrano il token (servizi: il log non è un segreto)."""
    hidden = {"shown": False}

    def _say(line: str) -> None:
        if line.startswith("🔑 Token API"):
            hidden["shown"] = True
            say("🔑 Token API creato (non mostrato nel log): entra con 'rt web', oppure 'rt api --reset-token' per vederne uno nuovo.")
            return
        if hidden["shown"] and (line.startswith("   ")):
            return
        say(line)
    return _say
