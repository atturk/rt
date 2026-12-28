"""
rt.pipeline.outline
Fase B: OUTLINE.
Genera la struttura gerarchica della lezione tramite LLM vincolando i timestamp
ai soli segment_id esistenti, e ne valida la coerenza e la copertura didattica.
"""

import logging
import math
import os
import json
import re
import time
from typing import Dict, Any, List, Optional, Set
from rt.core.models import Outline, OutlineUnit, Segment, SegmentsData, LessonTopics
from rt.core.segments import load_segments_json, segment_content
from rt.core.state import read_info_yaml, transition_to, WorkflowState
from rt.core.manifest import init_or_update_manifest
from rt.llm.client import LLMClient
from rt.llm.prompts import (
    OUTLINE_SYSTEM_PROMPT,
    build_outline_user_prompt,
    build_outline_revision_followup_prompt,
    build_outline_selfrepair_followup_prompt,
)
from rt.pipeline.validator import validate_outline, ValidationError
from rt.core.lesson_paths import lesson_path
from rt.core.config import load_config
from rt.services.prompt_settings import append_extra, effective_system, lesson_comment_block


from rt.core.encoding import sanitize_object_encoding
from rt.core.idempotency import (
    PhaseStatus,
    check_phase_status,
    compute_source_fingerprint,
    compute_file_sha256,
    record_phase_fingerprint,
    mark_downstream_stale,
)
from rt.services.context import RunContext, phase_scope
from rt.storage import fs

LOG = logging.getLogger(__name__)
MAX_UNIT_WORDS = 1000
_SPLIT_TITLE_RE = re.compile(r"\s\(\d+/\d+\)$")


def _split_unit_segments(unit_segs: List[Segment], word_counts: List[int], total_words: int) -> List[List[Segment]]:
    """Divide i segmenti di un'unità in N = ceil(parole / MAX_UNIT_WORDS) parti consecutive,
    scegliendo i confini più vicini ai punti ideali e preferendo la pausa più lunga entro ±15%."""
    m = len(unit_segs)
    n_parts = min(m, math.ceil(total_words / MAX_UNIT_WORDS))
    if n_parts <= 1:
        return [unit_segs]

    cum_words = [0] * (m + 1)
    for idx, wc in enumerate(word_counts, start=1):
        cum_words[idx] = cum_words[idx - 1] + wc

    part_words = total_words / n_parts
    tolerance = 0.15 * part_words
    prev_b = 0
    boundaries: List[int] = []

    for k in range(1, n_parts):
        ideal = total_words * k / n_parts
        min_b = prev_b + 1
        max_b = m - (n_parts - k)
        valid = range(min_b, max_b + 1)
        in_window = [b for b in valid if abs(cum_words[b] - ideal) <= tolerance]
        if in_window:
            best_b = min(
                in_window,
                key=lambda b: (
                    -round(unit_segs[b].start_seconds - unit_segs[b - 1].end_seconds, 6),
                    abs(cum_words[b] - ideal),
                    b,
                ),
            )
        else:
            best_b = min(
                valid,
                key=lambda b: (
                    abs(cum_words[b] - ideal),
                    -round(unit_segs[b].start_seconds - unit_segs[b - 1].end_seconds, 6),
                    b,
                ),
            )
        boundaries.append(best_b)
        prev_b = best_b

    slices = zip([0] + boundaries, boundaries + [m])
    return [unit_segs[s_idx:e_idx] for s_idx, e_idx in slices]


