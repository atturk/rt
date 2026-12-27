"""Snapshot dei job e correzioni del pannello Classificatore."""
from datetime import datetime, timezone

from rt.core.config import load_config, classifier_job, classifier_jev
from rt.pipeline.rewrite import load_draft
from rt.pipeline.ledger import load_resolved_draft
from rt.services import unit_relevance as rel, question_types as qt, section_labels as sl, unit_prefilter as pf
from rt.services.recall_context import digest, lesson_context
from rt.storage import fs

JOBS = {"relevance": "relevance", "question_types": "question_types", "prefilter": "prefilter", "drift": "drift", "enrichment": "enrichment"}


def jobs_for(lesson_dir, cfg=None):
    from rt.services.custom_question_types import active_types
    return {**JOBS, **{'custom:' + t.id: 'section_labels' for t in active_types(lesson_dir=lesson_dir, cfg=cfg)}}


def units_view(lesson_dir):
    view = "resolved" if fs.isfile(rel._path(lesson_dir,"resolved")) else "draft"
    try:
        return (load_resolved_draft(lesson_dir) if view == "resolved" else load_draft(lesson_dir)).units, view
    except (OSError, ValueError):
        return [], view


def overview(lesson_dir):
    cfg = load_config()
    units, view = units_view(lesson_dir)
    sections = sl.sections(lesson_dir, units)
    owner = {u.unit_id: s["id"] for s in sections for u in s["units"]}
    relevance, types, labels, prefilter = rel._load(lesson_dir, view), qt._load(lesson_dir), sl._load(lesson_dir), pf.load(lesson_dir)
    from rt.services.custom_question_types import active_types
    custom = {'custom:' + t.id: t for t in active_types(lesson_dir=lesson_dir, cfg=cfg)}
    # Le etichette sono calcolate sul testo risolto, anche se la rilevanza è ancora sulla bozza.
    custom_sections = sl.sections(lesson_dir) if custom else []
    section_hashes = {s["id"]: sl._section_hash(lesson_dir, s) for s in custom_sections}
    effective_labels = sl.labels(lesson_dir, sections=custom_sections)
    allowed = rel.included_ids(lesson_dir, units, view=view, records=relevance, cfg=classifier_jev(cfg,"relevance"))
    from rt.services import enrichment_service as es
    enrichment = es.load(lesson_dir)
    out = {"units": [{"id": u.unit_id, "title": u.title, "section_id": owner[u.unit_id]} for u in units], "jobs": {}, "pending": 0}
    pending = set()
    for name, config_name in jobs_for(lesson_dir, cfg).items():
        job = classifier_job(cfg, config_name)
        cells, stamps = [], []
        for item in custom_sections if name in custom else units:
            sid = item["id"] if isinstance(item, dict) else None
            uid = None if sid else item.unit_id
            row, value, manual, fresh, skipped, options, confidence = {}, None, False, False, False, [], None
            if name == "relevance":
                row = relevance.get(uid,{})
                fresh = row.get("text_hash") == rel._unit_hash(item,lesson_dir) and row.get("config_hash") == rel._config_hash(classifier_jev(cfg,"relevance"))
                value = row.get("override") or row.get("prediction")
                manual = row.get("override") is not None
                options = list(rel.CLASSES)
            elif name == "question_types":
                row = types.get(uid,{})
                criteria = qt.offered(lesson_dir, owner.get(uid), effective_labels, cfg=cfg)
                fresh = row.get("text_hash") == qt._text_hash(item,lesson_dir) and (row.get("override") in criteria or row.get("config_hash") == qt._config_hash(classifier_jev(cfg,"question_types"), criteria))
                value = qt.current_choice(row, criteria)
                manual = row.get("override") is not None
                skipped = uid not in allowed and not manual
                options = list(criteria)
            elif name in custom:
                kind = custom[name].id
                row = labels.get(sid, {})
                manual = row.get('overrides', {}).get(kind) is not None
                fresh = row.get('text_hash') == section_hashes[sid] and (manual or
                        row.get('config_hash') in (sl.configuration(lesson_dir), sl.configuration(lesson_dir, force_mock=True)))
                value = sl.effective(row, kind)
                confidence = row.get('probabilities', {}).get(kind)
                options = ['presente', 'nessuno']
            elif name in ("prefilter", "drift"):
                task = "task_a" if name == "prefilter" else "task_b"
                record = prefilter.get(uid,{})
                row = record.get(task) or {}
                fresh = record.get("text_hash") == digest([item.title,item.content,lesson_context(lesson_dir)]) and row.get("config_hash") == pf.configuration(classifier_jev(cfg,name),task)
                verdict = row.get("verdict") or {}
                if verdict:
                    value = verdict.get("outcome") if name == "prefilter" else "drift" if verdict.get("is_high_confidence_drift") else "coherent"
                confidence = verdict.get("confidence",verdict.get("noul_probability"))
                skipped = uid not in allowed
            else:
                policy = es.analysis_policy(cfg, cfg.mock_llm)
                unit = {"id": uid, "title": item.title, "content": item.content}
                macro_key = f"macro:{str(uid).split('.')[0]}"
                row = enrichment.assessment_metadata.get(uid, {})
                assessment = enrichment.assessments.get(uid)
                if not row:
                    macro_row = enrichment.assessment_metadata.get(macro_key, {})
                    if macro_row and (not macro_row.get("unit_ids") or uid in macro_row.get("unit_ids", ())):
                        row = macro_row
                        assessment = enrichment.assessments.get(macro_key)
                if not row and assessment:
                    row = {"at": None}
                expected = digest([es.source_hash(unit), policy])
                if row.get("key") and macro_key in enrichment.assessment_metadata and row is enrichment.assessment_metadata.get(macro_key):
                    fresh = bool(row.get("error")) or (assessment is not None and assessment == row.get("key"))
                else:
                    fresh = assessment == expected or row.get("key") == expected
                utilities_map = row.get("utilities", {})
                unit_utils = utilities_map.get(uid, {}) if isinstance(utilities_map.get(uid), dict) else utilities_map
                confidence = max(unit_utils.values(), default=None) if unit_utils else None
                elements = [e for e in enrichment.elements if e.unit_id == uid and not e.manual and e.utility >= cfg.enrichment.utility_threshold]
                value = ", ".join(sorted({e.kind for e in elements})) or ("none" if assessment else None)
                skipped = uid not in allowed
            confidence = confidence if confidence is not None else row.get("confidence")
            state = "skipped" if skipped else "error" if row.get("error") and fresh else "stale" if row and not fresh else "fresh" if fresh and (value is not None or manual) else "missing"
            cell = {"unit_id":uid,"section_id":sid,"value": value if fresh and not skipped else None,"source":"manual" if manual and fresh else "classifier","state":state,"confidence":confidence if fresh else None,"options":options}
            cells.append(cell)
            stamp = row.get("classified_at") or row.get("at")
            if stamp:
                stamps.append(stamp)
            if job.mode != "off" and state in ("error","missing","stale"):
                pending.update(u.unit_id for u in item["units"]) if sid else pending.add(uid)
        states = {c["state"] for c in cells}
        state = "off" if job.mode == "off" else "stale" if "stale" in states else "never" if not cells or states <= {"missing","skipped"} else "partial" if states & {"error","missing"} else "done"
        out["jobs"][name] = {"nome": custom[name].nome if name in custom else None,
                              "icona": custom[name].icona if name in custom else None, "mode":job.mode,"state":state,"last_run_at":max(stamps) if stamps else None,"errors":sum(c["state"] == "error" for c in cells),"cells":cells}
    out["pending"] = len(pending)
    return out


