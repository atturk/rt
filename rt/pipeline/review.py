"""
rt.pipeline.review
Fase E: REVIEW (Critic Scientifico Indipendente).
Analizza il draft rielaborato identificando:
- ERR_CONCETTUALE (incongruenze scientifiche ed errori concettuali nel rielaborato)
Salva science_issues.json.
"""
from rt.core.lesson_lock import lesson_locked

import os
import json
import logging
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional, Callable, Literal

from pydantic import ValidationError
from rt.core.models import ScienceIssue, ScienceType, ScienceSeverity, DraftUnit
from rt.core.segments import load_segments_json
from rt.core.state import transition_to, WorkflowState
from rt.core.manifest import load_manifest
from rt.core.config import load_config, JevConfig
from rt.llm.client import LLMClient
from rt.services.prompt_settings import append_extra, effective_system, lesson_comment_block
from rt.llm.prompts import (
    SCIENCE_REVIEW_SYSTEM_PROMPT,
    build_science_review_user_prompt,
    ReviewFindingList
)
from rt.pipeline.ledger import load_resolved_draft
from rt.pipeline.rewrite import load_draft
from rt.core.lesson_paths import lesson_path
from rt.core.asr_risk import detect_statistical_asr_risks
from rt.llm.jev_client import call_jev, JevNoulQuestion, JevError


from rt.core.encoding import sanitize_object_encoding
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
from rt.services.events import Notice, ListReporter, ReviewUnitDone, ReviewUnitsQueued, ReviewUnitStarted
from rt.pipeline.unit_failures import UnitFailureTracker, is_unit_failure
from rt.storage import fs
from rt.pipeline.review_units import record_review_unit, load_review_units

LOG = logging.getLogger(__name__)


def get_science_issues_path(lesson_dir: str) -> str:
    return lesson_path(lesson_dir, "science_issues.json")


def load_obsolete_science_issues(lesson_dir: str) -> List[dict]:
    path = lesson_path(lesson_dir, "science_issues_obsolete.json")
    if not fs.isfile(path):
        return []
    with fs.open(path, encoding="utf-8") as stream:
        return json.load(stream)


@lesson_locked
def drop_vanished_unit_issues(lesson_dir: str) -> int:
    """Archivia le issue delle unità sparite senza modificare il ledger."""
    from rt.pipeline.rewrite import get_draft_path
    draft_path = get_draft_path(lesson_dir)
    issues_path = get_science_issues_path(lesson_dir)
    if not fs.isfile(draft_path) or not fs.isfile(issues_path):
        return 0
    with fs.open(draft_path, encoding="utf-8") as stream:
        unit_ids = {unit["unit_id"] for unit in json.load(stream)["units"]}
    # Durante una rielaborazione la bozza si riempie un'unità alla volta: è sparita solo
    # un'unità che non c'è più neanche nella scaletta.
    outline_path = lesson_path(lesson_dir, "outline.json")
    if fs.isfile(outline_path):
        with fs.open(outline_path, encoding="utf-8") as stream:
            outline = json.load(stream)
        unit_ids |= {unit["id"] for macro in outline.get("macro_sections", []) for unit in macro.get("units", [])}
    with fs.open(issues_path, encoding="utf-8") as stream:
        issues = json.load(stream)
    vanished = [item for item in issues if item.get("unit_id") and item["unit_id"] not in unit_ids]
    if not vanished:
        return 0
    retained = [item for item in issues if not item.get("unit_id") or item["unit_id"] in unit_ids]
    obsolete = load_obsolete_science_issues(lesson_dir)
    # Prima l'archivio: un'interruzione fra le due scritture non perde issue.
    archived_ids = {item["id"] for item in obsolete}
    timestamp = datetime.now(timezone.utc).isoformat()
    additions = [dict(item, obsoleta_il=timestamp) for item in vanished if item["id"] not in archived_ids]
    if additions:
        path = lesson_path(lesson_dir, "science_issues_obsolete.json")
        with fs.open(path + ".tmp", "w", encoding="utf-8") as stream:
            json.dump(obsolete + additions, stream, ensure_ascii=False, indent=2)
        fs.replace(path + ".tmp", path)
    with fs.open(issues_path + ".tmp", "w", encoding="utf-8") as stream:
        json.dump(retained, stream, ensure_ascii=False, indent=2)
    fs.replace(issues_path + ".tmp", issues_path)
    return len(vanished)


LEGACY_TYPE_MAP = {
    "ERR_DOCENTE": "ERR_CONCETTUALE",
    "ERR_RECONSTRUCTION": "ERR_CONCETTUALE",
    "SCIENCE_CHECK": "ERR_CONCETTUALE",
}


def load_science_issues(lesson_dir: str, *, _migrate: bool = True) -> List[ScienceIssue]:
    if _migrate:
        from rt.pipeline.review_migration import migrate_review_anchors
        migrate_review_anchors(lesson_dir)
    path = get_science_issues_path(lesson_dir)
    if not fs.isfile(path):
        return []
    with fs.open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, list):
        cleaned_data = sanitize_object_encoding(data)
        migrated_data = []
        for x in cleaned_data:
            if isinstance(x, dict):
                item = dict(x)
                raw_type = item.get("type")
                if raw_type in LEGACY_TYPE_MAP:
                    item["type"] = LEGACY_TYPE_MAP[raw_type]
                migrated_data.append(item)
            else:
                migrated_data.append(x)
        return [ScienceIssue.model_validate(x) for x in migrated_data]
    return []


@lesson_locked
def save_science_issues(issues: List[ScienceIssue], lesson_dir: str) -> None:
    path = get_science_issues_path(lesson_dir)
    tmp_path = path + ".tmp"
    data = sanitize_object_encoding([iss.model_dump(mode="json") for iss in issues])
    for item in data:
        if not item.get("literal_replacement"):
            item.pop("literal_replacement", None)
        if not item.get("unanchored"):
            item.pop("unanchored", None)
        if item.get("anchor") is None:
            item.pop("anchor", None)
        if item.get("origin") == "verifica":
            item.pop("origin", None)
    with fs.open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    fs.replace(tmp_path, path)


def _localize_claim_segment(claim: str, unit, seg_by_id: dict) -> Optional[str]:
    """Stima il segment_id più vicino al punto in cui 'claim' compare nel testo rielaborato
    dell'unità, mappando proporzionalmente la posizione del carattere sulla durata cumulativa
    dei segmenti sorgente. Approssimazione: non esiste provenance a grana fine tra singole
    frasi rielaborate e segmenti sorgente. Ritorna None se la claim non è rintracciabile
    (nessuna corrispondenza testuale) o se l'unità non ha segmenti sorgente risolvibili."""
    offset = unit.content.find(claim.strip())
    if offset < 0:
        return None
    segs = [seg_by_id[sid] for sid in unit.source_segment_ids if sid in seg_by_id]
    if not segs:
        return None
    ratio = offset / max(1, len(unit.content))
    total_duration = sum(max(0.01, s.end_seconds - s.start_seconds) for s in segs)
    target = ratio * total_duration
    cumulative = 0.0
    for s in segs:
        cumulative += max(0.01, s.end_seconds - s.start_seconds)
        if cumulative >= target:
            return s.id
    return segs[-1].id


def finding_to_issue(finding, unit: DraftUnit, seg_by_id: dict, *,
                     origin: Literal["verifica", "parte", "studio"] = "verifica") -> ScienceIssue:
    """Converte il contratto del modello usando solo il testo dell'unità esaminata."""
    from rt.pipeline.anchors import find_quote_near, make_anchor
    found = find_quote_near(unit.content, finding.citazione)
    anchor = make_anchor(unit.content, found.start, found.end) if found else None
    claim = anchor.quote if anchor else finding.citazione
    return ScienceIssue(
        id="sci_000000", unit_id=unit.unit_id, origin=origin,
        type=ScienceType.ERR_CONCETTUALE if finding.tipo == "concettuale" else ScienceType.ERR_ASR_LLM,
        severity={"bassa": ScienceSeverity.LOW, "media": ScienceSeverity.MEDIUM,
                  "alta": ScienceSeverity.HIGH}[finding.gravita],
        claim=claim, reason=finding.motivazione, suggested_fix=finding.sostituzione,
        literal_replacement=finding.tipo == "asr_llm",
        unanchored=anchor is None, anchor=anchor, segment_id=_localize_claim_segment(claim, unit, seg_by_id),
    )


