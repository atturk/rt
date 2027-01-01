"""
rt.services.recall_service
Logica di una sessione di Active Recall indipendente dal canale: stato di sessione per
lezione, batch iniziale, scelta della prossima domanda con rifornimento, valutazione delle
risposte, domande stale. L'interfaccia è la web (API). Il motore delle domande resta rt.pipeline.recall.
"""
from rt.services.custom_question_types import question_key, type_key, resolve_type, lesson_types
import json
import re
import uuid
from typing import Any, List, Optional

from rt.core.lesson_paths import lesson_path
from rt.core.models import RecallQuestionStatus, RecallQuestionType
from rt.storage import fs


def format_unit_reference(lesson_dir: str, question) -> str:
    """Blocco testuale (testo semplice, no HTML: i messaggi del daemon non impostano
    parse_mode) con il contenuto completo di tutte le unità didattiche della domanda.
    Mostra sempre il contenuto intero di ogni unità in question.unit_ids, separandole
    con un'intestazione per unità (es. per vasta che può averne più).
    Usata dal bottone 📖 (richiesta esplicita), non più incollata automaticamente agli esiti."""
    from rt.pipeline.ledger import load_resolved_draft
    try:
        draft = load_resolved_draft(lesson_dir)
    except Exception:
        return ""
    units = [u for u in draft.units if u.unit_id in question.unit_ids]
    if not units:
        return ""
    parts = []
    for u in units:
        parts.append(f"\n\n📚 Unità {u.unit_id} - {u.title}:\n{u.content}")
    return "".join(parts)


def get_recall_session_state_path(lesson_dir: str) -> str:
    return lesson_path(lesson_dir, "telegram_recall_session.json")


def load_recall_session_state(lesson_dir: str) -> dict:
    path = get_recall_session_state_path(lesson_dir)
    if not fs.isfile(path):
        return {"order": "mescolato", "unit_cursor": None, "current_question_id": None, "force_mock": False}
    try:
        with fs.open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        res = {
            "order": data.get("order", "mescolato"),
            "unit_cursor": data.get("unit_cursor"),
            "current_question_id": data.get("current_question_id"),
            "force_mock": data.get("force_mock", False),
        }
        if "last_type" in data:
            res["last_type"] = data["last_type"]
        if "current_question_message_id" in data:
            res["current_question_message_id"] = data["current_question_message_id"]
        if "current_post_answer_short_id" in data:
            res["current_post_answer_short_id"] = data["current_post_answer_short_id"]
        if "current_post_answer_message_id" in data:
            res["current_post_answer_message_id"] = data["current_post_answer_message_id"]
        return res
    except Exception:
        return {"order": "mescolato", "unit_cursor": None, "current_question_id": None, "force_mock": False}


def save_recall_session_state(lesson_dir: str, state: dict) -> None:
    path = get_recall_session_state_path(lesson_dir)
    # Temporaneo unico: due richieste insieme (Studio e sessione) non si rubano il file.
    tmp_path = f"{path}.{uuid.uuid4().hex[:8]}.tmp"
    with fs.open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    fs.replace(tmp_path, path)


