"""Editable instructions, stored separately from the schema enforced by LLMClient."""

from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
import hashlib
import importlib
import logging
import os
from typing import Any, Callable, Dict, List, Optional, Union

from sqlalchemy import select

from rt.db.engine import get_database
from rt.db.models import Setting
from rt.db.session import joined_scope, read_scope
from rt.llm.prompts import (
    _LEGACY_RECALL_VASTA_SYSTEM_PROMPT,
    IMAGE_DESCRIPTION_SYSTEM_PROMPT,
    OUTLINE_SYSTEM_PROMPT,
    RECALL_COVERAGE_DECISION_INSTRUCTIONS,
    RECALL_COVERAGE_LLM_SYSTEM_PROMPT,
    RECALL_EVAL_FOLLOWUP_SYSTEM_PROMPT,
    RECALL_EVAL_MIRATA_SYSTEM_PROMPT,
    RECALL_EVAL_VASTA_ERRORS_SYSTEM_PROMPT,
    RECALL_EVAL_VASTA_LEGACY_SYSTEM_PROMPT,
    RECALL_EVAL_VASTA_SYSTEM_PROMPT,
    RECALL_MIRATA_SYSTEM_PROMPT,
    RECALL_QUIZ_SYSTEM_PROMPT,
    RECALL_VASTA_SYSTEM_PROMPT,
    REWRITE_SYSTEM_PROMPT,
    SCIENCE_REVIEW_SYSTEM_PROMPT,
    SECOND_PASS_REVIEW_SYSTEM_PROMPT,
    STUDY_CHAT_SYSTEM_PROMPT,
    ENRICHMENT_SCOUT_SYSTEM_PROMPT,
    ENRICHMENT_DIRECTOR_INTERACTIVE_SYSTEM_PROMPT,
    ENRICHMENT_DIRECTOR_IMAGE_SYSTEM_PROMPT,
    ENRICHMENT_BUILDER_CORE,
    ENRICHMENT_BUILDER_MODULES,
    ENRICHMENT_VISUAL_JUDGE_SYSTEM_PROMPT,
    ENRICHMENT_SCHEMA_SPEC_SYSTEM_PROMPT,
)

MAX_PROMPT_LENGTH = 20_000


@dataclass(frozen=True)
class PromptSpec:
    label: str
    group: str
    default: Union[str, Callable[[], str]]


def _attr(module_name: str, attr_name: str) -> Callable[[], str]:
    """Risolve in ritardo le costanti di moduli che importano questo servizio, evitando cicli."""
    def _get() -> str:
        return getattr(importlib.import_module(module_name), attr_name)
    return _get


