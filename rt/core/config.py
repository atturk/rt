"""
rt.core.config
Gestione centralizzata della configurazione e credenziali sicure.
RISPETTO RIGOROSO DEI VINCOLI DI SICUREZZA:
- Nessun file arbitrario letto dal Desktop o da percorsi personali non standard.
- Credenziali caricate ESCLUSIVAMENTE da environment variables o file .env locale.
- Nessuna chiave API scritta nei log, manifest o file esportati.
"""

import os
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from functools import lru_cache
from typing import Dict, Any, Optional, List, Literal
import yaml
from pydantic import BaseModel, Field, AliasChoices, field_validator, model_validator

from rt.core.jev_decision import JevDecisionConfig, validate_for_phase

from rt.llm.pricing import ModelPricing


class LLMRetryConfig(BaseModel):
    max_timeout_retries: int = Field(default=1, description="Numero massimo di retry dopo timeout sullo stesso provider")
    timeout_backoff_seconds: float = Field(default=2.0, description="Secondi di attesa (backoff) tra un tentativo e il successivo")
    idle_read_timeout_seconds: float = Field(default=45.0, description="Timeout massimo (in secondi) di inattività sul socket durante lo streaming SSE: se nessun byte arriva entro questa soglia, la lettura fallisce con TimeoutFailure indipendentemente dal deadline wall-clock complessivo del job")



KNOWN_PROVIDER_DEFAULT_BASE_URLS: Dict[str, str] = {
    "deepseek": "https://api.deepseek.com",
    "openrouter": "https://openrouter.ai/api/v1",
    "google": "https://generativelanguage.googleapis.com/v1beta/openai",
}


class RouteConfig(BaseModel):
    """Configurazione atomica di una singola route di esecuzione (provider, model, credenziale)."""
    route_id: Optional[str] = Field(default=None, description="Identificativo univoco della route")
    provider: Optional[str] = Field(default=None, description="deepseek | openrouter | google | openai_compatible (None = route non ancora configurata)")
    model: Optional[str] = Field(default=None, description="Identificativo del modello per il provider (None = route non ancora configurata)")
    credential: Optional[str] = Field(default=None, description="Nome simbolico della credenziale (es. google_1, google_2)")
    base_url: Optional[str] = Field(default=None)
    thinking: Optional[bool] = Field(default=None, description="True = forza il reasoning acceso, False = tenta di disattivarlo (su OpenRouter, per sicurezza, produce comunque l'omissione del campo — vedi rt/llm/providers/openrouter.py), None = non specificato, il provider/modello decide da sé")
    reasoning_effort: Optional[str] = Field(default=None, description="low | high | max (None = non specificato/lascia decidere al provider)")
    max_thinking_tokens: Optional[int] = Field(
        default=None,
        validation_alias=AliasChoices("max_thinking_tokens", "max_reasoning_tokens"),
        description="Massimo numero di token per il reasoning"
    )
    temperature: Optional[float] = Field(default=None)
    max_tokens: Optional[int] = Field(default=None)
    timeout_seconds: int = Field(default=180)
    batch: bool = Field(default=False, description="Modalità batch differita (~50% costo, risposte entro 24h)")
    pricing: Optional[ModelPricing] = Field(default=None, description="Prezzo specifico per questa route (priorità massima: sovrascrive sia il pricing custom globale sia DEFAULT_PRICING)")
    provider_routing: Optional[Dict[str, Any]] = Field(
        default=None,
        description="Oggetto 'provider' di OpenRouter (only/ignore/quantizations/sort/allow_fallbacks/...) "
                    "per questa specifica route, impostato insieme a provider/model perché la scelta dei "
                    "backend affidabili dipende dal modello richiesto, non è una preferenza globale. "
                    "Pass-through non validato: rispecchia esattamente lo schema documentato da OpenRouter "
                    "(https://openrouter.ai/docs/guides/routing/provider-selection). Ignorato per provider diversi da 'openrouter'."
    )

    @property
    def is_configured(self) -> bool:
        return self.provider is not None and self.model is not None

    def model_post_init(self, __context: Any) -> None:
        """Validazione config-time delle route. Una route con provider=None è uno slot
        intenzionalmente non configurato (placeholder in config.example/): non viene validata
        qui. Sta al chiamante (rt/cli.py, _job_has_configured_route) verificare che una route
        configurata esista prima di eseguire lavoro reale, con un messaggio chiaro."""
        if self.provider is None:
            return
        from rt.llm.credentials import GLOBAL_CREDENTIALS
        clean_p = self.provider.lower().strip()
        allowed_providers = {"deepseek", "openrouter", "google", "openai_compatible"}
        if clean_p not in allowed_providers:
            raise ValueError(f"Provider LLM non supportato: '{self.provider}'. Provider ammessi: {sorted(allowed_providers)}")
        if self.batch:
            from rt.llm.providers import get_provider
            if not get_provider(clean_p).supports_batch:
                raise ValueError(f"Il provider '{self.provider}' non supporta la modalità batch.")
        if not self.model or not str(self.model).strip():
            raise ValueError(f"Il modello per il provider '{self.provider}' non può essere vuoto.")
        if clean_p == "openai_compatible" and not self.base_url:
            raise ValueError(
                "Il provider 'openai_compatible' richiede 'base_url' esplicito nella route "
                "(non esiste un endpoint di default per questo tipo di provider)."
            )

        # Validazione difensiva anti-mismatch/copia-incolla per base_url
        if self.base_url:
            clean_url = str(self.base_url).strip().rstrip("/")
            for other_prov, default_url in KNOWN_PROVIDER_DEFAULT_BASE_URLS.items():
                if clean_url == default_url.rstrip("/"):
                    if other_prov != clean_p:
                        raise ValueError(
                            f"base_url '{self.base_url}' corrisponde all'endpoint di default del provider '{other_prov}', "
                            f"ma la route dichiara provider='{self.provider}'. Probabile errore di copia-incolla: "
                            f"rimuovi base_url per usare l'endpoint corretto di '{self.provider}', "
                            f"oppure impostane uno realmente specifico per questo provider."
                        )
                    break

        if self.credential:
            clean_c = self.credential.lower().strip()
            if not GLOBAL_CREDENTIALS.validate_credential(clean_p, clean_c):
                raise ValueError(
                    f"Credenziale '{self.credential}' non valida o incompatibile con il provider '{self.provider}'."
                )
        else:
            # Assegna automaticamente la credenziale di default per il provider se disponibile
            default_c = GLOBAL_CREDENTIALS.get_default_credential_for_provider(clean_p)
            if default_c:
                self.credential = default_c

        if not self.route_id:
            cred = self.credential or "default"
            self.route_id = f"{clean_p}|{self.model.strip()}|{cred.lower().strip()}"

    def __setattr__(self, name: str, value: Any) -> None:
        super().__setattr__(name, value)
        if name == "provider" and isinstance(value, str):
            from rt.llm.credentials import GLOBAL_CREDENTIALS
            clean_p = value.lower().strip()
            # Se la credenziale corrente non è compatibile con il nuovo provider, aggiorna alla default
            if not self.credential or not GLOBAL_CREDENTIALS.validate_credential(clean_p, self.credential):
                default_c = GLOBAL_CREDENTIALS.get_default_credential_for_provider(clean_p)
                if default_c:
                    super().__setattr__("credential", default_c)



