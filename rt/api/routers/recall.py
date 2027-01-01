"""Active recall di una lezione (come 'rt recall'): domande, risposte ai quiz, risposte
aperte valutate da un job, voti. La generazione di nuove domande è un job."""
from typing import List, Literal, Optional

from fastapi import APIRouter, File, Form, Query, UploadFile
from starlette.concurrency import run_in_threadpool

from rt.api import schemas
from rt.api.deps import Actor, LessonDir
from rt.api.errors import ApiError
from rt.api.jobs import enqueue_job

router = APIRouter(tags=["recall"])
VOICE_SUFFIXES = {".m4a", ".mp3", ".wav", ".ogg", ".oga", ".opus", ".webm", ".aac", ".flac"}
MAX_RECALL_AUDIO_BYTES = 50 * 1024 * 1024


def _refill_later(lesson_dir: str, question, mock: bool, actor: str, *, allowed=None, _has_allowed: bool = False) -> None:
    """Come il recall da terminale dopo ogni domanda mostrata: se il pool del tipo è alla
    soglia, un job ne genera altre (la risposta non aspetta l'LLM)."""
    from rt.services.errors import ServiceError
    from rt.services.recall_service import _UNSET, needs_refill
    from rt.services.custom_question_types import question_key
    from rt.storage import fs
    if fs.isfile(f"{lesson_dir}/info.yaml"):
        import yaml
        from rt.db.sync import is_sample_info
        try:
            with fs.open(f"{lesson_dir}/info.yaml", "r", encoding="utf-8") as f:
                if is_sample_info(yaml.safe_load(f) or {}):
                    return
        except Exception:
            pass
    qkey = question_key(question) if question is not None else None
    if question is not None and needs_refill(lesson_dir, qkey, force_mock=mock,
                                             allowed=allowed if _has_allowed else _UNSET):
        from rt.api.jobs import queue
        from rt.services.jobs import ACTIVE_STATES
        existing = queue().list(state=list(ACTIVE_STATES), lesson_id=lesson_dir, job_type="recall_refill")
        if any(j.payload.get("qtype") == qkey for j in existing):
            return
        try:
            enqueue_job("recall_refill", lesson_dir, {"qtype": qkey, "mock": mock}, actor)
        except ServiceError as exc:
            if exc.code != "model_not_configured":
                raise


_ORIG_REFILL_LATER = _refill_later


def _require_draft(lesson_dir: str) -> None:
    from rt.core.idempotency import PhaseStatus, check_phase_status
    status, reason = check_phase_status(lesson_dir, "rewrite")
    if status != PhaseStatus.VALID:
        raise ApiError(409, "draft_not_ready", f"La lezione non ha un draft valido ({reason}): esegui prima il rewrite.")


@router.get("/recall/types", response_model=List[schemas.RecallTypeInfo], summary="Tipi di domanda per materia")
def recall_types(_actor: Actor, lesson_id: Optional[int] = Query(None), materia: Optional[str] = Query(None)):
    from rt.services.custom_question_types import active_types
    from rt.services.lesson_service import resolve_lesson_dir
    from rt.services import section_labels
    if lesson_id is not None:
        lesson_dirs = [resolve_lesson_dir(lesson_id)]
    elif materia is not None:
        from rt.services.recall_subject import subject_lessons
        lesson_dirs = [resolve_lesson_dir(row["id"]) for row in _subject_call(subject_lessons, materia)]
    else:
        lesson_dirs = []
    result = [{"id": key, "nome": name, "icona": icon} for key, name, icon in (
        ("quiz", "Quiz", "ListChecks"), ("mirata", "Mirata", "MessageSquare"), ("vasta", "Vasta", "Brain"))]
    types = {t.id: t for path in lesson_dirs for t in active_types(lesson_dir=path)}
    # Una materia può avere tipi prima che vi siano lezioni pronte per il ripasso.
    if not lesson_dirs and materia is not None:
        types = {t.id: t for t in active_types(materia=materia)}
    marked, classifiable = set(), section_labels.mode() != "disabled"
    for path in lesson_dirs:
        current = section_labels.labels(path)
        path_types = active_types(lesson_dir=path)
        for section in section_labels.sections(path):
            row = current.get(section["id"])
            for t in path_types:
                # Una sezione non ancora classificata per il tipo: Genera la classifica prima di generare.
                if (row is None or t.id not in row) and classifiable or row and row.get(t.id) == "presente":
                    marked.add(t.id)
    result.extend({"id": t.id, "nome": t.nome, "icona": t.icona, "custom": True,
                   "available": t.id in marked} for t in types.values())
    return result



