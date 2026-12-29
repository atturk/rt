"""
rt.services.job_handlers
Tipi di job standard eseguiti da 'rt worker'. Ogni handler traduce il payload del job in una
chiamata ai servizi (pipeline_service, ...) e il risultato in un JobOutcome.
"""
import dataclasses
from typing import Any, Dict, Optional

from rt.services.context import RunContext
from rt.services.jobs import JobInfo, JobState, job_needs_stt, json_safe
from rt.services.worker import JobOutcome, register_handler

RUN_PIPELINE = "run_pipeline"
RUN_PHASE = "run_phase"
INGEST_AUDIO = "ingest_audio"
ADD_IMAGES = "add_images"
RECALL_GENERATE = "recall_generate"


def pipeline_options(data: Dict[str, Any]):
    """PipelineOptions dal payload, ignorando chiavi sconosciute (payload di versioni diverse)."""
    from rt.services.pipeline_service import PipelineOptions
    names = {f.name for f in dataclasses.fields(PipelineOptions)}
    return PipelineOptions(**{k: v for k, v in (data or {}).items() if k in names})


def pipeline_payload(inputs, options) -> Dict[str, Any]:
    """Payload di un job run_pipeline da input e PipelineOptions."""
    raw = [inputs] if isinstance(inputs, str) else list(inputs)
    return {"inputs": raw, "options": dataclasses.asdict(options)}


def outcome_from_pipeline(result) -> JobOutcome:
    from rt.services.pipeline_service import PipelineStatus
    data = {"status": result.status.value, "lesson_dir": result.lesson_dir,
            "phase_results": json_safe(result.phase_results)}
    if result.status == PipelineStatus.FAILED:
        raise result.error or RuntimeError("Pipeline fallita")
    if result.status == PipelineStatus.WAITING_FOR_DECISION:
        return JobOutcome(state=JobState.WAITING_FOR_DECISION, result=data,
                          decision=result.decision.model_dump(mode="json") if result.decision else None,
                          lesson_path=result.lesson_dir)
    return JobOutcome(state=JobState.SUCCEEDED, result=data, lesson_path=result.lesson_dir)


def _mock_failure(job: JobInfo, options):
    """Solo in mock: 'mock_fail_once' nel payload (fase rewrite o review) fa fallire una volta
    la prima unità di quella fase con una risposta fuori schema, come nel test reale con
    openrouter/free. Serve ai test end-to-end di 'Riprova'."""
    from contextlib import nullcontext
    phase = job.payload.get("mock_fail_once")
    if not options.mock or phase not in ("rewrite", "review"):
        return nullcontext()
    from rt.llm.client import mock_failure_once
    return mock_failure_once(phase)


def _lesson_dir(job: JobInfo) -> str:
    lesson_dir = job.lesson_path or job.payload.get("lesson_dir")
    if not lesson_dir:
        raise ValueError(f"Il job {job.type} richiede una lezione")
    return lesson_dir


def run_pipeline_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.pipeline_service import (
        TranscriptionUnavailable, build_notifiers, is_audio_input, run_pipeline, transcription_unavailable_reason,
    )
    from rt.storage import fs
    inputs = job.payload.get("inputs") or ([job.lesson_path] if job.lesson_path else [])
    options = pipeline_options(job.payload.get("options") or {})
    if is_audio_input(inputs) and job.lesson_path and fs.isdir(job.lesson_path):
        # Ripresa dopo una decisione (es. scaletta approvata): la lezione è già stata creata
        # dall'audio, si riparte da lì invece di rifare il setup sulla stessa cartella.
        # Un setup interrotto si riprende dall'audio o dal JSON già pubblicato.
        from rt.pipeline.setup import _resumable_setup_folder
        if not _resumable_setup_folder(job.lesson_path):
            inputs = [job.lesson_path]
    if is_audio_input(inputs) and job_needs_stt(job.type, job.payload, job.lesson_path):
        reason = transcription_unavailable_reason(options.mock, options.skip_transcribe)
        if reason:
            raise TranscriptionUnavailable(reason)
    from rt.services.materials_lesson_service import finish_import, link_after_failure
    from rt.pipeline.unit_media import context_scope
    with _mock_failure(job, options), link_after_failure(ctx, job.payload,
                                                        enabled=is_audio_input(job.payload.get("inputs") or [])), \
            context_scope(job.lesson_path or "", job.payload.get("unit_media", True) is not False):
        outcome = outcome_from_pipeline(run_pipeline(inputs, options, ctx, notifiers=build_notifiers()))
    if is_audio_input(job.payload.get("inputs") or []):
        return finish_import(outcome, job.payload)
    return outcome