def generate_pool(lesson_dir: str, force_mock: bool = False, qtypes=None, progress=None, unit_ids=None,
                  instructions=None, selection=None, count=None, separate_sections=False,
                  whole_set=False) -> dict:
    """Pool di domande dell'intera lezione: il recaller riceve tutte le unità selezionate
    (una chiamata per unità, per le vaste una per gruppo) e per ognuna genera zero, una o
    più domande nuove. Le domande già nel pool restano (il recaller le vede e non le ripete);
    quelle che non piacciono si eliminano con delete_questions. Restituisce quante domande
    nuove per tipo. unit_ids limita la generazione a quelle unità (anche se non selezionate)."""
    from rt.core.config import load_config
    from rt.pipeline.recall import generate_recall_batch, load_fewshot_examples

    if qtypes == ["consigliato"]:
        from rt.services import question_types
        from rt.services.recall_units import selected_units, _units
        units = selected_units(lesson_dir) if unit_ids is None else [u for u in _units(lesson_dir) if u.unit_id in set(unit_ids)]
        records = question_types.refresh(lesson_dir, force_mock=force_mock, unit_ids=[u.unit_id for u in units])
        groups = {}
        for unit in units:
            kind = records.get(unit.unit_id, {}).get("type") or "quiz"
            groups.setdefault(kind, []).append(unit.unit_id)
        generated = {}
        if count is None:
            for kind, uids in groups.items():
                generated.update(generate_pool(lesson_dir, force_mock=force_mock, qtypes=[kind], progress=progress,
                                               unit_ids=uids, instructions=instructions, selection=selection, count=None,
                                               separate_sections=True, whole_set=whole_set))
        else:
            for kind, quota in question_types.allocate(groups, count).items():
                generated.update(generate_pool(lesson_dir, force_mock=force_mock, qtypes=[kind], progress=progress,
                                               unit_ids=groups[kind], instructions=instructions, selection=selection, count=quota,
                                               separate_sections=True))
        return generated
    types = [resolve_type(t) for t in (qtypes or lesson_types(lesson_dir))]
    state_dir = load_config().telegram.state_dir
    generated = {}
    for qtype in types:
        examples = load_fewshot_examples(qtype, state_dir=state_dir)
        generated[type_key(qtype)] = len(generate_recall_batch(lesson_dir, qtype, count, examples,
                                                           force_mock=force_mock, regenerate=True, progress=progress,
                                                           unit_ids=unit_ids, separate_sections=separate_sections, whole_set=whole_set,
                                                           instructions=instructions, selection=selection))
    return generated


def delete_questions(lesson_dir: str, question_ids) -> int:
    """Elimina domande dal bank (con le loro risposte). Gli ID non tornano più in uso e le
    sessioni che le avevano poste restano leggibili. Restituisce quante ne ha eliminate."""
    from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank

    wanted = set(question_ids)
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        removed = [q for q in bank.questions if q.id in wanted]
        if not removed:
            return 0
        bank.last_question_number = max([bank.last_question_number] + [
            int(q.id.split("_")[1]) for q in bank.questions if q.id.startswith("recall_") and q.id.split("_")[1].isdigit()])
        gone = {q.id for q in removed}
        bank.questions = [q for q in bank.questions if q.id not in gone]
        bank.answers = [a for a in bank.answers if a.question_id not in gone]
        save_recall_bank(bank, lesson_dir)
    state = load_recall_session_state(lesson_dir)
    if state.get("current_question_id") in gone:
        state["current_question_id"] = None
        save_recall_session_state(lesson_dir, state)
    return len(removed)


def ensure_initial_batch(lesson_dir: str, force_mock: bool = False, *, regenerate: bool = False) -> None:
    """Genera il pool se la lezione non ha ancora domande (o se regenerate)."""
    from rt.pipeline.recall import load_recall_bank

    if load_recall_bank(lesson_dir).questions and not regenerate:
        return
    generate_pool(lesson_dir, force_mock=force_mock)


def maybe_enqueue_dopo_variants(
    lesson_dir: str,
    question_id: str,
    *,
    force_mock: bool = False,
    actor: str = "system",
) -> Optional[str]:
    """Dopo la risposta ad una domanda in modalità 'dopo', accoda varianti in background se non restano aperte."""
    import os
    from rt.db.engine import DatabaseUnavailable
    from rt.pipeline.recall import load_recall_bank
    from rt.services.custom_question_types import find_type
    from rt.services.errors import ServiceError
    from rt.services.jobs import ACTIVE_STATES, get_job_queue
    from rt.services.model_readiness import check_job_model_configured

    bank = load_recall_bank(lesson_dir)
    question = next((q for q in bank.questions if q.id == question_id), None)
    if (
        question is None
        or question.type != RecallQuestionType.PERSONALIZZATA
        or not question.template_id
        or question.status != RecallQuestionStatus.ANSWERED
    ):
        return None
    definition = find_type(question.custom_type)
    if definition is None or definition.varianti != "dopo":
        return None
    siblings = [q for q in bank.questions if q.template_id == question.template_id]
    if any(q.status in (RecallQuestionStatus.PENDING, RecallQuestionStatus.ASKED) for q in siblings):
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
    existing = queue.list(state=list(ACTIVE_STATES), lesson_id=lesson_dir, job_type="recall_refill")
    if any(j.payload.get("template_id") == question.template_id for j in existing):
        return None
    mock = bool(
        force_mock
        or load_recall_session_state(lesson_dir).get("force_mock", False)
        or os.environ.get("RT_API_MOCK") == "1"
    )
    payload = {"qtype": question.custom_type, "template_id": question.template_id, "mock": mock}
    try:
        check_job_model_configured("recall_refill", payload)
    except ServiceError as exc:
        if exc.code == "model_not_configured":
            return None
        raise
    return queue.enqueue("recall_refill", lesson_dir, payload, created_by=actor)