PROMPTS: Dict[str, PromptSpec] = {
    "outline": PromptSpec(label="Scaletta", group="Lezione", default=OUTLINE_SYSTEM_PROMPT),
    "rewrite": PromptSpec(label="Rielaborazione", group="Lezione", default=REWRITE_SYSTEM_PROMPT),
    "review": PromptSpec(label="Revisione", group="Lezione", default=SCIENCE_REVIEW_SYSTEM_PROMPT),
    "review_second_pass": PromptSpec(
        label="Revisione, secondo passaggio",
        group="Lezione",
        default=SECOND_PASS_REVIEW_SYSTEM_PROMPT,
    ),
    "image_description": PromptSpec(
        label="Descrizione immagini",
        group="Lezione",
        default=IMAGE_DESCRIPTION_SYSTEM_PROMPT,
    ),
    "recall_quiz": PromptSpec(label="Quiz", group="Recall, generazione", default=RECALL_QUIZ_SYSTEM_PROMPT),
    "recall_mirata": PromptSpec(label="Mirata", group="Recall, generazione", default=RECALL_MIRATA_SYSTEM_PROMPT),
    "recall_vasta": PromptSpec(label="Vasta", group="Recall, generazione", default=RECALL_VASTA_SYSTEM_PROMPT),
    "recall_eval_mirata": PromptSpec(
        label="Risposta mirata",
        group="Recall, valutazione",
        default=RECALL_EVAL_MIRATA_SYSTEM_PROMPT,
    ),
    "recall_eval_vasta": PromptSpec(
        label="Risposta vasta",
        group="Recall, valutazione",
        default=RECALL_EVAL_VASTA_SYSTEM_PROMPT,
    ),
    "recall_eval_vasta_legacy": PromptSpec(
        label="Risposta vasta (senza punti)",
        group="Recall, valutazione",
        default=RECALL_EVAL_VASTA_LEGACY_SYSTEM_PROMPT,
    ),
    "recall_eval_vasta_errori": PromptSpec(
        label="Errori risposta vasta",
        group="Recall, valutazione",
        default=RECALL_EVAL_VASTA_ERRORS_SYSTEM_PROMPT,
    ),
    "recall_coverage_llm": PromptSpec(
        label="Copertura punti (fallback LLM)",
        group="Recall, valutazione",
        default=RECALL_COVERAGE_LLM_SYSTEM_PROMPT,
    ),
    "recall_eval_followup": PromptSpec(
        label="Approfondimento",
        group="Recall, valutazione",
        default=RECALL_EVAL_FOLLOWUP_SYSTEM_PROMPT,
    ),
    "study_chat": PromptSpec(label="Chat di studio", group="Studio", default=STUDY_CHAT_SYSTEM_PROMPT),
    "study_prediction_llm": PromptSpec(
        label="Previsioni delle unità",
        group="Studio",
        default=_attr("rt.services.study_prediction", "LLM_SYSTEM_PROMPT"),
    ),
    "decision_question_type": PromptSpec(
        label="Tipo di domanda (quiz o mirata)",
        group="Modello decisionale",
        default=_attr("rt.services.question_types", "INSTRUCTIONS"),
    ),
    "decision_recall_coverage": PromptSpec(
        label="Copertura dei punti (domande vaste)",
        group="Modello decisionale",
        default=RECALL_COVERAGE_DECISION_INSTRUCTIONS,
    ),
    "decision_study_prediction": PromptSpec(
        label="Previsioni delle unità",
        group="Modello decisionale",
        default=_attr("rt.services.study_prediction", "DECISION_INSTRUCTIONS"),
    ),
    "decision_image_role": PromptSpec(
        label="Ruolo delle immagini",
        group="Modello decisionale",
        default=_attr("rt.pipeline.image_decision", "ROLE_INSTRUCTIONS"),
    ),
    "decision_image_place": PromptSpec(
        label="Collocazione delle immagini",
        group="Modello decisionale",
        default=_attr("rt.pipeline.image_decision", "PLACE_INSTRUCTIONS"),
    ),
    "decision_material_page": PromptSpec(
        label="Pagine dei materiali",
        group="Modello decisionale",
        default=_attr("rt.pipeline.material_attachments", "INSTRUCTIONS"),
    ),
    "enrichment_scout": PromptSpec(
        label="Esploratore",
        group="Arricchimento",
        default=ENRICHMENT_SCOUT_SYSTEM_PROMPT,
    ),
    "enrichment_director_interactive": PromptSpec(
        label="Regista (interattivo)",
        group="Arricchimento",
        default=ENRICHMENT_DIRECTOR_INTERACTIVE_SYSTEM_PROMPT,
    ),
    "enrichment_director_image": PromptSpec(
        label="Regista (immagine)",
        group="Arricchimento",
        default=ENRICHMENT_DIRECTOR_IMAGE_SYSTEM_PROMPT,
    ),
    "enrichment_builder_core": PromptSpec(
        label="Costruttore (nucleo)",
        group="Arricchimento",
        default=ENRICHMENT_BUILDER_CORE,
    ),
    "enrichment_builder_grafico": PromptSpec(
        label="Costruttore (grafico)",
        group="Arricchimento",
        default=ENRICHMENT_BUILDER_MODULES["grafico"],
    ),
    "enrichment_builder_funzione": PromptSpec(
        label="Costruttore (funzione)",
        group="Arricchimento",
        default=ENRICHMENT_BUILDER_MODULES["funzione"],
    ),
    "enrichment_builder_schema_spec": PromptSpec(
        label="Costruttore (schema)",
        group="Arricchimento",
        default=ENRICHMENT_SCHEMA_SPEC_SYSTEM_PROMPT,
    ),
    "enrichment_builder_passaggi": PromptSpec(
        label="Costruttore (passaggi)",
        group="Arricchimento",
        default=ENRICHMENT_BUILDER_MODULES["passaggi"],
    ),
    "enrichment_builder_simulazione": PromptSpec(
        label="Costruttore (simulazione)",
        group="Arricchimento",
        default=ENRICHMENT_BUILDER_MODULES["simulazione"],
    ),
    "enrichment_visual_judge": PromptSpec(
        label="Giudice visivo",
        group="Arricchimento",
        default=ENRICHMENT_VISUAL_JUDGE_SYSTEM_PROMPT,
    ),
}

