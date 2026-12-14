"""Conversione in background delle domande vaste esistenti prive di punti."""
import json
import logging
import re
from typing import Dict, List, Optional

from pydantic import BaseModel, Field

from rt.core.config import load_config
from rt.core.encoding import repair_llm_text
from rt.core.models import (
    RecallQuestion,
    RecallQuestionStatus,
    RecallQuestionType,
    validate_vasta_punti,
)
from rt.llm.cancel import RunCancelled, raise_if_cancelled
from rt.llm.client import LLMClient
from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank
from rt.pipeline.recall_checks import (
    MAX_QUESTION_CHARS,
    MIN_QUESTION_CHARS,
    keywords,
    outline_leak,
)
from rt.storage import fs

_LOG = logging.getLogger(__name__)
BATCH_SIZE = 10

_SPLIT_SYSTEM_PROMPT = """Sei un docente universitario. Devi separare vecchie domande vaste d'esame che contengono già la scaletta dentro il testo della domanda.
Per ogni domanda ricevi: id, question_text originale e scaletta salvata.
Restituisci {"items": [{"id": "...", "question_text": "...", "punti": ["...", ...]}]} con le seguenti regole:
1. "question_text" deve essere un prefisso semantico dell'originale: conserva SOLO la domanda d'esame iniziale e togli elenchi, sotto-argomenti, «con particolare riferimento a…», «analizzando…», «approfondendo…», «in particolare…», parentesi esplicative e due punti seguiti da elenco. Non cambiare l'argomento della domanda.
2. "punti" deve contenere 3-7 brevi NOMI DI ARGOMENTI da toccare (2-90 caratteri ciascuno, in ordine logico, senza duplicati), ricavati dalla parte tolta dalla domanda e dalla scaletta salvata. Non inventare argomenti nuovi e non scrivere risposte o frasi complete."""


class VastaSplitItem(BaseModel):
    id: str
    question_text: str = Field(min_length=1)
    punti: List[str]


class VastaSplitResult(BaseModel):
    items: List[VastaSplitItem]


def _in_progress(bank, question: RecallQuestion) -> bool:
    """Una vasta già posta con una risposta (es. in attesa dell'approfondimento) resta col flusso vecchio."""
    from rt.pipeline.recall import current_answers
    return question.status == RecallQuestionStatus.ASKED and any(
        a.answer_text.strip() for a in current_answers(bank, question))


def _candidates(bank) -> List[RecallQuestion]:
    return [
        q
        for q in bank.questions
        if q.type == RecallQuestionType.VASTA
        and q.punti is None
        and not q.vasta_split_failed
        and q.status in (RecallQuestionStatus.PENDING, RecallQuestionStatus.ASKED)
        and not _in_progress(bank, q)
    ]


def needs_vasta_split(lesson_dir: str) -> bool:
    return bool(_candidates(load_recall_bank(lesson_dir)))


def maybe_enqueue_vasta_split(
    lesson_dir: str,
    *,
    force_mock: bool = False,
    actor: str = "system",
) -> Optional[str]:
    """Accoda al massimo un job recall_vasta_split attivo per lezione se ci sono vaste da convertire."""
    import os
    from rt.db.engine import DatabaseUnavailable
    from rt.services.errors import ServiceError
    from rt.services.jobs import ACTIVE_STATES, get_job_queue
    from rt.services.model_readiness import check_job_model_configured

    if not needs_vasta_split(lesson_dir):
        return None
    if fs.isfile(f"{lesson_dir}/info.yaml"):
        import yaml
        from rt.db.sync import is_sample_info
        try:
            with fs.open(f"{lesson_dir}/info.yaml", "r", encoding="utf-8") as stream:
                if is_sample_info(yaml.safe_load(stream) or {}):
                    return None
        except Exception:
            pass
    try:
        queue = get_job_queue()
    except (DatabaseUnavailable, RuntimeError):
        return None
    existing = queue.list(state=list(ACTIVE_STATES), lesson_id=lesson_dir, job_type="recall_vasta_split")
    if existing:
        return None
    mock = bool(force_mock or load_config().mock_llm or os.environ.get("RT_API_MOCK") == "1")
    payload = {"mock": mock}
    try:
        check_job_model_configured("recall_vasta_split", payload)
    except ServiceError as exc:
        if exc.code == "model_not_configured":
            return None
        raise
    return queue.enqueue("recall_vasta_split", lesson_dir, payload, created_by=actor)


def maybe_enqueue_vasta_split_for_subject(
    materia: str,
    *,
    force_mock: bool = False,
    actor: str = "system",
) -> None:
    """Accoda recall_vasta_split per le lezioni pronte della materia (o giorno/selezione) che lo richiedono."""
    from rt.services.recall_subject import _ready, subject_lessons
    try:
        lessons = subject_lessons(materia)
    except Exception:
        return
    for s in lessons:
        if _ready(s):
            maybe_enqueue_vasta_split(s["path"], force_mock=force_mock, actor=actor)


_MOCK_SPLIT_RE = re.compile(
    r"\s+(?:con\s+particolare\s+riferimento(?:\s+a)?|analizzando|approfondendo|in\s+particolare|con)\b|,",
    re.I,
)
_ITEM_SPLIT_RE = re.compile(r"\s*(?:,|;|\be\b|\n|\d+[).])\s*", re.I)