def handle_recall_answer(
    lesson_dir: str,
    question_id: str,
    answer_text: str,
    is_voice: bool = False,
    force_mock: Optional[bool] = None,
    *,
    mark_answered: bool = True,
    is_followup: bool = False,
    round_num: Optional[int] = None,
    actor: str = "system",
    generate_variants: bool = True,
) -> Optional[str]:
    """Salva la risposta a una domanda mirata/vasta e la valuta con l'LLM.
    Ritorna il testo di valutazione, o None se la domanda non esiste o è un quiz
    (i quiz si rispondono con un bottone, gestiti a parte)."""
    from rt.pipeline.recall import (
        evaluate_recall_answer,
        evaluate_vasta_round,
        load_recall_bank,
        record_recall_answer,
        record_vasta_round,
    )

    bank = load_recall_bank(lesson_dir)
    question = next((q for q in bank.questions if q.id == question_id), None)
    if question is None or question.type == RecallQuestionType.QUIZ:
        return None

    if force_mock is None:
        force_mock = load_recall_session_state(lesson_dir).get("force_mock", False)

    if question.type == RecallQuestionType.VASTA and question.punti and not is_followup:
        evaluation = evaluate_vasta_round(
            lesson_dir,
            question_id,
            answer_text,
            is_voice=is_voice,
            force_mock=bool(force_mock),
            round_num=round_num,
        )
        record_vasta_round(
            lesson_dir,
            question_id,
            evaluation,
            is_voice=is_voice,
            mark_answered=mark_answered,
        )
        if generate_variants and getattr(evaluation, "vasta_is_final", False) and mark_answered:
            maybe_enqueue_dopo_variants(lesson_dir, question_id, force_mock=bool(force_mock), actor=actor)
        return evaluation

    evaluation = evaluate_recall_answer(lesson_dir, question_id, answer_text, force_mock=force_mock, is_followup=is_followup)
    has_followup = bool(getattr(evaluation, "domanda_followup", None))
    mark = mark_answered if not has_followup else False
    record_recall_answer(
        lesson_dir,
        question_id,
        answer_text,
        is_voice=is_voice,
        evaluation=evaluation,
        mark_answered=mark,
        correttezza=getattr(evaluation, "correttezza", None),
        completezza=getattr(evaluation, "completezza", None),
        attinenza=getattr(evaluation, "attinenza", None),
        domanda_followup=getattr(evaluation, "domanda_followup", None),
        parte_mancante=None if is_followup else getattr(evaluation, "parte_mancante", None),
        is_followup=is_followup,
    )
    if generate_variants and mark:
        maybe_enqueue_dopo_variants(lesson_dir, question_id, force_mock=bool(force_mock), actor=actor)
    return evaluation


def skip_recall_followup(lesson_dir: str, question_id: str, *, force_mock: bool = False, actor: str = "system",
                         generate_variants: bool = True) -> Optional[str]:
    from rt.pipeline.recall import skip_recall_followup as skip_followup
    parte_mancante = skip_followup(lesson_dir, question_id)
    if generate_variants:
        maybe_enqueue_dopo_variants(lesson_dir, question_id, force_mock=force_mock, actor=actor)
    return parte_mancante


def next_question(
    lesson_dir: str,
    qtype: RecallQuestionType,
    order: str,
    unit_cursor: Optional[str],
    exclude_id: Optional[str],
    refill_batch_size: int,
    state_dir: Optional[str],
    force_mock: bool = False,
):
    """Prossima domanda pendente del tipo richiesto; se il pool del tipo è vuoto ne genera
    altre da unità selezionate casualmente e riprova. None se non c'è nulla da proporre."""
    from rt.pipeline.recall import generate_recall_batch, get_next_pending_question, load_fewshot_examples

    question = get_next_pending_question(lesson_dir, qtype, order=order, unit_cursor=unit_cursor, exclude_id=exclude_id)
    if question is None:
        from rt.core.config import read_config
        if not read_config().recall.auto_refill:
            return None
        examples = load_fewshot_examples(qtype, state_dir=state_dir)
        generate_recall_batch(lesson_dir, qtype, refill_batch_size, examples, force_mock=force_mock, shuffle=True)
        question = get_next_pending_question(lesson_dir, qtype, order=order, unit_cursor=unit_cursor, exclude_id=exclude_id)
    return question


