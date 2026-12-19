"""Stato del servizio e sessione della SPA."""
import os
import sys
import threading
from typing import Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Query, Request, Response
from pydantic import BaseModel, Field

from rt.api import auth, schemas
from rt.api.deps import Actor
from rt.api.errors import ApiError, ErrorResponse

router = APIRouter(tags=["sistema"])


class Health(BaseModel):
    status: str = "ok"
    version: str
    database: bool
    instance: Optional[str] = Field(
        None,
        description="Impronta anonima dell'utente del computer che esegue questo RT: due utenti dello stesso Mac hanno RT diversi",
    )


@router.get("/health", response_model=Health, summary="Stato del servizio (senza autenticazione)")
def health(request: Request) -> Health:
    # Versione letta all'avvio: durante un aggiornamento il file VERSION cambia prima che questo processo si fermi.
    from rt.core import paths
    from rt.db.engine import get_database
    return Health(version=request.app.version, database=get_database() is not None, instance=paths.instance_id())


@router.post("/system/quit", status_code=204, summary="Ferma RT e il worker (solo da questo computer)",
             responses={401: {"model": ErrorResponse}, 403: {"model": ErrorResponse}, 409: {"model": ErrorResponse}})
def quit_system(request: Request, _actor: Actor) -> Response:
    import ipaddress

    def local(host: str) -> bool:
        try:
            return ipaddress.ip_address(host).is_loopback
        except ValueError:
            return False

    peer = request.client.host if request.client else ""
    forwarded = request.headers.get("x-forwarded-for", "")
    if (not local(peer) or request.headers.get("forwarded")
            or any(not local(host.strip()) for host in forwarded.split(",") if host.strip())):
        raise ApiError(403, "local_only", "RT si può spegnere solo da questo computer.")
    server = getattr(request.app.state, "uvicorn_server", None)
    if server is None:
        raise ApiError(409, "quit_unavailable", "Questo server si ferma dal terminale o dai servizi.")

    def _close_desktop_window() -> None:
        try:
            from rt.window import close_existing_window
            close_existing_window()
        except Exception:
            pass

    threading.Thread(target=_close_desktop_window, name="rt-quit-window", daemon=False).start()
    server.should_exit = True
    return Response(status_code=204)


class SystemInfo(BaseModel):
    version: str = Field(description="Versione di RT installata (come 'rt -v')")
    prerelease: bool = Field(description="True per una beta o release candidate (es. 4.1.0b2)")
    build: Optional[str] = Field(None, description="Informazioni di build per l'app (build N · commit · data)")
    update_channel: str = Field(description="Canale di aggiornamento: stable o beta ('rt -u --beta' / '--stable')")
    install_dir: str = Field(description="Cartella del codice di RT")
    data_dir: str = Field(description="Cartella dati di RT (o RT_DATA_DIR): canale, rt.db, media")
    config_dir: str = Field(description="Cartella config/ in uso")
    python_version: str
    platform: str
    donazioni_url: str = Field(default="", description="URL per sostenere RT (donazioni)")
    community_discord_url: str = Field(default="", description="URL del server Discord della community")
    feedback_bug_url: str = Field(default="", description="URL del modulo per segnalare un bug")
    feedback_feature_url: str = Field(default="", description="URL del modulo per proporre una funzione")


class CacheUsage(BaseModel):
    entries: int = Field(ge=0, description="Numero di file nella cache")
    bytes: int = Field(ge=0, description="Dimensione dei file in byte")


class CacheInfo(BaseModel):
    audio: CacheUsage
    waveform: CacheUsage
    total: CacheUsage


@router.get("/system/cache", response_model=CacheInfo, summary="Spazio occupato dalla cache audio e dalle forme d’onda")
def system_cache(_actor: Actor) -> CacheInfo:
    from rt.services.audio_service import cache_info
    return CacheInfo(**cache_info())


@router.delete("/system/cache", response_model=CacheInfo, summary="Svuota la cache e restituisce lo spazio liberato")
def clear_system_cache(_actor: Actor) -> CacheInfo:
    from rt.services.audio_service import clear_cache
    return CacheInfo(**clear_cache())


