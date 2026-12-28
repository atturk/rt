"""Domande personalizzate dal registro, strutture astratte e varianti verificate."""

import logging
import random
import time
from datetime import datetime
from typing import Callable, List, Optional
from pydantic import BaseModel, Field, field_validator

from rt.core.encoding import repair_llm_text
from rt.core.models import (RecallQuestion, RecallQuestionStatus, RecallQuestionType, RecallSpecialGenerationResult,
                            RecallTemplate, GeneratedVariant, GeneratedTextVariant, RecallTextGenerationResult,
                            RecallEvaluation, VariantCheck)
from rt.llm.client import LLMClient
from rt.services.prompt_settings import effective_system
from rt.services.custom_question_types import find_type, active_types, type_key, question_key

_LOG = logging.getLogger(__name__)
MAX_VARIANTS_PER_CALL = 5
DEFAULT_VARIANT_BATCH = 3
MAX_SPECIAL_UNITS_PER_CALL = 8


def _first_variants(items):
    """Un lotto troppo lungo non fa fallire il job: si tengono le prime varianti."""
    return items[:MAX_VARIANTS_PER_CALL] if isinstance(items, list) else items


class TextVariantBatch(BaseModel):
    items: list[GeneratedTextVariant] = Field(default_factory=list)
    _cap = field_validator("items", mode="before")(_first_variants)


class VariantBatch(BaseModel):
    items: list[GeneratedVariant] = Field(default_factory=list)
    _cap = field_validator("items", mode="before")(_first_variants)


def _definition(qtype, lesson_dir=None):
    identifier = type_key(qtype)
    definition = find_type(identifier)
    if definition is None or lesson_dir is not None and identifier not in {t.id for t in active_types(lesson_dir=lesson_dir)}:
        raise ValueError("Tipo personalizzato non disponibile nella materia")
    return definition


def _system(qtype) -> str:
    return system_for(_definition(qtype))


def system_for(definition) -> str:
    from rt.llm import prompts
    is_text = definition.correzione == "testo"
    output = prompts._TEXT_OUTPUT if is_text else prompts._SPECIAL_OUTPUT
    rules = [prompts.CUSTOM_TYPE_RULES]
    if not getattr(definition, "anche_adatti", False):
        rules.append(prompts.CUSTOM_TYPE_RULES_STRICT)
    rules.append(prompts.CUSTOM_TYPE_RULES_TEXT if is_text else prompts.CUSTOM_TYPE_RULES_SOLUTION)
    return (definition.chiedi + "\n\n" + "\n".join(rules) + "\n\n" + output +
            "\nLa risposta dello studente è sempre testuale; non richiedere file o risposte interattive.\n"
            + prompts.LATEX_WRITING_RULE)


def groups(lesson_dir: str, qtype: RecallQuestionType, sections=None, labels=None) -> List[list]:
    """Gruppi di sezioni da mandare al recaller per il tipo speciale, nell'ordine della lezione."""
    from rt.services import section_labels
    sections = section_labels.sections(lesson_dir) if sections is None else sections
    labels = section_labels.labels(lesson_dir, sections=sections) if labels is None else labels
    definition = _definition(qtype, lesson_dir)
    kind = definition.id
    out: List[list] = []
    previous_positive = False
    for section in sections:
        value = (labels.get(section["id"]) or {}).get(kind)
        positive = value == "presente"
        if not positive:
            previous_positive = False
            continue
        if (definition.continua and previous_positive and out and len(out[-1]) < 2):
            out[-1].append(section)
        else:
            out.append([section])
        previous_positive = True
    return out


def group_key(qtype: RecallQuestionType, group: list) -> str:
    return type_key(qtype) + ":sezioni:" + ",".join(s["id"] for s in group)


def _policy(qtype: RecallQuestionType, mock: bool) -> dict:
    from rt.core.config import load_config
    from rt.services.recall_context import POLICY_VERSION
    from rt.services.section_labels import LABEL_VERSION
    cfg = load_config()
    from rt.pipeline.recall import load_fewshot_examples
    examples = load_fewshot_examples(qtype, cfg.telegram.state_dir)
    routing = cfg.jobs.get("recall") or cfg.llm.get("recall") or cfg.jobs.get("default") or cfg.llm.get("default")
    return {"version": POLICY_VERSION, "labels": LABEL_VERSION, "style": type_key(qtype), "system": _system(qtype),
            "definition": _definition(qtype).model_dump(mode="json"), "fewshot": examples, "routing": routing.model_dump(mode="json") if routing else None, "mock": mock}