# Per i personalizzati la soglia predefinita è zero.
DEFAULT_REFILL_THRESHOLDS = {"vasta": 2, "mirata": 3, "quiz": 5}


_UNSET = object()


def refill_threshold(qtype: RecallQuestionType) -> int:
    """Soglia del tipo: con questo numero di domande da porre, o meno, si rifornisce."""
    from rt.core.config import read_config
    cfg = read_config()
    from rt.services.custom_question_types import type_key
    key = type_key(qtype)
    thresholds = {**cfg.telegram.recall.refill_thresholds, **cfg.recall.refill_thresholds}
    return int(thresholds.get(key, DEFAULT_REFILL_THRESHOLDS.get(key, 0)))


def is_low(lesson_dir: str, qtype: RecallQuestionType, *, allowed=_UNSET) -> bool:
    from rt.pipeline.recall import _UNSET as _RECALL_UNSET, get_pool_count
    pool_allowed = _RECALL_UNSET if allowed is _UNSET else allowed
    return get_pool_count(lesson_dir, qtype, allowed=pool_allowed) <= refill_threshold(qtype)


def refill_if_low(
    lesson_dir: str,
    qtype: RecallQuestionType,
    batch_size: int,
    state_dir: Optional[str],
    force_mock: bool = False,
    progress=None,
) -> None:
    """Quando le domande da porre del tipo scendono alla soglia (2 vaste, 3 mirate, 5 quiz
    di predefinito), il recaller ne genera altre da unità selezionate scelte casualmente."""
    from rt.pipeline.recall import generate_recall_batch, load_fewshot_examples

    if is_low(lesson_dir, qtype):
        examples = load_fewshot_examples(qtype, state_dir=state_dir)
        generate_recall_batch(lesson_dir, qtype, batch_size, examples, force_mock=force_mock, shuffle=True,
                              progress=progress)


def refill_active_type_if_low(lesson_dir: str, qtype: RecallQuestionType, force_mock: bool = False,
                              progress=None) -> None:
    """refill_if_low con il batch della configurazione (come dopo ogni risposta del recall
    da terminale)."""
    from rt.core.config import load_config
    cfg = load_config()
    refill_if_low(lesson_dir, qtype, cfg.recall.refill_batch_size, cfg.telegram.state_dir,
                  force_mock=force_mock, progress=progress)


def needs_refill(lesson_dir: str, qtype: RecallQuestionType, *, force_mock: bool = False, allowed=_UNSET) -> bool:
    from rt.core.config import read_config
    from rt.pipeline.recall import generation_available
    if not read_config().recall.auto_refill:
        return False
    return is_low(lesson_dir, qtype, allowed=allowed) and generation_available(lesson_dir, qtype, force_mock=force_mock)


def is_question_stale(lesson_dir: str, question) -> bool:
    """La domanda è stata generata da un contenuto di unità poi modificato."""
    from rt.pipeline.recall import _compute_units_fingerprint
    if question.content_fingerprint is None:
        return False
    current_fp = _compute_units_fingerprint(lesson_dir, question.unit_ids)
    return current_fp is not None and current_fp != question.content_fingerprint


def find_stale_questions(lesson_dir: str) -> List[Any]:
    from rt.pipeline.recall import load_recall_bank
    return [q for q in load_recall_bank(lesson_dir).questions if is_question_stale(lesson_dir, q)]


# ---------------------------------------------------------------------------
# Operazioni senza LLM per l'API (RT4-E3): la generazione e la valutazione delle risposte
# aperte passano da job (rt/services/api_jobs.py).
# ---------------------------------------------------------------------------