def _validated_review_issues(client: LLMClient, unit: DraftUnit, prompt: str,
                             lesson_dir: str, unit_label: str,
                             seg_by_id: Optional[dict] = None) -> List[ScienceIssue]:
    """Una sola verifica: le citazioni assenti restano non ancorate, senza riparazioni."""
    from rt.llm.lesson_context import lesson_context_prompt
    result = client.call_structured(
        prompt=prompt, system_prompt=effective_system("review", SCIENCE_REVIEW_SYSTEM_PROMPT),
        response_model=ReviewFindingList, job_name="review", unit_id=unit_label,
        min_elapsed_seconds=5.0, lesson_dir=lesson_dir,
        prompt_prefix=lesson_context_prompt(lesson_dir),
    )
    return [finding_to_issue(finding, unit, seg_by_id or {}) for finding in result.issues]


# -----------------------------------------------------------------------
# Pre-filtro Jev (System One di typesafe.ai): due valutazioni indipendenti per unità,
# ENTRAMBE eseguite (se abilitate) PRIMA della critica scientifica LLM completa.
# -----------------------------------------------------------------------

class JevTaskAVerdict:
    """Esito del Task A (correttezza scientifica): Jev vede SOLO il testo rielaborato.
    label/outcome/answer vengono dalla mappatura configurata (rt.services.jev_mapping)."""

    def __init__(self, choice: str, confidence: float, should_skip_expensive_llm: bool,
                 label: str = "", outcome: str = "", answer: Optional[Dict[str, Any]] = None):
        self.choice = choice
        self.confidence = confidence
        self.should_skip_expensive_llm = should_skip_expensive_llm
        self.label = label
        self.outcome = outcome
        self.answer = answer or {}

    def as_dict(self) -> Dict[str, Any]:
        return {"label": self.label, "outcome": self.outcome, "answer": self.answer}


class JevTaskBVerdict:
    """Esito del Task B (coerenza rielaborazione/trascritto grezzo)."""

    def __init__(self, noul_probability: float, is_high_confidence_drift: bool):
        self.noul_probability = noul_probability
        self.is_high_confidence_drift = is_high_confidence_drift


from rt.services.unit_prefilter import cached


@cached("task_a")
def run_jev_task_a(unit: DraftUnit, jev_cfg: JevConfig, lesson_dir: str) -> Optional[JevTaskAVerdict]:
    """
    Chiede a Jev la domanda configurata per il prefiltro errori (predefinita: gravità degli
    errori scientifici), vedendo SOLO il testo rielaborato (mai il trascritto grezzo, per non
    contaminare il giudizio con considerazioni sulla fedeltà ASR, di competenza del Task B),
    e mappa la risposta su "salta la review" / "esegui la review".
    Ritorna None se la chiamata fallisce: fallback prudente, nessuno skip verrà applicato.
    """
    from rt.services import jev_mapping
    name = jev_mapping.QUESTION_NAMES["prefilter"]
    try:
        decision = jev_mapping.effective_decision("prefilter", jev_cfg)
        resp = call_jev(
            state=jev_mapping.state_for("prefilter", unit.title, unit.content),
            questions={name: jev_mapping.build_question(decision)},
            job_name="jev_task_a",
            unit_id=unit.unit_id,
            lesson_dir=lesson_dir,
            model=jev_cfg.model,
            credential=jev_cfg.credential,
            base_url=jev_cfg.base_url,
            timeout_seconds=jev_cfg.timeout_seconds,
        )
    except (JevError, ValidationError, ValueError, TypeError):
        # Risposta malformata o chiamata fallita: fallback prudente, la review LLM si fa.
        return None

    answer = resp.answers.get(name)
    if answer is None or answer.type != decision.type:
        return None
    result = jev_mapping.evaluate("prefilter", decision, answer)
    should_skip = result.outcome == "skip_review"
    if answer.type == "choice":
        choice, confidence = answer.choice, answer.confidence
    else:
        # noul/score non hanno una scelta: si riporta l'esito come nelle versioni precedenti.
        choice = "corretta" if should_skip else "errore_grave"
        confidence = 1 - answer.noul if answer.type == "noul" else answer.confidence
    return JevTaskAVerdict(choice=choice, confidence=confidence, should_skip_expensive_llm=should_skip,
                           label=result.label, outcome=result.outcome, answer=result.answer)


@cached("task_b")
def run_jev_task_b(unit: DraftUnit, source_context: str, jev_cfg: JevConfig, lesson_dir: str, materials_context: Optional[str] = None) -> Optional[JevTaskBVerdict]:
    """
    Chiede a Jev se il testo rielaborato dell'unità introduce contenuto non supportato dai
    segmenti ASR grezzi corrispondenti (possibile invenzione/allucinazione), o si discosta
    significativamente dal loro senso. Vede sia i segmenti grezzi sia il rielaborato.
    Ritorna None se la chiamata fallisce: nessuna issue verrà creata allora.
    """
    state = f"SEGMENTI GREZZI ASR:\n{source_context}\n\n---\n\nTESTO RIELABORATO:\n{unit.content}"
    if materials_context and str(materials_context).strip():
        by_rel = getattr(materials_context, "by_reliability", None)
        if isinstance(materials_context, dict):
            by_rel = materials_context
        if by_rel and (by_rel.get("alta") or by_rel.get("bassa")):
            if by_rel.get("alta"):
                state += f"\n\n---\n\nSLIDE E MATERIALI DEL DOCENTE (affidabilità alta):\n{by_rel['alta'].strip()}"
            if by_rel.get("normale"):
                state += f"\n\n---\n\nMATERIALI DEL DOCENTE (slide, foto):\n{by_rel['normale'].strip()}"
            if by_rel.get("bassa"):
                state += f"\n\n---\n\nAPPUNTI DELLO STUDENTE (affidabilità bassa: possono contenere errori):\n{by_rel['bassa'].strip()}"
        else:
            state += f"\n\n---\n\nMATERIALI DEL DOCENTE (slide, foto):\n{str(materials_context).strip()}"
    try:
        resp = call_jev(
            state=state,
            questions={
                "unsupported_content": JevNoulQuestion(
                    instructions=(
                        "Ti vengono forniti (1) i segmenti grezzi della trascrizione automatica (ASR) "
                        "di un frammento di lezione universitaria, così come sono stati trascritti, e "
                        "(2) il testo finale rielaborato in prosa accademica a partire da quei "
                        "segmenti. Se presenti, ti vengono forniti anche (3) i materiali del docente (slide, foto). "
                        "La rielaborazione in prosa fluida, con parafrasi e riformulazioni "
                        "per la leggibilità, è normale e attesa: NON giudicare la fedeltà lessicale o "
                        "lo stile. Il contenuto che ha riscontro nei materiali conta come supportato. "
                        "Valuta invece se il testo rielaborato introduce contenuto "
                        "sostanziale che NON ha alcun riscontro, nemmeno approssimativo, nei segmenti "
                        "grezzi o nei materiali del docente (possibile invenzione/allucinazione del modello che ha generato "
                        "la rielaborazione, specialmente plausibile quando la trascrizione grezza è "
                        "essa stessa degradata o incomprensibile e il modello sembra aver 'riempito i "
                        "vuoti' con qualcosa di plausibile ma inventato), oppure se si allontana in "
                        "modo significativo dal senso di quanto effettivamente trasmesso nei segmenti "
                        "grezzi o nei materiali. Valuta quanto è vera l'affermazione: 'Il testo rielaborato contiene "
                        "contenuto sostanziale non supportato dai segmenti grezzi o dai materiali, o si discosta "
                        "significativamente dal loro significato.'"
                    ),
                )
            },
            job_name="jev_task_b",
            unit_id=unit.unit_id,
            lesson_dir=lesson_dir,
            model=jev_cfg.model,
            credential=jev_cfg.credential,
            base_url=jev_cfg.base_url,
            timeout_seconds=jev_cfg.timeout_seconds,
        )
    except (JevError, ValidationError, ValueError, TypeError):
        return None

    answer = resp.answers.get("unsupported_content")
    if answer is None or answer.type != "noul":
        return None

    is_drift = answer.noul >= jev_cfg.task_b_fabrication_threshold
    return JevTaskBVerdict(noul_probability=answer.noul, is_high_confidence_drift=is_drift)