_LEGACY_OVERRIDE_TARGETS: Dict[str, tuple] = {
    "outline": ("outline",),
    "rewrite": ("rewrite",),
    "review": ("review",),
    "review_second_pass": ("review_second_pass",),
    "image_description": ("image_description",),
    "recall": (
        "recall_quiz",
        "recall_mirata",
        "recall_vasta",
        "recall_eval_mirata",
        "recall_eval_vasta",
        "recall_eval_followup",
    ),
}


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def default_text(name: str) -> str:
    if name not in PROMPTS:
        raise ValueError(f"Nome del prompt sconosciuto: {name}")
    default = PROMPTS[name].default
    return default() if callable(default) else default


def _read(key: str) -> str:
    db = get_database()
    if db is None:
        return ""
    with read_scope(db) as session:
        row = session.get(Setting, key)
        return str(row.value or "") if row else ""


def _write(key: str, value: str) -> None:
    db = get_database()
    if db is None:
        return
    with joined_scope(db) as session:
        row = session.get(Setting, key)
        if value:
            if row:
                row.value = value
            else:
                session.add(Setting(key=key, value=value))
        elif row:
            session.delete(row)


def migrate_prompt_overrides() -> bool:
    """Converte le vecchie aggiunte `prompt_override:<fase>` in testi completi `prompt_text:<name>`."""
    db = get_database()
    if db is None:
        return False
    with read_scope(db) as session:
        has_legacy = (
            session.scalars(select(Setting.key).where(Setting.key.like("prompt_override:%")).limit(1)).first()
            is not None
        )
    if not has_legacy:
        return False
    with joined_scope(db) as session:
        rows = list(
            session.scalars(select(Setting).where(Setting.key.like("prompt_override:%")).order_by(Setting.key))
        )
        if not rows:
            return False
        for row in rows:
            phase = row.key.removeprefix("prompt_override:")
            targets = _LEGACY_OVERRIDE_TARGETS.get(phase, ())
            old_text = str(row.value or "").strip()
            if old_text:
                for name in targets:
                    text_key = f"prompt_text:{name}"
                    if session.get(Setting, text_key) is None:
                        base = default_text(name)
                        migrated = base + "\n\nIstruzioni personalizzate:\n" + old_text
                        session.add(Setting(key=text_key, value=migrated))
                        hash_key = f"prompt_base_hash:{name}"
                        if session.get(Setting, hash_key) is None:
                            session.add(Setting(key=hash_key, value=_sha256(base)))
            session.delete(row)
    return True


_LEGACY_PROMPT_DEFAULTS: Dict[str, tuple[str, ...]] = {
    "recall_vasta": (_LEGACY_RECALL_VASTA_SYSTEM_PROMPT,),
    "recall_eval_vasta": (RECALL_EVAL_VASTA_LEGACY_SYSTEM_PROMPT,),
}