def question_view(question, reveal: bool = False, outcome=None, *, lesson_dir=None, unit_changes=None) -> dict:
    """Domanda serializzabile; la risposta corretta del quiz solo dopo aver risposto."""
    data = {
        "id": question.id, "type": question.type.value, "custom_type": question.custom_type, "unit_ids": list(question.unit_ids),
        "question_text": question.question_text, "options": question.options,
        "punti": question.punti,
        "status": question.status.value, "outcome": outcome,
        "discard_reasons": question.discard_reasons, "comment": question.comment,
        "da_verificare": getattr(question, "da_verificare", False),
    }
    from rt.services.previous_study import is_previous
    data["precedente"] = bool(lesson_dir and is_previous(lesson_dir, question.unit_ids, question.created_at, changes=unit_changes))
    if reveal:
        data["correct_index"] = question.correct_index
        data["explanation"] = question.pregenerated_material
    return data



_LEGACY_SCORES_PREFIX = re.compile(r"^(?:(?:Correttezza|Completezza|Attinenza):\s*\d+%\s*\n*)+", re.I)
_LEGACY_SCORE_LINE = re.compile(r"(Correttezza|Completezza|Attinenza):\s*(\d+)%", re.I)


def _normalize_answer_scores(record: dict) -> dict:
    """Estrae i punteggi dal testo delle valutazioni salvate col vecchio formato e toglie le righe."""
    for text_key, score_prefix in (("evaluation", ""), ("followup_evaluation", "followup_")):
        c_key = f"{score_prefix}correttezza"
        comp_key = f"{score_prefix}completezza"
        att_key = f"{score_prefix}attinenza"
        text = record.get(text_key)
        if not text or record.get(c_key) is not None or record.get(comp_key) is not None or record.get(att_key) is not None:
            continue
        match = _LEGACY_SCORES_PREFIX.match(text)
        if not match:
            continue
        for label, value in _LEGACY_SCORE_LINE.findall(match.group(0)):
            field_key = f"{score_prefix}{label.lower()}"
            if record.get(field_key) is None:
                record[field_key] = int(value)
        record[text_key] = text[match.end():].lstrip("\n")
    return record


def question_resume_view(lesson_dir, question, actor=None):
    """Riprende una valutazione salvata o un job ancora in corso, senza consumare la domanda."""
    result = question_view(question, lesson_dir=lesson_dir)
    if question.type == RecallQuestionType.QUIZ or not (question.status == RecallQuestionStatus.ASKED or question.round_open):
        return result
    from rt.pipeline.recall import load_recall_bank, current_answers
    bank = load_recall_bank(lesson_dir)
    cur = current_answers(bank, question)
    saved = next((a for a in reversed(cur) if a.evaluation or a.rounds), None)
    if saved is not None:
        payload = _normalize_answer_scores({key: getattr(saved, key) for key in (
            'answer_text', 'evaluation', 'outcome', 'correttezza', 'completezza', 'attinenza',
            'domanda_followup', 'followup_question', 'followup_answer', 'followup_evaluation',
            'followup_correttezza', 'followup_completezza', 'followup_attinenza'
        )})
        payload['evaluation'] = payload.get('evaluation') or ""
        payload['parte_mancante'] = None if saved.domanda_followup else saved.parte_mancante
        payload['rounds'] = [r.model_dump(mode="json") for r in (saved.rounds or [])]
        payload['points_covered'] = list(saved.points_covered or [])
        payload['points_unknown'] = list(saved.points_unknown or [])
        payload['points_opened_before_answer'] = bool(saved.points_opened_before_answer)
        payload['grade'] = saved.grade
        payload['errors'] = list(saved.rounds[-1].errors) if saved.rounds else []
        result['saved_evaluation'] = payload
    if saved is None or not saved.evaluation:
        from rt.services.jobs import get_job_queue, ACTIVE_STATES
        pending = next((job for job in get_job_queue().list(state=list(ACTIVE_STATES), lesson_id=lesson_dir)
                        if job.type == 'recall_evaluate' and job.payload.get('question_id') == question.id
                        and (actor is None or job.created_by == actor)), None)
        if pending is not None:
            result['evaluation_job_id'] = pending.id
    return result

def recall_overview(lesson_dir: str) -> dict:
    """Domande per tipo e stato, risposte date."""
    from rt.pipeline.recall import load_recall_bank
    bank = load_recall_bank(lesson_dir)
    counts: dict = {}
    for q in bank.questions:
        if q.status == RecallQuestionStatus.DISCARDED:
            continue
        by_status = counts.setdefault(question_key(q), {})
        by_status[q.status.value] = by_status.get(q.status.value, 0) + 1
    from rt.services.recall_context import POLICY_VERSION
    return {"questions": counts, "answers": len([a for a in bank.answers if a.answer_text]),
            "legacy_pending": sum(q.status == RecallQuestionStatus.PENDING and q.generation_version != POLICY_VERSION for q in bank.questions),
            "evaluated_empty": sum(row.get("outcome") == "empty" for row in bank.generation_attempts.values()),
            "refill_thresholds": {t: refill_threshold(t) for t in lesson_types(lesson_dir)}}