def build_rewrite_drift_issue(unit: DraftUnit, verdict: JevTaskBVerdict) -> ScienceIssue:
    """Costruisce una ScienceIssue ERR_REWRITE_DRIFT da un verdetto Jev ad alta confidenza.
    Nessun testo qui è generato da un LLM: 'reason' è un template deterministico di RT,
    sullo stesso modello già usato da detect_statistical_asr_risks per le issue ERR_ASR_ST."""
    severity = ScienceSeverity.HIGH if verdict.noul_probability >= 0.9 else ScienceSeverity.MEDIUM
    reason = (
        f"Il classificatore di pre-screening ha rilevato con probabilità {verdict.noul_probability:.2f} "
        f"che questa unità rielaborata contiene contenuto non supportato dai segmenti ASR grezzi "
        f"corrispondenti, o si discosta significativamente dal loro significato. Nessuna revisione "
        f"LLM è stata eseguita su questo punto: verifica ascoltando l'audio originale (tasto P)."
    )
    return ScienceIssue(
        id=f"sci_jevdrift_{unit.unit_id}",
        type=ScienceType.ERR_REWRITE_DRIFT,
        severity=severity,
        unit_id=unit.unit_id,
        segment_id=None,
        claim=unit.content,
        reason=reason,
        suggested_fix=None,
        diplomatic_question=None,
        status="pending",
    )


def _review_unit(client: LLMClient, unit: DraftUnit, idx: int, total_units: int, seg_by_id: dict,
                 st_issues_by_unit: Dict[str, List[ScienceIssue]], all_science_issues: List[ScienceIssue],
                 _cfg, lesson_dir: str, asr_llm: bool, shadow_jev: bool, ctx: "Optional[RunContext]" = None,
                 jev_log: Optional[Dict[str, Any]] = None, parent_context: Optional[str] = None,
                 skip_prefilter: bool = False, macro_id: Optional[str] = None) -> str:
    """Critica di una unità: aggiunge le sue issue ad all_science_issues (errori LLM rilanciati)."""
    source_texts = []
    for s_id in unit.source_segment_ids:
        s = seg_by_id.get(s_id)
        if s:
            source_texts.append(f"[{s.id}] {s.text_raw}")
    source_context = "\n".join(source_texts)

    if macro_id is None:
        try:
            from rt.pipeline.outline import load_outline
            ot = load_outline(lesson_dir)
            if ot:
                for m in getattr(ot, "macro_sections", []):
                    for u in getattr(m, "units", []):
                        if str(u.id) == str(unit.unit_id):
                            macro_id = str(m.id)
                            break
                    if macro_id:
                        break
        except Exception:
            macro_id = ""

    from rt.pipeline.material_mapping import material_context_for_unit
    materials_context = material_context_for_unit(lesson_dir, unit.unit_id, macro_id or "")

    # Pre-filtro Jev (System One): due valutazioni indipendenti PRIMA della critica LLM
    # completa. In modalità ombra (--shadow-jev) girano e vengono loggate come sempre,
    # ma non saltano né creano nulla: il comportamento resta identico a Jev disattivato.
    skip_expensive_llm = False
    from rt.core.config import classifier_job, classifier_jev
    prefilter = classifier_job(_cfg, "prefilter")
    drift = classifier_job(_cfg, "drift")
    if (not skip_prefilter and prefilter.mode in ("observe", "pipeline")) or drift.mode in ("observe", "pipeline"):
        verdict_a = run_jev_task_a(unit, classifier_jev(_cfg, "prefilter"), lesson_dir) if not skip_prefilter and prefilter.mode in ("observe", "pipeline") else None
        verdict_b = run_jev_task_b(unit, source_context, classifier_jev(_cfg, "drift"), lesson_dir, materials_context=materials_context) if drift.mode in ("observe", "pipeline") else None
        if verdict_a is not None:
            # Risposta completa (tutte le probabilità) nei log e nel risultato del job.
            if jev_log is not None:
                jev_log[unit.unit_id] = verdict_a.as_dict()
            if ctx is not None:
                from rt.services.jev_mapping import DecisionResult, describe
                ctx.emit(Notice(message=f"Classificatore prefiltro {unit.unit_id}: " + describe(DecisionResult(
                    label=verdict_a.label, outcome=verdict_a.outcome, rule=None, answer=verdict_a.answer))))

        if not shadow_jev:
            if drift.mode == "pipeline" and verdict_b is not None and verdict_b.is_high_confidence_drift:
                all_science_issues.append(build_rewrite_drift_issue(unit, verdict_b))
            if prefilter.mode == "pipeline" and verdict_a is not None and verdict_a.should_skip_expensive_llm:
                skip_expensive_llm = True

    if not skip_expensive_llm:
        asr_risk_context = None
        if asr_llm and unit.unit_id in st_issues_by_unit:
            unit_st = st_issues_by_unit[unit.unit_id][0]
            asr_risk_context = (
                f"SEGMENTO A RISCHIO ASR RILEVATO STATISTICAMENTE IN QUESTA UNITÀ:\n"
                f"Trascrizione raw: \"{unit_st.claim}\"\n"
                f"Dettaglio: {unit_st.reason}\n\n"
                f"ECCEZIONE PER QUESTO PUNTO SPECIFICO: la tua istruzione generale è di ignorare artefatti ASR isolati — "
                f"per QUESTO segmento specifico, invece, valuta se il testo rielaborato corrispondente riflette fedelmente "
                f"questa trascrizione raw o se sembra un'invenzione/allucinazione introdotta durante la riscrittura. "
                f"Se sospetti fabbricazione o travisamento, genera un problema con tipo asr_llm, "
                f"citazione esatta del testo RIELABORATO, motivazione e sostituzione letterale. "
                f"Se non sospetti nulla, non generare alcun problema per questo punto."
            )

        prompt = build_science_review_user_prompt(
            unit_id=unit.unit_id,
            rewritten_content=unit.content,
            asr_risk_context=asr_risk_context,
            parent_context=parent_context,
            source_context=source_context,
            materials_context=materials_context,
        )

        unit_title = unit.title.strip() if getattr(unit, "title", None) else ""
        if len(unit_title) > 28:
            unit_title = unit_title[:25] + "..."
        unit_label = f"unit {idx}/{total_units} ({unit.unit_id}: {unit_title})" if unit_title else f"unit {idx}/{total_units} ({unit.unit_id})"

        comment_block = lesson_comment_block(lesson_dir, "review")
        if comment_block:
            prompt += "\n\n" + comment_block
        prompt = append_extra(lesson_dir, "review", prompt)
        initial_findings = _validated_review_issues(
            client, unit, prompt, lesson_dir, unit_label, seg_by_id)
        filtered_findings = _apply_second_pass_review(
            client, initial_findings, unit, macro_id or "", source_context, lesson_dir, unit_label)
        all_science_issues.extend(filtered_findings)

    return "skipped_by_prefilter" if skip_expensive_llm else "ok"


