"""
rt.api.spa
La SPA (frontend/, fase F) servita dalla stessa origine dell'API: niente CORS in produzione.

- GET /login?code=... consuma il link monouso creato da 'rt web' o da
  POST /api/v1/auth/login-link, apre la sessione con cookie e reindirizza a /.
- Ogni altro GET fuori da /api, /docs e /openapi.json restituisce un file della build o, per
  le rotte della SPA, index.html (il router lato client decide cosa mostrare).

La build si cerca in RT_SPA_DIR, poi in rt/spa (release) e in frontend/dist (sviluppo).
"""
import os
import re
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, RedirectResponse, Response

from rt.api.errors import error_response
from rt.core.paths import SPA_DIR_ENV, find_spa_dir  # noqa: F401  (riesportati)

_BOARD_PAGE = re.compile(r"^/lavagna/\d{1,12}\Z", re.ASCII)
RESERVED_PREFIXES = ("api/", "docs", "openapi.json")


def install_spa(app: FastAPI, spa_dir: Optional[str]) -> None:
    from rt.api import auth
    from rt.api.routers.system import open_browser_session
    app.state.spa_dir = spa_dir

    def _index() -> Response:
        if not spa_dir:
            return error_response(404, "spa_not_built",
                                  "Interfaccia web non compilata: esegui 'npm run build' in frontend/ "
                                  "oppure aggiorna RT con 'rt -u'.")
        return FileResponse(os.path.join(spa_dir, "index.html"), headers={"Cache-Control": "no-cache"})

    @app.get("/login", include_in_schema=False)
    def login(request: Request, code: str = "", next: str = "") -> Response:
        if not code:
            return _index()
        if not request.app.state.auth_disabled and not auth.consume_login_code(code):
            return RedirectResponse("/login?error=link", status_code=303)
        # Il QR della lavagna porta dritto lì; nessun altro indirizzo, così il link non può mandare fuori da RT.
        response = RedirectResponse(next if _BOARD_PAGE.match(next) else "/", status_code=303)
        open_browser_session(request, response)
        return response

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> Response:
        if path.startswith(RESERVED_PREFIXES):
            return error_response(404, "not_found", "Not Found")
        if spa_dir and path:
            target = os.path.realpath(os.path.join(spa_dir, path))
            if target.startswith(spa_dir + os.sep) and os.path.isfile(target):
                immutable = path.startswith("assets/")
                headers = {"Cache-Control": "public, max-age=31536000, immutable" if immutable else "no-cache"}
                return FileResponse(target, headers=headers)
        return _index()
