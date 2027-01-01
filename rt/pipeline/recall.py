"""
rt.pipeline.recall
Motore di generazione e gestione delle domande di Active Recall (Fase D1).
Gestisce: persistenza del bank per lezione, selezione della prossima domanda pendente,
registrazione di risposte/voti, pool few-shot globale, generazione batch via LLM.
"""

from rt.services.custom_question_types import type_key, question_key
import logging
import os
import json
import random as _random
import time
from datetime import datetime
from typing import Callable, Dict, List, Optional

from rt.core.models import (
    RecallAnswer,
    RecallBank,
    RecallEvaluation,
    RecallOutcome,
    RecallQuestion,
    RecallQuestionStatus,
    RecallQuestionType,
    RecallRound,
)
from rt.pipeline.ledger import load_resolved_draft
from rt.llm.client import LLMClient
from rt.services.prompt_settings import effective_system
from rt.core.config import load_config
from rt.core.encoding import repair_llm_text
from rt.core.lesson_paths import lesson_path
from rt.pipeline.unit_failures import UnitFailureTracker, is_unit_failure
from rt.storage import fs

_LOG = logging.getLogger(__name__)

# -----------------------------------------------------------------------
# Atomic write helper (same pattern as ledger.py / save_asr_issues)
# -----------------------------------------------------------------------

def _atomic_write(path: str, data: dict) -> None:
    tmp_path = path + ".tmp"
    with fs.open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    fs.replace(tmp_path, path)

# -----------------------------------------------------------------------
# Recall bank persistence per lesson
# -----------------------------------------------------------------------

def get_recall_bank_path(lesson_dir: str) -> str:
    return lesson_path(lesson_dir, "recall_questions.json")


def get_recall_bank_lock_path(lesson_dir: str) -> str:
    return get_recall_bank_path(lesson_dir) + ".lock"


def recall_bank_lock(lesson_dir: str, retries: int = 30, backoff: float = 0.1, stale_sec: float = 30.0):
    from rt.core.filelock import file_lock
    return file_lock(fs.lock_path(get_recall_bank_lock_path(lesson_dir)), retries=retries, backoff=backoff, stale_sec=stale_sec)


def load_recall_bank(lesson_dir: str) -> RecallBank:
    path = get_recall_bank_path(lesson_dir)
    if not fs.isfile(path):
        return RecallBank()
    try:
        with fs.open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        from rt.recall.migration import migrate_bank
        # In memoria: la banca ripulita si salva alla prossima scrittura, sotto il lock.
        migrated = migrate_bank(data)
        bank = RecallBank.model_validate(migrated)
        # Le banche storiche hanno il voto negativo ma nessuno stato di scarto.
        votes = {a.question_id: a for a in sorted(bank.answers, key=lambda a: a.answered_at) if a.vote}
        for question in bank.questions:
            answer = votes.get(question.id)
            if answer and answer.vote == 'down' and question.status != RecallQuestionStatus.DISCARDED:
                question.discarded_from = question.status
                question.status = RecallQuestionStatus.DISCARDED
                question.discard_reasons = answer.vote_reasons
                question.comment = answer.vote_comment
        return bank
    except Exception:
        return RecallBank()


def save_recall_bank(bank: RecallBank, lesson_dir: str) -> None:
    path = get_recall_bank_path(lesson_dir)
    data = bank.model_dump(mode="json")
    _atomic_write(path, data)


# -----------------------------------------------------------------------
# Pool: domande da porre delle unità selezionate
# -----------------------------------------------------------------------

_UNSET = object()


def get_pool_count(lesson_dir: str, qtype: RecallQuestionType, *, allowed=_UNSET) -> int:
    """Domande PENDING di un tipo nel pool (solo delle unità selezionate)."""
    bank = load_recall_bank(lesson_dir)
    if allowed is _UNSET:
        allowed = _allowed_units(lesson_dir)
    return sum(1 for q in bank.questions if question_key(q) == type_key(qtype) and q.status == RecallQuestionStatus.PENDING
               and _question_allowed(q, allowed))


get_reserve_count = get_pool_count  # nome storico


def _allowed_units(lesson_dir: str, *, context=None) -> Optional[set]:
    """Unità selezionate per il recall (None = tutte, bozza illeggibile), calcolate una volta
    per chiamata: prima bozza e classificazioni si rileggevano per ogni domanda del bank."""
    from rt.services.recall_units import selected_unit_ids
    return selected_unit_ids(lesson_dir, context=context)


def _question_allowed(question: RecallQuestion, allowed: Optional[set]) -> bool:
    return allowed is None or all(uid in allowed for uid in question.unit_ids)


def repair_duplicate_ids(bank: RecallBank) -> int:
    """Rinumera le domande con ID già usato (bank scritti prima della correzione degli ID).
    La prima occorrenza tiene l'ID e le risposte; se però una sola delle copie è stata
    risposta, le risposte sono sue. Restituisce quante domande ha rinumerato."""
    groups: Dict[str, List[RecallQuestion]] = {}
    for question in bank.questions:
        groups.setdefault(question.id, []).append(question)
    renamed = 0
    for qid, copies in groups.items():
        if len(copies) < 2:
            continue
        answered = [q for q in copies if q.status == RecallQuestionStatus.ANSWERED]
        keeper = answered[0] if len(answered) == 1 else copies[0]
        for question in copies:
            if question is not keeper:
                question.id = _next_id(bank)
                renamed += 1
    return renamed

# -----------------------------------------------------------------------
# Pending question selection
# -----------------------------------------------------------------------

def _compute_units_fingerprint(lesson_dir: str, unit_ids: list) -> Optional[str]:
    from rt.pipeline.ledger import load_resolved_draft
    from rt.core.idempotency import compute_string_sha256
    try:
        draft = load_resolved_draft(lesson_dir)
    except Exception:
        return None
    contents = []
    for uid in unit_ids:
        unit = next((u for u in draft.units if u.unit_id == uid), None)
        if unit is None:
            return None
        contents.append(unit.content)
    return compute_string_sha256("|".join(contents))


def pending_issue_unit_ids(lesson_dir: str) -> set:
    """Unità con segnalazioni non ASR ancora da decidere nella Verifica: le loro domande
    restano fuori dai ripassi finché la Verifica non è chiusa."""
    from rt.pipeline.ledger import get_pending_issues
    _, pending_issues = get_pending_issues(lesson_dir)
    return {
        iss.unit_id for iss in pending_issues
        if iss.unit_id and not str(getattr(iss.type, "value", iss.type)).startswith("ERR_ASR")
    }


def get_next_pending_question(
    lesson_dir: str,
    qtype: RecallQuestionType,
    order: str = "mescolato",
    unit_cursor: Optional[str] = None,
    exclude_id: Optional[str] = None,
    unit_id: Optional[str] = None,
    include_asked: bool = False,
    *,
    allowed=_UNSET,
    ignored: Optional[set] = None,
    pending_issue_units: Optional[set] = None,
    question_ids: Optional[set] = None,
) -> Optional[RecallQuestion]:
    """Seleziona la prossima domanda pendente del tipo richiesto secondo l'ordine specificato.

    order:
        'mescolato'   - scelta casuale tra le pendenti, evitando se possibile l'unità di unit_cursor.
        'sequenziale' - ordina per unit_ids[0] poi created_at; restituisce la prima.
        'alternato'   - round-robin tra le unità distinte; unit_cursor e' l'ultima unità servita.
        'casuale'     - scelta random tra le pending.

    exclude_id: se specificato, esclude quella domanda dal pool PRIMA di applicare l'ordine,
        così una domanda appena saltata non viene immediatamente riproposta. Se è l'unica
        pending disponibile, viene comunque restituita (fallback: meglio che bloccare).

    unit_id: solo le domande su quell'unità (Leggi e ripeti); casi ed esercizi, che coprono
        un'intera sezione, si propongono dopo l'ultima delle loro unità.

    Marca la domanda restituita come ASKED e salva il bank.
    """
    from rt.services.study_progress_service import ignored_unit_ids
    if allowed is _UNSET:
        allowed = None if (unit_id is not None or question_ids is not None) else _allowed_units(lesson_dir)
    if ignored is None:
        ignored = set() if (unit_id is not None or question_ids is not None) else ignored_unit_ids(lesson_dir)
    if pending_issue_units is None:
        pending_issue_units = pending_issue_unit_ids(lesson_dir)
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        if repair_duplicate_ids(bank):
            save_recall_bank(bank, lesson_dir)
        active = (RecallQuestionStatus.PENDING, RecallQuestionStatus.ASKED) if include_asked else (RecallQuestionStatus.PENDING,)
        pending = [q for q in bank.questions if question_key(q) == type_key(qtype) and q.status in active
                   and _question_allowed(q, allowed) and not ignored.intersection(q.unit_ids)
                   and not pending_issue_units.intersection(q.unit_ids)
                   and (question_ids is None or q.id in question_ids)]
        if unit_id is not None:
            pending = [q for q in pending if on_unit(q, unit_id)]
        if not pending:
            return None

        # Applica exclude_id solo se ci sono altre opzioni disponibili
        if exclude_id:
            filtered = [q for q in pending if q.id != exclude_id]
            if filtered:
                pending = filtered
            # else: exclude_id è l'unica pending → viene comunque riproposta (fallback)

        # Nel web si riprende prima una domanda lasciata senza risposta.
        asked = [q for q in pending if q.status == RecallQuestionStatus.ASKED]
        if asked:
            pending = asked

        selected: Optional[RecallQuestion] = None

        if order == "sequenziale":
            pending.sort(key=lambda q: (q.unit_ids[0], q.created_at))
            selected = pending[0]

        elif order == "alternato":
            unit_ids_sorted = sorted({q.unit_ids[0] for q in pending})
            if unit_cursor and unit_cursor in unit_ids_sorted:
                idx = (unit_ids_sorted.index(unit_cursor) + 1) % len(unit_ids_sorted)
            else:
                idx = 0
            target_unit = unit_ids_sorted[idx]
            for q in pending:
                if q.unit_ids[0] == target_unit:
                    selected = q
                    break
            if not selected:
                selected = pending[0]

        elif order == "mescolato":
            different = [q for q in pending if unit_cursor is None or unit_cursor not in q.unit_ids]
            selected = _random.choice(different or pending)

        elif order == "casuale":
            selected = _random.choice(pending)

        else:
            selected = pending[0]

        if selected:
            if selected.status != RecallQuestionStatus.ASKED:
                selected.status = RecallQuestionStatus.ASKED
                selected.asked_at = datetime.now().isoformat()
            save_recall_bank(bank, lesson_dir)

        return selected


