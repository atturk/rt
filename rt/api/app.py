"""
rt.api.app
App factory dell'API. Tutti i router stanno sotto /api/v1; solo /health e l'apertura della
sessione sono pubblici. /docs (Swagger UI) e /openapi.json sono pubblici: descrivono gli
endpoint, non contengono dati.
"""
import contextvars
import os
from typing import Iterable, Optional

from fastapi import FastAPI

from rt.api.errors import COMMON_RESPONSES, install_error_handlers

API_PREFIX = "/api/v1"
CORS_ENV = "RT_API_CORS_ORIGINS"

DESCRIPTION = """
API locale di RT (utente singolo). Autenticazione: premi **Authorize** e incolla il token
mostrato da `rt api` al primo avvio (header `Authorization: Bearer <token>`). Per un token
nuovo: `rt api --reset-token`.

Le operazioni lunghe (pipeline, fasi, trascrizione, immagini, recall) diventano job eseguiti
da `rt worker`: l'endpoint risponde 202 con l'id del job, il progresso arriva da
`GET /jobs/{id}/events` (Server-Sent Events).
"""


def _cors_origins(explicit: Optional[Iterable[str]]) -> list:
    if explicit is not None:
        return [o for o in explicit if o]
    return [o.strip() for o in os.environ.get(CORS_ENV, "").split(",") if o.strip()]


def create_app(auth_disabled: bool = False, cors_origins: Optional[Iterable[str]] = None,
               spa_dir: Optional[str] = None, serve_spa: bool = True) -> FastAPI:
    """spa_dir: build della SPA da servire su / (default: find_spa_dir()). serve_spa=False
    lascia solo l'API."""
    from rt.core.config import _default_project_root
    from rt.core.version import get_current_version
    from rt.api.routers import system

    app = FastAPI(
        title="RT API",
        version=get_current_version(_default_project_root()),
        description=DESCRIPTION,
        openapi_url="/openapi.json",
        docs_url="/docs",
        redoc_url=None,
    )
    app.state.auth_disabled = auth_disabled
    install_error_handlers(app)

    origins = _cors_origins(cors_origins)
    if origins:
        from fastapi.middleware.cors import CORSMiddleware
        app.add_middleware(
            CORSMiddleware, allow_origins=origins, allow_credentials=True,
            allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
            allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "Last-Event-ID"],
        )

    app.add_middleware(SlowRequestMiddleware)
    app.add_middleware(UploadTimingMiddleware)
    app.add_middleware(AccessUserAgentMiddleware)
    app.include_router(system.router, prefix=API_PREFIX)
    for router in _domain_routers():
        app.include_router(router, prefix=API_PREFIX, responses=COMMON_RESPONSES)
    from contextlib import asynccontextmanager
    @asynccontextmanager
    async def lifespan(_app):
        def _background_startup():
            for label, fn_path in (
                ("Indice ricerca", "rt.services.fts_service:ensure_fts_index"),
                ("Esportazioni scadute", "rt.services.api_jobs:sweep_stale_exports"),
                ("Migrazione prompt", "rt.services.prompt_settings:migrate_prompt_overrides"),
                ("Pulizia backup", "rt.services.backup_service:cleanup_backups_on_startup"),
                ("Ripresa componenti", "rt.core.components:resume_interrupted_downloads"),
                ("Download componenti", "rt.core.components:start_auto_downloads"),
            ):
                try:
                    mod_name, attr_name = fn_path.split(":")
                    import importlib
                    getattr(importlib.import_module(mod_name), attr_name)()
                except Exception:
                    import logging
                    logging.getLogger(__name__).exception("%s all'avvio", label)
            try:
                from rt.services.lesson_service import list_lessons
                list_lessons()
            except Exception:
                import logging
                logging.getLogger(__name__).exception("Riscaldamento elenco lezioni all'avvio")

        try:
            from rt.services.archive_backfill import start_backfill
            start_backfill()
        except Exception:
            import logging
            logging.getLogger(__name__).exception('Avvio popolamento archivio')
        try:
            import threading
            threading.Thread(target=_background_startup, daemon=True, name="api-startup-warmup").start()
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Avvio riscaldamento iniziale API")
        yield
        from rt.services.board_service import flush_all
        flush_all()
        from rt.api.pdf_preview import previewer
        previewer.close()
    app.router.lifespan_context = lifespan
    if serve_spa:
        from rt.api.spa import find_spa_dir, install_spa
        install_spa(app, spa_dir or find_spa_dir())
    return app


SLOW_REQUEST_MS = 300.0
_request_user_agent: contextvars.ContextVar[str] = contextvars.ContextVar("rt_request_user_agent", default="")