def _digest(lesson_dir: str, group: list, policy: dict) -> str:
    from rt.services.recall_context import digest, lesson_context
    return digest({"sections": [(s["id"], s["title"], [(u.unit_id, u.title, u.content) for u in s["units"]])
                                for s in group],
                   "context": lesson_context(lesson_dir), "policy": policy})


def _mock(force_mock: bool) -> bool:
    from rt.core.config import load_config
    return bool(force_mock or load_config().mock_llm)


def available(lesson_dir: str, qtype: RecallQuestionType, *, force_mock: bool = False) -> bool:
    """Senza LLM: c'è un gruppo ancora da valutare, oppure un tipo da cui creare varianti."""
    from rt.pipeline.recall import load_recall_bank
    from rt.services import section_labels
    definition = find_type(type_key(qtype))
    if definition is None or definition.id not in {t.id for t in active_types(lesson_dir=lesson_dir)}:
        return False
    bank = load_recall_bank(lesson_dir)
    if definition.varianti != "no" and any(t.custom_type == definition.id for t in bank.templates):
        return True
    if section_labels.mode(force_mock) == "disabled":
        return False
    policy = _policy(qtype, _mock(force_mock))
    from rt.services import recall_rules
    from rt.core.config import load_config
    from rt.services.recall_context import lesson_context
    if load_config().recall.votes_enabled:
        subject = lesson_context(lesson_dir).get('materia', '')
        rules = recall_rules.load().get(type_key(qtype), {}).get(subject, {}).get('rules', [])
        if rules:
            policy['rules'] = rules
    sections = section_labels.sections(lesson_dir)
    current = section_labels.labels(lesson_dir, sections=sections)
    for group in groups(lesson_dir, qtype, sections=sections, labels=current):
        row = bank.generation_attempts.get(group_key(qtype, group), {})
        if not row.get("exhausted") or row.get("fingerprint") != _digest(lesson_dir, group, policy):
            return True
    # Sezioni non ancora classificate: la prossima generazione le valuta.
    return any(s["id"] not in current for s in sections)


def _mock_items(qtype: RecallQuestionType, group: list, existing: int, *, definition=None) -> dict:
    units = [u.unit_id for s in group for u in s["units"]]
    n = existing + 1
    definition = definition or _definition(qtype)
    what = definition.nome
    result = {"items": [{
        "question_text": f"{what} mock n. {n} per l'unità {', '.join(s['id'] for s in group)}: qual è il ragionamento? Interpreta i dati e motiva. {' '.join(u.title for sec in group for u in sec['units'])}",
        "pregenerated_material": "Passaggi attesi: 1) lettura dei dati; 2) ragionamento; 3) conclusione.",
        "unit_ids": units,
        "tipo": {"scenario": f"{what} mock", "variabili": [{"nome": "valore", "valore": "1", "intervallo": "1-9"}],
                 "obiettivo": "Verificare il ragionamento", "procedimento": "Leggere i dati, ragionare, concludere.",
                 "esplicito": True}}]}
    if definition.correzione == "testo":
        result['items'][0].pop('pregenerated_material')
    return result


def _persist(lesson_dir: str, pairs: list, key: Optional[str], attempt: Optional[dict]) -> List[RecallQuestion]:
    """Salva domande e tipi (pairs: [(RecallQuestion, RecallTemplate | None)]) in un'unica
    scrittura del bank; i tipi nuovi ricevono l'ID qui e le domande vi puntano."""
    from rt.pipeline.recall import (
        _next_id, _repair_question_texts, load_recall_bank, recall_bank_lock, repair_duplicate_ids, save_recall_bank,
    )
    persisted = []
    with recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        repair_duplicate_ids(bank)
        known = {(question_key(q), q.question_text.strip().casefold()) for q in bank.questions}
        for question, template in pairs:
            _repair_question_texts(question)
            text_key = (question_key(question), question.question_text.strip().casefold())
            if text_key in known:
                continue
            known.add(text_key)
            if template is not None and template.id == "temporary":
                number = max([bank.last_template_number] + [int(t.id.split("_")[1]) for t in bank.templates
                                                             if t.id.startswith("template_")]) + 1
                bank.last_template_number = number
                template.id = f"template_{number:06d}"
                bank.templates.append(template)
                question.template_id = template.id
            elif question.template_id:
                stored = next((t for t in bank.templates if t.id == question.template_id), None)
                if stored is not None:
                    stored.variants += 1
                    question.variant = stored.variants
            question.id = _next_id(bank)
            bank.questions.append(question)
            persisted.append(question)
        if key is not None and attempt is not None:
            attempt["question_ids"] = [q.id for q in persisted]
            if not persisted:
                attempt["exhausted"] = True
                attempt["outcome"] = "empty"
            bank.generation_attempts[key] = attempt
        save_recall_bank(bank, lesson_dir)
    return persisted


