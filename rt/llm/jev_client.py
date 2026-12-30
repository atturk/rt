"""
rt.llm.jev_client
Client dedicato per Jev (typesafe.ai), un modello "System One" di decisione strutturata.

API fondamentalmente diversa dalle chat-completions: prende uno stato testuale libero
("state") e un dizionario di domande tipizzate (choice/score/noul), e restituisce SOLO
decisioni strutturate con confidenza — mai testo libero generato. Per questo non passa
da BaseLLMProvider/LLMClient.call_structured (pensati per messages/streaming/JSON-schema
di una chat-completions), ma riusa comunque l'infrastruttura di credenziali, costo e
telemetria già esistente nel progetto.

Endpoint verificato empiricamente con una chiamata reale (script in scratch/jev_spike.py,
usa-e-getta, non fa parte del codice di produzione): POST
https://openrouter.ai/api/alpha/decisions con la stessa credenziale "openrouter" già
configurata in RT — nessuna chiave TypeSafe nativa separata è necessaria. L'endpoint
esatto è emerso dal messaggio d'errore restituito da OpenRouter tentando di chiamare
Jev come un modello di chat-completions normale ("...cannot be used with the
chat/completions endpoint. Use the /api/alpha/decisions endpoint instead.").
"""

import datetime
import math
import re
import time
from typing import Any, Dict, List, Literal, Optional, Tuple, Union

import requests
from pydantic import BaseModel, Field, field_validator

from rt.llm.credentials import GLOBAL_CREDENTIALS
from rt.llm.pricing import calculate_cost
from rt.llm.telemetry import LLMTelemetryRecord, current_telemetry

DEFAULT_JEV_BASE_URL = "https://openrouter.ai/api/alpha/decisions"
DEFAULT_JEV_MODEL = "typesafe/jev-1.13"
DEFAULT_JEV_CREDENTIAL = "openrouter"


class JevChoiceQuestion(BaseModel):
    type: Literal["choice"] = "choice"
    instructions: str
    criteria: Dict[str, str]


class JevScoreQuestion(BaseModel):
    type: Literal["score"] = "score"
    instructions: str
    criteria: List[str]


class JevNoulQuestion(BaseModel):
    type: Literal["noul"] = "noul"
    instructions: str


JevQuestion = Union[JevChoiceQuestion, JevScoreQuestion, JevNoulQuestion]


def _check_probabilities(values: Dict[str, float]) -> Dict[str, float]:
    if any(not math.isfinite(value) or not 0 <= value <= 1 for value in values.values()):
        raise ValueError("Probabilità non valida")
    return values


class JevChoiceAnswer(BaseModel):
    type: Literal["choice"] = "choice"
    choice: str
    probabilities: Dict[str, float] = Field(default_factory=dict)
    confidence: float = Field(ge=0, le=1, allow_inf_nan=False)

    @field_validator("probabilities")
    @classmethod
    def validate_probabilities(cls, values: Dict[str, float]) -> Dict[str, float]:
        return _check_probabilities(values)


class JevScoreAnswer(BaseModel):
    type: Literal["score"] = "score"
    score: float = Field(allow_inf_nan=False)
    probabilities: Dict[str, float] = Field(default_factory=dict)
    legend: Dict[str, str] = Field(default_factory=dict)
    confidence: float = Field(ge=0, le=1, allow_inf_nan=False)

    @field_validator("probabilities")
    @classmethod
    def validate_probabilities(cls, values: Dict[str, float]) -> Dict[str, float]:
        return _check_probabilities(values)


class JevNoulAnswer(BaseModel):
    type: Literal["noul"] = "noul"
    noul: float = Field(ge=0, le=1, allow_inf_nan=False)


JevAnswer = Union[JevChoiceAnswer, JevScoreAnswer, JevNoulAnswer]


class JevResponse(BaseModel):
    model: str
    answers: Dict[str, JevAnswer]
    usage: Dict[str, float] = Field(default_factory=dict)
    # Risposta JSON così come restituita dall'endpoint (mostrata nel playground).
    raw: Optional[Dict[str, Any]] = Field(default=None, exclude=True)


class JevError(Exception):
    """Sollevata per qualunque fallimento della chiamata Jev (rete, auth, formato risposta)."""

    def __init__(self, message: str, http_status: Optional[int] = None, refused: bool = False):
        super().__init__(message)
        self.http_status = http_status
        self.refused = refused


