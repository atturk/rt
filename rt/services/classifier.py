"""Coordinamento delle domande del classificatore, con impronte indipendenti."""
from rt.core.config import load_config, classifier_jev, classifier_job
from rt.llm.errors import SpendLimitReached
from rt.pipeline.rewrite import load_draft
from rt.services import jev_mapping, question_types, unit_relevance
from rt.services.recall_context import lesson_context


def classify_units(lesson_dir, ctx=None, *, force_mock=False):
    from rt.llm import jev_client
    cfg = load_config()
    mock = force_mock or cfg.mock_llm
    units = load_draft(lesson_dir).units
    relevance = unit_relevance._load(lesson_dir)
    types = question_types._load(lesson_dir)
    responses = {}
    rel_cfg = classifier_jev(cfg, "relevance")
    qt_cfg = classifier_jev(cfg, "question_types")
    rel_enabled = bool(rel_cfg.relevance_model.strip()) and rel_cfg.relevance_mode != "disabled"
    qt_enabled = question_types.enabled() and classifier_job(cfg, "question_types").mode == "pipeline"
    allowed = unit_relevance.included_ids(lesson_dir, units)
    rel_enabled = rel_enabled and classifier_job(cfg, "relevance").mode in ("observe", "pipeline")
    if not mock:
        if rel_enabled:
            rel_ready, rel_reason = jev_client.classifier_job_available(classifier_job(cfg, "relevance"))
            if not rel_ready:
                import logging
                logging.getLogger(__name__).warning("Classificatore rilevanza saltato: %s", rel_reason)
                rel_enabled = False
        if qt_enabled:
            qt_ready, qt_reason = jev_client.classifier_job_available(classifier_job(cfg, "question_types"))
            if not qt_ready:
                import logging
                logging.getLogger(__name__).warning("Classificatore tipi di domanda saltato: %s", qt_reason)
                qt_enabled = False
    context = lesson_context(lesson_dir)
    from rt.services import section_labels
    try:
        sl_job = classifier_job(cfg, "section_labels")
        if sl_job.mode == "pipeline" and (mock or jev_client.classifier_job_available(sl_job)[0]):
            section_labels.refresh(lesson_dir, force_mock=mock)
    except SpendLimitReached:
        raise
    except Exception:
        import logging
        logging.getLogger(__name__).warning("Etichette non disponibili", exc_info=True)
    owner, labels = question_types._sections(lesson_dir, units)
    from rt.services.prompt_settings import prompt_text
    qt_instructions = prompt_text("decision_question_type") if qt_enabled else ""
    work_items = []
    for unit in units:
        questions = {}
        rel = relevance.get(unit.unit_id, {})
        qt = types.get(unit.unit_id, {})
        criteria = question_types.offered(lesson_dir, owner.get(unit.unit_id), labels, cfg=cfg)
        if rel_enabled and not (rel.get("text_hash") == unit_relevance._unit_hash(unit, lesson_dir)
                and rel.get("config_hash") == unit_relevance._config_hash(rel_cfg)
                and rel.get("prediction") in unit_relevance.CLASSES):
            questions[jev_mapping.QUESTION_NAMES["relevance"]] = jev_mapping.build_question(
                jev_mapping.effective_decision("relevance", rel_cfg))
        if qt_enabled and unit.unit_id in allowed and not (qt.get("text_hash") == question_types._text_hash(unit, lesson_dir)
                and qt.get("config_hash") == question_types._config_hash(qt_cfg, criteria)
                and qt.get("mock") == mock and qt.get("candidate") in criteria):
            questions["tipo_consigliato"] = jev_client.JevChoiceQuestion(
                instructions=qt_instructions, criteria=criteria)
        if questions and not mock:
            # Un modello proprio impedisce di fondere le due richieste.
            same_connection = (rel_cfg.relevance_model, rel_cfg.credential, rel_cfg.base_url) == (qt_cfg.relevance_model, qt_cfg.credential, qt_cfg.base_url)
            batches = [(rel_cfg if jev_mapping.QUESTION_NAMES["relevance"] in questions else qt_cfg, questions)] if same_connection or len(questions) == 1 else [
                (rel_cfg, {k: v for k, v in questions.items() if k != "tipo_consigliato"}),
                (qt_cfg, {"tipo_consigliato": questions["tipo_consigliato"]})]
            work_items.append((unit, batches))

    if work_items:
        from concurrent.futures import ThreadPoolExecutor, as_completed
        from contextvars import copy_context
        from rt.llm.cancel import RunCancelled, raise_if_cancelled
        import logging

        def _call_unit(unit, batches):
            raise_if_cancelled()
            answers = {}
            errors = []
            for connection, batch in batches:
                try:
                    response = jev_client.call_jev(
                        state=jev_mapping.state_for("relevance", unit.title, unit.content, context),
                        questions=batch, job_name="classifier", unit_id=unit.unit_id, lesson_dir=lesson_dir,
                        model=connection.relevance_model, credential=connection.credential, base_url=connection.base_url,
                        timeout_seconds=connection.timeout_seconds)
                    answers.update(response.answers)
                except (RunCancelled, SpendLimitReached):
                    raise
                except Exception as exc:
                    errors.append(exc)
            return answers, errors

        failed = []
        raw_results = {}
        with ThreadPoolExecutor(max_workers=max(1, min(4, len(work_items))), thread_name_prefix="rt-classifier") as pool:
            futures = {}
            try:
                for unit, batches in work_items:
                    raise_if_cancelled()
                    futures[pool.submit(copy_context().run, _call_unit, unit, batches)] = unit.unit_id
                for fut in as_completed(futures):
                    raise_if_cancelled()
                    uid = futures[fut]
                    raw_results[uid] = fut.result()
            except BaseException:
                for f in futures:
                    f.cancel()
                raise

        for unit, _batches in work_items:
            answers, errors = raw_results[unit.unit_id]
            for exc in errors:
                # I servizi registrano la risposta mancante senza ripetere la chiamata;
                # qui resta la causa vera, una volta per lezione.
                if not failed:
                    logging.getLogger(__name__).warning("Classificatore non disponibile (%s): %s", unit.unit_id, exc)
                failed.append(unit.unit_id)
            responses[unit.unit_id] = jev_client.JevResponse(model=rel_cfg.relevance_model, answers=answers)
    relevance = unit_relevance.refresh(lesson_dir, force_mock=mock, ctx=ctx, responses=responses) if rel_enabled else relevance
    try:
        types = question_types.refresh(lesson_dir, force_mock=mock, ctx=ctx, responses=responses, refresh_sections=False) if qt_enabled else types
    except Exception:
        # I tipi consigliati non fermano la riscrittura.
        import logging
        logging.getLogger(__name__).warning("Tipi consigliati non disponibili", exc_info=True)
        if ctx is not None:
            from rt.services.events import Notice
            ctx.emit(Notice(level="warning", message="Avviso: tipi di domanda consigliati non disponibili."))
    return {"relevance": relevance, "question_types": types}