def migrate_legacy_prompt_defaults() -> bool:
    """Se una personalizzazione salvata è identica al vecchio predefinito, passa al nuovo."""
    db = get_database()
    if db is None:
        return False
    keys = [f"prompt_text:{name}" for name in _LEGACY_PROMPT_DEFAULTS]
    with read_scope(db) as session:
        rows = list(session.execute(select(Setting.key, Setting.value).where(Setting.key.in_(keys))))
    candidates = []
    for key, value in rows:
        name = key.removeprefix("prompt_text:")
        old_defaults = {text.strip() for text in _LEGACY_PROMPT_DEFAULTS.get(name, ())}
        if str(value or "").strip() in old_defaults:
            candidates.append(name)
    if not candidates:
        return False
    changed = False
    with joined_scope(db) as session:
        for name in candidates:
            text_row = session.get(Setting, f"prompt_text:{name}")
            if text_row is not None:
                old_defaults = {text.strip() for text in _LEGACY_PROMPT_DEFAULTS[name]}
                if str(text_row.value or "").strip() in old_defaults:
                    session.delete(text_row)
                    hash_row = session.get(Setting, f"prompt_base_hash:{name}")
                    if hash_row is not None:
                        session.delete(hash_row)
                    changed = True
    return changed


def effective_system(name: str, default: Optional[str] = None) -> str:
    if name not in PROMPTS:
        raise ValueError(f"Nome del prompt sconosciuto: {name}")
    try:
        migrate_prompt_overrides()
        migrate_legacy_prompt_defaults()
    except Exception:
        # Una migrazione non riuscita non deve bloccare le chiamate LLM: si riprova alla prossima.
        logging.getLogger(__name__).warning("Migrazione delle istruzioni dei prompt non riuscita", exc_info=True)
    saved = _read(f"prompt_text:{name}")
    return saved if saved else default_text(name)


def prompt_text(name: str) -> str:
    return effective_system(name)


def set_prompt(name: str, text: str) -> None:
    if name not in PROMPTS or len(text) > MAX_PROMPT_LENGTH:
        raise ValueError("Nome del prompt o lunghezza non validi.")
    migrate_prompt_overrides()
    migrate_legacy_prompt_defaults()
    clean = text.strip()
    base = default_text(name)
    if not clean or clean == base.strip():
        _write(f"prompt_text:{name}", "")
        _write(f"prompt_base_hash:{name}", "")
        return
    _write(f"prompt_text:{name}", clean)
    _write(f"prompt_base_hash:{name}", _sha256(base))


def reset_prompt(name: str) -> None:
    set_prompt(name, "")


def _build_prompt_entry(name: str, spec: PromptSpec, saved: str, saved_hash: str) -> Dict[str, Any]:
    base = default_text(name)
    customized = bool(saved)
    default_changed = customized and bool(saved_hash) and saved_hash != _sha256(base)
    return {
        "name": name,
        "label": spec.label,
        "group": spec.group,
        "default": base,
        "text": saved if customized else base,
        "customized": customized,
        "default_changed": default_changed,
    }


def get_prompt(name: str) -> Dict[str, Any]:
    if name not in PROMPTS:
        raise ValueError(f"Nome del prompt sconosciuto: {name}")
    migrate_prompt_overrides()
    migrate_legacy_prompt_defaults()
    saved = _read(f"prompt_text:{name}")
    saved_hash = _read(f"prompt_base_hash:{name}")
    return _build_prompt_entry(name, PROMPTS[name], saved, saved_hash)


def list_prompts() -> List[Dict[str, Any]]:
    migrate_prompt_overrides()
    migrate_legacy_prompt_defaults()
    db = get_database()
    stored: Dict[str, str] = {}
    if db is not None:
        with read_scope(db) as session:
            for key, value in session.execute(
                select(Setting.key, Setting.value).where(
                    Setting.key.like("prompt_text:%") | Setting.key.like("prompt_base_hash:%")
                )
            ):
                stored[key] = str(value or "")
    return [
        _build_prompt_entry(
            name,
            spec,
            stored.get(f"prompt_text:{name}", ""),
            stored.get(f"prompt_base_hash:{name}", ""),
        )
        for name, spec in PROMPTS.items()
    ]


