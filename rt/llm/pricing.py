"""
rt.llm.pricing
Configurazione e calcolo stime di costo per le chiamate LLM.
Disaccoppiato dalla logica di business e configurabile per provider e modello.

I valori sottostanti sono stime di riferimento e possono invecchiare: verificale manualmente contro il listino del provider.
"""

import math
import threading
from typing import Optional, Dict, Any
from pydantic import BaseModel, Field


class ModelPricing(BaseModel):
    input_per_million: float = Field(description="Costo in USD per 1M token di input")
    output_per_million: float = Field(description="Costo in USD per 1M token di output")
    cached_input_per_million: Optional[float] = Field(
        default=None, ge=0, description="Costo in USD per 1M token di input letti dalla cache")
    reasoning_per_million: Optional[float] = Field(
        default=None,
        description="Costo in USD per 1M token di reasoning (se diverso da output standard)"
    )


# Pricing di riferimento (stime basate sui listini ufficiali pubblici)
DEFAULT_PRICING: Dict[str, Dict[str, ModelPricing]] = {
    "deepseek": {
        "deepseek-v4-flash": ModelPricing(input_per_million=0.14, output_per_million=0.28),
        "deepseek-v4-flash-latest": ModelPricing(input_per_million=0.14, output_per_million=0.28),
        "deepseek-chat": ModelPricing(input_per_million=0.14, output_per_million=0.28, cached_input_per_million=0.014),
        "deepseek-reasoner": ModelPricing(input_per_million=0.55, output_per_million=2.19),
        "deepseek-v4-pro": ModelPricing(input_per_million=0.55, output_per_million=2.19),
    },
    "openrouter": {
        "openrouter/free": ModelPricing(input_per_million=0.0, output_per_million=0.0),
        "~deepseek/deepseek-v4-flash-latest": ModelPricing(input_per_million=0.05, output_per_million=0.10),
        "deepseek/deepseek-v4-flash-latest": ModelPricing(input_per_million=0.05, output_per_million=0.10),
        "deepseek/deepseek-v4-flash-0731": ModelPricing(input_per_million=0.14, output_per_million=0.28),
        "deepseek/deepseek-v4-flash": ModelPricing(input_per_million=0.14, output_per_million=0.28),
        "deepseek/deepseek-chat": ModelPricing(input_per_million=0.14, output_per_million=0.28),
        "deepseek/deepseek-r1": ModelPricing(input_per_million=0.55, output_per_million=2.19),
        "deepseek/deepseek-v4-pro": ModelPricing(input_per_million=0.55, output_per_million=2.19),
        "anthropic/claude-3.5-sonnet": ModelPricing(input_per_million=3.00, output_per_million=15.00, cached_input_per_million=0.30),
        "openai/gpt-4o-mini": ModelPricing(input_per_million=0.15, output_per_million=0.60),
    },
    "google": {
        "gemini-flash-latest": ModelPricing(input_per_million=0.075, output_per_million=0.30),
        "gemini-flash-lite-latest": ModelPricing(input_per_million=0.075, output_per_million=0.30),
        "gemini-pro-latest": ModelPricing(input_per_million=1.25, output_per_million=5.00),
        "gemini-3.6-flash": ModelPricing(input_per_million=0.075, output_per_million=0.30),
        "gemini-3.5-flash-lite": ModelPricing(input_per_million=0.075, output_per_million=0.30),
        "gemini-2.5-flash": ModelPricing(input_per_million=0.075, output_per_million=0.30),
        "gemini-2.5-pro": ModelPricing(input_per_million=1.25, output_per_million=5.00),
        "gemini-2.0-flash": ModelPricing(input_per_million=0.10, output_per_million=0.40),
        "gemini-2.0-flash-lite": ModelPricing(input_per_million=0.075, output_per_million=0.30),
        "gemini-1.5-flash": ModelPricing(input_per_million=0.075, output_per_million=0.30),
        "gemini-1.5-pro": ModelPricing(input_per_million=1.25, output_per_million=5.00),
    },
    "typesafe": {
        # Jev (System One): output gratuito, non genera token in sequenza (single-pass).
        # Fallback usato solo se OpenRouter non riporta usage.cost direttamente nella risposta.
        "typesafe/jev-1.13": ModelPricing(input_per_million=0.042, output_per_million=0.0),
        "typesafe/jev-1.14": ModelPricing(input_per_million=0.042, output_per_million=0.0),
        "jev-1.14": ModelPricing(input_per_million=0.042, output_per_million=0.0),
        "jev-1.13": ModelPricing(input_per_million=0.042, output_per_million=0.0),
        "jev-latest": ModelPricing(input_per_million=0.042, output_per_million=0.0),
    },
}