def split_long_units(
    outline: Outline,
    segments_data: SegmentsData,
    *,
    fixed_unit_ids: Optional[Set[str]] = None,
) -> Outline:
    """Divide deterministicamente le unità che superano MAX_UNIT_WORDS parole di trascrizione."""
    all_segments = segments_data.segments
    pos_by_id = {s.id: i for i, s in enumerate(all_segments)}
    fixed = fixed_unit_ids or set()
    new_macros = []

    for macro in outline.macro_sections:
        new_units: List[OutlineUnit] = []
        macro_changed = False

        for unit in macro.units:
            if unit.id in fixed:
                new_units.append(unit)
                continue

            start_pos = pos_by_id.get(unit.start_segment_id)
            end_pos = pos_by_id.get(unit.end_segment_id)
            if start_pos is None or end_pos is None or start_pos > end_pos:
                new_units.append(unit)
                continue

            unit_segs = all_segments[start_pos : end_pos + 1]
            if len(unit_segs) < 2:
                new_units.append(unit)
                continue

            word_counts = [len(s.text_raw.split()) for s in unit_segs]
            total_words = sum(word_counts)
            if total_words <= MAX_UNIT_WORDS:
                new_units.append(unit)
                continue

            if _SPLIT_TITLE_RE.search(unit.title.strip()) and total_words <= int(MAX_UNIT_WORDS * 1.35):
                new_units.append(unit)
                continue

            parts = _split_unit_segments(unit_segs, word_counts, total_words)
            if len(parts) <= 1:
                new_units.append(unit)
                continue

            macro_changed = True
            base_title = unit.title.strip()
            n_parts = len(parts)
            LOG.info("Scaletta: unità %s divisa in %d (%d parole)", unit.id, n_parts, total_words)
            for part_idx, part_segs in enumerate(parts, start=1):
                new_units.append(
                    OutlineUnit(
                        id=unit.id,
                        title=f"{base_title} ({part_idx}/{n_parts})",
                        start_segment_id=part_segs[0].id,
                        end_segment_id=part_segs[-1].id,
                        key_concepts=list(unit.key_concepts),
                    )
                )

        if macro_changed:
            used_ids = {u.id for u in new_units if u.id in fixed}
            renumbered: List[OutlineUnit] = []
            counter = 1
            for u in new_units:
                if u.id in fixed:
                    renumbered.append(u)
                    continue
                while f"{macro.id}.{counter}" in used_ids:
                    counter += 1
                new_id = f"{macro.id}.{counter}"
                used_ids.add(new_id)
                counter += 1
                renumbered.append(u.model_copy(update={"id": new_id}))
            new_macros.append(macro.model_copy(update={"units": renumbered}))
        else:
            new_macros.append(macro)

    return outline.model_copy(update={"macro_sections": new_macros})


def get_outline_path(lesson_dir: str) -> str:
    return lesson_path(lesson_dir, "outline.json")


def load_outline(lesson_dir: str) -> Outline:
    path = get_outline_path(lesson_dir)
    if not fs.isfile(path):
        raise FileNotFoundError(f"outline.json non trovato in '{lesson_dir}'")
    with fs.open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    cleaned_data = sanitize_object_encoding(data)
    return Outline.model_validate(cleaned_data)


def _kept_generated_topics(lesson_dir: str, path: str) -> Optional[List[str]]:
    """Argomenti generati della scaletta precedente, se il build li ha già scritti in info.yaml.
    Una scaletta rifatta (fase forzata, Aggiorna, revisione) non li rigenera perché info.yaml
    ora ha gli argomenti: senza riportarli cambierebbe l'impronta di prepare e outline
    (vedi _info_fingerprint_strs) e le fasi risulterebbero non valide."""
    if not fs.isfile(path):
        return None
    try:
        with fs.open(path, "r", encoding="utf-8") as f:
            previous = json.load(f).get("generated_topics") or []
        topics = read_info_yaml(lesson_path(lesson_dir, "info.yaml")).get("argomenti")
    except (OSError, ValueError, AttributeError):
        return None
    if previous and topics and str(topics).strip() == ", ".join(previous):
        return previous
    return None


def save_outline(outline: Outline, lesson_dir: str) -> None:
    path = get_outline_path(lesson_dir)
    if not outline.generated_topics:
        kept = _kept_generated_topics(lesson_dir, path)
        if kept:
            outline = outline.model_copy(update={"generated_topics": kept})
    try:
        previous = load_outline(lesson_dir) if fs.isfile(path) else None
    except Exception:  # noqa: BLE001 - una scaletta illeggibile si sostituisce e basta
        previous = None
    # Unità nuove dietro gli stessi numeri: bussola e stati restano nella versione di prima.
    from rt.services.study_reset import outline_replaced as study_outline_replaced
    study_outline_replaced(lesson_dir, previous, outline)
    tmp_path = path + ".tmp"
    data = sanitize_object_encoding(outline.model_dump(mode="json"))
    with fs.open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    fs.replace(tmp_path, path)
    from rt.pipeline.unit_media import outline_replaced
    outline_replaced(lesson_dir, previous, outline)


OUTLINE_TRANSIENT_PAUSE_SECONDS = 20.0