def extra_for(lesson_dir: str, phase: str) -> str:
    return _read(_extra_key(lesson_dir, phase))


def _extra_key(lesson_dir: str, phase: str) -> str:
    return f"prompt_extra:{phase}:{hashlib.sha256(os.path.realpath(lesson_dir).encode()).hexdigest()}"


def extra_keys(lesson_dir: str) -> list:
    return [_extra_key(lesson_dir, phase) for phase in ("outline", "rewrite", "review")]


def set_extra(lesson_dir: str, phase: str, text: str) -> None:
    if phase not in ("outline", "rewrite", "review") or len(text) > 10_000:
        raise ValueError("Istruzione della fase non valida.")
    _write(_extra_key(lesson_dir, phase), text.strip())


@contextmanager
def one_shot_extra(lesson_dir: str, phase: str, text: str):
    """Istruzione aggiuntiva valida solo per il job in corso: la si cancella comunque alla
    fine, così non resta applicata (e invisibile) alle esecuzioni successive."""
    set_extra(lesson_dir, phase, text)
    try:
        yield
    finally:
        set_extra(lesson_dir, phase, "")


def extra_scope(lesson_dir: str, phase: str, payload: dict):
    """one_shot_extra se il job porta un'istruzione aggiuntiva, altrimenti niente."""
    text = str(payload.get("extra_prompt") or "").strip()
    return one_shot_extra(lesson_dir, phase, text) if text else nullcontext()


def clear_extras(lesson_dir: str) -> None:
    for phase in ("outline", "rewrite", "review"):
        set_extra(lesson_dir, phase, "")


def append_extra(lesson_dir: str, phase: str, prompt: str) -> str:
    instruction = extra_for(lesson_dir, phase)
    return prompt + ("\n\nIstruzioni per questa esecuzione:\n" + instruction if instruction else "")


_LESSON_COMMENT_FRAMES = {
    "outline": (
        "NOTE DELLO STUDENTE SULLA LEZIONE. Usa solo le note che riguardano la struttura: divisione in parti, "
        "ripetizioni, sovrapposizioni tra registrazioni, parti da separare o unire. Ignora le note su stile, contenuto o "
        "singoli allegati. Le regole di copertura dei segmenti restano valide: un pezzo ripetuto va comunque assegnato, "
        "raggruppalo nella stessa unità."
    ),
    "rewrite": (
        "NOTE DELLO STUDENTE SULLA LEZIONE. Applica le note su contenuto, stile, correzioni e terminologia che "
        "riguardano questa unità; ignora quelle che riguardano solo la struttura della scaletta o altre parti della "
        "lezione. Se una nota dice che un pezzo è ripetuto o sovrapposto, scrivilo una volta sola. Non citare mai le note "
        "né lo studente nel testo."
    ),
    "review": (
        "NOTE DELLO STUDENTE SULLA LEZIONE. Tienine conto per errori, correzioni e terminologia segnalati; "
        "ignora le note su struttura e stile."
    ),
}


def lesson_comment_block(lesson_dir: str, phase: str) -> str:
    if phase not in _LESSON_COMMENT_FRAMES:
        raise ValueError(f"Fase non valida per il commento: {phase}")
    from rt.core.lesson_paths import lesson_path
    from rt.core.state import read_info_yaml
    from rt.storage import fs
    info_file = lesson_path(lesson_dir, "info.yaml")
    if not fs.isfile(info_file):
        return ""
    try:
        info = read_info_yaml(info_file)
    except Exception:
        return ""
    comment = str(info.get("commento_ia") or "").strip()
    if not comment:
        return ""
    return f"{_LESSON_COMMENT_FRAMES[phase]}\n\nIl testo seguente è scritto dallo studente:\n«{comment}»"