# Cache in-memory per processo per i prezzi recuperati dinamicamente da OpenRouter
_OPENROUTER_DYNAMIC_CACHE: Dict[str, Optional[ModelPricing]] = {}
_OPENROUTER_CONTEXT_LENGTHS: Dict[str, int] = {}
_OPENROUTER_BATCH_MODELS: set[str] = set()
_OPENROUTER_DYNAMIC_FETCHED: bool = False
# Dopo un errore di rete si riprova, ma non prima di 5 minuti (niente attese di 4 s a ogni chiamata).
_OPENROUTER_RETRY_AT: float = 0.0
_OPENROUTER_RETRY_SECONDS = 300.0


def openrouter_batch_models(*, fetch: bool = True) -> list[str]:
    """Modelli OpenRouter noti che espongono una variante ':batch'."""
    if fetch and not _OPENROUTER_DYNAMIC_FETCHED:
        _get_dynamic_openrouter_pricing("")
    return sorted(_OPENROUTER_BATCH_MODELS)


def _get_dynamic_openrouter_pricing(model_name: str) -> Optional[ModelPricing]:
    """
    Recupera dinamicamente il pricing da https://openrouter.ai/api/v1/models con cache in-memory.
    Non solleva eccezioni con errore di rete / timeout, ma restituisce None.
    """
    global _OPENROUTER_DYNAMIC_FETCHED, _OPENROUTER_RETRY_AT
    import time
    mod_clean = model_name.lower().strip().lstrip("~")

    if mod_clean in _OPENROUTER_DYNAMIC_CACHE:
        return _OPENROUTER_DYNAMIC_CACHE[mod_clean]

    if not _OPENROUTER_DYNAMIC_FETCHED and time.monotonic() >= _OPENROUTER_RETRY_AT:
        _OPENROUTER_DYNAMIC_FETCHED = True
        ok = False
        try:
            import requests
            resp = requests.get("https://openrouter.ai/api/v1/models", timeout=4)
            if resp.status_code == 200:
                data = resp.json().get("data", [])
                ok = bool(data)
                for item in data:
                    if isinstance(item, dict) and "id" in item:
                        raw_id = str(item["id"]).lower().strip()
                        if raw_id.endswith(":batch"):
                            _OPENROUTER_BATCH_MODELS.add(raw_id[:-len(":batch")])
                        length = item.get("context_length")
                        if type(length) is int and length > 0:
                            _OPENROUTER_CONTEXT_LENGTHS[str(item["id"]).lower().strip()] = length
                    if isinstance(item, dict) and "id" in item and "pricing" in item:
                        mid = str(item["id"]).lower().strip()
                        p_info = item["pricing"]
                        if isinstance(p_info, dict):
                            try:
                                p_in = float(p_info.get("prompt", 0)) * 1_000_000.0
                                p_out = float(p_info.get("completion", 0)) * 1_000_000.0
                                _OPENROUTER_DYNAMIC_CACHE[mid] = ModelPricing(
                                    input_per_million=round(p_in, 6),
                                    output_per_million=round(p_out, 6),
                                    cached_input_per_million=(round(float(p_info["input_cache_read"]) * 1_000_000, 6)
                                                              if p_info.get("input_cache_read") is not None else None),
                                )
                            except (ValueError, TypeError):
                                pass
        except Exception:
            pass
        if not ok:
            _OPENROUTER_DYNAMIC_FETCHED = False
            _OPENROUTER_RETRY_AT = time.monotonic() + _OPENROUTER_RETRY_SECONDS

    return _OPENROUTER_DYNAMIC_CACHE.get(mod_clean)


def get_model_context_length(provider: str, model: str) -> Optional[int]:
    """Solo metadati del provider: nessun limite presunto per modelli sconosciuti."""
    if provider != "openrouter":
        return None
    clean = model.lower().strip().lstrip("~")
    if clean not in _OPENROUTER_CONTEXT_LENGTHS:
        _get_dynamic_openrouter_pricing(clean)
    return _OPENROUTER_CONTEXT_LENGTHS.get(clean)


# Cache prezzi popolata dai cataloghi delle connessioni (/models)
_CATALOG_PRICING_LOCK = threading.Lock()
_CATALOG_DYNAMIC_PRICING: dict[tuple[str, str], ModelPricing] = {}


def register_catalog_pricing(
    provider: str,
    model_id: str,
    prompt_per_million: Optional[float],
    completion_per_million: Optional[float],
) -> None:
    """Registra i prezzi per 1M token letti dal catalogo di una connessione."""
    if prompt_per_million is None and completion_per_million is None:
        return
    try:
        p_in = float(prompt_per_million if prompt_per_million is not None else 0.0)
        p_out = float(completion_per_million if completion_per_million is not None else 0.0)
    except (TypeError, ValueError):
        return
    if not (math.isfinite(p_in) and math.isfinite(p_out)) or p_in < 0 or p_out < 0:
        return
    prov_clean = (provider or "").lower().strip()
    mod_clean = (model_id or "").lower().strip().lstrip("~")
    if not prov_clean or not mod_clean:
        return
    entry = ModelPricing(input_per_million=round(p_in, 6), output_per_million=round(p_out, 6))
    with _CATALOG_PRICING_LOCK:
        _CATALOG_DYNAMIC_PRICING[(prov_clean, mod_clean)] = entry
        if "/" in mod_clean:
            short = mod_clean.split("/", 1)[1]
            _CATALOG_DYNAMIC_PRICING.setdefault((prov_clean, short), entry)