# LLMModelConfig preservato per piena compatibilità con tipi e import esistenti
class LLMModelConfig(RouteConfig):
    pass


class JobFallbackConfig(BaseModel):
    """Mappa di failover mirata per specifiche classi di errore."""
    timeout: Optional[RouteConfig] = None
    rate_limit: Optional[RouteConfig] = None
    safety: Optional[RouteConfig] = None
    auth: Optional[RouteConfig] = None
    generic: Optional[RouteConfig] = None
    cooldown_seconds: int = 30


class JobRoutingConfig(BaseModel):
    """Configurazione completa del routing engine per un singolo job cognitivo."""
    primary: Optional[RouteConfig] = None
    secondary: Optional[RouteConfig] = None
    primary_routes: Optional[List[RouteConfig]] = None
    round_robin: bool = False
    fallback: JobFallbackConfig = Field(default_factory=JobFallbackConfig)
    max_attempts: int = Field(default=5, ge=1, le=10, description="Cap globale della catena di esecuzione dell'unità")
    max_output_chars: Optional[int] = Field(default=45000, description="Hard guard contro output runaway")

    @property
    def effective_routes(self) -> List[RouteConfig]:
        if self.primary_routes:
            return list(self.primary_routes)
        return [r for r in (self.primary, self.secondary) if r is not None]

    @property
    def effective_max_attempts(self) -> int:
        if self.round_robin or len(self.effective_routes) > 1:
            return max(self.max_attempts, len(self.effective_routes) + 1)
        return self.max_attempts

    def model_post_init(self, __context: Any) -> None:
        if self.primary_routes:
            if not self.primary and len(self.primary_routes) > 0:
                self.primary = self.primary_routes[0]
            if not self.secondary and len(self.primary_routes) > 1:
                self.secondary = self.primary_routes[1]

        if not self.primary:
            raise ValueError("JobRoutingConfig richiede la definizione di 'primary' o 'primary_routes'.")

        if self.round_robin and len(self.effective_routes) < 2:
            raise ValueError(
                "Configurazione non valida: round_robin è abilitato ma è disponibile una sola route (serve 'secondary:' oppure 'primary_routes:' con almeno 2 elementi)."
            )

    # Proxy trasparente degli attributi verso primary per retrocompatibilità totale con codice che accede a job_cfg.provider, etc.
    def __getattr__(self, name: str) -> Any:
        # Evita ricorsioni durante serializzazione o inizializzazione
        if name in ("primary", "secondary", "primary_routes", "round_robin", "fallback", "max_attempts", "effective_max_attempts", "max_output_chars", "effective_routes", "__dict__"):
            return super().__getattribute__(name)
        primary_obj = self.__dict__.get("primary")
        if primary_obj and hasattr(primary_obj, name):
            return getattr(primary_obj, name)
        raise AttributeError(f"'{type(self).__name__}' non ha l'attributo '{name}'")

    def __setattr__(self, name: str, value: Any) -> None:
        if name in ("primary", "secondary", "primary_routes", "round_robin", "fallback", "max_attempts", "effective_max_attempts", "max_output_chars", "effective_routes"):
            super().__setattr__(name, value)
        elif hasattr(self, "primary") and hasattr(self.primary, name):
            setattr(self.primary, name, value)
        else:
            super().__setattr__(name, value)


def _build_default_jobs() -> Dict[str, "JobRoutingConfig"]:
    """Restituisce un dizionario di job con route primaria a guscio vuoto (provider/model a None,
    già il default di RouteConfig). Usato come default_factory per RTConfig.jobs: ogni installazione
    reale deve configurare esplicitamente provider e modello nel proprio config/ (o config.yaml).
    'thinking'/'max_tokens'/'timeout_seconds' restano invece opinionati per job: sono parametri di
    qualità/costo della route, non credenziali, e non fanno parte del concetto di 'guscio vuoto'."""
    empty_shell = lambda thinking=True, max_tokens=8192, timeout=180: JobRoutingConfig(
        primary=RouteConfig(
            provider=None,
            model=None,
            base_url=None,
            thinking=thinking,
            reasoning_effort="low",
            max_tokens=max_tokens,
            timeout_seconds=timeout,
        )
    )
    return {
        "outline": empty_shell(max_tokens=16384, timeout=240),
        "rewrite": empty_shell(max_tokens=8192, timeout=180),
        "review": empty_shell(max_tokens=8192, timeout=180),
        "image_description": empty_shell(max_tokens=2048, timeout=120),
        "image_unit_judge": empty_shell(max_tokens=8192, timeout=180),
        "enrichment_writer": empty_shell(max_tokens=12288, timeout=240),
        "enrichment_visualizer": empty_shell(max_tokens=24576, timeout=300),
        "enrichment_judge": empty_shell(max_tokens=8192, timeout=180),
        "enrichment_image": empty_shell(timeout=300),
        "recall": empty_shell(max_tokens=8192, timeout=180),
        "study_chat": empty_shell(max_tokens=8192, timeout=180),
    }


DEFAULT_TELEGRAM_NOTIFY: Dict[str, bool] = {
    "lezione_pronta": True,
    "verifica_pronta": True,
    "errore": True,
    "scaletta_da_approvare": True,
    "issue_da_decidere": True,
    "pausa_finita": True,
}


class TelegramRuntimeConfig(BaseModel):
    enabled: bool = Field(default=False, description="Notifiche Telegram attive nella chat personale (spente di "
                                                     "predefinito); RT_TELEGRAM_ENABLED=1/0 lo forza.")
    state_dir: str = Field(default=".rt_telegram", description="Cartella di stato Telegram (registro delle notifiche), "
                                                              "relativa alla cartella dati")
    lessons_root: Optional[str] = Field(
        default=None,
        description="Cartella che contiene direttamente tutte le sotto-cartelle di lezione (una "
                    "per lezione, struttura piatta senza annidamento) delle installazioni 3.x: "
                    "serve alla migrazione verso il database (rt db migrate-storage)."
    )
    notify: Dict[str, bool] = Field(
        default_factory=lambda: dict(DEFAULT_TELEGRAM_NOTIFY),
        description="Eventi per cui inviare una notifica Telegram (lezione_pronta, verifica_pronta, errore, scaletta_da_approvare, issue_da_decidere, pausa_finita)",
    )
    # ------------------------------------------------------
    # Recall configuration
    # ------------------------------------------------------
    class RecallConfig(BaseModel):
        refill_thresholds: Dict[str, int] = Field(
            default_factory=lambda: {"vasta": 2, "mirata": 3, "quiz": 5},
            description="Quando le domande da porre di un tipo scendono a questa soglia (o sotto), "
                        "il recaller ne genera altre da unità selezionate scelte casualmente")
        refill_batch_size: int = Field(default=4, ge=1, description="Domande cercate a ogni rifornimento")
        stt_engine: str = Field(default_factory=lambda: default_engine(),
                                description="'local' | 'custom' (compatibile con 'macparakeet' e 'parakeet'; 'api' non implementato)")
    recall: "TelegramRuntimeConfig.RecallConfig" = Field(default_factory=RecallConfig)

    @model_validator(mode="after")
    def _forced_by_env(self) -> "TelegramRuntimeConfig":
        # RT_TELEGRAM_ENABLED (1/0, true/false) vince sulla configurazione
        forced = (os.environ.get("RT_TELEGRAM_ENABLED") or "").strip().lower()
        if forced in ("1", "true", "yes", "on"):
            self.enabled = True
        elif forced in ("0", "false", "no", "off"):
            self.enabled = False
        merged = dict(DEFAULT_TELEGRAM_NOTIFY)
        for key, value in (self.notify or {}).items():
            if key in DEFAULT_TELEGRAM_NOTIFY:
                merged[key] = bool(value)
        self.notify = merged
        return self


