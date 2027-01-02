"""
rt.services.api_jobs
Tipi di job usati dall'API (fase E) oltre a quelli standard di rt/services/job_handlers.py:
rewrite di una sola unità, batch e rifornimento del recall, valutazione di una risposta aperta,
revisione dell'outline, prova di una credenziale, importazione di archivi ZIP di lezioni,
esportazione di un topic Telegram. Ogni handler chiama i servizi o le funzioni del motore che
usa la CLI per lo stesso comando, così il risultato è identico. Un tipo già registrato non
viene sostituito. Ai tipi che ricevono file caricati via API (run_pipeline, ingest_audio,
add_images, import_lesson_zips) si aggiunge la pulizia della cartella di upload.
"""
import os
from typing import Any, Callable, Dict, Optional

from pydantic import BaseModel

from rt.services.context import RunContext
from rt.services.jobs import JobInfo, JobState, json_safe
from rt.services.worker import JobOutcome, _HANDLERS, register_handler
from rt.storage import fs

REWRITE_UNIT = "rewrite_unit"
REVIEW_UNIT = "review_unit"
REVIEW_PART = "review_part"
RECALL_BATCH = "recall_batch"
RECALL_EVALUATE = "recall_evaluate"
RECALL_REFILL = "recall_refill"
RECALL_VASTA_SPLIT = "recall_vasta_split"
OUTLINE_REVISION = "outline_revision"
CREDENTIAL_TEST = "credential_test"
IMPORT_LESSON_ZIPS = "import_lesson_zips"
EXPORT_LESSONS = "export_lessons"
UPDATE_LESSON = "update_lesson"
INGEST_NOTES = "ingest_notes"
UNIT_RELEVANCE = "unit_relevance"
STUDY_NOTE = "study_note"
UPLOAD_JOB_TYPES = ("run_pipeline", "ingest_audio", "ingest_sources", "add_images", IMPORT_LESSON_ZIPS)


def _done(result: Dict[str, Any], lesson_path=None) -> JobOutcome:
    return JobOutcome(state=JobState.SUCCEEDED, result=json_safe(result), lesson_path=lesson_path)


def update_lesson_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.pipeline.source_update import run_source_update
    from rt.pipeline.build import write_automatic_documents
    from rt.core.update_history import refresh_current_version
    from rt.pipeline.unit_media import context_scope
    with ctx.activate(), context_scope(job.lesson_path, job.payload.get("unit_media", True) is not False):
        result = run_source_update(job.lesson_path, mode=job.payload.get("mode", "extend"),
                                   mock=bool(job.payload.get("mock")), ctx=ctx,
                                   reingest=bool(job.payload.get("reingest")),
                                   with_review=bool(job.payload.get("with_review")),
                                   resume=bool(job.payload.get("resume")),
                                   media_sources=job.payload.get("media_sources") or None)
        applied = result.get("applied_options") or job.payload
        if not applied.get("reingest") and not applied.get("with_review"):
            write_automatic_documents(job.lesson_path)
            refresh_current_version(job.lesson_path)
    return _done(result, lesson_path=job.lesson_path)


def restore_version_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.core.update_history import restore_version
    with ctx.activate():
        ctx.check_cancelled()
        result = restore_version(job.lesson_path, job.payload["version"])
    return _done(result, lesson_path=job.lesson_path)


def ingest_notes_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.notes_lesson_service import create_notes_lesson
    from rt.services.job_handlers import pipeline_options, outcome_from_pipeline
    from rt.services.pipeline_service import build_notifiers, run_pipeline
    options = job.payload.get("options") or {}
    lesson = job.lesson_path if job.lesson_path and fs.isdir(job.lesson_path) else create_notes_lesson(
        job.payload["text"], **{name: options.get(name, "")
        for name in ("date", "materia", "docente", "ora", "commento_ia", "dest_dir")})
    ctx.lesson_dir = lesson
    ctx.progress("setup", message="Lezione creata", lesson_dir=lesson)
    from rt.services.materials_lesson_service import finish_import, link_imported_lesson
    # Come ingest_sources: l'ora del calendario si collega appena la lezione esiste, anche se
    # poi la pipeline si ferma (altrimenti l'ora resta "da registrare" e un nuovo import
    # trova la lezione già esistente).
    link_imported_lesson(lesson, job.payload.get("calendar_entry_id"), job.payload.get("calendar_date"),
                         job.payload.get("calendar_materia"), job.payload.get("calendar_start"))
    if job.payload.get("run"):
        return finish_import(outcome_from_pipeline(run_pipeline([lesson], pipeline_options(options), ctx, build_notifiers())), job.payload)
    return finish_import(_done({"status": "setup_completato", "lesson_dir": lesson}, lesson_path=lesson), job.payload)