def _parse_answer(name: str, raw: Dict) -> JevAnswer:
    a_type = raw.get("type")
    if a_type == "choice":
        return JevChoiceAnswer.model_validate(raw)
    if a_type == "score":
        return JevScoreAnswer.model_validate(raw)
    if a_type == "noul":
        return JevNoulAnswer.model_validate(raw)
    if a_type == "refusal":
        # Un LLM adattato (modelli «-decisions» di OpenRouter) può rifiutarsi di rispondere.
        raise JevError(f"Il modello decisionale non ha voluto rispondere alla domanda '{name}'.", refused=True)
    raise JevError(f"Tipo di risposta del classificatore sconosciuto per la domanda '{name}': {a_type!r}")


def _strip_images(text: str) -> str:
    """Un errore che riporta la richiesta non deve finire nei log col base64 delle immagini."""
    return re.sub(r"data:image/[a-z+.-]+;base64,[A-Za-z0-9+/=]+", "data:image/…", text)


def classifier_job_ready(job) -> Tuple[bool, Optional[str]]:
    """True se il job del classificatore ha modalità attiva, modello e chiave API utilizzabile."""
    if getattr(job, "mode", "off") == "off":
        return False, "classificatore disattivato"
    if not (getattr(job, "model", "") or "").strip():
        return False, "modello del classificatore non configurato"
    credential = (getattr(job, "credential", "") or "").strip()
    if not credential or not GLOBAL_CREDENTIALS.get_api_key(credential):
        return False, f"credenziale '{credential}' non configurata o chiave API mancante"
    return True, None