def _apply_second_pass_review(
    client: LLMClient,
    findings: List[ScienceIssue],
    unit: DraftUnit,
    macro_id: str,
    source_context: str,
    lesson_dir: str,
    unit_label: str,
) -> List[ScienceIssue]:
    """Seconda passata con le fonti per ogni segnalazione concettuale."""
    from rt.services.source_index import SourceIndex
    from rt.llm.prompts import (
        SecondPassReviewResponse,
        SECOND_PASS_REVIEW_SYSTEM_PROMPT,
        build_second_pass_review_prompt,
    )
    from rt.services.prompt_settings import effective_system

    source_index: Optional[SourceIndex] = None
    final_issues: List[ScienceIssue] = []

    for issue in findings:
        if issue.type != ScienceType.ERR_CONCETTUALE:
            final_issues.append(issue)
            continue

        if source_index is None:
            try:
                source_index = SourceIndex(lesson_dir)
            except Exception:
                source_index = None

        if not source_index:
            final_issues.append(issue)
            continue

        query = f"{issue.claim} {issue.suggested_fix or ''}".strip()
        matches = source_index.search(query, unit_id=unit.unit_id, macro_id=macro_id)
        if not matches:
            final_issues.append(issue)
            continue

        needs_image = any(m.da_descrizione for m in matches) or (
            len(matches) >= 2 and matches[0].score > 0 and matches[1].score >= 0.8 * matches[0].score
        )
        images_data_urls: List[str] = []
        if needs_image:
            for m in matches[:2]:
                png = source_index.render_page_png(m.fonte, m.pagina)
                if png:
                    import base64
                    from rt.llm.decision_images import normalize_image
                    try:
                        encoded, mime = normalize_image(png)
                    except Exception:
                        encoded, mime = png, "image/png"
                    b64 = base64.b64encode(encoded).decode("ascii")
                    images_data_urls.append(f"data:{mime};base64,{b64}")

        def _match_label(m) -> str:
            rel = getattr(m, "affidabilita", "normale") or "normale"
            if rel in ("alta", "bassa"):
                return f"[Fonte: {m.fonte}, pag. {m.pagina}, affidabilità {rel}]"
            return f"[Fonte: {m.fonte}, pag. {m.pagina}]"

        seen_notes = set()
        page_blocks = []
        for m in matches:
            label = _match_label(m)
            key = getattr(m, "source_id", "") or m.fonte
            nota = (getattr(m, "nota", None) or "").strip()
            if nota and key not in seen_notes:
                seen_notes.add(key)
                page_blocks.append(f"{label}\nNota dello studente su questo file: «{nota}»\n{m.testo}")
            else:
                page_blocks.append(f"{label}\n{m.testo}")
        matched_pages_text = "\n\n".join(page_blocks)
        second_prompt = build_second_pass_review_prompt(
            claim=issue.claim,
            reason=issue.reason,
            suggested_fix=issue.suggested_fix,
            matched_pages_text=matched_pages_text,
            source_context=source_context,
        )

        has_non_normal = any(getattr(m, "affidabilita", "normale") in ("alta", "bassa") for m in matches)
        base_system = effective_system("review_second_pass", SECOND_PASS_REVIEW_SYSTEM_PROMPT)
        if has_non_normal:
            second_pass_system = base_system + (
                "\n\nREGOLE SULL'AFFIDABILITÀ DELLE FONTI:\n"
                "- fonte ad affidabilità alta: attieniti alla fonte, salvo errori gravi e inconfutabili; "
                "se il docente a voce contraddice una fonte alta (es. «atri» invece di «ventricoli»), "
                "è «possibile_errore_del_docente», non «definizione_del_corso»;\n"
                "- fonte ad affidabilità bassa: consultala, ma da sola non basta per «definizione_del_corso»; "
                "se è l'unica prova, la segnalazione resta e la nota dice che la conferma viene solo dagli appunti."
            )
        else:
            second_pass_system = base_system

        resp: Optional[SecondPassReviewResponse] = None
        if images_data_urls:
            try:
                resp = client.call_structured(
                    prompt=second_prompt,
                    system_prompt=second_pass_system,
                    response_model=SecondPassReviewResponse,
                    job_name="review",
                    unit_id=unit_label,
                    lesson_dir=lesson_dir,
                    image_data_url=images_data_urls,
                )
            except Exception as exc:
                from rt.llm.cancel import RunCancelled
                from rt.llm.errors import DeferredCall, DeferredPhase
                if isinstance(exc, (RunCancelled, DeferredCall, DeferredPhase)):
                    raise
                resp = None

        if resp is None:
            try:
                resp = client.call_structured(
                    prompt=second_prompt,
                    system_prompt=second_pass_system,
                    response_model=SecondPassReviewResponse,
                    job_name="review",
                    unit_id=unit_label,
                    lesson_dir=lesson_dir,
                )
            except Exception as exc:
                from rt.llm.cancel import RunCancelled
                from rt.llm.errors import DeferredCall, DeferredPhase
                if isinstance(exc, (RunCancelled, DeferredCall, DeferredPhase)):
                    raise
                final_issues.append(issue)
                continue

        if resp.classificazione == "definizione_del_corso":
            if matches and all(getattr(m, "affidabilita", "normale") == "bassa" for m in matches):
                issue.nota = "La conferma viene solo dagli appunti."
                final_issues.append(issue)
                continue
            # Viene scartata
            continue
        elif resp.classificazione == "possibile_errore_del_docente":
            issue.origine = "docente"
            issue.prova = resp.prova
            if resp.nota and resp.nota.strip():
                issue.nota = resp.nota.strip()
            final_issues.append(issue)
        else:
            issue.origine = "rielaborazione"
            if resp.prova:
                issue.prova = resp.prova
            final_issues.append(issue)

    return final_issues


def run_review(lesson_dir: str, force: bool = False, force_mock: bool = False, asr_llm: bool = False, shadow_jev: bool = False, ctx: "Optional[RunContext]" = None, skip_prefilter: bool = False) -> Dict[str, Any]:
    """Esegue la critica scientifica indipendente (eventi e annullamento tra unità su ctx)."""
    from rt.services.unit_relevance import refresh
    from rt.pipeline.review_units import remember_review_completion
    with phase_scope(ctx, "review") as scope:
        remember_review_completion(lesson_dir)
        # Dentro lo scope: le chiamate JEV della rilevanza sono parte della fase (lock, errori, annullamento).
        refresh(lesson_dir, force_mock=force_mock, ctx=ctx)
        result = _run_review(lesson_dir, force=force, force_mock=force_mock, asr_llm=asr_llm, shadow_jev=shadow_jev, ctx=ctx, skip_prefilter=skip_prefilter)
        if result.get("status") == "review_completed":
            remember_review_completion(lesson_dir, completed=True)
        if result.get("action") != "SKIP":
            from rt.services.documents_service import request_documents
            request_documents(lesson_dir)
        return scope.complete(result)


def _draft_hashes(lesson_dir: str) -> Dict[str, str]:
    """Impronte della bozza grezza: le decisioni cambiano il testo risolto ma non rendono
    un'unità da rivedere; solo riscrittura e modifiche a mano lo fanno."""
    return _unit_hashes(load_draft(lesson_dir).units)


def _unit_hashes(units) -> Dict[str, str]:
    """Impronta del testo di ogni unità revisionata: dice quali unità sono cambiate dopo la revisione."""
    import hashlib
    return {unit.unit_id: hashlib.sha256(unit.model_dump_json(exclude={"generated_at"}).encode("utf-8")).hexdigest() for unit in units}


def anchor_findings(findings: List[ScienceIssue], unit: DraftUnit, *, origin: Literal["verifica", "parte", "studio"] = "verifica") -> None:
    """Le ancore vengono dal testo esaminato, mai dalle posizioni inventate dal modello."""
    from rt.pipeline.anchors import make_anchor, find_quote
    paragraph_types = {ScienceType.ERR_ASR_ST, ScienceType.ERR_ASR_LLM, ScienceType.ERR_REWRITE_DRIFT}
    for issue in findings:
        issue.unit_id = unit.unit_id
        issue.origin = origin
        issue.status = "pending"
        if issue.type in paragraph_types and not (issue.type == ScienceType.ERR_ASR_LLM and issue.literal_replacement):
            issue.anchor = make_anchor(unit.content, 0, len(unit.content))
        else:
            found = find_quote(unit.content, issue.claim)
            issue.anchor = make_anchor(unit.content, found.start, found.end) if found else None


def merge_unit_findings(lesson_dir: str, prior: List[ScienceIssue], generated: List[ScienceIssue],
                        units, replaced_units: set, *,
                        replace_open: Optional[Callable[[ScienceIssue], bool]] = None) -> tuple:
    """Conserva le decise, sostituisce le aperte, eredita i rifiuti sullo stesso tratto.

    replace_open permette ai chiamanti di limitare la sostituzione delle aperte
    a un tratto, conservando quelle della stessa unità fuori dal tratto.
    """
    from rt.pipeline.ledger import load_ledger
    from rt.pipeline.anchors import locate
    ledger = load_ledger(lesson_dir)
    decisions = {d.issue_id:d for d in ledger.decisions}
    checkpoint, _, _ = get_phase_checkpoint(lesson_dir, "review")
    sequence_path = lesson_path(lesson_dir, 'review_sequence.json')
    sequence_floor = max([int(item["id"][4:]) for item in load_obsolete_science_issues(lesson_dir)
                          if item["id"].startswith("sci_") and item["id"][4:].isdigit()] + [0])
    if fs.isfile(sequence_path):
        with fs.open(sequence_path, encoding='utf-8') as stream:
            sequence_floor = max(sequence_floor, int(json.load(stream)['last']))
    sequence = max([int(value[4:]) for value in
                    [i.id for i in prior] + [d.issue_id for d in ledger.decisions]
                    if value.startswith("sci_") and value[4:].isdigit()] +
                   [int((checkpoint or {}).get("issue_sequence", 0)), sequence_floor])
    kept = [i for i in prior if i.unit_id not in replaced_units or i.id in decisions
            or (replace_open is not None and not replace_open(i))]
    unit_by_id = {u.unit_id:u for u in units}
    rejections = []
    for old in prior:
        decision = decisions.get(old.id)
        unit = unit_by_id.get(old.unit_id)
        if decision and decision.decision == "rejected" and unit:
            anchor = decision.anchor or old.anchor
            found = locate(anchor, unit.content) if anchor else None
            if found:
                rejections.append((old, found))
    fresh_issues = []
    for fresh in generated:
        # Il rifiuto mantiene l'issue originale come rappresentante di quel tratto:
        # né la motivazione storica né la decisione vengono riscritte dal modello.
        if fresh.anchor and any(old.unit_id == fresh.unit_id and old.type == fresh.type and
                max(found.start, fresh.anchor.start) < min(found.end, fresh.anchor.end)
                for old, found in rejections):
            continue
        sequence += 1
        fresh.id = f"sci_{sequence:06d}"
        fresh_issues.append(fresh)
    rank = {u.unit_id:index for index, u in enumerate(units)}
    combined = sorted(kept + fresh_issues, key=lambda i:rank.get(i.unit_id, len(rank)))
    return combined, [], sequence


