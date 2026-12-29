"""Impostazioni della web app, segreti e notifiche Telegram.
Nessuna risposta contiene mai il valore di un segreto: solo "impostato sì/no"."""
import logging
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, Field, ValidationError

from rt.api.deps import Actor
from rt.api.errors import ApiError, require_telegram
from rt.core.config import DEFAULT_TELEGRAM_NOTIFY
from rt.core.jev_decision import JevDecisionConfig

router = APIRouter(tags=["impostazioni"])

# Il router personale entra nello stesso punto di registrazione delle impostazioni.
from rt.api.routers.preferences import router as preferences_router
router.include_router(preferences_router)
from rt.api.routers.question_settings import router as questions_router
router.include_router(questions_router)


class PromptTextIn(BaseModel):
    text: str = Field(max_length=20000)


class PromptOut(BaseModel):
    name: str
    label: str
    group: str
    default: str
    text: str
    customized: bool
    default_changed: bool


class LessonCostEstimate(BaseModel):
    cost_eur: Optional[float] = Field(None, description="Stima del costo in Euro per una lezione di 90 minuti")
    formatted: str = Field(description="Testo della stima: 'circa X € a lezione (stima)' o 'stima non disponibile'")


@router.get("/settings/estimate", response_model=LessonCostEstimate, summary="Stima dei costi per una lezione di 90 minuti")
def get_cost_estimate(
    _actor: Actor,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    prompt_price: Optional[float] = None,
    completion_price: Optional[float] = None,
):
    from rt.llm.pricing import estimate_lesson_cost, format_cost_estimate, estimate_configured_lesson_cost
    if provider and model:
        custom_pricing = None
        if prompt_price is not None and completion_price is not None and prompt_price >= 0 and completion_price >= 0:
            prov_key = provider.lower().strip()
            mod_key = model.lower().strip().lstrip("~")
            custom_pricing = {
                prov_key: {
                    mod_key: {
                        "input_per_million": float(prompt_price),
                        "output_per_million": float(completion_price),
                    }
                }
            }
        cost = estimate_lesson_cost(provider, model, custom_pricing=custom_pricing)
        return LessonCostEstimate(cost_eur=cost, formatted=format_cost_estimate(cost))
    cost, formatted = estimate_configured_lesson_cost()
    return LessonCostEstimate(cost_eur=cost, formatted=formatted)


@router.get("/settings/prompts", response_model=List[PromptOut], summary="Testo modificabile e predefinito per ogni prompt")
def list_prompts(actor: Actor):
    from rt.services.prompt_settings import list_prompts as _list_prompts
    return _list_prompts()


@router.put("/settings/prompts/{name}", response_model=PromptOut, summary="Salva il testo di un prompt; vuoto o uguale al predefinito lo ripristina")
def save_prompt(name: str, body: PromptTextIn, actor: Actor):
    from rt.services.prompt_settings import get_prompt, set_prompt
    _call(set_prompt, name, body.text)
    return get_prompt(name)


@router.delete("/settings/prompts/{name}", response_model=PromptOut, summary="Ripristina il testo predefinito di un prompt")
def reset_prompt(name: str, actor: Actor):
    from rt.services.prompt_settings import get_prompt, reset_prompt as _reset_prompt
    _call(_reset_prompt, name)
    return get_prompt(name)


def _project_root() -> Path:
    from rt.core.config import _default_project_root
    return Path(_default_project_root())


def _call(fn, *args, **kwargs):
    """Gli errori di validazione dei servizi diventano 422 con il loro messaggio."""
    from pydantic import ValidationError
    try:
        return fn(*args, **kwargs)
    except (ValueError, ValidationError) as exc:
        raise ApiError(422, "invalid_setting", str(exc).splitlines()[0] if str(exc) else "Valore non valido.")


# ---------------------------------------------------------------- schemi

class CredentialState(BaseModel):
    name: str
    provider: str = ""
    env_var: str = ""
    set: bool


class ConnectionCredential(BaseModel):
    name: str
    set: bool


class Connection(BaseModel):
    name: str
    provider: str
    base_url: str
    models: List[str]
    supports_batch: bool = False
    batch_models: List[str] = Field(default_factory=list)
    credentials: List[ConnectionCredential]


class PhaseAssignment(BaseModel):
    job: str
    label: str
    connection: Optional[str] = None
    model: Optional[str] = None
    batch: bool = False
    temperature: Optional[float] = Field(None, description="Temperatura scelta per la fase (None = consigliata)")
    recommended_temperature: Optional[float] = Field(
        None, description="Temperatura che RT manda se la fase non ne ha una (None = predefinita del modello)")
    temperature_supported: Optional[bool] = Field(
        None, description="False se il modello non usa la temperatura (listino OpenRouter); None se non si sa")


class Transcription(BaseModel):
    engine: Literal["local", "custom"]
    base_url: Optional[str] = None
    model: Optional[str] = None
    api_key_set: bool
    recommended: str = Field(description="Motore consigliato su questo sistema")
    effective_engine: str = Field(description="Implementazione effettiva usata a runtime")
    macparakeet_fallback: bool = Field(description="Campo legacy (sempre False con engine='local')")
    macparakeet_available: bool = Field(description="Implementazione nativa Mac disponibile (Apple Silicon)")
    macparakeet_installed: bool
    parakeet_available: bool = Field(description="Implementazione locale ONNX disponibile")
    parakeet_model_ready: bool


class TelegramSettings(BaseModel):
    enabled: bool = Field(False, description="Notifiche Telegram attive nella chat personale (spente di predefinito)")
    bot_token_set: bool
    bot_token_preview: Optional[str] = Field(None, description="Primi e ultimi caratteri del token (es. 1234…wXyZ); "
                                                               "il valore completo solo con POST /settings/telegram/reveal")
    chat_id_set: bool = False
    chat_id_preview: Optional[str] = Field(None, description="Primi e ultimi caratteri del Chat ID")
    notify: Dict[str, bool] = Field(default_factory=lambda: dict(DEFAULT_TELEGRAM_NOTIFY),
                                    description="Eventi per cui inviare una notifica Telegram")