def is_apple_silicon() -> bool:
    """True su macOS Apple Silicon (anche sotto Rosetta 2); False su Intel o altri sistemi."""
    import platform
    import subprocess
    import sys
    if sys.platform != "darwin":
        return False
    if platform.machine() == "arm64":
        return True
    try:  # Python x86_64 sotto Rosetta su un Mac Apple Silicon
        res = subprocess.run(["sysctl", "-n", "hw.optional.arm64"], capture_output=True, text=True, timeout=5)
        return res.stdout.strip() == "1"
    except (OSError, subprocess.SubprocessError):
        return False


def default_engine() -> str:
    """Motore predefinito: 'local' («RT»), che sceglie l'implementazione per il sistema.
    RT_DEFAULT_STT_ENGINE lo fissa (se impostato) per test o compatibilità."""
    forced = os.environ.get("RT_DEFAULT_STT_ENGINE", "").strip()
    if forced in ("local", "macparakeet", "parakeet", "custom"):
        return forced
    return "local"


def effective_engine(cfg: Any = None) -> str:
    """Implementazione STT usata davvero a runtime.

    ``local`` (e i valori storici ``macparakeet`` / ``parakeet``) risolve a ``macparakeet``
    su macOS Apple Silicon e ``parakeet`` altrove (Windows, Linux, Docker, Mac Intel).
    ``RT_FORCE_STT_IMPL=parakeet|macparakeet`` forza l'implementazione per test/diagnosi.
    """
    if cfg is None:
        engine = load_config().transcription.engine
    elif isinstance(cfg, str):
        engine = cfg
    elif hasattr(cfg, "transcription"):
        engine = cfg.transcription.engine
    else:
        engine = getattr(cfg, "engine", None) or default_engine()

    if engine == "custom":
        return "custom"
    if engine not in ("local", "macparakeet", "parakeet"):
        return engine

    forced = (os.environ.get("RT_FORCE_STT_IMPL") or "").strip().lower()
    if forced in ("parakeet", "macparakeet"):
        return forced

    if is_apple_silicon():
        return "macparakeet"
    return "parakeet"


class TranscriptionConfig(BaseModel):
    """Motore ASR usato dal setup delle lezioni e, se scelto, dal recall vocale: local («RT»,
    predefinito, sceglie l'implementazione per il sistema) o custom (server compatibile OpenAI).
    I valori storici 'macparakeet' e 'parakeet' restano accettati e risolti come 'local'."""
    engine: Literal["local", "macparakeet", "parakeet", "custom"] = Field(default_factory=lambda: default_engine())
    base_url: Optional[str] = None
    model: Optional[str] = None
    timeout_seconds: int = Field(default=600, ge=10)


class RewriteConfig(BaseModel):
    context_mode: Literal["macro", "all"] = "macro"
    parallel_macros: int = Field(default=4, ge=1, le=8)


class PipelineConfig(BaseModel):
    parallel_pages: int = Field(default=4, ge=1, le=16, description="Pagine dei materiali lette in parallelo dal modello visivo")
    lesson_spend_limit_usd: Optional[float] = Field(
        default=None, gt=0, allow_inf_nan=False, description="Soglia di spesa stimata per lezione in dollari"
    )


class ReviewConfig(BaseModel):
    parallel_units: int = Field(default=4, ge=1, le=32, description="Unità verificate in parallelo")
    asr_statistical_k: float = Field(default=3.0, description="Fattore k per z-score robusto su mediana e MAD")
    asr_statistical_floor: float = Field(default=0.35, description="Soglia assoluta di sicurezza per confidenza ASR")


class WorkerConfig(BaseModel):
    model_config = {"extra": "ignore"}
    concurrency: Optional[int] = Field(default=None, description="Deprecato (8 fissi)")


class CustomStudyStatus(BaseModel):
    id: str = Field(max_length=16)
    nome: str = Field(max_length=24)
    colore: str = "text-amber-500"
    icona: str = "Star"
    salta: bool = Field(default=False, description="Aprendo lo Studio si salta l'unità, come Appresa e Ignorata")
    appresa: bool = Field(default=False, description="Le unità con questo stato contano come apprese nei riepiloghi di studio")