def _call_with_transient_pause(client, request):
    """Come per la rielaborazione: se la rete cade anche dopo i ritentativi rapidi del client,
    si aspetta un po' e si ritenta la scaletta una volta, invece di far fallire la fase."""
    from rt.llm.cancel import raise_if_cancelled
    from rt.pipeline.unit_failures import is_transient_failure
    try:
        return client.call_structured(**request)
    except Exception as exc:
        if not is_transient_failure(exc):
            raise
        LOG.warning("Scaletta: errore temporaneo (%s), nuovo tentativo tra %.0f s",
                       type(exc).__name__, OUTLINE_TRANSIENT_PAUSE_SECONDS)
        deadline = time.monotonic() + OUTLINE_TRANSIENT_PAUSE_SECONDS
        while time.monotonic() < deadline:
            raise_if_cancelled()
            time.sleep(min(1.0, max(0.0, deadline - time.monotonic())))
    return client.call_structured(**request)


def _generate_validated_outline(
    client: LLMClient,
    system_prompt: str,
    base_history: list,
    final_user_prompt: str,
    segments_data,
    lesson_dir: str,
    max_repair_attempts: int = 2,
    additional_validation=None,
):
    history = list(base_history)
    current_prompt = final_user_prompt
    last_error = None
    for attempt in range(max_repair_attempts + 1):
        request = dict(prompt=current_prompt, system_prompt=system_prompt, response_model=Outline,
                       job_name="outline", lesson_dir=lesson_dir, history=history or None)
        outline = _call_with_transient_pause(client, request)
        try:
            report = validate_outline(outline, segments_data)
            if additional_validation:
                additional_validation(outline)
            return outline, report
        except ValidationError as e:
            last_error = e
            if attempt >= max_repair_attempts:
                raise
            print(f"⚠️  Outline non valida (tentativo {attempt+1}/{max_repair_attempts+1}): {e}\n"
                  f"   Richiedo correzione automatica all'LLM...")
            outline_json = json.dumps(outline.model_dump(mode="json"), ensure_ascii=False, indent=2)
            history = history + [
                {"role": "user", "content": current_prompt},
                {"role": "assistant", "content": outline_json},
            ]
            current_prompt = build_outline_selfrepair_followup_prompt(str(e))
    raise last_error


def _source_separator_label(source_id: str, by_id: Dict[str, Any], audio_num: Dict[Any, int],
                            part: int = 0) -> str:
    src = by_id.get(source_id)
    if src is None:
        return f"--- {source_id} ---"
    name = os.path.basename(src.file)
    if src.tipo == "audio":
        if src.parti and len(src.parti) > 1:
            name = src.parti[part].nome
        num = audio_num.get((src.id, part))
        return f"--- Registrazione {num}: {name} ---" if num is not None else f"--- Registrazione: {name} ---"
    if src.tipo == "appunti":
        return f"--- Appunti: {name} ---"
    return f"--- Materiale: {name} ---"


def _part_starts(src: Any) -> Optional[List[float]]:
    """Inizio (secondi) di ogni registrazione dentro un audio unito; None se non è unito o mancano le durate."""
    parti = src.parti or []
    if src.tipo != "audio" or len(parti) < 2 or any(p.durata_s is None for p in parti):
        return None
    starts, total = [], 0.0
    for p in parti:
        starts.append(total)
        total += float(p.durata_s)
    return starts


def segments_summary(lesson_dir: str, segments_data: SegmentsData) -> str:
    """Costruisce il sommario dei segmenti per il prompt dell'outline, inserendo i segnaposti
    al cambio fonte (o di registrazione dentro un audio unito) quando ce n'è più di una."""
    import bisect
    distinct_sources = {s.source_file for s in segments_data.segments if s.source_file}
    by_id: Dict[str, Any] = {}
    if distinct_sources:
        from rt.core.sources import load_sources
        try:
            by_id = {src.id: src for src in load_sources(lesson_dir, readonly=True)}
        except Exception:
            by_id = {}
    part_starts = {sid: starts for sid in distinct_sources
                   if sid in by_id and (starts := _part_starts(by_id[sid])) is not None}
    markers = len(distinct_sources) > 1 or bool(part_starts)
    audio_num: Dict[Any, int] = {}
    if markers:
        audio_sources = sorted((src for src in by_id.values() if src.tipo == "audio"), key=lambda src: src.ordine)
        for src in audio_sources:
            for part in range(len(part_starts[src.id]) if src.id in part_starts else 1):
                audio_num[(src.id, part)] = len(audio_num) + 1

    summary_lines: List[str] = []
    prev_key: Any = object()
    for s in segments_data.segments:
        if markers and s.source_file:
            starts = part_starts.get(s.source_file)
            # Un segmento che inizia a cavallo della giunzione (entro mezzo secondo) va alla registrazione nuova.
            part = max(0, bisect.bisect_right(starts, s.start_seconds + 0.5) - 1) if starts else 0
            key = (s.source_file, part)
            if key != prev_key:
                summary_lines.append(_source_separator_label(s.source_file, by_id, audio_num, part))
            prev_key = key
        text_preview = " ".join(segment_content(s).split()[:18])
        summary_lines.append(f"[{s.id}] {s.start_formatted} - {s.end_formatted}: {text_preview}")
    return "\n".join(summary_lines)