def current_answers(bank: RecallBank, question: RecallQuestion) -> list[RecallAnswer]:
    """Le risposte della domanda con answered_at >= question.asked_at (o tutte se asked_at è None)."""
    answers = [a for a in bank.answers if a.question_id == question.id]
    if question.asked_at is None:
        return answers
    return [a for a in answers if a.answered_at >= question.asked_at]

def on_unit(question: RecallQuestion, unit_id: str) -> bool:
    """Quiz, mirate e personalizzate nelle unità citate; vaste escluse."""
    return question.type != RecallQuestionType.VASTA and unit_id in question.unit_ids


# -----------------------------------------------------------------------
# Answer / vote recording
# -----------------------------------------------------------------------

def _repair_question_texts(question: RecallQuestion) -> RecallQuestion:
    question.question_text = repair_llm_text(question.question_text)
    if question.pregenerated_material is not None:
        question.pregenerated_material = repair_llm_text(question.pregenerated_material)
    if question.risposta_attesa is not None:
        question.risposta_attesa = repair_llm_text(question.risposta_attesa)
    if question.options:
        question.options = [repair_llm_text(opt) for opt in question.options]
    if question.punti:
        question.punti = [repair_llm_text(p) for p in question.punti]
    return question


def shuffle_quiz_options(question):
    """Mescola le opzioni di un quiz con random.shuffle e aggiorna correct_index."""
    if (
        getattr(question, "type", None) != RecallQuestionType.QUIZ
        or not getattr(question, "options", None)
        or getattr(question, "correct_index", None) is None
        or not (0 <= question.correct_index < len(question.options))
    ):
        return question
    tagged = list(enumerate(question.options))
    _random.shuffle(tagged)
    question.options = [opt for _, opt in tagged]
    question.correct_index = next(i for i, (orig_idx, _) in enumerate(tagged) if orig_idx == question.correct_index)
    return question


def record_recall_answer(
    lesson_dir: str,
    question_id: str,
    answer_text: str,
    is_voice: bool = False,
    evaluation: Optional[str] = None,
    vote: Optional[str] = None,
    outcome: Optional[RecallOutcome] = None,
    mark_answered: bool = True,
    correttezza: Optional[int] = None,
    completezza: Optional[int] = None,
    attinenza: Optional[int] = None,
    domanda_followup: Optional[str] = None,
    parte_mancante: Optional[str] = None,
    is_followup: bool = False,
) -> RecallAnswer:
    """Crea o aggiorna la RecallAnswer per question_id; marca la domanda come ANSWERED."""
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        question = next((q for q in bank.questions if q.id == question_id), None)
        if question and mark_answered and question.status != RecallQuestionStatus.DISCARDED:
            question.status = RecallQuestionStatus.ANSWERED
            question.round_open = False

        if answer_text.strip() == '[Non lo so]' and not is_followup:
            outcome = 'sbagliata'
        elif outcome is None:
            outcome = getattr(evaluation, 'outcome', None)
            if question and question.type == RecallQuestionType.QUIZ and question.options \
                    and question.correct_index is not None and 0 <= question.correct_index < len(question.options) \
                    and answer_text.strip():
                outcome = 'corretta' if answer_text == question.options[question.correct_index] else 'sbagliata'

        if correttezza is None: correttezza = getattr(evaluation, 'correttezza', None)
        if completezza is None: completezza = getattr(evaluation, 'completezza', None)
        if attinenza is None: attinenza = getattr(evaluation, 'attinenza', None)
        if domanda_followup is None: domanda_followup = getattr(evaluation, 'domanda_followup', None)
        if parte_mancante is None: parte_mancante = getattr(evaluation, 'parte_mancante', None)
        if evaluation is not None:
            evaluation = repair_llm_text(str(evaluation))
        if domanda_followup is not None:
            domanda_followup = repair_llm_text(domanda_followup)
        if parte_mancante is not None:
            parte_mancante = repair_llm_text(parte_mancante)
        if not domanda_followup:
            parte_mancante = None

        if is_followup:
            target = next((a for a in reversed(bank.answers) if a.question_id == question_id), None)
            if target is not None:
                target.followup_question = target.domanda_followup
                target.followup_answer = answer_text
                target.followup_evaluation = str(evaluation) if evaluation is not None else None
                target.followup_is_voice = is_voice
                target.followup_correttezza = correttezza
                target.followup_completezza = completezza
                target.followup_attinenza = attinenza
                if answer_text.strip() != '[Non lo so]':
                    target.outcome = outcome or getattr(evaluation, 'outcome', target.outcome)
                target.domanda_followup = None
                if question and mark_answered:
                    question.status = RecallQuestionStatus.ANSWERED
                    question.round_open = False
                save_recall_bank(bank, lesson_dir)
                return target

        # Cerca riga con solo voto creata durante questo giro
        existing_vote_only = None
        for a in reversed(bank.answers):
            if a.question_id == question_id and not a.answer_text.strip():
                if question is None or question.asked_at is None or a.answered_at >= question.asked_at:
                    existing_vote_only = a
                    break

        if existing_vote_only is not None:
            existing_vote_only.outcome = outcome
            existing_vote_only.answer_text = answer_text
            existing_vote_only.is_voice = is_voice
            existing_vote_only.evaluation = str(evaluation) if evaluation is not None else None
            existing_vote_only.correttezza = correttezza
            existing_vote_only.completezza = completezza
            existing_vote_only.attinenza = attinenza
            existing_vote_only.domanda_followup = domanda_followup
            existing_vote_only.parte_mancante = parte_mancante
            if vote is not None:
                existing_vote_only.vote = vote
            existing_vote_only.dont_know = answer_text.strip() == '[Non lo so]'
            existing_vote_only.answered_at = datetime.now().isoformat()
            ans = existing_vote_only
        else:
            ans = RecallAnswer(
                question_id=question_id,
                answer_text=answer_text,
                is_voice=is_voice,
                evaluation=str(evaluation) if evaluation is not None else None,
                outcome=outcome,
                vote=vote,
                dont_know=answer_text.strip() == '[Non lo so]',
                correttezza=correttezza,
                completezza=completezza,
                attinenza=attinenza,
                domanda_followup=domanda_followup,
                parte_mancante=parte_mancante,
            )
            bank.answers.append(ans)
        save_recall_bank(bank, lesson_dir)
        return ans


def skip_recall_followup(lesson_dir: str, question_id: str) -> Optional[str]:
    """Termina l'approfondimento della domanda confermando la prima valutazione."""
    parte_mancante: Optional[str] = None
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        question = next((q for q in bank.questions if q.id == question_id), None)
        if question and question.status != RecallQuestionStatus.DISCARDED:
            question.status = RecallQuestionStatus.ANSWERED
            question.round_open = False
        for a in reversed(bank.answers):
            if a.question_id == question_id:
                a.domanda_followup = None
                parte_mancante = a.parte_mancante
                break
        save_recall_bank(bank, lesson_dir)
    return parte_mancante


def skip_recall_question(lesson_dir: str, question_id: str) -> None:
    """Riporta una domanda ASKED → PENDING dopo uno skip, così non viene persa definitivamente.

    Una domanda già risposta e riaperta resta risposta: si chiude solo il giro aperto.
    No-op se la domanda non è aperta (es. già ANSWERED — non toccarla)
    o se non esiste nel bank. Centralizzata qui così sia il daemon che il terminale
    riusano la stessa logica senza duplicarla.
    """
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        for q in bank.questions:
            if q.id == question_id:
                if q.status == RecallQuestionStatus.ASKED:
                    q.status = RecallQuestionStatus.PENDING
                elif q.round_open:
                    q.round_open = False
                else:
                    return
                save_recall_bank(bank, lesson_dir)
                return


