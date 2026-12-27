"""Stato di ogni unità per la finestra «Riesegui con opzioni…»: dice quali unità Rielaborazione
e Verifica rifarebbero da sole (da aggiornare) e quali hanno modifiche fatte a mano."""
from __future__ import annotations

from typing import Any, Dict, List

from rt.storage import fs
from rt.core.lesson_paths import lesson_path


def _rewrite_states(lesson_dir: str) -> List[Dict[str, Any]]:
    from rt.core.idempotency import PhaseStatus, check_phase_status
    from rt.pipeline.document_edits import edited_unit_dates
    from rt.pipeline.outline import load_outline
    from rt.pipeline.rewrite import load_draft

    outline = load_outline(lesson_dir)
    has_draft = fs.isfile(lesson_path(lesson_dir, "draft.json"))
    in_draft = {u.unit_id for u in load_draft(lesson_dir).units} if has_draft else set()
    status, _ = check_phase_status(lesson_dir, "rewrite")
    # L'impronta di ogni unità contiene scaletta e segmenti interi: se la fase è da aggiornare
    # lo sono tutte le unità; altrimenti mancano solo quelle assenti dalla bozza.
    all_stale = status in (PhaseStatus.STALE, PhaseStatus.INVALID)
    edited = edited_unit_dates(lesson_dir)
    rows = []
    for macro in outline.macro_sections:
        for unit in macro.units:
            state = "missing" if unit.id not in in_draft else ("stale" if all_stale else "valid")
            rows.append({"unit_id": unit.id, "state": state, "edited_at": edited.get(unit.id) or None})
    return rows


def _review_states(lesson_dir: str) -> List[Dict[str, Any]]:
    from rt.core.idempotency import get_phase_checkpoint
    from rt.pipeline.review import _unit_hashes
    from rt.pipeline.review_units import load_review_units
    from rt.pipeline.rewrite import load_draft
    from rt.services.unit_relevance import included_ids

    units = load_draft(lesson_dir).units
    hashes = _unit_hashes(units)
    registry = load_review_units(lesson_dir)
    checkpoint, _, _ = get_phase_checkpoint(lesson_dir, "review")
    checkpoint = checkpoint or {}
    completed = set(checkpoint.get("completed_items") or [])
    old_hashes = checkpoint.get("unit_hashes") or {}
    allowed = included_ids(lesson_dir, units)
    rows = []
    for unit in units:
        uid = unit.unit_id
        entry = registry.get(uid) or {}
        digest = entry.get("text_hash") or old_hashes.get(uid)
        known = bool(entry) or uid in completed
        # Stessa regola di run_review_unit: verificata se nota, non fallita e con il testo di allora.
        if uid not in allowed:
            state = "excluded"
        elif known and entry.get("result") != "failed" and digest == hashes.get(uid):
            state = "valid"
        else:
            state = "stale" if known else "missing"
        rows.append({"unit_id": uid, "state": state, "edited_at": None})
    return rows


def unit_states(lesson_dir: str) -> Dict[str, List[Dict[str, Any]]]:
    out: Dict[str, List[Dict[str, Any]]] = {}
    for phase, fn, needed in (("rewrite", _rewrite_states, "outline.json"),
                              ("review", _review_states, "draft.json")):
        if not fs.isfile(lesson_path(lesson_dir, needed)):
            continue
        try:
            out[phase] = fn(lesson_dir)
        except Exception:
            # Stato per unità non disponibile: la finestra mostra le unità senza icona.
            continue
    return out
