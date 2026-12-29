"""
rt.pipeline.rewrite
Fase C: REWRITE (Rielaborazione a finestre con memoria di contesto e provenance).
Ogni unità riceve:
- Segmenti principali (da rielaborare)
- Contesto precedente (per tenere il filo)
- Contesto successivo (per transizione naturale)
- Outline globale
- Glossario
Salva draft.json garantendo l'integrità della provenance (source_segment_ids).
"""

import logging
import time
import os
import json
from typing import Dict, Any, List, Optional, Tuple
from rt.core.models import Draft, DraftUnit, Segment
from rt.core.segments import load_segments_json, segment_content
from rt.core.state import read_info_yaml, transition_to, WorkflowState
from rt.core.manifest import load_manifest, init_or_update_manifest
from rt.core.config import load_config
from rt.llm.client import LLMClient
from rt.llm.prompts import REWRITE_SYSTEM_PROMPT, build_rewrite_user_prompt, build_rewrite_prefix_parts
from rt.services.prompt_settings import append_extra, effective_system, lesson_comment_block
from rt.pipeline.outline import load_outline
from rt.pipeline.validator import validate_draft
from rt.core.lesson_paths import lesson_path


from rt.core.encoding import headings_to_bold, sanitize_object_encoding
from rt.core.idempotency import (
    PhaseStatus,
    check_phase_status,
    compute_source_fingerprint,
    compute_file_sha256,
    record_phase_fingerprint,
    record_phase_checkpoint,
    get_phase_checkpoint,
    mark_downstream_stale,
)
from rt.services.context import RunContext, phase_scope
from rt.services.events import Notice
from rt.pipeline.unit_failures import UnitFailureTracker, is_unit_failure
from rt.storage import fs

LOG = logging.getLogger(__name__)


def previous_context_for_usage(units, context_length, usage, max_output_tokens=None):
    """Senza stime: la risposta precedente entra nel prossimo prefisso, quindi se
    prompt + completion osservati + output riservato superano il contesto si toglie
    l'unità più vecchia (una per chiamata). Se manca un dato non si taglia."""
    if type(context_length) is not int or context_length <= 0 or not isinstance(usage, dict):
        return units
    prompt, completion = usage.get("prompt_tokens"), usage.get("completion_tokens")
    if type(prompt) is not int or type(completion) is not int or prompt < 0 or completion < 0:
        return units
    reserved = max_output_tokens if type(max_output_tokens) is int and max_output_tokens > 0 else 0
    if prompt + completion + reserved > context_length:
        return units[1:]
    return units


def context_for_usage(units, materials, context_length, usage, max_output_tokens=None):
    """Prima si tolgono le unità precedenti; solo dopo, una pagina di materiali."""
    retained = previous_context_for_usage(units, context_length, usage, max_output_tokens)
    if units:
        return retained, materials
    overflow = not previous_context_for_usage([True], context_length, usage, max_output_tokens)
    return retained, materials[1:] if overflow else materials


MATERIALS_CHAR_CAP = 60_000


def cap_material_parts(parts, context_length=None):
    """Tetto ai materiali già alla prima chiamata, quando l'uso del contesto non è ancora
    noto: al massimo un quarto del contesto del modello (circa 4 caratteri per token),
    altrimenti un tetto fisso. Si tolgono le pagine dalla fine."""
    budget = MATERIALS_CHAR_CAP
    if type(context_length) is int and context_length > 0:
        budget = min(budget, context_length)  # ≈ un quarto del contesto in caratteri
    kept, size = [], 0
    for part in parts:
        size += len(part) + 2
        if size > budget:
            break
        kept.append(part)
    return kept


def _configured_context_length(client):
    try:
        route = client._get_job_routing_config("rewrite").primary
        from rt.llm.pricing import get_model_context_length
        return get_model_context_length(route.provider, route.model) if route.provider and route.model else None
    except Exception:
        return None


def get_draft_path(lesson_dir: str) -> str:
    return lesson_path(lesson_dir, "draft.json")


def load_draft(lesson_dir: str) -> Draft:
    path = get_draft_path(lesson_dir)
    if not fs.exists(path):
        raise FileNotFoundError(f"draft.json non trovato in {lesson_dir}")
    with fs.open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    cleaned_data = sanitize_object_encoding(data)
    return Draft.model_validate(cleaned_data)


def save_draft(draft: Draft, lesson_dir: str, *, manual: bool = False) -> None:
    path = get_draft_path(lesson_dir)
    tmp_path = path + ".tmp"
    data = sanitize_object_encoding(draft.model_dump(mode="json"))
    with fs.open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    fs.replace(tmp_path, path)
    if not manual:
        from rt.services.document_restore_service import forget_pipeline_version
        forget_pipeline_version(lesson_dir)