def record_points_opened(lesson_dir: str, question_id: str) -> bool:
    """Registra che lo studente ha aperto i punti da toccare prima di rispondere (idempotente)."""
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        question = next((q for q in bank.questions if q.id == question_id), None)
        if question is None:
            raise ValueError(f"Domanda '{question_id}' non trovata.")
        cur = current_answers(bank, question)
        if any(a.rounds or a.answer_text.strip() for a in cur):
            return False
        target = cur[-1] if cur else None
        if target is not None and target.points_opened_before_answer:
            return True
        if target is None:
            target = RecallAnswer(question_id=question_id, answer_text="", is_voice=False)
            bank.answers.append(target)
        target.points_opened_before_answer = True
        save_recall_bank(bank, lesson_dir)
        return True


def record_recall_vote(lesson_dir: str, question_id: str, vote: str, reasons=None, comment=None) -> None:
    """Aggiorna solo il campo vote della RecallAnswer.

    Se non esiste ancora una RecallAnswer per question_id, ne crea una parziale
    (answer_text='', is_voice=False) per portare il voto; D3/D2 la completeranno
    quando arriva la risposta vera.
    """
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        answers = [a for a in bank.answers if a.question_id == question_id]
        if answers:
            answer = max(answers, key=lambda a: a.answered_at)
            answer.vote = vote
        else:
            answer = RecallAnswer(question_id=question_id, answer_text="", is_voice=False, vote=vote)
            bank.answers.append(answer)
        answer.vote_reasons = list(dict.fromkeys(reasons or []))
        answer.vote_comment = comment
        question = next((q for q in bank.questions if q.id == question_id), None)
        if question:
            if vote == 'down':
                if question.status != RecallQuestionStatus.DISCARDED:
                    question.discarded_from = question.status
                question.status = RecallQuestionStatus.DISCARDED
                question.discard_reasons, question.comment = answer.vote_reasons, comment
            elif question.status == RecallQuestionStatus.DISCARDED:
                has_any_answer_text = any(a.answer_text.strip() for a in answers) or bool(answer.answer_text.strip())
                question.status = RecallQuestionStatus.ANSWERED if has_any_answer_text else (question.discarded_from or RecallQuestionStatus.PENDING)
                question.discard_reasons, question.comment, question.discarded_from = [], None, None
        save_recall_bank(bank, lesson_dir)


# -----------------------------------------------------------------------
# Global few-shot storage  (<state_dir>/recall_fewshot.json)
# -----------------------------------------------------------------------

def get_fewshot_path(state_dir: Optional[str] = None) -> str:
    if state_dir is None:
        cfg = load_config()
        state_dir = cfg.telegram.state_dir
    return os.path.join(state_dir, "recall_fewshot.json")


def _load_fewshot(state_dir: Optional[str] = None) -> dict:
    path = get_fewshot_path(state_dir)
    if not fs.isfile(path):
        return {"quiz": [], "mirata": [], "vasta": []}
    try:
        with fs.open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"quiz": [], "mirata": [], "vasta": []}


def _save_fewshot(data: dict, state_dir: Optional[str] = None) -> None:
    path = get_fewshot_path(state_dir)
    _atomic_write(path, data)


def _fewshot_groups(value):
    """Compatibilità con il vecchio elenco misto; cinque esempi per ciascun gruppo."""
    rows = value if isinstance(value, list) else (value.get('good', []) + value.get('avoid', []))
    return {'good': [row for row in rows if row.get('vote') == 'up'][-5:],
            'avoid': [row for row in rows if row.get('vote') in ('down', 'lightning')][-5:]}


def fewshot_history(value):
    rows = value if isinstance(value, list) else value.get('good', []) + value.get('avoid', [])
    return sorted(rows, key=lambda row: row.get('voted_at', ''))


def record_fewshot_vote(qtype: RecallQuestionType, question_text: str, vote: str,
                        state_dir: Optional[str] = None, reasons=None, comment=None,
                        *, subject='', lesson=None, unit_ids=None) -> None:
    """Storico completo, fino a 300 voti per tipo; legge entrambi i formati storici."""
    from rt.core.filelock import file_lock
    path = get_fewshot_path(state_dir)
    with file_lock(fs.lock_path(path + '.lock')):
        data = _load_fewshot(state_dir)
        # Un nuovo voto sulla stessa domanda sostituisce il precedente (niente doppioni nello storico).
        rows = [r for r in fewshot_history(data.get(type_key(qtype), []))
                if (r.get('lesson'), r.get('question_text')) != (lesson, question_text)]
        rows.append({'question_text': question_text, 'vote': vote, 'voted_at': datetime.now().isoformat(),
            'type': type_key(qtype), 'subject': subject, 'lesson': lesson, 'unit_ids': unit_ids or [],
            'reasons': list(dict.fromkeys(reasons or [])), 'comment': comment})
        rows = rows[-300:]
        data[type_key(qtype)] = {'good': [r for r in rows if r.get('vote') == 'up'],
                                'avoid': [r for r in rows if r.get('vote') in ('down', 'lightning')]}
        _save_fewshot(data, state_dir)


def load_fewshot_examples(qtype: RecallQuestionType, state_dir: Optional[str] = None,
                          *, subject='', unit_text='') -> List[dict]:
    from rt.pipeline.recall_checks import keywords
    if not load_config().recall.votes_enabled:
        return []
    rows = fewshot_history(_load_fewshot(state_dir).get(type_key(qtype), []))
    latest = {}
    for row in rows:
        latest[(row.get('lesson'), row.get('question_text'))] = row
    rows = list(latest.values())
    relevant = keywords(unit_text)
    rows.sort(key=lambda row: (bool(subject and row.get('subject') == subject),
        len(keywords(row.get('question_text', '')) & relevant), row.get('voted_at', '')), reverse=True)
    return ([r for r in rows if r.get('vote') == 'up'][:5] +
            [r for r in rows if r.get('vote') in ('down', 'lightning')][:5])

# -----------------------------------------------------------------------
# ID sequenziale (same schema as asr_NNNNNN / sci_NNNNNN)
# -----------------------------------------------------------------------

def _next_id(bank: RecallBank) -> str:
    existing = [int(q.id.split("_")[1]) for q in bank.questions if q.id.startswith("recall_")]
    nxt = max(existing + [bank.last_question_number], default=0) + 1
    return f"recall_{nxt:06d}"

# -----------------------------------------------------------------------
# Batch generation (mockable)
# -----------------------------------------------------------------------

def _generation_policy(qtype, few_shot_examples, force_mock=False):
    from rt.llm import prompts
    from rt.services.recall_context import POLICY_VERSION
    from rt.services.jev_mapping import effective_decision
    from rt.core.config import classifier_jev, classifier_job
    cfg = load_config()
    routing = cfg.jobs.get("recall") or cfg.llm.get("recall") or cfg.jobs.get("default") or cfg.llm.get("default")
    return {"version": POLICY_VERSION, "style": qtype.value, "fewshot": few_shot_examples,
            "system": effective_system("recall_" + qtype.value),
            "routing": routing.model_dump(mode="json") if routing else None,
            "guidance": prompts.RICHNESS_GUIDANCE, "neutral": prompts.NEUTRAL_GUIDANCE, "group": prompts.GROUP_GUIDANCE,
            "decision": effective_decision("relevance", cfg.jev).model_dump(mode="json"),
            "mode": classifier_jev(cfg, "relevance").relevance_mode, "classifier": classifier_jev(cfg, "relevance").relevance_model,
            "confidence_threshold": cfg.jev.relevance_threshold, "mock": force_mock or cfg.mock_llm}


def _generation_groups(units, bank, qtype, shuffle=False, whole_set=False):
    """Una chiamata per unità (quiz, mirate) o per gruppi di 4 unità consecutive (vaste).
    Di norma prima le meno coperte; shuffle (rifornimento) in ordine casuale. whole_set (sessione
    di studio): una sola vasta su tutte le unità, fino a 8; oltre, due vaste su metà ciascuna."""
    if whole_set and qtype == RecallQuestionType.VASTA and units:
        if len(units) <= 8:
            return [list(units)]
        half = (len(units) + 1) // 2
        return [list(units[:half]), list(units[half:])]
    covered = {u.unit_id: 0 for u in units}
    for question in bank.questions:
        if question.type == qtype:
            for uid in question.unit_ids:
                if uid in covered:
                    covered[uid] += 1
    if qtype != RecallQuestionType.VASTA:
        groups = [[u] for u in sorted(units, key=lambda u: covered[u.unit_id])]
    else:
        groups = [units[i:i + 4] for i in range(0, len(units), 4)]
        if len(groups) > 1 and len(groups[-1]) == 1:
            groups[-1].insert(0, groups[-2].pop())
        groups.sort(key=lambda group: sum(covered[u.unit_id] for u in group))
    if shuffle:
        _random.shuffle(groups)
    return groups


def _generation_key(qtype, group):
    return qtype.value + ":" + ",".join(u.unit_id for u in group)


def _generation_digest(lesson_dir, group, policy):
    from rt.services.recall_context import digest, lesson_context
    from rt.services.unit_relevance import recall_assessment
    return digest({"units": [(u.unit_id, u.title, u.content) for u in group],
                   "context": lesson_context(lesson_dir), "policy": policy,
                   "assessments": [recall_assessment(lesson_dir, u) for u in group]})