def correct(lesson_dir, job, cell_id, value, actor="utente"):
    if job == "relevance":
        _, view = units_view(lesson_dir)
        rel.set_override(lesson_dir,cell_id,value,view=view,actor=actor)
    elif job == "question_types":
        qt.set_override(lesson_dir,cell_id,value)
    elif job in jobs_for(lesson_dir) and job.startswith("custom:"):
        sl.set_override(lesson_dir,cell_id,job[7:],value)
    else:
        raise ValueError("Job non correggibile")
    return overview(lesson_dir)


def run(lesson_dir, job, *, force=False, unit_ids=None, ctx=None):
    cfg = load_config()
    jobs = jobs_for(lesson_dir, cfg)
    names = [job] if job else list(jobs)
    completed = set()
    for name in names:
        if name not in jobs:
            raise ValueError("Job non valido")
        config_name = jobs[name]
        if config_name in completed or classifier_job(cfg,config_name).mode == "off":
            continue
        completed.add(config_name)
        mock = cfg.mock_llm or bool(ctx and ctx.force_mock)
        if name == "relevance":
            _, view = units_view(lesson_dir)
            rel.refresh(lesson_dir,force_mock=mock,force=force,unit_ids=unit_ids,ctx=ctx,view=view)
        elif name == "question_types":
            qt.refresh(lesson_dir,force_mock=mock,force=force,unit_ids=unit_ids,ctx=ctx,view=units_view(lesson_dir)[1])
        elif name.startswith("custom:"):
            sl.refresh(lesson_dir,force_mock=mock,force=force,unit_ids=unit_ids,explicit=True)
        elif name in ("prefilter","drift"):
            pf.refresh_prefilter(lesson_dir,unit_ids,force,jobs=(name,))
        else:
            from rt.services.enrichment_service import analyze
            analyze(lesson_dir,mock=mock,ctx=ctx,force=force,unit_ids=unit_ids)
    return overview(lesson_dir)