def ingest_sources_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.materials_lesson_service import create_source_lesson, finish_import, link_imported_lesson
    from rt.services.job_handlers import pipeline_options, outcome_from_pipeline
    from rt.services.pipeline_service import build_notifiers, run_pipeline
    from rt.pipeline.prepare import run_prepare
    options = job.payload.get("options") or {}
    lesson = job.lesson_path if job.lesson_path and fs.isdir(job.lesson_path) else create_source_lesson(
        **{name: job.payload.get(name) for name in ("audio", "materiali", "appunti", "principale", "allega_materiali", "unisci", "opzioni")
           if job.payload.get(name) is not None},
        **{name: options.get(name, "") for name in ("date", "materia", "docente", "ora", "commento_ia", "dest_dir")})
    ctx.lesson_dir, ctx.force_mock = lesson, bool(options.get("mock"))
    ctx.progress("setup", message="Lezione creata", lesson_dir=lesson)
    link_imported_lesson(lesson, job.payload.get("calendar_entry_id"), job.payload.get("calendar_date"),
                         job.payload.get("calendar_materia"), job.payload.get("calendar_start"))
    with ctx.activate():
        run_prepare(lesson, ctx=ctx)
        if job.payload.get("run"):
            outcome = outcome_from_pipeline(run_pipeline([lesson], pipeline_options(options), ctx, build_notifiers()))
        else:
            outcome = _done({"status": "setup_completato", "lesson_dir": lesson}, lesson_path=lesson)
    return finish_import(outcome, job.payload)