class CompactAudioPreview(BaseModel):
    file_convertibili: int
    bytes_convertibili: int
    file_orfani: int
    bytes_orfani: int
    file_grezzi: int = 0
    bytes_grezzi: int = 0
    immagini_png: int = 0
    bytes_immagini_png: int = 0
    spazio_stimato_liberato: int


@router.get("/system/compact-audio/preview", response_model=CompactAudioPreview,
            summary="Stima dello spazio liberato alleggerendo audio e immagini")
def preview_compact_audio_endpoint(_actor: Actor) -> CompactAudioPreview:
    from rt.services.audio_compaction import preview_compact_audio
    return CompactAudioPreview(**preview_compact_audio())


@router.post("/system/compact-audio", response_model=schemas.JobAccepted, status_code=202,
             summary="Avvia il job per alleggerire audio e immagini (m4a, WebP, rimozione file superflui)")
def start_compact_audio(actor: Actor):
    from rt.api.jobs import enqueue_job
    return enqueue_job("compact_audio", None, {}, actor)


@router.get("/system/logs/debug", response_model=schemas.DebugLogOut,
            summary="Raccoglie i registri di RT delle ultime ore per il debug (senza segreti)")
def get_system_debug_logs(
    _actor: Actor,
    hours: int = Query(12, ge=1, le=72, description="Numero di ore di registro da includere (1..72)"),
) -> schemas.DebugLogOut:
    from rt.services.debug_bundle import logs_debug_text
    text, meta = logs_debug_text(hours=hours)
    return schemas.DebugLogOut(testo=text, bytes=meta["bytes"], troncato=meta["troncato"])


@router.get("/system/logs/debug/download",
            summary="Scarica i registri di debug e le informazioni di sistema (senza segreti)",
            response_class=Response,
            responses={200: {"content": {"text/plain": {}},
                             "description": "File di testo con registri e informazioni di sistema"}})
def download_system_debug_logs(
    _actor: Actor,
    hours: int = Query(12, ge=1, le=72, description="Numero di ore di registro da includere (1..72)"),
) -> Response:
    from datetime import datetime
    from urllib.parse import quote
    from rt.services.debug_bundle import SAVE_LOGS_LIMIT, logs_debug_text

    text, _meta = logs_debug_text(hours=hours, include_system_info=True, max_bytes=SAVE_LOGS_LIMIT)
    filename = datetime.now().astimezone().strftime("rt-registri-%Y%m%d-%H%M.txt")
    disposition = f"attachment; filename*=UTF-8''{quote(filename)}"
    return Response(content=text, media_type="text/plain; charset=utf-8", headers={"Content-Disposition": disposition})


@router.get("/system/feedback/bundle",
            summary="Scarica uno zip anonimizzato con registri e informazioni di sistema per le segnalazioni",
            response_class=Response,
            responses={200: {"content": {"application/zip": {}},
                             "description": "Archivio zip con registri anonimizzati e informazioni di sistema"}})
def download_feedback_bundle(
    _actor: Actor,
    hours: int = Query(12, ge=1, le=72, description="Numero di ore di registro da includere (1..72)"),
) -> Response:
    from datetime import datetime
    from urllib.parse import quote
    from rt.services.debug_bundle import feedback_bundle_zip

    zip_bytes, used_hours = feedback_bundle_zip(hours=hours)
    filename = datetime.now().astimezone().strftime("rt-segnalazione-%Y%m%d-%H%M.zip")
    disposition = f"attachment; filename*=UTF-8''{quote(filename)}"
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={
            "Content-Disposition": disposition,
            "X-RT-Ore": str(used_hours),
        },
    )


@router.get("/system/info", response_model=SystemInfo, summary="Versione, canale di aggiornamento e cartelle di RT")
def system_info(_actor: Actor) -> SystemInfo:
    import platform
    from rt.core import bundle, donazioni, paths
    from rt.core.config import _default_project_root
    from rt.core.feedback import feedback_url
    from rt.core.app_update import effective_channel
    from rt.core.version import get_current_version, is_prerelease
    root = _default_project_root()
    version = get_current_version(root)
    build_str = bundle.format_build(bundle.build_info(root))
    return SystemInfo(version=version, prerelease=is_prerelease(version),
                      build=build_str,
                      update_channel=effective_channel(version),
                      install_dir=str(root), data_dir=str(paths.data_dir()), config_dir=str(paths.config_dir(root)),
                      python_version=platform.python_version(),
                      platform=f"{platform.system()} {platform.release()} ({platform.machine()})",
                      donazioni_url=donazioni.donazioni_app_url(),
                      community_discord_url=donazioni.COMMUNITY_DISCORD_URL.strip(),
                      feedback_bug_url=feedback_url("bug"),
                      feedback_feature_url=feedback_url("feature"))


