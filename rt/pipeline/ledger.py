"""
rt.pipeline.ledger
Gestione deterministica del Decision Ledger (review_decisions.json) e interfaccia Human-in-the-Loop.
Registra ogni decisione in modo riproducibile e non ri-chiede decisioni già convalidate.
"""
from rt.core.lesson_lock import lesson_locked

import os
import re
import json
import threading
from collections import OrderedDict
from datetime import datetime
from typing import Dict, List, Optional, Set
from rt.pipeline.issue_review import _is_no_diff_issue_type
from rt.core.models import Anchor, DecisionLedger, ReviewDecision, ScienceIssue, ScienceType, Draft
from rt.core.encoding import fix_mojibake, sanitize_object_encoding
from rt.core.lesson_paths import lesson_path
from rt.services.errors import Conflict, Invalid
from rt.storage import fs



_DECISIONS = {"accepted", "rejected", "edited"}


class UnreadableLedger(Conflict):
    def __init__(self):
        super().__init__("unreadable_ledger", "Il registro delle decisioni è illeggibile. "
                         "Ripristina una copia valida di review_decisions.json e riprova.")


def get_ledger_path(lesson_dir: str) -> str:
    return lesson_path(lesson_dir, "review_decisions.json")


def read_ledger_bytes(lesson_dir: str) -> bytes | None:
    try:
        with fs.open(get_ledger_path(lesson_dir), "rb") as f:
            return f.read()
    except FileNotFoundError:
        return None
    except OSError as exc:
        raise UnreadableLedger() from exc


def parse_ledger(raw: bytes | None) -> DecisionLedger:
    if raw is None:
        return DecisionLedger()
    try:
        data = sanitize_object_encoding(json.loads(raw.decode("utf-8")))
        if not isinstance(data, dict) or "decisions" not in data:
            raise ValueError("Elenco delle decisioni mancante.")
        ledger = DecisionLedger.model_validate(data)
        if any(not d.issue_id.strip() or d.decision not in _DECISIONS for d in ledger.decisions):
            raise ValueError("Identificativo o decisione non validi.")
        return ledger
    except (ValueError, RecursionError) as exc:
        raise UnreadableLedger() from exc


def load_ledger(lesson_dir: str, strict: bool = False, *, _migrate: bool = True) -> DecisionLedger:
    """Carica il ledger. Un file illeggibile vale come ledger vuoto, oppure (strict=True)
    solleva l'errore: chi sta per scrivere non deve sovrascrivere dati che non sa leggere."""
    if _migrate:
        from rt.pipeline.review_migration import migrate_review_anchors
        migrate_review_anchors(lesson_dir)
    if strict:
        return parse_ledger(read_ledger_bytes(lesson_dir))
    path = get_ledger_path(lesson_dir)
    if not fs.isfile(path):
        return DecisionLedger(schema_version="1.0", decisions=[])
    try:
        with fs.open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        cleaned_data = sanitize_object_encoding(data)
        if isinstance(cleaned_data, dict) and "decisions" in cleaned_data:
            valid_decisions = []
            for dec in cleaned_data.get("decisions", []):
                try:
                    valid_decisions.append(ReviewDecision.model_validate(dec))
                except Exception as dec_exc:
                    import logging
                    logging.getLogger("rt.api").warning(
                        "Decisione scartata perché non valida (%s): %s",
                        dec.get("issue_id") if isinstance(dec, dict) else dec,
                        dec_exc,
                    )
            return DecisionLedger(
                schema_version=str(cleaned_data.get("schema_version", "1.0")),
                decisions=valid_decisions,
            )
        return DecisionLedger.model_validate(cleaned_data)
    except Exception as exc:
        import logging
        logging.getLogger("rt.api").warning("Caricamento del ledger non riuscito: %s", exc)
        return DecisionLedger(schema_version="1.0", decisions=[])


@lesson_locked
def write_ledger_file(ledger: DecisionLedger, lesson_dir: str) -> None:
    """Scrive review_decisions.json (formato storico), senza toccare il DB."""
    load_ledger(lesson_dir, strict=True, _migrate=False)
    path = get_ledger_path(lesson_dir)
    data = sanitize_object_encoding(ledger.model_dump(mode="json"))
    # channel/actor si scrivono solo quando noti: le decisioni senza restano nel formato storico.
    for dec in data.get("decisions", []):
        for key in ("channel", "actor", "anchor"):
            if dec.get(key) is None:
                dec.pop(key, None)
    tmp_path = path + ".tmp"
    with fs.open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    fs.replace(tmp_path, path)


@lesson_locked
def save_ledger(ledger: DecisionLedger, lesson_dir: str) -> None:
    """Sovrascrive il ledger con `ledger` e allinea il DB (che lo reimporta)."""
    write_ledger_file(ledger, lesson_dir)

    from rt.db.sync import dual_write_lesson
    dual_write_lesson(lesson_dir)