def rewrite_unit_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Come 'rt rewrite <cartella> --unit <id>'."""
    from rt.pipeline.rewrite import run_rewrite
    from rt.services.prompt_settings import extra_scope
    opts = job.payload.get("options") or {}
    extra = str(job.payload.get("extra_prompt") or "").strip()
    # Istruzioni nuove: l'unità va riscritta anche se l'impronta dice che è già valida.
    force, mock = bool(opts.get("force")) or bool(extra), bool(opts.get("mock"))
    ctx.lesson_dir, ctx.force, ctx.force_mock = job.lesson_path, force, mock
    from rt.pipeline.unit_failures import raise_if_incomplete
    results = []
    from rt.pipeline.unit_media import context_scope
    with extra_scope(job.lesson_path, "rewrite", job.payload), ctx.activate(), \
            context_scope(job.lesson_path, job.payload.get("unit_media", True) is not False):
        for unit in job.payload.get("units") or [job.payload["unit"]]:
            res = run_rewrite(job.lesson_path, target_unit_id=unit, force=force, force_mock=mock, ctx=ctx)
            raise_if_incomplete("rewrite", res)
            results.append({"unit": unit, "result": res})
        from rt.services.pipeline_service import automatic_enrichment
        automatic_enrichment(job.lesson_path, mock, ctx)
    return _done({"phase": "rewrite", "units": results}, lesson_path=job.lesson_path)


def _run_parallel_review_items(
    work: list,
    unit_id_fn,
    run_fn,
    pending: list[str],
    ctx: RunContext,
    parallel: int,
) -> dict[int, dict]:
    """Esegue in parallelo (fino a parallel worker) le unità/parti di una verifica manuale,
    emettendo ReviewUnitStarted/ReviewUnitDone e restituendo i risultati indicizzati."""
    from rt.llm.errors import DeferredCall, DeferredPhase
    from rt.pipeline.review import _parallel_units
    from rt.services.context import RunCancelled
    from rt.services.events import ReviewUnitDone, ReviewUnitStarted

    results_by_idx: dict[int, dict] = {}
    running: list[str] = []
    deferred_calls: list[BaseException] = []
    fatal_error: Optional[BaseException] = None

    def invoke(idx: int, item):
        try:
            return idx, unit_id_fn(item), run_fn(item), None
        except Exception as exc:  # noqa: BLE001
            return idx, unit_id_fn(item), None, exc

    def started(entry):
        _, item = entry
        uid = unit_id_fn(item)
        running.append(uid)
        ctx.emit(ReviewUnitStarted(unit_id=uid, pending_units=pending.copy(), running_units=running.copy()))

    ctx.check_cancelled()
    for idx, uid, res, exc in _parallel_units(
        work,
        invoke,
        max(1, parallel),
        lambda: fatal_error is not None or bool(ctx.cancel_token.cancelled),
        started,
    ):
        if uid in running:
            running.remove(uid)
        if exc is not None:
            if isinstance(exc, (DeferredCall, DeferredPhase)):
                deferred_calls.append(exc)
                if uid in pending:
                    pending.remove(uid)
                continue
            if isinstance(exc, RunCancelled) and ctx.cancel_token.cancelled:
                continue
            fatal_error = fatal_error or exc
            continue
        results_by_idx[idx] = res
        if uid in pending:
            pending.remove(uid)
        ctx.emit(ReviewUnitDone(unit_id=uid, issues=res.get("issues", 0), pending_units=pending.copy(), running_units=running.copy()))

    ctx.check_cancelled()
    if fatal_error is not None:
        raise fatal_error
    if deferred_calls:
        from rt.llm.deferred import raise_deferred_phase
        raise_deferred_phase(deferred_calls, phase="review")
    return results_by_idx


def review_unit_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.core.config import load_config
    from rt.pipeline.review import run_review_unit
    from rt.services.prompt_settings import extra_scope
    from rt.pipeline.rewrite import load_draft
    present = {unit.unit_id for unit in load_draft(job.lesson_path).units}
    from rt.services.events import ReviewUnitsQueued, ReviewUnitDone
    units = list(job.payload.get("units") or [job.payload["unit"]])
    pending = units.copy()
    options = job.payload.get("options") or {}
    if options.get("include_excluded") and len(pending) != 1:
        raise ValueError("L'esclusione si può ignorare solo per una singola unità.")
    ctx.emit(ReviewUnitsQueued(pending_units=pending.copy()))
    results_by_idx: dict[int, dict] = {}
    work = []
    with extra_scope(job.lesson_path, "review", job.payload), ctx.activate():
        for idx, unit in enumerate(units):
            ctx.check_cancelled()
            if unit not in present:
                results_by_idx[idx] = {"unit": unit, "status": "skipped", "reason": "Unità non presente nella bozza"}
                pending.remove(unit)
                ctx.emit(ReviewUnitDone(unit_id=unit, issues=0, pending_units=pending.copy()))
            else:
                work.append((idx, unit))
        if work:
            parallel = getattr(load_config().review, "parallel_units", 4)
            results_by_idx.update(_run_parallel_review_items(
                work,
                lambda u: u,
                lambda unit: run_review_unit(
                    job.lesson_path, unit,
                    force_mock=bool(options.get("mock")),
                    parent_context=bool(job.payload.get("parent_context")),
                    force=bool(job.payload.get("force") or options.get("force")),
                    **{name: True for name in ("skip_prefilter", "include_excluded") if options.get(name)},
                ),
                pending,
                ctx,
                parallel,
            ))
    results = [results_by_idx[i] for i in range(len(units))]
    if len(units) > 1:  # una sola unità si verifica in pochi secondi: niente notifica
        from rt.services.pipeline_service import _pending, build_notifiers, notify_review_completed
        notify_review_completed(job.lesson_path, len(_pending(job.lesson_path)), ctx, build_notifiers())
    return _done({"phase": "review", "units": results}, lesson_path=job.lesson_path)


def review_part_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.core.config import load_config
    from rt.pipeline.review import run_review_part
    from rt.services.events import ReviewUnitsQueued
    ctx.lesson_dir = job.lesson_path
    parts = list(job.payload["parts"])
    pending = [part["unit_id"] for part in parts]
    ctx.emit(ReviewUnitsQueued(pending_units=pending.copy()))
    force_mock = ctx.force_mock or bool((job.payload.get("options") or {}).get("mock"))
    with ctx.activate():
        parallel = getattr(load_config().review, "parallel_units", 4)
        results_by_idx = _run_parallel_review_items(
            list(enumerate(parts)),
            lambda part: part["unit_id"],
            lambda part: run_review_part(job.lesson_path, part, force_mock=force_mock),
            pending,
            ctx,
            parallel,
        )
    results = [results_by_idx[i] for i in range(len(parts))]
    if len(parts) > 1:  # una sola unità si verifica in pochi secondi: niente notifica
        from rt.services.pipeline_service import _pending, build_notifiers, notify_review_completed
        notify_review_completed(job.lesson_path, len(_pending(job.lesson_path)), ctx, build_notifiers())
    return _done({"issues": sum(row["issues"] for row in results), "units": results}, lesson_path=job.lesson_path)


def study_note_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.pipeline.study_notes import run_study_note
    ctx.lesson_dir = job.lesson_path
    with ctx.activate():
        ctx.check_cancelled()
        options = job.payload.get("options") or {}
        force_mock = ctx.force_mock or bool(options.get("mock"))
        result = run_study_note(
            lesson_dir=job.lesson_path,
            unit_id=job.payload["unit_id"],
            kind=job.payload["kind"],
            anchor=job.payload["anchor"],
            request=job.payload.get("request", ""),
            lesson_id=job.payload.get("lesson_id"),
            force_mock=force_mock,
        )
    return _done(result, lesson_path=job.lesson_path)


def _cleanup_upload(payload: Dict[str, Any]) -> None:
    """I file caricati via API stanno in una cartella temporanea (<radice>/.rt/uploads/<id>):
    a job concluso l'audio o le immagini sono già copiati nella lezione."""
    upload_dir = payload.get("upload_dir")
    if upload_dir and os.path.basename(os.path.dirname(upload_dir)) == "uploads":
        fs.rmtree(upload_dir, ignore_errors=True)


def with_upload_cleanup(handler: Callable[[JobInfo, RunContext], JobOutcome]):
    """Pulisce la cartella di upload quando il job finisce (non se si ferma su una decisione:
    i file servono ancora alla ripresa; non se fallisce: servono a 'Riprova', e li pulisce il
    job ripreso quando finisce, o sweep_stale_uploads dopo UPLOAD_MAX_AGE_DAYS)."""
    def wrapped(job: JobInfo, ctx: RunContext) -> JobOutcome:
        from rt.services.context import RunCancelled
        try:
            outcome = handler(job, ctx)
        except RunCancelled:
            _cleanup_upload(job.payload)
            raise
        if outcome.state not in (JobState.WAITING_FOR_DECISION, JobState.WAITING_FOR_PROVIDER):
            _cleanup_upload(job.payload)
        return outcome
    wrapped.upload_cleanup = True
    return wrapped


UPLOAD_MAX_AGE_DAYS = 7