@lesson_locked
def _initialize_anchor_ledger(lesson_dir: str) -> None:
    """Le verifiche nuove producono già dati ancorati, non suggerimenti da migrare."""
    from rt.pipeline.ledger import load_ledger, save_ledger
    ledger = load_ledger(lesson_dir, strict=True)
    if ledger.schema_version != "2.0":
        ledger.schema_version = "2.0"
        save_ledger(ledger, lesson_dir)


def manual_review_units(lesson_dir: str, units) -> set:
    """Una riscrittura successiva non eredita l'esenzione delle modifiche manuali."""
    import hashlib
    from rt.pipeline.document_edits import load_document_edits
    entries = load_document_edits(lesson_dir)["units"]
    return {u.unit_id for u in units if entries.get(u.unit_id, {}).get("edited") and
            (not entries[u.unit_id].get("edited_hash") or entries[u.unit_id]["edited_hash"] ==
             hashlib.sha256(u.content.encode("utf-8")).hexdigest())}


def _only_manual_edits(lesson_dir: str, units, eligible_ids) -> bool:
    """True se dopo la revisione sono cambiate solo unità corrette a mano nell'anteprima (il
    testo scritto dall'utente, decisioni comprese): segmenti, versione della fase e unità da
    rivedere sono gli stessi. Allora la review non riparte e issue e decisioni restano."""
    from rt.core.idempotency import PROCESSOR_VERSIONS, compute_file_sha256 as file_hash
    from rt.core.manifest import load_manifest
    from rt.pipeline.document_edits import edited_unit_ids
    manifest = load_manifest(lesson_dir)
    record = ((getattr(manifest, "phase_records", {}) or {}).get("review") or {}) if manifest else {}
    reviewed = record.get("unit_hashes")
    if record.get("status") not in (PhaseStatus.VALID.value, PhaseStatus.STALE.value) or not isinstance(reviewed, dict):
        return False
    if record.get("processor_version") != PROCESSOR_VERSIONS.get("review"):
        return False
    segments = (record.get("input_hashes") or {}).get("segments.json")
    if not segments or segments != file_hash(lesson_path(lesson_dir, "segments.json")):
        return False
    current = _unit_hashes(units)
    if set(current) != set(reviewed):
        return False
    changed = {uid for uid, digest in current.items() if reviewed.get(uid) != digest}
    if not changed or not changed <= manual_review_units(lesson_dir, units):
        return False
    eligible_before = record.get("eligible_units")
    if isinstance(eligible_before, list) and set(eligible_before) - changed != set(eligible_ids) - changed:
        return False
    return True


def parent_unit_context(units, unit_id: str) -> Optional[str]:
    """Le altre subunità della stessa unità (stesso prefisso: 2.1 → 2.x), come testo di contesto."""
    if "." not in unit_id:
        return None
    parent = unit_id.rsplit(".", 1)[0]
    siblings = [u for u in units if u.unit_id != unit_id and u.unit_id.rsplit(".", 1)[0] == parent and "." in u.unit_id]
    if not siblings:
        return None
    return "\n\n".join(f"{u.unit_id} {(u.title or '').strip()}\n{u.content}" for u in siblings)


def run_review_unit(lesson_dir: str, unit_id: str, force_mock: bool = False, parent_context: bool = False, force: bool = False,
                    skip_prefilter: bool = False, include_excluded: bool = False) -> Dict[str, Any]:
    """Refresh just one unit, retaining other issues and their stable IDs/decisions. Con
    parent_context il revisore riceve anche le altre subunità della stessa unità."""
    from rt.services.unit_relevance import refresh, included
    from rt.pipeline.review_units import remember_review_completion
    remember_review_completion(lesson_dir)
    force = force or skip_prefilter
    refresh(lesson_dir, force_mock=force_mock)
    draft = load_resolved_draft(lesson_dir)
    unit = next((item for item in draft.units if item.unit_id == unit_id), None)
    if unit is None:
        raise ValueError(f"Unità {unit_id} non presente nella bozza.")
    raw_unit = next(u for u in load_draft(lesson_dir).units if u.unit_id == unit_id)
    if not include_excluded and not included(lesson_dir, raw_unit):
        return {"status": "skipped", "unit": unit_id, "reason": "Unità priva di contenuto didattico"}
    registry = load_review_units(lesson_dir)
    checkpoint, _, _ = get_phase_checkpoint(lesson_dir, "review")
    entry = registry.get(unit_id) or {}
    digest = entry.get("text_hash") or ((checkpoint or {}).get("unit_hashes") or {}).get(unit_id)
    known = bool(entry) or unit_id in ((checkpoint or {}).get("completed_items") or [])
    raw_hashes = _draft_hashes(lesson_dir)
    if not force and known and entry.get("result") != "failed" and digest == raw_hashes.get(unit_id):
        return {"status": "skipped", "unit": unit_id, "reason": "già verificata", "issues": entry.get("issues", 0)}
    segments = load_segments_json(lesson_path(lesson_dir, "segments.json"))
    seg_by_id = {s.id: s for s in segments.segments}
    cfg = load_config()
    stats = detect_statistical_asr_risks(lesson_dir=lesson_dir,
        k=cfg.review.asr_statistical_k, floor=cfg.review.asr_statistical_floor)
    _initialize_anchor_ledger(lesson_dir)
    generated = []
    client = LLMClient(force_mock=force_mock)
    try:
        result = _review_unit(client, unit, 1, 1, seg_by_id,
                     {unit_id: [issue for issue in stats if issue.unit_id == unit_id]},
                     generated, cfg, lesson_dir, False, cfg.jev.shadow,
                     parent_context=parent_unit_context(draft.units, unit_id) if parent_context else None,
                     skip_prefilter=skip_prefilter)
    except Exception as exc:
        record_review_unit(lesson_dir, unit, cfg, client, 0, "failed", str(exc), text_hash=raw_hashes.get(unit_id))
        raise
    generated.extend(issue for issue in stats if issue.unit_id == unit_id)
    anchor_findings(generated, unit)
    from rt.core.lesson_lock import lesson_lock
    with lesson_lock(lesson_dir):
        prior = load_science_issues(lesson_dir)
        combined, orphaned, sequence = merge_unit_findings(lesson_dir, prior, generated, draft.units, {unit_id})
        save_science_issues(combined, lesson_dir)
        record_review_unit(lesson_dir, unit, cfg, client, len(generated), "issues" if generated else result,
                           text_hash=raw_hashes.get(unit_id))
        checkpoint, status_before, _ = get_phase_checkpoint(lesson_dir, "review")
        current = raw_hashes
        reviewed = (checkpoint or {}).get("unit_hashes")
        completed = list(checkpoint.get("completed_items") or []) if checkpoint else []
        # Il checkpoint prende l'impronta della bozza di adesso: resta "fatta" solo un'unità
        # rivista su questo stesso testo. Le altre unità cambiate (riscritte dopo la revisione)
        # tornano da rivedere, invece di risultare valide senza che nessuno le abbia guardate.
        if isinstance(reviewed, dict):
            completed = [item for item in completed if reviewed.get(item) == current.get(item)]
        elif status_before not in (PhaseStatus.VALID, PhaseStatus.PARTIAL):
            completed = []  # checkpoint di una versione precedente e bozza cambiata: nessuna certezza
        if unit_id not in completed:
            completed.append(unit_id)
        record_phase_checkpoint(lesson_dir=lesson_dir, phase_name="review",
            source_fingerprint=compute_source_fingerprint(lesson_dir, "review"),
            artifact_fingerprints={"science_issues.json": compute_file_sha256(get_science_issues_path(lesson_dir))},
            completed_items=completed,
            metadata={"unit_hashes": {item: current[item] for item in completed if item in current},
                      "issue_sequence": sequence})
        if set(completed) >= set(current):
            record_phase_fingerprint(lesson_dir, "review", compute_source_fingerprint(lesson_dir, "review"),
                {"science_issues.json": compute_file_sha256(get_science_issues_path(lesson_dir))},
                metadata={"unit_hashes": current})
        remember_review_completion(lesson_dir)
    from rt.services.documents_service import request_documents
    request_documents(lesson_dir)
    return {"unit": unit_id, "issues": len(generated), "other_issues_preserved": len(prior) - sum(i.unit_id == unit_id for i in prior),
            "orphaned_decisions": orphaned}