def extract_context_window(
    all_segments: List[Segment],
    start_seg: Segment,
    end_seg: Segment,
    window_seconds: float = 90.0,
    max_segments: int = 20
) -> Tuple[List[Segment], List[Segment]]:
    """
    Estrae deterministicamente i segmenti di contesto precedente e successivo
    basandosi sulla durata temporale (~90 secondi), con un tetto massimo di segmenti (20)
    per prevenire finestre sproporzionate con segmenti ASR molto brevi.
    """
    prev_segs: List[Segment] = []
    cur_prev_idx = start_seg.index - 2  # 0-indexed per il segmento precedente
    while cur_prev_idx >= 0 and len(prev_segs) < max_segments:
        cand = all_segments[cur_prev_idx]
        if (start_seg.start_seconds - cand.start_seconds) > window_seconds:
            break
        prev_segs.append(cand)
        cur_prev_idx -= 1
    prev_segs.reverse()

    next_segs: List[Segment] = []
    cur_next_idx = end_seg.index  # 0-indexed per il segmento successivo
    while cur_next_idx < len(all_segments) and len(next_segs) < max_segments:
        cand = all_segments[cur_next_idx]
        if (cand.end_seconds - end_seg.end_seconds) > window_seconds:
            break
        next_segs.append(cand)
        cur_next_idx += 1

    return prev_segs, next_segs


def run_rewrite(
    lesson_dir: str,
    target_unit_id: Optional[str] = None,
    force: bool = False,
    force_mock: bool = False,
    ctx: "Optional[RunContext]" = None,
    changed_unit_ids: Optional[List[str]] = None,
    assign_materials: bool = True,
) -> Dict[str, Any]:
    """Rielaborazione delle unità (eventi e annullamento tra unità su ctx, se dato)."""
    with phase_scope(ctx, "rewrite") as scope:
        result = _run_rewrite(lesson_dir, target_unit_id=target_unit_id, force=force, force_mock=force_mock, ctx=ctx,
                              changed_unit_ids=changed_unit_ids, assign_materials=assign_materials)
        if target_unit_id is None and result.get("transient_only") and result.get("failed_units"):
            result = _second_pass(lesson_dir, result, force_mock=force_mock, ctx=ctx)
        if result.get("status") in ("draft_validated", "unit_regenerated"):
            from rt.services.classifier import classify_units
            classify_units(lesson_dir, ctx=ctx, force_mock=force_mock)
        return scope.complete(result)


SECOND_PASS_PAUSE_SECONDS = 20.0


def _second_pass(lesson_dir: str, first: Dict[str, Any], *, force_mock: bool, ctx) -> Dict[str, Any]:
    """Unità fallite solo per rete, timeout, 429 o 5xx: dopo una pausa si ritentano soltanto
    quelle, tenendo le altre già fatte. Senza, un minuto di rete instabile fa perdere la fase."""
    from rt.llm.cancel import raise_if_cancelled
    failed_ids = [item["unit_id"] for item in first["failed_units"]]
    pause = 0.0 if force_mock else SECOND_PASS_PAUSE_SECONDS
    LOG.warning("Rielaborazione: %d unità fallite per problemi temporanei (%s), nuovo tentativo tra %.0f s",
                len(failed_ids), ", ".join(failed_ids), pause)
    if ctx is not None:
        ctx.progress("rewrite", message=f"Rete instabile: riprovo {len(failed_ids)} unità tra pochi secondi", track="rewrite")
    deadline = time.monotonic() + pause
    while time.monotonic() < deadline:
        raise_if_cancelled()
        if ctx is not None:
            ctx.check_cancelled()
        time.sleep(min(1.0, max(0.0, deadline - time.monotonic())))
    overall = first.get("processed_units", 0) + len(failed_ids)
    second = _run_rewrite(lesson_dir, force_mock=force_mock, ctx=ctx, changed_unit_ids=failed_ids,
                          assign_materials=False, progress_base=(overall - len(failed_ids), overall))
    second["processed_units"] = first.get("processed_units", 0) + second.get("processed_units", 0)
    second["second_pass"] = failed_ids
    return second