def _latest_outcomes(bank) -> dict:
    """I voti senza risposta non sostituiscono l'esito dell'ultimo tentativo."""
    latest = {}
    for answer in bank.answers:
        if not answer.answer_text.strip():
            continue
        previous = latest.get(answer.question_id)
        if previous is None or answer.answered_at >= previous.answered_at:
            latest[answer.question_id] = answer
    return {qid: answer.outcome for qid, answer in latest.items()}


def recall_history(lesson_dir: str) -> dict:
    """Tutte le domande (soluzione visibile solo per quelle già poste) e le risposte date,
    con valutazione e voto."""
    from rt.pipeline.recall import load_recall_bank
    from rt.services.previous_study import unit_changes
    bank = load_recall_bank(lesson_dir)
    outcomes = _latest_outcomes(bank)
    changes = unit_changes(lesson_dir)
    questions = [question_view(q, reveal=q.status != RecallQuestionStatus.PENDING, outcome=outcomes.get(q.id), lesson_dir=lesson_dir, unit_changes=changes) for q in bank.questions]
    answers = sorted(bank.answers, key=lambda a: a.answered_at, reverse=True)
    serialized_answers = []
    for a in answers:
        d = _normalize_answer_scores(a.model_dump(mode="json"))
        if d.get("domanda_followup"):
            d["parte_mancante"] = None
        serialized_answers.append(d)
    return {"questions": questions, "answers": serialized_answers}


def question_list(lesson_dir: str, reveal: bool = False) -> dict:
    """Tutte le domande della lezione per rivederle: stato, unità (con titolo), livello del
    classificatore, voto. Le soluzioni solo con reveal (per le domande ancora da porre
    rovinerebbero il recall)."""
    from rt.core.config import read_config
    from rt.pipeline.recall import load_recall_bank
    from rt.pipeline.ledger import load_resolved_draft
    from rt.services.previous_study import unit_changes
    from rt.services.recall_editing import _last_answer, question_outcome_and_scores
    bank = load_recall_bank(lesson_dir)
    votes = {}
    for a in sorted(bank.answers, key=lambda a: a.answered_at):
        if a.vote:
            votes[a.question_id] = a.vote
    outcomes = _latest_outcomes(bank)
    changes = unit_changes(lesson_dir)
    threshold = read_config().recall.correct_threshold
    try:
        titles = {u.unit_id: u.title for u in load_resolved_draft(lesson_dir).units}
    except (FileNotFoundError, ValueError):
        titles = {}
    questions = []
    for q in bank.questions:
        esito, punteggi = question_outcome_and_scores(bank, q, threshold=threshold)
        last_ans = _last_answer(bank, q.id)
        view = question_view(q, reveal=reveal or q.status != RecallQuestionStatus.PENDING, outcome=outcomes.get(q.id), lesson_dir=lesson_dir, unit_changes=changes)
        view.update(created_at=q.created_at, classifier_level=q.classifier_level, vote=votes.get(q.id),
                    esito=esito, punteggi=punteggi, grade=last_ans.grade if last_ans else None)
        questions.append(view)
    used = {uid for q in bank.questions for uid in q.unit_ids}
    return {"questions": questions, "unit_titles": {uid: titles[uid] for uid in titles if uid in used}}


# "mista": tipi base e personalizzati attivi a turno nella stessa sessione.
MIXED = "mista"


def resolve_types(qtype, lesson_dir=None, *, context=None):
    """Tipi attivi da cui pescare, in ordine di registro per la sessione mista."""
    if type_key(qtype) == MIXED:
        from rt.services.custom_question_types import BASE_TYPES
        return lesson_types(lesson_dir, context=context) if lesson_dir is not None else list(BASE_TYPES)
    return [type_key(qtype)]


def type_value(qtype) -> str:
    return qtype.value if isinstance(qtype, RecallQuestionType) else str(qtype)


