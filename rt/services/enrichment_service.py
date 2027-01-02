"""Incremental recommendations and explicitly requested educational media.

Only published assets affect document fingerprints. Analysis never generates media.
Writes use short per-lesson locks; network calls never hold a lock.
"""
import hashlib
import json
import logging
import os
import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from rt.core.config import EnrichmentConfig, load_config, classifier_job
from rt.core.lesson_paths import lesson_path
from rt.storage import fs

logger = logging.getLogger(__name__)


def raise_if_cancelled() -> None:
    from rt.llm.cancel import raise_if_cancelled as _check
    _check()


def lesson_lock(lesson_dir: str):
    from rt.services.review_service import lesson_lock as _lock
    return _lock(lesson_dir)


# Due soli tipi: interactive (HTML/JS locale con kit librerie) e image (illustrazione IA).
Kind = Literal["interactive", "image"]
Form = Literal["grafico", "funzione", "schema", "passaggi", "simulazione"]
Mode = Literal["static", "interactive"]
ImageStyle = Literal["illustrazione didattica piatta", "spaccato scientifico", "schema anatomico", "scena"]
AspectRatio = Literal["1:1", "4:3", "3:2", "16:9"]
MANIFEST = "assets/enrichment/manifest.json"
SCHEMA_VERSION = 2

FORMS: tuple[Form, ...] = ("grafico", "funzione", "schema", "passaggi", "simulazione")
PROTECTED_STATUSES = ("dismissed", "ready", "queued", "generating", "error", "deleted")


class Cap(BaseModel):
    mode: Literal["inherit", "off", "fixed", "proportional"] = "inherit"
    number: int = Field(default=5, ge=1, le=1000)


class IdeaText(BaseModel):
    title: str = Field(min_length=1, max_length=60)
    description: str = Field(min_length=1, max_length=140)
    concept: str = Field(default="", max_length=400)
    mode: Mode = "static"

    @field_validator("description", mode="before")
    @classmethod
    def _one_line_description(cls, value):
        if isinstance(value, str):
            return " ".join(value.splitlines()).strip()
        return value


def _clip(text: str, size: int) -> str:
    """Accorcia a fine frase (o almeno a fine parola), mai a metà parola."""
    text = " ".join(text.split())
    if len(text) <= size:
        return text
    cut = text[:size]
    sentence = max(cut.rfind(". "), cut.rfind("; "), cut.rfind("! "), cut.rfind("? "))
    if sentence >= size // 3:
        return cut[:sentence + 1]
    cut = cut[:size - 1]  # spazio per «…»
    space = cut.rfind(" ")
    return (cut[:space] if space > 0 else cut).rstrip(" ,;:") + "…"


_SCOUT_LIMITS = {"title": 60, "description": 140, "concept": 400, "reason": 200}


class ScoutIdea(IdeaText):
    unit_id: str = Field(min_length=1)
    kind: Kind
    form: Optional[Form] = None
    utility: float = Field(ge=0, le=1)
    reason: str = Field(default="", max_length=200)

    @model_validator(mode="before")
    @classmethod
    def _trim_lengths(cls, values):
        # Un titolo di 61 caratteri non deve far rifare la chiamata né far fallire l'analisi dell'unità.
        if isinstance(values, dict):
            values = dict(values)
            for key, size in _SCOUT_LIMITS.items():
                if isinstance(values.get(key), str):
                    values[key] = _clip(values[key], size)
        return values


class ScoutReply(BaseModel):
    ideas: list[ScoutIdea] = Field(default_factory=list, max_length=3)

    @field_validator("ideas", mode="before")
    @classmethod
    def _at_most_three(cls, value):
        return value[:3] if isinstance(value, list) else value


class BriefFact(BaseModel):
    text: str = Field(min_length=1)
    source_quote: str = Field(min_length=1)


class BriefControl(BaseModel):
    type: Literal["slider", "button", "toggle", "step"]
    label: str = Field(min_length=1)
    range: Optional[str] = None
    effect: str = Field(min_length=1)


class BriefAddition(BaseModel):
    text: str = Field(min_length=1)
    why: str = ""


class BriefState(BaseModel):
    name: str = Field(min_length=1)
    shows: str = ""
    notice: str = ""


class InteractiveBrief(BaseModel):
    goal: str = Field(min_length=1)
    key_question: str = ""
    mental_model: str = ""
    form: Form
    mode: Mode
    interaction: Literal["parametro", "scenari", "passi", "ispezione", "nessuna"] = "nessuna"
    facts: list[BriefFact] = Field(default_factory=list)
    # Conoscenze standard da manuale aggiunte dal progettista, ciascuna col motivo (visibili nella scheda).
    additions: list[BriefAddition] = Field(default_factory=list)
    default_state: str = Field(min_length=1)
    states: list[BriefState] = Field(default_factory=list)
    controls: list[BriefControl] = Field(default_factory=list)
    labels: list[str] = Field(default_factory=list)
    unknowns: list[str] = Field(default_factory=list)