def _mock_split_vasta(question: RecallQuestion) -> tuple[str, List[str]]:
    orig = question.question_text.strip()
    match = _MOCK_SPLIT_RE.search(orig)
    if match and match.start() >= MIN_QUESTION_CHARS:
        head = orig[: match.start()].strip().rstrip(",;:")
        tail = orig[match.end() :].strip()
        suffix = "?" if orig.endswith("?") and not head.endswith("?") else "."
        new_q = head if head.endswith((".", "?", "!")) else f"{head}{suffix}"
    else:
        new_q = orig
        tail = ""

    raw_parts: List[str] = []
    if tail:
        raw_parts.extend(_ITEM_SPLIT_RE.split(tail.rstrip(".?!")))
    if question.pregenerated_material:
        raw_parts.extend(_ITEM_SPLIT_RE.split(question.pregenerated_material))

    punti: List[str] = []
    seen = set()
    for part in raw_parts:
        clean = re.sub(r"^(?:il\s+ruolo\s+d[ei]l?(?:la|lo|l')?\s+|l['’]|la\s+|il\s+|i\s+|gli\s+|le\s+)", "", part.strip(), flags=re.I)
        clean = clean.strip(" .:;,-")
        if len(clean) > 90:
            clean = clean[:90].rstrip()
        if 2 <= len(clean) <= 90 and clean.casefold() not in seen:
            seen.add(clean.casefold())
            punti.append(clean[0].upper() + clean[1:] if clean else clean)
        if len(punti) >= 7:
            break

    fallbacks = ["Aspetti fondamentali", "Meccanismi coinvolti", "Relazioni e conseguenze"]
    for fb in fallbacks:
        if len(punti) >= 3:
            break
        if fb.casefold() not in seen:
            seen.add(fb.casefold())
            punti.append(fb)
    return new_q, punti[:7]


def _validate_split_item(original: RecallQuestion, new_text: str, raw_punti: List[str]) -> tuple[str, List[str]]:
    cleaned_text = repair_llm_text(new_text).strip()
    if not (MIN_QUESTION_CHARS <= len(cleaned_text) <= MAX_QUESTION_CHARS):
        raise ValueError("Lunghezza domanda non valida")
    if outline_leak(cleaned_text):
        raise ValueError("La domanda contiene ancora la scaletta")
    orig_kw = keywords(original.question_text)
    new_kw = keywords(cleaned_text)
    if len(orig_kw) >= 2 and new_kw and not (orig_kw & new_kw):
        raise ValueError("Il testo nuovo non è coerente con la domanda originale")
    cleaned_punti = validate_vasta_punti([repair_llm_text(p) for p in raw_punti])
    return cleaned_text, cleaned_punti


def split_legacy_vasta(lesson_dir: str, *, force_mock: bool = False) -> Dict[str, int]:
    """Converte le vaste senza punti in gruppi da max 10 domande; segna i fallimenti per non riprovare."""
    bank = load_recall_bank(lesson_dir)
    candidates = _candidates(bank)
    if not candidates:
        return {"converted": 0, "failed": 0}

    cfg = load_config()
    mock = bool(force_mock or cfg.mock_llm)
    client = None if mock else LLMClient(force_mock=False)

    converted_map: Dict[str, tuple[str, List[str]]] = {}
    failed_ids: set[str] = set()

    for start in range(0, len(candidates), BATCH_SIZE):
        raise_if_cancelled()
        batch = candidates[start : start + BATCH_SIZE]
        if mock:
            for q in batch:
                try:
                    new_q, punti = _mock_split_vasta(q)
                    converted_map[q.id] = _validate_split_item(q, new_q, punti)
                except ValueError:
                    failed_ids.add(q.id)
            continue

        payload = [
            {
                "id": q.id,
                "question_text": q.question_text,
                "scaletta": q.pregenerated_material or "",
            }
            for q in batch
        ]
        try:
            result = client.call_structured(
                prompt=json.dumps({"questions": payload}, ensure_ascii=False),
                system_prompt=_SPLIT_SYSTEM_PROMPT,
                response_model=VastaSplitResult,
                job_name="recall",
                unit_id=", ".join(sorted({u for q in batch for u in q.unit_ids})),
                lesson_dir=lesson_dir,
            )
            by_id = {item.id: item for item in result.items}
            for q in batch:
                item = by_id.get(q.id)
                if item is None:
                    failed_ids.add(q.id)
                    continue
                try:
                    converted_map[q.id] = _validate_split_item(q, item.question_text, item.punti)
                except ValueError:
                    failed_ids.add(q.id)
        except RunCancelled:
            raise
        except Exception as exc:
            # Rete o servizio non disponibile: nessun segno definitivo, si riprova alla prossima apertura.
            _LOG.warning("Conversione vaste legacy non riuscita su %s, si riprova più tardi: %s", lesson_dir, exc)

    converted = 0
    failed = 0
    with recall_bank_lock(lesson_dir):
        latest = load_recall_bank(lesson_dir)
        changed = False
        for q in latest.questions:
            if q.type != RecallQuestionType.VASTA or q.punti is not None or q.vasta_split_failed:
                continue
            if q.status not in (RecallQuestionStatus.PENDING, RecallQuestionStatus.ASKED) or _in_progress(latest, q):
                continue
            if q.id in converted_map:
                new_text, punti = converted_map[q.id]
                if q.original_question_text is None:
                    q.original_question_text = q.question_text
                q.question_text = new_text
                q.punti = punti
                q.vasta_split_failed = False
                converted += 1
                changed = True
            elif q.id in failed_ids:
                q.vasta_split_failed = True
                failed += 1
                changed = True
        if changed:
            save_recall_bank(latest, lesson_dir)

    return {"converted": converted, "failed": failed}
