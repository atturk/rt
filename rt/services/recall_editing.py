"""Modifiche a mano alle domande del pool (4.2.2b3): testo, alternative, commento dell'IA,
stato posta/da porre e ripescaggio delle domande già poste.

Una domanda modificata torna sempre fra quelle da porre: la vecchia risposta resta nello
storico, ma la domanda si rifà. Il commento dell'IA (`pregenerated_material`) esiste solo dove
il modello lo prevede: quiz, vaste ed esercizi.
"""
from typing import Dict, Iterable, List, Literal, Optional, Tuple

from rt.core.models import (GeneratedRecallQuestion, RecallQuestion, RecallQuestionStatus,
                            RecallQuestionType)
from pydantic import BaseModel, Field

from rt.services.errors import NotFound


class RegeneratedComment(BaseModel):
    """Contratto del modello quando riscrive solo il commento di una domanda."""
    testo: str = Field(min_length=1, description="Il commento riscritto, senza preamboli")


#: Tipi con il commento (o la scaletta, o lo schema) pregenerato dall'IA.
from rt.services.custom_question_types import supports_comment, question_key

ASKED_STATES = (RecallQuestionStatus.ANSWERED,)


def _find(bank, question_id: str) -> RecallQuestion:
    question = next((q for q in bank.questions if q.id == question_id), None)
    if question is None:
        raise NotFound("question_not_found", "Domanda inesistente.")
    return question


def edit_question(lesson_dir: str, question_id: str, *, question_text: str,
                  options: Optional[List[str]] = None, correct_index: Optional[int] = None,
                  explanation: Optional[str] = None, punti: Optional[List[str]] = None) -> RecallQuestion:
    """Riscrive la domanda com'è stata corretta a mano e la rimette fra quelle da porre.

    Le regole sono quelle del modello (quiz: quattro opzioni distinte, un indice giusto e la
    spiegazione; mirate senza materiale pregenerato): le riusa `GeneratedRecallQuestion`,
    così una modifica a mano non può produrre una domanda che l'IA non avrebbe potuto scrivere.
    """
    from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank

    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        question = _find(bank, question_id)
        resolved_punti = (
            [p.strip() for p in punti] if punti is not None
            else (list(question.punti) if question.type == RecallQuestionType.VASTA and question.punti is not None else None)
        )
        candidate = {
            "type": question.type,
            "question_text": (question_text or "").strip(),
            "options": [o.strip() for o in options] if options is not None else None,
            "correct_index": correct_index,
            "punti": resolved_punti if question.type == RecallQuestionType.VASTA else None,
            "pregenerated_material": (explanation or "").strip() or None,
        }
        if question.type != RecallQuestionType.QUIZ:
            candidate["options"] = None
            candidate["correct_index"] = None
        if not supports_comment(question):
            candidate["pregenerated_material"] = None
        if question.type == RecallQuestionType.VASTA and resolved_punti is None:
            # Vaste storiche con split fallito: restano modificabili senza aggiungere punti.
            if not candidate["question_text"]:
                raise ValueError("Domanda vuota")
            if not (candidate["pregenerated_material"] or "").strip():
                raise ValueError("Vasta: scaletta obbligatoria")
        else:
            validated = GeneratedRecallQuestion.model_validate(candidate)  # ValueError: la rifiuta il router
            candidate["punti"] = validated.punti
        duplicate = any(q.id != question.id and question_key(q) == question_key(question)
                        and q.question_text.strip().casefold() == candidate["question_text"].casefold()
                        for q in bank.questions)
        if duplicate:
            from rt.services.errors import Conflict
            raise Conflict("question_duplicate", "C'è già una domanda uguale nel pool.")
        if question.question_text.strip() != candidate["question_text"]:
            # La risposta attesa era della domanda vecchia: con un testo nuovo non vale più.
            question.risposta_attesa = None
            question.concetti_chiave = None
        question.question_text = candidate["question_text"]
        question.options = candidate["options"]
        question.correct_index = candidate["correct_index"]
        if question.type == RecallQuestionType.VASTA:
            question.punti = candidate["punti"]
        question.pregenerated_material = candidate["pregenerated_material"]
        # Modificata: si rifà da capo, qualunque fosse il suo stato (anche scartata).
        question.status = RecallQuestionStatus.PENDING
        question.discarded_from = None
        save_recall_bank(bank, lesson_dir)
        return question


def _apply_question_status(question: RecallQuestion, wanted: RecallQuestionStatus, now: Optional[str]) -> bool:
    # «Segna come posta» a mano: la domanda è chiusa come una risposta, altrimenti il ripasso
    # (che ripropone le 'asked' mostrate ma senza risposta) la rifarebbe subito.
    if wanted == RecallQuestionStatus.ASKED:
        wanted = RecallQuestionStatus.ANSWERED
    if question.status == wanted:
        return False
    if wanted == RecallQuestionStatus.ANSWERED and now is not None and not question.asked_at:
        question.asked_at = now
    question.status = wanted
    question.discarded_from = None
    return True