def sweep_stale_uploads(uploads_root: str, queue, max_age_days: float = UPLOAD_MAX_AGE_DAYS) -> int:
    """Cancella le cartelle di upload più vecchie di max_age_days che nessun job attivo usa
    (restano quelle dei job falliti non ripresi). Restituisce quante ne ha cancellate."""
    import time
    from rt.services.jobs import ACTIVE_STATES
    if not fs.isdir(uploads_root):
        return 0
    in_use = {os.path.abspath(j.payload.get("upload_dir")) for j in queue.list(state=list(ACTIVE_STATES), limit=500)
              if j.payload.get("upload_dir")}
    cutoff = time.time() - max_age_days * 86400
    removed = 0
    for name in os.listdir(uploads_root):
        path = os.path.abspath(os.path.join(uploads_root, name))
        if path in in_use or not os.path.isdir(path) or os.path.getmtime(path) > cutoff:
            continue
        fs.rmtree(path, ignore_errors=True)
        removed += 1
    return removed


def recall_batch_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Altre domande di un tipo da unità selezionate scelte casualmente (come il rifornimento del pool)."""
    from rt.core.config import load_config
    from rt.pipeline.recall import generate_recall_batch, load_fewshot_examples
    from rt.services.recall_service import recall_overview
    from rt.services.recall_units import unit_rows
    from rt.services.events import Notice
    p = job.payload
    from rt.services.custom_question_types import resolve_type, type_key
    qtype = resolve_type(p["qtype"])
    cfg = load_config()
    raw_count = p.get("count")
    count = int(raw_count) if raw_count is not None else None
    examples = load_fewshot_examples(qtype, state_dir=cfg.telegram.state_dir)
    with ctx.activate():
        summary = {}
        generated = generate_recall_batch(job.lesson_path, qtype, count, examples, force_mock=bool(p.get("mock")),
                                          regenerate=True, shuffle=True, progress=recall_progress(ctx),
                                          unit_ids=p.get("unit_ids"),
                                          instructions=p.get("instructions"),
                                          selection=p.get("selection"), summary=summary)
        ctx.emit(Notice(message=recall_generation_notice(summary, count, len(generated))))
    return _done({**recall_overview(job.lesson_path), "generated": len(generated)}, lesson_path=job.lesson_path)


def recall_generation_notice(summary, requested, generated):
    if requested is None:
        message = f"Generate {generated} {'domanda' if generated == 1 else 'domande'}"
        if generated == 0:
            reason = ("raggiunto il limite di tre passaggi" if summary.get('stop_reason') == 'max_rounds'
                      else "il modello non ha trovato altri contenuti utili")
            message += f": {reason}"
    else:
        message = f"Generate {generated} su {requested}"
        if generated < requested:
            reason = ("raggiunto il limite di tre passaggi" if summary.get('stop_reason') == 'max_rounds'
                      else "il modello non ha trovato altri contenuti utili")
            message += f": {reason}"
    message += "."
    tail = []
    discarded = summary.get('local_discarded', 0) + summary.get('presave_discarded', 0)
    if discarded:
        tail.append(f"{discarded} {'scartata' if discarded == 1 else 'scartate'} dai controlli")
    failed = summary.get('verification_discarded', 0)
    if failed:
        tail.append(f"{failed} {'variante non ha' if failed == 1 else 'varianti non hanno'} superato la verifica")
    if tail:
        message += " " + ", ".join(tail) + "."
    return message


def recall_progress(ctx: RunContext):
    """Avanzamento della generazione delle domande negli eventi del job (fase "recall")."""
    def report(current, total, message, **unit):
        ctx.progress("recall", current, total, message=message, **unit)
    return report


def _recall_message(head: str, generated: int, rows: list) -> str:
    message = head
    if not generated:
        message += " Non sono state trovate altre domande pertinenti."
    selected = sum(1 for row in rows if row["selected"])
    if rows and selected < len(rows):
        message += f" Unità selezionate: {selected} di {len(rows)}."
    return message


MOCK_VOICE_TRANSCRIPT = "Risposta vocale di prova (trascrizione mock)."
NO_SPEECH = "Nessun parlato rilevato nella registrazione."


def recall_evaluate_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Valuta una risposta aperta (scritta o vocale) e la salva, come il recall da terminale."""
    from rt.services.recall_service import handle_recall_answer
    p = job.payload
    is_followup = bool(p.get("is_followup", False))
    answer, is_voice = p.get("answer") or "", False
    if p.get("audio_path"):
        if p.get("mock"):
            answer = MOCK_VOICE_TRANSCRIPT  # in mock niente STT: il file resta solo una prova
        else:
            from rt.core.config import load_config
            from rt.core.recall_stt import transcribe_voice_answer
            answer = transcribe_voice_answer(p["audio_path"], load_config().telegram.recall.stt_engine)
        is_voice = True
        _cleanup_upload(p)
        if not answer.strip():
            # Registrazione muta (microfono spento, solo rumore): niente valutazione né risposta salvata.
            raise ValueError(NO_SPEECH)
    evaluation = handle_recall_answer(
        job.lesson_path,
        p["question_id"],
        answer,
        is_voice=is_voice,
        force_mock=bool(p.get("mock")),
        mark_answered=is_followup,
        is_followup=is_followup,
        round_num=p.get("round"),
        actor=job.created_by or "system",
        generate_variants=p.get("generate_variants", True),
    )
    if evaluation is None:
        raise ValueError("Domanda inesistente o a scelta multipla.")
    vasta_result = getattr(evaluation, "vasta_result", None)
    if vasta_result is not None:
        return _done({
            "question_id": p["question_id"],
            "answer": answer,
            "evaluation": str(evaluation),
            **vasta_result,
        }, lesson_path=job.lesson_path)
    return _done({
        "question_id": p["question_id"],
        "answer": answer,
        "evaluation": str(evaluation),
        "outcome": getattr(evaluation, "outcome", None),
        "correttezza": getattr(evaluation, "correttezza", None),
        "completezza": getattr(evaluation, "completezza", None),
        "attinenza": getattr(evaluation, "attinenza", None),
        "domanda_followup": getattr(evaluation, "domanda_followup", None),
        "is_followup": is_followup,
    }, lesson_path=job.lesson_path)


