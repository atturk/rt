"""
rt.api.auth
Autenticazione a utente singolo (RT4-E1).

- Un token API generato al primo avvio di 'rt api' e mostrato una sola volta; nel DB resta
  solo l'hash (sha256 con salt, tabella settings, chiave "api.auth").
- Client (script, Swagger UI): header Authorization: Bearer <token>.
- SPA: POST /api/v1/auth/session con il token imposta un cookie di sessione HttpOnly,
  SameSite=Strict, e un cookie CSRF leggibile; le richieste che modificano dati con il
  cookie devono ripetere il valore CSRF nell'header X-CSRF-Token (double submit).
- Link monouso (RT4-F1): 'rt web' (o POST /api/v1/auth/login-link con il token) crea un
  codice valido pochi minuti; GET /login?code=... lo consuma e apre la sessione, così il
  browser si apre già autenticato senza incollare il token (come Jupyter).
"""
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from rt.api.errors import ApiError

AUTH_KEY = "api.auth"
SESSIONS_KEY = "api.sessions"
LOGIN_CODES_KEY = "api.login_codes"
LOGIN_CODE_SECONDS = 300
SESSION_COOKIE = "rt_session"
CSRF_COOKIE = "rt_csrf"
CSRF_HEADER = "X-CSRF-Token"
SESSION_DAYS = 30
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
# Copia del token nell'archivio cifrato dei segreti, per "Copia token" del menu dell'app.
TOKEN_SECRET = "RT_API_TOKEN"

bearer_scheme = HTTPBearer(auto_error=False, description="Token mostrato da 'rt api' al primo avvio")


def _db():
    from rt.db.engine import get_database
    db = get_database()
    if db is None:
        raise ApiError(503, "database_unavailable", "Database non disponibile.")
    return db


def _hash(value: str, salt: str) -> str:
    return hashlib.sha256((salt + value).encode("utf-8")).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def has_token(db=None) -> bool:
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    with session_scope(db or _db()) as session:
        return bool(SettingRepository(session).get(AUTH_KEY))


def reset_token(db=None) -> str:
    """Genera un token nuovo (invalida il precedente e le sessioni) e lo restituisce."""
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    token = secrets.token_urlsafe(32)
    salt = secrets.token_hex(16)
    with session_scope(db or _db()) as session:
        repo = SettingRepository(session)
        repo.set(AUTH_KEY, {"salt": salt, "token_hash": _hash(token, salt), "created_at": _now().isoformat()})
        repo.delete(SESSIONS_KEY)
    _remember(token)
    return token


def _remember(token: str) -> None:
    """Il DB tiene solo l'hash: una copia cifrata (chiave master nel portachiavi) permette di
    ricopiare il token dal menu. Senza archivio dei segreti il token resta solo nell'hash."""
    try:
        from rt.services import secrets_service
        if secrets_service.is_ready():
            secrets_service.store().set(TOKEN_SECRET, token)
    except Exception:  # noqa: BLE001 - la copia è una comodità, il token vale comunque
        pass


def saved_token() -> Optional[str]:
    """Il token attuale dall'archivio cifrato, se c'è ed è ancora quello valido."""
    try:
        from rt.services import secrets_service
        token = secrets_service.store().get(TOKEN_SECRET) if secrets_service.is_ready() else None
    except Exception:  # noqa: BLE001 - archivio illeggibile: come se non ci fosse
        return None
    return token if token and verify_token(token) else None


def ensure_token(db=None) -> Optional[str]:
    """Al primo avvio crea il token e lo restituisce; poi None (esiste già)."""
    return None if has_token(db) else reset_token(db)


def verify_token(token: str) -> bool:
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    if not token:
        return False
    with session_scope(_db()) as session:
        record = SettingRepository(session).get(AUTH_KEY) or {}
    if not record.get("token_hash"):
        return False
    return hmac.compare_digest(_hash(token, record.get("salt", "")), record["token_hash"])