def run_outline(lesson_dir: str, force: bool = False, force_mock: bool = False, ctx: "Optional[RunContext]" = None) -> Dict[str, Any]:
    """Genera e valida l'outline della lezione (eventi su ctx, se dato)."""
    with phase_scope(ctx, "outline") as scope:
        return scope.complete(_run_outline(lesson_dir, force=force, force_mock=force_mock))


def _run_outline(lesson_dir: str, force: bool = False, force_mock: bool = False) -> Dict[str, Any]:
    """Genera e valida l'outline della lezione."""
    yaml_path = lesson_path(lesson_dir, "info.yaml")
    info = read_info_yaml(yaml_path)
    date_val = info.get("data", "0000-00-00")
    subject_val = info.get("materia", "MATERIA")
    topics_val = info.get("argomenti") or None
    
    segments_path = lesson_path(lesson_dir, "segments.json")
    if not fs.isfile(segments_path):
        raise FileNotFoundError(f"Segmenti della trascrizione mancanti per '{lesson_dir}': esegui prima la fase Preparazione.")
        
    segments_data = load_segments_json(segments_path)
    
    # Controllo idempotenza: se valido e non forzato, SKIP immediato senza invocare LLM
    phase_status, reason = check_phase_status(lesson_dir, "outline")
    if phase_status == PhaseStatus.VALID and not force:
        cached_outline = load_outline(lesson_dir)
        validation_report = validate_outline(cached_outline, segments_data)
        return {
            "status": "outline_validated",
            "action": "SKIP",
            "skipped": True,
            "reason": reason,
            "outline_path": get_outline_path(lesson_dir),
            "validation_report": validation_report
        }
        
    action = "FORCE" if force else "RUN"
    
    # Costruzione sommario segmenti per prompt
    summary = segments_summary(lesson_dir, segments_data)

    prompt = build_outline_user_prompt(date_val, subject_val, topics_val, summary)
    comment_block = lesson_comment_block(lesson_dir, "outline")
    if comment_block:
        prompt += "\n\n" + comment_block
    prompt = append_extra(lesson_dir, "outline", prompt)
    client = LLMClient(force_mock=force_mock)
    
    outline, validation_report = _generate_validated_outline(
        client, effective_system("outline", OUTLINE_SYSTEM_PROMPT), [], prompt, segments_data, lesson_dir
    )
    outline = split_long_units(outline, segments_data)
    validation_report = validate_outline(outline, segments_data)
    
    # Generazione automatica argomenti se non specificati dall'utente
    if not topics_val or not str(topics_val).strip():
        try:
            macro_summary = "\n".join(f"- {m.id}. {m.title}" for m in outline.macro_sections)
            topics_prompt = (
                f"Sulla base del titolo della lezione e dei macro capitoli seguenti, "
                f"estrai da 3 a 6 argomenti principali sintetici in linguaggio naturale (stile elenco/indice).\n\n"
                f"Titolo lezione: {outline.lesson_title}\n"
                f"Materia: {subject_val}\n"
                f"Macro capitoli:\n{macro_summary}\n"
            )
            topics_res = client.call_structured(
                prompt=topics_prompt,
                system_prompt="Sei un assistente didattico accademico. Estrai gli argomenti sintetici della lezione.",
                response_model=LessonTopics,
                job_name="outline",
                lesson_dir=lesson_dir,
            )
            if topics_res and topics_res.argomenti:
                outline.generated_topics = [t.strip() for t in topics_res.argomenti if t.strip()]
        except Exception as e:
            from rt.llm.cancel import RunCancelled
            from rt.llm.errors import DeferredCall, DeferredPhase
            if isinstance(e, (RunCancelled, DeferredCall, DeferredPhase)):
                raise
            print(f"⚠️  Generazione automatica argomenti non riuscita: {e}")

    # Salvataggio atomico
    save_outline(outline, lesson_dir)
    
    # Registrazione fingerprint e invalidazione downstream
    source_fp = compute_source_fingerprint(lesson_dir, "outline")
    out_hash = compute_file_sha256(get_outline_path(lesson_dir))
    _cfg = load_config()
    _job_cfg = _cfg.jobs.get("outline") or _cfg.llm.get("outline")
    _provenance = {
        "provider": _job_cfg.primary.provider if (_job_cfg and _job_cfg.primary) else None,
        "model": _job_cfg.primary.model if (_job_cfg and _job_cfg.primary) else None,
    }
    record_phase_fingerprint(lesson_dir, "outline", source_fp, {"outline.json": out_hash}, metadata=_provenance)
    if force or phase_status == PhaseStatus.STALE:
        mark_downstream_stale(lesson_dir, "outline")
    
    # Aggiornamento manifest e transizione stato
    init_or_update_manifest(
        lesson_dir=lesson_dir,
        lesson_id=os.path.basename(os.path.abspath(lesson_dir)),
        date=date_val,
        subject=subject_val,
        topics=topics_val,
        current_state=WorkflowState.OUTLINE_VALIDATED.value,
        coverage_stats=validation_report
    )
    transition_to(yaml_path, WorkflowState.OUTLINE_VALIDATED, allow_force=(force or phase_status in (PhaseStatus.STALE, PhaseStatus.INVALID)))
    
    return {
        "status": "outline_validated",
        "action": action,
        "skipped": False,
        "reason": "explicit user-requested rerun" if force else reason,
        "outline_path": get_outline_path(lesson_dir),
        "validation_report": validation_report
    }