def recall_regenerate_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.recall_regeneration import regenerate
    from rt.services.recall_service import question_view
    with ctx.activate():
        question = regenerate(job.lesson_path, job.payload['question_id'], job.payload['comment'],
                              job_id=job.id, force_mock=bool(job.payload.get('mock')))
    return _done({'question': question_view(question)}, lesson_path=job.lesson_path)


def recall_comment_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Riscrive solo il commento dell'IA di una domanda, lasciandola com'è (4.2.2b3)."""
    from rt.services.recall_editing import regenerate_comment
    from rt.services.recall_service import question_view
    with ctx.activate():
        question = regenerate_comment(job.lesson_path, job.payload['question_id'],
                                      force_mock=bool(job.payload.get('mock')))
    return _done({'question': question_view(question, reveal=True)}, lesson_path=job.lesson_path)


def recall_refill_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Rifornisce il pool di un tipo arrivato alla soglia (dopo una domanda mostrata)."""
    from rt.pipeline.recall_special import generate_template_variants_if_due
    from rt.services.recall_service import recall_overview, refill_active_type_if_low
    p = job.payload
    with ctx.activate():
        if p.get("template_id"):
            generate_template_variants_if_due(
                job.lesson_path,
                p["template_id"],
                force_mock=bool(p.get("mock")),
            )
        else:
            refill_active_type_if_low(
                job.lesson_path,
                p["qtype"],
                force_mock=bool(p.get("mock")),
                progress=recall_progress(ctx),
            )
    return _done(recall_overview(job.lesson_path), lesson_path=job.lesson_path)


def recall_vasta_split_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Converte in background le vaste esistenti senza punti."""
    from rt.services.recall_vasta_split import split_legacy_vasta
    p = job.payload or {}
    with ctx.activate():
        res = split_legacy_vasta(job.lesson_path, force_mock=bool(p.get("mock")))
    return _done(res, lesson_path=job.lesson_path)


def unit_relevance_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Come 'rt relevance': etichette JEV per le unità nuove o cambiate (force: tutte)."""
    from rt.services.unit_relevance import list_units, refresh
    with ctx.activate():
        refresh(job.lesson_path, force_mock=bool(job.payload.get("mock")), ctx=ctx,
                force=bool(job.payload.get("force")))
    overview = list_units(job.lesson_path)
    return _done({"mode": overview["mode"], "units": len(overview["units"]),
                  "errors": sum(1 for unit in overview["units"] if unit.get("error")),
                  "excluded": sum(1 for unit in overview["units"] if unit["effective"] != "didactic")},
                 lesson_path=job.lesson_path)


def outline_revision_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.outline_service import get_outline_review, request_outline_revision
    ctx.force_mock = bool(job.payload.get("mock"))
    res = request_outline_revision(job.lesson_path, job.payload["feedback"], ctx=ctx)
    return _done({"result": res, "outline": get_outline_review(job.lesson_path)}, lesson_path=job.lesson_path)


class _Ping(BaseModel):
    ok: bool