class ImageBrief(BaseModel):
    subject: str = Field(min_length=1)
    style: ImageStyle
    composition: str = Field(min_length=1)
    labels: list[str] = Field(default_factory=list, max_length=6)
    aspect_ratio: AspectRatio = "4:3"
    facts: list[str] = Field(default_factory=list)


class Element(IdeaText):
    id: str
    unit_id: str
    kind: Kind
    form: Optional[Form] = None
    # Scheda del regista salvata per Rigenera; azzerata se l'utente modifica titolo o concept.
    brief: Optional[dict] = None
    # Esito dei controlli automatici: {errors: list[str], attempts: int, best_attempt: int}.
    check: Optional[dict] = None
    # Mantenuto solo in lettura per gli elementi migrati da schema_version=1.
    prompt: Optional[str] = None
    status: Literal["suggestion", "dismissed", "suppressed", "queued", "generating", "ready", "error", "deleted"] = "suggestion"
    utility: float = 0
    # Perché l'esploratore l'ha proposta (vuoto per le idee manuali).
    reason: str = ""
    source_hash: str = ""
    stale: bool = False
    manual: bool = False
    edited: bool = False
    job_id: Optional[str] = None
    error: Optional[str] = None
    asset_image: Optional[str] = None
    asset_html: Optional[str] = None
    asset_mode: Optional[Mode] = None
    # Didascalia scritta dall'utente: al posto del titolo dove l'elemento si vede, senza toccare la generazione.
    caption: Optional[str] = None
    request: Optional[str] = None
    selection: Optional[str] = None
    context_unit_ids: list[str] = Field(default_factory=list)


class EnrichmentState(BaseModel):
    schema_version: int = SCHEMA_VERSION
    cap: Cap = Field(default_factory=Cap)
    assessments: dict = Field(default_factory=dict)
    assessment_metadata: dict = Field(default_factory=dict)
    elements: list[Element] = Field(default_factory=list)


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _migrate_v1_to_v2(raw: dict) -> dict:
    """Migra uno stato schema_version=1 a v2 solo in memoria (nessuna scrittura automatica)."""
    version = raw.get("schema_version") or 1
    if version >= SCHEMA_VERSION:
        return raw
    data = dict(raw)
    migrated = []
    for item in raw.get("elements") or []:
        el = dict(item)
        # Idee v1 mai generate né toccate: l'esploratore v2 le ripropone per unità madre,
        # tenerle creerebbe doppioni accanto alle nuove.
        if (el.get("status") in ("suggestion", "suppressed") and not el.get("manual")
                and not el.get("edited") and not el.get("asset_image")):
            continue
        old_kind = el.get("kind")
        if old_kind == "infographic":
            el["kind"] = "interactive"
            el["mode"] = "static"
            el["form"] = "schema"
        elif old_kind == "visualization":
            el["kind"] = "interactive"
            el["form"] = None
        else:
            el["kind"] = "image"
            el["form"] = None
        old_prompt = el.get("prompt")
        if not (el.get("concept") or "").strip() and isinstance(old_prompt, str) and old_prompt.strip():
            el["concept"] = old_prompt.strip()[:400]
        elif el.get("concept"):
            el["concept"] = str(el["concept"])[:400]
        title = str(el.get("title") or "Elemento").strip()
        el["title"] = title[:60] if title else "Elemento"
        desc = " ".join(str(el.get("description") or "").splitlines()).strip()
        el["description"] = (desc[:140] if desc else "Elemento didattico")
        migrated.append(el)
    data["elements"] = migrated
    data["schema_version"] = SCHEMA_VERSION
    return data


def load(lesson_dir: str) -> EnrichmentState:
    path = lesson_path(lesson_dir, "enrichment.json")
    if not fs.isfile(path):
        return EnrichmentState()
    with fs.open(path, encoding="utf-8") as f:
        raw = json.load(f)
    return EnrichmentState.model_validate(_migrate_v1_to_v2(raw))


def _write_json(path, data):
    fs.makedirs(os.path.dirname(path), exist_ok=True)
    with fs.open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    fs.replace(path + ".tmp", path)


def save(lesson_dir: str, state: EnrichmentState):
    state.schema_version = SCHEMA_VERSION
    _write_json(lesson_path(lesson_dir, "enrichment.json"), state.model_dump(mode="json"))