class UpdateProgress(BaseModel):
    phase: str = Field(description="idle, downloading, verifying, ready, installing o error")
    downloaded: int = Field(0, description="Byte già scaricati")
    total: Optional[int] = Field(None, description="Dimensione dell'installer in byte")
    error: Optional[str] = None
    target: Optional[str] = Field(None, description="Versione in installazione")


class AppUpdate(BaseModel):
    supported: bool = Field(description="True per l'app installata (RT.app, setup per Windows): si aggiorna da qui. "
                                        "False per install.sh, git o Docker: 'rt -u'")
    current: str
    latest: Optional[str] = Field(None, description="Ultima versione pubblicata")
    available: bool = Field(description="C'è una versione più recente con l'installer per questo sistema")
    asset_name: Optional[str] = None
    asset_size: Optional[int] = None
    notes_url: Optional[str] = None
    releases_url: str = Field(description="Pagina delle release")
    error: Optional[str] = Field(None, description="Controllo non riuscito (rete, GitHub)")
    channel: str = Field("stable", description="Canale di aggiornamento")
    prerelease: bool = Field(False, description="True se la versione disponibile è una beta")
    ready: bool = Field(False, description="True se l'installer è già scaricato e verificato su disco")
    progress: UpdateProgress


class UpdateChannelRequest(BaseModel):
    channel: str = Field(description="Canale di aggiornamento: 'stable' o 'beta'")


def _app_update(refresh: bool) -> AppUpdate:
    from rt.core import app_update
    info = app_update.cached_check(refresh=refresh)
    app_update.sync_last_error(target=info.latest)
    data = app_update.as_dict(info)
    data.pop("checked_at", None)
    data.pop("asset_url", None)
    return AppUpdate(**data, releases_url=app_update.RELEASES_PAGE,
                     progress=UpdateProgress(**app_update.STATE.snapshot()))


@router.get("/system/update", response_model=AppUpdate,
            summary="Aggiornamento dell'app: ultima versione e stato dell'installazione")
def system_update(_actor: Actor, refresh: bool = False) -> AppUpdate:
    return _app_update(refresh)


@router.post("/system/update", response_model=AppUpdate, status_code=202,
             summary="Avvia il download dell'aggiornamento (solo app installata)",
             responses={409: {"model": ErrorResponse}})
def start_system_update(_actor: Actor) -> AppUpdate:
    from rt.core import app_update
    info = app_update.cached_check(refresh=False)
    if not info.supported:
        raise ApiError(409, "update_unsupported", "Questa installazione si aggiorna da terminale con 'rt -u'.")
    if not info.available:
        raise ApiError(409, "no_update", info.error or "Nessun aggiornamento disponibile da scaricare.")
    if app_update.ready_file(info):
        return _app_update(False)
    if not app_update.start_download(info):
        raise ApiError(409, "update_running", "Un aggiornamento è già in corso.")
    return _app_update(False)


@router.post("/system/update/install", response_model=AppUpdate, status_code=202,
             summary="Installa l'aggiornamento già pronto su disco",
             responses={409: {"model": ErrorResponse}})
def install_system_update(_actor: Actor) -> AppUpdate:
    from rt.core import app_update
    info = app_update.cached_check(refresh=False)
    if not info.supported:
        raise ApiError(409, "update_unsupported", "Questa installazione si aggiorna da terminale con 'rt -u'.")
    if not app_update.ready_file(info):
        raise ApiError(409, "not_ready", "Nessun aggiornamento pronto per l'installazione.")
    try:
        app_update.start_install(info)
    except app_update.AppUpdateError as exc:
        raise ApiError(409, "not_ready", str(exc)) from None
    return _app_update(False)


@router.put("/system/update/channel", response_model=AppUpdate,
            summary="Imposta il canale di aggiornamento (stable o beta)")