@lesson_locked
def record_decision(
    lesson_dir: str,
    issue_id: str,
    decision: str,
    resolved_text: Optional[str] = None,
    resolved_by: str = "user",
    notes: Optional[str] = None,
    original_context: Optional[str] = None,
    channel: Optional[str] = None,
    actor: Optional[str] = None,
    anchor: Optional[Anchor] = None,
) -> ReviewDecision:
    """Registra una decisione nel ledger atomico append-only con sanitizzazione UTF-8.
    Le interfacce passano da rt.services.review_service, che prende il lock per lezione."""
    decision = decision.lower().strip()
    if not issue_id.strip():
        raise Invalid("invalid_issue_id", "Identificativo della verifica mancante.")
    if decision not in _DECISIONS:
        raise Invalid("invalid_decision", "Decisione non riconosciuta.")
    ledger = load_ledger(lesson_dir, strict=True)
    clean_resolved = fix_mojibake(resolved_text) if resolved_text else None
    clean_notes = fix_mojibake(notes) if notes else None
    clean_context = fix_mojibake(original_context) if original_context is not None else None
    
    issue = find_science_issue_by_id(lesson_dir, issue_id)
    # Una decisione nuova si ancora al testo che l'utente sta vedendo, anche
    # quando l'issue proviene da un produttore storico privo di ancore.
    if issue and issue.anchor is None:
        from rt.pipeline.anchors import find_quote, make_anchor
        try:
            draft = load_resolved_draft(lesson_dir)
        except FileNotFoundError:
            draft = None
        unit = next((u for u in draft.units if u.unit_id == issue.unit_id), None) if draft else None
        if unit:
            if _is_no_diff_issue_type(issue):
                issue.anchor = make_anchor(unit.content, 0, len(unit.content))
            else:
                found = find_quote(unit.content, issue.claim)
                if found:
                    issue.anchor = make_anchor(unit.content, found.start, found.end)
    dec_obj = ReviewDecision(
        anchor=anchor.model_copy(deep=True) if anchor else issue.anchor.model_copy(deep=True) if issue and issue.anchor else None,
        issue_id=issue_id,
        decision=decision,
        resolved_text=clean_resolved,
        resolved_by=resolved_by,
        timestamp=datetime.now().isoformat(),
        notes=clean_notes,
        original_context=clean_context,
        channel=channel,
        actor=actor,
    )
    
    # Con il DB attivo la decisione si registra lì e il file viene riesportato dal DB.
    from rt.db.ledger_store import NO_DATABASE, append_decision
    if append_decision(lesson_dir, dec_obj.model_dump()) is NO_DATABASE:
        ledger.decisions.append(dec_obj)
        save_ledger(ledger, lesson_dir)

    return dec_obj



@lesson_locked
def revert_last_decision(lesson_dir: str, issue_id: str) -> bool:
    """Rimuove l'ultima voce per issue_id dal ledger (append-only). Ritorna False se non trovata.
    Con il DB attivo la voce resta nel DB marcata come annullata."""
    from rt.db.ledger_store import NO_DATABASE, revert_last
    result = revert_last(lesson_dir, issue_id)
    if result is not NO_DATABASE:
        return result
    ledger = load_ledger(lesson_dir, strict=True)
    target_idx = None
    for idx in range(len(ledger.decisions) - 1, -1, -1):
        if ledger.decisions[idx].issue_id == issue_id:
            target_idx = idx
            break
    if target_idx is None:
        return False
    ledger.decisions.pop(target_idx)
    save_ledger(ledger, lesson_dir)
    return True


@lesson_locked
def purge_decisions_by_prefix(lesson_dir: str, prefix: str) -> int:
    """Rimuove dal ledger (append-only) tutte le voci il cui issue_id inizia con prefix. Salva e ritorna il numero di voci rimosse."""
    from rt.db.ledger_store import NO_DATABASE, revert_prefix
    removed = revert_prefix(lesson_dir, prefix)
    if removed is not NO_DATABASE:
        return removed
    ledger = load_ledger(lesson_dir, strict=True)
    original_count = len(ledger.decisions)
    ledger.decisions = [d for d in ledger.decisions if not d.issue_id.startswith(prefix)]
    removed_count = original_count - len(ledger.decisions)
    if removed_count > 0:
        save_ledger(ledger, lesson_dir)
    return removed_count