def _chunk_sections_by_units(sections: list, max_units: int = MAX_SPECIAL_UNITS_PER_CALL) -> List[list]:
    """Unisce tutte le sezioni filtrate, dividendole in gruppi consecutivi se superano max_units sottounità."""
    total = sum(len(s["units"]) for s in sections)
    if total == 0:
        return []
    if total <= max_units:
        return [sections]
    chunks: List[list] = []
    current: list = []
    count = 0
    for section in sections:
        units = list(section["units"])
        idx = 0
        while idx < len(units):
            part = units[idx:idx + (max_units - count)]
            current.append({**section, "units": part})
            count += len(part)
            idx += len(part)
            if count >= max_units:
                chunks.append(current)
                current = []
                count = 0
    if current:
        chunks.append(current)
    return chunks


def _originals(lesson_dir, qtype, count, mock, regenerate, shuffle, report,
               unit_ids: Optional[List[str]] = None, instructions: Optional[str] = None,
               selection: Optional[str] = None, summary=None, separate_sections: bool = False,
               whole_set: bool = False) -> List[RecallQuestion]:
    from rt.llm import prompts
    from rt.llm.cancel import raise_if_cancelled
    from rt.pipeline.recall import _compute_units_fingerprint, load_recall_bank
    from rt.pipeline.unit_failures import UnitFailureTracker, is_unit_failure
    from rt.services.recall_context import POLICY_VERSION, lesson_context
    definition = _definition(qtype, lesson_dir)
    label = definition.nome
    chosen_ids: set[str] = set()
    if unit_ids is not None:
        wanted_uids = set(unit_ids)
        from rt.services import section_labels
        from rt.pipeline.ledger import load_resolved_draft
        all_secs = section_labels.sections(lesson_dir, list(load_resolved_draft(lesson_dir).units))
        filtered = [{**s, "units": [u for u in s["units"] if u.unit_id in wanted_uids]}
                    for s in all_secs if any(u.unit_id in wanted_uids for u in s["units"])]
        if not filtered:
            draft = load_resolved_draft(lesson_dir)
            matched_units = [u for u in draft.units if u.unit_id in wanted_uids]
            filtered = [{"id": u.unit_id, "title": u.title, "units": [u]} for u in matched_units]
        chosen_ids = {s["id"] for s in filtered}
        # Unità scelte dall'utente: insieme al modello. Consigliato: una sezione per chiamata.
        base_todo = [[s] for s in filtered] if separate_sections else _chunk_sections_by_units(filtered, MAX_SPECIAL_UNITS_PER_CALL)
        if definition.continua and filtered:
            sec_index = {s["id"]: i for i, s in enumerate(all_secs)}
            todo = []
            for grp in base_todo:
                chosen_map = {s["id"]: s for s in grp}
                ctx_ids = set()
                for s in grp:
                    idx = sec_index.get(s["id"])
                    if idx is None:
                        continue
                    for nb_idx in (idx - 1, idx + 1):
                        if 0 <= nb_idx < len(all_secs):
                            nb = all_secs[nb_idx]
                            if nb["id"] not in chosen_ids:
                                ctx_ids.add(nb["id"])
                expanded = [chosen_map[sec["id"]] if sec["id"] in chosen_map else sec
                            for sec in all_secs if sec["id"] in chosen_map or sec["id"] in ctx_ids]
                todo.append(expanded or grp)
        else:
            todo = base_todo
    else:
        todo = groups(lesson_dir, qtype)
    if shuffle:
        random.shuffle(todo)
    policy = _policy(qtype, mock)
    from rt.services import recall_rules
    rules = recall_rules.prepare(type_key(qtype), lesson_dir, mock=mock)
    if rules:
        policy['rules'] = rules
    context = lesson_context(lesson_dir)
    prompt_prefix = recall_rules.block(rules) + prompts.context_block(context)
    client = LLMClient(force_mock=mock)
    failures = UnitFailureTracker()
    deferred_calls = []
    results, last_error, succeeded = [], None, False
    report(0, len(todo), f"{label}: {len(todo)} {'unità' if len(todo) != 1 else 'unità'} riconosciute dal classificatore")
    active = todo
    round_index = 0
    next_groups = []
    for round_index in range(3):
        next_groups = []
        for position, group in enumerate(active):
            raise_if_cancelled()
            bank = load_recall_bank(lesson_dir)
            key = group_key(qtype, group)
            fingerprint = _digest(lesson_dir, group, policy)
            old = bank.generation_attempts.get(key, {})
            ids = [s["id"] for s in group]
            head = f"{label} · unità {', '.join(ids)}"
            where = {"unit_id": ", ".join(ids), "unit_title": group[0]["title"] if len(group) == 1 else None}
            if round_index == 0 and not regenerate and old.get("fingerprint") == fingerprint:
                report(position + 1, len(todo), f"{head}: già valutata", **where)
                continue
            all_units = [u.unit_id for s in group for u in s["units"]]
            existing = [t for t in bank.templates if t.custom_type == definition.id and set(t.section_ids) & set(ids)]
            started = time.monotonic()
            report(position, len(todo), f"{head}: chiedo {label.lower()} al recaller", **where)
            try:
                response_model = RecallTextGenerationResult if definition.correzione == "testo" else RecallSpecialGenerationResult
                if mock:
                    generated = response_model.model_validate(_mock_items(qtype, group, len(existing))).items
                else:
                    sec_labels = ({s["id"]: ("selezionata" if s["id"] in chosen_ids else "contesto") for s in group}
                                  if unit_ids is not None else {s["id"]: "presente" for s in group})
                    prompt = prompts.build_recall_special_user_prompt(
                        label, group, [t.tipo.model_dump() for t in existing], context,
                        instructions=instructions, selection=selection, text_correction=definition.correzione == "testo",
                        labels=sec_labels,
                        include_context=False)
                    from rt.pipeline.recall import load_fewshot_examples, previous_questions_on_units
                    prompt += prompts.recall_previous_block(previous_questions_on_units(bank, all_units))
                    from rt.core.config import load_config
                    examples = load_fewshot_examples(qtype, load_config().telegram.state_dir,
                        subject=context.get('materia', ''), unit_text=' '.join(u.content for sec in group for u in sec['units'])) if load_config().recall.votes_enabled else []
                    prompt = prompts.recall_fewshot_block(examples) + prompt
                    generated = client.call_structured(prompt=prompt, prompt_prefix=prompt_prefix,
                                                       system_prompt=_system(qtype), response_model=response_model,
                                                       job_name="recall", unit_id=", ".join(all_units),
                                                       lesson_dir=lesson_dir).items
            except Exception as exc:
                from rt.llm.errors import DeferredCall, DeferredPhase
                if isinstance(exc, (DeferredCall, DeferredPhase)):
                    deferred_calls.append(exc)
                    continue
                if not is_unit_failure(exc):
                    raise
                failures.failed(", ".join(ids), type_key(qtype), exc)
                report(position + 1, len(todo), f"{head}: non riuscita ({type(exc).__name__}), si riprova alla prossima generazione",
                       failed=len(failures.failures), **where)
                last_error = exc
                if failures.too_many():
                    break
                continue
            failures.succeeded()
            succeeded = True
            pairs = []
            for item in generated:
                item_units = [u for u in item.unit_ids if u in all_units] or all_units
                if whole_set and unit_ids is not None:
                    # Sessione di studio: le unità vicine sono solo contesto, la domanda deve stare nell'insieme.
                    inside = set(unit_ids)
                    if item.unit_ids and not inside.intersection(item.unit_ids):
                        continue
                    item_units = [u for u in item_units if u in inside] or [u for u in all_units if u in inside]
                    if not item_units:
                        continue
                template = RecallTemplate(id="temporary", kind=RecallQuestionType.PERSONALIZZATA, custom_type=definition.id, section_ids=ids, unit_ids=item_units,
                                          tipo=item.tipo, fingerprint=fingerprint)
                question = RecallQuestion(id="temporary", type=RecallQuestionType.PERSONALIZZATA, custom_type=definition.id, unit_ids=item_units, question_text=item.question_text,
                                          pregenerated_material=None if definition.correzione == "testo" else item.pregenerated_material,
                                          content_fingerprint=_compute_units_fingerprint(lesson_dir, item_units),
                                          generation_version=POLICY_VERSION, generation_fingerprint=fingerprint, variant=0)
                from rt.pipeline.recall_checks import question_issue
                previous = [q for q in bank.questions if set(q.unit_ids) & set(item_units)]
                previous.extend(q for q, _ in pairs if set(q.unit_ids) & set(item_units))
                unit_text = ' '.join(u.title + ' ' + u.content for sec in group for u in sec['units'])
                if question_issue(question, unit_text, previous):
                    if summary is not None:
                        summary['local_discarded'] = summary.get('local_discarded', 0) + 1
                    continue
                pairs.append((question, template))
            try:
                kept = recall_rules.filter_group([q for q, _ in pairs], rules, mock=mock, summary=summary, lesson_dir=lesson_dir)
            except Exception as filter_exc:
                from rt.llm.errors import DeferredCall, DeferredPhase
                if isinstance(filter_exc, (DeferredCall, DeferredPhase)):
                    deferred_calls.append(filter_exc)
                    continue
                raise
            kept_ids = {id(q) for q in kept}
            pairs = [(q, t) for q, t in pairs if id(q) in kept_ids]
            attempt = {"fingerprint": fingerprint, "exhausted": not pairs, "outcome": "questions" if pairs else "empty",
                       "generated_at": datetime.now().isoformat(), "question_ids": []}
            saved = _persist(lesson_dir, pairs, key, attempt)
            results.extend(saved)
            if saved:
                next_groups.append(group)
            report(position + 1, len(todo), f"{head}: " + (f"{len(saved)} {'domanda nuova' if len(saved) == 1 else 'domande nuove'}"
                   if saved else "nessuna domanda nuova") + f" ({time.monotonic() - started:.0f}s)", **where)
            if count is not None and len(results) >= count:
                break
        if deferred_calls:
            from rt.llm.deferred import raise_deferred_phase
            raise_deferred_phase(deferred_calls, phase="recall")
        if count is None or len(results) >= count or not next_groups or failures.too_many():
            break
        active = next_groups
    if last_error is not None and not succeeded:
        raise last_error
    if summary is not None:
        summary['_originals_max'] = round_index == 2 and bool(next_groups)
    return results