def _lookup_catalog_pricing(prov_clean: str, mod_clean: str) -> Optional[ModelPricing]:
    with _CATALOG_PRICING_LOCK:
        entry = _CATALOG_DYNAMIC_PRICING.get((prov_clean, mod_clean))
        if entry is None and "/" in mod_clean:
            entry = _CATALOG_DYNAMIC_PRICING.get((prov_clean, mod_clean.split("/", 1)[1]))
        return entry


def _lookup_pricing(prov_clean: str, mod_clean: str, custom_pricing: Optional[Dict[str, Any]] = None) -> tuple[Optional[ModelPricing], float]:
    """Cerca il listino del modello; per suffisso ':batch' non presente a listino applica -50% sul modello base."""
    pricing: Optional[ModelPricing] = None

    if custom_pricing and prov_clean in custom_pricing:
        p_dict = custom_pricing[prov_clean]
        if mod_clean in p_dict:
            pricing = ModelPricing.model_validate(p_dict[mod_clean])

    if pricing is None and prov_clean in DEFAULT_PRICING:
        prov_models = DEFAULT_PRICING[prov_clean]
        if mod_clean in prov_models:
            pricing = prov_models[mod_clean]
        else:
            prefix = f"{prov_clean}/"
            norm_mod = mod_clean[len(prefix):] if mod_clean.startswith(prefix) else mod_clean
            if norm_mod in prov_models:
                pricing = prov_models[norm_mod]
            else:
                query_tokens = [s for s in mod_clean.replace("/", "-").split("-") if s]
                for k, v in sorted(prov_models.items(), key=lambda item: len(item[0]), reverse=True):
                    k_tokens = [s for s in k.replace("/", "-").split("-") if s]
                    if k_tokens == query_tokens:
                        pricing = v
                        break

    if pricing is None:
        pricing = _lookup_catalog_pricing(prov_clean, mod_clean)

    if pricing is None and prov_clean == "openrouter":
        pricing = _get_dynamic_openrouter_pricing(mod_clean)

    if pricing is None and mod_clean.endswith(":batch"):
        base_pricing, base_mult = _lookup_pricing(prov_clean, mod_clean[:-len(":batch")], custom_pricing)
        if base_pricing is not None:
            return base_pricing, base_mult * 0.5

    if pricing is None and "deepseek" in mod_clean:
        pricing = ModelPricing(input_per_million=0.14, output_per_million=0.28)

    return pricing, 1.0


# Provider in cui output_tokens (completion_tokens) include già reasoning_tokens.
PROVIDERS_WITH_REASONING_IN_OUTPUT = frozenset({
    "openrouter",
    "openai",
    "openai_compatible",
    "deepseek",
    "anthropic",
})


def calculate_cost(
    provider: str,
    model: str,
    input_tokens: Optional[int],
    output_tokens: Optional[int],
    reasoning_tokens: Optional[int] = 0,
    custom_pricing: Optional[Dict[str, Any]] = None,
    cached_input_tokens: Optional[int] = None,
    reasoning_included_in_output: Optional[bool] = None,
) -> Optional[float]:
    """
    Calcola la stima di costo per una singola richiesta LLM.
    Restituisce None se i token non sono disponibili o se il modello non ha pricing noto.
    """
    if input_tokens is None and output_tokens is None:
        return None

    in_tok = input_tokens or 0
    out_tok = output_tokens or 0
    reas_tok = max(0, reasoning_tokens or 0)

    prov_clean = provider.lower().strip()
    mod_clean = model.lower().strip().lstrip("~")

    pricing, multiplier = _lookup_pricing(prov_clean, mod_clean, custom_pricing)
    if pricing is None:
        return None

    cached_tok = min(max(0, cached_input_tokens or 0), max(0, in_tok))
    cache_rate = pricing.cached_input_per_million
    if cache_rate is None:
        cache_rate = pricing.input_per_million
    cost_in = ((in_tok - cached_tok) * pricing.input_per_million + cached_tok * cache_rate) / 1_000_000.0
    cost_out = (out_tok / 1_000_000.0) * pricing.output_per_million

    included = (
        prov_clean in PROVIDERS_WITH_REASONING_IN_OUTPUT
        if reasoning_included_in_output is None
        else bool(reasoning_included_in_output)
    )
    if included:
        # reasoning_tokens è già dentro output_tokens: aggiungi solo l'eventuale differenza di tariffa
        if pricing.reasoning_per_million is not None and pricing.reasoning_per_million != pricing.output_per_million:
            eff_reas = min(reas_tok, max(0, out_tok))
            cost_reason = (eff_reas / 1_000_000.0) * (pricing.reasoning_per_million - pricing.output_per_million)
        else:
            cost_reason = 0.0
    else:
        reason_rate = pricing.reasoning_per_million if pricing.reasoning_per_million is not None else pricing.output_per_million
        cost_reason = (reas_tok / 1_000_000.0) * reason_rate

    total_cost = max(0.0, (cost_in + cost_out + cost_reason) * multiplier)
    return round(total_cost, 6)