def set_update_channel_endpoint(payload: UpdateChannelRequest, _actor: Actor) -> AppUpdate:
    from rt.core.version import set_update_channel
    try:
        set_update_channel(payload.channel)
    except (ValueError, OSError) as exc:
        raise ApiError(400, "invalid_channel", str(exc)) from None
    return _app_update(refresh=True)


@router.get("/system/opened-files/{token}",
            summary="Scarica un file consegnato dall'app per l'apertura",
            responses={404: {"model": ErrorResponse}})
def get_opened_file(token: str, _actor: Actor):
    from fastapi.responses import FileResponse
    from rt.core import opened_files
    file_path = opened_files.consume_token(token)
    if not file_path:
        raise ApiError(404, "not_found", "File aperto non trovato o token scaduto.")
    name = os.path.basename(file_path)
    return FileResponse(file_path, filename=name)


class ChangelogGroup(BaseModel):
    title: str
    items: list[str]


class ChangelogSection(BaseModel):
    version: str
    date: str
    groups: list[ChangelogGroup]


@router.get("/system/changelog", response_model=list[ChangelogSection], summary="Novità delle versioni installate")
def system_changelog(_actor: Actor) -> list[ChangelogSection]:
    from rt.core.changelog import read_changelog
    from rt.core.config import _default_project_root
    return [ChangelogSection(**section) for section in read_changelog(_default_project_root())]


class SessionRequest(BaseModel):
    token: str = Field(description="Token API mostrato da 'rt api'")


class SessionInfo(BaseModel):
    authenticated: bool = True
    csrf_token: str = Field(description="Da ripetere nell'header X-CSRF-Token per POST/PUT/DELETE")


@router.post("/auth/session", response_model=SessionInfo, summary="Apre una sessione con cookie (per la SPA)",
             responses={401: {"model": ErrorResponse}})
def create_session(body: SessionRequest, request: Request, response: Response) -> SessionInfo:
    if not request.app.state.auth_disabled and not auth.verify_token(body.token):
        raise ApiError(401, "unauthorized", "Token non valido.")
    return SessionInfo(csrf_token=open_browser_session(request, response))


def _https_request(request: Request) -> bool:
    """True se HTTPS diretto oppure se Tailscale Serve (loopback) inoltra una richiesta HTTPS."""
    if request.url.scheme == "https":
        return True
    from rt.api.readonly_auth import _is_loopback
    peer = request.client.host if request.client else ""
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return _is_loopback(peer) and proto == "https"


def open_browser_session(request: Request, response: Response) -> str:
    """Crea la sessione e imposta i cookie di sessione e CSRF; restituisce il valore CSRF."""
    session_id = auth.create_session()
    csrf = auth.secrets.token_urlsafe(24)
    max_age = auth.SESSION_DAYS * 86400
    secure = _https_request(request)
    response.set_cookie(auth.SESSION_COOKIE, session_id, max_age=max_age, httponly=True,
                        samesite="strict", secure=secure, path="/")
    response.set_cookie(auth.CSRF_COOKIE, csrf, max_age=max_age, httponly=False,
                        samesite="strict", secure=secure, path="/")
    return csrf


class LoginLink(BaseModel):
    url: str = Field(description="Link da aprire nel browser: apre la sessione una sola volta")
    expires_in: int = Field(description="Secondi di validità")


@router.post("/auth/login-link", response_model=LoginLink, summary="Crea un link di accesso monouso per il browser",
             responses={401: {"model": ErrorResponse}})
def create_login_link(request: Request, _actor: Actor) -> LoginLink:
    code = auth.create_login_code()
    return LoginLink(url=f"{str(request.base_url).rstrip('/')}/login?code={code}",
                     expires_in=auth.LOGIN_CODE_SECONDS)


class TailnetInfo(BaseModel):
    origin: Optional[str] = Field(None, description="Indirizzo di RT nella tailnet (https://nome-mac.tailnet.ts.net), "
                                                    "None senza Tailscale")
    serve: bool = Field(False, description="Tailscale Serve inoltra già l'indirizzo a RT")
    funnel: bool = Field(False, description="L'indirizzo è pubblico su Internet (Tailscale Funnel)")
    local_port: int = Field(8765, description="Porta locale su cui ascolta RT")


@router.get("/system/tailnet", response_model=TailnetInfo,
            summary="Indirizzo di RT per gli altri dispositivi della tailnet (es. iPhone)")