class WorkerSettings(BaseModel):
    running: int = Field(0, description="Worker attivi ora (uno per job eseguibile insieme)")


class NoticeSettings(BaseModel):
    dismissed: List[str] = Field(description="Avvisi nascosti con 'Non mostrare più' (preview_edit_beta, preview_edit_issues, setup_wizard)")


class NoticeIn(BaseModel):
    notice: Literal["preview_edit_beta", "preview_edit_issues", "setup_wizard"]
    dismissed: bool = True


class CustomStudyStatusIn(BaseModel):
    id: str = Field(max_length=16)
    nome: str = Field(max_length=24)
    colore: str = "text-amber-500"
    icona: str = "Star"
    salta: bool = Field(default=False, description="Aprendo lo Studio si salta l'unità, come Appresa e Ignorata")
    appresa: bool = Field(default=False, description="Le unità con questo stato contano come apprese nei riepiloghi di studio")


class PreferencesSettings(BaseModel):
    soglia_spesa_lezione_usd: Optional[float] = Field(
        default=None, gt=0, allow_inf_nan=False, description="Soglia di spesa stimata per lezione in dollari"
    )
    modalita_scaletta: Literal["auto", "timer", "manual"] = Field(default="auto", description="Approvazione della scaletta: auto, timer o manual")
    secondi_approvazione: int = Field(default=10, ge=1, le=3600, description="Secondi di attesa per l'approvazione automatica della scaletta in modalità timer")
    sfondo_gruppi: Literal["colori", "grigi", "niente"] = Field(default="colori", description="Sfondo dei gruppi in Lezioni")
    modalita_arricchimento: Literal["manuale", "automatica", "disattivata"] = Field(default="manuale", description="Modalità dell'arricchimento")
    chiusura_x: Literal["background", "esci"] = Field(default="background", description="Azione chiudendo la finestra dell'app con la X")
    avvia_all_accesso: bool = Field(default=True, description="Avvia RT all'accesso su macOS")


class StudyStatusesUpdate(BaseModel):
    stati_studio: List[CustomStudyStatusIn] = Field(default_factory=list, description="Stati di studio personalizzati")
    ordine_stati_studio: List[str] = Field(default_factory=list, description="Ordine di tutti gli stati di studio")


class RewriteSettings(BaseModel):
    context_mode: Literal["macro", "all"] = "macro"
    parallel_macros: int = Field(default=4, ge=1, le=8)


class AutoModelPricing(BaseModel):
    input_per_million: Optional[float] = None
    output_per_million: Optional[float] = None
    reasoning_per_million: Optional[float] = None
    cached_input_per_million: Optional[float] = None
    per_image: bool = False
    source: str = "openrouter"


class Settings(BaseModel):
    worker: WorkerSettings
    notices: NoticeSettings
    transcription: Transcription
    telegram: TelegramSettings
    phases: List[PhaseAssignment] = Field(description="Modello assegnato a ciascuna fase LLM")
    connections: List[Connection]
    credentials: List[CredentialState]
    pricing: Dict[str, Dict[str, Dict[str, Any]]]
    auto_pricing: Dict[str, Dict[str, AutoModelPricing]] = Field(
        default_factory=dict,
        description="Prezzi automatici letti dal listino del provider (solo OpenRouter)",
    )
    preferences: PreferencesSettings = Field(default_factory=PreferencesSettings, description="Preferenze generali")
    stati_studio: List[CustomStudyStatusIn] = Field(default_factory=list, description="Stati di studio personalizzati")
    ordine_stati_studio: List[str] = Field(default_factory=lambda: ["da-imparare", "in-apprendimento", "appreso", "ignorata"], description="Ordine di tutti gli stati di studio")
    rewrite: RewriteSettings = Field(default_factory=RewriteSettings, description="Configurazione della rielaborazione")
    secrets_encrypted: bool = Field(description="True se i segreti sono nell'archivio cifrato (rt secrets init)")
    secrets_unreadable: bool = Field(False, description="True se l'archivio cifrato c'è ma non si apre: "
                                                        "le chiavi nuove finiscono nel .env non cifrato")
    data_dir: Optional[str] = Field(None, description="Cartella dati in uso da questo processo: rt.db e media/")
    setup_required: bool = Field(False, description="True se manca un passo obbligatorio della configurazione e la SPA "
                                                    "apre la configurazione guidata (oggi nessuno: le lezioni stanno "
                                                    "nel database della cartella dati)")


class TranscriptionIn(BaseModel):
    engine: Literal["local", "macparakeet", "parakeet", "custom"]
    base_url: str = ""
    model: str = ""
    api_key: Optional[str] = Field(None, description="Lascia vuoto per non cambiarla")


class TelegramIn(BaseModel):
    bot_token: Optional[str] = Field(None, description="Lascia vuoto per non cambiarlo")
    chat_id: Optional[str] = Field(None, description="ID della chat personale; lascia vuoto per non cambiarlo")


class TelegramChatIn(BaseModel):
    bot_token: Optional[str] = Field(None, description="Token nuovo da salvare insieme alla chat; vuoto = quello salvato")


class TelegramChatOut(BaseModel):
    found: bool
    name: Optional[str] = Field(None, description="Nome della chat trovata")
    message: str


class TelegramTestOut(BaseModel):
    ok: bool
    message: str


class RevealIn(BaseModel):
    field: Literal["bot_token", "chat_id"]