def credential_test_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Chiamata minima al provider con una credenziale: esito sanificato, mai la chiave."""
    p = job.payload
    if p.get("mock"):
        return _done({"ok": True, "credential": p["credential"], "message": "Mock: nessuna chiamata di rete."})
    from rt.core.config import load_config
    from rt.llm.client import LLMClient
    from rt.services.settings_service import general_config_path, _read_yaml
    load_config()  # registra le credenziali dichiarate
    declared = {c.get("name"): c for c in _read_yaml(general_config_path(None)).get("credentials") or []
                if isinstance(c, dict)}
    provider = p.get("provider") or (declared.get(p["credential"]) or {}).get("provider")
    try:
        LLMClient(interactive=True).call_structured(
            prompt='Rispondi con {"ok": true}.', system_prompt="Rispondi solo con JSON.",
            response_model=_Ping, job_name="outline", max_retries=0,
            override_provider=provider, override_model=p["model"], override_base_url=p.get("base_url") or None,
            override_credential=p["credential"], stream=False, show_monitor=False,
        )
    except Exception as exc:  # noqa: BLE001 - l'esito è il risultato del job
        from rt.services.context import _sanitize
        return _done({"ok": False, "credential": p["credential"], "message": _sanitize(f"{type(exc).__name__}: {exc}")[:500]})
    return _done({"ok": True, "credential": p["credential"], "message": "Credenziale valida."})


def import_lesson_zips_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Importa gli archivi ZIP completi caricati via API, uno alla volta: un archivio rifiutato
    (anche già alla richiesta, per nome o firma) non ferma gli altri. Il risultato elenca per
    ogni file l'esito e l'id della lezione creata. Una lezione che l'utente ha già finisce tra
    i conflitti ("conflict") con i dati delle due lezioni: l'interfaccia chiede cosa fare e
    rimanda l'archivio con la scelta (decisions: rimpiazza o tieni entrambe)."""
    import zipfile
    from rt.services.context import RunCancelled, _sanitize
    from rt.services.errors import ServiceError
    from rt.services.lesson_import_service import (LessonAlreadyPresent, group_archive_members, import_archive,
                                                    import_group_member)
    entries = []
    for entry in job.payload.get("archives") or []:
        if not isinstance(entry, dict):
            continue
        ctx.check_cancelled()
        if entry.get("reason") or not entry.get("path") or not os.path.isfile(entry["path"]):
            entries.append(entry)
            continue
        try:
            members = group_archive_members(entry["path"])
        except ServiceError as exc:
            entries.append({**entry, "reason": exc.message, "code": exc.code})
        except (zipfile.BadZipFile, ValueError):
            entries.append({**entry, "reason": "Archivio ZIP non valido.", "code": "invalid_archive"})
        else:
            decisions = entry.get("decisions")
            if members is None:
                entries.append(entry)
            else:
                # Rimandando un gruppo con le scelte si importano solo le lezioni decise:
                # le altre sono già entrate al primo invio.
                entries.extend({**entry, "archive": entry["file"], "file": member, "member": member} for member in members
                               if not decisions or member in decisions)
    total, results = len(entries), []
    for index, entry in enumerate(entries):
        ctx.check_cancelled()
        name = str(entry.get("file") or "")
        ctx.progress(IMPORT_LESSON_ZIPS, index, total, message=f"Importo {index + 1} su {total}: {name}")
        path = entry.get("path")
        if entry.get("reason") or not path or not os.path.isfile(path):
            results.append({"file": name, "status": "rejected",
                            "reason": entry.get("reason") or "Archivio non più disponibile: caricalo di nuovo.",
                            "code": entry.get("code") or "invalid_archive"})
            continue
        decision = (entry.get("decisions") or {}).get(entry.get("member") or "") or {}
        choice = {"on_existing": decision.get("action") or "ask", "replace_id": decision.get("lesson_id")}
        member = {"member": entry["member"]} if entry.get("member") else {}
        try:
            lesson_id = (import_group_member(path, entry["member"], **choice) if entry.get("member")
                         else import_archive(path, **choice))
        except RunCancelled:
            raise
        except LessonAlreadyPresent as exc:
            results.append({"file": name, "archive": entry.get("archive") or name, **member, "status": "conflict", "reason": exc.message, "code": exc.code,
                            "existing": exc.details["existing"], "incoming": exc.details["incoming"],
                            "can_keep_both": exc.details["can_keep_both"]})
        except ServiceError as exc:
            results.append({"file": name, "status": "rejected", "reason": exc.message, "code": exc.code})
        except (zipfile.BadZipFile, ValueError):
            results.append({"file": name, "status": "rejected", "reason": "Archivio ZIP non valido."})
        except Exception as exc:  # noqa: BLE001 - l'esito del singolo archivio va nel risultato
            results.append({"file": name, "status": "rejected",
                            "reason": _sanitize(f"Importazione non riuscita: {type(exc).__name__}: {exc}")[:500]})
        else:
            replaced = choice["replace_id"] if choice["on_existing"] == "replace" else None
            results.append({"file": name, "status": "imported", "lesson_id": lesson_id,
                            **({"replaced_lesson_id": replaced} if replaced is not None else {})})
    imported = sum(1 for r in results if r["status"] == "imported")
    conflicts = sum(1 for r in results if r["status"] == "conflict")
    ctx.progress(IMPORT_LESSON_ZIPS, total, total, message=f"Importate {imported} su {total}")
    return _done({"results": results, "imported": imported, "conflicts": conflicts,
                  "rejected": total - imported - conflicts})


EXPORT_MAX_AGE_HOURS = 24


def exports_root() -> str:
    """Archivi prodotti dai job (es. export di un topic Telegram), sullo stesso disco delle
    lezioni come gli upload: li serve l'API anche se il worker gira in un altro processo."""
    from rt.services.lesson_service import work_dir
    return os.path.join(work_dir(), "exports")


def job_export_path(job_id: str, filename: str) -> str:
    return os.path.join(exports_root(), os.path.basename(job_id), os.path.basename(filename))