def _publish_manifest(lesson_dir, state):
    # Pending regeneration continues to publish the last successful version.
    assets = [{"id": e.id, "unit_id": e.unit_id, "image": e.asset_image, "html": e.asset_html,
               **({"alt": e.caption} if e.caption else {})}
              for e in state.elements if e.asset_image and e.status not in ("deleted", "dismissed")]
    _write_json(os.path.join(lesson_dir, MANIFEST), assets)
    from rt.services.documents_service import request_documents
    request_documents(lesson_dir)


def units(lesson_dir: str) -> list[dict]:
    from rt.pipeline.ledger import load_resolved_draft
    from rt.pipeline.outline import load_outline
    from rt.pipeline.document_edits import load_document_edits, unit_title
    draft = {u.unit_id: u.content for u in load_resolved_draft(lesson_dir).units}
    edits = load_document_edits(lesson_dir)
    return [{"id": str(u.id), "macro_id": str(m.id), "title": unit_title(edits, u.id, u.title),
             "content": draft.get(u.id, "")} for m in load_outline(lesson_dir).macro_sections for u in m.units]


def _macro_titles(lesson_dir: str) -> dict[str, str]:
    try:
        from rt.pipeline.outline import load_outline
        return {str(m.id): str(m.title) for m in load_outline(lesson_dir).macro_sections}
    except Exception:
        return {}


def source_hash(unit):
    return digest([unit["title"], unit["content"]])


def limit(cap: Cap, config: EnrichmentConfig, count: int) -> Optional[int]:
    mode = config.cap_mode if cap.mode == "inherit" else cap.mode
    if mode == "off":
        return None
    return count if mode == "proportional" else config.cap_number if cap.mode == "inherit" else cap.number


def _rank(state, cfg, count):
    budget = limit(state.cap, cfg, count)
    published = sum(bool(e.asset_image) and not e.manual and e.status != "deleted" for e in state.elements)
    candidates = sorted((e for e in state.elements if not e.manual and not e.stale
                         and e.status in ("suggestion", "suppressed", "dismissed")),
                        key=lambda e: (-e.utility, e.unit_id, e.kind, e.form or ""))
    chosen = {e.id for e in candidates[:max(0, budget - published)]} if budget is not None else {e.id for e in candidates}
    for e in candidates:
        if e.status != "dismissed":
            e.status = "suggestion" if e.id in chosen and e.utility >= cfg.utility_threshold else "suppressed"


def view(lesson_dir):
    state = load(lesson_dir)
    rows = units(lesson_dir)
    hashes = {u["id"]: source_hash(u) for u in rows}
    for e in state.elements:
        e.stale = e.source_hash != hashes.get(e.unit_id)
    _rank(state, load_config().enrichment, len(rows))
    return {"cap": state.cap, "effective_limit": limit(state.cap, load_config().enrichment, len(rows)),
            "units": [{"id": u["id"], "title": u["title"]} for u in rows],
            "elements": [e for e in state.elements if e.status != "deleted"]}


def set_cap(lesson_dir, cap):
    with lesson_lock(lesson_dir):
        state = load(lesson_dir)
        state.cap = cap
        _rank(state, load_config().enrichment, len(units(lesson_dir)))
        save(lesson_dir, state)


def decision(state, questions, *, lesson_dir, job_name, unit_id=None):
    from rt.llm.jev_client import call_jev
    cfg = classifier_job(load_config(), "images" if job_name == "image_unit_judge" else "enrichment")
    if cfg.mode == "off":
        raise ValueError("Job del classificatore spento")
    # No silent trimming: the Decision API is responsible for the model's context limit.
    raise_if_cancelled()
    response = call_jev(state, questions, model=cfg.model, credential=cfg.credential,
                        base_url=cfg.base_url, timeout_seconds=cfg.timeout_seconds,
                        lesson_dir=lesson_dir, job_name=job_name, unit_id=unit_id)
    raise_if_cancelled()
    return response


_ORIG_DECISION = decision


UTILITY = {
    "interactive": "Il testo descrive un processo a passaggi, un confronto, uno schema di relazioni, una funzione/formula con variabili, una simulazione o dati numerici che si possono rappresentare chiaramente senza aggiungere informazioni?",
    "image": "Il testo descrive un'anatomia, un apparato, una struttura fisica o una scena in cui vedere com'è fatta una cosa aiuta davvero a capire senza aggiungere informazioni?",
}


