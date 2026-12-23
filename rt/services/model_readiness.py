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
from typing import Any, Dict, List, Optional, Sequence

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


class ModelNotConfigured(Conflict):
    """Manca la configurazione IA per l'azione richiesta (409 model_not_configured)."""

    def __init__(self, message: str, *, phase: Optional[str] = None):
        super().__init__("model_not_configured", message, details={
            "phase": phase,
            "path": "/impostazioni/configurazione",
        })


_JOB_ROUTE_MESSAGES: Dict[str, tuple[str, str]] = {
    "recall_generate": ("recall", "Per generare nuove domande serve un servizio di IA."),
    "recall_batch": ("recall", "Per generare nuove domande serve un servizio di IA."),
    "recall_refill": ("recall", "Per generare nuove domande serve un servizio di IA."),
    "recall_regenerate": ("recall", "Per generare nuove domande serve un servizio di IA."),
    "recall_vasta_split": ("recall", "Per aggiornare le domande vaste serve un servizio di IA."),
    "recall_evaluate": ("recall", "Per valutare le risposte aperte serve un servizio di IA."),
    "recall_comment": ("recall", "Per rigenerare il commento serve un servizio di IA."),
    "recall_rules_update": ("recall", "Per aggiornare le regole delle domande serve un servizio di IA."),
    "review_unit": ("review", "Per verificare la lezione serve un servizio di IA."),
    "review_part": ("review", "Per verificare questa parte serve un servizio di IA."),
    "study_note": ("review", "Per questa azione di studio serve un servizio di IA."),
    "rewrite_unit": ("rewrite", "Per rielaborare l'unità serve un servizio di IA."),
    "outline_revision": ("outline", "Per modificare la scaletta serve un servizio di IA."),
    "enrichment_analyze": ("enrichment_writer", "Per creare idee di arricchimento serve un servizio di IA."),
    "enrichment_generate": ("enrichment_visualizer", "Per generare questo arricchimento serve un servizio di IA."),
    "describe_images": ("image_description", "Per descrivere le immagini serve un servizio di IA."),
    "study_chat": ("study_chat", "Per usare la chat di studio serve un servizio di IA."),
}


def _is_mock_payload(payload: Optional[Dict[str, Any]]) -> bool:
    import os
    if os.environ.get("RT_API_MOCK", "").strip().lower() in {"1", "true", "yes"}:
        return True
    if not payload:
        return False
    if payload.get("mock") or payload.get("force_mock"):
        return True
    opts = payload.get("options")
    return isinstance(opts, dict) and bool(opts.get("mock"))


def check_job_model_configured(job_type: str, payload: Optional[Dict[str, Any]] = None) -> None:
    """Verifica che la route IA richiesta da un job sia configurata prima di accodarlo."""
    if _is_mock_payload(payload):
        return
    from rt.core.config import load_config
    cfg = load_config()
    if getattr(cfg, "mock_llm", False):
        return

    target_job: Optional[str] = None
    message: Optional[str] = None
    if job_type == "run_phase":
        phase = str((payload or {}).get("phase") or "")
        phase_msgs = {
            "outline": "Per generare la scaletta serve un servizio di IA.",
            "rewrite": "Per rielaborare la lezione serve un servizio di IA.",
            "review": "Per verificare la lezione serve un servizio di IA.",
        }
        if phase in phase_msgs:
            target_job, message = phase, phase_msgs[phase]
    elif job_type == "add_images":
        if not (payload or {}).get("pages_only"):
            target_job = "image_unit_judge"
            message = "Per collocare o cercare le immagini serve un servizio di IA."
    elif job_type in _JOB_ROUTE_MESSAGES:
        target_job, message = _JOB_ROUTE_MESSAGES[job_type]

    if not target_job or not message:
        _check_classifier(cfg, job_type)
        return

    routes = _job_routes(cfg, target_job)
    if not routes and target_job == "study_chat":
        routes = _job_routes(cfg, "review")
    if not routes:
        raise ModelNotConfigured(message, phase=target_job)
    _check_classifier(cfg, job_type)


_CLASSIFIER_JOBS = {"enrichment_analyze": "enrichment", "unit_relevance": "relevance"}


def _check_classifier(cfg, job_type: str) -> None:
    """Le azioni manuali che chiedono il modello decisionale: 409 chiaro invece di un job che fallisce."""
    if job_type in _CLASSIFIER_JOBS:
        from rt.core.config import classifier_job
        from rt.llm.jev_client import ensure_classifier_job
        ensure_classifier_job(classifier_job(cfg, _CLASSIFIER_JOBS[job_type]))