def system_tailnet(request: Request, _actor: Actor) -> TailnetInfo:
    from rt.core.tailscale import tailnet_address
    server = request.scope.get("server") or (None, None)
    port = int(server[1] or request.url.port or 8765)
    found = tailnet_address(port)
    if found is None:
        return TailnetInfo(local_port=port)
    return TailnetInfo(origin=found.origin, serve=found.serve, funnel=found.funnel, local_port=port)


class LanInfo(BaseModel):
    enabled: bool = Field(description="Accesso dalla stessa rete locale acceso nelle Impostazioni")
    active: bool = Field(description="Il server ascolta già sulla rete locale (non solo su 127.0.0.1)")
    addresses: list[str] = Field(default_factory=list,
                                 description="Indirizzi per gli altri dispositivi della rete: http://nome-mac.local:porta, poi gli IP")
    restarting: bool = Field(False, description="RT si sta riavviando per applicare la scelta")


class LanUpdate(BaseModel):
    enabled: bool


def _lan_info(request: Request, restarting: bool = False) -> LanInfo:
    from rt.core.lan import lan_addresses, lan_enabled
    from rt.api.server import LOOPBACK
    server = request.scope.get("server") or (None, None)
    port = int(server[1] or request.url.port or 8765)
    active = getattr(request.app.state, "bind_host", "127.0.0.1") not in LOOPBACK
    return LanInfo(enabled=lan_enabled(), active=active, addresses=lan_addresses(port), restarting=restarting)


@router.get("/system/lan", response_model=LanInfo,
            summary="Accesso dalla stessa rete locale (Wi-Fi di casa o hotspot): stato e indirizzi del computer")
def system_lan(request: Request, _actor: Actor) -> LanInfo:
    return _lan_info(request)


@router.put("/system/lan", response_model=LanInfo, summary="Accende o spegne l'accesso dalla rete locale (solo da questo computer)",
            responses={403: {"model": ErrorResponse}, 409: {"model": ErrorResponse}})
def put_system_lan(body: LanUpdate, request: Request, background: BackgroundTasks, _actor: Actor) -> LanInfo:
    from rt.api.readonly_auth import is_local_request
    from rt.core.lan import network_id, set_lan_enabled
    if not is_local_request(request):
        raise ApiError(403, "local_only", "L'accesso dalla rete locale si accende o si spegne solo da questo computer.")
    if body.enabled and network_id() is None:
        raise ApiError(409, "no_network", "Questo computer non è collegato a una rete locale (Wi-Fi o hotspot).")
    set_lan_enabled(body.enabled)
    info = _lan_info(request)
    server = getattr(request.app.state, "uvicorn_server", None)
    # Il server ascolta su un solo indirizzo: per cambiarlo si riavvia (dopo aver risposto).
    if server is not None and info.enabled != info.active:
        def restart() -> None:
            request.app.state.restart_requested = True
            server.should_exit = True
        background.add_task(restart)
        info.restarting = True
    return info


@router.delete("/auth/session", status_code=204, summary="Chiude la sessione della SPA")
def delete_session(request: Request, _actor: Actor) -> Response:
    auth.drop_session(request.cookies.get(auth.SESSION_COOKIE, ""))
    response = Response(status_code=204)
    secure = _https_request(request)
    response.delete_cookie(auth.SESSION_COOKIE, path="/", samesite="strict", secure=secure, httponly=True)
    response.delete_cookie(auth.CSRF_COOKIE, path="/", samesite="strict", secure=secure, httponly=False)
    return response


class DisconnectOthersResult(BaseModel):
    scollegati: int = Field(ge=0, description="Numero di altri dispositivi scollegati")


@router.post("/auth/sessions/scollega-altri", response_model=DisconnectOthersResult,
             summary="Scollega gli altri dispositivi (solo da questo computer)",
             responses={401: {"model": ErrorResponse}, 403: {"model": ErrorResponse}})
def disconnect_other_sessions(request: Request, _actor: Actor) -> DisconnectOthersResult:
    from rt.api.readonly_auth import is_local_request
    if not is_local_request(request):
        raise ApiError(403, "local_only", "Gli altri dispositivi si possono scollegare solo da questo computer.")
    removed = auth.drop_other_sessions(request.cookies.get(auth.SESSION_COOKIE))
    return DisconnectOthersResult(scollegati=removed)