def _run_rewrite(
    lesson_dir: str,
    target_unit_id: Optional[str] = None,
    force: bool = False,
    force_mock: bool = False,
    ctx: "Optional[RunContext]" = None,
    changed_unit_ids: Optional[List[str]] = None,
    assign_materials: bool = True,
    progress_base: Optional[tuple] = None,
) -> Dict[str, Any]:
    """Esegue la rielaborazione delle unità didattiche a finestre scorrevoli con checkpointing continuo."""
    yaml_path = lesson_path(lesson_dir, "info.yaml")
    info = read_info_yaml(yaml_path)

    outline = load_outline(lesson_dir)
    segments_data = load_segments_json(lesson_path(lesson_dir, "segments.json"))
    
    seg_by_id: Dict[str, Segment] = {s.id: s for s in segments_data.segments}
    all_segments = segments_data.segments
    all_outline_units = [u for m in outline.macro_sections for u in m.units]
    outline_units_map = {u.id: u for u in all_outline_units}

    # Carica o inizializza draft
    draft_path = get_draft_path(lesson_dir)
    if fs.isfile(draft_path):
        try:
            draft = load_draft(lesson_dir)
        except Exception:
            draft = Draft(schema_version="1.0", lesson_id=os.path.basename(os.path.abspath(lesson_dir)), units=[])
    else:
        draft = Draft(schema_version="1.0", lesson_id=os.path.basename(os.path.abspath(lesson_dir)), units=[])
        
    draft_units_map = {u.unit_id: u for u in draft.units}
    fixed_titles = {u.unit_id: u.title for u in draft.units}
    
    manifest_before = load_manifest(lesson_dir)
    old_draft_hash = (
        manifest_before.phase_records.get("rewrite", {})
        .get("artifact_fingerprints", {})
        .get("draft.json")
        if manifest_before and manifest_before.phase_records
        else None
    )

    # Controllo idempotenza: se valido e non forzato, SKIP immediato senza chiamate LLM
    phase_status, reason = check_phase_status(lesson_dir, "rewrite", target_unit_id=target_unit_id)

    if phase_status == PhaseStatus.VALID and not force and changed_unit_ids is None:
        validation_report = validate_draft(draft, outline, segments_data)
        return {
            "status": "draft_validated",
            "action": "SKIP",
            "skipped": True,
            "reason": reason,
            "processed_units": 0,
            "total_units": len(draft.units),
            "validation_report": validation_report
        }

    # Riconciliazione all'avvio:
    # Se force=True (globale) o se gli input sono STALE o INVALID, non riutilizzare il vecchio draft.json
    if changed_unit_ids is not None:
        draft_units_map = {uid: unit for uid, unit in draft_units_map.items()
                           if uid in outline_units_map and uid not in changed_unit_ids}
        draft.units = [draft_units_map[u.id] for u in all_outline_units if u.id in draft_units_map]
        save_draft(draft, lesson_dir)
    elif (force and not target_unit_id) or (phase_status in (PhaseStatus.STALE, PhaseStatus.INVALID) and not target_unit_id):
        draft = Draft(schema_version="1.0", lesson_id=os.path.basename(os.path.abspath(lesson_dir)), units=[])
        draft_units_map = {}
    elif target_unit_id is not None:
        # La rigenerazione isolata deve ricevere le precedenti già nel draft,
        # anche quando non c'è un checkpoint compatibile per l'intera fase.
        draft_units_map = {uid: unit for uid, unit in draft_units_map.items() if uid in outline_units_map}
    else:
        # Se PARTIAL o recupero checkpoint: verifichiamo la coerenza di ciò che è committato
        ckpt, ckpt_status, ckpt_reason = get_phase_checkpoint(lesson_dir, "rewrite")
        if ckpt and ckpt.get("completed_items"):
            committed_ids = set(ckpt["completed_items"])
            filtered_map = {}
            for u in draft.units:
                if u.unit_id in committed_ids and u.content.strip() and u.source_segment_ids:
                    # Verifica che appartenga all'outline corrente con coordinate coerenti
                    if u.unit_id in outline_units_map:
                        filtered_map[u.unit_id] = u
            draft_units_map = filtered_map
            # Ricostruisce ordinamento e ripulisce draft se necessario
            ordered_units = [draft_units_map[ou.id] for ou in all_outline_units if ou.id in draft_units_map]
            draft.units = ordered_units
            if len(draft.units) != len(draft_units_map) or (fs.isfile(draft_path) and compute_file_sha256(draft_path) != ckpt.get("artifact_fingerprints", {}).get("draft.json")):
                save_draft(draft, lesson_dir)
            if draft_units_map:
                print(f"🔄 [CHECKPOINT RESUME] {len(draft_units_map)}/{len(all_outline_units)} unità didattiche già completate e verificate.")
        else:
            draft = Draft(schema_version="1.0", lesson_id=os.path.basename(os.path.abspath(lesson_dir)), units=[])
            draft_units_map = {}

    action = "FORCE" if force else "RUN"
    
    # Costruisci sommario globale dell'outline per il contesto del modello
    outline_summary_lines = []
    for macro in outline.macro_sections:
        outline_summary_lines.append(f"Capitolo {macro.id}: {macro.title}")
        for u in macro.units:
            outline_summary_lines.append(f"  - {u.id} {u.title}")
    outline_summary = "\n".join(outline_summary_lines)
    
    client = LLMClient(force_mock=force_mock)

    # MF1c: Assegnazione materiali prima della rielaborazione
    # Rigenerando una sola unità si riusa l'assegnazione già fatta (niente immagini rimesse).
    from rt.pipeline.material_mapping import assign_material_pages, clear_material_context, material_context_for_unit
    from rt.llm.cancel import RunCancelled
    from rt.llm.errors import SpendLimitReached
    from rt.pipeline import unit_media
    try:
        # Scaletta nuova: le immagini messe dall'utente vanno nelle unità che ne parlano ora.
        moved = unit_media.replace_if_needed(lesson_dir, outline, force_mock=force_mock, ctx=ctx)
        if moved:
            LOG.info("Immagini dell'utente ricollocate sulla nuova scaletta: %d", moved)
        unit_media.describe_missing(lesson_dir, force_mock=force_mock)
    except (RunCancelled, SpendLimitReached):
        raise
    except Exception as exc:
        LOG.warning("Immagini delle unità non preparate come contesto: %s", exc)
    if not target_unit_id and assign_materials:
        try:
            assign_material_pages(lesson_dir, outline, mock=force_mock, ctx=ctx)
        except (RunCancelled, SpendLimitReached):
            raise
        except Exception as exc:
            LOG.warning("Assegnazione materiali fallita o non disponibile: %s", exc)
            clear_material_context(lesson_dir)

    unit_to_macro = {su.id: str(macro.id) for macro in outline.macro_sections for su in macro.units}
    
    # Raccogli le unità dell'outline che necessitano di generazione
    units_to_process = []
    for macro in outline.macro_sections:
        for u in macro.units:
            if changed_unit_ids is not None:
                if u.id in changed_unit_ids or u.id not in draft_units_map:
                    units_to_process.append(u)
            elif target_unit_id is not None:
                if u.id == target_unit_id:
                    units_to_process.append(u)
            else:
                # Se non forzato e l'unità è già presente e non vuota con provenance integra, possiamo riutilizzarla
                if not force and u.id in draft_units_map:
                    existing_u = draft_units_map[u.id]
                    if existing_u.content.strip() and existing_u.source_segment_ids:
                        continue
                units_to_process.append(u)
                
    processed_count = 0
    total_units_count = len(units_to_process)
    outline_position = {ou.id: pos for pos, ou in enumerate(all_outline_units, start=1)}
    failures = UnitFailureTracker()
    stopped_early = False
    context_floor = 0

    def _emit_unit_progress(u_obj, *, current: int, total: int, unit_state: str) -> None:
        if ctx is None:
            return
        if progress_base is not None:
            # Secondo tentativo: il contatore resta quello della fase intera («4 di 5», non «1 di 4»).
            current, total = progress_base[0] + current, progress_base[1]
        ctx.progress(
            "rewrite",
            current=current,
            total=total,
            message=f"{u_obj.id} {u_obj.title}".strip(),
            unit_id=u_obj.id,
            unit_title=(u_obj.title or "").strip() or None,
            failed=len(failures.failures),
            track="rewrite",
            unit_state=unit_state,
        )
    from rt.core.materials import material_context_parts
    material_parts = material_context_parts(lesson_dir, mock=force_mock, ctx=ctx, include_materials=False)
    if material_parts:
        material_parts = cap_material_parts(material_parts, _configured_context_length(client))
    lesson_notes = lesson_comment_block(lesson_dir, "rewrite")
    # Ultimo uso osservato (modello, usage, output riservato): una chiamata fallita senza usage non lo azzera.
    observed = (None, None, None)

    from rt.core.config import load_config, RewriteConfig
    cfg = load_config()
    rewrite_cfg = getattr(cfg, "rewrite", None) or RewriteConfig()
    context_mode = getattr(rewrite_cfg, "context_mode", "macro")
    parallel_macros = getattr(rewrite_cfg, "parallel_macros", 4)

    if context_mode == "macro":
        import threading
        from concurrent.futures import ThreadPoolExecutor, as_completed
        from contextvars import copy_context
        from rt.llm.cancel import raise_if_cancelled

        macro_map = {str(macro.id): macro for macro in outline.macro_sections}
        macro_groups = []
        for macro in outline.macro_sections:
            m_id = str(macro.id)
            m_units = [u for u in units_to_process if unit_to_macro.get(u.id) == m_id]
            if m_units:
                macro_groups.append((macro, m_units))
        orphan_units = [u for u in units_to_process if unit_to_macro.get(u.id) not in macro_map]
        if orphan_units:
            macro_groups.append((None, orphan_units))

        write_lock = threading.Lock()
        stop_event = threading.Event()

        def process_macro_group(macro, group_units):
            nonlocal stopped_early, processed_count
            macro_client = LLMClient(force_mock=force_mock)
            if client is not None:
                if hasattr(client, "_mock_issue_calls"):
                    macro_client._mock_issue_calls = client._mock_issue_calls
                if hasattr(client, "_mock_review_wait"):
                    macro_client._mock_review_wait = client._mock_review_wait
            macro_observed = (None, None, None)
            macro_context_floor = 0
            macro_material_parts = list(material_parts)
            macro_units_list = macro.units if macro else group_units

            for u in group_units:
                if stop_event.is_set():
                    break
                raise_if_cancelled()
                if ctx is not None:
                    ctx.check_cancelled()

                position = outline_position.get(u.id, 1)
                if ctx is not None:
                    with write_lock:
                        _emit_unit_progress(u, current=position, total=total_units_count, unit_state="running")

                start_seg = seg_by_id[u.start_segment_id]
                end_seg = seg_by_id[u.end_segment_id]
                main_segs = all_segments[start_seg.index - 1 : end_seg.index]
                main_seg_ids = [s.id for s in main_segs]
                main_text = "\n".join(f"[{s.id}] ({s.start_formatted}) {segment_content(s)}" for s in main_segs)

                prev_segs, next_segs = extract_context_window(
                    all_segments=all_segments,
                    start_seg=start_seg,
                    end_seg=end_seg,
                    window_seconds=90.0,
                    max_segments=20,
                )
                prev_text = "\n".join(s.text_raw for s in prev_segs)
                next_text = "\n".join(s.text_raw for s in next_segs)

                u_pos_in_macro = next((i for i, mu in enumerate(macro_units_list) if mu.id == u.id), len(macro_units_list))
                with write_lock:
                    previous_units = [draft_units_map[mu.id] for mu in macro_units_list[macro_context_floor:u_pos_in_macro]
                                      if mu.id in draft_units_map]

                if getattr(macro_client, "last_usage", None):
                    macro_observed = (macro_client.last_context_model, macro_client.last_usage, getattr(macro_client, "last_max_tokens", None))
                from rt.llm.pricing import get_model_context_length
                m_model, m_usage, m_max_output = macro_observed
                limit = get_model_context_length(m_model["provider"], m_model["model"]) if m_model and m_usage else None
                retained, macro_material_parts = context_for_usage(previous_units, macro_material_parts, limit, m_usage, m_max_output)
                if len(retained) < len(previous_units):
                    macro_context_floor += 1

                prefix = build_rewrite_prefix_parts(
                    outline_summary,
                    [f"Unità {unit.unit_id}: {unit.title}\n{unit.content}" for unit in retained],
                    materials_text="\n\n".join(macro_material_parts),
                    notes_text=lesson_notes,
                )

                u_macro_id = unit_to_macro.get(u.id, "")
                unit_mat_text = material_context_for_unit(lesson_dir, u.id, u_macro_id)

                prompt = build_rewrite_user_prompt(
                    unit_id=u.id,
                    unit_title=u.title,
                    main_segments_text=main_text,
                    main_segment_ids=main_seg_ids,
                    prev_context=prev_text,
                    next_context=next_text,
                    outline_summary=outline_summary,
                    include_prefix=False,
                    unit_materials_text=unit_mat_text,
                )

                u_title = u.title.strip() if getattr(u, "title", None) else ""
                if len(u_title) > 28:
                    u_title = u_title[:25] + "..."
                unit_label = f"unit {position}/{len(all_outline_units)} ({u.id}: {u_title})" if u_title else f"unit {position}/{len(all_outline_units)} ({u.id})"

                try:
                    unit_draft = macro_client.call_structured(
                        prompt=append_extra(lesson_dir, "rewrite", prompt),
                        system_prompt=effective_system("rewrite", REWRITE_SYSTEM_PROMPT),
                        response_model=DraftUnit,
                        job_name="rewrite",
                        unit_id=unit_label,
                        lesson_dir=lesson_dir,
                        prompt_prefix=prefix,
                    )
                except Exception as exc:
                    from rt.llm.errors import DeferredCall, DeferredPhase
                    if isinstance(exc, (DeferredCall, DeferredPhase)):
                        raise
                    if not is_unit_failure(exc):
                        stop_event.set()
                        raise
                    with write_lock:
                        title = (u.title or "").strip()
                        failure = failures.failed(u.id, f"{position}/{len(all_outline_units)} ({u.id}{': ' + title if title else ''})", exc)
                        LOG.error("Rewrite unità %s non riuscita: %s", u.id, failure.message)
                        if ctx is not None:
                            ctx.emit(Notice(level="warning", message=f"Rielaborazione dell'unità {failure.label} non riuscita: {failure.message}"))
                            _emit_unit_progress(u, current=processed_count, total=total_units_count, unit_state="failed")
                        if failures.too_many():
                            stopped_early = True
                            stop_event.set()
                    continue

                unit_draft.start_segment_id = u.start_segment_id
                unit_draft.content = headings_to_bold(unit_draft.content)
                unit_draft.end_segment_id = u.end_segment_id
                unit_draft.unit_id = u.id
                if changed_unit_ids is not None:
                    unit_draft.title = fixed_titles.get(u.id, u.title)
                if not unit_draft.source_segment_ids:
                    unit_draft.source_segment_ids = main_seg_ids
                else:
                    start_idx = seg_by_id[u.start_segment_id].index
                    end_idx = seg_by_id[u.end_segment_id].index
                    valid_ids = [
                        s_id for s_id in unit_draft.source_segment_ids
                        if s_id in seg_by_id and start_idx <= seg_by_id[s_id].index <= end_idx
                    ]
                    valid_ids.sort(key=lambda s_id: seg_by_id[s_id].index)
                    seen_s = set()
                    dedup_ids = []
                    for s_id in valid_ids:
                        if s_id not in seen_s:
                            dedup_ids.append(s_id)
                            seen_s.add(s_id)
                    unit_draft.source_segment_ids = dedup_ids if dedup_ids else main_seg_ids

                with write_lock:
                    failures.succeeded()
                    draft_units_map[u.id] = unit_draft
                    processed_count += 1

                    ordered_units = [draft_units_map[ou.id] for ou in all_outline_units if ou.id in draft_units_map]
                    draft.units = ordered_units
                    save_draft(draft, lesson_dir)

                    source_fp = compute_source_fingerprint(lesson_dir, "rewrite")
                    draft_hash = compute_file_sha256(draft_path)
                    record_phase_checkpoint(
                        lesson_dir=lesson_dir,
                        phase_name="rewrite",
                        source_fingerprint=source_fp,
                        artifact_fingerprints={"draft.json": draft_hash},
                        completed_items=[ou.unit_id for ou in draft.units],
                    )
                    _emit_unit_progress(u, current=processed_count, total=total_units_count, unit_state="done")

        if macro_groups:
            from rt.llm.errors import DeferredCall, DeferredPhase
            deferred_calls = []
            max_workers = min(max(1, parallel_macros), len(macro_groups))
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                futures = [
                    pool.submit(copy_context().run, process_macro_group, macro, m_units)
                    for macro, m_units in macro_groups
                ]
                for future in as_completed(futures):
                    try:
                        future.result()
                    except (DeferredCall, DeferredPhase) as dc:
                        deferred_calls.append(dc)
            if deferred_calls:
                from rt.llm.deferred import raise_deferred_phase
                raise_deferred_phase(deferred_calls, phase="rewrite")

    else:
        for idx, u in enumerate(units_to_process, start=1):
            # Posizione nella lezione (es. 8/31), anche quando si riprende da un checkpoint
            position, of_total = ((idx, total_units_count) if target_unit_id
                                  else (outline_position.get(u.id, idx), total_units_count))
            if ctx is not None:
                # Annullamento solo tra un'unità e l'altra: le unità già elaborate sono nel
                # checkpoint e una nuova run riprende da lì.
                ctx.check_cancelled()
                _emit_unit_progress(u, current=position, total=of_total, unit_state="running")
            start_seg = seg_by_id[u.start_segment_id]
            end_seg = seg_by_id[u.end_segment_id]
            
            # Segmenti principali: dal start_seg.index al end_seg.index (inclusi)
            main_segs = all_segments[start_seg.index - 1 : end_seg.index]
            main_seg_ids = [s.id for s in main_segs]
            main_text = "\n".join(f"[{s.id}] ({s.start_formatted}) {segment_content(s)}" for s in main_segs)
            
            # Contesto temporale basato su ~90s (precedente e successivo, max 20 segmenti)
            prev_segs, next_segs = extract_context_window(
                all_segments=all_segments,
                start_seg=start_seg,
                end_seg=end_seg,
                window_seconds=90.0,
                max_segments=20
            )
            prev_text = "\n".join(s.text_raw for s in prev_segs)
            next_text = "\n".join(s.text_raw for s in next_segs)
            current_position = outline_position[u.id] - 1
            previous_units = [draft_units_map[unit.id] for unit in all_outline_units[context_floor:current_position]
                              if unit.id in draft_units_map]
            if getattr(client, "last_usage", None):
                observed = (client.last_context_model, client.last_usage, getattr(client, "last_max_tokens", None))
            from rt.llm.pricing import get_model_context_length
            model, usage, max_output = observed
            limit = get_model_context_length(model["provider"], model["model"]) if model and usage else None
            retained, material_parts = context_for_usage(previous_units, material_parts, limit, usage, max_output)
            if len(retained) < len(previous_units):
                # La finestra avanza di una unità: le chiamate successive non reinseriscono
                # quelle già tolte e non si stima la dimensione del nuovo prompt.
                context_floor = outline_position[previous_units[0].unit_id]
            prefix = build_rewrite_prefix_parts(outline_summary, [
                f"Unità {unit.unit_id}: {unit.title}\n{unit.content}" for unit in retained],
                materials_text="\n\n".join(material_parts),
                notes_text=lesson_notes)
            
            u_macro_id = unit_to_macro.get(u.id, "")
            unit_mat_text = material_context_for_unit(lesson_dir, u.id, u_macro_id)

            prompt = build_rewrite_user_prompt(
                unit_id=u.id,
                unit_title=u.title,
                main_segments_text=main_text,
                main_segment_ids=main_seg_ids,
                prev_context=prev_text,
                next_context=next_text,
                outline_summary=outline_summary,
                include_prefix=False,
                unit_materials_text=unit_mat_text,
            )
            
            u_title = u.title.strip() if getattr(u, "title", None) else ""
            if len(u_title) > 28:
                u_title = u_title[:25] + "..."
            unit_label = f"unit {idx}/{total_units_count} ({u.id}: {u_title})" if u_title else f"unit {idx}/{total_units_count} ({u.id})"

            try:
                unit_draft = client.call_structured(
                    prompt=append_extra(lesson_dir, "rewrite", prompt),
                    system_prompt=effective_system("rewrite", REWRITE_SYSTEM_PROMPT),
                    response_model=DraftUnit,
                    job_name="rewrite",
                    unit_id=unit_label,
                    lesson_dir=lesson_dir,
                    prompt_prefix=prefix,
                )
            except Exception as exc:
                if not is_unit_failure(exc):
                    raise
                # L'unità resta fuori dal draft e dal checkpoint: le altre proseguono e una nuova
                # run rifà solo le unità mancanti.
                title = (u.title or "").strip()
                failure = failures.failed(u.id, f"{position}/{of_total} ({u.id}{': ' + title if title else ''})", exc)
                LOG.error("Rewrite unità %s non riuscita: %s", u.id, failure.message)
                if ctx is not None:
                    ctx.emit(Notice(level="warning", message=f"Rielaborazione dell'unità {failure.label} non riuscita: {failure.message}"))
                    _emit_unit_progress(u, current=processed_count, total=of_total, unit_state="failed")
                if failures.too_many():
                    stopped_early = True
                    break
                continue
            failures.succeeded()

            # Forziamo rigorosamente la rispondenza della provenance prima del commit
            unit_draft.content = headings_to_bold(unit_draft.content)
            unit_draft.start_segment_id = u.start_segment_id
            unit_draft.end_segment_id = u.end_segment_id
            unit_draft.unit_id = u.id
            if changed_unit_ids is not None:
                unit_draft.title = fixed_titles.get(u.id, u.title)
            if not unit_draft.source_segment_ids:
                unit_draft.source_segment_ids = main_seg_ids
            else:
                # Filtra solo i segmenti validi ed entro l'intervallo outline dell'unità [start .. end]
                start_idx = seg_by_id[u.start_segment_id].index
                end_idx = seg_by_id[u.end_segment_id].index
                valid_ids = [
                    s_id for s_id in unit_draft.source_segment_ids
                    if s_id in seg_by_id and start_idx <= seg_by_id[s_id].index <= end_idx
                ]
                # Ordina rigorosamente per indice temporale ed elimina duplicati
                valid_ids.sort(key=lambda s_id: seg_by_id[s_id].index)
                seen_s = set()
                dedup_ids = []
                for s_id in valid_ids:
                    if s_id not in seen_s:
                        dedup_ids.append(s_id)
                        seen_s.add(s_id)
                unit_draft.source_segment_ids = dedup_ids if dedup_ids else main_seg_ids
                
            draft_units_map[u.id] = unit_draft
            processed_count += 1

            # Ordinamento canonico e checkpoint atomico su disco
            ordered_units = [draft_units_map[ou.id] for ou in all_outline_units if ou.id in draft_units_map]
            draft.units = ordered_units
            save_draft(draft, lesson_dir)

            source_fp = compute_source_fingerprint(lesson_dir, "rewrite")
            draft_hash = compute_file_sha256(draft_path)
            record_phase_checkpoint(
                lesson_dir=lesson_dir,
                phase_name="rewrite",
                source_fingerprint=source_fp,
                artifact_fingerprints={"draft.json": draft_hash},
                completed_items=[ou.unit_id for ou in draft.units]
            )
            _emit_unit_progress(u, current=processed_count, total=of_total, unit_state="done")
        
    # Verifica stato finale
    ordered_units = [draft_units_map[ou.id] for ou in all_outline_units if ou.id in draft_units_map]
    draft.units = ordered_units

    all_outline_uids = [ou.id for ou in all_outline_units]
    is_fully_covered = all(uid in draft_units_map for uid in all_outline_uids)
    if failures.failures:
        record_phase_checkpoint(
            lesson_dir=lesson_dir,
            phase_name="rewrite",
            source_fingerprint=compute_source_fingerprint(lesson_dir, "rewrite"),
            artifact_fingerprints={"draft.json": compute_file_sha256(draft_path)} if fs.isfile(draft_path) else None,
            completed_items=[ou.unit_id for ou in draft.units],
            metadata={"failed_units": failures.as_dicts()},
        )

    from rt.pipeline.review import drop_vanished_unit_issues
    drop_vanished_unit_issues(lesson_dir)

    if target_unit_id:
        source_fp = compute_source_fingerprint(lesson_dir, "rewrite", target_unit_id=target_unit_id)
        draft_hash = compute_file_sha256(draft_path)
        record_phase_fingerprint(
            lesson_dir=lesson_dir,
            phase_name="rewrite",
            source_fingerprint=source_fp,
            artifact_fingerprints={"draft.json": draft_hash},
            unit_id=target_unit_id
        )
        if force or processed_count > 0:
            mark_downstream_stale(lesson_dir, "rewrite", target_unit_id=target_unit_id)

        if is_fully_covered:
            validation_report = validate_draft(draft, outline, segments_data)
            init_or_update_manifest(
                lesson_dir=lesson_dir,
                lesson_id=os.path.basename(os.path.abspath(lesson_dir)),
                date=info.get("data", "0000-00-00"),
                subject=info.get("materia", "MATERIA"),
                topics=info.get("argomenti", "Argomenti"),
                current_state=WorkflowState.DRAFT_VALIDATED.value
            )
            transition_to(yaml_path, WorkflowState.DRAFT_VALIDATED, allow_force=True)
            status_msg = "draft_validated"
        else:
            validation_report = {"valid": True, "note": f"Unità {target_unit_id} rigenerata, draft complessivo parziale"}
            status_msg = "unit_regenerated"
    elif is_fully_covered:
        validation_report = validate_draft(draft, outline, segments_data)
        source_fp = compute_source_fingerprint(lesson_dir, "rewrite")
        draft_hash = compute_file_sha256(draft_path)

        _cfg = load_config()
        _job_cfg = _cfg.jobs.get("rewrite") or _cfg.llm.get("rewrite")
        _provenance = {
            "provider": _job_cfg.primary.provider if (_job_cfg and _job_cfg.primary) else None,
            "model": _job_cfg.primary.model if (_job_cfg and _job_cfg.primary) else None,
        }

        record_phase_fingerprint(
            lesson_dir=lesson_dir,
            phase_name="rewrite",
            source_fingerprint=source_fp,
            artifact_fingerprints={"draft.json": draft_hash},
            metadata=_provenance,
        )
        if (force or phase_status == PhaseStatus.STALE or processed_count > 0) and (old_draft_hash is None or old_draft_hash != draft_hash):
            mark_downstream_stale(lesson_dir, "rewrite")

        init_or_update_manifest(
            lesson_dir=lesson_dir,
            lesson_id=os.path.basename(os.path.abspath(lesson_dir)),
            date=info.get("data", "0000-00-00"),
            subject=info.get("materia", "MATERIA"),
            topics=info.get("argomenti", "Argomenti"),
            current_state=WorkflowState.DRAFT_VALIDATED.value
        )
        transition_to(yaml_path, WorkflowState.DRAFT_VALIDATED, allow_force=(force or phase_status in (PhaseStatus.STALE, PhaseStatus.INVALID, PhaseStatus.PARTIAL)))
        status_msg = "draft_validated"
    else:
        validation_report = {"valid": False, "reason": "Draft parziale"}
        status_msg = "draft_partial"
    
    return {
        "status": status_msg,
        "action": action,
        "skipped": False,
        "reason": "explicit user-requested rerun" if force else f"processed {processed_count} unit(s)",
        "processed_units": processed_count,
        "total_units": len(draft.units),
        "validation_report": validation_report,
        "completed_units": len(draft.units),
        "expected_units": len(all_outline_uids),
        "failed_units": failures.as_dicts(),
        "transient_only": failures.only_transient(),
        "stopped_early": stopped_early,
    }