def _effective_prompt_hashes() -> dict[str, str]:
    from rt.services.prompt_settings import effective_system
    prompts = {
        "enrichment_scout": effective_system("enrichment_scout"),
        "enrichment_director_interactive": effective_system("enrichment_director_interactive"),
        "enrichment_director_image": effective_system("enrichment_director_image"),
        "enrichment_builder_core": effective_system("enrichment_builder_core"),
        "enrichment_builder_grafico": effective_system("enrichment_builder_grafico"),
        "enrichment_builder_funzione": effective_system("enrichment_builder_funzione"),
        "enrichment_builder_schema_spec": effective_system("enrichment_builder_schema_spec"),
        "enrichment_builder_passaggi": effective_system("enrichment_builder_passaggi"),
        "enrichment_builder_simulazione": effective_system("enrichment_builder_simulazione"),
        "enrichment_visual_judge": effective_system("enrichment_visual_judge"),
    }
    return {k: hashlib.sha256(v.encode("utf-8")).hexdigest() for k, v in prompts.items()}


def analysis_policy(cfg, mock=False):
    from rt.llm.enrichment_media import visual_judge_enabled
    return digest([
        classifier_job(cfg, "enrichment").model_dump(),
        cfg.enrichment.scout,
        cfg.enrichment.utility_threshold,
        visual_judge_enabled(cfg),
        UTILITY,
        _effective_prompt_hashes(),
        cfg.jobs["enrichment_writer"].model_dump() if "enrichment_writer" in cfg.jobs else {},
        mock,
    ])


def _macro_prompt(macro_id: str, macro_title: str, macro_units: list[dict]) -> str:
    parts = [f"Unità madre {macro_id}: {macro_title}"]
    for u in macro_units:
        parts.append(f"Subunità {u['id']}: {u['title']}\n{u['content']}")
    return "\n\n".join(parts)