class UiConfig(BaseModel):
    theme: Literal["dark", "light"] = Field(default="dark", description="Tema interfaccia terminale: 'dark' | 'light'")
    dismissed_notices: List[str] = Field(default_factory=list,
                                         description="Avvisi della web con 'Non mostrare più' (es. preview_edit_beta)")
    group_background: Literal["colors", "gray", "none"] = Field(default="colors", description="Sfondo dei gruppi in Lezioni: colors | gray | none")
    outline_mode: Literal["auto", "timer", "manual"] = Field(default="auto", description="Approvazione della scaletta: 'auto' (procedi sempre), 'timer' (dopo N secondi), 'manual' (aspetta sempre)")
    outline_auto_approval_seconds: int = Field(default=10, ge=1, le=3600, description="Secondi di attesa per l'approvazione automatica della scaletta in modalità timer")
    study_statuses: List[CustomStudyStatus] = Field(default_factory=list, description="Stati di studio personalizzati")
    study_status_order: List[str] = Field(default_factory=list, description="Ordine di tutti gli stati di studio")
    close_action: Literal["background", "quit"] = Field(default="background", description="Azione alla chiusura della finestra con la X nell'app desktop: 'background' | 'quit'")
    start_at_login: bool = Field(default=True, description="Avvia RT all'accesso su macOS (RunAtLoad nei LaunchAgent)")

    @model_validator(mode="before")
    @classmethod
    def _migrate_outline_mode(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        data = dict(data)
        secs = data.get("outline_auto_approval_seconds")
        if "outline_mode" not in data or data["outline_mode"] is None:
            if secs == 0:
                data["outline_mode"] = "manual"
            elif isinstance(secs, (int, float)) and secs > 0:
                data["outline_mode"] = "auto"
        if secs == 0:
            data.pop("outline_auto_approval_seconds", None)
        return data


class JevConfig(BaseModel):
    """Configurazione del pre-filtro Jev (System One di typesafe.ai) davanti alla critica
    scientifica LLM. Soglie provvisorie, non ancora calibrate su dati reali: usa
    'rt review --shadow-jev' per confrontare i verdetti di Jev con le decisioni reali
    prima di fidartene in produzione."""
    enabled: bool = Field(default=False, description="Abilita il pre-filtro del classificatore nella fase di review")
    shadow: bool = Field(default=False, description="Valuta senza saltare la review: confronta i verdetti prima di attivare il gate")
    model: str = Field(default="typesafe/jev-1.13", description="ID del modello classificatore (es. Jev su OpenRouter)")
    credential: str = Field(default="openrouter", description="Nome della credenziale da usare (stessa chiave OpenRouter già configurata)")
    base_url: str = Field(default="https://openrouter.ai/api/alpha/decisions", description="Endpoint 'decisions' di OpenRouter per i modelli System One")
    timeout_seconds: float = Field(default=15.0, description="Timeout per singola chiamata al classificatore")
    task_a_skip_confidence_threshold: float = Field(default=0.85, ge=0, le=1, description="Confidenza minima per saltare la review LLM quando il classificatore classifica l'unità come non-'errore_grave'")
    task_b_fabrication_threshold: float = Field(default=0.80, ge=0, le=1, description="Probabilità minima (noul) per segnalare una possibile deriva/invenzione rispetto ai segmenti ASR grezzi")
    relevance_mode: Literal["disabled", "shadow", "active"] = Field(default="shadow", description="Gate delle unità: disattivato, solo osservazione o filtro attivo")
    relevance_model: str = Field(default="", description="Modello decisionale configurato esplicitamente per la rilevanza")
    relevance_prompt: str = Field(default="", description="Istruzioni aggiuntive per la rilevanza didattica")
    relevance_threshold: float = Field(default=0.85, ge=0, le=1, description="Confidenza minima per orientare il recall o applicare esclusioni personalizzate")
    prefilter_type: Literal["choice", "noul", "score"] = Field(default="choice", description="Tipo di richiesta del classificatore usato dal prefiltro errori (la rilevanza predefinita usa score)")
    prefilter_prompt: str = Field(default="", description="Istruzioni aggiuntive per il prefiltro errori")
    # Domanda e mappatura configurate nel playground. None = comportamento predefinito,
    # derivato dai campi qui sopra (rt.services.jev_mapping.effective_decision).
    relevance_decision: Optional[JevDecisionConfig] = Field(default=None, description="Domanda del classificatore e mappatura del gate di rilevanza (None = predefinita)")
    prefilter_decision: Optional[JevDecisionConfig] = Field(default=None, description="Domanda del classificatore e mappatura del prefiltro errori (None = predefinita)")

    @field_validator("relevance_decision", "prefilter_decision", mode="wrap")
    @classmethod
    def _decision_fail_open(cls, value, handler, info):
        """Una decisione non valida nello YAML non blocca RT: si torna alla predefinita."""
        try:
            phase = "relevance" if info.field_name == "relevance_decision" else "prefilter"
            return validate_for_phase(phase, handler(value))
        except ValueError:
            import logging
            logging.getLogger(__name__).warning("Configurazione del classificatore '%s' non valida: uso la predefinita", info.field_name,
                                                exc_info=True)
            return None


class EnrichmentConfig(BaseModel):
    # Analisi dentro la pipeline: disattivata, manuale (predefinita) o automatica.
    mode: Literal["disabled", "manual", "automatic"] = "manual"
    automatic: bool = False
    cap_mode: Literal["off", "fixed", "proportional"] = "proportional"
    cap_number: int = Field(default=5, ge=1, le=1000)
    utility_threshold: float = Field(default=0.65, ge=0, le=1)
    decision_model: str = "typesafe/jev-1.13"
    decision_credential: str = "openrouter"
    decision_base_url: str = "https://openrouter.ai/api/alpha/decisions"
    decision_timeout: float = Field(default=30, ge=1, le=300)
    scout: Literal["llm", "decision"] = "llm"
    # Non più letto dalla 4.3.15: il Controllo visivo è acceso se ha un modello (vedi _migrate_visual_judge).
    visual_judge: bool = False

    @model_validator(mode="before")
    @classmethod
    def _sync_mode_and_automatic(cls, values: Any) -> Any:
        if isinstance(values, dict):
            values = dict(values)
            if "mode" in values and "automatic" not in values:
                values["automatic"] = (values["mode"] == "automatic")
            elif "automatic" in values and "mode" not in values:
                values["mode"] = "automatic" if values["automatic"] else "manual"
            elif "automatic" in values and "mode" in values:
                if values["automatic"] and values["mode"] != "automatic":
                    values["mode"] = "automatic"
                elif not values["automatic"] and values["mode"] == "automatic":
                    values["mode"] = "manual"
                else:
                    values["automatic"] = (values["mode"] == "automatic")
            else:
                values["mode"] = "manual"
                values["automatic"] = False
        return values


CLASSIFIER_MODES = {
    "relevance": ("off", "manual", "observe", "pipeline"),
    "question_types": ("off", "manual", "pipeline"),
    "section_labels": ("off", "manual", "pipeline"),
    "prefilter": ("off", "manual", "observe", "pipeline"),
    "drift": ("off", "manual", "observe", "pipeline"),
    "enrichment": ("off", "manual", "pipeline"),
    "images": ("off", "manual"),
    "recall_coverage": ("off", "pipeline"),
}


class ClassifierJobConfig(BaseModel):
    @field_validator("mode", mode="before")
    @classmethod
    def yaml_off(cls, value):
        # YAML 1.1 legge la parola off come False.
        return "off" if value is False else value

    mode: Literal["off", "manual", "observe", "pipeline"] = "off"
    model: Optional[str] = None
    credential: Optional[str] = None
    base_url: Optional[str] = None
    threshold: Optional[float] = Field(default=None, ge=0.0, le=1.0)


class ClassifierJob(BaseModel):
    mode: Literal["off", "manual", "observe", "pipeline"]
    model: str
    credential: str
    base_url: Optional[str] = None
    timeout_seconds: float
    threshold: Optional[float] = Field(default=0.8, ge=0.0, le=1.0)


class ClassifierConfig(BaseModel):
    model: str = "typesafe/jev-1.13"
    credential: str = "openrouter"
    base_url: Optional[str] = None
    timeout_seconds: float = Field(default=30, ge=1, le=300)
    # decision: il modello decisionale guarda l'immagine; description: descrittore vision e poi decisione sul testo.
    images_reader: Literal["decision", "description"] = "decision"
    # description: le pagine delle fonti si collocano dal testo (anche descritto); image: il modello decisionale guarda la pagina.
    material_pages_reader: Literal["description", "image"] = "description"
    jobs: Dict[str, ClassifierJobConfig] = Field(default_factory=lambda: {
        name: ClassifierJobConfig(mode=mode) for name, mode in {
            "relevance": "observe", "question_types": "pipeline", "section_labels": "pipeline",
            "prefilter": "off", "drift": "off", "enrichment": "manual", "images": "manual",
            "recall_coverage": "pipeline"}.items()})

    @model_validator(mode="after")
    def valid_jobs(self):
        for name, job in self.jobs.items():
            if name not in CLASSIFIER_MODES or job.mode not in CLASSIFIER_MODES[name]:
                raise ValueError(f"Modalità non valida per il job {name}")
            if job.mode != "off" and not (job.model or self.model).strip():
                raise ValueError(f"Indica un modello per il job {name}")
        return self


def migrate_classifier(jev, enrichment):
    jev = JevConfig.model_validate(jev) if isinstance(jev, dict) else jev or JevConfig()
    enrichment = EnrichmentConfig.model_validate(enrichment) if isinstance(enrichment, dict) else enrichment or EnrichmentConfig()
    shared = jev.relevance_model.strip() or jev.model
    relevance = {"disabled": "off", "shadow": "observe", "active": "pipeline"}[jev.relevance_mode] if jev.relevance_model.strip() else "off"
    prefilter = "off" if not jev.enabled else "observe" if jev.shadow else "pipeline"
    modes = {"relevance": relevance, "question_types": "off" if relevance == "off" else "pipeline",
             "section_labels": "off" if relevance == "off" else "pipeline", "prefilter": prefilter,
             "drift": prefilter, "enrichment": {"disabled": "off", "manual": "manual", "automatic": "pipeline"}[enrichment.mode],
             "images": "off" if enrichment.mode == "disabled" else "manual",
             "recall_coverage": "pipeline"}
    jobs = {name: ClassifierJobConfig(mode=mode) for name, mode in modes.items()}
    if jev.model != shared:
        for name in ("prefilter", "drift"):
            jobs[name].model = jev.model
    if (enrichment.decision_model, enrichment.decision_credential, enrichment.decision_base_url) != (shared, jev.credential, jev.base_url):
        for name in ("enrichment", "images"):
            jobs[name] = ClassifierJobConfig(mode=modes[name], model=enrichment.decision_model,
                credential=enrichment.decision_credential, base_url=enrichment.decision_base_url)
    return ClassifierConfig(model=shared, credential=jev.credential, base_url=jev.base_url,
                            timeout_seconds=jev.timeout_seconds, jobs=jobs)


IMAGES_JEV_MODEL = "typesafe/jev-1.14"


def classifier_job(cfg, name) -> ClassifierJob:
    if name not in CLASSIFIER_MODES:
        raise ValueError("Job del classificatore non valido")
    classifier = cfg.classifier
    job = classifier.jobs.get(name, ClassifierJobConfig())
    threshold = job.threshold if job.threshold is not None else (0.7 if name == "images" else 0.8)
    model = job.model or classifier.model
    if name == "images" and not job.model and model.startswith("typesafe/jev-1.1"):
        # Le immagini usano Jev 1.14 se non c'è un modello proprio.
        model = IMAGES_JEV_MODEL
    return ClassifierJob(mode=job.mode, model=model,
        credential=job.credential or classifier.credential,
        base_url=job.base_url or classifier.base_url,
        timeout_seconds=classifier.timeout_seconds,
        threshold=threshold)


def classifier_jev(cfg, name):
    """Adatta le sole connessioni; prompt, mappature e impronte storiche restano separati."""
    job = classifier_job(cfg, name)
    return cfg.jev.model_copy(update={"model": job.model, "relevance_model": job.model,
        "credential": job.credential, "base_url": job.base_url, "timeout_seconds": job.timeout_seconds,
        "enabled": job.mode in ("observe", "pipeline"), "shadow": job.mode == "observe",
        "relevance_mode": "disabled" if job.mode == "off" else "active" if job.mode == "pipeline" else "shadow"})


class CustomQuestionType(BaseModel):
    model_config = {"extra": "forbid"}
    id: str = Field(default="", max_length=64, pattern=r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$")
    nome: str = Field(min_length=1, max_length=100)
    icona: str = Field(default="MessageSquare", min_length=1, max_length=60)
    materie: List[str] = Field(min_length=1)
    cerca: str = Field(min_length=1, max_length=12000)
    anche_adatti: bool = False
    continua: bool = False
    chiedi: str = Field(min_length=1, max_length=24000)
    correzione: Literal["soluzione", "testo"] = "testo"
    varianti: Literal["no", "dopo", "subito"] = "no"
    varianti_numero: int = Field(default=1, ge=1, le=3)

    @model_validator(mode="before")
    @classmethod
    def identifier(cls, data):
        if isinstance(data, dict):
            data = dict(data)
            if isinstance(data.get("varianti"), bool):
                data["varianti"] = "dopo" if data["varianti"] else "no"
            for key in ("nome", "icona", "cerca", "chiedi"):
                if isinstance(data.get(key), str):
                    data[key] = data[key].strip()
            if not data.get("id") and isinstance(data.get("nome"), str):
                import re
                import unicodedata
                name = unicodedata.normalize("NFKD", data.get("nome", "")).encode("ascii", "ignore").decode().lower()
                data["id"] = re.sub(r"[^a-z0-9]+", "-", name).strip("-")
            if isinstance(data.get("materie"), list):
                cleaned = []
                for materia in data["materie"]:
                    if isinstance(materia, str):
                        materia = materia.strip()
                        if not materia or materia in cleaned:
                            continue
                    cleaned.append(materia)
                data["materie"] = cleaned
        return data

    @field_validator("id")
    @classmethod
    def reserved(cls, value):
        if value in {"quiz", "mirata", "vasta", "personalizzata", "mista", "consigliato", "nessuno"}:
            raise ValueError("Questo identificativo è riservato.")
        return value


class RecallConfig(BaseModel):
    votes_enabled: bool = True
    presave_check: bool = True
    # Riscrive le opzioni dei quiz che si indovinano senza la domanda (tre chiamate in più per unità).
    # Spento: nelle prove del 27/12 abbassava gli indovinati ma rendeva ambiguo circa un quiz riscritto su cinque.
    quiz_rewrite_check: bool = False
    auto_refill: bool = False
    correct_threshold: int = Field(85, ge=50, le=100)
    parallel_units: int = Field(default=4, ge=1, le=16)
    custom_types: List[CustomQuestionType] = Field(default_factory=list)
    custom_type_threshold: float = Field(default=.25, ge=0, le=1)
    refill_thresholds: Dict[str, int] = Field(default_factory=dict)
    refill_batch_size: int = Field(default=4, ge=1, description="Domande cercate a ogni rifornimento")

    @model_validator(mode="after")
    def unique_types(self):
        if len({t.id for t in self.custom_types}) != len(self.custom_types):
            raise ValueError("Gli identificativi dei tipi devono essere unici.")
        if any(v < 0 for v in self.refill_thresholds.values()):
            raise ValueError("Le soglie non possono essere negative.")
        return self


class RTConfig(BaseModel):
    recall: RecallConfig = Field(default_factory=RecallConfig)
    classifier: ClassifierConfig = Field(default_factory=ClassifierConfig)

    @model_validator(mode="before")
    @classmethod
    def migrate_classifier_config(cls, data):
        if isinstance(data, dict) and "classifier" not in data:
            data = dict(data)
            data["classifier"] = migrate_classifier(data.get("jev"), data.get("enrichment"))
        return data

    enrichment: EnrichmentConfig = Field(default_factory=EnrichmentConfig)
    version: str = "2.0.0"
    retry: LLMRetryConfig = Field(default_factory=LLMRetryConfig, description="Configurazione retry per timeout LLM")
    review: ReviewConfig = Field(default_factory=ReviewConfig, description="Configurazione per la fase di review")
    rewrite: RewriteConfig = Field(default_factory=RewriteConfig, description="Configurazione per la fase di rewrite")
    pipeline: PipelineConfig = Field(default_factory=PipelineConfig)
    jev: JevConfig = Field(default_factory=JevConfig, description="Configurazione del classificatore (es. Jev): pre-filtro della review scientifica e gate di rilevanza")
    ui: UiConfig = Field(default_factory=UiConfig, description="Configurazione interfaccia utente")
    worker: WorkerConfig = Field(default_factory=WorkerConfig, description="Worker dei job della web ('rt web')")
    jobs: Dict[str, JobRoutingConfig] = Field(default_factory=_build_default_jobs)
    telegram: TelegramRuntimeConfig = Field(default_factory=TelegramRuntimeConfig)
    transcription: TranscriptionConfig = Field(default_factory=TranscriptionConfig)
    mock_llm: bool = Field(default=False, description="Usa mock deterministico per test e CI")
    streaming: bool = Field(default=True, description="Abilita streaming SSE se supportato dal provider")
    show_monitor: bool = Field(default=True, description="Mostra il live terminal monitor durante le chiamate")
    show_monitor_verbose: bool = Field(default=False, description="Se True, mostra il box dettagliato multi-riga invece della riga compatta di default")
    pricing: Optional[Dict[str, Dict[str, Any]]] = Field(default=None, description="Pricing custom opzionale per provider e modello")
    database_url: Optional[str] = Field(default=None, description="URL SQLAlchemy del database (default: sqlite in <lessons_root>/.rt/rt.db; 'off' lo disattiva)")

    @property
    def llm(self) -> Dict[str, JobRoutingConfig]:
        """Restituisce il dizionario unificato dei job (identità d'oggetto con jobs)."""
        return self.jobs

    @llm.setter
    def llm(self, val: Dict[str, JobRoutingConfig]) -> None:
        self.jobs = val

    @model_validator(mode="before")
    @classmethod
    def normalize_llm_and_jobs_config(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data

        # 0. Registrazione delle credenziali custom dichiarate in YAML (es. per 'openai_compatible'),
        #    PRIMA che le RouteConfig vengano validate più sotto (altrimenti la validazione fallirebbe
        #    perché il nome della credenziale non sarebbe ancora noto al registry).
        raw_credentials = data.get("credentials")
        if isinstance(raw_credentials, list):
            from rt.llm.credentials import GLOBAL_CREDENTIALS, CredentialRef
            for entry in raw_credentials:
                if isinstance(entry, dict):
                    cred_name = entry.get("name")
                    cred_provider = entry.get("provider")
                    cred_env_var = entry.get("env_var")
                    if cred_name and cred_provider and cred_env_var:
                        GLOBAL_CREDENTIALS.register(CredentialRef(name=cred_name, provider=cred_provider, env_var=cred_env_var))

        # 1. Estrazione retry da llm.retry se collocato lì in configurazioni legacy
        llm_section = data.get("llm")
        if isinstance(llm_section, dict) and "retry" in llm_section:
            retry_val = llm_section.pop("retry")
            if "retry" not in data:
                data["retry"] = retry_val

        # 2. Normalizzazione sezioni: supporta sia jobs: che llm:
        raw_source = data.get("jobs") or data.get("llm")
        if isinstance(raw_source, dict):
            normalized_jobs: Dict[str, Any] = {}
            for job_name, job_val in raw_source.items():
                if job_name in ("retry", "default"):
                    continue
                if isinstance(job_val, dict):
                    # Se ha già la chiave 'primary' o 'primary_routes', è già nel nuovo formato
                    if "primary" in job_val or "primary_routes" in job_val:
                        normalized_jobs[job_name] = job_val
                    else:
                        # Formato legacy: l'intero dizionario è la route primaria
                        normalized_jobs[job_name] = {
                            "primary": job_val,
                            "round_robin": False,
                            "max_attempts": 5
                        }
                elif isinstance(job_val, (RouteConfig, JobRoutingConfig)):
                    if isinstance(job_val, JobRoutingConfig):
                        normalized_jobs[job_name] = job_val
                    else:
                        normalized_jobs[job_name] = JobRoutingConfig(primary=job_val)
            if normalized_jobs:
                legacy_names = ("recall_quiz", "recall_mirata", "recall_vasta",
                                "recall_eval_mirata", "recall_eval_vasta")
                if "recall" not in normalized_jobs:
                    # I profili precedenti avevano cinque route per il recall.
                    # Preferisci la prima route realmente configurata: i
                    # template legacy possono contenere un guscio vuoto.
                    selected = None
                    for old_name in legacy_names:
                        route = normalized_jobs.get(old_name)
                        if isinstance(route, dict):
                            route = (route.get("primary_routes") or [route.get("primary") or {}])[0]
                            if isinstance(route, dict) and route.get("model"):
                                selected = old_name
                                break
                        elif isinstance(route, JobRoutingConfig) and route.primary.model:
                            selected = old_name
                            break
                    for old_name in ([selected] if selected else legacy_names):
                        if old_name in normalized_jobs:
                            normalized_jobs["recall"] = normalized_jobs[old_name]
                            break
                for old_name in legacy_names:
                    normalized_jobs.pop(old_name, None)
                data["jobs"] = normalized_jobs
                if "llm" in data:
                    del data["llm"]

        return data

    @model_validator(mode="after")
    def _fallback_recall_batch_size(self) -> "RTConfig":
        if "refill_batch_size" not in self.recall.model_fields_set and "refill_batch_size" in self.telegram.recall.model_fields_set:
            self.recall.refill_batch_size = self.telegram.recall.refill_batch_size
        return self




def _default_project_root() -> str:
    """Cartella reale del progetto, derivata dalla posizione del pacchetto 'rt'
    stesso (rt/__init__.py sta in <project_root>/rt/), indipendente dalla cwd
    della shell da cui è stato lanciato 'rt'."""
    import rt
    return os.path.dirname(os.path.dirname(os.path.abspath(rt.__file__)))


def _resolve_telegram_state_dir(cfg: RTConfig, anchor_dir: str) -> RTConfig:
    if not os.path.isabs(cfg.telegram.state_dir):
        cfg.telegram.state_dir = os.path.join(anchor_dir, cfg.telegram.state_dir)
    return cfg


def telegram_enabled() -> bool:
    """Telegram attivo (configurazione telegram.enabled o RT_TELEGRAM_ENABLED); spento di predefinito."""
    return load_config().telegram.enabled


_DOTENV_INJECTED: Dict[str, str] = {}
_TELEGRAM_ENV_KEYS = ("RT_TELEGRAM_BOT_TOKEN", "RT_TELEGRAM_CHAT_ID")


def load_env_file(dotenv_path: Optional[str] = None, override: bool = False) -> None:
    """
    Carica variabili d'ambiente da un file .env locale (se presente).
    Cerca prima nella cwd corrente (comportamento invariato per chi lancia 'rt'
    da dentro la project root); se non lo trova lì, usa la project root reale
    (posizione del pacchetto 'rt'), per funzionare anche lanciando 'rt' da
    qualunque altra cartella. Non solleva errori se il file non esiste in nessuna
    delle due posizioni. Poi sovrappone i segreti di config/secrets.enc (rt.security.secrets).
    """
    from dotenv import dotenv_values, load_dotenv
    if dotenv_path is None:
        from rt.core.paths import env_file
        dotenv_path = env_file(_default_project_root())
    raw_dotenv = dotenv_values(dotenv_path) if os.path.isfile(dotenv_path) else {}
    # Se RT_TELEGRAM_* era arrivato da .env (non da ambiente esplicito / test), aggiorna se .env cambia.
    for key in _TELEGRAM_ENV_KEYS:
        val = raw_dotenv.get(key)
        cur = os.environ.get(key)
        if val is not None and val != "":
            if override or cur is None or cur == _DOTENV_INJECTED.get(key):
                os.environ[key] = val
                _DOTENV_INJECTED[key] = val
        elif key in _DOTENV_INJECTED and cur == _DOTENV_INJECTED.get(key):
            os.environ.pop(key, None)
            _DOTENV_INJECTED.pop(key, None)
    load_dotenv(dotenv_path=dotenv_path, override=override)
    # RT4-C1: i segreti dell'archivio cifrato (se esiste) vincono su .env ma non sulle
    # variabili esportate a mano. Senza config/secrets.enc non cambia nulla.
    from rt.security.secrets import apply_to_environ
    apply_to_environ(raw_dotenv)


def get_api_key(provider_or_credential: str) -> Optional[str]:
    """
    Recupera l'API key per il provider o la credenziale specificata (es. 'google_1', 'google_2',
    'openrouter', 'deepseek') esclusivamente da variabili d'ambiente o file .env locale.
    Non effettua ricerche su file non standard o sul Desktop.
    """
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    return GLOBAL_CREDENTIALS.get_api_key(provider_or_credential)




def _load_rtconfig_from_file(path: str) -> RTConfig:
    """Carica un singolo file YAML e lo valida come RTConfig. Comportamento invariato
    rispetto alla load_config() precedente per un path esplicito."""
    if not os.path.exists(path):
        return RTConfig()
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw_text = f.read()
        data = yaml.safe_load(raw_text)
        if isinstance(data, dict):
            return RTConfig.model_validate(data)
    except Exception:
        pass
    return RTConfig()


_NON_JOB_YAML_FILENAMES = {"recall_lessons.yaml"}


def find_job_yaml_paths(config_dir: str) -> Dict[str, str]:
    """Cerca ricorsivamente in config_dir tutti i file <job>.yaml (nome file, senza
    estensione, = nome del job) tranne il 'general.yaml' della cartella radice e i
    file elencati in _NON_JOB_YAML_FILENAMES (config non di routing LLM, es. il vecchio
    config/telegram/recall_lessons.yaml — non ha la forma di un JobRoutingConfig e romperebbe
    la validazione se trattato come job).
    Ritorna {job_name: path_assoluto}. La struttura di sottocartelle è libera
    (es. config/rt/outline.yaml, config/telegram/recall_quiz.yaml, o tutto piatto
    come prima): il codice non impone né assume alcuna organizzazione specifica."""
    result: Dict[str, str] = {}
    config_dir_abs = os.path.abspath(config_dir)
    for root, _dirs, files in os.walk(config_dir_abs):
        for fname in sorted(files):
            if not fname.endswith(".yaml"):
                continue
            if fname in _NON_JOB_YAML_FILENAMES:
                continue
            full_path = os.path.join(root, fname)
            if fname == "general.yaml" and os.path.dirname(full_path) == config_dir_abs:
                continue
            job_name = fname[:-len(".yaml")]
            result[job_name] = full_path
    return result


def _load_config_dir(config_dir: str) -> RTConfig:
    """Carica la configurazione divisa: config/general.yaml (impostazioni globali, solo
    nella cartella radice) + un file <job>.yaml per ciascun job, cercato ricorsivamente
    in tutta la cartella (nome del file, senza estensione = chiave in 'jobs') — la
    struttura di sottocartelle in cui vengono organizzati i job.yaml è a scelta libera."""
    merged_data: Dict[str, Any] = {}

    general_path = os.path.join(config_dir, "general.yaml")
    if os.path.isfile(general_path):
        with open(general_path, "r", encoding="utf-8") as f:
            general_data = yaml.safe_load(f.read())
        if isinstance(general_data, dict):
            merged_data.update(general_data)

    jobs_data: Dict[str, Any] = {}
    for job_name, job_path in sorted(find_job_yaml_paths(config_dir).items()):
        with open(job_path, "r", encoding="utf-8") as f:
            job_data = yaml.safe_load(f.read())
        if isinstance(job_data, dict):
            jobs_data[job_name] = job_data
    if jobs_data:
        merged_data["jobs"] = jobs_data

    return _validate_tolerant(merged_data)


_STRICT = threading.local()


def load_config_strict(config_path: Optional[str] = None) -> RTConfig:
    """Come load_config, ma senza cache e senza ignorare i valori non validi: serve a chi
    deve segnalare gli errori (validazione delle impostazioni)."""
    _STRICT.on = True
    try:
        return _load_config_uncached(config_path)
    finally:
        _STRICT.on = False


def _has_key(node: Any, key: Any) -> bool:
    if isinstance(node, dict):
        return key in node
    return isinstance(node, list) and isinstance(key, int) and 0 <= key < len(node)


def _validate_tolerant(data: Dict[str, Any]) -> RTConfig:
    """Valida la configurazione; se contiene campi o valori che questa versione non conosce
    (per esempio scritti da una RT più nuova), li ignora con un avviso nel log invece di
    impedire l'avvio. Il file su disco non viene modificato."""
    import copy
    import logging
    from pydantic import ValidationError

    if getattr(_STRICT, "on", False):
        return RTConfig.model_validate(data)
    try:
        return RTConfig.model_validate(data)
    except ValidationError as exc:
        first = error = exc
    work = copy.deepcopy(data)
    all_dropped: List[str] = []
    for _ in range(50):
        dropped: List[str] = []
        for item in sorted(error.errors(), key=lambda e: [str(k) for k in e.get("loc") or ()], reverse=True):
            loc = list(item.get("loc") or ())
            # Tolgo il valore indicato; se manca (campo obbligatorio assente), tolgo l'elemento che lo contiene.
            while loc:
                node: Any = work
                for key in loc[:-1]:
                    if isinstance(node, (dict, list)) and _has_key(node, key):
                        node = node[key]
                    else:
                        node = None
                        break
                if node is not None and _has_key(node, loc[-1]):
                    node.pop(loc[-1])
                    dropped.append(".".join(str(k) for k in loc))
                    break
                loc = loc[:-1]
            if dropped:
                break  # un valore alla volta: gli altri errori vanno ricalcolati
        if not dropped:
            raise first
        all_dropped += dropped
        try:
            cfg = RTConfig.model_validate(work)
        except ValidationError as again:
            error = again
            continue
        logging.getLogger(__name__).warning(
            "Configurazione: ignoro valori non riconosciuti da questa versione di RT: %s", ", ".join(all_dropped))
        return cfg
    raise first


def _load_config_uncached(config_path: Optional[str] = None) -> RTConfig:
    """Carica la configurazione. Se config_path è esplicito, comportamento invariato.
    Altrimenti (RT4-G1: prima di tutto RT_DATA_DIR/config): usa 'config/' nella cwd se presente (comportamento invariato per chi
    lancia 'rt' da dentro la project root); se non c'è, prova 'config/' nella project
    root reale (posizione del pacchetto 'rt'), per funzionare anche lanciando 'rt' da
    qualunque altra cartella; se non trovata in nessuna delle due, restituisce i
    default (il chiamante a livello CLI verifica esplicitamente l'esistenza di una
    sorgente reale prima di eseguire lavoro — vedi rt/cli.py, _has_real_config_source)."""
    if config_path is not None:
        cfg = _load_rtconfig_from_file(config_path)
        return _resolve_telegram_state_dir(cfg, os.path.dirname(os.path.abspath(config_path)))

    # RT4-G1: RT_DATA_DIR, poi config/ nella cwd, poi la cartella dati attiva (~/.rt),
    # poi la cartella del codice (rt.core.paths.config_home)
    from rt.core.paths import config_home
    home = config_home(_default_project_root())
    home_config_dir = os.path.join(home, "config")
    if os.path.isdir(home_config_dir):
        return _resolve_telegram_state_dir(_load_config_dir(home_config_dir), home)

    return _resolve_telegram_state_dir(RTConfig(), home)


@lru_cache(maxsize=64)
def _cached_config(key):
    config_path = key[0]
    return _load_config_uncached(config_path)


_MIGRATE_LOCK = threading.Lock()


@lru_cache(maxsize=64)
def _migrate_general(path, stamp, size):
    # Un lock: due worker in parallelo non riscrivono insieme general.yaml (su Windows
    # leggere mentre l'altro fa os.replace dà PermissionError).
    with _MIGRATE_LOCK:
        _migrate_general_locked(path)


def _migrate_general_locked(path):
    from rt.recall.migration import migrate_registry, migrate_exercise_prompt
    try:
        with open(path, encoding="utf-8") as stream:
            data = yaml.safe_load(stream)
    except OSError:
        return
    if isinstance(data, dict):
        try:
            data = migrate_registry(path, data)
            data = migrate_exercise_prompt(path, data)
            _migrate_image_threshold(path, data)
            _drop_web_search(path, data)
            _migrate_visual_judge(path, data)
        except Exception as exc:  # una migrazione non riuscita non deve fermare l'app: si riprova al prossimo avvio
            import logging
            logging.getLogger(__name__).warning("Migrazione dei tipi di domanda non riuscita: %s", exc)


def _migrate_image_threshold(path, data):
    """Una sola volta: conserva anche una futura scelta esplicita di 0,8."""
    migrations = data.setdefault('_migrations', {})
    if not isinstance(migrations, dict) or migrations.get('images_threshold_07'):
        return
    # Anche senza 'classifier' si segna la migrazione: un 0,8 scelto dopo resta.
    classifier = data.get('classifier') if isinstance(data.get('classifier'), dict) else {}
    jobs = classifier.get('jobs') or {}
    images = jobs.get('images') if isinstance(jobs, dict) else None
    if isinstance(images, dict) and images.get('threshold') == 0.8:
        images['threshold'] = 0.7
    migrations['images_threshold_07'] = True
    from rt.services.config_service import write_yaml_atomic
    write_yaml_atomic(path, data)


def _migrate_visual_judge(path, data):
    """4.3.15: il Controllo visivo è acceso se e solo se ha un modello. Fino alla 4.3.14 la configurazione
    guidata gli assegnava il modello principale ma restava spento per `enrichment.visual_judge: false`:
    una sola volta, se il flag non era acceso, si toglie quel modello, così non si accende da solo."""
    migrations = data.setdefault('_migrations', {})
    if not isinstance(migrations, dict) or migrations.get('visual_judge_route'):
        return
    enrichment = data.get('enrichment') if isinstance(data.get('enrichment'), dict) else {}
    if enrichment.get('visual_judge') is not True:
        paths = find_job_yaml_paths(os.path.dirname(path))
        if 'enrichment_judge' in paths:
            try:
                os.remove(paths['enrichment_judge'])
            except OSError:
                return  # si riprova al prossimo avvio
    enrichment.pop('visual_judge', None)
    if 'enrichment' in data:
        data['enrichment'] = enrichment
    migrations['visual_judge_route'] = True
    from rt.services.config_service import write_yaml_atomic
    write_yaml_atomic(path, data)


# La ricerca web (SearXNG) è stata tolta nella 4.3.12: le chiavi rimaste nei general.yaml
# esistenti si eliminano, così non restano impostazioni che nessuno legge più.
_WEB_SEARCH_KEYS = ('searxng_base_url', 'contextual_web_search')


def _drop_web_search(path, data):
    if not any(key in data for key in _WEB_SEARCH_KEYS):
        return
    for key in _WEB_SEARCH_KEYS:
        data.pop(key, None)
    from rt.services.config_service import write_yaml_atomic
    write_yaml_atomic(path, data)


def load_config(config_path: Optional[str] = None) -> RTConfig:
    """Cache dei YAML, invalidata anche per aggiunta/rimozione di file e cambio di sorgente."""
    return _read_cached_config(config_path).model_copy(deep=True)


_ORIGINAL_LOAD_CONFIG = load_config
_MIGRATE_ON_READ = ContextVar("migrate_config_on_read", default=True)


@contextmanager
def without_config_migrations():
    """Legge la configurazione senza aggiornare i file dell'installazione."""
    token = _MIGRATE_ON_READ.set(False)
    try:
        yield
    finally:
        _MIGRATE_ON_READ.reset(token)


def _read_cached_config(config_path: Optional[str] = None) -> RTConfig:
    from rt.core.paths import config_home
    explicit = os.path.abspath(config_path) if config_path is not None else None
    home = config_home(_default_project_root()) if explicit is None else os.path.dirname(explicit)
    directory = os.path.join(home, 'config')
    general = explicit or os.path.join(directory, 'general.yaml')
    if _MIGRATE_ON_READ.get() and os.path.isfile(general):
        info = os.stat(general)
        _migrate_general(general, info.st_mtime_ns, info.st_size)
    files = ([explicit] if explicit else
             [os.path.join(directory, 'general.yaml'), *find_job_yaml_paths(directory).values()])
    stamps = []
    for path in sorted(set(files)):
        try:
            info = os.stat(path)
            stamps.append((path, info.st_mtime_ns, info.st_size))
        except FileNotFoundError:
            stamps.append((path, None, None))
    key = explicit, home, tuple(stamps), os.environ.get('RT_TELEGRAM_ENABLED')
    return _cached_config(key)


def read_config(config_path: Optional[str] = None) -> RTConfig:
    """Configurazione in sola lettura dalla cache (nessuna deepcopy)."""
    if load_config is not _ORIGINAL_LOAD_CONFIG:
        return load_config(config_path) if config_path is not None else load_config()
    return _read_cached_config(config_path)