def pending_count(lesson_dir: str, qtype, unit_id: Optional[str] = None, *, include_asked: bool = True, allowed=_UNSET, context=None, question_ids: Optional[set] = None) -> int:
    """Domande da porre del tipo (o di tutti, "mista"), eventualmente solo di un'unità o di ID scelti."""
    from rt.pipeline.recall import _allowed_units, _question_allowed, load_recall_bank, on_unit, pending_issue_unit_ids
    types = set(resolve_types(qtype, lesson_dir, context=context))
    from rt.services.study_progress_service import ignored_unit_ids
    if allowed is _UNSET:
        allowed = None if (unit_id is not None or question_ids is not None) else _allowed_units(lesson_dir, context=context)
    ignored = set() if (unit_id is not None or question_ids is not None) else ignored_unit_ids(lesson_dir)
    # Come get_next_pending_question: le domande su unità in attesa della Verifica non si pongono.
    blocked = pending_issue_unit_ids(lesson_dir)
    return sum(1 for q in load_recall_bank(lesson_dir).questions
               if question_key(q) in types and (q.status == RecallQuestionStatus.PENDING or include_asked and q.status == RecallQuestionStatus.ASKED) and _question_allowed(q, allowed)
               and not ignored.intersection(q.unit_ids) and not blocked.intersection(q.unit_ids)
               and (unit_id is None or on_unit(q, unit_id))
               and (question_ids is None or q.id in question_ids))


def next_question_for(lesson_dir: str, qtype, order: str = "mescolato",
                      exclude_id: Optional[str] = None, unit_id: Optional[str] = None,
                      *, allowed=_UNSET, context=None, question_ids: Optional[set] = None):
    """Prossima domanda pendente (la marca come posta) senza generarne di nuove; None se il
    pool del tipo è vuoto. Il cursore dell'ordine alternato è quello della sessione salvata. La
    domanda entra nella sessione web della lezione (aperta qui se non c'è, vedi
    rt.services.recall_sessions)."""
    question = pick_pending_question(lesson_dir, qtype, order=order, exclude_id=exclude_id, unit_id=unit_id, allowed=allowed, context=context, question_ids=question_ids)
    if question is not None:
        from rt.services.recall_sessions import record_web_question
        record_web_question(lesson_dir, question.id, type_value(qtype))
    return question


def pick_pending_question(lesson_dir: str, qtype, order: str = "mescolato",
                          exclude_id: Optional[str] = None, current: bool = True, unit_id: Optional[str] = None, include_asked: bool = True,
                          *, allowed=_UNSET, context=None, question_ids: Optional[set] = None):
    """Prossima domanda pendente della lezione (marcata come posta) con il cursore dell'ordine
    alternato della sessione salvata, senza registrarla in una sessione. current=False non la
    segna come domanda corrente della lezione (la sessione per materia non la occupa).
    Con "mista" i tipi si danno il turno a partire da quello dopo l'ultimo posto; unit_id
    limita alle domande di un'unità (Leggi e ripeti)."""
    from rt.core.config import classifier_jev
    from rt.pipeline.recall import _allowed_units, get_next_pending_question
    from rt.services.recall_context import lesson_context
    from rt.services.study_progress_service import ignored_unit_ids
    from rt.services.unit_relevance import _cfg
    cfg = _cfg()
    jev = classifier_jev(cfg, "relevance")
    needs_ctx = bool(
        (type_key(qtype) == MIXED and cfg.recall.custom_types)
        or (unit_id is None and question_ids is None and allowed is _UNSET and jev.relevance_model.strip() and jev.relevance_mode != "disabled")
    )
    ctx = context if context is not None else (lesson_context(lesson_dir) if needs_ctx else None)
    state = load_recall_session_state(lesson_dir)
    types = resolve_types(qtype, lesson_dir, context=ctx)
    if len(types) > 1:
        last = state.get("last_type")
        names = [type_key(t) for t in types]
        start = names.index(last) + 1 if last in names else 0
        types = types[start:] + types[:start]
    from rt.pipeline.ledger import get_pending_issues
    _, pending_issues = get_pending_issues(lesson_dir)
    pending_issue_units = {
        iss.unit_id for iss in pending_issues
        if iss.unit_id and not str(getattr(iss.type, "value", iss.type)).startswith("ERR_ASR")
    }
    if include_asked:
        from rt.pipeline.recall import load_recall_bank, on_unit
        asked_types = {question_key(q) for q in load_recall_bank(lesson_dir).questions
                       if q.status == RecallQuestionStatus.ASKED and q.id != exclude_id
                       and (unit_id is None or on_unit(q, unit_id))
                       and (question_ids is None or q.id in question_ids)
                       and not pending_issue_units.intersection(q.unit_ids)}
        types.sort(key=lambda t: t not in asked_types)
    if allowed is _UNSET:
        allowed = None if (unit_id is not None or question_ids is not None) else _allowed_units(lesson_dir, context=ctx)
    ignored = set() if (unit_id is not None or question_ids is not None) else ignored_unit_ids(lesson_dir)
    question = None
    for candidate in types:
        question = get_next_pending_question(lesson_dir, candidate, order=order, unit_cursor=state.get("unit_cursor"),
                                             exclude_id=exclude_id, unit_id=unit_id, include_asked=include_asked,
                                             allowed=allowed, ignored=ignored, pending_issue_units=pending_issue_units,
                                             question_ids=question_ids)
        if question is not None:
            break
    if question is not None:
        state.update({"order": order, "last_type": question_key(question),
                      "unit_cursor": question.unit_ids[0] if order in ("alternato", "mescolato") else state.get("unit_cursor")})
        if current:
            state["current_question_id"] = question.id
        save_recall_session_state(lesson_dir, state)
    return question