class RevealOut(BaseModel):
    field: str
    value: Optional[str] = Field(None, description="Valore completo, null se non impostato")


class Notification(BaseModel):
    sent_at: str
    kind: str = Field(description="lezione_pronta, verifica_pronta, scaletta_da_approvare, issue_da_decidere, pausa_finita, errore o prova")
    text: str
    ok: bool = True


class NotificationsClearedOut(BaseModel):
    cleared: int


class ConnectionIn(BaseModel):
    name: str
    provider: Literal["openrouter", "google", "deepseek", "openai_compatible"]
    base_url: str = ""
    # Ogni chiave è un salvataggio su disco: senza limite 100 chiavi tengono ferma la richiesta ~10 s
    api_keys: List[str] = Field(min_length=1, max_length=20)


class ModelIn(BaseModel):
    model: str


class ConnectionKeyIn(BaseModel):
    api_key: str = Field(max_length=10000)


class CatalogModelOut(BaseModel):
    id: str
    name: str
    prompt_price: Optional[float] = None
    completion_price: Optional[float] = None
    recommended: bool = False
    recommended_rank: Optional[int] = None
    input_modalities: Optional[List[str]] = None
    output_modalities: Optional[List[str]] = None
    supports_temperature: Optional[bool] = None


class ConnectionVerifyIn(BaseModel):
    provider: Literal["openrouter", "google", "deepseek", "openai_compatible"]
    base_url: str = ""
    api_key: str = Field(min_length=1)


class ConnectionVerifyOut(BaseModel):
    ok: bool
    models_count: int = 0
    message: str


class PhaseIn(BaseModel):
    connection: str
    model: str
    batch: bool = False


class PhaseTemperatureIn(BaseModel):
    temperature: Optional[float] = Field(None, ge=0.0, le=1.5, description="None = torna alla consigliata")


class RouteIn(BaseModel):
    provider: str
    credential: str = ""
    model: str
    base_url: str = ""
    round_robin: bool = False
    round_robin_credentials: Optional[List[str]] = None
    batch: bool = False


class RouteOut(BaseModel):
    job: str
    role: str
    provider: str
    credential: str
    model: str
    base_url: str
    round_robin: bool
    batch: bool = False


class SecretIn(BaseModel):
    value: str = Field(min_length=1)


class SecretSaved(BaseModel):
    name: str
    set: bool = True
    stored_in: Literal["store", "env"]


class SecretDeleted(BaseModel):
    name: str
    set: bool = False
    removed_from: List[Literal["store", "env"]] = Field(
        description="Dove era salvato; vuoto se non c'era (l'eliminazione è idempotente)")


class ModelTestIn(BaseModel):
    connection: str
    model: str
    mock: bool = False
    vision: bool = False


class ModelTestOut(BaseModel):
    ok: bool
    connection: str
    provider: str
    model: str
    latency_ms: Optional[int] = Field(None, description="Durata della chiamata in millisecondi")
    status_code: Optional[int] = Field(None, description="Stato HTTP della risposta del provider")
    reply: Optional[str] = Field(None, description="Inizio della risposta del modello")
    message: str = Field(description="Esito leggibile, anche l'errore del provider (sanificato)")
    vision_verified: bool = False


# ---------------------------------------------------------------- lettura

@router.get("/settings", response_model=Settings, summary="Tutte le impostazioni (nessun valore segreto)")
def get_settings(_actor: Actor):
    from rt.services.settings_service import snapshot
    return snapshot(_project_root())


# ---------------------------------------------------------------- scrittura

@router.put("/settings/notices", response_model=Settings,
            summary="Nasconde o rimostra un avviso della web ('Non mostrare più'), per tutti i browser")
def put_notice(body: NoticeIn, _actor: Actor):
    from rt.services.settings_service import save_notice, snapshot
    _call(save_notice, _project_root(), body.notice, body.dismissed)
    return snapshot(_project_root())


@router.put("/settings/preferences", response_model=Settings, summary="Salva le preferenze generali")
def put_preferences(body: PreferencesSettings, _actor: Actor):
    from rt.services.settings_service import save_preferences, snapshot
    _call(save_preferences, _project_root(), body.model_dump(exclude_unset=True))
    return snapshot(_project_root())


@router.put("/settings/study-statuses", response_model=Settings, summary="Salva stati di studio personalizzati")
def put_study_statuses(body: StudyStatusesUpdate, _actor: Actor):
    from rt.services.settings_service import save_study_statuses, snapshot
    _call(save_study_statuses, _project_root(), body.model_dump())
    return snapshot(_project_root())


class RewriteIn(BaseModel):
    context_mode: Literal["macro", "all"]
    parallel_macros: Optional[int] = Field(None, ge=1, le=8)


@router.put("/settings/rewrite", response_model=Settings, summary="Configurazione della rielaborazione")
def put_rewrite(body: RewriteIn, _actor: Actor):
    from rt.services.settings_service import save_rewrite, snapshot
    _call(save_rewrite, _project_root(), body.context_mode, body.parallel_macros)
    return snapshot(_project_root())


@router.put("/settings/transcription", response_model=Settings, summary="Motore di trascrizione")
def put_transcription(body: TranscriptionIn, _actor: Actor):
    from rt.services.settings_service import save_transcription, snapshot
    _call(save_transcription, _project_root(), body.engine, body.base_url, body.model, body.api_key or "")
    return snapshot(_project_root())


class TelegramEnabledIn(BaseModel):
    enabled: bool


class TelegramNotifyIn(BaseModel):
    notify: Dict[str, bool]


@router.put("/settings/telegram/enabled", response_model=Settings, summary="Accende o spegne le notifiche Telegram")
def put_telegram_enabled(body: TelegramEnabledIn, _actor: Actor):
    from rt.services.settings_service import set_telegram_enabled, snapshot
    _call(set_telegram_enabled, _project_root(), body.enabled)
    return snapshot(_project_root())