@router.get("/lessons/{lesson_id}/recall", response_model=schemas.RecallOverview, summary="Domande disponibili per tipo e stato")
def overview(lesson_id: int, lesson_dir: LessonDir, actor: Actor):
    from rt.services.recall_service import recall_overview
    from rt.services.recall_vasta_split import maybe_enqueue_vasta_split
    maybe_enqueue_vasta_split(lesson_dir, actor=actor)
    return recall_overview(lesson_dir)


@router.get("/lessons/{lesson_id}/recall/history", response_model=schemas.RecallHistory,
            summary="Domande (con soluzione se già poste) e risposte date, con valutazioni e voti")
def history(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_service import recall_history
    return recall_history(lesson_dir)


@router.post("/lessons/{lesson_id}/recall/generate", response_model=schemas.JobAccepted, status_code=202,
             summary="Genera domande: aggiunge al pool domande da tutte le unità selezionate (job recall_generate) o di un tipo (job recall_batch)")
def generate(lesson_id: int, body: schemas.RecallGenerate, lesson_dir: LessonDir, actor: Actor):
    _require_draft(lesson_dir)
    if body.qtype and body.qtype != "consigliato":
        from rt.services.custom_question_types import lesson_types
        if body.qtype not in lesson_types(lesson_dir):
            raise ApiError(422, "validation_error", "Tipo di domanda non disponibile nella materia.")
    if body.unit_ids is not None:
        from rt.pipeline.ledger import load_resolved_draft
        present = {u.unit_id for u in load_resolved_draft(lesson_dir).units}
        units = [u for u in dict.fromkeys(body.unit_ids) if u in present]
        if not units:
            raise ApiError(422, "validation_error", "Nessuna delle unità indicate è nella lezione.")
        return enqueue_job("recall_generate", lesson_dir, {
            "force_mock": body.mock,
            "regenerate": True,
            "unit_ids": units,
            "qtypes": [body.qtype] if body.qtype else ["quiz", "mirata"],
            "instructions": body.instructions,
            "selection": body.selection,
            "count": body.count,
            "whole_set": body.whole_set,
        }, actor)
    if body.qtype == "consigliato":
        return enqueue_job("recall_generate", lesson_dir, {
            "force_mock": body.mock, "regenerate": True, "qtypes": ["consigliato"],
            "count": body.count, "instructions": body.instructions, "selection": body.selection,
        }, actor)
    if body.qtype:
        return enqueue_job("recall_batch", lesson_dir, body.model_dump(), actor)
    return enqueue_job("recall_generate", lesson_dir, {
        "force_mock": body.mock,
        "regenerate": True,
        "instructions": body.instructions,
        "selection": body.selection,
        "count": body.count,
    }, actor)


@router.get("/lessons/{lesson_id}/study", response_model=schemas.StudyLesson,
            summary="Studio: le unità della lezione con testo, tratto d'audio e domande da porre su ciascuna")
def study(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.study_service import study_lesson
    return study_lesson(lesson_id, lesson_dir)


@router.get("/lessons/{lesson_id}/recall/questions", response_model=schemas.RecallQuestionList,
            summary="Tutte le domande della lezione per rivederle (soluzioni delle domande da porre solo con reveal)")
def questions(lesson_id: int, lesson_dir: LessonDir, _actor: Actor,
              reveal: bool = Query(False, description="Mostra anche le soluzioni delle domande ancora da porre")):
    from rt.services.recall_service import question_list
    return question_list(lesson_dir, reveal=reveal)


@router.post("/lessons/{lesson_id}/recall/questions/delete", response_model=schemas.RecallDeleted,
             summary="Elimina domande (e le loro risposte) dal pool; gli ID sconosciuti si ignorano")
def delete_questions(lesson_id: int, body: schemas.RecallQuestionDelete, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_service import delete_questions as delete
    return {"deleted": delete(lesson_dir, body.question_ids)}


@router.post("/lessons/{lesson_id}/recall/questions/status", response_model=schemas.RecallQuestionStatusBatchOut,
             summary="Segna più domande come poste o da porre sotto un solo lock")
def set_questions_status(lesson_id: int, body: schemas.RecallQuestionBatchStatusIn, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_editing import set_questions_status as batch_status
    try:
        return {"updated": batch_status(lesson_dir, body.question_ids, body.status)}
    except ValueError as exc:
        raise ApiError(422, "validation_error", str(exc))


@router.post("/lessons/{lesson_id}/recall/questions/{question_id}/edit", response_model=schemas.RecallQuestionDetail,
             summary="Corregge a mano testo, alternative e commento dell'IA; la domanda torna fra quelle da porre")
def edit_question(lesson_id: int, question_id: str, body: schemas.RecallQuestionEdit,
                  lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_editing import edit_question as edit
    from rt.services.recall_service import question_view
    try:
        question = edit(lesson_dir, question_id, question_text=body.question_text, options=body.options,
                        correct_index=body.correct_index, explanation=body.explanation, punti=body.punti)
    except ValueError as exc:
        raise ApiError(422, "validation_error", str(exc))
    return question_view(question, reveal=True, lesson_dir=lesson_dir)


@router.post("/lessons/{lesson_id}/recall/questions/{question_id}/points-opened", response_model=schemas.Message,
             summary="Registra l'apertura dei punti da toccare prima di rispondere (idempotente)")
def points_opened(lesson_id: int, question_id: str, lesson_dir: LessonDir, _actor: Actor):
    from rt.pipeline.recall import record_points_opened
    try:
        record_points_opened(lesson_dir, question_id)
    except ValueError as exc:
        raise ApiError(404, "question_not_found", str(exc))
    return {"message": "Punti registrati."}


@router.post("/lessons/{lesson_id}/recall/questions/{question_id}/status", response_model=schemas.RecallQuestionDetail,
             summary="Segna una domanda come posta o da porre, senza toccare le risposte già date")
def set_question_status(lesson_id: int, question_id: str, body: schemas.RecallQuestionStatusIn,
                        lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_editing import set_question_status as set_status
    from rt.services.recall_service import question_view
    try:
        question = set_status(lesson_dir, question_id, body.status)
    except ValueError as exc:
        raise ApiError(422, "validation_error", str(exc))
    return question_view(question, reveal=True, lesson_dir=lesson_dir)


@router.post("/lessons/{lesson_id}/recall/questions/{question_id}/comment", response_model=schemas.JobAccepted,
             status_code=202, summary="Riscrive con l'IA solo il commento della domanda (tipi con soluzione pregenerata)")
def regenerate_question_comment(lesson_id: int, question_id: str, lesson_dir: LessonDir, actor: Actor,
                                mock: bool = Query(False, description="Rigenerazione in mock")):
    from rt.api.jobs import enqueue_job
    from rt.services.custom_question_types import supports_comment
    from rt.services.recall_service import find_question
    question = find_question(lesson_dir, question_id)
    if question is None:
        raise ApiError(404, "question_not_found", "Domanda inesistente.")
    if not supports_comment(question):
        raise ApiError(409, "comment_not_supported", "Questo tipo di domanda non ha un commento dell'IA.")
    return enqueue_job("recall_comment", lesson_dir, {"question_id": question_id, "mock": mock}, actor)


@router.get("/lessons/{lesson_id}/recall/questions/restorable", response_model=schemas.RecallRestorable,
            summary="Quante domande poste (e quante sbagliate) si possono rimettere fra quelle da porre")
def restorable_questions(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_editing import restorable
    return restorable(lesson_dir)


@router.post("/lessons/{lesson_id}/recall/questions/restore", response_model=schemas.RecallRestored,
             summary="Rimette fra quelle da porre le domande già poste (tutte o solo quelle sbagliate)")
def restore_questions(lesson_id: int, body: schemas.RecallRestore, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_editing import restore_questions as restore
    try:
        return {"restored": restore(lesson_dir, body.scope)}
    except ValueError as exc:
        raise ApiError(422, "validation_error", str(exc))


@router.get("/lessons/{lesson_id}/recall/units", response_model=schemas.RecallUnits,
            summary="Unità della lezione per il recaller: giudizio del classificatore e selezione")
def recall_units(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_units import selection_view
    return selection_view(lesson_dir)


@router.put("/lessons/{lesson_id}/recall/units", response_model=schemas.RecallUnits,
            summary="Sceglie le unità da cui generare le domande (unit_ids null: solo le rilevanti, la scelta predefinita)")
def select_recall_units(lesson_id: int, body: schemas.RecallUnitSelection, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_units import selection_view, set_selection
    _require_draft(lesson_dir)
    set_selection(lesson_dir, body.unit_ids)
    return selection_view(lesson_dir)


@router.post("/lessons/{lesson_id}/recall/next", response_model=schemas.RecallQuestion,
             summary="Prossima domanda del tipo scelto; alla soglia accoda un job recall_refill (404 se il pool è vuoto: usa /recall/generate)")
def next_question(lesson_id: int, lesson_dir: LessonDir, actor: Actor,
                  qtype: schemas.NextQuestionType = Query("quiz", description="Tipo, oppure mista (tutti a turno)"),
                  order: Literal["mescolato", "alternato", "sequenziale", "casuale"] = Query("mescolato"),
                  exclude_id: Optional[str] = Query(None, description="Domanda appena saltata"),
                  mock: bool = Query(False, description="Rifornimento del pool in mock"),
                  unit_id: Optional[str] = Query(None, description="Solo le domande di questa unità (Leggi e ripeti)"),
                  question_ids: Optional[str] = Query(None, description="Solo queste domande (ID separati da virgola)")):
    from rt.core.config import classifier_jev
    from rt.services.custom_question_types import lesson_types
    from rt.services.recall_context import lesson_context
    from rt.services.recall_service import next_question_for, pending_count, question_resume_view
    from rt.services.recall_units import selected_unit_ids
    from rt.services.unit_relevance import _cfg
    from rt.storage import fs
    _require_draft(lesson_dir)
    selected_question_ids = (
        {qid.strip() for qid in question_ids.split(",") if qid.strip()}
        if question_ids is not None
        else None
    )
    with fs.read_snapshot():
        from rt.services.recall_vasta_split import maybe_enqueue_vasta_split
        maybe_enqueue_vasta_split(lesson_dir, force_mock=mock, actor=actor)
        cfg = _cfg()
        jev = classifier_jev(cfg, "relevance")
        needs_ctx = bool(
            cfg.recall.custom_types
            or (unit_id is None and selected_question_ids is None and jev.relevance_model.strip() and jev.relevance_mode != "disabled")
        )
        ctx = lesson_context(lesson_dir) if needs_ctx else None
        if qtype != "mista" and qtype not in lesson_types(lesson_dir, context=ctx):
            raise ApiError(422, "validation_error", "Tipo di domanda non disponibile nella materia.")
        allowed = None if (unit_id is not None or selected_question_ids is not None) else selected_unit_ids(lesson_dir, context=ctx)
        question = next_question_for(lesson_dir, qtype, order=order, exclude_id=exclude_id, unit_id=unit_id, allowed=allowed, context=ctx, question_ids=selected_question_ids)
        if question is None:
            raise ApiError(404, "no_questions", "Nessuna domanda pendente di questo tipo: generane altre.")
        remaining = max(0, pending_count(lesson_dir, qtype, unit_id=unit_id, allowed=allowed, context=ctx, question_ids=selected_question_ids) - 1)
        if unit_id is None and selected_question_ids is None:
            if _refill_later is _ORIG_REFILL_LATER:
                _refill_later(lesson_dir, question, mock, actor, allowed=allowed, _has_allowed=True)
            else:
                _refill_later(lesson_dir, question, mock, actor)
        return {**question_resume_view(lesson_dir, question, actor), "remaining": remaining}


def _vasta_round_for_payload(lesson_dir: str, question, explicit_round: Optional[int]) -> Optional[int]:
    from rt.core.models import RecallQuestionType
    if question.type != RecallQuestionType.VASTA or not question.punti:
        return None
    if explicit_round is not None:
        return explicit_round
    from rt.pipeline.recall import current_answers, load_recall_bank
    bank = load_recall_bank(lesson_dir)
    cur = current_answers(bank, question)
    in_progress = next((a for a in reversed(cur) if not a.evaluation), None)
    return (len(in_progress.rounds) + 1) if in_progress else 1


@router.post("/lessons/{lesson_id}/recall/answer", summary="Risponde: quiz subito, risposta scritta con un job di valutazione",
             response_model=schemas.QuizResult,
             responses={202: {"model": schemas.JobAccepted, "description": "Risposta aperta: valutazione in un job"}})
def answer(lesson_id: int, body: schemas.RecallAnswer, lesson_dir: LessonDir, actor: Actor, daily_review: bool = False):
    from fastapi.responses import JSONResponse
    from rt.core.models import RecallQuestionType
    from rt.services.recall_service import answer_quiz, answer_dont_know, find_question
    question = find_question(lesson_dir, body.question_id)
    if question is None:
        raise ApiError(404, "question_not_found", "Domanda inesistente.")
    if question.type == RecallQuestionType.QUIZ:
        if body.dont_know:
            return answer_dont_know(lesson_dir, body.question_id)
        if body.choice is None:
            raise ApiError(422, "validation_error", "Per un quiz indica l'opzione scelta (choice).")
        try:
            return answer_quiz(lesson_dir, body.question_id, body.choice)
        except ValueError as exc:
            raise ApiError(422, "validation_error", str(exc))
    if body.skip_followup:
        from rt.services.recall_service import skip_recall_followup
        parte_mancante = skip_recall_followup(lesson_dir, body.question_id, force_mock=body.mock, actor=actor,
                                              generate_variants=not daily_review)
        return JSONResponse(status_code=200, content={"message": "Approfondimento saltato.", "parte_mancante": parte_mancante})
    answer_text = "[Non lo so]" if body.dont_know else (body.answer or "").strip()
    if not answer_text:
        raise ApiError(422, "validation_error", "Scrivi una risposta.")
    payload = {"question_id": body.question_id, "answer": answer_text, "mock": body.mock,
               "is_followup": body.is_followup}
    if daily_review:
        payload["generate_variants"] = False
    round_num = _vasta_round_for_payload(lesson_dir, question, body.round)
    if round_num is not None:
        payload["round"] = round_num
    accepted = enqueue_job("recall_evaluate", lesson_dir, payload, actor)
    return JSONResponse(status_code=202, content=accepted)


@router.post("/lessons/{lesson_id}/recall/transcribe", response_model=schemas.RecallTranscribeResponse,
             summary="Trascrive un audio vocale per la risposta del ripasso")
async def transcribe_recall_audio(
    lesson_id: int,
    _lesson_dir: LessonDir,
    _actor: Actor,
    audio: UploadFile = File(...),
):
    from rt.services.study_chat_service import transcribe_audio

    try:
        raw = await audio.read(MAX_RECALL_AUDIO_BYTES + 1)
        if len(raw) > MAX_RECALL_AUDIO_BYTES:
            raise ApiError(413, "payload_too_large", "File audio troppo grande.")
        text = await run_in_threadpool(transcribe_audio, raw, audio.filename)
        return {"text": text}
    finally:
        await audio.close()


@router.post("/lessons/{lesson_id}/recall/answer-voice", response_model=schemas.JobAccepted, status_code=202,
             summary="Risposta vocale a una domanda aperta: trascrizione e valutazione in un job")
def answer_voice(lesson_id: int, lesson_dir: LessonDir, actor: Actor,
                 question_id: str = Form(...), audio: UploadFile = File(...), mock: bool = Form(False),
                 is_followup: bool = Form(False), round: Optional[int] = Form(None)):
    from rt.api.routers.jobs import _save_uploads, _upload_dir, _with_upload_cleanup
    from rt.services.recall_service import find_question
    question = find_question(lesson_dir, question_id)
    if question is None or question.type.value == "quiz":
        raise ApiError(404, "question_not_found", "Domanda aperta inesistente.")
    target = _upload_dir()
    round_num = _vasta_round_for_payload(lesson_dir, question, round)

    def _go():
        path = _save_uploads([audio], VOICE_SUFFIXES, target)[0]
        payload = {"question_id": question_id, "audio_path": path,
                   "mock": mock, "upload_dir": target,
                   "is_followup": is_followup}
        if round_num is not None:
            payload["round"] = round_num
        return enqueue_job("recall_evaluate", lesson_dir, payload, actor)
    return _with_upload_cleanup(target, _go)


@router.post("/lessons/{lesson_id}/recall/vote", response_model=schemas.Message, summary="Voto su una domanda (👍 👎 ⚡)")
def vote(lesson_id: int, body: schemas.RecallVote, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_service import vote_question
    try:
        vote_question(lesson_dir, body.question_id, body.vote, reasons=body.reasons, comment=body.comment)
    except ValueError as exc:
        raise ApiError(404, "question_not_found", str(exc))
    return {"message": "Voto registrato."}


@router.post("/lessons/{lesson_id}/recall/regenerate", response_model=schemas.JobAccepted, status_code=202,
             summary="Commenta e rigenera la domanda dalle sue unità (job recall_regenerate)")
def regenerate_question(lesson_id: int, body: schemas.RecallRegenerate, lesson_dir: LessonDir, actor: Actor):
    from rt.services.recall_service import find_question, vote_question
    _require_draft(lesson_dir)
    question = find_question(lesson_dir, body.question_id)
    if question is None:
        raise ApiError(404, "question_not_found", "Domanda inesistente.")
    accepted = enqueue_job("recall_regenerate", lesson_dir, body.model_dump(), actor)
    vote_question(lesson_dir, question.id, 'down', reasons=question.discard_reasons, comment=body.comment)
    return accepted


@router.post("/lessons/{lesson_id}/recall/seen", response_model=schemas.Message,
             summary="Segna come vista la valutazione di una risposta aperta")
def seen(lesson_id: int, body: schemas.RecallSkip, lesson_dir: LessonDir, actor: Actor, daily_review: bool = False):
    from rt.services.recall_editing import mark_answer_seen
    mark_answer_seen(lesson_dir, body.question_id, actor=actor, generate_variants=not daily_review)
    return {"message": "Valutazione vista."}


@router.post("/lessons/{lesson_id}/recall/skip", response_model=schemas.Message, summary="Salta una domanda (torna in coda)")
def skip(lesson_id: int, body: schemas.RecallSkip, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_service import skip_question
    skip_question(lesson_dir, body.question_id)
    return {"message": "Domanda rimessa in coda."}


# ---------------------------------------------------------------- sessioni

@router.get("/recall/daily", response_model=schemas.DailyReview, summary="Domande da ripassare oggi")
def daily(_actor: Actor, materia: Optional[str] = Query(None)):
    from rt.services.recall_daily import daily_review
    return daily_review(materia)


@router.get("/recall/daily/questions", response_model=schemas.DailyQuestionSearch,
            summary="Domande di tutte le lezioni, con i filtri della pagina Domande")
def daily_questions(_actor: Actor,
                    visibility: Literal["seen", "unseen", "all"] = Query("all", description="Già poste, da porre o tutte"),
                    schedule: Literal["due", "all"] = Query("all", description="Solo in scadenza o tutte"),
                    outcome: Literal["sbagliata", "corretta", "all"] = Query("all", description="Esito dell'ultima risposta"),
                    q: str = Query("", max_length=500, description="Testo nella domanda, nelle alternative o nelle tue risposte"),
                    texts: bool = Query(False, description="Anche alternative e tue risposte, per la ricerca della pagina Domande")):
    from rt.services.recall_daily import search_questions
    return search_questions(visibility=visibility, schedule=schedule, outcome=outcome, text=q, texts=texts)


_ReviewScope = Query(min_length=1, max_length=100, description="«pagina», o lezione:unità per il ripasso dello Studio")


@router.get("/recall/review", response_model=schemas.SharedReview, summary="Ripasso aperto, da riprendere su un altro dispositivo")
def get_shared_review(_actor: Actor, scope: str = _ReviewScope):
    from rt.services import shared_review
    return shared_review.read(scope)


@router.put("/recall/review", response_model=schemas.SharedReview, summary="Salva il ripasso aperto per gli altri dispositivi")
def put_shared_review(body: schemas.SharedReviewSave, _actor: Actor, scope: str = _ReviewScope):
    from rt.services import shared_review
    return shared_review.save(scope, body.client, body.base, body.review)


@router.post("/lessons/{lesson_id}/recall/daily/{question_id}/start", response_model=schemas.RecallQuestion,
             summary="Apri una domanda del ripasso giornaliero")
def daily_start(lesson_id: int, question_id: str, lesson_dir: LessonDir, actor: Actor,
                practice: bool = Query(False, description="Domanda scelta dai filtri: si apre anche se non è in scadenza"),
                refill: bool = Query(False, description="Ripasso delle domande da porre della lezione: alla soglia accoda "
                                                        "recall_refill, e converte le vaste di vecchio formato")):
    from rt.services.recall_daily import update_daily_question
    from rt.services.recall_service import question_resume_view
    question = update_daily_question(lesson_id, lesson_dir, question_id, practice=practice)
    if refill:
        from rt.services.recall_vasta_split import maybe_enqueue_vasta_split
        maybe_enqueue_vasta_split(lesson_dir, actor=actor)
        _refill_later(lesson_dir, question, False, actor)
    return question_resume_view(lesson_dir, question, actor)


@router.post("/lessons/{lesson_id}/recall/daily/{question_id}/postpone", status_code=204,
             summary="Rimanda a domani una domanda del ripasso giornaliero")
def daily_postpone(lesson_id: int, question_id: str, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_daily import update_daily_question
    update_daily_question(lesson_id, lesson_dir, question_id, postpone=True)


def _session_error(exc) -> ApiError:
    status = 404 if exc.code in ("no_active_session", "session_not_found") else 409
    return ApiError(status, exc.code, str(exc))


@router.get("/lessons/{lesson_id}/recall/session", response_model=schemas.RecallSessionState,
            summary="Sessione in corso e ultimo riepilogo")
def session_state(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_sessions import WEB, last_ended_web_session, list_sessions
    web = list_sessions(channel=WEB, lesson_dir=lesson_dir)
    return {"web": web[0] if web else None, "last": last_ended_web_session(lesson_dir)}


@router.post("/lessons/{lesson_id}/recall/session/end", response_model=schemas.RecallSessionInfo,
             summary="Termina la sessione in corso nella web app e ne salva il riepilogo (404 se non ce n'è una)")
def end_session(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.recall_sessions import RecallSessionError, end_web_session
    try:
        return end_web_session(lesson_dir)
    except RecallSessionError as exc:
        raise _session_error(exc)


# ---------------------------------------------------------------- recall per materia

def _subject_call(fn, *args, **kwargs):
    from rt.services.recall_sessions import RecallSessionError
    from rt.services.recall_subject import NO_SUBJECT
    try:
        return fn(*args, **kwargs)
    except RecallSessionError as exc:
        if exc.code == NO_SUBJECT:
            raise ApiError(422, "validation_error", str(exc))
        raise _session_error(exc)


@router.get("/recall/subjects", response_model=List[schemas.SubjectRecall],
            summary="Pool di domande di ogni lezione, per materia, e sessioni per materia in corso")
def subjects(_actor: Actor):
    from rt.services.recall_subject import recall_by_subject
    return recall_by_subject()


@router.get("/recall/subject", response_model=schemas.SubjectRecallState,
            summary="Lezioni di una materia con il loro pool, sessione per materia in corso e ultimo riepilogo")
def subject_state(actor: Actor, materia: str = Query(..., description="Materia, come nelle lezioni, oppure GIORNO:<AAAA-MM-GG> per le lezioni di un giorno, "
                                                                 "o LEZIONI:<id>,<id> per una selezione")):
    from rt.services.recall_subject import subject_overview
    from rt.services.recall_vasta_split import maybe_enqueue_vasta_split_for_subject
    res = _subject_call(subject_overview, materia)
    maybe_enqueue_vasta_split_for_subject(materia, actor=actor)
    return res


@router.post("/recall/subject/next", response_model=schemas.SubjectQuestion,
             summary="Prossima domanda del tipo scelto fra tutte le lezioni della materia, a turno; alla soglia accoda "
                     "un job recall_refill per la lezione (404 se nessuna lezione ha domande: usa /recall/subject/generate)")
def subject_next(actor: Actor, materia: str = Query(...),
                 qtype: schemas.NextQuestionType = Query("quiz", description="Tipo, oppure mista (tutti a turno)"),
                 order: Literal["mescolato", "alternato", "sequenziale", "casuale"] = Query("mescolato"),
                 exclude: Optional[str] = Query(None, description="Domanda appena saltata, come <id lezione>:<id domanda>"),
                 questions: Optional[str] = Query(None, description="Solo queste domande (ripasso mirato), come <id lezione>:<id domanda> separate da virgola"),
                 mock: bool = Query(False, description="Rifornimento del pool in mock")):
    from rt.services.pipeline_service import lesson_title
    from rt.services.recall_service import question_resume_view
    from rt.services.recall_subject import next_subject_question, parse_question_keys
    from rt.services.recall_vasta_split import maybe_enqueue_vasta_split_for_subject
    if qtype != "mista" and qtype not in {t['id'] for t in recall_types(actor, lesson_id=None, materia=materia)}:
        raise ApiError(422, "validation_error", "Tipo di domanda non disponibile nella materia.")
    maybe_enqueue_vasta_split_for_subject(materia, force_mock=mock, actor=actor)
    picked = _subject_call(next_subject_question, materia, qtype, order=order, exclude=exclude,
                           only=parse_question_keys(questions))
    if picked is None:
        raise ApiError(404, "no_questions", "Nessuna domanda di questo tipo da porre nelle lezioni della materia: generane altre.")
    if questions is None:  # il ripasso mirato non genera domande nuove
        _refill_later(picked["lesson_dir"], picked["question"], mock, actor)
    title = lesson_title(picked["lesson_dir"])
    q_view = question_resume_view(picked["lesson_dir"], picked["question"], actor)
    q_view["lesson_title"] = title
    return {"lesson_id": picked["lesson_id"], "lesson_title": title, "question": q_view}


@router.post("/recall/subject/end", response_model=schemas.RecallSessionInfo,
             summary="Termina la sessione per materia e ne salva il riepilogo (404 se non ce n'è una)")
def subject_end(_actor: Actor, materia: str = Query(...)):
    from rt.services.recall_subject import end_subject_session
    return _subject_call(end_subject_session, materia)


@router.post("/recall/subject/generate", response_model=schemas.SubjectGenerateAccepted, status_code=202,
             summary="Pool per le lezioni pronte della materia che non hanno ancora domande (un job per lezione)")
def subject_generate(actor: Actor, materia: str = Query(...), mock: bool = Query(False)):
    from rt.services.recall_subject import lessons_without_reserve
    lessons = _subject_call(lessons_without_reserve, materia)
    return {"jobs": [enqueue_job("recall_generate", s["path"], {"force_mock": mock}, actor) for s in lessons]}