def run_outline_revision(lesson_dir: str, feedback: str, force_mock: bool = False) -> Dict[str, Any]:
    """Rigenera l'outline incorporando un feedback testuale libero dell'utente.
    A differenza di run_outline(), ignora sempre l'idempotenza: una revisione è
    per definizione una richiesta esplicita dell'utente."""
    yaml_path = lesson_path(lesson_dir, "info.yaml")
    info = read_info_yaml(yaml_path)
    date_val = info.get("data", "0000-00-00")
    subject_val = info.get("materia", "MATERIA")
    topics_val = info.get("argomenti") or None

    segments_path = lesson_path(lesson_dir, "segments.json")
    segments_data = load_segments_json(segments_path)

    summary = segments_summary(lesson_dir, segments_data)

    previous_outline = load_outline(lesson_dir)
    previous_outline_json = json.dumps(previous_outline.model_dump(mode="json"), ensure_ascii=False, indent=2)

    original_user_prompt = build_outline_user_prompt(date_val, subject_val, topics_val, summary)
    comment_block = lesson_comment_block(lesson_dir, "outline")
    if comment_block:
        original_user_prompt += "\n\n" + comment_block
    original_user_prompt = append_extra(lesson_dir, "outline", original_user_prompt)
    client = LLMClient(force_mock=force_mock)

    history = [
        {"role": "user", "content": original_user_prompt},
        {"role": "assistant", "content": previous_outline_json},
    ]
    followup_prompt = build_outline_revision_followup_prompt(feedback)
    outline, validation_report = _generate_validated_outline(
        client, effective_system("outline", OUTLINE_SYSTEM_PROMPT), history, followup_prompt, segments_data, lesson_dir
    )
    outline = split_long_units(outline, segments_data)
    validation_report = validate_outline(outline, segments_data)

    save_outline(outline, lesson_dir)

    source_fp = compute_source_fingerprint(lesson_dir, "outline")
    out_hash = compute_file_sha256(get_outline_path(lesson_dir))
    _cfg = load_config()
    _job_cfg = _cfg.jobs.get("outline") or _cfg.llm.get("outline")
    _provenance = {
        "provider": _job_cfg.primary.provider if (_job_cfg and _job_cfg.primary) else None,
        "model": _job_cfg.primary.model if (_job_cfg and _job_cfg.primary) else None,
    }
    record_phase_fingerprint(lesson_dir, "outline", source_fp, {"outline.json": out_hash}, metadata=_provenance)
    mark_downstream_stale(lesson_dir, "outline")

    init_or_update_manifest(
        lesson_dir=lesson_dir,
        lesson_id=os.path.basename(os.path.abspath(lesson_dir)),
        date=date_val,
        subject=subject_val,
        topics=topics_val,
        current_state=WorkflowState.OUTLINE_VALIDATED.value,
        coverage_stats=validation_report
    )
    transition_to(yaml_path, WorkflowState.OUTLINE_VALIDATED, allow_force=True)

    return {
        "status": "outline_validated",
        "action": "REVISION",
        "skipped": False,
        "outline_path": get_outline_path(lesson_dir),
        "validation_report": validation_report
    }