def find_question(lesson_dir: str, question_id: str):
    from rt.pipeline.recall import load_recall_bank
    return next((q for q in load_recall_bank(lesson_dir).questions if q.id == question_id), None)


def answer_quiz(lesson_dir: str, question_id: str, choice: int) -> dict:
    """Risposta a un quiz, registrata come fa il recall da terminale."""
    from rt.pipeline.recall import record_recall_answer
    question = find_question(lesson_dir, question_id)
    if question is None or question.type != RecallQuestionType.QUIZ or not question.options:
        raise ValueError("Quiz inesistente.")
    if not 0 <= choice < len(question.options):
        raise ValueError("Opzione non valida.")
    answer = record_recall_answer(lesson_dir, question.id, question.options[choice], is_voice=False,
                                  evaluation=question.pregenerated_material,
                                  outcome='corretta' if question.correct_index == choice else 'sbagliata')
    return {"question": question_view(find_question(lesson_dir, question_id), reveal=True, outcome=answer.outcome, lesson_dir=lesson_dir),
            "correct": question.correct_index == choice}


def vote_question(lesson_dir: str, question_id: str, vote: str, reasons=None, comment=None) -> None:
    """👍 / 👎 / ⚡ su una domanda: voto nella lezione e nei few-shot globali."""
    from rt.core.config import load_config
    from rt.pipeline.recall import record_fewshot_vote, record_recall_vote
    question = find_question(lesson_dir, question_id)
    if question is None:
        raise ValueError("Domanda inesistente.")
    if not load_config().recall.votes_enabled:
        return
    record_recall_vote(lesson_dir, question_id, vote, reasons=reasons, comment=comment)
    state_dir = load_config().telegram.state_dir
    fs.makedirs(state_dir, exist_ok=True)
    from rt.services.recall_context import lesson_context
    record_fewshot_vote(question_key(question), question.question_text, vote, state_dir=state_dir, reasons=reasons, comment=comment,
                        subject=lesson_context(lesson_dir).get('materia', ''), lesson=lesson_dir, unit_ids=question.unit_ids)


def skip_question(lesson_dir: str, question_id: str) -> None:
    from rt.pipeline.recall import skip_recall_question
    skip_recall_question(lesson_dir, question_id)


def answer_dont_know(lesson_dir: str, question_id: str) -> dict:
    """Il quiz non richiede LLM; le risposte aperte passano dal valutatore."""
    from rt.pipeline.recall import record_recall_answer
    question = find_question(lesson_dir, question_id)
    if question is None or question.type != RecallQuestionType.QUIZ:
        raise ValueError('Quiz inesistente.')
    answer = record_recall_answer(lesson_dir, question_id, '[Non lo so]', evaluation=question.pregenerated_material)
    return {'question': question_view(find_question(lesson_dir, question_id), reveal=True, outcome=answer.outcome, lesson_dir=lesson_dir), 'correct': False}