def analyze(lesson_dir, *, mock=False, ctx=None, force=False, unit_ids=None):
    from concurrent.futures import ThreadPoolExecutor, as_completed
    from contextvars import copy_context
    from types import SimpleNamespace
    from rt.llm.jev_client import JevNoulQuestion, JevNoulAnswer
    from rt.llm.client import LLMClient
    from rt.llm.prompts import ENRICHMENT_SCOUT_RULES
    from rt.services.prompt_settings import effective_system
    from rt.services.unit_relevance import included_ids, _path

    full_cfg = load_config()
    cfg = full_cfg.enrichment
    rows = units(lesson_dir)
    relevance_view = "resolved" if fs.isfile(_path(lesson_dir, "resolved")) else "draft"
    allowed = included_ids(
        lesson_dir,
        [SimpleNamespace(unit_id=u["id"], title=u["title"], content=u["content"]) for u in rows],
        view=relevance_view,
    )
    rows = [u for u in rows if u["id"] in allowed]
    macro_titles = _macro_titles(lesson_dir)

    grouped: dict[str, list[dict]] = {}
    for u in rows:
        macro_id = str(u.get("macro_id") or str(u["id"]).split(".")[0])
        grouped.setdefault(macro_id, []).append(u)

    policy = analysis_policy(full_cfg, mock)
    scout_system = effective_system("enrichment_scout") + "\n\n" + ENRICHMENT_SCOUT_RULES
    use_decision = (
        not mock
        and cfg.scout == "decision"
        and classifier_job(full_cfg, "enrichment").mode != "off"
    )

    initial_state = load(lesson_dir)
    pending = []
    for macro_id, macro_units in grouped.items():
        raise_if_cancelled()
        if unit_ids is not None and not any(u["id"] in unit_ids for u in macro_units):
            continue
        key = digest([[{"id": u["id"], "hash": source_hash(u)} for u in macro_units], policy])
        cache_key = f"macro:{macro_id}"
        if not force and initial_state.assessments.get(cache_key) == key:
            continue
        pending.append((macro_id, macro_units, key))

    if not pending:
        if ctx:
            ctx.progress("enrichment", len(grouped), len(grouped), "Suggerimenti pronti")
        return {"suggestions": sum(e.status == "suggestion" for e in view(lesson_dir)["elements"])}

    def _analyze_macro(macro_id: str, macro_units: list[dict], key: str):
        raise_if_cancelled()
        selected_units = macro_units
        decision_utilities: dict[str, dict[str, float]] = {}

        if use_decision:
            filtered = []
            for unit in macro_units:
                text = f"Subunità {unit['id']}: {unit['title']}\n\n{unit['content']}"
                reply = decision(
                    text,
                    {
                        kind: JevNoulQuestion(
                            instructions=instruction
                            + " Valuta solo il beneficio didattico concreto. Rispondi no per prosa organizzativa, ripetizioni, dati mancanti o beneficio marginale."
                        )
                        for kind, instruction in UTILITY.items()
                    },
                    lesson_dir=lesson_dir,
                    job_name="enrichment_decision",
                    unit_id=unit["id"],
                )
                if any(not isinstance(reply.answers.get(k), JevNoulAnswer) for k in UTILITY):
                    raise ValueError("Risposta di utilità incompleta")
                scores = {k: reply.answers[k].noul for k in UTILITY}
                decision_utilities[unit["id"]] = scores
                if max(scores.values()) >= cfg.utility_threshold:
                    filtered.append(unit)
            selected_units = filtered
            if not selected_units:
                return [], decision_utilities

        allowed_unit_map = {u["id"]: u for u in selected_units}
        if mock:
            first = selected_units[0]
            raw_reply = ScoutReply(ideas=[
                ScoutIdea(
                    unit_id=first["id"],
                    kind="interactive",
                    form="schema",
                    mode="interactive",
                    title=f"Esplora {first['title']}"[:60],
                    description="Rappresentazione dei concetti dell'unità."[:140],
                    concept=f"Rappresenta fedelmente i concetti di {first['title']}."[:400],
                    utility=0.92,
                    reason="Idea di prova in modalità mock.",
                )
            ])
        else:
            macro_title = macro_titles.get(macro_id, f"Unità {macro_id}")
            raw_reply = LLMClient().call_structured(
                prompt=_macro_prompt(macro_id, macro_title, selected_units),
                system_prompt=scout_system,
                response_model=ScoutReply,
                job_name="enrichment_writer",
                unit_id=macro_id,
                lesson_dir=lesson_dir,
            )

        candidates = []
        raw_ideas = list(getattr(raw_reply, "ideas", []) or [])[:3]
        for idea in raw_ideas:
            if idea.kind == "interactive" and idea.form is None:
                logger.info("Esploratore: scartata idea interattiva senza forma (%s)", idea.title)
                continue
            if idea.unit_id not in allowed_unit_map:
                logger.info("Esploratore: scartata idea con unit_id=%s estraneo alla macro %s", idea.unit_id, macro_id)
                continue
            if idea.utility < cfg.utility_threshold:
                logger.info("Esploratore: scartata idea %s (utilità %.2f < %.2f)", idea.title, idea.utility, cfg.utility_threshold)
                continue
            norm_form = None if idea.kind == "image" else idea.form
            norm_mode: Mode = "static" if idea.kind == "image" else idea.mode
            unit = allowed_unit_map[idea.unit_id]
            logger.info(
                "Esploratore: idea accettata unit=%s kind=%s form=%s utility=%.2f reason=%s",
                idea.unit_id, idea.kind, norm_form, idea.utility, idea.reason,
            )
            candidates.append(
                Element(
                    id=uuid.uuid4().hex,
                    unit_id=idea.unit_id,
                    kind=idea.kind,
                    form=norm_form,
                    mode=norm_mode,
                    title=idea.title[:60],
                    description=" ".join(idea.description.splitlines()).strip()[:140],
                    concept=idea.concept[:400],
                    reason=idea.reason,
                    source_hash=source_hash(unit),
                    utility=idea.utility,
                )
            )
        return candidates, decision_utilities

    max_workers = max(1, min(full_cfg.pipeline.parallel_pages, len(pending)))
    done_count = 0
    deferred_calls = []
    failures: list[Exception] = []
    with ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="rt-enrichment") as pool:
        futures = {}
        try:
            for macro_id, macro_units, key in pending:
                raise_if_cancelled()
                futures[pool.submit(copy_context().run, _analyze_macro, macro_id, macro_units, key)] = (macro_id, macro_units, key)
            for fut in as_completed(futures):
                raise_if_cancelled()
                macro_id, macro_units, key = futures[fut]
                cache_key = f"macro:{macro_id}"
                try:
                    ideas, decision_utilities = fut.result()
                except Exception as exc:
                    from rt.llm.errors import DeferredCall, DeferredPhase
                    from rt.llm.cancel import RunCancelled
                    if isinstance(exc, (DeferredCall, DeferredPhase)):
                        deferred_calls.append(exc)
                        continue
                    if isinstance(exc, RunCancelled):
                        raise
                    # Un'unità che fallisce non butta via le altre: si salva l'errore e si prosegue;
                    # alla fine l'analisi segnala il problema e il nuovo tentativo rifà solo quell'unità.
                    logger.warning("Esploratore: analisi dell'unità %s non riuscita: %s", macro_id, exc)
                    with lesson_lock(lesson_dir):
                        state = load(lesson_dir)
                        state.assessment_metadata[cache_key] = {
                            "at": datetime.now(timezone.utc).isoformat(),
                            "error": str(exc),
                            "key": key,
                            "unit_ids": [u["id"] for u in macro_units],
                        }
                        save(lesson_dir, state)
                    failures.append(exc)
                    continue
                unit_hashes = {u["id"]: source_hash(u) for u in macro_units}
                with lesson_lock(lesson_dir):
                    state = load(lesson_dir)
                    # Sostituisce solo se stessa subunità + stesso kind + stessa form e non protetta.
                    for candidate in ideas:
                        previous = next(
                            (e for e in state.elements
                             if not e.manual and e.unit_id == candidate.unit_id
                             and e.kind == candidate.kind and e.form == candidate.form),
                            None,
                        )
                        if previous and (previous.edited or previous.status in PROTECTED_STATUSES):
                            continue
                        if previous:
                            candidate.id = previous.id
                            state.elements = [e for e in state.elements if e.id != previous.id]
                        state.elements.append(candidate)
                    # L'ultima analisi dell'unità madre sostituisce le sue idee automatiche non toccate:
                    # senza questo, una forma diversa a ogni nuova analisi accumula doppioni.
                    kept = {c.id for c in ideas}
                    state.elements = [
                        e for e in state.elements
                        if not (e.unit_id in unit_hashes and not e.manual and not e.edited
                                and e.status in ("suggestion", "suppressed") and e.id not in kept)
                    ]
                    for e in state.elements:
                        if e.unit_id in unit_hashes:
                            e.stale = e.source_hash != unit_hashes[e.unit_id]
                    state.assessment_metadata[cache_key] = {
                        "at": datetime.now(timezone.utc).isoformat(),
                        "error": None,
                        "key": key,
                        "unit_ids": list(unit_hashes.keys()),
                        "utilities": decision_utilities,
                    }
                    state.assessments[cache_key] = key
                    _rank(state, cfg, len(rows))
                    save(lesson_dir, state)
                done_count += 1
                if ctx:
                    ctx.progress("enrichment", done_count, len(pending), f"Analisi unità {macro_id}")
        except BaseException:
            for f in futures:
                f.cancel()
            raise
    if deferred_calls:
        from rt.llm.deferred import raise_deferred_phase
        raise_deferred_phase(deferred_calls, phase="enrichment")
    if failures:
        raise failures[0]
    if ctx:
        ctx.progress("enrichment", len(grouped), len(grouped), "Suggerimenti pronti")
    return {"suggestions": sum(e.status == "suggestion" for e in view(lesson_dir)["elements"])}