@router.put("/settings/telegram/notify", response_model=Settings, summary="Sceglie quali eventi inviano notifiche Telegram")
def put_telegram_notify(body: TelegramNotifyIn, _actor: Actor):
    from rt.services.settings_service import save_telegram_notify, snapshot
    _call(save_telegram_notify, _project_root(), body.notify)
    return snapshot(_project_root())


@router.put("/settings/telegram", response_model=Settings, summary="Notifiche Telegram: token del bot e chat personale")
def put_telegram(body: TelegramIn, _actor: Actor):
    from rt.services.settings_service import save_telegram, snapshot
    _call(save_telegram, _project_root(), body.bot_token or "", body.chat_id or "")
    return snapshot(_project_root())


@router.post("/settings/telegram/chat", response_model=TelegramChatOut,
             summary="Trova la chat di chi ha scritto /start al bot e la salva per le notifiche")
def find_telegram_chat(body: TelegramChatIn, _actor: Actor):
    from rt.services.settings_service import save_telegram, telegram_value
    from rt.telegram.client import TelegramAPIError
    from rt.telegram.notify import detect_private_chat
    token = (body.bot_token or "").strip() or telegram_value("bot_token")
    if not token:
        raise ApiError(409, "telegram_not_configured", "Incolla prima il token del bot.")
    try:
        chat = detect_private_chat(token)
    except TelegramAPIError as exc:
        logging.getLogger(__name__).warning("Telegram non raggiungibile: %s", str(exc).replace(token, "[token]"))
        raise ApiError(502, "telegram_unreachable", "Impossibile contattare Telegram: controlla il token e riprova.") from exc
    if chat is None:
        return TelegramChatOut(found=False, message="Nessun messaggio ricevuto: scrivi /start al bot su Telegram e riprova.")
    _call(save_telegram, _project_root(), (body.bot_token or "").strip(), chat["chat_id"])
    return TelegramChatOut(found=True, name=chat["name"] or None,
                           message=f"Chat collegata{': ' + chat['name'] if chat['name'] else ''}.")


@router.post("/settings/telegram/reveal", response_model=RevealOut,
             summary="Valore completo del token del bot o del Chat ID, solo su richiesta esplicita")
def reveal_telegram(body: RevealIn, response: Response, _actor: Actor):
    from rt.services.settings_service import telegram_value
    response.headers["Cache-Control"] = "no-store"
    return RevealOut(field=body.field, value=telegram_value(body.field) or None)


@router.post("/settings/telegram/test", response_model=TelegramTestOut, summary="Manda un messaggio di prova nella chat")
def test_telegram(_actor: Actor):
    require_telegram()
    from rt.telegram.notify import send_test
    return send_test()


@router.get("/telegram/notifications", response_model=List[Notification],
            summary="Ultime notifiche inviate (lezione pronta, decisioni, errori, prove)")
def notifications(_actor: Actor, limit: int = Query(20, ge=1, le=50)):
    from rt.telegram.notify_log import recent_notifications
    return recent_notifications(limit)


@router.delete("/telegram/notifications", response_model=NotificationsClearedOut,
               summary="Svuota lo storico delle notifiche inviate in RT (i messaggi su Telegram restano)")
def delete_notifications(_actor: Actor):
    from rt.telegram.notify_log import clear_notifications
    return NotificationsClearedOut(cleared=clear_notifications())


@router.post("/settings/connections", response_model=Settings, status_code=201,
             summary="Nuova connessione LLM (provider, base URL, una o più chiavi)")
def post_connection(body: ConnectionIn, _actor: Actor):
    from rt.services.connections_service import save_connection
    from rt.services.settings_service import snapshot
    _call(save_connection, _project_root(), body.name, body.provider, body.base_url, body.api_keys)
    return snapshot(_project_root())


@router.post("/settings/connections/verify", response_model=ConnectionVerifyOut,
             summary="Verifica una chiave API scaricando l'elenco dei modelli senza salvare la connessione")
def verify_connection(body: ConnectionVerifyIn, _actor: Actor):
    from rt.services.connections_service import verify_connection_key
    return verify_connection_key(body.provider, body.base_url, body.api_key)


@router.get("/settings/connections/{name}/catalog", response_model=List[CatalogModelOut],
            summary="Catalogo dei modelli di una connessione (cache 10 min, fallback ai modelli noti)")
def get_connection_catalog(
    name: str,
    response: Response,
    _actor: Actor,
    phase: Optional[str] = Query(None, description="Fase per cui filtrare e ordinare i modelli consigliati"),
):
    from rt.services.connections_service import connection_catalog, connection_names
    if name not in connection_names(_project_root()):
        raise ApiError(404, "connection_not_found", "Connessione inesistente.")
    items, fallback = connection_catalog(_project_root(), name, phase=phase)
    if fallback:
        response.headers["X-Catalog-Fallback"] = "1"
    return items


@router.post("/settings/connections/{name}/models", response_model=Settings, summary="Aggiunge un modello a una connessione")
def post_connection_model(name: str, body: ModelIn, _actor: Actor):
    from rt.services.connections_service import add_model
    from rt.services.settings_service import snapshot
    _call(add_model, _project_root(), name, body.model)
    return snapshot(_project_root())


@router.delete("/settings/connections/{name}/models/{model:path}", response_model=Settings,
               summary="Rimuove un modello da una connessione (409 se usato da una fase o dal classificatore)")