def prepare_review_parts(lesson_dir: str, parts: list) -> list:
    """Ritrova la selezione nel testo risolto e ne crea l'ancora sul server."""
    from rt.core.models import Anchor
    from rt.pipeline.anchors import locate, make_anchor
    units = {u.unit_id: u for u in load_resolved_draft(lesson_dir).units}
    if not parts or len({p['unit_id'] for p in parts}) != len(parts):
        raise ValueError("Seleziona un tratto di testo per ogni unità da verificare.")
    prepared = []
    for part in parts:
        unit = units.get(part['unit_id'])
        if unit is None:
            raise KeyError(part['unit_id'])
        anchor = Anchor.model_validate(part['anchor'])
        found = locate(anchor, unit.content)
        if not found or ' '.join(unit.content[found.start:found.end].split()) != ' '.join(anchor.quote.split()):
            raise ValueError("Il testo selezionato è cambiato o non si ritrova. Selezionalo di nuovo.")
        prepared.append({'unit_id': unit.unit_id, 'anchor': make_anchor(unit.content, found.start, found.end).model_dump()})
    return prepared


def run_review_part(lesson_dir: str, part: dict, force_mock: bool = False) -> dict:
    """V4 sulla selezione: conserva le decisioni e le aperte fuori dal tratto.

    Non aggiorna impronte, stato o registro della verifica dell'intera unità.
    """
    from rt.core.models import Anchor
    from rt.core.lesson_lock import lesson_lock
    from rt.core.manifest import save_manifest
    from rt.pipeline.anchors import find_quote, locate, make_anchor
    from rt.services.documents_service import request_documents
    part = prepare_review_parts(lesson_dir, [part])[0]
    draft = load_resolved_draft(lesson_dir)
    unit = next(u for u in draft.units if u.unit_id == part['unit_id'])
    selection = Anchor.model_validate(part['anchor'])
    segments = load_segments_json(lesson_path(lesson_dir, 'segments.json'))
    prompt = build_science_review_user_prompt(unit_id=unit.unit_id, rewritten_content=unit.content)
    prompt += ("\n\nTRATTO DA CONTROLLARE (il resto dell'unità è solo contesto):\n"
               + json.dumps(selection.quote, ensure_ascii=False)
               + "\nSegnala soltanto problemi la cui citazione si trova dentro questo tratto.")
    comment_block = lesson_comment_block(lesson_dir, "review")
    if comment_block:
        prompt += "\n\n" + comment_block
    generated = _validated_review_issues(LLMClient(force_mock=force_mock), unit,
        append_extra(lesson_dir, 'review', prompt), lesson_dir, f'parte ({unit.unit_id})',
        {s.id: s for s in segments.segments})

    with lesson_lock(lesson_dir):
        # Anche un cambio esterno durante la chiamata deve rispettare il tratto scelto.
        part = prepare_review_parts(lesson_dir, [part])[0]
        selection = Anchor.model_validate(part['anchor'])
        draft = load_resolved_draft(lesson_dir)
        unit = next(u for u in draft.units if u.unit_id == part['unit_id'])
        scoped = []
        for issue in generated:
            local = find_quote(selection.quote, issue.claim)
            if local:
                issue.anchor = make_anchor(unit.content, selection.start + local.start, selection.start + local.end)
                issue.claim = issue.anchor.quote
                issue.unanchored = False
            elif find_quote(unit.content, issue.claim):
                continue  # il modello ha citato un punto fuori dalla selezione
            else:
                issue.anchor, issue.unanchored = None, True
            issue.origin = 'parte'
            scoped.append(issue)

        def inside(issue):
            found = locate(issue.anchor, unit.content) if issue.anchor else None
            return bool(found and selection.start <= found.start < found.end <= selection.end)

        prior = load_science_issues(lesson_dir)
        _initialize_anchor_ledger(lesson_dir)
        combined, _, sequence = merge_unit_findings(lesson_dir, prior, scoped, draft.units,
                                                   {unit.unit_id}, replace_open=inside)
        old_ids = {issue.id for issue in prior}
        inserted = [issue for issue in combined if issue.id not in old_ids]
        save_science_issues(combined, lesson_dir)
        # Una selezione mai verificata non ha un checkpoint di unità. Conserva
        # comunque la sequenza se una risposta vuota rimuove tutte le aperte.
        sequence_path = lesson_path(lesson_dir, 'review_sequence.json')
        with fs.open(sequence_path + '.tmp', 'w', encoding='utf-8') as stream:
            json.dump({'last': sequence}, stream)
        fs.replace(sequence_path + '.tmp', sequence_path)
        manifest = load_manifest(lesson_dir)
        record = (manifest.phase_records or {}).get('review') if manifest else None
        if record:
            # Un checkpoint parziale riconosce il nuovo file senza avanzare le unità.
            record.setdefault('artifact_fingerprints', {})['science_issues.json'] = compute_file_sha256(get_science_issues_path(lesson_dir))
            record['issue_sequence'] = sequence
            save_manifest(manifest, lesson_dir)
        request_documents(lesson_dir)
    return {'unit_id': unit.unit_id, 'issues': len(inserted)}


class _MockReviewOrder:
    """Il mock conserva il budget storico e l'ordine delle risposte della lezione.

    La sincronizzazione riguarda solo la generazione finta, mai il modello reale.
    Le unità escluse o fallite liberano comunque quelle successive.
    """
    def __init__(self, units):
        import threading
        self.units = units
        self.finished = set()
        self.condition = threading.Condition()

    def wait(self, unit_id):
        before = self.units[:self.units.index(unit_id)]
        with self.condition:
            self.condition.wait_for(lambda: all(uid in self.finished for uid in before))

    def complete(self, unit_id):
        with self.condition:
            self.finished.add(unit_id)
            self.condition.notify_all()


def _parallel_units(work, run, parallel, stop, started=None):
    """Al massimo parallel chiamate avviate; le risposte passano al thread chiamante.

    La coda conserva l'ordine di completamento. Quando stop diventa vero non
    partono nuove unità, ma si aspettano e si raccolgono quelle già avviate.
    """
    from concurrent.futures import ThreadPoolExecutor
    from contextvars import copy_context
    from queue import Queue
    finished = Queue()
    remaining = iter(work)
    pending = set()
    exhausted = False
    with ThreadPoolExecutor(max_workers=parallel) as pool:
        while pending or not exhausted:
            # Prima registra tutte le risposte già pronte: possono raggiungere il
            # limite dei fallimenti e fermare l'avvio delle unità ancora in coda.
            while not exhausted and len(pending) < parallel and not stop() and finished.empty():
                item = next(remaining, None)
                if item is None:
                    exhausted = True
                    break
                if started:
                    started(item)
                future = pool.submit(copy_context().run, run, *item)
                pending.add(future)
                future.add_done_callback(finished.put)
            if not pending:
                break
            future = finished.get()
            pending.remove(future)
            yield future.result()