def get_element(state, element_id):
    element = next((e for e in state.elements if e.id == element_id and e.status != "deleted"), None)
    if not element:
        raise ValueError("Elemento inesistente")
    return element


def mutate(lesson_dir, element_id, action, text=None):
    with lesson_lock(lesson_dir):
        state = load(lesson_dir)
        element = get_element(state, element_id)
        if element.status in ("queued", "generating"):
            raise ValueError("Attendi il termine del job prima di modificare questo elemento")
        if action == "edit":
            old_title = element.title
            old_concept = element.concept
            for key, value in text.model_dump().items():
                setattr(element, key, value)
            if element.kind == "image":
                element.form = None
                element.mode = "static"
            if element.title != old_title or element.concept != old_concept:
                element.brief = None
            element.edited = True
        elif action == "caption":
            from rt.core.captions import clean_caption
            element.caption = clean_caption(text)
        elif action == "dismiss":
            element.status = "dismissed"
        elif action == "restore":
            element.status = "suggestion" if not element.asset_image else "ready"
        elif action == "delete":
            element.status = "deleted"
        save(lesson_dir, state)
        # Un elemento già generato e ignorato esce dal testo e resta nei media; ripristinato ci torna.
        if action == "delete" or (action in ("caption", "dismiss", "restore") and element.asset_image):
            _publish_manifest(lesson_dir, state)


def create_manual(lesson_dir, unit_id, kind, text, *, form: Optional[Form] = None):
    unit = next((u for u in units(lesson_dir) if u["id"] == unit_id), None)
    if not unit:
        raise ValueError("Subunità inesistente")
    data = text.model_dump()
    if kind == "image":
        data["mode"] = "static"
        form = None
    with lesson_lock(lesson_dir):
        state = load(lesson_dir)
        element = Element(**data, id=uuid.uuid4().hex, unit_id=unit_id, kind=kind, form=form,
                          source_hash=source_hash(unit), manual=True)
        state.elements.append(element)
        save(lesson_dir, state)
    return element


REQUEST_KINDS = {
    "interactive": "elemento HTML/SVG interattivo (grafico, funzione, schema, passaggi o simulazione)",
    "image": "illustrazione didattica dal modello di immagini",
}