class Me(BaseModel):
    actor: str


@router.get("/auth/me", response_model=Me, summary="Verifica le credenziali")
def me(actor: Actor) -> Me:
    return Me(actor=actor)


class ClientLogEntry(BaseModel):
    level: Literal["error", "warn"] = Field(description="console.error / errori non gestiti, oppure console.warn")
    message: str = Field(max_length=2000)
    page: str = Field("", max_length=300, description="Percorso della pagina della web app")
    stack: str = Field("", max_length=4000)


_client_log_seen: dict = {}
_client_log_lock = threading.Lock()
CLIENT_LOG_REPEAT_SECONDS = 60
CLIENT_LOG_PER_MINUTE = 60


def _one_line(text: str) -> str:
    return " ⏎ ".join(part.strip() for part in text.replace("\r", "\n").split("\n") if part.strip())


@router.post("/system/client-log", status_code=204,
             summary="Registra in api.log un errore o un avviso della console della web app",
             description="La web app inoltra console.error, console.warn ed errori non gestiti: così si "
                         "leggono nel registro anche senza aprire gli strumenti per sviluppatori. Lo stesso "
                         "messaggio si registra al massimo una volta al minuto.")
def client_log(entry: ClientLogEntry, _actor: Actor) -> Response:
    import time
    now = time.monotonic()
    key = (entry.level, entry.message)
    with _client_log_lock:
        for old, at in list(_client_log_seen.items()):
            if now - at > CLIENT_LOG_REPEAT_SECONDS:
                del _client_log_seen[old]
        if key in _client_log_seen or len(_client_log_seen) >= CLIENT_LOG_PER_MINUTE:
            return Response(status_code=204)
        _client_log_seen[key] = now
    icon = "🔴" if entry.level == "error" else "🟡"
    lines = [f"{icon} frontend {entry.level} [{_one_line(entry.page) or '?'}] {_one_line(entry.message)}"]
    lines += [f"    {line.strip()}" for line in entry.stack.splitlines()[:12] if line.strip()]
    # stdout del server è api.log, con data e ora (rt.core.log_stamp).
    print("\n".join(lines), flush=True)
    return Response(status_code=204)


class PptxConverterInfo(BaseModel):
    available: bool = Field(description="True se è disponibile almeno un convertitore affidabile per .pptx")
    methods: list[str] = Field(description="Nomi dei convertitori disponibili (es. LibreOffice, PowerPoint, Keynote)")
    quicklook_available: bool = Field(default=False, description="True su macOS se è disponibile Quick Look (qualità ridotta)")
    platform: str = Field(description="Piattaforma del server (sys.platform)")


class ConvertersInfo(BaseModel):
    pptx: PptxConverterInfo


@router.get("/system/converters", response_model=ConvertersInfo,
            summary="Programmi disponibili per rendere le presentazioni come immagini")
def get_system_converters(_actor: Actor) -> ConvertersInfo:
    from rt.core.materials import available_slide_methods, has_quicklook
    methods = available_slide_methods()
    return ConvertersInfo(
        pptx=PptxConverterInfo(
            available=bool(methods),
            methods=methods,
            quicklook_available=has_quicklook(),
            platform=sys.platform,
        )
    )


class SupportPromptState(BaseModel):
    visible: bool
    url: str


class SupportPromptEvent(BaseModel):
    event: Literal["opened", "hidden", "donated", "already_donated"]


@router.get("/system/support-prompt", response_model=SupportPromptState,
            summary="Stato del promemoria per sostenere RT")
def get_support_prompt(_actor: Actor) -> SupportPromptState:
    from rt.core.donazioni import donazioni_app_url
    from rt.services.support_prompt import check_support_prompt
    url = donazioni_app_url()
    visible = check_support_prompt() and bool(url)
    return SupportPromptState(visible=visible, url=url)


@router.post("/system/support-prompt", response_model=SupportPromptState,
             summary="Registra un'azione sul promemoria per sostenere RT")
def post_support_prompt(body: SupportPromptEvent, _actor: Actor) -> SupportPromptState:
    from rt.core.donazioni import donazioni_app_url
    from rt.services.support_prompt import record_support_event
    url = donazioni_app_url()
    visible = record_support_event(body.event) and bool(url)
    return SupportPromptState(visible=visible, url=url)
