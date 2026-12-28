"""Previsioni dello Studio: prima di leggere un'unità lo studente scrive (o dice) cosa si
aspetta che tratti; RT la confronta con il testo e salva tre punteggi da 0 a 100.

- copertura: quanto del contenuto dell'unità la previsione aveva anticipato;
- correttezza: quanto di ciò che lo studente ha scritto è giusto secondo il testo;
- attinenza: quanto la previsione resta sul tema dell'unità.

Il modello decisionale (job recall_coverage, come per i punti delle domande vaste) risponde a
tre domande a cinque livelli: il punteggio è la media dei livelli pesata con le probabilità.
Se manca o non risponde, valuta il modello normale dei ripassi. Si tiene solo l'ultima
previsione di ogni unità, in _state/study_predictions.json.
"""
from __future__ import annotations

import json
import logging
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from pydantic import BaseModel, Field

from rt.core.filelock import file_lock
from rt.core.lesson_paths import lesson_path

_LOG = logging.getLogger(__name__)
FILENAME = "study_predictions.json"
MAX_TEXT = 6000
SCORES = ("copertura", "correttezza", "attinenza")
LEVELS = {"nulla": 0, "poco": 25, "meta": 50, "molto": 75, "tutto": 100}

DECISION_INSTRUCTIONS = (
    "Lo stato contiene il TITOLO e il TESTO di un'unità di una lezione universitaria e ciò che ha scritto uno studente: "
    "una PREVISIONE fatta prima di leggerla, conoscendo solo il titolo, oppure un RACCONTO A MEMORIA fatto dopo averla letta. "
    "Valuta lo scritto dello studente (chiamato qui PREVISIONE anche se è un racconto) rispetto al testo. "
    "Non premiare la lunghezza: conta il contenuto."
)
QUESTIONS = {
    "copertura": "Quanta parte dei contenuti principali del TESTO compare nella PREVISIONE?",
    "correttezza": "Quanto di ciò che afferma la PREVISIONE è corretto secondo il TESTO (o comunque vero)? "
                   "Le affermazioni che il testo non tratta ma sono vere non sono errori.",
    "attinenza": "Quanto la PREVISIONE resta sul tema dell'unità, senza divagare su argomenti di altre unità?",
}

LLM_SYSTEM_PROMPT = """Sei un tutor che aiuta uno studente a studiare in modo attivo.
Prima di leggere un'unità di una lezione lo studente, conoscendo solo il titolo, ha scritto cosa si aspetta che tratti (PREVISIONE);
oppure, dopo averla letta, l'ha raccontata a memoria (RACCONTO A MEMORIA). In entrambi i casi la chiamiamo previsione.
Ricevi il titolo, il testo dell'unità e la previsione. Dai tre punteggi interi da 0 a 100:
- copertura: quanta parte dei contenuti principali del testo la previsione aveva anticipato;
- correttezza: quanto di ciò che la previsione afferma è giusto secondo il testo (le affermazioni vere che il testo non tratta non sono errori);
- attinenza: quanto la previsione resta sul tema dell'unità.
Non premiare la lunghezza: conta il contenuto. Una previsione vuota o fuori tema ha copertura e attinenza basse."""


class PredictionScores(BaseModel):
    copertura: int = Field(ge=0, le=100)
    correttezza: int = Field(ge=0, le=100)
    attinenza: int = Field(ge=0, le=100)


def _path(lesson_dir: str) -> str:
    return lesson_path(lesson_dir, FILENAME)


def _lock(lesson_dir: str):
    return file_lock(_path(lesson_dir) + ".lock")


# units: previsioni prima di leggere; recalls: racconto a fine unità («Ora dillo tu»), facoltativo.
KINDS = {"previsione": "units", "richiamo": "recalls"}


def _load_all(lesson_dir: str) -> Dict[str, Dict[str, Dict[str, Any]]]:
    try:
        with open(_path(lesson_dir), encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    data = data if isinstance(data, dict) else {}
    out = {}
    for key in KINDS.values():
        rows = data.get(key)
        out[key] = {k: v for k, v in (rows or {}).items() if isinstance(v, dict)} if isinstance(rows, dict) else {}
    return out


def load_predictions(lesson_dir: str, kind: str = "previsione") -> Dict[str, Dict[str, Any]]:
    return _load_all(lesson_dir)[KINDS[kind]]


def _save(lesson_dir: str, data: Dict[str, Dict[str, Dict[str, Any]]]) -> None:
    path = _path(lesson_dir)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": 1, **data}, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def _unit(lesson_dir: str, unit_id: str):
    from rt.pipeline.document_edits import load_document_edits, unit_title
    from rt.pipeline.ledger import load_resolved_draft
    for u in load_resolved_draft(lesson_dir).units:
        if u.unit_id == unit_id:
            return unit_title(load_document_edits(lesson_dir), u.unit_id, u.title), u.content or ""
    raise KeyError(unit_id)


def _clean_text(text: str) -> str:
    # Le immagini del testo non servono al confronto.
    return re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text).strip()