def set_question_status(lesson_dir: str, question_id: str, status: str) -> RecallQuestion:
    """Segna una domanda come posta o da porre, senza toccare le risposte già date."""
    from datetime import datetime
    from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank

    wanted = RecallQuestionStatus(status)
    if wanted not in (RecallQuestionStatus.PENDING, RecallQuestionStatus.ASKED):
        raise ValueError("Si può segnare solo come 'pending' o 'asked'.")
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        question = _find(bank, question_id)
        now = datetime.now().isoformat() if wanted == RecallQuestionStatus.ASKED else None
        if _apply_question_status(question, wanted, now):
            save_recall_bank(bank, lesson_dir)
        return question


def set_questions_status(lesson_dir: str, question_ids: Iterable[str], status: str) -> int:
    """Segna più domande come poste o da porre sotto un solo lock; restituisce quante ne ha cambiate."""
    from datetime import datetime
    from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank

    wanted = RecallQuestionStatus(status)
    if wanted not in (RecallQuestionStatus.PENDING, RecallQuestionStatus.ASKED):
        raise ValueError("Si può segnare solo come 'pending' o 'asked'.")
    wanted_ids = set(question_ids)
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        now = datetime.now().isoformat() if wanted == RecallQuestionStatus.ASKED else None
        changed = 0
        for question in bank.questions:
            if question.id in wanted_ids and _apply_question_status(question, wanted, now):
                changed += 1
        if changed:
            save_recall_bank(bank, lesson_dir)
        return changed


def _last_answer(bank, question_id: str):
    answers = [a for a in bank.answers if a.question_id == question_id and a.answer_text.strip()]
    if not answers:
        return None
    return max(enumerate(answers), key=lambda pair: (pair[1].answered_at, pair[0]))[1]


def _last_outcome(bank, question_id: str) -> Optional[str]:
    answer = _last_answer(bank, question_id)
    return answer.outcome if answer is not None else None


def question_outcome_and_scores(
    bank,
    question: RecallQuestion,
    threshold: Optional[int] = None,
) -> Tuple[Optional[Literal["corretta", "sbagliata"]], Optional[Dict[str, int]]]:
    """Calcola esito ('corretta' | 'sbagliata' | None) e punteggi dell'ultima risposta."""
    from rt.core.config import read_config
    from rt.services.recall_service import _normalize_answer_scores

    answer = _last_answer(bank, question.id)
    if answer is None:
        return None, None

    is_dont_know = bool(getattr(answer, "dont_know", False) or answer.answer_text.strip() == "[Non lo so]")

    if question.type == RecallQuestionType.QUIZ:
        if is_dont_know or answer.outcome == "sbagliata":
            return "sbagliata", None
        if (
            answer.outcome is None
            and question.options
            and question.correct_index is not None
            and 0 <= question.correct_index < len(question.options)
        ):
            return ("corretta" if answer.answer_text == question.options[question.correct_index] else "sbagliata"), None
        return "corretta", None

    record = _normalize_answer_scores({
        "evaluation": answer.evaluation,
        "followup_evaluation": answer.followup_evaluation,
        "correttezza": answer.correttezza,
        "completezza": answer.completezza,
        "attinenza": answer.attinenza,
        "followup_correttezza": answer.followup_correttezza,
        "followup_completezza": answer.followup_completezza,
        "followup_attinenza": answer.followup_attinenza,
    })

    has_followup = bool(
        (answer.followup_answer and answer.followup_answer.strip())
        or answer.followup_evaluation
        or any(
            record.get(k) is not None
            for k in ("followup_correttezza", "followup_completezza", "followup_attinenza")
        )
    )
    prefix = "followup_" if has_followup else ""
    raw_scores: Dict[str, Optional[int]] = {
        "correttezza": record.get(f"{prefix}correttezza"),
        "completezza": record.get(f"{prefix}completezza"),
    }
    if question.type != RecallQuestionType.PERSONALIZZATA:
        raw_scores["attinenza"] = record.get(f"{prefix}attinenza")

    punteggi = {k: int(v) for k, v in raw_scores.items() if v is not None} or None

    if is_dont_know:
        return "sbagliata", punteggi

    if answer.grade is not None and answer.grade < 18:
        return "sbagliata", punteggi

    if punteggi is not None:
        resolved_threshold = threshold if threshold is not None else read_config().recall.correct_threshold
        esito: Literal["corretta", "sbagliata"] = (
            "sbagliata" if any(score < resolved_threshold for score in punteggi.values()) else "corretta"
        )
        return esito, punteggi

    if answer.outcome == "sbagliata":
        return "sbagliata", None
    if answer.outcome in ("corretta", "parziale") or answer.evaluation is not None or question.status == RecallQuestionStatus.ANSWERED:
        return "corretta", None
    return None, None


