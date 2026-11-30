"""
rt.api.app
App factory dell'API. Tutti i router stanno sotto /api/v1; solo /health e l'apertura della
sessione sono pubblici. /docs (Swagger UI) e /openapi.json sono pubblici: descrivono gli
endpoint, non contengono dati.
"""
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

    app.add_middleware(UploadTimingMiddleware)
    app.include_router(system.router, prefix=API_PREFIX)
    for router in _domain_routers():
        app.include_router(router, prefix=API_PREFIX, responses=COMMON_RESPONSES)
    try:
        from rt.services.fts_service import ensure_fts_index
        ensure_fts_index()
    except Exception:
        pass
    try:
        from rt.services.prompt_settings import migrate_prompt_overrides
        migrate_prompt_overrides()
    except Exception:
        pass
    from contextlib import asynccontextmanager
    @asynccontextmanager
    async def lifespan(_app):
        try:
            from rt.services.archive_backfill import start_backfill
            start_backfill()
        except Exception:
            import logging
            logging.getLogger(__name__).exception('Avvio popolamento archivio')
        try:
            import threading

            def _warmup_lessons():
                try:
                    from rt.services.lesson_service import list_lessons
                    list_lessons()
                except Exception:
                    import logging
                    logging.getLogger(__name__).exception("Riscaldamento elenco lezioni all'avvio")

            threading.Thread(target=_warmup_lessons, daemon=True, name="lesson-summary-warmup").start()
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Avvio riscaldamento elenco lezioni")
        try:
            from rt.core.components import resume_interrupted_downloads
            resume_interrupted_downloads()
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Ripresa dei componenti interrotti all'avvio")
        yield
    app.router.lifespan_context = lifespan
    if serve_spa:
        from rt.api.spa import find_spa_dir, install_spa
        install_spa(app, spa_dir or find_spa_dir())
    return app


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
    from rt.api.routers import archive, cloud, components, subjects, calendar, enrichment, folders, highlights, images, jobs, lessons, lesson_sources, readonly, recall, review, settings, study_chat, study_notes, study_progress
    return [archive.router, lessons.router, review.router, jobs.router, recall.router, settings.router, images.router,
            folders.router, enrichment.router, highlights.router, study_progress.router,
            study_notes.router, study_chat.router, subjects.router, calendar.router, lesson_sources.router, cloud.router,
            readonly.router, components.router]