def ingest_audio_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.pipeline_service import ingest_audio
    options = pipeline_options(job.payload.get("options") or {})
    from rt.services.materials_lesson_service import finish_import, link_after_failure
    with link_after_failure(ctx, job.payload):
        outcome = outcome_from_pipeline(ingest_audio(job.payload.get("inputs") or [], options, ctx))
    return finish_import(outcome, job.payload)


def run_phase_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.pipeline_service import build_notifiers, run_phase
    from rt.services.prompt_settings import extra_scope
    lesson_dir = _lesson_dir(job)
    phase = job.payload["phase"]
    extra = str(job.payload.get("extra_prompt") or "").strip()
    if extra and phase == "outline":
        from rt.pipeline.outline import get_outline_path
        from rt.storage import fs
        if fs.isfile(get_outline_path(lesson_dir)):
            # Outline già presente: l'istruzione diventa una richiesta di revisione.
            from rt.services.outline_service import request_outline_revision
            ctx.force_mock = bool((job.payload.get("options") or {}).get("mock"))
            return JobOutcome(state=JobState.SUCCEEDED,
                              result=json_safe(request_outline_revision(lesson_dir, extra, ctx=ctx)),
                              lesson_path=lesson_dir)
    options = pipeline_options(job.payload.get("options") or {})
    if extra:
        options.force = True  # istruzioni nuove: la fase va rifatta anche se è già valida
    from rt.pipeline.unit_media import context_scope
    with extra_scope(lesson_dir, phase, job.payload), _mock_failure(job, options), \
            context_scope(lesson_dir, job.payload.get("unit_media", True) is not False):
        return outcome_from_pipeline(run_phase(lesson_dir, phase, options, ctx,
                                               notifiers=build_notifiers()))


def add_images_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.pipeline.add_images import run_add_images
    p = job.payload
    with ctx.activate():
        res = run_add_images(_lesson_dir(job), input_path=p.get("input_path"),
                             force_mock=bool(p.get("mock")),
                             selected_images=p.get("selected_images"),
                             pages_only=bool(p.get("pages_only")),
                             tolerate_failures=True, ctx=ctx)
    # Il posizionamento è già scritto con le immagini riuscite; il job fallisce con l'elenco delle
    # altre e 'Riprova' elabora solo quelle mancanti (le descrizioni sono in cache per hash).
    from rt.pipeline.unit_failures import raise_if_incomplete
    raise_if_incomplete("add_images", res)
    return JobOutcome(state=JobState.SUCCEEDED, result=json_safe(res))


def recall_generate_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    """Pool di domande della lezione: se non ne ha ancora, o sempre con regenerate ("Rigenera pool", aggiunge domande)."""
    from rt.pipeline.recall import load_recall_bank
    from rt.services.api_jobs import _recall_message, recall_progress
    from rt.services.events import Notice
    from rt.services.recall_service import generate_pool
    from rt.services.recall_units import unit_rows
    lesson_dir = _lesson_dir(job)
    total: Optional[int] = None
    with ctx.activate():
        if job.payload.get("regenerate") or not load_recall_bank(lesson_dir).questions:
            # unit_ids: solo quelle unità (Domande su questa parte), con i tipi di qtypes.
            generated = generate_pool(lesson_dir, force_mock=bool(job.payload.get("force_mock")),
                                      qtypes=job.payload.get("qtypes"), unit_ids=job.payload.get("unit_ids"),
                                      instructions=job.payload.get("instructions"),
                                      selection=job.payload.get("selection"),
                                      count=job.payload.get("count"),
                                      whole_set=bool(job.payload.get("whole_set")),
                                      progress=recall_progress(ctx))
            total = sum(generated.values())
            names = {"quiz": "quiz", "mirata": "mirate", "vasta": "vaste"}
            from rt.services.custom_question_types import active_types
            names.update({t.id: t.nome for t in active_types(lesson_dir=lesson_dir)})
            detail = ", ".join(f"{n} {names.get(t, t)}" for t, n in generated.items())
            ctx.emit(Notice(message=_recall_message(f"Pool di domande: {total} nuove ({detail}).", total,
                                                    unit_rows(lesson_dir))))
    result: dict = {"questions": len(load_recall_bank(lesson_dir).questions)}
    if total is not None:
        result["generated"] = total
    return JobOutcome(state=JobState.SUCCEEDED, result=result)


register_handler(RUN_PIPELINE, run_pipeline_job)
register_handler(INGEST_AUDIO, ingest_audio_job)
register_handler(RUN_PHASE, run_phase_job)
register_handler(ADD_IMAGES, add_images_job)
register_handler(RECALL_GENERATE, recall_generate_job)