def apply_decisions_to_draft(
    draft: Draft, ledger: DecisionLedger, science_issues: List[ScienceIssue],
    edited_units: Optional[Dict[str, str]] = None, *, missing_decisions: Optional[Set[str]] = None,
    obsolete_issue_ids: Optional[Set[str]] = None,
) -> Draft:
    """Applica le ultime decisioni nell'ordine del registro, solo nella loro unità.

    Le ancore mancanti restano registrate: missing_decisions raccoglie lo stato
    calcolato per l'API. I contratti storici in memoria passano dalla migrazione.
    """
    from rt.pipeline.anchors import locate
    if ledger.schema_version != "2.0":
        from rt.pipeline.review_migration import migrate_objects
        ledger, science_issues = migrate_objects(draft, ledger, science_issues, edited_units or {})
    latest = {d.issue_id: d for d in ledger.decisions}
    ordered = [d for d in ledger.decisions if latest[d.issue_id] is d]
    by_id = {i.id:i for i in science_issues}
    by_unit = {u.unit_id:u.model_copy(deep=True) for u in draft.units}
    for unit in by_unit.values():
        unit.content = fix_mojibake(unit.content)
        unit.title = fix_mojibake(unit.title)
    for decision in ordered:
        if obsolete_issue_ids and decision.issue_id in obsolete_issue_ids:
            continue
        issue = by_id.get(decision.issue_id)
        if issue is None:
            if missing_decisions is not None:
                missing_decisions.add(decision.issue_id)
            continue
        unit = by_unit.get(issue.unit_id)
        if unit is None:
            # Un contesto vuoto registra la scelta umana fatta *dopo* la scomparsa.
            if decision.original_context == '':
                continue
            if missing_decisions is not None:
                missing_decisions.add(issue.id)
            continue
        if edited_units and unit.unit_id in edited_units and decision.timestamp <= edited_units[unit.unit_id]:
            continue
        if decision.decision == 'rejected':
            continue
        if _is_no_diff_issue_type(issue):
            if decision.decision == 'edited' and decision.resolved_text:
                unit.content = fix_mojibake(decision.resolved_text)
            continue
        if decision.anchor:
            if getattr(decision.anchor, "needs_recalc", False) or (decision.anchor.end - decision.anchor.start != len(decision.anchor.quote)):
                from rt.pipeline.anchors import recalculate_anchor
                recalculate_anchor(decision.anchor, unit.content)
        found = locate(decision.anchor, unit.content) if decision.anchor else None
        if found is None:
            if missing_decisions is not None:
                missing_decisions.add(issue.id)
            continue
        if decision.decision in ('accepted', 'edited') and decision.resolved_text:
            unit.content = (unit.content[:found.start] + fix_mojibake(decision.resolved_text)
                            + unit.content[found.end:])
    return draft.model_copy(update={'units':[by_unit[u.unit_id] for u in draft.units]})


_resolved_cache = OrderedDict()
_resolved_cache_lock = threading.RLock()


def _resolved_key(lesson_dir):
    from rt.pipeline.rewrite import get_draft_path
    from rt.pipeline.review import get_science_issues_path
    from rt.db.ledger_store import ledger_version
    from rt.db.engine import get_database
    database = get_database()
    def stamp(path):
        try:
            return fs.getmtime(path), fs.getsize(path)
        except FileNotFoundError:
            return None
    return (tuple(stamp(path) for path in (
        get_draft_path(lesson_dir), get_science_issues_path(lesson_dir),
        lesson_path(lesson_dir, "science_issues_obsolete.json"),
        lesson_path(lesson_dir, 'document_edits.json'), get_ledger_path(lesson_dir))),
        ledger_version(lesson_dir), database.url if database else None)


def load_resolved_draft(lesson_dir: str, *, missing_decisions: Optional[Set[str]] = None,
                        strict_ledger: bool = False) -> Draft:
    """Carica il draft con le decisioni del ledger scientifiche già applicate —
    la stessa vista che build.py usa per generare i documenti finali.

    Qualunque consumatore che mostra all'utente, o ragiona su, il testo di un'unità
    didattica (es. il recall) deve usare questa funzione invece di rt.pipeline.rewrite
    .load_draft(): il draft grezzo non riflette le correzioni che l'utente ha approvato
    in review, e usarlo direttamente li fa divergere silenziosamente da quello che
    l'utente ha davvero studiato."""
    from rt.pipeline.rewrite import load_draft
    from rt.pipeline.review import load_science_issues

    from rt.pipeline.document_edits import edited_unit_dates

    from rt.pipeline.review_migration import migrate_review_anchors
    # La migrazione scrive e prende il lock della lezione: fuori dal lock della
    # cache, così una decisione che legge il testo non può creare un deadlock.
    from rt.pipeline.review import drop_vanished_unit_issues, load_obsolete_science_issues
    drop_vanished_unit_issues(lesson_dir)
    migrate_review_anchors(lesson_dir)
    # Una lettura tollerante può aver scartato decisioni e non vale per indice o modifiche.
    path = (os.path.realpath(lesson_dir), strict_ledger)
    with _resolved_cache_lock:
        while True:
            key = _resolved_key(lesson_dir)
            cached = _resolved_cache.get(path)
            if cached is not None and cached[0] == key:
                _, result, missing = cached
                _resolved_cache.move_to_end(path)
                break
            draft = load_draft(lesson_dir)
            ledger = load_ledger(lesson_dir, strict=strict_ledger, _migrate=False)
            science_issues = load_science_issues(lesson_dir, _migrate=False)
            missing = set()
            result = apply_decisions_to_draft(draft, ledger, science_issues, edited_unit_dates(lesson_dir),
                                              missing_decisions=missing,
                                              obsolete_issue_ids={item["id"] for item in load_obsolete_science_issues(lesson_dir)})
            # Se una scrittura è arrivata durante la lettura, ricalcola sul nuovo stato.
            if _resolved_key(lesson_dir) != key:
                continue
            _resolved_cache[path] = key, result, missing
            _resolved_cache.move_to_end(path)
            while len(_resolved_cache) > 128:
                _resolved_cache.popitem(last=False)
            break
        if missing_decisions is not None:
            missing_decisions.update(missing)
        return result.model_copy(deep=True)


