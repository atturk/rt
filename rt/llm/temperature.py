"""Temperatura per fase: valore scelto dall'utente, valore consigliato e modelli che non la usano.

Senza temperatura nella richiesta OpenRouter usa 1.0. Per la scrittura di testo è alta: con i modelli
piccoli compaiono parole in un'altra lingua (arXiv 2406.20052: la temperatura è il fattore più forte
della «language confusion»). RT manda quindi un valore consigliato per fase, salvo dove il produttore
chiede di lasciare il suo predefinito.
"""
from __future__ import annotations

import re
from typing import Optional

TEMPERATURE_MIN = 0.0
TEMPERATURE_MAX = 1.5

PHASE_TEMPERATURE_DEFAULTS: dict[str, float] = {
    "outline": 0.3,
    "rewrite": 0.3,
    "review": 0.2,
    "recall": 0.5,
    "image_description": 0.2,
    "enrichment_writer": 0.7,
    "enrichment_visualizer": 0.3,
    "enrichment_judge": 0.2,
    "study_chat": 0.5,
}

# Famiglie per cui il produttore chiede di lasciare la temperatura predefinita (Gemini 3: «keep 1.0»,
# altrimenti cicli nel ragionamento), che con il ragionamento accettano solo 1 (Claude) o che la
# fissano (modelli OpenAI che ragionano). Qui RT non manda il consigliato; l'utente può sempre sceglierla.
_VENDOR_DEFAULT = re.compile(r"(^|/)(gemini-[3-9]|claude|gpt-[5-9]|o[1-9](-|$)|~?openai/)")

# Provider che accettano o ignorano senza errori una temperatura che il modello non usa.
_SAFE_DEFAULT_PROVIDERS = {"openrouter", "google", "deepseek"}


def clamp_temperature(value: Optional[float]) -> Optional[float]:
    if value is None:
        return None
    return round(min(TEMPERATURE_MAX, max(TEMPERATURE_MIN, float(value))), 2)


def recommended_temperature(job: str, model: Optional[str] = None) -> Optional[float]:
    """Valore che RT usa quando la fase non ne ha uno; None = predefinito del modello."""
    value = PHASE_TEMPERATURE_DEFAULTS.get((job or "").lower().strip())
    if value is None:
        return None
    if model and _VENDOR_DEFAULT.search(model.lower().strip()):
        return None
    return value


def model_supports_temperature(provider: Optional[str], model: Optional[str]) -> Optional[bool]:
    """False se il listino OpenRouter dice che il modello non la usa; None se non si sa."""
    if (provider or "").lower().strip() != "openrouter" or not model:
        return None
    from rt.llm.pricing import openrouter_supports_temperature
    return openrouter_supports_temperature(model)


def effective_temperature(job: str, provider: Optional[str], model: Optional[str],
                          configured: Optional[float]) -> Optional[float]:
    """Temperatura da mandare nella richiesta, o None per non mandarla."""
    prov = (provider or "").lower().strip()
    if model_supports_temperature(prov, model) is False:
        return None
    if configured is not None:
        return clamp_temperature(configured)
    if prov not in _SAFE_DEFAULT_PROVIDERS:
        return None
    return recommended_temperature(job, model)