# Token tipici stimati per una lezione di 90 minuti attraverso le fasi di elaborazione di RT
# (rielaborazione per unità, verifica con fonti, generazione domande di ripasso):
# circa 11.000-13.000 parole parlate (~16-18k token grezzi), più i passaggi delle unità con
# contesto delle fonti, prompt e revisione incrociata:
TYPICAL_LESSON_INPUT_TOKENS = 85_000
TYPICAL_LESSON_OUTPUT_TOKENS = 23_000

# Tasso di conversione indicativo da USD a EUR per gli utenti europei:
USD_TO_EUR_RATE = 0.92


def estimate_lesson_cost(
    provider: str,
    model: str,
    custom_pricing: Optional[Dict[str, Any]] = None,
) -> Optional[float]:
    """
    Stima il costo in Euro per elaborare una lezione di 90 minuti con il modello indicato.
    Restituisce None se il prezzo del modello non è noto.
    """
    prov_clean = (provider or "").lower().strip()
    mod_clean = (model or "").lower().strip()
    if prov_clean in ("ollama", "local", "locale") or mod_clean.startswith("local"):
        return 0.0

    cost_usd = calculate_cost(
        provider=prov_clean,
        model=mod_clean,
        input_tokens=TYPICAL_LESSON_INPUT_TOKENS,
        output_tokens=TYPICAL_LESSON_OUTPUT_TOKENS,
        custom_pricing=custom_pricing,
    )
    if cost_usd is None:
        return None
    return round(cost_usd * USD_TO_EUR_RATE, 2)


def format_cost_estimate(cost_eur: Optional[float]) -> str:
    """Restituisce «circa X € a lezione (stima)» oppure «stima non disponibile»."""
    if cost_eur is None:
        return "stima non disponibile"
    val_str = f"{cost_eur:.2f}".replace(".", ",")
    return f"circa {val_str} € a lezione (stima)"


def estimate_configured_lesson_cost(
    config: Optional[Any] = None,
    custom_pricing: Optional[Dict[str, Any]] = None,
) -> tuple[Optional[float], str]:
    """
    Stima il costo per una lezione di 90 minuti con i modelli attualmente configurati.
    Restituisce (costo_in_euro, stringa_formattata).
    """
    if config is None:
        try:
            from rt.core.config import get_config
            config = get_config()
        except Exception:
            config = None

    provider = ""
    model = ""
    is_batch = False

    if config is not None:
        custom_pricing = custom_pricing or getattr(config, "pricing", None)
        jobs = getattr(config, "jobs", None) or {}
        rw_job = jobs.get("rewrite")
        if rw_job is not None and getattr(rw_job, "primary", None) is not None and rw_job.primary.is_configured:
            provider = rw_job.primary.provider or ""
            model = rw_job.primary.model or ""
            is_batch = bool(getattr(rw_job.primary, "batch", False))
        # Cerca il modello per la rielaborazione o il modello predefinito
        if not model:
            phases = getattr(config, "phases", None) or {}
            rewrite_phase = phases.get("rewrite") or phases.get("rielaborato")
            if rewrite_phase:
                provider = getattr(rewrite_phase, "provider", "") or getattr(rewrite_phase, "connection", "")
                model = getattr(rewrite_phase, "model", "")
                is_batch = bool(getattr(rewrite_phase, "batch", False))
        if not model:
            connections = getattr(config, "connections", None) or []
            if connections:
                provider = getattr(connections[0], "provider", getattr(connections[0], "name", ""))
                models = getattr(connections[0], "models", [])
                if models:
                    model = models[0]

    if not provider or not model:
        # Se non c'è una configurazione esplicita, verifica se il default provider è DeepSeek / Gemini
        return None, "stima non disponibile"

    effective_model = f"{model}:batch" if (is_batch and not model.endswith(":batch")) else model
    cost = estimate_lesson_cost(provider, effective_model, custom_pricing=custom_pricing)
    return cost, format_cost_estimate(cost)