def generate_variants(lesson_dir: str, template_id: str, count: int, *, force_mock=False,
                      summary=None) -> List[RecallQuestion]:
    """Un lotto per tipo, verifica indipendente per traccia e nessun nuovo tentativo."""
    from rt.llm import prompts
    from rt.llm.cancel import raise_if_cancelled
    from rt.pipeline.recall import _compute_units_fingerprint, load_recall_bank, load_fewshot_examples
    from rt.services.recall_context import POLICY_VERSION
    mock = _mock(force_mock)
    bank = load_recall_bank(lesson_dir)
    template = next((t for t in bank.templates if t.id == template_id), None)
    if template is None:
        raise KeyError(template_id)
    previous = [q.question_text for q in bank.questions if q.template_id == template.id]
    tipo = template.tipo.model_dump()
    definition = _definition(template.custom_type, lesson_dir)
    if definition.varianti == "no" or count <= 0:
        return []
    text_correction = definition.correzione == "testo"
    model = TextVariantBatch if text_correction else VariantBatch
    system = prompts.RECALL_TEXT_VARIANT_SYSTEM_PROMPT if text_correction else prompts.RECALL_VARIANT_SYSTEM_PROMPT
    from rt.services import recall_rules
    from rt.core.config import load_config
    from rt.services.recall_context import lesson_context
    rules = recall_rules.prepare(template.custom_type, lesson_dir, mock=mock)
    count = min(count, MAX_VARIANTS_PER_CALL)
    client = LLMClient(force_mock=mock)
    raise_if_cancelled()
    if mock:
        items = []
        for n in range(template.variants + 1, template.variants + count + 1):
            data = {'question_text': f"Variante mock n. {n} di {template.id}: qual è il risultato nello scenario {template.tipo.scenario}?"}
            if not text_correction:
                data['pregenerated_material'] = 'Risultato mock: ' + template.tipo.procedimento
            items.append(data)
        candidates = model.model_validate({'items': items}).items
    else:
        examples = load_fewshot_examples(template.custom_type, subject=lesson_context(lesson_dir).get('materia', ''),
            unit_text=template.tipo.scenario) if load_config().recall.votes_enabled else []
        prompt = recall_rules.block(rules) + prompts.recall_fewshot_block(examples) + prompts.build_recall_variant_user_prompt(
            definition.nome, tipo, previous, text_correction=text_correction, batch_size=count)
        candidates = client.call_structured(prompt=prompt,
            system_prompt=definition.chiedi + "\n\n" + prompts.CUSTOM_TYPE_RULES + "\n\n" + system + "\nLa risposta dello studente è testuale.",
            response_model=model, job_name="recall", unit_id=", ".join(template.unit_ids), lesson_dir=lesson_dir).items[:count]
    candidates = recall_rules.filter_group(candidates, rules, mock=mock, summary=summary, lesson_dir=lesson_dir)
    saved = []
    for candidate in candidates:
        raise_if_cancelled()
        from rt.pipeline.recall_checks import variant_issue
        previous = [q for q in load_recall_bank(lesson_dir).questions if q.template_id == template.id]
        if variant_issue(candidate, tipo, previous):
            if summary is not None:
                summary['local_discarded'] = summary.get('local_discarded', 0) + 1
            continue
        if not mock:
            check = client.call_structured(
                prompt=prompts.build_recall_variant_check_user_prompt(tipo, candidate.question_text,
                    None if text_correction else candidate.pregenerated_material),
                system_prompt=prompts.RECALL_TEXT_VARIANT_CHECK_SYSTEM_PROMPT if text_correction else prompts.RECALL_VARIANT_CHECK_SYSTEM_PROMPT,
                response_model=VariantCheck, job_name="recall", unit_id=", ".join(template.unit_ids), lesson_dir=lesson_dir)
            if not check.coerente:
                if summary is not None:
                    summary['verification_discarded'] = summary.get('verification_discarded', 0) + 1
                _LOG.info("Variante di %s scartata: %s", template.id, check.problemi)
                continue
        question = RecallQuestion(id="temporary", type=template.kind, custom_type=template.custom_type,
            unit_ids=template.unit_ids, question_text=candidate.question_text,
            pregenerated_material=None if text_correction else candidate.pregenerated_material,
            content_fingerprint=_compute_units_fingerprint(lesson_dir, template.unit_ids),
            generation_version=POLICY_VERSION, template_id=template.id)
        saved.extend(_persist(lesson_dir, [(question, None)], None, None))
    return saved