def create_request(lesson_dir, unit_ids, kind, request, selection="", *, form: Optional[Form] = None):
    """Elemento chiesto dall'editor (Genera): va dopo l'ultima subunità toccata; la scheda la
    scrive il regista (write_brief) al primo passo della generazione."""
    rows = {u["id"]: u for u in units(lesson_dir)}
    touched = [u for u in dict.fromkeys(unit_ids) if u in rows]
    if not touched:
        raise ValueError("Subunità inesistente")
    request = request.strip()
    if not request:
        raise ValueError("Scrivi cosa vuoi vedere")
    anchor = rows[touched[-1]]
    text = IdeaText(
        title=request[:60],
        description="Richiesta dall'editor",
        concept=request[:400],
        mode="interactive" if kind == "interactive" else "static",
    )
    with lesson_lock(lesson_dir):
        state = load(lesson_dir)
        element = Element(
            **text.model_dump(),
            id=uuid.uuid4().hex,
            unit_id=anchor["id"],
            kind=kind,
            form=None if kind == "image" else form,
            source_hash=source_hash(anchor),
            manual=True,
            request=request,
            selection=(selection or "").strip()[:4000] or None,
            context_unit_ids=touched,
        )
        state.elements.append(element)
        save(lesson_dir, state)
    return element


def request_context(lesson_dir, element) -> str:
    """Contesto per il regista: richiesta/concept, selezione e unità madre con subunità toccate."""
    rows = units(lesson_dir)
    touched = set(element.context_unit_ids or [element.unit_id])
    macros = list(dict.fromkeys(u["macro_id"] for u in rows if u["id"] in touched))
    parts = [f"Tipo: {element.kind} ({REQUEST_KINDS.get(element.kind, element.kind)})"]
    if element.form:
        parts.append(f"Forma suggerita: {element.form}")
    if element.title:
        parts.append(f"Titolo: {element.title}")
    concept = (element.concept or element.request or element.prompt or "").strip()
    if concept:
        parts.append(f"Concetto / richiesta: {concept}")
    if element.request and element.request.strip() != concept:
        parts.append(f"Richiesta dello studente: {element.request}")
    if element.selection:
        parts.append(f"Testo selezionato:\n{element.selection}")
    for macro in macros:
        parts.append(f"Unità madre {macro} (contesto):")
        for u in rows:
            if u["macro_id"] == macro:
                mark = " [toccata dalla selezione]" if u["id"] in touched else ""
                parts.append(f"Subunità {u['id']}: {u['title']}{mark}\n{u['content']}")
    return "\n\n".join(parts)


def write_brief(lesson_dir, element_id, *, mock=False) -> dict:
    """Il regista (enrichment_writer) scrive la scheda operativa (InteractiveBrief o ImageBrief)
    e la salva sull'elemento. Rigenera riusa la scheda salvata."""
    from rt.llm.client import LLMClient
    from rt.llm.prompts import (
        ENRICHMENT_DIRECTOR_IMAGE_RULES,
        ENRICHMENT_DIRECTOR_INTERACTIVE_RULES,
    )
    from rt.services.prompt_settings import effective_system

    element = get_element(load(lesson_dir), element_id)
    context = request_context(lesson_dir, element)

    if element.kind == "image":
        if mock:
            brief_obj = ImageBrief(
                subject=(element.concept or element.title or "Illustrazione didattica")[:200],
                style="illustrazione didattica piatta",
                composition="Vista centrale chiara e ben spaziata.",
                labels=[element.title[:30]] if element.title else [],
                aspect_ratio="4:3",
                facts=[element.concept or element.title] if (element.concept or element.title) else [],
            )
        else:
            sys_prompt = effective_system("enrichment_director_image") + "\n\n" + ENRICHMENT_DIRECTOR_IMAGE_RULES
            brief_obj = LLMClient().call_structured(
                prompt=context,
                system_prompt=sys_prompt,
                response_model=ImageBrief,
                job_name="enrichment_writer",
                unit_id=element.unit_id,
                lesson_dir=lesson_dir,
            )
        brief_dict = brief_obj.model_dump(mode="json")
        chosen_form = None
        chosen_mode: Mode = "static"
    else:
        if mock:
            chosen_form = element.form or "schema"
            chosen_mode = element.mode or "interactive"
            controls = [] if chosen_mode == "static" else [
                BriefControl(type="slider", label="Parametro", range="0..10", effect="Aggiorna il valore mostrato"),
            ]
            brief_obj = InteractiveBrief(
                goal=f"Capire {element.title}",
                form=chosen_form,
                mode=chosen_mode,
                facts=[BriefFact(text=element.concept or element.title, source_quote=element.title)],
                default_state="Stato iniziale leggibile con tutti gli elementi principali.",
                controls=controls,
                labels=[element.title[:30]],
                unknowns=[],
            )
        else:
            sys_prompt = (
                effective_system("enrichment_director_interactive")
                + "\n\n"
                + ENRICHMENT_DIRECTOR_INTERACTIVE_RULES
            )
            brief_obj = LLMClient().call_structured(
                prompt=context,
                system_prompt=sys_prompt,
                response_model=InteractiveBrief,
                job_name="enrichment_writer",
                unit_id=element.unit_id,
                lesson_dir=lesson_dir,
            )
            if brief_obj.mode == "static":
                brief_obj.controls = []
            chosen_form = brief_obj.form
            chosen_mode = brief_obj.mode
        brief_dict = brief_obj.model_dump(mode="json")

    raise_if_cancelled()
    with lesson_lock(lesson_dir):
        state = load(lesson_dir)
        current = get_element(state, element_id)
        current.brief = brief_dict
        current.form = chosen_form
        current.mode = chosen_mode
        save(lesson_dir, state)
    return brief_dict