def sweep_stale_exports(max_age_hours: float = EXPORT_MAX_AGE_HOURS) -> int:
    """Cancella gli archivi prodotti da più di max_age_hours: fino ad allora si possono
    scaricare di nuovo. Restituisce quanti ne ha cancellati."""
    import time
    root = exports_root()
    if not os.path.isdir(root):
        return 0
    cutoff, removed = time.time() - max_age_hours * 3600, 0
    for name in os.listdir(root):
        path = os.path.join(root, name)
        if os.path.isdir(path) and not os.path.islink(path) and os.path.getmtime(path) < cutoff:
            fs.rmtree(path, ignore_errors=True)
            removed += 1
    return removed


# Il PDF si disegna con il browser dell'API (rt/api/routers/lessons.py): il router lo registra qui,
# così i servizi non importano le interfacce.
_PDF_RENDERER = None


def set_pdf_renderer(renderer) -> None:
    global _PDF_RENDERER
    _PDF_RENDERER = renderer


def _merge_pdfs(paths: list, target: str, title: str) -> None:
    """Un solo PDF con le lezioni una dopo l'altra e un segnalibro per ciascuna."""
    import pymupdf
    merged, bookmarks = pymupdf.open(), []
    for path in paths:
        with pymupdf.open(path) as document:
            stem = os.path.splitext(os.path.basename(path))[0]
            bookmarks.append([1, (document.metadata or {}).get("title") or stem, merged.page_count + 1])
            merged.insert_pdf(document)
    merged.set_toc(bookmarks)
    merged.set_metadata({"title": title, "creator": "RT"})
    merged.save(target, garbage=3, deflate=True)
    merged.close()