def resolved_unit_content(lesson_dir: str, issue: ScienceIssue, draft: Optional[Draft] = None) -> Optional[str]:
    """Testo dell'unità come appare nel documento, anche per issue agganciate al segmento."""
    draft = draft if draft is not None else load_resolved_draft(lesson_dir)
    unit = next((u for u in draft.units if u.unit_id == issue.unit_id), None)
    if unit is None and issue.segment_id:
        unit = next((u for u in draft.units if issue.segment_id in u.source_segment_ids), None)
    return unit.content if unit else None


def extract_context_sentence(content: str, target: str, fallback_target: str = "", highlight: bool = True) -> str:
    """
    Estrae la singola frase dal testo del draft in cui compare il target (o il fallback),
    evidenziando il termine tra parentesi quadre ([termine]) se highlight=True, senza puntini di sospensione.
    """
    if not content:
        return ""
    paragraphs = [p.strip() for p in content.split("\n") if p.strip()]
    targets = [t.strip() for t in [target, fallback_target] if t and t.strip()]

    # 1. Ricerca frase esatta con match per target o fallback
    for term in targets:
        term_esc = re.escape(term)
        pattern = re.compile(rf"({term_esc})", re.IGNORECASE)
        for p in paragraphs:
            sentences = re.split(r"(?<=[.!?])\s+", p)
            for s in sentences:
                s_clean = re.sub(r"^[#*\-\d\.\s]+", "", s).strip()
                if pattern.search(s_clean):
                    return pattern.sub(r"[\1]", s_clean, count=1) if highlight else s_clean

    # 2. Se non trovato come stringa intera, cerca per parole significative (>= 4 caratteri)
    words = [w for t in targets for w in re.findall(r"\b[A-Za-z0-9_-]{4,}\b", t)]
    words.sort(key=len, reverse=True)
    for w in words:
        w_esc = re.escape(w)
        pattern = re.compile(rf"(\b{w_esc}\b)", re.IGNORECASE)
        for p in paragraphs:
            sentences = re.split(r"(?<=[.!?])\s+", p)
            for s in sentences:
                s_clean = re.sub(r"^[#*\-\d\.\s]+", "", s).strip()
                if pattern.search(s_clean):
                    return pattern.sub(r"[\1]", s_clean, count=1) if highlight else s_clean

    return ""


def get_pending_issues(lesson_dir: str):
    """Issue scientifiche non ancora decise nel ledger. Ritorna ([], science_issues)."""
    from rt.pipeline.review import load_science_issues

    ledger = load_ledger(lesson_dir)
    decided_ids = {d.issue_id for d in ledger.decisions}
    missing = reconfirmation_issue_ids(lesson_dir)
    sci_issues = [
        iss for iss in load_science_issues(lesson_dir)
        if iss.id not in decided_ids or iss.id in missing
    ]
    return [], sci_issues


def find_science_issue_by_id(lesson_dir: str, issue_id: str):
    from rt.pipeline.review import load_science_issues
    return next((iss for iss in load_science_issues(lesson_dir) if iss.id == issue_id), None)


def resolve_science_accept_text(iss) -> Optional[str]:
    return fix_mojibake(iss.suggested_fix).strip() if iss.suggested_fix else None


def resolve_science_reject_text(iss) -> str:
    return iss.claim



def reconfirmation_issue_ids(lesson_dir: str) -> Set[str]:
    """Decisioni non ritrovate nel replay; nessuna scrittura e nessuna cancellazione."""
    missing: Set[str] = set()
    try:
        load_resolved_draft(lesson_dir, missing_decisions=missing)
    except FileNotFoundError:
        missing.update(d.issue_id for d in load_ledger(lesson_dir).decisions)
    return missing