def generate(lesson_dir, element_id, *, mock=False, ctx=None):
    from rt.llm.enrichment_media import generate_media
    with lesson_lock(lesson_dir):
        state = load(lesson_dir)
        element = get_element(state, element_id)
        element.status, element.error = "generating", None
        needs_brief = element.brief is None
        save(lesson_dir, state)
    try:
        unit = next((u for u in units(lesson_dir) if u["id"] == element.unit_id), None)
        if not unit:
            raise ValueError("Subunità inesistente")
        if needs_brief:
            if ctx:
                ctx.progress("enrichment_generate", 0, 3, "Scrivo la scheda")
            write_brief(lesson_dir, element_id, mock=mock)
            element = get_element(load(lesson_dir), element_id)
        if ctx:
            ctx.progress("enrichment_generate", 1, 3, "Genero")
        on_check = (lambda: ctx.progress("enrichment_generate", 2, 3, "Controllo")) if ctx else None
        result = generate_media(lesson_dir, element, unit, mock=mock, on_check=on_check)
        if len(result) == 3:
            image, html, check = result
        else:
            image, html = result
            check = None
        raise_if_cancelled()
        with lesson_lock(lesson_dir):
            state = load(lesson_dir)
            current = get_element(state, element_id)
            current.asset_image, current.asset_html = image, html
            current.asset_mode = "static" if current.kind == "image" else element.mode
            if current.kind == "interactive" and element.form:
                current.form = element.form
            current.check = check
            current.source_hash, current.stale = source_hash(unit), False
            current.status, current.error = "ready", None
            save(lesson_dir, state)
            _publish_manifest(lesson_dir, state)
    except BaseException as exc:
        from rt.llm.credentials import GLOBAL_CREDENTIALS
        with lesson_lock(lesson_dir):
            state = load(lesson_dir)
            current = get_element(state, element_id)
            current.status = "error"
            current.error = GLOBAL_CREDENTIALS.sanitize_secrets(str(exc))[:1000] or "Generazione interrotta"
            save(lesson_dir, state)
        raise
    if ctx:
        ctx.progress("enrichment_generate", 3, 3, "Elemento pronto")
    return {"element_id": element_id}


_ENRICHMENT_START_RE = None
_ENRICHMENT_END = "<!-- rt-enrichment:end -->"


def strip_generated(markdown):
    import re
    global _ENRICHMENT_START_RE
    if _ENRICHMENT_START_RE is None:
        _ENRICHMENT_START_RE = re.compile(r"<!-- rt-enrichment:start:[a-f0-9]+ -->")
    # Preserve line numbers for editor diagnostics (lineare: nessuna regex polinomiale).
    out = []
    pos = 0
    while True:
        m = _ENRICHMENT_START_RE.search(markdown, pos)
        if m is None:
            out.append(markdown[pos:])
            break
        end_idx = markdown.find(_ENRICHMENT_END, m.end())
        if end_idx == -1:
            out.append(markdown[pos:])
            break
        block_end = end_idx + len(_ENRICHMENT_END)
        out.append(markdown[pos:m.start()])
        out.append("\n" * markdown.count("\n", m.start(), block_end))
        pos = block_end
    return "".join(out)


def document_blocks(lesson_dir):
    path = os.path.join(lesson_dir, MANIFEST)
    if not fs.isfile(path):
        return {}
    with fs.open(path, encoding="utf-8") as f:
        assets = json.load(f)
    blocks = {}
    for asset in assets:
        block = f"<!-- rt-enrichment:start:{asset['id']} -->\n![{asset.get('alt') or 'Elemento grafico'}]({asset['image']})"
        if asset.get("html"):
            block += f"\n\n[Apri la visualizzazione interattiva]({asset['html']})"
        block += "\n<!-- rt-enrichment:end -->\n"
        blocks.setdefault(asset["unit_id"], []).append(block)
    return blocks