def generate_variant(lesson_dir: str, template_id: str, *, force_mock=False) -> Optional[RecallQuestion]:
    saved = generate_variants(lesson_dir, template_id, 1, force_mock=force_mock)
    return saved[0] if saved else None


def _eligible_dopo_template(bank, template_id: str) -> bool:
    """In modalità 'dopo': ha almeno una risposta ANSWERED e nessuna domanda ancora aperta."""
    qs = [q for q in bank.questions if q.template_id == template_id]
    return (
        any(q.status == RecallQuestionStatus.ANSWERED for q in qs)
        and not any(q.status in (RecallQuestionStatus.PENDING, RecallQuestionStatus.ASKED) for q in qs)
    )


def generate_template_variants_if_due(
    lesson_dir: str,
    template_id: str,
    *,
    force_mock: bool = False,
    summary=None,
) -> List[RecallQuestion]:
    """Genera varianti in background per un template 'dopo' quando non restano domande aperte."""
    from rt.pipeline.recall import load_recall_bank
    bank = load_recall_bank(lesson_dir)
    template = next((t for t in bank.templates if t.id == template_id), None)
    if template is None:
        return []
    definition = find_type(template.custom_type)
    if definition is None or definition.varianti != "dopo":
        return []
    if not _eligible_dopo_template(bank, template_id):
        return []
    return generate_variants(lesson_dir, template_id, definition.varianti_numero, force_mock=force_mock, summary=summary)