def generation_available(lesson_dir: str, qtype: RecallQuestionType, *, force_mock=False) -> bool:
    """Consulta checkpoint senza LLM: un'astensione invariata non avvia altri refill."""
    from rt.services.custom_question_types import BASE_TYPES, resolve_type
    qtype = resolve_type(qtype)
    if type_key(qtype) not in BASE_TYPES:
        from rt.pipeline.recall_special import available
        return available(lesson_dir, qtype, force_mock=force_mock)
    from rt.services.recall_units import selected_units
    units = selected_units(lesson_dir)
    bank = load_recall_bank(lesson_dir)
    examples = load_fewshot_examples(qtype, load_config().telegram.state_dir) if load_config().recall.votes_enabled else []
    policy = _generation_policy(qtype, examples, force_mock)
    from rt.services import recall_rules
    from rt.services.recall_context import lesson_context
    if load_config().recall.votes_enabled:
        subject = lesson_context(lesson_dir).get('materia', '')
        rules = recall_rules.load().get(type_key(qtype), {}).get(subject, {}).get('rules', [])
        if rules:
            policy['rules'] = rules
    for group in _generation_groups(units, bank, qtype):
        row = bank.generation_attempts.get(_generation_key(qtype, group), {})
        if not row.get("exhausted") or row.get("fingerprint") != _generation_digest(lesson_dir, group, policy):
            return True
    return False


def _persist_generation(lesson_dir, questions, key, attempt):
    """Checkpoint atomico dopo ogni risposta valida, anche se il job viene interrotto."""
    persisted = []
    with recall_bank_lock(lesson_dir):
        latest = load_recall_bank(lesson_dir)
        repair_duplicate_ids(latest)
        known = {(q.type, q.question_text.strip().casefold()) for q in latest.questions}
        for question in questions:
            _repair_question_texts(question)
            text_key = (question.type, question.question_text.strip().casefold())
            if text_key in known:
                continue
            known.add(text_key)
            question.id = _next_id(latest)
            latest.questions.append(question)
            persisted.append(question)
        attempt["question_ids"] = [q.id for q in persisted]
        if not persisted:
            attempt["exhausted"] = True
            attempt["outcome"] = "empty"
        latest.generation_attempts[key] = attempt
        save_recall_bank(latest, lesson_dir)
    return persisted


def previous_questions_on_units(bank, ids):
    """Ultime domande dell'unità, con il tipo, anche da altri generatori."""
    return [f"[{question_key(q)}] {q.question_text}" for q in bank.questions
            if set(q.unit_ids) & set(ids)]


def generation_summary(summary, count):
    if summary is not None:
        summary.update(requested=count, generated=0, local_discarded=0,
                       presave_discarded=0, verification_discarded=0, stop_reason='empty')


def finish_generation_summary(summary, count, results, rounds=0, active=False):
    if summary is not None:
        summary['generated'] = len(results)
        summary['stop_reason'] = ('limit' if count is not None and len(results) >= count
                                  else 'max_rounds' if rounds == 2 and active else 'empty')


def _parallel_units(work, run, parallel, stop, started=None, max_pending=None):
    """Al massimo parallel chiamate avviate; le risposte passano al thread chiamante.

    La coda conserva l'ordine di completamento. Quando stop diventa vero non
    partono nuove unità, ma si aspettano e si raccolgono quelle già avviate.
    """
    from concurrent.futures import ThreadPoolExecutor
    from contextvars import copy_context
    from queue import Queue
    finished = Queue()
    remaining = iter(work)
    pending = set()
    exhausted = False
    limit = max_pending or (lambda: parallel)
    with ThreadPoolExecutor(max_workers=parallel) as pool:
        while pending or not exhausted:
            while not exhausted and len(pending) < limit() and not stop() and finished.empty():
                item = next(remaining, None)
                if item is None:
                    exhausted = True
                    break
                if started:
                    started(item)
                future = pool.submit(copy_context().run, run, *item)
                pending.add(future)
                future.add_done_callback(finished.put)
            if not pending:
                break
            future = finished.get()
            pending.remove(future)
            yield future.result()