def call_jev(
    state: Union[str, List[Union[str, Dict[str, Any]]]],
    questions: Dict[str, JevQuestion],
    *,
    job_name: str,
    unit_id: Optional[str] = None,
    lesson_dir: Optional[str] = None,
    model: str = DEFAULT_JEV_MODEL,
    credential: str = DEFAULT_JEV_CREDENTIAL,
    base_url: Optional[str] = DEFAULT_JEV_BASE_URL,
    timeout_seconds: float = 15.0,
) -> JevResponse:
    """
    Esegue una chiamata a Jev (System One di typesafe.ai) via l'endpoint decisions di
    OpenRouter. Registra costo e telemetria come ogni altra chiamata LLM del progetto
    (compare in 'rt cost' e in llm_debug.log), ma non passa da LLMClient.call_structured.
    Solleva JevError con fallimento di rete, autenticazione o formato risposta.
    state può essere una lista di testi e parti image_url (rt.llm.decision_images.image_part).
    """
    from rt.llm.client import _append_debug_log  # import locale: evita un ciclo di import con rt.llm.client
    from rt.llm.spend_limit import current_spend_limit, estimate_request

    base_url = (base_url or DEFAULT_JEV_BASE_URL).strip()
    api_key = GLOBAL_CREDENTIALS.get_api_key(credential)
    if not api_key:
        raise JevError(f"Credenziale '{credential}' non configurata o chiave API mancante per il classificatore.")

    payload = {
        "state": state,
        "model": model,
        "questions": {name: q.model_dump(exclude_none=True) for name, q in questions.items()},
    }
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    images = sum(1 for part in state if isinstance(part, dict)) if isinstance(state, list) else 0
    if images:
        # Con immagini Jev lavora in long context: serve più tempo.
        timeout_seconds = max(timeout_seconds, 60.0)

    spend_limit = current_spend_limit(lesson_dir)
    if spend_limit is not None:
        quote = estimate_request("openrouter", model, payload, spend_limit.pricing,
                                 output_tokens=256 * len(questions), has_images=bool(images))
        spend_limit.reserve(lesson_dir, quote)

    t_start = time.time()
    http_status: Optional[int] = None
    error_message: Optional[str] = None
    resp_json: Optional[Dict] = None
    try:
        resp = requests.post(base_url, headers=headers, json=payload, timeout=timeout_seconds)
        http_status = resp.status_code
        resp_json = resp.json()
        if resp.status_code != 200:
            error_message = _strip_images(GLOBAL_CREDENTIALS.sanitize_secrets(str(resp_json)))
            raise JevError(f"Il classificatore ha risposto con status {resp.status_code}: {error_message}", http_status=resp.status_code)
    except (requests.RequestException, ValueError) as e:
        error_message = _strip_images(GLOBAL_CREDENTIALS.sanitize_secrets(str(e)))
        raise JevError(f"Errore chiamando il classificatore: {error_message}") from e
    finally:
        elapsed = time.time() - t_start
        usage = resp_json.get("usage", {}) if isinstance(resp_json, dict) else {}
        usage = usage if isinstance(usage, dict) else {}
        in_tok = usage.get("input_tokens")
        out_tok = usage.get("output_tokens")
        reported_cost = usage.get("cost") if isinstance(usage.get("cost"), (int, float)) else None
        cost_est = reported_cost
        try:
            if cost_est is None:
                cost_est = calculate_cost(
                    provider="openrouter", model=model, input_tokens=in_tok, output_tokens=out_tok,
                    custom_pricing=spend_limit.pricing if spend_limit is not None else None,
                )
        finally:
            if spend_limit is not None:
                spend_limit.settle(quote, cost_est)

        record = LLMTelemetryRecord(
            request_id=f"jev_{int(t_start * 1000)}",
            job=job_name,
            unit_id=unit_id,
            provider="typesafe",
            model=model,
            elapsed_seconds=round(elapsed, 4),
            latency_ms=round(elapsed * 1000.0, 2),
            input_tokens=in_tok,
            output_tokens=out_tok,
            status="success" if http_status == 200 and error_message is None else "error",
            http_status=http_status,
            error_message=error_message,
            estimated_cost=cost_est,
            streaming=False,
        )
        current_telemetry().add(record)

        if lesson_dir:
            _append_debug_log(lesson_dir, {
                "timestamp": datetime.datetime.now().isoformat(),
                "job": job_name,
                "unit_id": unit_id,
                "provider": "typesafe",
                "model": model,
                "status": record.status,
                "elapsed_seconds": record.elapsed_seconds,
                "input_tokens": in_tok,
                "output_tokens": out_tok,
                "estimated_cost": cost_est,
                "error_message": error_message,
                **({"images": images} if images else {}),
                "jev_answers": resp_json.get("answers") if isinstance(resp_json, dict) else None,
            })

    if not isinstance(resp_json, dict) or not isinstance(resp_json.get("answers"), dict):
        raise JevError("Risposta del modello decisionale incompleta.")
    try:
        answers = {name: _parse_answer(name, raw) for name, raw in resp_json["answers"].items()}
    except JevError:
        raise
    except (ValueError, TypeError, AttributeError) as e:  # ValidationError è un ValueError
        raise JevError(f"Risposta del modello decisionale non valida: {e}") from e
    for name, question in questions.items():
        answer = answers.get(name)
        if answer is None or answer.type != question.type:
            raise JevError(f"Risposta mancante o di tipo errato per '{name}'.")
        if isinstance(question, JevChoiceQuestion) and (
            answer.choice not in question.criteria or
            (answer.probabilities and set(answer.probabilities) != set(question.criteria))
        ):
            raise JevError(f"Scelta o probabilità non valide per '{name}'.")
    # Solo i numeri: l'endpoint ora aggiunge anche dettagli annidati (es. cost_details).
    raw_usage = resp_json.get("usage")
    usage = {k: float(v) for k, v in raw_usage.items()
             if isinstance(v, (int, float)) and not isinstance(v, bool)} if isinstance(raw_usage, dict) else {}
    return JevResponse(model=resp_json.get("model", model), answers=answers, usage=usage,
                       raw=resp_json)


_ORIG_CALL_JEV = call_jev

DECISION_MODEL_MISSING = ("Manca il modello decisionale: sceglilo in Impostazioni › Avanzate › Modelli decisionali "
                          "(serve una connessione OpenRouter).")


def ensure_classifier_job(job) -> None:
    """Conflict leggibile se un'azione manuale chiede un job del classificatore che non può partire."""
    ready, _reason = classifier_job_available(job)
    if not ready and getattr(job, "mode", "off") != "off":
        from rt.services.errors import Conflict
        raise Conflict("decision_model_missing", DECISION_MODEL_MISSING)


def classifier_job_available(job) -> Tuple[bool, Optional[str]]:
    """Come classifier_job_ready, ma lascia passare i test che mockano call_jev o decision."""
    from rt.services import enrichment_service
    if call_jev is not _ORIG_CALL_JEV or enrichment_service.decision is not enrichment_service._ORIG_DECISION:
        return True, None
    return classifier_job_ready(job)