def generate_special_batch(
    lesson_dir: str, qtype: RecallQuestionType, count: Optional[int], *, force_mock: bool = False,
    regenerate: bool = False, shuffle: bool = False, progress: Optional[Callable[..., None]] = None,
    unit_ids: Optional[List[str]] = None, instructions: Optional[str] = None,
    selection: Optional[str] = None, summary=None, separate_sections: bool = False, whole_set: bool = False,
) -> List[RecallQuestion]:
    """Classifica le sezioni, genera dai gruppi nuovi e crea eventuali varianti verificate."""
    from rt.llm.cancel import raise_if_cancelled
    from rt.pipeline.recall import load_recall_bank, generation_summary, finish_generation_summary
    generation_summary(summary, count)
    from rt.services import section_labels
    report = progress or (lambda *args, **kwargs: None)
    if count is not None and count <= 0:
        return []
    mock = _mock(force_mock)
    definition = _definition(qtype, lesson_dir)
    label = definition.nome
    if unit_ids is None and section_labels.mode(force_mock) == "disabled":
        report(None, None, f"{label}: classificatore spento, nessuna domanda speciale")
        templates = [t for t in load_recall_bank(lesson_dir).templates if t.custom_type == definition.id]
        if not templates:
            return []
    elif unit_ids is None:
        raise_if_cancelled()
        report(None, None, f"{label}: il classificatore valuta le unità")
        section_labels.refresh(lesson_dir, force_mock=mock)
    results = _originals(lesson_dir, qtype, count, mock, regenerate, shuffle, report,
                         unit_ids=unit_ids, instructions=instructions, selection=selection, summary=summary,
                         separate_sections=separate_sections, whole_set=whole_set) \
        if (unit_ids is not None or section_labels.mode(force_mock) != "disabled") else []
    created_template_ids = {q.template_id for q in results if q.template_id}
    wanted = (count - len(results)) if count is not None else 0
    bank = load_recall_bank(lesson_dir)
    templates = [t for t in bank.templates if t.custom_type == definition.id
                 and (unit_ids is None or t.id in created_template_ids or bool(set(t.unit_ids) & set(unit_ids)))]
    round_index = 0
    found = 0
    if definition.varianti == "subito" and templates:
        if count is None:
            # «Subito»: varianti dei modelli nati in questo giro; i vecchi solo se non ne è nato nessuno.
            for template in [t for t in templates if t.id in created_template_ids] or templates:
                raise_if_cancelled()
                report(None, None, f"{label}: nuove varianti da {template.id}")
                saved = generate_variants(lesson_dir, template.id, definition.varianti_numero, force_mock=mock, summary=summary)
                results.extend(saved)
                found += len(saved)
        elif wanted > 0:
            new_budget = {t.id: definition.varianti_numero for t in templates if t.id in created_template_ids}
            # Ogni passaggio distribuisce a turno i lotti fra i tipi della selezione.
            for round_index in range(3):
                found = 0
                for position, template in enumerate(templates):
                    raise_if_cancelled()
                    remaining = count - len(results)
                    if remaining <= 0:
                        break
                    size = min(MAX_VARIANTS_PER_CALL, max(1, -(-remaining // (len(templates) - position))))
                    if template.id in new_budget:
                        if new_budget[template.id] <= 0:
                            continue
                        size = min(size, new_budget[template.id])
                        new_budget[template.id] -= size
                    report(None, None, f"{label}: nuove varianti da {template.id}")
                    saved = generate_variants(lesson_dir, template.id, size, force_mock=mock, summary=summary)
                    results.extend(saved)
                    found += len(saved)
                if len(results) >= count or not found:
                    break
    elif definition.varianti == "dopo" and templates:
        eligible = [t for t in templates if _eligible_dopo_template(bank, t.id)]
        if count is None:
            for template in eligible:
                raise_if_cancelled()
                report(None, None, f"{label}: nuove varianti da {template.id}")
                saved = generate_variants(lesson_dir, template.id, definition.varianti_numero, force_mock=mock, summary=summary)
                results.extend(saved)
                found += len(saved)
        elif wanted > 0:
            for template in eligible:
                raise_if_cancelled()
                remaining = count - len(results)
                if remaining <= 0:
                    break
                size = min(MAX_VARIANTS_PER_CALL, definition.varianti_numero, remaining)
                report(None, None, f"{label}: nuove varianti da {template.id}")
                saved = generate_variants(lesson_dir, template.id, size, force_mock=mock, summary=summary)
                results.extend(saved)
                found += len(saved)
    originals_max = bool(summary and summary.pop('_originals_max', False))
    finish_generation_summary(summary, count, results,
        2 if originals_max else round_index, bool(found) or originals_max)
    return results


def evaluate(lesson_dir: str, question, answer_text: str, *, force_mock: bool = False, is_followup: bool = False) -> RecallEvaluation:
    """Valutazione del ragionamento per tipi personalizzati, con punteggi strutturati e approfondimento."""
    from rt.llm import prompts
    from rt.pipeline.recall import (
        followup_dont_know_evaluation, format_followup_scores, load_recall_bank,
    )
    from rt.pipeline.recall_checks import checked_evaluation

    dont_know = answer_text.strip() == "[Non lo so]"
    bank = load_recall_bank(lesson_dir)
    definition = find_type(question.custom_type)
    is_text = (definition and definition.correzione == "testo") or (definition is None and not question.pregenerated_material)

    if is_followup:
        target_answer = next((a for a in reversed(bank.answers) if a.question_id == question.id), None)
        if dont_know:
            return followup_dont_know_evaluation(target_answer)
        if _mock(force_mock):
            return RecallEvaluation(
                "[MOCK] Ottimo approfondimento, il ragionamento ora è completo.",
                outcome="corretta",
                correttezza=95,
                completezza=90,
                attinenza=None,
                domanda_followup=None,
            )
        ans_1 = target_answer.answer_text if target_answer else ""
        eval_1_comment = target_answer.evaluation if target_answer else ""
        c1 = target_answer.correttezza if target_answer else 70
        comp1 = target_answer.completezza if target_answer else 70
        att1 = target_answer.attinenza if target_answer else None
        eval_1_scores = format_followup_scores(c1, comp1, att1)
        followup_q = (target_answer.domanda_followup or target_answer.followup_question) if target_answer else ""
        parte_mancante = getattr(target_answer, "parte_mancante", None) if target_answer else None

        if is_text:
            from rt.pipeline.ledger import load_resolved_draft
            units = [u for u in load_resolved_draft(lesson_dir).units if u.unit_id in question.unit_ids]
            ref_text = "\n\n".join(f"[{u.unit_id}] {u.title}\n{u.content}" for u in units)
        else:
            template = next((t for t in bank.templates if t.id == question.template_id), None)
            ref_text = question.pregenerated_material or ""
            if template and template.tipo.procedimento:
                ref_text = f"{ref_text}\n\nPROCEDIMENTO DEL TIPO:\n{template.tipo.procedimento}".strip()

        user_prompt = prompts.build_recall_eval_followup_user_prompt(
            question_text=question.question_text,
            reference_text=ref_text,
            answer_1=ans_1,
            eval_1_comment=eval_1_comment,
            eval_1_scores=eval_1_scores,
            followup_question=followup_q,
            answer_2=answer_text,
            dont_know=False,
            parte_mancante=parte_mancante,
        )
        result = checked_evaluation(
            LLMClient(force_mock=False, interactive=True),
            dont_know=False,
            prompt=user_prompt,
            system_prompt=effective_system("recall_eval_followup"),
            response_model=prompts.RecallEvalMirataResult,
            job_name="recall",
            unit_id=", ".join(question.unit_ids),
            lesson_dir=lesson_dir,
        )
        outcome = result.outcome or ("corretta" if result.correttezza >= 80 and result.completezza >= 75 else "parziale")
        return RecallEvaluation(
            repair_llm_text(result.commento),
            outcome,
            correttezza=result.correttezza,
            completezza=result.completezza,
            attinenza=result.attinenza,
            domanda_followup=None,
        )

    if _mock(force_mock):
        if dont_know:
            return RecallEvaluation(
                "[MOCK] Ragionamento atteso spiegato passo per passo.",
                outcome="sbagliata",
                correttezza=0,
                completezza=0,
                attinenza=None,
                domanda_followup=None,
            )
        return RecallEvaluation(
            "[MOCK] Conclusione corretta, manca un passaggio del ragionamento.",
            outcome="parziale",
            correttezza=70,
            completezza=60,
            attinenza=None,
            domanda_followup="Partendo da ciò che hai impostato, come prosegui al passaggio successivo?",
            parte_mancante="[MOCK] Manca il passaggio intermedio del ragionamento.",
        )

    if is_text:
        from rt.pipeline.ledger import load_resolved_draft
        units = [u for u in load_resolved_draft(lesson_dir).units if u.unit_id in question.unit_ids]
        prompt = prompts.build_recall_eval_text_user_prompt(question.question_text, units, answer_text, dont_know=dont_know)
        system = prompts.RECALL_EVAL_TEXT_SYSTEM_PROMPT
    else:
        template = next((t for t in bank.templates if t.id == question.template_id), None)
        prompt = prompts.build_recall_eval_ragionamento_user_prompt(
            question.question_text, question.pregenerated_material or "",
            template.tipo.procedimento if template else "", answer_text, dont_know=dont_know)
        system = prompts.RECALL_EVAL_RAGIONAMENTO_SYSTEM_PROMPT
    result = checked_evaluation(
        LLMClient(force_mock=False, interactive=True), dont_know=dont_know,
        prompt=prompt,
        system_prompt=system,
        response_model=prompts.RecallEvalMirataResult, job_name="recall", unit_id=", ".join(question.unit_ids),
        lesson_dir=lesson_dir)
    if dont_know:
        result.correttezza = 0
        result.completezza = 0
        result.attinenza = None
        result.domanda_followup = None
        result.parte_mancante = None
        outcome = "sbagliata"
    else:
        outcome = result.outcome or ("corretta" if result.correttezza >= 80 and result.completezza >= 75 else ("sbagliata" if result.correttezza < 40 else "parziale"))
        if outcome == "sbagliata" or (result.correttezza >= 95 and result.completezza >= 95):
            result.domanda_followup = None
            result.parte_mancante = None
        elif not result.domanda_followup:
            result.parte_mancante = None
    return RecallEvaluation(
        repair_llm_text(result.commento),
        outcome,
        correttezza=result.correttezza,
        completezza=result.completezza,
        attinenza=result.attinenza,
        domanda_followup=repair_llm_text(result.domanda_followup) if result.domanda_followup else None,
        parte_mancante=repair_llm_text(result.parte_mancante) if result.parte_mancante else None,
    )