def create_session() -> str:
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    session_id = secrets.token_urlsafe(32)
    now = _now()
    with session_scope(_db()) as session:
        repo = SettingRepository(session)
        sessions = {k: v for k, v in (repo.get(SESSIONS_KEY) or {}).items()
                    if datetime.fromisoformat(v) > now}
        sessions[_hash(session_id, "")] = (now + timedelta(days=SESSION_DAYS)).isoformat()
        repo.set(SESSIONS_KEY, sessions)
    return session_id


def verify_session(session_id: str) -> bool:
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    if not session_id:
        return False
    with session_scope(_db()) as session:
        expires = (SettingRepository(session).get(SESSIONS_KEY) or {}).get(_hash(session_id, ""))
    return bool(expires) and datetime.fromisoformat(expires) > _now()


def drop_session(session_id: str) -> None:
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    with session_scope(_db()) as session:
        repo = SettingRepository(session)
        sessions = dict(repo.get(SESSIONS_KEY) or {})
        if sessions.pop(_hash(session_id or "", ""), None) is not None:
            repo.set(SESSIONS_KEY, sessions)


def drop_other_sessions(keep_session_id: Optional[str]) -> int:
    """Rimuove le altre sessioni attive tenendo solo keep_session_id (se presente).
    Restituisce quante sessioni attive sono state tolte; il token API non cambia."""
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    now = _now()
    keep_hash = _hash(keep_session_id, "") if keep_session_id else None
    with session_scope(_db()) as session:
        repo = SettingRepository(session)
        raw = repo.get(SESSIONS_KEY) or {}
        active = {k: v for k, v in raw.items() if datetime.fromisoformat(v) > now}
        kept = {keep_hash: active[keep_hash]} if keep_hash and keep_hash in active else {}
        removed = len(active) - len(kept)
        if kept != raw:
            repo.set(SESSIONS_KEY, kept)
    return removed


def create_login_code(db=None, ttl_seconds: int = LOGIN_CODE_SECONDS) -> str:
    """Codice monouso per aprire una sessione dal browser (GET /login?code=...)."""
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    code = secrets.token_urlsafe(24)
    now = _now()
    with session_scope(db or _db()) as session:
        repo = SettingRepository(session)
        codes = {k: v for k, v in (repo.get(LOGIN_CODES_KEY) or {}).items()
                 if datetime.fromisoformat(v) > now}
        codes[_hash(code, "")] = (now + timedelta(seconds=ttl_seconds)).isoformat()
        repo.set(LOGIN_CODES_KEY, codes)
    return code


def consume_login_code(code: str) -> bool:
    """True se il codice era valido; comunque non è più utilizzabile."""
    from rt.db.repositories import SettingRepository
    from rt.db.session import session_scope
    if not code:
        return False
    with session_scope(_db()) as session:
        repo = SettingRepository(session)
        codes = dict(repo.get(LOGIN_CODES_KEY) or {})
        expires = codes.pop(_hash(code, ""), None)
        if expires is not None:
            repo.set(LOGIN_CODES_KEY, codes)
    return bool(expires) and datetime.fromisoformat(expires) > _now()


def require_auth(request: Request, credentials: Optional[HTTPAuthorizationCredentials]) -> str:
    """Restituisce l'attore ("api") o solleva 401/403."""
    if request.app.state.auth_disabled:
        return "api"
    if credentials is not None:
        if credentials.scheme.lower() == "bearer" and verify_token(credentials.credentials):
            return "api"
        raise ApiError(401, "unauthorized", "Token non valido.")
    session_id = request.cookies.get(SESSION_COOKIE)
    if session_id and verify_session(session_id):
        if request.method not in SAFE_METHODS:
            header = request.headers.get(CSRF_HEADER, "")
            cookie = request.cookies.get(CSRF_COOKIE, "")
            if not header or not cookie or not hmac.compare_digest(header, cookie):
                raise ApiError(403, "csrf_failed", "Token CSRF mancante o non valido.")
        return "api"
    raise ApiError(401, "unauthorized", "Autenticazione richiesta.")