def delete_connection_model(name: str, model: str, _actor: Actor):
    from rt.services.connections_service import ModelInUse, connection_names, remove_model
    from rt.services.settings_service import snapshot
    if name not in connection_names(_project_root()):
        raise ApiError(404, "connection_not_found", "Connessione inesistente.")
    try:
        remove_model(_project_root(), name, model)
    except LookupError as exc:
        raise ApiError(404, "model_not_found", str(exc))
    except ModelInUse as exc:
        raise ApiError(409, "model_in_use", str(exc), details={"usages": exc.usages})
    return snapshot(_project_root())


@router.post("/settings/connections/{name}/credentials", response_model=Settings,
             summary="Aggiunge una chiave API a una connessione esistente")
def post_connection_credential(name: str, body: ConnectionKeyIn, _actor: Actor):
    from rt.security.secrets import SecretStoreError
    from rt.services.connections_service import add_connection_key, connection_names
    from rt.services.settings_service import snapshot
    if name not in connection_names(_project_root()):
        raise ApiError(404, "connection_not_found", "Connessione inesistente.")
    try:
        _call(add_connection_key, _project_root(), name, body.api_key)
    except SecretStoreError as exc:
        raise ApiError(409, "secret_store_unavailable", str(exc))
    return snapshot(_project_root())


@router.delete("/settings/connections/{name}/credentials/{credential}", response_model=Settings,
               summary="Elimina una chiave API da una connessione (409 se usata o ultima chiave di una connessione usata)")
def delete_connection_credential(name: str, credential: str, _actor: Actor):
    from rt.security.secrets import SecretStoreError
    from rt.services.connections_service import CredentialInUse, connection_names, remove_connection_key
    from rt.services.settings_service import snapshot
    if name not in connection_names(_project_root()):
        raise ApiError(404, "connection_not_found", "Connessione inesistente.")
    try:
        remove_connection_key(_project_root(), name, credential)
    except LookupError as exc:
        raise ApiError(404, "credential_not_found", str(exc))
    except CredentialInUse as exc:
        raise ApiError(409, "credential_in_use", str(exc), details={"usages": exc.usages})
    except SecretStoreError as exc:
        raise ApiError(409, "secret_store_unavailable", str(exc))
    return snapshot(_project_root())


@router.delete("/settings/connections/{name}", response_model=Settings,
               summary="Elimina una connessione con i suoi modelli e le sue chiavi (409 se una route o il classificatore la usa)")
def delete_connection(name: str, _actor: Actor):
    from rt.security.secrets import SecretStoreError
    from rt.services.connections_service import ConnectionInUse, connection_names, delete_connection
    from rt.services.settings_service import snapshot
    if name not in connection_names(_project_root()):
        raise ApiError(404, "connection_not_found", "Connessione inesistente.")
    try:
        delete_connection(_project_root(), name)
    except ConnectionInUse as exc:
        raise ApiError(409, "connection_in_use", str(exc), details={"usages": exc.usages})
    except SecretStoreError as exc:
        raise ApiError(409, "secret_store_unavailable", str(exc))
    return snapshot(_project_root())


@router.put("/settings/phases/{job}", response_model=Settings,
            summary="Assegna connessione e modello a una fase (outline, rewrite, review, recall, immagini, chat)")
def put_phase(job: str, body: PhaseIn, _actor: Actor):
    from rt.services.connections_service import assign_phase
    from rt.services.settings_service import snapshot
    _call(assign_phase, _project_root(), job, body.connection, body.model, batch=body.batch)
    return snapshot(_project_root())


@router.put("/settings/phases/{job}/temperature", response_model=Settings,
            summary="Temperatura di una fase (null = valore consigliato da RT)")
def put_phase_temperature(job: str, body: PhaseTemperatureIn, _actor: Actor):
    from rt.services.connections_service import PHASES
    from rt.services.settings_service import save_phase_temperature, snapshot
    if job not in dict(PHASES) or job == "enrichment_image":
        raise ApiError(404, "phase_not_found", "Fase non riconosciuta.")
    _call(save_phase_temperature, _project_root(), job, body.temperature)
    return snapshot(_project_root())


@router.delete("/settings/phases/{job}", response_model=Settings,
               summary="Ripristina il ripiego predefinito per una fase (es. Chat dello Studio come la Revisione)")
def delete_phase(job: str, _actor: Actor):
    from rt.services.connections_service import clear_phase
    from rt.services.settings_service import snapshot
    _call(clear_phase, _project_root(), job)
    return snapshot(_project_root())


@router.get("/settings/routes/{job}/{role}", response_model=RouteOut, summary="Route di un job LLM (primaria, secondaria, fallback)")
def get_route(job: str, role: str, _actor: Actor):
    from rt.services.settings_service import ROUTE_ROLES, route_batch, route_settings
    if role not in ROUTE_ROLES:
        raise ApiError(404, "route_not_found", "Ruolo non riconosciuto.")
    provider, credential, model, base_url, round_robin = route_settings(_project_root(), job, role)
    return RouteOut(job=job, role=role, provider=provider, credential=credential, model=model,
                    base_url=base_url, round_robin=round_robin, batch=route_batch(_project_root(), job, role))


@router.put("/settings/routes/{job}/{role}", response_model=RouteOut, summary="Salva la route di un job LLM")
def put_route(job: str, role: str, body: RouteIn, actor: Actor):
    from rt.services.settings_service import save_route
    _call(save_route, _project_root(), job, role, body.provider, body.credential, body.model,
          body.base_url, body.round_robin, body.round_robin_credentials, batch=body.batch)
    return get_route(job, role, actor)


@router.delete("/settings/routes/{job}/{role}", response_model=RouteOut,
               summary="Elimina la route secondaria di un job LLM (la primaria non si elimina)")
def delete_route(job: str, role: str, actor: Actor):
    from rt.services.settings_service import clear_route
    _call(clear_route, _project_root(), job, role)
    return get_route(job, role, actor)