def current_user_agent() -> str:
    return _request_user_agent.get()


class AccessUserAgentMiddleware:
    """Espone l'header User-Agent al filtro access log durante la richiesta."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        ua = ""
        for k, v in scope.get("headers") or ():
            if k.lower() == b"user-agent":
                ua = v.decode("latin-1", errors="replace").replace("\r", " ").replace("\n", " ").strip()[:200]
                break
        token = _request_user_agent.set(ua)
        try:
            return await self.app(scope, receive, send)
        finally:
            _request_user_agent.reset(token)


class SlowRequestMiddleware:
    """Registra in api.log le richieste API che superano 300 ms (esclusi gli stream SSE) e gli errori 4xx/5xx."""

    def __init__(self, app, threshold_ms: float = SLOW_REQUEST_MS):
        self.app = app
        self.threshold_ms = threshold_ms

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        if not path.startswith(API_PREFIX) or path.endswith("/events"):
            return await self.app(scope, receive, send)
        import json
        import logging
        import time

        started = time.monotonic()
        status = [None]
        is_sse = [False]
        unhandled = [False]
        err_buf = bytearray()

        async def tracked_send(message):
            if message["type"] == "http.response.start":
                status[0] = message["status"]
                for k, v in message.get("headers") or ():
                    if k.lower() == b"content-type" and b"text/event-stream" in v.lower():
                        is_sse[0] = True
                        break
            elif message["type"] == "http.response.body" and status[0] is not None and status[0] >= 400 and not is_sse[0]:
                chunk = message.get("body") or b""
                if chunk and len(err_buf) < 8192:
                    err_buf.extend(chunk[: 8192 - len(err_buf)])
            await send(message)

        try:
            await self.app(scope, receive, tracked_send)
        except Exception:
            unhandled[0] = True
            raise
        finally:
            elapsed_ms = (time.monotonic() - started) * 1000.0
            code = 500 if (unhandled[0] and status[0] is None) else status[0]
            if not is_sse[0] and code is not None and code >= 400:
                api_code = "internal_error" if (unhandled[0] and not err_buf) else "-"
                if err_buf:
                    try:
                        parsed = json.loads(bytes(err_buf).decode("utf-8", errors="ignore"))
                        if isinstance(parsed, dict) and isinstance(parsed.get("error"), dict):
                            api_code = str(parsed["error"].get("code") or "-")
                    except ValueError:
                        pass
                logging.getLogger("uvicorn.error").warning(
                    "Errore API %s %s: %d (%s) in %.0f ms",
                    scope.get("method", "?"),
                    path,
                    code,
                    api_code,
                    elapsed_ms,
                )
            elif not is_sse[0] and elapsed_ms > self.threshold_ms:
                logging.getLogger("uvicorn.error").warning(
                    "Richiesta lenta %s %s: %.0f ms (stato %s)",
                    scope.get("method", "?"),
                    path,
                    elapsed_ms,
                    code or "interrotto",
                )


class UploadTimingMiddleware:
    """Una riga in api.log per ogni upload multipart: durata e dimensione, per misurare
    l'entrata dei dati dai log (l'access log di uvicorn ha solo l'ora di fine)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] not in ("POST", "PUT"):
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers") or [])
        if not headers.get(b"content-type", b"").startswith(b"multipart/"):
            return await self.app(scope, receive, send)
        import logging
        import time
        started = time.monotonic()
        status = [None]

        async def tracked_send(message):
            if message["type"] == "http.response.start":
                status[0] = message["status"]
            await send(message)
        try:
            await self.app(scope, receive, tracked_send)
        finally:
            size = headers.get(b"content-length", b"").decode() or "?"
            megabytes = f"{int(size) / 1_000_000:.1f} MB" if size.isdigit() else "dimensione ignota"
            logging.getLogger("uvicorn.error").info(
                "Upload %s %s: %.1f s, %s, stato %s", scope["method"], scope["path"],
                time.monotonic() - started, megabytes, status[0] or "interrotto")


def _domain_routers() -> list:
    from rt.api.routers import archive, board, cloud, components, computer, subjects, calendar, enrichment, folders, highlights, images, jobs, lessons, lesson_sources, readonly, recall, review, settings, study_chat, study_notes, study_progress
    return [archive.router, lessons.router, review.router, jobs.router, recall.router, settings.router, images.router,
            folders.router, enrichment.router, highlights.router, study_progress.router,
            study_notes.router, study_chat.router, board.router, subjects.router, calendar.router, lesson_sources.router, cloud.router,
            readonly.router, components.router, computer.router]