def generate_recall_batch(
    lesson_dir: str, qtype: RecallQuestionType, count: Optional[int], few_shot_examples: List[dict],
    force_mock: bool = False, *, regenerate: bool = False, shuffle: bool = False,
    progress: Optional[Callable[..., None]] = None, unit_ids: Optional[List[str]] = None,
    instructions: Optional[str] = None, selection: Optional[str] = None,
    summary: Optional[dict] = None, separate_sections: bool = False, whole_set: bool = False,
) -> List[RecallQuestion]:
    """Zero o più domande per chiamata dalle unità selezionate; count è un obiettivo, mai una
    quota del modello, e None vuol dire tutte le unità (il pool dell'intera lezione).

    Fino a tre passaggi sui gruppi che hanno prodotto domande nuove. Un esito vuoto è valido e
    viene ricordato nello storage del bank; regenerate è una richiesta esplicita. shuffle
    visita le unità in ordine casuale (rifornimento) invece che dalle meno coperte.

    progress(current, total, message, unit_id=..., unit_title=...) racconta il lavoro (il
    job lo scrive tra i suoi eventi); l'annullamento della run si controlla prima di ogni
    gruppo e chiude anche la chiamata in corso (rt.llm.cancel).
    """
    from rt.llm.cancel import raise_if_cancelled
    from rt.llm import prompts
    from rt.core.models import (RecallQuizGenerationResult, RecallMirataGenerationResult,
                                RecallVastaGenerationResult)
    from rt.services.recall_context import lesson_context, POLICY_VERSION
    from rt.services.unit_relevance import refresh, recall_assessment
    from rt.services.recall_units import selected_units
    from rt.services.custom_question_types import BASE_TYPES, resolve_type
    qtype = resolve_type(qtype)
    if type_key(qtype) not in BASE_TYPES:
        from rt.pipeline.recall_special import generate_special_batch
        return generate_special_batch(lesson_dir, qtype, count, force_mock=force_mock, regenerate=regenerate,
                                      shuffle=shuffle, progress=progress, unit_ids=unit_ids,
                                      instructions=instructions, selection=selection, summary=summary,
                                      separate_sections=separate_sections, whole_set=whole_set and unit_ids is not None)
    generation_summary(summary, count)
    if count is not None and count <= 0:
        return []
    label = qtype.value.capitalize()
    report = progress or (lambda *args, **kwargs: None)
    client = LLMClient(force_mock=force_mock)
    mock = client.force_mock
    raise_if_cancelled()
    report(None, None, f"{label}: aggiorno le etichette del classificatore sulle unità")
    refresh_ids = unit_ids
    if refresh_ids is None:
        from rt.services.recall_units import _units
        stored_sel = load_recall_bank(lesson_dir).unit_selection or {}
        all_uids = [u.unit_id for u in _units(lesson_dir)]
        if stored_sel and all_uids and set(all_uids).issubset(set(stored_sel.get("known") or [])):
            refresh_ids = [uid for uid in all_uids if uid in set(stored_sel.get("selected") or [])]
    refresh(lesson_dir, force_mock=mock, view="resolved", unit_ids=refresh_ids)
    raise_if_cancelled()
    if unit_ids is not None:
        # Domande su una parte della lezione: le unità chieste, anche se escluse dal recall.
        from rt.services.recall_units import _units
        wanted = set(unit_ids)
        units = [u for u in _units(lesson_dir) if u.unit_id in wanted]
    else:
        units = selected_units(lesson_dir)
    from rt.pipeline.ledger import get_pending_issues
    _, pending_issues = get_pending_issues(lesson_dir)
    pending_conceptual_units = {
        iss.unit_id for iss in pending_issues
        if iss.unit_id and not str(getattr(iss.type, "value", iss.type)).startswith("ERR_ASR")
    }
    if unit_ids is None:
        skipped_units = [u for u in units if u.unit_id in pending_conceptual_units]
        if skipped_units:
            units = [u for u in units if u.unit_id not in pending_conceptual_units]
            n = len(skipped_units)
            report(None, None, f"{n} {'unità saltata: ha' if n == 1 else 'unità saltate: hanno'} segnalazioni da decidere nella Verifica")
    bank = load_recall_bank(lesson_dir)
    context = lesson_context(lesson_dir)
    from rt.services import recall_rules
    rules = recall_rules.prepare(type_key(qtype), lesson_dir, mock=mock)
    if not load_config().recall.votes_enabled:
        few_shot_examples = []
    policy = _generation_policy(qtype, few_shot_examples or [], mock)
    if rules:
        policy['rules'] = rules
    # Prefisso stabile per l'intera generazione (regole dai voti + contesto lezione); gli esempi
    # few-shot dipendono dal testo dell'unità e restano nella parte variabile del prompt.
    prompt_prefix = recall_rules.block(rules) + prompts.context_block(context)
    results = []
    failures = UnitFailureTracker()
    deferred_calls = []
    last_error = None
    succeeded = False
    system_prompt = effective_system("recall_" + qtype.value)
    response_model = {RecallQuestionType.QUIZ: RecallQuizGenerationResult,
                      RecallQuestionType.MIRATA: RecallMirataGenerationResult,
                      RecallQuestionType.VASTA: RecallVastaGenerationResult}[qtype]
    groups = _generation_groups(units, bank, qtype, shuffle=shuffle, whole_set=whole_set and unit_ids is not None)
    report(0, len(groups), f"{label}: {len(units)} unità selezionate, {len(groups)} "
           + ("gruppi" if qtype == RecallQuestionType.VASTA else "chiamate") + " al recaller")
    active = groups
    round_index = 0
    next_groups = []
    parallel_units = getattr(load_config().recall, "parallel_units", 4)
    parallel = max(1, min(16, parallel_units))
    if count is not None:
        parallel = max(1, min(parallel, count))
    for round_index in range(3):
        next_groups = []
        work_items = []
        for position, group in enumerate(active):
            key = _generation_key(qtype, group)
            fingerprint = _generation_digest(lesson_dir, group, policy)
            old = bank.generation_attempts.get(key, {})
            ids = [u.unit_id for u in group]
            where = {"unit_id": ", ".join(ids), "unit_title": group[0].title if len(group) == 1 else None}
            head = f"{label} · unità {where['unit_id']}" + (f" «{where['unit_title']}»" if where["unit_title"] else "")
            if round_index == 0 and not regenerate and old.get("exhausted") and old.get("fingerprint") == fingerprint:
                report(position + 1, len(groups), f"{head}: già valutata, nessuna domanda nuova possibile", **where)
                continue
            work_items.append((position, group, key, fingerprint, ids, where, head))

        def run_group(pos, grp, k, fp, grp_ids, wh, hd):
            if pos > 0:
                time.sleep(min(pos * 0.02, 0.1))
            raise_if_cancelled()
            started_t = time.monotonic()
            assessment = recall_assessment(lesson_dir, grp[0]) if qtype != RecallQuestionType.VASTA else {"state": "group", "level": None,
                "units": [{"unit_id": u.unit_id, **recall_assessment(lesson_dir, u)} for u in grp]}
            previous = previous_questions_on_units(bank, grp_ids)
            examples = load_fewshot_examples(qtype, subject=context.get('materia', ''),
                unit_text=' '.join(u.content for u in grp)) if load_config().recall.votes_enabled else []
            if few_shot_examples and not examples and load_config().recall.votes_enabled:
                examples = few_shot_examples
            if mock:
                wanted = 2 if count is None else max(1, ((count * (pos + 1)) // len(active)) - ((count * pos) // len(active)))
                start = sum(1 for q in bank.questions if question_key(q) == type_key(qtype) and q.unit_ids == grp_ids)
                from rt.pipeline.recall_checks import keywords
                mock_topic = ' '.join(sorted(keywords(' '.join(u.content for u in grp)))[:5])
                batch = []
                for n in range(start + 1, start + 1 + min(wanted, 12)):
                    data = {"type": qtype, "question_text": f"Qual è il concetto mock {qtype.value} n. {n} per unità {', '.join(grp_ids)}: {grp[0].title}? {mock_topic}"}
                    if qtype == RecallQuestionType.QUIZ:
                        data.update(options=["Opzione A (corretta)", "Opzione B", "Opzione C", "Opzione D"],
                                    correct_index=0, pregenerated_material="La A è corretta; B, C e D sono errate.")
                    elif qtype == RecallQuestionType.VASTA:
                        data["punti"] = ["Concetto fondamentale", "Meccanismo principale", "Collegamenti clinici"]
                        data["pregenerated_material"] = "Scaletta ideale: 1) Punto essenziale; 2) Collegamento."
                    batch.append(data)
                generated = response_model.model_validate({"questions": batch}).questions
                return pos, grp, k, fp, grp_ids, wh, hd, generated, assessment, started_t, None
            else:
                if qtype == RecallQuestionType.VASTA:
                    prompt = prompts.build_recall_vasta_user_prompt(grp_ids, [u.title for u in grp],
                             [u.content for u in grp], examples,
                             instructions=instructions, selection=selection)
                else:
                    u = grp[0]
                    builder = getattr(prompts, "build_recall_" + qtype.value + "_user_prompt")
                    prompt = builder(u.unit_id, u.title, u.content, examples,
                                     instructions=instructions, selection=selection)
                prompt = prompts.contextualize_recall_prompt(prompt, context, assessment, previous, include_context=False)
                worker_client = LLMClient(force_mock=force_mock)
                try:
                    generated = worker_client.call_structured(prompt=prompt, prompt_prefix=prompt_prefix,
                        system_prompt=system_prompt, response_model=response_model, job_name="recall",
                        unit_id=", ".join(grp_ids), lesson_dir=lesson_dir).questions
                    return pos, grp, k, fp, grp_ids, wh, hd, generated, assessment, started_t, None
                except Exception as exc:
                    return pos, grp, k, fp, grp_ids, wh, hd, None, assessment, started_t, exc

        def on_started(item):
            pos, grp, k, fp, grp_ids, wh, hd = item
            report(pos, len(groups), f"{hd}: chiedo le domande al recaller", **wh)

        def should_stop():
            from rt.llm.cancel import current_cancel_token
            tok = current_cancel_token()
            if tok and tok.cancelled:
                return True
            return (count is not None and len(results) >= count) or failures.too_many()

        def max_pending():
            if count is None:
                return parallel
            return max(0, min(parallel, count - len(results)))

        for pos, grp, k, fp, grp_ids, wh, hd, generated, assessment, started_t, exc in _parallel_units(
            work_items, run_group, min(parallel, len(work_items)) if work_items else 1, should_stop,
            started=on_started, max_pending=max_pending,
        ):
            if exc is not None:
                from rt.llm.errors import DeferredCall, DeferredPhase
                from rt.services.context import RunCancelled
                if isinstance(exc, (DeferredCall, DeferredPhase)):
                    deferred_calls.append(exc)
                    continue
                if isinstance(exc, RunCancelled):
                    continue
                if not is_unit_failure(exc):
                    raise exc
                failures.failed(", ".join(grp_ids), qtype.value, exc)
                report(pos + 1, len(groups), f"{hd}: non riuscita ({type(exc).__name__}), si riprova alla prossima generazione",
                       failed=len(failures.failures), **wh)
                last_error = exc
                if failures.too_many():
                    break
                continue

            failures.succeeded()
            succeeded = True
            known = {q.question_text.strip().casefold() for q in bank.questions if question_key(q) == type_key(qtype)}
            group_results = []
            for question in generated:
                from rt.pipeline.recall_checks import question_issue
                previous = [q for q in [*bank.questions, *group_results] if set(q.unit_ids) & set(grp_ids)]
                issue = question_issue(question, ' '.join(u.title + ' ' + u.content for u in grp), previous)
                if issue:
                    if summary is not None:
                        summary['local_discarded'] = summary.get('local_discarded', 0) + 1
                    continue
                text_key = question.question_text.strip().casefold()
                if text_key in known:
                    continue
                known.add(text_key)
                question = shuffle_quiz_options(RecallQuestion(id="temporary", unit_ids=grp_ids,
                    **question.model_dump(), content_fingerprint=_compute_units_fingerprint(lesson_dir, grp_ids),
                    generation_version=POLICY_VERSION, generation_fingerprint=fp,
                    classifier_level=assessment.get("level"),
                    da_verificare=bool(set(grp_ids) & pending_conceptual_units)))
                group_results.append(question)
            try:
                group_results = recall_rules.filter_group(group_results, rules, mock=mock, summary=summary, lesson_dir=lesson_dir)
                existing = [q.question_text for q in bank.questions if question_key(q) == type_key(qtype)
                            and q.status != RecallQuestionStatus.DISCARDED]
                group_results = recall_rules.filter_duplicates(group_results, existing, mock=mock, summary=summary,
                                                               lesson_dir=lesson_dir, unit_id=", ".join(grp_ids))
                group_results = recall_rules.rewrite_guessable(group_results, ' '.join(u.title + ' ' + u.content for u in grp),
                                                               mock=mock, summary=summary, lesson_dir=lesson_dir,
                                                               unit_id=", ".join(grp_ids))
            except Exception as filter_exc:
                from rt.llm.errors import DeferredCall, DeferredPhase
                if isinstance(filter_exc, (DeferredCall, DeferredPhase)):
                    deferred_calls.append(filter_exc)
                    continue
                raise
            attempt = {"fingerprint": fp, "exhausted": not group_results,
                       "outcome": "questions" if group_results else "empty",
                       "generated_at": datetime.now().isoformat(), "question_ids": []}
            saved = _persist_generation(lesson_dir, group_results, k, attempt)
            results.extend(saved)
            bank = load_recall_bank(lesson_dir)
            found = len(saved)
            if found:
                next_groups.append(grp)
            report(pos + 1, len(groups), f"{hd}: " + (f"{found} {'domanda nuova' if found == 1 else 'domande nuove'}" if found
                   else "nessuna domanda nuova") + f" ({time.monotonic() - started_t:.0f}s)", **wh)
        if deferred_calls:
            from rt.llm.deferred import raise_deferred_phase
            raise_deferred_phase(deferred_calls, phase="recall")
        if count is None or len(results) >= count or not next_groups or failures.too_many():
            break
        active = next_groups
    raise_if_cancelled()
    if last_error is not None:
        _LOG.warning("Recall %s: %d gruppi non generati; restano riprovabili", qtype.value, len(failures.failures))
        if not succeeded:
            raise last_error
    finish_generation_summary(summary, count, results, round_index, bool(next_groups))
    return results


# -----------------------------------------------------------------------
# Valutazione LLM delle risposte a domande mirate/vaste (Fase D3)
# -----------------------------------------------------------------------

def followup_dont_know_evaluation(target_answer: Optional[RecallAnswer]) -> RecallEvaluation:
    """Esito deterministico per [Non lo so] sull'approfondimento: mantiene la prima valutazione."""
    c1 = target_answer.correttezza if target_answer else 70
    comp1 = target_answer.completezza if target_answer else 70
    att1 = target_answer.attinenza if target_answer else 80
    parte_mancante = getattr(target_answer, "parte_mancante", None) if target_answer else None
    comment = (
        f"Nessun problema, ecco cosa mancava: {parte_mancante}"
        if parte_mancante
        else "Confermata la valutazione precedente."
    )
    outcome_1 = (target_answer.outcome if target_answer and target_answer.outcome else None) or "parziale"
    return RecallEvaluation(
        comment,
        outcome=outcome_1,
        correttezza=c1,
        completezza=comp1,
        attinenza=att1,
        domanda_followup=None,
    )


def format_followup_scores(c1: Optional[int], comp1: Optional[int], att1: Optional[int]) -> str:
    parts = []
    if c1 is not None:
        parts.append(f"Correttezza: {c1}%")
    if comp1 is not None:
        parts.append(f"Completezza: {comp1}%")
    if att1 is not None:
        parts.append(f"Attinenza: {att1}%")
    return ", ".join(parts)


def _call_with_retry(call, attempts: int = 2, pause: float = 2.0):
    """Un secondo tentativo per gli errori momentanei del servizio (es. 503)."""
    from rt.llm.cancel import RunCancelled
    for attempt in range(attempts):
        try:
            return call()
        except RunCancelled:
            raise
        except Exception:
            if attempt == attempts - 1:
                raise
            time.sleep(pause)


def _check_vasta_coverage(
    question: RecallQuestion,
    combined_answers: str,
    uncovered_indices: List[int],
    lesson_dir: str,
    force_mock: bool,
) -> set[int]:
    if not uncovered_indices:
        return set()
    import re
    from rt.core.config import classifier_job
    from rt.llm import jev_client
    from rt.llm.cancel import RunCancelled
    from rt.llm.prompts import RecallCoverageResult, build_recall_coverage_llm_user_prompt
    from rt.pipeline.recall_checks import COMMON
    from rt.services.prompt_settings import prompt_text

    cfg = load_config()
    punti = question.punti or []
    if force_mock or cfg.mock_llm:
        ans_low = combined_answers.casefold()
        ans_tokens = set(re.findall(r"[^\W_]{2,}", ans_low))
        matched: set[int] = set()
        for i in uncovered_indices:
            label = punti[i].casefold()
            if label in ans_low:
                matched.add(i)
                continue
            pt_tokens = [w for w in re.findall(r"[^\W_]{3,}", label) if w not in COMMON]
            if not pt_tokens:
                pt_tokens = re.findall(r"[^\W_]{2,}", label)
            if pt_tokens and set(pt_tokens) & ans_tokens:
                matched.add(i)
        return matched

    job_cfg = classifier_job(cfg, "recall_coverage")
    if job_cfg.mode != "off" and jev_client.classifier_job_available(job_cfg)[0]:
        state = f"DOMANDA:\n{question.question_text}\n\nRISPOSTE DELLO STUDENTE FINORA:\n{combined_answers}"
        instructions = prompt_text("decision_recall_coverage")
        jev_questions = {
            f"punto_{i}": jev_client.JevChoiceQuestion(
                instructions=instructions,
                criteria={
                    "toccato": f"L'argomento «{punti[i]}» è protagonista di almeno una frase dello studente.",
                    "non_toccato": f"L'argomento «{punti[i]}» non è stato trattato o è solo nominato in un elenco senza dire nulla.",
                },
            )
            for i in uncovered_indices
        }
        threshold = job_cfg.threshold if job_cfg.threshold is not None else 0.8
        try:
            resp = jev_client.call_jev(
                state,
                jev_questions,
                job_name="recall_coverage",
                unit_id=", ".join(question.unit_ids),
                lesson_dir=lesson_dir,
                model=job_cfg.model,
                credential=job_cfg.credential,
                base_url=job_cfg.base_url,
                timeout_seconds=job_cfg.timeout_seconds,
            )
            covered: set[int] = set()
            for i in uncovered_indices:
                ans = resp.answers.get(f"punto_{i}")
                if (
                    ans is not None
                    and ans.type == "choice"
                    and ans.choice == "toccato"
                    and ans.confidence >= threshold
                ):
                    covered.add(i)
            return covered
        except RunCancelled:
            raise
        except Exception as exc:
            _LOG.warning("Classificatore recall_coverage non disponibile (%s), ripiego sul modello normale", exc)

    res = _call_with_retry(lambda: LLMClient(force_mock=False, interactive=True).call_structured(
        prompt=build_recall_coverage_llm_user_prompt(
            question.question_text,
            [(i, punti[i]) for i in uncovered_indices],
            combined_answers,
        ),
        system_prompt=effective_system("recall_coverage_llm"),
        response_model=RecallCoverageResult,
        job_name="recall",
        unit_id=", ".join(question.unit_ids),
        lesson_dir=lesson_dir,
    ))
    valid = set(uncovered_indices)
    return {i for i in (res.covered or []) if i in valid}


def _check_vasta_errors(
    question: RecallQuestion,
    answer_text: str,
    lesson_dir: str,
    force_mock: bool,
) -> List[str]:
    from rt.llm.cancel import RunCancelled
    from rt.llm.prompts import RecallVastaErrorsResult, build_recall_eval_vasta_errors_user_prompt
    from rt.services.recall_service import format_unit_reference

    cfg = load_config()
    if force_mock or cfg.mock_llm:
        return []
    sources = format_unit_reference(lesson_dir, question)
    try:
        res = _call_with_retry(lambda: LLMClient(force_mock=False, interactive=True).call_structured(
            prompt=build_recall_eval_vasta_errors_user_prompt(question.question_text, sources, answer_text),
            system_prompt=effective_system("recall_eval_vasta_errori"),
            response_model=RecallVastaErrorsResult,
            job_name="recall",
            unit_id=", ".join(question.unit_ids),
            lesson_dir=lesson_dir,
        ))
    except RunCancelled:
        raise
    except Exception as exc:
        # Gli errori del giro sono un aiuto: se il servizio non risponde il giro prosegue senza.
        _LOG.warning("Controllo errori della vasta non riuscito: %s", exc)
        return []
    return [repair_llm_text(err).strip() for err in (res.errori or []) if str(err).strip()][:3]


def evaluate_vasta_round(
    lesson_dir: str,
    question_id: str,
    answer_text: str,
    *,
    is_voice: bool = False,
    force_mock: bool = False,
    round_num: Optional[int] = None,
) -> RecallEvaluation:
    """Valuta un giro di risposta (1..3) su una domanda vasta con punti."""
    from concurrent.futures import ThreadPoolExecutor
    from contextvars import copy_context
    from rt.llm.cancel import RunCancelled, raise_if_cancelled
    from rt.llm.prompts import RecallEvalVastaFinalResult, build_recall_eval_vasta_final_user_prompt
    from rt.services.recall_service import format_unit_reference

    bank = load_recall_bank(lesson_dir)
    question = next((q for q in bank.questions if q.id == question_id), None)
    if question is None or question.type != RecallQuestionType.VASTA or not question.punti:
        raise ValueError(f"Domanda vasta con punti '{question_id}' non trovata.")

    cur = current_answers(bank, question)
    prior_ans = next((a for a in reversed(cur) if not a.evaluation), None)
    prior_rounds = list(prior_ans.rounds) if prior_ans else []
    prior_covered = list(prior_ans.points_covered) if prior_ans else []
    effective_round = round_num if round_num is not None else (len(prior_rounds) + 1)
    effective_round = max(1, effective_round)

    punti = list(question.punti)
    total_points = len(punti)
    already_covered = set(prior_covered)
    uncovered_indices = [i for i in range(total_points) if i not in already_covered]
    is_dont_know = answer_text.strip() == "[Non lo so]"

    prior_texts = [r.answer_text for r in prior_rounds if not r.dont_know and r.answer_text.strip()]
    combined_answers = "\n\n".join(prior_texts + ([] if is_dont_know else [answer_text]))

    if is_dont_know:
        covered_set: set[int] = set()
        errors: List[str] = []
    else:
        raise_if_cancelled()
        with ThreadPoolExecutor(max_workers=2, thread_name_prefix="rt-vasta-round") as pool:
            cov_fut = pool.submit(
                copy_context().run,
                _check_vasta_coverage,
                question,
                combined_answers,
                uncovered_indices,
                lesson_dir,
                force_mock,
            )
            err_fut = pool.submit(
                copy_context().run,
                _check_vasta_errors,
                question,
                answer_text,
                lesson_dir,
                force_mock,
            )
            try:
                covered_set = cov_fut.result()
                errors = err_fut.result()
            except RunCancelled:
                cov_fut.cancel()
                err_fut.cancel()
                raise

    newly_covered = sorted(i for i in uncovered_indices if i in covered_set)
    all_covered = sorted(already_covered | set(newly_covered))
    missing = [i for i in range(total_points) if i not in all_covered]
    round_entry = RecallRound(
        answer_text=answer_text,
        is_voice=is_voice,
        dont_know=is_dont_know,
        covered=newly_covered,
        errors=errors,
    )
    rounds = [*prior_rounds, round_entry]
    is_final = (len(missing) == 0) or (effective_round >= 3) or is_dont_know

    if not is_final:
        ev = RecallEvaluation("", outcome=None)
        ev.vasta_result = {
            "state": "incompleta",
            "covered": all_covered,
            "missing": missing,
            "unknown": [],
            "errors": errors,
            "round": effective_round,
            "max_rounds": 3,
            "grade": None,
            "lode": False,
            "correttezza": None,
            "completezza": None,
            "attinenza": None,
            "commento": None,
            "outcome": None,
        }
        ev.vasta_round_entry = round_entry
        ev.vasta_is_final = False
        ev.vasta_all_covered = all_covered
        ev.vasta_points_unknown = []
        ev.vasta_grade = None
        return ev

    points_unknown = list(missing)
    covered_at: Dict[int, int] = {}
    for idx_r, r in enumerate(rounds, start=1):
        for pt_idx in r.covered:
            if pt_idx not in covered_at:
                covered_at[pt_idx] = idx_r
    points_status = [
        (
            f"{i + 1}. {punti[i]} — toccato al giro {covered_at[i]}"
            if i in covered_at
            else f"{i + 1}. {punti[i]} — non trattato"
        )
        for i in range(total_points)
    ]
    rounds_answers = [f"Giro {idx_r}: {r.answer_text}" for idx_r, r in enumerate(rounds, start=1)]
    flagged_errors = [err for r in rounds for err in r.errors]
    round1_dont_know = effective_round == 1 and is_dont_know

    cfg = load_config()
    if force_mock or cfg.mock_llm:
        if round1_dont_know:
            voto = 0
            lode = False
            correttezza = 0
            completezza = 0
            attinenza = 0
            outcome: RecallOutcome = "sbagliata"
            commento = "[MOCK] Spiegazione automatica completa per risposta non nota."
        else:
            ratio = len(all_covered) / max(1, total_points)
            voto = 28 if len(all_covered) == total_points else max(12, round(15 + 12 * ratio))
            lode = False
            correttezza = 90 if len(all_covered) == total_points else 75
            completezza = round(100 * ratio)
            attinenza = 90 if len(all_covered) == total_points else 80
            outcome = "corretta" if voto >= 27 else "parziale" if voto >= 18 else "sbagliata"
            commento = (
                "[MOCK] Ottima esposizione completa di tutti i punti."
                if len(all_covered) == total_points
                else "[MOCK] Esposizione parziale; alcuni punti non sono stati trattati."
            )
    else:
        sources = format_unit_reference(lesson_dir, question)
        final_prompt = build_recall_eval_vasta_final_user_prompt(
            question_text=question.question_text,
            points_status=points_status,
            scaletta_ideale=question.pregenerated_material or "",
            sources_text=sources,
            rounds_answers=rounds_answers,
            flagged_errors=flagged_errors,
            dont_know=round1_dont_know,
        )
        client = LLMClient(force_mock=False, interactive=True)
        res: RecallEvalVastaFinalResult = client.call_structured(
            prompt=final_prompt,
            system_prompt=effective_system("recall_eval_vasta"),
            response_model=RecallEvalVastaFinalResult,
            job_name="recall",
            unit_id=", ".join(question.unit_ids),
            lesson_dir=lesson_dir,
        )
        if round1_dont_know:
            voto = 0
            lode = False
            correttezza = 0
            completezza = 0
            attinenza = 0
            outcome = "sbagliata"
        else:
            voto = max(0, min(30, int(res.voto)))
            lode = bool(res.lode and voto == 30)
            correttezza = max(0, min(100, int(res.correttezza)))
            completezza = max(0, min(100, int(res.completezza)))
            attinenza = max(0, min(100, int(res.attinenza)))
            outcome = res.outcome or ("corretta" if voto >= 27 else "parziale" if voto >= 18 else "sbagliata")
        commento = repair_llm_text(res.commento).strip() or "Valutazione completata."

    grade = 31 if (lode and voto == 30) else voto
    ev = RecallEvaluation(
        commento,
        outcome=outcome,
        correttezza=correttezza,
        completezza=completezza,
        attinenza=attinenza,
        domanda_followup=None,
    )
    ev.vasta_result = {
        "state": "finale",
        "covered": all_covered,
        "missing": missing,
        "unknown": points_unknown,
        "errors": errors,
        "round": effective_round,
        "max_rounds": 3,
        "grade": grade,
        "lode": lode,
        "correttezza": correttezza,
        "completezza": completezza,
        "attinenza": attinenza,
        "commento": commento,
        "outcome": outcome,
    }
    ev.vasta_round_entry = round_entry
    ev.vasta_is_final = True
    ev.vasta_all_covered = all_covered
    ev.vasta_points_unknown = points_unknown
    ev.vasta_grade = grade
    return ev


def record_vasta_round(
    lesson_dir: str,
    question_id: str,
    evaluation: RecallEvaluation,
    *,
    is_voice: bool = False,
    mark_answered: bool = True,
) -> RecallAnswer:
    """Salva o aggiorna l'unica RecallAnswer per un colloquio vasta a punti."""
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        question = next((q for q in bank.questions if q.id == question_id), None)
        cur = current_answers(bank, question) if question is not None else [a for a in bank.answers if a.question_id == question_id]
        target = next((a for a in reversed(cur) if not a.evaluation), None)
        if target is None:
            target = RecallAnswer(question_id=question_id, answer_text="", is_voice=is_voice)
            bank.answers.append(target)

        round_entry: RecallRound = getattr(evaluation, "vasta_round_entry")
        is_final: bool = bool(getattr(evaluation, "vasta_is_final", False))
        all_covered: List[int] = list(getattr(evaluation, "vasta_all_covered", []))
        points_unknown: List[int] = list(getattr(evaluation, "vasta_points_unknown", []))
        grade: Optional[int] = getattr(evaluation, "vasta_grade", None)

        target.rounds.append(round_entry)
        target.points_covered = all_covered
        target.is_voice = target.is_voice or is_voice
        non_dk = [r.answer_text for r in target.rounds if not r.dont_know and r.answer_text.strip()]
        target.answer_text = "\n\n".join(non_dk) if non_dk else "[Non lo so]"
        target.dont_know = all(r.dont_know for r in target.rounds)
        target.answered_at = datetime.now().isoformat()

        if is_final:
            target.points_unknown = points_unknown
            target.grade = grade
            target.evaluation = repair_llm_text(str(evaluation))
            target.outcome = evaluation.outcome
            target.correttezza = evaluation.correttezza
            target.completezza = evaluation.completezza
            target.attinenza = evaluation.attinenza
            target.domanda_followup = None
            target.parte_mancante = None
            if question and mark_answered and question.status != RecallQuestionStatus.DISCARDED:
                question.status = RecallQuestionStatus.ANSWERED
                question.round_open = False

        save_recall_bank(bank, lesson_dir)
        return target


def evaluate_recall_answer(lesson_dir: str, question_id: str, answer_text: str, force_mock: bool = False, is_followup: bool = False, round_num: Optional[int] = None) -> RecallEvaluation:
    """Valuta con l'LLM la risposta a una domanda mirata o vasta e ritorna il testo di valutazione pronto da mostrare.

    Mirata/vasta: commento del docente con correttezza, completezza, attinenza e eventuale approfondimento.
    Le domande quiz non passano da qui: la valutazione è il pregenerated_material, già pronto in D1.
    """
    from rt.llm.prompts import (
        RECALL_EVAL_MIRATA_SYSTEM_PROMPT, build_recall_eval_mirata_user_prompt, RecallEvalMirataResult,
        RECALL_EVAL_VASTA_SYSTEM_PROMPT, build_recall_eval_vasta_user_prompt, RecallEvalVastaResult,
        RECALL_EVAL_FOLLOWUP_SYSTEM_PROMPT, build_recall_eval_followup_user_prompt,
    )

    bank = load_recall_bank(lesson_dir)
    question = next((q for q in bank.questions if q.id == question_id), None)
    if question is None:
        raise ValueError(f"Domanda '{question_id}' non trovata nel recall bank di '{lesson_dir}'.")

    if question.type == RecallQuestionType.PERSONALIZZATA:
        from rt.pipeline.recall_special import evaluate
        return evaluate(lesson_dir, question, answer_text, force_mock=force_mock, is_followup=is_followup)

    if question.type not in (RecallQuestionType.MIRATA, RecallQuestionType.VASTA):
        raise ValueError(f"evaluate_recall_answer() non gestisce il tipo '{question.type}' (i quiz usano pregenerated_material, nessuna chiamata LLM).")

    if question.type == RecallQuestionType.VASTA and question.punti and not is_followup:
        return evaluate_vasta_round(lesson_dir, question_id, answer_text, force_mock=force_mock, round_num=round_num)

    from rt.core.models import RecallEvaluation
    is_dont_know = answer_text.strip() == "[Non lo so]"

    if is_followup:
        target_answer = next((a for a in reversed(bank.answers) if a.question_id == question_id), None)
        ans_1 = target_answer.answer_text if target_answer else ""
        eval_1_comment = target_answer.evaluation if target_answer else ""
        c1 = target_answer.correttezza if target_answer else 70
        comp1 = target_answer.completezza if target_answer else 70
        att1 = target_answer.attinenza if target_answer else 80
        eval_1_scores = format_followup_scores(c1, comp1, att1)
        followup_q = (target_answer.domanda_followup or target_answer.followup_question) if target_answer else ""
        parte_mancante = getattr(target_answer, "parte_mancante", None) if target_answer else None

        if is_dont_know:
            return followup_dont_know_evaluation(target_answer)

        if force_mock:
            return RecallEvaluation(
                "[MOCK] Ottimo approfondimento, la risposta ora è completa e precisa.",
                outcome="corretta",
                correttezza=95,
                completezza=90,
                attinenza=90,
                domanda_followup=None,
            )

        client = LLMClient(force_mock=force_mock, interactive=True)
        from rt.pipeline.recall_checks import checked_evaluation

        if question.type == RecallQuestionType.MIRATA:
            draft = load_resolved_draft(lesson_dir)
            unit = next((u for u in draft.units if u.unit_id == question.unit_ids[0]), None)
            ref_text = unit.content if unit else ""
            unit_id_str = question.unit_ids[0]
        else:
            ref_text = question.pregenerated_material or ""
            unit_id_str = ", ".join(question.unit_ids)

        user_prompt = build_recall_eval_followup_user_prompt(
            question_text=question.question_text,
            reference_text=ref_text,
            answer_1=ans_1,
            eval_1_comment=eval_1_comment,
            eval_1_scores=eval_1_scores,
            followup_question=followup_q,
            answer_2=answer_text,
            dont_know=is_dont_know,
            parte_mancante=parte_mancante,
            risposta_attesa=question.risposta_attesa if question.type == RecallQuestionType.MIRATA else None,
        )
        result: "RecallEvalMirataResult" = checked_evaluation(
            client,
            dont_know=is_dont_know,
            prompt=user_prompt,
            system_prompt=effective_system("recall_eval_followup"),
            response_model=RecallEvalMirataResult,
            job_name="recall",
            unit_id=unit_id_str,
            lesson_dir=lesson_dir,
        )
        if is_dont_know:
            outcome = target_answer.outcome if target_answer and target_answer.outcome else "parziale"
        else:
            outcome = result.outcome or ("corretta" if result.correttezza >= 80 and result.completezza >= 75 else "parziale")
        return RecallEvaluation(
            repair_llm_text(result.commento),
            outcome,
            correttezza=result.correttezza,
            completezza=result.completezza,
            attinenza=result.attinenza,
            domanda_followup=None,
        )

    # Mock deterministico (prima risposta)
    if force_mock:
        if question.type == RecallQuestionType.MIRATA:
            if is_dont_know:
                return RecallEvaluation(
                    "Correttezza: 0%\nCompletezza: 0%\n\n[MOCK] Spiegazione automatica per risposta non nota.",
                    outcome="sbagliata",
                    correttezza=0,
                    completezza=0,
                    attinenza=0,
                    domanda_followup=None,
                )
            return RecallEvaluation(
                "Correttezza: 75%\nCompletezza: 70%\n\n[MOCK] Risposta plausibile ma manca un aspetto importante.",
                outcome="parziale",
                correttezza=75,
                completezza=70,
                attinenza=80,
                domanda_followup="Partendo da ciò che hai detto, cosa succede nella fase successiva?",
                parte_mancante="[MOCK] Manca il passaggio chiave che collega la fase iniziale al meccanismo di compenso.",
            )
        if is_dont_know:
            return RecallEvaluation(
                "[MOCK] Spiegazione automatica per risposta non nota.",
                outcome="sbagliata",
                correttezza=0,
                completezza=0,
                attinenza=0,
                domanda_followup=None,
            )
        return RecallEvaluation(
            "[MOCK] Risposta concettualmente corretta, ma manca un nodo importante della scaletta.",
            outcome="parziale",
            correttezza=75,
            completezza=70,
            attinenza=80,
            domanda_followup="Quali altri aspetti della sequenza dovresti collegare a questo punto?",
            parte_mancante="[MOCK] Mancano i passaggi finali di integrazione previsti dalla scaletta.",
        )

    client = LLMClient(force_mock=force_mock, interactive=True)
    from rt.pipeline.recall_checks import checked_evaluation

    if question.type == RecallQuestionType.MIRATA:
        draft = load_resolved_draft(lesson_dir)
        unit = next((u for u in draft.units if u.unit_id == question.unit_ids[0]), None)
        unit_title = unit.title if unit else question.unit_ids[0]
        unit_content = unit.content if unit else ""
        user_prompt = build_recall_eval_mirata_user_prompt(
            question_text=question.question_text,
            unit_title=unit_title,
            unit_content=unit_content,
            answer_text=answer_text,
            dont_know=is_dont_know,
            risposta_attesa=question.risposta_attesa,
        )
        res_m: "RecallEvalMirataResult" = checked_evaluation(client, dont_know=is_dont_know,
            prompt=user_prompt,
            system_prompt=effective_system("recall_eval_mirata"),
            response_model=RecallEvalMirataResult,
            job_name="recall",
            unit_id=question.unit_ids[0],
            lesson_dir=lesson_dir,
        )
        if is_dont_know:
            res_m.correttezza = 0
            res_m.completezza = 0
            res_m.attinenza = 0
            res_m.domanda_followup = None
            res_m.parte_mancante = None
            outcome = "sbagliata"
        else:
            outcome = res_m.outcome or ("corretta" if res_m.correttezza >= 80 and res_m.completezza >= 75 else ("sbagliata" if res_m.correttezza < 40 else "parziale"))
            if outcome == "sbagliata" or (res_m.correttezza >= 95 and res_m.completezza >= 95):
                res_m.domanda_followup = None
                res_m.parte_mancante = None
            elif not res_m.domanda_followup:
                res_m.parte_mancante = None
        text = f"Correttezza: {res_m.correttezza}%\nCompletezza: {res_m.completezza}%\n\n{repair_llm_text(res_m.commento)}"
        return RecallEvaluation(
            text,
            outcome,
            correttezza=res_m.correttezza,
            completezza=res_m.completezza,
            attinenza=res_m.attinenza,
            domanda_followup=repair_llm_text(res_m.domanda_followup) if res_m.domanda_followup else None,
            parte_mancante=repair_llm_text(res_m.parte_mancante) if res_m.parte_mancante else None,
        )

    elif question.type == RecallQuestionType.VASTA:
        user_prompt = build_recall_eval_vasta_user_prompt(
            question_text=question.question_text,
            scaletta_ideale=question.pregenerated_material or "",
            answer_text=answer_text,
            dont_know=is_dont_know,
        )
        res_v: "RecallEvalVastaResult" = checked_evaluation(client, dont_know=is_dont_know,
            prompt=user_prompt,
            system_prompt=effective_system("recall_eval_vasta_legacy"),
            response_model=RecallEvalVastaResult,
            job_name="recall",
            unit_id=", ".join(question.unit_ids),
            lesson_dir=lesson_dir,
        )
        if is_dont_know:
            res_v.correttezza = 0
            res_v.completezza = 0
            res_v.attinenza = 0
            res_v.domanda_followup = None
            res_v.parte_mancante = None
            outcome = "sbagliata"
        else:
            outcome = res_v.outcome or ("corretta" if res_v.correttezza >= 80 and res_v.completezza >= 75 else ("sbagliata" if res_v.correttezza < 40 else "parziale"))
            if outcome == "sbagliata" or (res_v.correttezza >= 95 and res_v.completezza >= 95):
                res_v.domanda_followup = None
                res_v.parte_mancante = None
            elif not res_v.domanda_followup:
                res_v.parte_mancante = None
        return RecallEvaluation(
            repair_llm_text(res_v.commento),
            outcome,
            correttezza=res_v.correttezza,
            completezza=res_v.completezza,
            attinenza=res_v.attinenza,
            domanda_followup=repair_llm_text(res_v.domanda_followup) if res_v.domanda_followup else None,
            parte_mancante=repair_llm_text(res_v.parte_mancante) if res_v.parte_mancante else None,
        )


def purge_recall_by_type(lesson_dir: str, qtype: Optional[RecallQuestionType] = None) -> int:
    """Rimuove dal recall bank le domande (e le relative risposte) del tipo specificato,
    o tutte se qtype è None. Ritorna il numero di domande rimosse."""
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        if qtype is None:
            removed_ids = {q.id for q in bank.questions}
            bank.questions = []
        else:
            removed_ids = {q.id for q in bank.questions if question_key(q) == type_key(qtype)}
            bank.questions = [q for q in bank.questions if question_key(q) != type_key(qtype)]
        bank.answers = [a for a in bank.answers if a.question_id not in removed_ids]
        # Il reset elimina anche le strutture astratte del tipo azzerato.
        old_templates = len(bank.templates)
        bank.templates = [t for t in bank.templates if qtype is not None and (t.custom_type or t.kind.value) != type_key(qtype)]
        old_attempts = len(bank.generation_attempts)
        bank.generation_attempts = {k: v for k, v in bank.generation_attempts.items()
                                    if qtype is not None and not k.startswith(type_key(qtype) + ":")}
        if removed_ids or len(bank.generation_attempts) != old_attempts or len(bank.templates) != old_templates:
            save_recall_bank(bank, lesson_dir)
        return len(removed_ids)