def export_lessons_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Lo stesso export multiplo del GET, con avanzamento e file riscaricabile per 24 ore."""
    import shutil
    import zipfile
    from rt.services.lesson_service import resolve_lesson_dir
    from rt.services.errors import NotFound
    from rt.storage.export import (
        ExportError, export_many_to_tempfile, many_export_filename,
        export_zip_to_tempfile, zip_name, lesson_file_names, export_mode, final_markdown_name
    )
    from rt.services.recent_exports import write_card
    sweep_stale_exports()
    raw_ids = list(dict.fromkeys(job.payload["ids"]))
    id_to_dir = {i: resolve_lesson_dir(i) for i in raw_ids}
    total = len(id_to_dir)
    fmt = job.payload.get("format", "markdown")
    study = job.payload.get("study", False)
    title = job.payload.get("name", "lezioni")

    job_dir = os.path.join(exports_root(), os.path.basename(job.id))
    os.makedirs(job_dir, mode=0o700, exist_ok=True)

    def progress(current: int, total_count: int, lesson_dir: str) -> None:
        ctx.check_cancelled()
        ctx.progress(EXPORT_LESSONS, current, total_count,
                     message=f"Esporto {current + 1} su {total_count}: {os.path.basename(lesson_dir)}")

    used_names: set = set()

    def unique(name: str) -> str:
        stem, ext = os.path.splitext(name)
        candidate, n = name, 2
        while candidate in used_names:
            candidate, n = f"{stem} ({n}){ext}", n + 1
        used_names.add(candidate)
        return candidate

    separate_files: list[str] = []
    included = 0

    try:
        if fmt == "pdf":
            from rt.services.errors import Unavailable
            from rt.services.service_manager import api_port
            _render_pdf = _PDF_RENDERER
            if _render_pdf is None:
                raise Unavailable("pdf_unavailable", "Il PDF non è disponibile in questo processo.")
            port = job.payload.get("port") or api_port()
            for index, (lesson_id, lesson_dir) in enumerate(id_to_dir.items()):
                ctx.check_cancelled()
                progress(index, total, lesson_dir)
                from rt.services.documents_service import flush_pending_documents
                flush_pending_documents(lesson_dir, only_if_final_exists=True)
                names = lesson_file_names(lesson_dir)
                if export_mode(lesson_dir, names) != "final":
                    continue
                final_md = final_markdown_name(names)
                if not final_md:
                    continue
                pdf_stem = final_md[:-3] if final_md.endswith(".md") else final_md
                pdf_filename = unique(f"{pdf_stem}.pdf")
                content = _render_pdf(lesson_id, port, **({"defaults": True} if job.payload.get("defaults") else {}))
                target_path = os.path.join(job_dir, pdf_filename)
                with open(target_path, "wb") as f:
                    f.write(content)
                separate_files.append(pdf_filename)
                included += 1

        elif fmt == "zip":
            for index, (lesson_id, lesson_dir) in enumerate(id_to_dir.items()):
                ctx.check_cancelled()
                progress(index, total, lesson_dir)
                single = export_zip_to_tempfile(lesson_dir, "all", study=study)
                try:
                    rt_filename = unique(zip_name(lesson_dir, "all"))
                    target_path = os.path.join(job_dir, rt_filename)
                    shutil.move(single, target_path)
                    separate_files.append(rt_filename)
                    included += 1
                finally:
                    if os.path.isfile(single):
                        os.unlink(single)

        elif fmt == "markdown":
            from rt.storage.export import final_markdown
            for index, lesson_dir in enumerate(id_to_dir.values()):
                progress(index, total, lesson_dir)
                if export_mode(lesson_dir) != "final":
                    continue
                md_name, text = final_markdown(lesson_dir)
                separate_files.append(unique(md_name))
                with open(os.path.join(job_dir, separate_files[-1]), "wb") as f:
                    f.write(text)
                included += 1

        elif fmt == "sources":
            try:
                path, included = export_many_to_tempfile(list(id_to_dir.values()), fmt, progress=progress, study=study)
            except ExportError as exc:
                raise NotFound("export_not_available", str(exc)) from exc
            zip_filename = many_export_filename(title, fmt)
            target = job_export_path(job.id, zip_filename)
            shutil.move(path, target)
            write_card(job_dir, lesson_id=None, format=fmt, name=zip_filename, files=[zip_filename], skipped=total - included)
            ctx.progress(EXPORT_LESSONS, total, total, message=f"Archivio pronto: {included} lezioni")
            return _done({"file": zip_filename, "files": [zip_filename], "size": os.path.getsize(target), "included": included, "skipped": total - included})

        else:
            raise NotFound("export_not_available", f"Formato non supportato: {fmt}")

        if not included:
            raise NotFound("export_not_available", "Nessuna lezione del gruppo ha un documento finale aggiornato."
                           if fmt in ("pdf", "markdown") else "Nessuna lezione da esportare.")

        if fmt == "pdf" and job.payload.get("merge"):
            paths = [os.path.join(job_dir, name) for name in separate_files]
            separate_files = [os.path.splitext(many_export_filename(title, fmt))[0] + ".pdf"]
            merged = os.path.join(job_dir, ".unito.pdf")
            _merge_pdfs(paths, merged, title)
            for path in paths:
                os.unlink(path)
            target = os.path.join(job_dir, separate_files[0])
            os.replace(merged, target)
            write_card(job_dir, lesson_id=None, format=fmt, name=separate_files[0], files=separate_files, skipped=total - included)
            ctx.progress(EXPORT_LESSONS, total, total, message=f"PDF pronto: {included} lezioni")
            return _done({"file": separate_files[0], "files": separate_files, "size": os.path.getsize(target),
                          "included": included, "skipped": total - included})

        zip_filename = many_export_filename(title, fmt)
        zip_target = os.path.join(job_dir, zip_filename)
        with zipfile.ZipFile(zip_target, "w", zipfile.ZIP_DEFLATED if fmt != "zip" else zipfile.ZIP_STORED) as zf:
            for fname in separate_files:
                zf.write(os.path.join(job_dir, fname), fname)

        write_card(job_dir, lesson_id=None, format=fmt, name=zip_filename, files=separate_files, skipped=total - included)
        ctx.progress(EXPORT_LESSONS, total, total, message=f"Archivio pronto: {included} lezioni")
        return _done({
            "file": zip_filename,
            "files": separate_files,
            "size": os.path.getsize(zip_target),
            "included": included,
            "skipped": total - included,
        })
    except BaseException:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise


for _type, _handler in (
    (INGEST_NOTES, ingest_notes_job),
    ("ingest_sources", ingest_sources_job),
    (UPDATE_LESSON, update_lesson_job),
    ("restore_version", restore_version_job),
    (REWRITE_UNIT, rewrite_unit_job), (REVIEW_UNIT, review_unit_job), (REVIEW_PART, review_part_job), (RECALL_BATCH, recall_batch_job), (RECALL_EVALUATE, recall_evaluate_job),
    ('recall_regenerate', recall_regenerate_job), ('recall_comment', recall_comment_job), (RECALL_REFILL, recall_refill_job), (RECALL_VASTA_SPLIT, recall_vasta_split_job), (UNIT_RELEVANCE, unit_relevance_job),
    (OUTLINE_REVISION, outline_revision_job), (CREDENTIAL_TEST, credential_test_job),
    (IMPORT_LESSON_ZIPS, import_lesson_zips_job),
    (EXPORT_LESSONS, export_lessons_job), (STUDY_NOTE, study_note_job),
):
    if _type not in _HANDLERS:
        register_handler(_type, _handler)

import rt.services.job_handlers  # noqa: E402,F401 - i tipi standard prima di avvolgerli

for _type in UPLOAD_JOB_TYPES:
    if _type in _HANDLERS and not getattr(_HANDLERS[_type], "upload_cleanup", False):
        _HANDLERS[_type] = with_upload_cleanup(_HANDLERS[_type])


def classifier_job_handler(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.classifier_view import run
    ctx.force_mock = bool(job.payload.get("force_mock") or job.payload.get("mock"))
    with ctx.activate():
        result = run(job.lesson_path,job.payload.get("job"),force=bool(job.payload.get("force")),
                     unit_ids=job.payload.get("unit_ids"),ctx=ctx)
    return _done(result,lesson_path=job.lesson_path)


register_handler("classifier",classifier_job_handler)


def recall_rules_update_job(job, ctx):
    from rt.services.recall_rules import update, view
    with ctx.activate():
        update(job.payload['type'], job.payload['subject'], manual=True, mock=bool(job.payload.get('mock')))
    return _done(view())


register_handler('recall_rules_update', recall_rules_update_job)


def compact_audio_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.audio_compaction import compact_audio_lessons
    with ctx.activate():
        result = compact_audio_lessons(lesson_dirs=job.payload.get("lesson_dirs"), ctx=ctx)
    return _done(result)


register_handler("compact_audio", compact_audio_job)