def restore_questions(lesson_dir: str, scope: str) -> int:
    """Rimette fra quelle da porre le domande risposte ('asked') o solo quelle sbagliate
    ('wrong': esito sbagliata, quindi anche i 'Non lo so'). Le scartate restano fuori."""
    from rt.core.config import read_config
    from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank

    if scope not in ("asked", "wrong"):
        raise ValueError("Ambito sconosciuto.")
    threshold = read_config().recall.correct_threshold
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        restored = 0
        for question in bank.questions:
            if question.status not in ASKED_STATES:
                continue
            if scope == "wrong" and question_outcome_and_scores(bank, question, threshold=threshold)[0] != "sbagliata":
                continue
            question.status = RecallQuestionStatus.PENDING
            restored += 1
        if restored:
            save_recall_bank(bank, lesson_dir)
        return restored


def restorable(lesson_dir: str) -> dict:
    """Quante domande potrebbe ripescare ciascun pulsante del pannello."""
    from rt.core.config import read_config
    from rt.pipeline.recall import load_recall_bank

    threshold = read_config().recall.correct_threshold
    bank = load_recall_bank(lesson_dir)
    asked = [q for q in bank.questions if q.status in ASKED_STATES]
    wrong = [q for q in asked if question_outcome_and_scores(bank, q, threshold=threshold)[0] == "sbagliata"]
    return {"asked": len(asked), "wrong": len(wrong)}


def regenerate_comment(lesson_dir: str, question_id: str, *, force_mock: bool = False) -> RecallQuestion:
    """Riscrive solo il commento dell'IA, lasciando domanda e alternative come sono."""
    import json

    from rt.llm.client import LLMClient
    from rt.pipeline.ledger import load_resolved_draft
    from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank
    from rt.services.errors import Conflict

    bank = load_recall_bank(lesson_dir)
    question = _find(bank, question_id)
    if not supports_comment(question):
        raise Conflict("comment_not_supported", "Questo tipo di domanda non ha un commento dell'IA.")
    units = [u for u in load_resolved_draft(lesson_dir).units if u.unit_id in question.unit_ids]
    if not units:
        raise Conflict("unit_not_found", "Le unità della domanda non esistono più.")
    what = {RecallQuestionType.QUIZ: "la spiegazione della risposta giusta",
            RecallQuestionType.VASTA: "la scaletta della risposta ideale"}.get(question.type, "la soluzione attesa")
    system = (f"Riscrivi solo {what} di una domanda di ripasso, usando esclusivamente le unità fornite. "
              "Non cambiare la domanda né le alternative. Restituisci il JSON {\"testo\": ...}.")
    prompt = json.dumps({
        "domanda": question.model_dump(mode="json"),
        "unita": [{"id": u.unit_id, "titolo": u.title, "testo": u.content} for u in units],
    }, ensure_ascii=False)
    client = LLMClient(force_mock=force_mock)
    if client.force_mock:
        text = f"Commento rigenerato per {question.id}: la risposta si ricava dal testo dell'unità."
    else:
        result = client.call_structured(prompt=prompt, system_prompt=system,
                                        response_model=RegeneratedComment, job_name="recall",
                                        unit_id=", ".join(question.unit_ids), lesson_dir=lesson_dir)
        text = result.testo
    from rt.core.encoding import repair_llm_text
    text = repair_llm_text((text or "").strip())
    if not text:
        raise Conflict("comment_empty", "Il modello non ha restituito un commento.")
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        question = _find(bank, question_id)
        question.pregenerated_material = text
        save_recall_bank(bank, lesson_dir)
        return question


def mark_answer_seen(lesson_dir: str, question_id: str, *, force_mock: bool = False, actor: str = "system",
                     generate_variants: bool = True) -> None:
    """La valutazione aperta diventa risposta quando viene mostrata nel ripasso web."""
    from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank, current_answers
    transitioned = False
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        question = _find(bank, question_id)
        asked = question.status == RecallQuestionStatus.ASKED
        if (asked or question.round_open) and any(a.evaluation for a in current_answers(bank, question)):
            question.status = RecallQuestionStatus.ANSWERED
            question.round_open = False
            save_recall_bank(bank, lesson_dir)
            transitioned = asked
    if generate_variants and transitioned:
        from rt.services.recall_service import maybe_enqueue_dopo_variants
        maybe_enqueue_dopo_variants(lesson_dir, question_id, force_mock=force_mock, actor=actor)