def _mock_scores(text: str, prediction: str) -> Dict[str, int]:
    words = lambda s: {w for w in re.findall(r"[^\W\d_]{4,}", s.casefold())}
    unit, guess = words(text), words(prediction)
    if not unit or not guess:
        return {"copertura": 0, "correttezza": 0, "attinenza": 0}
    shared = unit & guess
    return {"copertura": round(100 * min(1.0, len(shared) / max(8, len(unit) // 6))),
            "correttezza": round(100 * len(shared) / len(guess)),
            "attinenza": round(100 * min(1.0, 2 * len(shared) / len(guess)))}


def _label(kind: str) -> str:
    return "RACCONTO A MEMORIA" if kind == "richiamo" else "PREVISIONE"


def _decision_scores(title: str, text: str, prediction: str, lesson_dir: str, unit_id: str, kind: str = "previsione") -> Optional[Dict[str, int]]:
    from rt.core.config import classifier_job, load_config
    from rt.llm import jev_client
    from rt.llm.cancel import RunCancelled
    from rt.services.prompt_settings import prompt_text

    job = classifier_job(load_config(), "recall_coverage")
    if job.mode == "off" or not jev_client.classifier_job_available(job)[0]:
        return None
    instructions = prompt_text("decision_study_prediction")
    criteria = {"nulla": "Per niente", "poco": "Poco", "meta": "Circa metà", "molto": "Molto", "tutto": "Del tutto o quasi"}
    questions = {name: jev_client.JevChoiceQuestion(instructions=f"{instructions}\n\n{q}", criteria=criteria)
                 for name, q in QUESTIONS.items()}
    state = f"TITOLO:\n{title}\n\nTESTO:\n{text}\n\n{_label(kind)}:\n{prediction}"
    try:
        resp = jev_client.call_jev(state, questions, job_name="study_prediction", unit_id=unit_id, lesson_dir=lesson_dir,
                                   model=job.model, credential=job.credential, base_url=job.base_url,
                                   timeout_seconds=job.timeout_seconds)
        scores = {}
        for name in SCORES:
            ans = resp.answers.get(name)
            if ans is None or ans.type != "choice":
                raise ValueError(f"risposta mancante per {name}")
            probs = {k: v for k, v in ans.probabilities.items() if k in LEVELS}
            total = sum(probs.values())
            scores[name] = round(sum(LEVELS[k] * v for k, v in probs.items()) / total) if total > 0 else LEVELS.get(ans.choice, 0)
        return scores
    except RunCancelled:
        raise
    except Exception as exc:  # fail-open: ripiego sul modello normale
        _LOG.warning("Modello decisionale per la previsione non disponibile (%s), uso il modello dei ripassi", exc)
        return None


def _llm_scores(title: str, text: str, prediction: str, lesson_dir: str, unit_id: str, kind: str = "previsione") -> Dict[str, int]:
    from rt.llm.client import LLMClient
    from rt.services.prompt_settings import effective_system
    prompt = f"TITOLO DELL'UNITÀ:\n{title}\n\nTESTO DELL'UNITÀ:\n{text}\n\n{_label(kind)} DELLO STUDENTE:\n{prediction}"
    res = LLMClient(force_mock=False, interactive=True).call_structured(
        prompt=prompt, system_prompt=effective_system("study_prediction_llm"), response_model=PredictionScores,
        job_name="study_prediction", unit_id=unit_id, lesson_dir=lesson_dir)
    return res.model_dump()


def save_prediction(lesson_dir: str, unit_id: str, prediction: str, is_voice: bool = False,
                  force_mock: bool = False, kind: str = "previsione") -> Dict[str, Any]:
    """Valuta la previsione e la salva al posto della precedente. KeyError se l'unità non c'è."""
    from rt.core.config import load_config
    if kind not in KINDS:
        raise ValueError("Tipo non valido.")
    prediction = (prediction or "").strip()[:MAX_TEXT]
    if not prediction:
        raise ValueError("La previsione è vuota.")
    title, raw = _unit(lesson_dir, unit_id)
    text = _clean_text(raw)
    # RT_API_MOCK=1 (server dei test end-to-end): nessuna chiamata a un modello vero.
    api_mock = os.environ.get("RT_API_MOCK", "").strip().lower() in {"1", "true", "yes"}
    if force_mock or api_mock or load_config().mock_llm:
        scores, source = _mock_scores(text, prediction), "mock"
    else:
        scores = _decision_scores(title, text, prediction, lesson_dir, unit_id, kind)
        source = "decision"
        if scores is None:
            scores, source = _llm_scores(title, text, prediction, lesson_dir, unit_id, kind), "llm"
    record = {"text": prediction, "is_voice": bool(is_voice), "scores": scores, "source": source,
              "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    with _lock(lesson_dir):
        data = _load_all(lesson_dir)
        data[KINDS[kind]][unit_id] = record
        _save(lesson_dir, data)
    return {"unit_id": unit_id, **record}


def forget_prediction(lesson_dir: str, unit_id: str) -> bool:
    """«Dimentica la previsione»: l'unità torna senza previsione. False se non ce n'era una."""
    with _lock(lesson_dir):
        data = _load_all(lesson_dir)
        if data["units"].pop(unit_id, None) is None:
            return False
        _save(lesson_dir, data)
    return True