@router.put("/settings/pricing", response_model=Settings, summary="Pricing custom per provider e modello (USD per 1M token)")
def put_pricing(body: Dict[str, Dict[str, Dict[str, Any]]], _actor: Actor):
    from rt.services.settings_service import save_pricing, snapshot
    _call(save_pricing, _project_root(), body)
    return snapshot(_project_root())


@router.post("/settings/models/test", response_model=ModelTestOut,
             summary="Prova connessione e modello con una chiamata minima (anche prima di salvarli)")
def post_model_test(body: ModelTestIn, _actor: Actor):
    from rt.services.probes import probe_model
    return _call(probe_model, _project_root(), body.connection, body.model, body.mock, vision=body.vision)


class DecisionModelIn(BaseModel):
    enabled: bool = False
    shadow: bool = True
    model: str = ""
    relevance_model: str = ""
    credential: str = "openrouter"
    threshold: float = Field(0.85, ge=0, le=1)
    relevance_mode: Literal["disabled", "shadow", "active"] = "shadow"
    relevance_prompt: str = Field("", max_length=20000)
    relevance_threshold: float = Field(0.85, ge=0, le=1)
    prefilter_type: Literal["choice", "noul", "score"] = "choice"
    prefilter_prompt: str = Field("", max_length=20000)
    relevance_decision: Optional[JevDecisionConfig] = Field(
        None, description="Domanda e mappatura del gate di rilevanza (None = invariata/predefinita)")
    prefilter_decision: Optional[JevDecisionConfig] = Field(
        None, description="Domanda e mappatura del prefiltro errori (None = invariata/predefinita)")


class DecisionModelOut(DecisionModelIn):
    relevance_decision: JevDecisionConfig
    prefilter_decision: JevDecisionConfig
    relevance_customized: bool = Field(False, description="True se la rilevanza non usa la domanda predefinita")
    prefilter_customized: bool = Field(False, description="True se il prefiltro non usa la domanda predefinita")
    templates: Dict[Literal["relevance", "prefilter"], Dict[Literal["choice", "noul", "score"], JevDecisionConfig]] = Field(
        description="Domanda e mappatura predefinite per fase e tipo di richiesta")


class DecisionProbeOut(BaseModel):
    ok: bool
    choice: str
    confidence: float
    request_type: Literal["choice", "noul", "score"] = "choice"


class DecisionTestIn(BaseModel):
    phase: Literal["relevance", "prefilter"]
    decision: JevDecisionConfig
    model: str = Field("", max_length=200)
    credential: str = "openrouter"
    lesson_id: Optional[int] = Field(None, description="Lezione su cui provare (assente = unità di esempio)")
    unit_id: Optional[str] = Field(None, description="Unità della lezione (assente = la prima)")


class DecisionTestOut(BaseModel):
    phase: Literal["relevance", "prefilter"]
    unit_id: Optional[str] = None
    unit_title: str
    state: str = Field(description="Stato inviato al classificatore (l'unità di lezione)")
    request: Dict[str, Any] = Field(description="Richiesta inviata all'endpoint decisions")
    response: Dict[str, Any] = Field(description="Risposta JSON del classificatore")
    answer: Dict[str, Any] = Field(description="Risposta alla domanda, con tutte le probabilità")
    label: str = Field(description="Etichetta RT assegnata dalla mappatura")
    outcome: str = Field(description="Esito RT dell'etichetta")
    rule: Optional[int] = Field(None, description="Regola scattata (da 0); null = nessuna, esito fail-open")


def _decision_out(cfg) -> DecisionModelOut:
    from rt.services import jev_mapping
    from rt.services.jev_playground import templates
    return DecisionModelOut(enabled=cfg.enabled, shadow=cfg.shadow, model=cfg.model if cfg.enabled else "",
                            relevance_model=cfg.relevance_model,
                            credential=cfg.credential, threshold=cfg.task_a_skip_confidence_threshold,
                            relevance_mode=cfg.relevance_mode, relevance_prompt=cfg.relevance_prompt,
                            relevance_threshold=cfg.relevance_threshold, prefilter_type=cfg.prefilter_type,
                            prefilter_prompt=cfg.prefilter_prompt,
                            relevance_decision=jev_mapping.effective_decision("relevance", cfg),
                            prefilter_decision=jev_mapping.effective_decision("prefilter", cfg),
                            relevance_customized=cfg.relevance_decision is not None,
                            prefilter_customized=cfg.prefilter_decision is not None,
                            templates=templates(cfg))


def _playground_call(fn, *args, **kwargs):
    from rt.services.jev_playground import PlaygroundError
    try:
        return fn(*args, **kwargs)
    except PlaygroundError as exc:
        raise ApiError(exc.status, exc.code, exc.message) from exc


@router.get("/settings/decision-model", response_model=DecisionModelOut)
def get_decision_model(_actor: Actor):
    from rt.core.config import load_config
    from rt.core.config import classifier_jev
    cfg = load_config()
    from rt.core.config import classifier_job
    result = _decision_out(classifier_jev(cfg, "relevance"))
    result.model = classifier_job(cfg, "prefilter").model
    result.enabled = classifier_job(cfg, "prefilter").mode in ("observe", "pipeline")
    result.shadow = classifier_job(cfg, "prefilter").mode == "observe"
    return result


@router.post("/settings/decision-model/test", response_model=DecisionTestOut,
             summary="Prova una configurazione del classificatore (anche non salvata) su un'unità di lezione")
def test_decision_model(body: DecisionTestIn, _actor: Actor):
    from rt.services.jev_playground import run_test
    return _playground_call(run_test, body.phase, body.decision, body.model, body.credential,
                            lesson_id=body.lesson_id, unit_id=body.unit_id)