def enrichment_analyze_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.enrichment_service import analyze
    from rt.core.config import classifier_job, load_config
    if classifier_job(load_config(), "enrichment").mode == "off":
        raise ValueError("Arricchimento spento")
    with ctx.activate():
        result = analyze(_lesson_dir(job), mock=bool(job.payload.get("mock")), ctx=ctx)
    return JobOutcome(state=JobState.SUCCEEDED, result=result)


def enrichment_generate_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.enrichment_service import generate, load, get_element, save
    from rt.services.review_service import lesson_lock
    with lesson_lock(_lesson_dir(job)):
        state = load(_lesson_dir(job))
        get_element(state, job.payload["element_id"]).job_id = job.id
        save(_lesson_dir(job), state)
    with ctx.activate():
        result = generate(_lesson_dir(job), job.payload["element_id"], mock=bool(job.payload.get("mock")), ctx=ctx)
    return JobOutcome(state=JobState.SUCCEEDED, result=result)


register_handler("enrichment_analyze", enrichment_analyze_job)
register_handler("enrichment_generate", enrichment_generate_job)


def documents_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    from rt.services.documents_service import run_documents
    return JobOutcome(state=JobState.SUCCEEDED, result=run_documents(_lesson_dir(job), ctx))


register_handler("documents", documents_job)


def archive_backfill_job(job, ctx):
    from rt.services.archive_backfill import archive_backfill
    # Copia nell'archivio i file di ogni lezione (e converte i vecchi WAV): l'avanzamento è per lezione.
    failed_lessons = archive_backfill(progress=lambda current, total, name: ctx.progress(
        'archive', current, total, name))
    if failed_lessons:
        lessons = '1 lezione' if failed_lessons == 1 else f'{failed_lessons} lezioni'
        return JobOutcome(
            state=JobState.FAILED,
            result={'failed_lessons': failed_lessons},
            error=f'Popolamento archivio incompleto per {lessons}. Controlla i file delle lezioni e usa Riprova.',
        )
    return JobOutcome(state=JobState.SUCCEEDED)


register_handler('archive_backfill', archive_backfill_job)


def describe_images_job(job: JobInfo, ctx: RunContext) -> JobOutcome:
    import os
    from rt.core.image_extract import ExtractedImage
    from rt.pipeline.add_images import (
        compute_image_hash,
        describe_new_images,
        fill_material_texts,
        get_images_dir,
        load_image_descriptions,
        save_image_descriptions,
    )
    from rt.services.editor_media_service import _hashes_for_names
    from rt.storage import fs

    lesson_dir = _lesson_dir(job)
    names = job.payload.get("names") or []
    force_mock = bool(job.payload.get("mock"))

    descriptions = load_image_descriptions(lesson_dir)
    if fill_material_texts(lesson_dir, descriptions):
        # Pagine e foto dei materiali già lette in preparazione: nessuna nuova chiamata Vision.
        save_image_descriptions(lesson_dir, descriptions)

    def _is_described(desc: dict | None) -> bool:
        if not desc:
            return False
        return bool(desc.get("summary_keywords") or desc.get("ocr_text") or desc.get("visual_elements"))

    to_describe: list[tuple[ExtractedImage, str]] = []
    for raw_name in names:
        base = os.path.basename(raw_name)
        matches = _hashes_for_names(descriptions, {base})
        if not matches and base in descriptions:
            matches = {base}

        matched_hashes = list(matches)
        if matched_hashes:
            for h in matched_hashes:
                desc = descriptions.get(h)
                if _is_described(desc):
                    continue
                filename = os.path.basename(str(desc.get("filename") or base))
                img_path = os.path.join(get_images_dir(lesson_dir), filename)
                if not fs.isfile(img_path):
                    continue
                with fs.open(img_path, "rb") as f:
                    data = f.read()
                source_label = str(desc.get("source") or f"folder:{filename}")
                to_describe.append((ExtractedImage(image_bytes=data, source_label=source_label), h))
        else:
            img_path = os.path.join(get_images_dir(lesson_dir), base)
            if fs.isfile(img_path):
                with fs.open(img_path, "rb") as f:
                    data = f.read()
                h = compute_image_hash(data)
                desc = descriptions.get(h)
                if not _is_described(desc):
                    to_describe.append((ExtractedImage(image_bytes=data, source_label=f"folder:{base}"), h))

    if not to_describe:
        return JobOutcome(state=JobState.SUCCEEDED, result={"described": []})

    with ctx.activate():
        def report(current: int, total: int):
            ctx.progress("describe_images", current, total, f"Descrivo immagine {current}/{total}")

        describe_new_images(lesson_dir, to_describe, force_mock=force_mock, progress=report)

    return JobOutcome(state=JobState.SUCCEEDED, result={"described": [h for _, h in to_describe]})


register_handler("describe_images", describe_images_job)