def _run_review(lesson_dir: str, force: bool = False, force_mock: bool = False, asr_llm: bool = False, shadow_jev: bool = False, ctx: "Optional[RunContext]" = None, skip_prefilter: bool = False) -> Dict[str, Any]:
    """Esegue la critica scientifica indipendente sul draft con checkpointing continuo."""
    yaml_path = lesson_path(lesson_dir, "info.yaml")
    force = force or skip_prefilter

    manifest_before = load_manifest(lesson_dir)
    old_sci_hash = (
        manifest_before.phase_records.get("review", {})
        .get("artifact_fingerprints", {})
        .get("science_issues.json")
        if manifest_before and manifest_before.phase_records
        else None
    )

    drop_vanished_unit_issues(lesson_dir)

    # Controllo idempotenza: se valido e non forzato, SKIP immediato
    draft = load_resolved_draft(lesson_dir)
    raw_draft = load_draft(lesson_dir)
    phase_status, reason = check_phase_status(lesson_dir, "review")
    registry = load_review_units(lesson_dir)
    checkpoint, _, _ = get_phase_checkpoint(lesson_dir, "review")
    prior_hashes = (checkpoint or {}).get("unit_hashes") or {}
    current_hashes = _unit_hashes(raw_draft.units)
    current_text = all((registry.get(uid, {}).get("text_hash") or prior_hashes.get(uid)) == digest
                       for uid, digest in current_hashes.items())
    # Una scaletta ridotta richiede di aggiornare anche il checkpoint della review.
    old_ids = set(prior_hashes)
    if (phase_status == PhaseStatus.VALID and not force and current_text and old_ids <= set(current_hashes)
            and not any(e.get("result") == "failed" for e in registry.values())):
        all_science_issues = load_science_issues(lesson_dir)
        from rt.pipeline.ledger import get_pending_issues
        _, pending_sci = get_pending_issues(lesson_dir)
        next_state = WorkflowState.HUMAN_REVIEW_REQUIRED.value if pending_sci else WorkflowState.READY_TO_BUILD.value
        return {
            "status": "review_completed",
            "action": "SKIP",
            "skipped": True,
            "reason": reason,
            "total_science_issues": len(all_science_issues),
            "concettuale_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_CONCETTUALE),
            "asr_statistical_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_ASR_ST),
            "asr_llm_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_ASR_LLM),
            "rewrite_drift_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_REWRITE_DRIFT),
            "next_state": next_state,
            "issues_path": get_science_issues_path(lesson_dir)
        }

    action = "FORCE" if force else "RUN"
    segments_data = load_segments_json(lesson_path(lesson_dir, "segments.json"))
    seg_by_id = {s.id: s for s in segments_data.segments}

    _cfg = load_config()
    from rt.services.unit_relevance import included_ids
    eligible_ids = included_ids(lesson_dir, raw_draft.units)
    st_issues_all = detect_statistical_asr_risks(
        lesson_dir=lesson_dir,
        k=_cfg.review.asr_statistical_k,
        floor=_cfg.review.asr_statistical_floor,
    )
    st_issues_all = [issue for issue in st_issues_all if not issue.unit_id or issue.unit_id in eligible_ids]
    st_issues_by_unit: Dict[str, List[ScienceIssue]] = {}
    for st_iss in st_issues_all:
        if st_iss.unit_id:
            st_issues_by_unit.setdefault(st_iss.unit_id, []).append(st_iss)

    # Testo corretto a mano nell'anteprima dopo la revisione (per esempio per chiudere un'issue):
    # la review resta valida con le sue issue e decisioni, invece di ripartire da zero (4.2.3b3.2).
    if not force and phase_status == PhaseStatus.STALE and _only_manual_edits(lesson_dir, raw_draft.units, eligible_ids):
        all_science_issues = load_science_issues(lesson_dir)
        record_phase_fingerprint(
            lesson_dir=lesson_dir, phase_name="review",
            source_fingerprint=compute_source_fingerprint(lesson_dir, "review"),
            artifact_fingerprints={"science_issues.json": compute_file_sha256(get_science_issues_path(lesson_dir))},
            metadata={"unit_hashes": _unit_hashes(raw_draft.units), "eligible_units": sorted(eligible_ids)},
        )
        if ctx is not None:
            ctx.emit(Notice(level="info", message="Revisione già fatta: il testo è cambiato solo nelle unità "
                                                  "corrette a mano, issue e decisioni restano."))
        from rt.pipeline.ledger import get_pending_issues
        _, pending_sci = get_pending_issues(lesson_dir)
        return {
            "status": "review_completed", "action": "SKIP", "skipped": True,
            "reason": "testo modificato solo a mano dopo la revisione",
            "total_science_issues": len(all_science_issues),
            "concettuale_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_CONCETTUALE),
            "asr_statistical_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_ASR_ST),
            "asr_llm_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_ASR_LLM),
            "rewrite_drift_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_REWRITE_DRIFT),
            "next_state": (WorkflowState.HUMAN_REVIEW_REQUIRED.value if pending_sci
                           else WorkflowState.READY_TO_BUILD.value),
            "issues_path": get_science_issues_path(lesson_dir),
        }

    all_science_issues = load_science_issues(lesson_dir)
    _initialize_anchor_ledger(lesson_dir)
    if not fs.isfile(get_science_issues_path(lesson_dir)):
        save_science_issues(all_science_issues, lesson_dir)
    ckpt, ckpt_status, _ = get_phase_checkpoint(lesson_dir, "review")
    from rt.pipeline.document_edits import edited_unit_ids
    current_hashes = _unit_hashes(raw_draft.units)
    prior_hashes = (ckpt or {}).get("unit_hashes") or {}
    completed = set((ckpt or {}).get("completed_items") or [])
    manual = manual_review_units(lesson_dir, raw_draft.units)
    reviewed_unit_ids = []
    for unit in draft.units:
        entry = registry.get(unit.unit_id) or {}
        digest = entry.get("text_hash") or prior_hashes.get(unit.unit_id)
        # In una verifica forzata interrotta il registro contiene anche i risultati
        # della verifica precedente. Il checkpoint identifica le unità già rifatte.
        known = unit.unit_id in completed or (bool(entry) and ckpt_status != PhaseStatus.PARTIAL)
        failed = entry.get("result") == "failed"
        newly_included = entry.get("result") == "excluded" and unit.unit_id in eligible_ids
        if not force and known and not failed and not newly_included and (digest == current_hashes[unit.unit_id] or unit.unit_id in manual):
            reviewed_unit_ids.append(unit.unit_id)
    client = LLMClient(force_mock=force_mock)
    reviewed_set = set(reviewed_unit_ids)
    unit_hashes = current_hashes
    total_units = len(draft.units)
    failures = UnitFailureTracker()
    stopped_early = False
    fatal_error = None
    deferred_calls = []
    jev_prefilter: Dict[str, Any] = {}

    work = [(idx, unit) for idx, unit in enumerate(draft.units, start=1)
            if force or unit.unit_id not in reviewed_set]

    mock_order = _MockReviewOrder([unit.unit_id for _, unit in work])
    mock_calls = {}

    pending_units = {unit.unit_id for _, unit in work}
    running_units = set()
    if ctx:
        ctx.emit(ReviewUnitsQueued(pending_units=sorted(pending_units)))

    unit_to_macro: Dict[str, str] = {}
    try:
        from rt.pipeline.outline import load_outline
        ot = load_outline(lesson_dir)
        if ot:
            unit_to_macro = {su.id: str(macro.id) for macro in ot.macro_sections for su in macro.units}
    except Exception:
        unit_to_macro = {}

    def examine(idx, unit):
        # Client separati; soltanto il budget del mock resta quello della lezione.
        client = None
        reporter = ListReporter()
        child = RunContext(lesson_dir=lesson_dir, reporter=reporter,
                           telemetry=ctx.telemetry, cancel_token=ctx.cancel_token) if ctx else None
        generated, prefilter = [], {}
        result, error = "excluded", None
        try:
            client = LLMClient(force_mock=force_mock)
            client._mock_issue_calls = mock_calls
            client._mock_review_wait = lambda: mock_order.wait(unit.unit_id)
            from contextlib import nullcontext
            with child.activate() if child else nullcontext():
                if unit.unit_id in eligible_ids:
                    result = _review_unit(client, unit, idx, total_units, seg_by_id, st_issues_by_unit, generated,
                                          _cfg, lesson_dir, asr_llm, shadow_jev, ctx=child, jev_log=prefilter,
                                          skip_prefilter=skip_prefilter, macro_id=unit_to_macro.get(unit.unit_id, ""))
                elif child:
                    child.emit(Notice(level="info", message=f"Unità {unit.unit_id} esclusa dalla review: priva di contenuto didattico."))
        except Exception as exc:
            error = exc
        finally:
            mock_order.complete(unit.unit_id)
        return idx, unit, client, generated, result, reporter.events, prefilter, error

    if ctx:
        ctx.check_cancelled()
    def started(item):
        uid = item[1].unit_id
        running_units.add(uid)
        if ctx:
            ctx.emit(ReviewUnitStarted(unit_id=uid, pending_units=sorted(pending_units), running_units=sorted(running_units)))
    for idx, unit, client, generated, unit_result, events, prefilter, exc in _parallel_units(
            work, examine, _cfg.review.parallel_units,
            lambda: stopped_early or fatal_error is not None or bool(ctx and ctx.cancel_token.cancelled), started):
        unit_title = unit.title.strip() if getattr(unit, "title", None) else ""
        jev_prefilter.update(prefilter)
        if ctx:
            for event in events:
                ctx.emit(event)
            ctx.progress("review", current=len(reviewed_set) + len(failures.failures) + 1, total=total_units,
                         message=f"{unit.unit_id} {unit_title}".strip(), unit_id=unit.unit_id,
                         unit_title=unit_title or None, failed=len(failures.failures))
        if exc is not None:
            from rt.llm.errors import DeferredCall, DeferredPhase
            from rt.services.context import RunCancelled
            if isinstance(exc, (DeferredCall, DeferredPhase)):
                deferred_calls.append(exc)
                pending_units.discard(unit.unit_id)
                running_units.discard(unit.unit_id)
                continue
            if isinstance(exc, RunCancelled) and ctx and ctx.cancel_token.cancelled:
                continue
            if not is_unit_failure(exc):
                # Ferma gli invii, ma salva anche le altre unità già partite.
                fatal_error = fatal_error or exc
                if client is not None:
                    record_review_unit(lesson_dir, unit, _cfg, client, 0, "failed", str(exc),
                                       text_hash=unit_hashes.get(unit.unit_id))
                continue
            failure = failures.failed(unit.unit_id, f"{idx}/{total_units} ({unit.unit_id}{': ' + unit_title if unit_title else ''})", exc)
            record_review_unit(lesson_dir, unit, _cfg, client, 0, "failed", failure.message,
                               text_hash=unit_hashes.get(unit.unit_id))
            LOG.error("Review unità %s non riuscita: %s", unit.unit_id, failure.message)
            if ctx:
                ctx.emit(Notice(level="warning", message=f"Revisione dell'unità {failure.label} non riuscita: {failure.message}"))
                pending_units.discard(unit.unit_id)
                running_units.discard(unit.unit_id)
                ctx.emit(ReviewUnitDone(unit_id=unit.unit_id, issues=0, pending_units=sorted(pending_units), running_units=sorted(running_units)))
            if failures.too_many():
                stopped_early = True
            continue
        failures.succeeded()

        if not asr_llm:
            generated.extend(st_issues_by_unit.get(unit.unit_id, []))
        anchor_findings(generated, unit)
        from rt.core.lesson_lock import lesson_lock
        with lesson_lock(lesson_dir):
            all_science_issues, _, sequence = merge_unit_findings(
                lesson_dir, load_science_issues(lesson_dir), generated, draft.units, {unit.unit_id})
            save_science_issues(all_science_issues, lesson_dir)
            record_review_unit(lesson_dir, unit, _cfg, client, len(generated), "issues" if generated else unit_result,
                               text_hash=unit_hashes.get(unit.unit_id))

            # Commit atomico nel checkpoint
            if unit.unit_id not in reviewed_set:
                reviewed_unit_ids.append(unit.unit_id)
                reviewed_set.add(unit.unit_id)
            reviewed_unit_ids = [u.unit_id for u in draft.units if u.unit_id in reviewed_set]

            source_fp = compute_source_fingerprint(lesson_dir, "review")
            sci_hash = compute_file_sha256(get_science_issues_path(lesson_dir))
            record_phase_checkpoint(
                lesson_dir=lesson_dir,
                phase_name="review",
                source_fingerprint=source_fp,
                artifact_fingerprints={"science_issues.json": sci_hash},
                completed_items=reviewed_unit_ids,
                metadata={"unit_hashes": {uid: unit_hashes[uid] for uid in reviewed_unit_ids if uid in unit_hashes},
                          "issue_sequence": sequence},
            )
        if ctx:
            pending_units.discard(unit.unit_id)
            running_units.discard(unit.unit_id)
            ctx.emit(ReviewUnitDone(unit_id=unit.unit_id, issues=len(generated), pending_units=sorted(pending_units), running_units=sorted(running_units)))

    if ctx:
        ctx.check_cancelled()

    if fatal_error is not None:
        raise fatal_error

    if deferred_calls:
        from rt.llm.deferred import raise_deferred_phase
        raise_deferred_phase(deferred_calls, phase="review")

    # Finalizzazione se tutte le unità del draft sono state esaminate
    all_draft_unit_ids = [u.unit_id for u in draft.units]
    is_fully_reviewed = all(uid in reviewed_set for uid in all_draft_unit_ids)
    if failures.failures:
        # Le unità non riuscite restano nel manifest: lo stato della fase le mostra e
        # una nuova run rifà solo quelle (e le eventuali non ancora esaminate).
        sci_path = get_science_issues_path(lesson_dir)
        record_phase_checkpoint(
            lesson_dir=lesson_dir,
            phase_name="review",
            source_fingerprint=compute_source_fingerprint(lesson_dir, "review"),
            artifact_fingerprints={"science_issues.json": compute_file_sha256(sci_path)} if fs.isfile(sci_path) else None,
            completed_items=reviewed_unit_ids,
            metadata={"failed_units": failures.as_dicts()},
        )

    if is_fully_reviewed:
        source_fp = compute_source_fingerprint(lesson_dir, "review")
        sci_hash = compute_file_sha256(get_science_issues_path(lesson_dir))

        _job_cfg = _cfg.jobs.get("review") or _cfg.llm.get("review")
        _provenance = {
            "provider": _job_cfg.primary.provider if (_job_cfg and _job_cfg.primary) else None,
            "model": _job_cfg.primary.model if (_job_cfg and _job_cfg.primary) else None,
        }

        record_phase_fingerprint(
            lesson_dir=lesson_dir,
            phase_name="review",
            source_fingerprint=source_fp,
            artifact_fingerprints={"science_issues.json": sci_hash},
            metadata={**_provenance, "unit_hashes": unit_hashes, "eligible_units": sorted(eligible_ids)},
        )
        if (force or phase_status == PhaseStatus.STALE) and (old_sci_hash is None or old_sci_hash != sci_hash):
            mark_downstream_stale(lesson_dir, "review")

        from rt.pipeline.ledger import get_pending_issues
        _, pending_sci = get_pending_issues(lesson_dir)

        allow_t = force or (phase_status in (PhaseStatus.STALE, PhaseStatus.INVALID, PhaseStatus.PARTIAL))
        if pending_sci:
            transition_to(yaml_path, WorkflowState.HUMAN_REVIEW_REQUIRED, allow_force=allow_t)
            next_state = WorkflowState.HUMAN_REVIEW_REQUIRED.value
        else:
            transition_to(yaml_path, WorkflowState.READY_TO_BUILD, allow_force=allow_t)
            next_state = WorkflowState.READY_TO_BUILD.value
        status_msg = "review_completed"
    else:
        next_state = "partial"
        status_msg = "review_partial"

    return {
        "status": status_msg,
        "action": action,
        "skipped": False,
        "reason": "explicit user-requested rerun" if force else reason,
        "total_science_issues": len(all_science_issues),
        "concettuale_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_CONCETTUALE),
        "asr_statistical_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_ASR_ST),
        "asr_llm_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_ASR_LLM),
        "rewrite_drift_issues": sum(1 for x in all_science_issues if x.type == ScienceType.ERR_REWRITE_DRIFT),
        "next_state": next_state,
        "issues_path": get_science_issues_path(lesson_dir),
        "completed_units": len(reviewed_set & set(all_draft_unit_ids)),
        "expected_units": len(all_draft_unit_ids),
        "failed_units": failures.as_dicts(),
        "stopped_early": stopped_early,
        **({"jev_prefilter": jev_prefilter} if jev_prefilter else {}),
    }
