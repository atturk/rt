"""
rt.services.model_readiness
Cosa manca (modello o chiave) alle fasi che scrivono la lezione: scaletta, rielaborazione,
verifica. La pipeline lo controlla dopo la trascrizione e la lettura dei materiali, che non
usano modelli: così quella parte di lavoro si fa comunque, e la lezione si ferma prima della
prima chiamata a un modello con un messaggio che dice cosa configurare.

Il controllo segue le stesse regole di LLMClient.call: una route serve se ha provider e
modello, e la sua credenziale ha una chiave (tranne il provider 'mock').
"""
from dataclasses import dataclass, field
from typing import List, Optional, Sequence

from rt.services.errors import Conflict

LESSON_JOBS = (
    ("outline", "la scaletta"),
    ("rewrite", "la rielaborazione"),
    ("review", "la verifica"),
)

PROVIDER_LABELS = {
    "openrouter": "OpenRouter",
    "google": "Google AI Studio",
    "deepseek": "DeepSeek",
    "openai_compatible": "il server compatibile OpenAI",
}


@dataclass
class MissingSetup:
    """Fasi senza modello e provider senza chiave (etichette per l'utente)."""
    models: List[str] = field(default_factory=list)
    keys: List[str] = field(default_factory=list)

    def __bool__(self) -> bool:
        return bool(self.models or self.keys)


def _job_routes(cfg, job: str) -> list:
    job_cfg = cfg.jobs.get(job) or cfg.llm.get(job) or cfg.jobs.get("default") or cfg.llm.get("default")
    if job_cfg is None:
        return []
    routes = list(job_cfg.effective_routes)
    auth = getattr(job_cfg.fallback, "auth", None)
    if auth is not None:
        routes.append(auth)
    return [r for r in routes if r is not None and r.is_configured and r.provider]


def _has_key(route) -> bool:
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    provider = route.provider.lower().strip()
    if provider == "mock":
        return True
    ref = route.credential or GLOBAL_CREDENTIALS.get_default_credential_for_provider(provider) or provider
    return bool(GLOBAL_CREDENTIALS.get_api_key(ref))


def missing_lesson_setup(with_review: bool = False, jobs: Optional[Sequence[str]] = None) -> MissingSetup:
    """Modelli e chiavi che mancano per scrivere la lezione. Vuoto con il mock dei modelli."""
    from rt.core.config import load_config
    cfg = load_config()
    missing = MissingSetup()
    if getattr(cfg, "mock_llm", False):
        return missing
    wanted = list(jobs) if jobs is not None else ["outline", "rewrite"] + (["review"] if with_review else [])
    for job, label in LESSON_JOBS:
        if job not in wanted:
            continue
        routes = _job_routes(cfg, job)
        if not routes:
            missing.models.append(label)
            continue
        if not any(_has_key(r) for r in routes):
            name = PROVIDER_LABELS.get(routes[0].provider.lower().strip(), routes[0].provider)
            if name not in missing.keys:
                missing.keys.append(name)
    return missing


def _join(items: Sequence[str]) -> str:
    items = list(items)
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " e " + items[-1]


class LessonSetupIncomplete(Conflict):
    """La lezione si ferma prima dei modelli: la parte senza modelli è fatta, manca la configurazione."""

    def __init__(self, missing: MissingSetup, done: str):
        parts = []
        if missing.keys:
            parts.append("la chiave API di " + _join(missing.keys))
        if missing.models:
            parts.append("il modello per " + _join(missing.models))
        message = (
            f"{done} Per scrivere la lezione manca {_join(parts)}: completa la configurazione "
            "in Impostazioni › Modelli, poi premi Riprova."
        )
        if done:
            message += " RT riparte da qui, senza rifare questa parte."
        super().__init__("missing_model", message.strip(), details={
            "phase": "outline",
            "path": "/impostazioni/modelli",
            "missing_models": list(missing.models),
            "missing_keys": list(missing.keys),
        })