@router.post("/settings/decision-model/probe", response_model=DecisionProbeOut)
def probe_decision_model(body: DecisionModelIn, _actor: Actor):
    from rt.llm.jev_client import JevChoiceQuestion, JevNoulQuestion, JevScoreQuestion, JevError, call_jev
    from rt.services.jev_playground import record_probe
    if not body.model.strip():
        raise ApiError(422, "decision_model_required", "Indica un modello decisionale.")
    try:
        if body.prefilter_type == "choice":
            question = JevChoiceQuestion(instructions="Classifica il frutto.", criteria={"banana": "È una banana", "altro": "È un altro frutto"})
        elif body.prefilter_type == "noul":
            question = JevNoulQuestion(instructions="È vero che la banana è un frutto? Rispondi con probabilità alta se l'affermazione è errata.")
        else:
            question = JevScoreQuestion(instructions="Valuta da 0 a 1 la probabilità che la banana sia un frutto.", criteria=["Probabilità che l'affermazione sia errata, da 0 a 1."])
        response = call_jev("Un oggetto è una banana gialla matura. La banana è un frutto.",
            {"categoria": question},
            job_name="decision_model_probe", model=body.model, credential=body.credential)
    except JevError as exc:
        logging.getLogger(__name__).exception("Verifica del modello decisionale non riuscita")
        raise ApiError(422, "decision_protocol_failed", "Il modello non ha superato la verifica del protocollo decisionale: controlla api.log.") from exc
    answer = response.answers["categoria"]
    if answer.type != body.prefilter_type:
        raise ApiError(422, "decision_protocol_failed", f"Il modello non ha restituito una risposta {body.prefilter_type} valida per il classificatore.")
    if answer.type == "choice":
        if answer.choice != "banana" or set(answer.probabilities) != {"banana", "altro"}:
            raise ApiError(422, "decision_protocol_failed", "Il modello non ha restituito opzioni e probabilità complete.")
        choice, confidence = answer.choice, answer.confidence
    elif answer.type == "noul":
        choice, confidence = "noul", answer.noul
    else:
        choice, confidence = "score", answer.confidence
    record_probe(body.credential, body.model, body.prefilter_type)
    return {"ok": True, "choice": choice, "confidence": confidence, "request_type": body.prefilter_type}


@router.put("/settings/decision-model", response_model=DecisionModelOut)
def put_decision_model(body: DecisionModelIn, _actor: Actor):
    from rt.core.config import JevConfig, load_config
    from rt.services import config_service, jev_mapping
    from rt.services.jev_playground import check_phase
    from rt.services.settings_service import general_config_path
    current = load_config().jev
    relevance = body.relevance_decision or current.relevance_decision
    prefilter = body.prefilter_decision or current.prefilter_decision
    relevance = _playground_call(check_phase, "relevance", relevance) if relevance else None
    prefilter = _playground_call(check_phase, "prefilter", prefilter) if prefilter else None
    # Il tipo storico segue la domanda del prefiltro: la predefinita di quel tipo resta "predefinita".
    prefilter_type = prefilter.type if prefilter else body.prefilter_type
    legacy = JevConfig(task_a_skip_confidence_threshold=body.threshold, relevance_prompt=body.relevance_prompt,
                       relevance_threshold=body.relevance_threshold, prefilter_type=prefilter_type,
                       prefilter_prompt=body.prefilter_prompt)
    # Le istruzioni aggiuntive finiscono nelle domande predefinite (nel prefiltro score in un
    # livello, max 4000 caratteri): si rifiutano qui, prima di salvare una configurazione che né
    # il classificatore né questa pagina potrebbero più leggere.
    from rt.services.jev_playground import templates
    try:
        templates(legacy)
    except ValidationError as exc:
        raise ApiError(422, "validation_error", "Istruzioni aggiuntive troppo lunghe per la domanda del classificatore.") from exc
    # Una decisione identica alla predefinita non si salva: impronta e cache restano quelle di prima.
    if relevance and jev_mapping.is_default("relevance", relevance, legacy):
        relevance = None
    if prefilter and jev_mapping.is_default("prefilter", prefilter, legacy):
        prefilter = None
    path = general_config_path(_project_root())
    data = config_service.read_yaml(path)
    from rt.services.classifier_settings import write_classifier
    write_classifier(data, load_config().classifier)
    jev = {**data.get("jev", {}), "task_a_skip_confidence_threshold": body.threshold,
           "relevance_prompt": body.relevance_prompt, "relevance_threshold": body.relevance_threshold,
           "prefilter_type": prefilter_type, "prefilter_prompt": body.prefilter_prompt}
    for key, decision in (("relevance_decision", relevance), ("prefilter_decision", prefilter)):
        if decision is None:
            jev.pop(key, None)
        else:
            jev[key] = decision.model_dump()
    data["jev"] = jev
    config_service.write_yaml_atomic(path, data)
    return get_decision_model(_actor)


@router.put("/secrets/{name}", response_model=SecretSaved,
            summary="Salva un segreto dichiarato (archivio cifrato se inizializzato); il valore non viene mai restituito")
def put_secret(name: str, body: SecretIn, _actor: Actor):
    from rt.services.settings_service import save_secret_by_name
    try:
        where = _call(save_secret_by_name, _project_root(), name, body.value)
    except KeyError:
        raise ApiError(404, "secret_not_declared", "Segreto non dichiarato in configurazione.")
    return SecretSaved(name=name, stored_in=where)


@router.delete("/secrets/{name}", response_model=SecretDeleted,
               summary="Elimina un segreto dichiarato dall'archivio cifrato, da .env e dall'ambiente (come 'rt secrets unset')")
def delete_secret(name: str, _actor: Actor):
    from rt.security.secrets import SecretStoreError
    from rt.services.settings_service import delete_secret_by_name
    try:
        removed = delete_secret_by_name(_project_root(), name)
    except KeyError:
        raise ApiError(404, "secret_not_declared", "Segreto non dichiarato in configurazione.")
    except SecretStoreError as exc:
        raise ApiError(409, "secret_store_unavailable", str(exc))
    return SecretDeleted(name=name, removed_from=removed)


from rt.core.config import ClassifierConfig, ClassifierJob


class ClassifierProbeIn(ClassifierJob):
    mode: Literal["off", "manual", "observe", "pipeline"] = "manual"
    request_type: Literal["choice", "noul", "score"] = "choice"
    # Lettura "decision" delle immagini: il modello deve accettare un'immagine nello state.
    with_image: bool = False


@router.get("/settings/classifier", response_model=ClassifierConfig)
def get_classifier_settings(actor: Actor):
    from rt.core.config import load_config
    return load_config().classifier


@router.post("/settings/classifier/probe", response_model=DecisionProbeOut)
def probe_classifier_settings(body: ClassifierProbeIn, actor: Actor):
    from rt.llm.jev_client import call_jev, JevChoiceQuestion, JevNoulQuestion, JevScoreQuestion, JevError
    from rt.services.jev_playground import record_probe
    questions = {
        "choice": JevChoiceQuestion(instructions="Classifica il frutto", criteria={"banana": "Banana", "altro": "Altro"}),
        "noul": JevNoulQuestion(instructions="La banana è un frutto"),
        "score": JevScoreQuestion(instructions="Valuta la banana", criteria=["È un frutto"]),
    }
    state = "Una banana"
    if body.with_image:
        import io
        from PIL import Image
        from rt.llm.decision_images import image_part
        png = io.BytesIO()
        Image.new("RGB", (280, 280), (250, 220, 60)).save(png, "PNG")
        state = ["Una banana", image_part(png.getvalue())]
    try:
        answer = call_jev(state, {"categoria": questions[body.request_type]},
            model=body.model, credential=body.credential, base_url=body.base_url,
            timeout_seconds=body.timeout_seconds, job_name="classifier_probe").answers.get("categoria")
        if answer is None or answer.type != body.request_type:
            raise ValueError("Risposta del classificatore non valida")
    except ValueError as exc:
        raise ApiError(422, "decision_protocol_failed", str(exc)) from exc
    except JevError as exc:
        logging.getLogger(__name__).exception("Verifica del classificatore non riuscita")
        raise ApiError(422, "decision_protocol_failed", "Il classificatore non ha superato la verifica: controlla api.log.") from exc
    record_probe(body.credential, body.model, body.request_type)
    return {"ok": True, "choice": getattr(answer, "choice", body.request_type),
            "confidence": getattr(answer, "confidence", getattr(answer, "noul", 0)), "request_type": body.request_type}


@router.put("/settings/classifier", response_model=ClassifierConfig)
def put_classifier_settings(body: ClassifierConfig, actor: Actor):
    from rt.core.config import load_config, classifier_job
    from rt.services import config_service
    from rt.services.jev_playground import probe_missing
    from rt.services.classifier_settings import write_classifier
    cfg = load_config()
    incoming = cfg.model_copy(update={"classifier": body})
    checks = []
    for name in body.jobs:
        job, old = classifier_job(incoming, name), classifier_job(cfg, name)
        if job.mode != "off" and (job.model, job.credential, job.base_url) != (old.model, old.credential, old.base_url):
            from rt.services.jev_mapping import effective_decision
            request_type = effective_decision(name, cfg.jev).type if name in ("relevance", "prefilter") else "noul" if name in ("drift", "enrichment") else "choice"
            checks.append((job.credential, job.model, request_type))
    missing = probe_missing(checks) if checks else None
    if missing:
        raise ApiError(422, "decision_probe_required", missing)
    path = config_service.general_config_path(_project_root())
    data = config_service.read_yaml(path)
    write_classifier(data, body)
    config_service.write_yaml_atomic(path, data)
    return body


# ---------------------------------------------------------------- chiave sola lettura (AP1)

class ReadonlyKeyInfo(BaseModel):
    configured: bool
    created_at: Optional[str] = None
    key_preview: Optional[str] = None
    key: Optional[str] = None
    base_url: Optional[str] = None


class ReadonlyKeyCreated(BaseModel):
    key: str
    created_at: str
    key_preview: str


class ReadonlyKeyRevoked(BaseModel):
    ok: bool = True


@router.get("/settings/readonly-key", response_model=ReadonlyKeyInfo, summary="Informazioni sulla chiave di sola lettura (AP1)")
def get_readonly_key(request: Request, _actor: Actor):
    from rt.api.readonly_auth import get_readonly_key_info
    from rt.api.routers.lessons import _local_port
    info = get_readonly_key_info()
    port = _local_port(request)
    base_url = f"http://127.0.0.1:{port}/api/v1/readonly"
    return ReadonlyKeyInfo(
        configured=info["configured"],
        created_at=info.get("created_at"),
        key_preview=info.get("key_preview"),
        key=info.get("key"),
        base_url=base_url,
    )


@router.post("/settings/readonly-key", response_model=ReadonlyKeyCreated, summary="Crea o rigenera la chiave di sola lettura (AP1)")
def post_readonly_key(_actor: Actor):
    from rt.api.readonly_auth import create_readonly_key, get_readonly_key_info
    token = create_readonly_key()
    info = get_readonly_key_info()
    return ReadonlyKeyCreated(key=token, created_at=info["created_at"] or "", key_preview=info["key_preview"] or "")


@router.delete("/settings/readonly-key", response_model=ReadonlyKeyRevoked, summary="Revoca la chiave di sola lettura (AP1)")
def delete_readonly_key(_actor: Actor):
    from rt.api.readonly_auth import revoke_readonly_key
    revoke_readonly_key()
    return ReadonlyKeyRevoked(ok=True)
