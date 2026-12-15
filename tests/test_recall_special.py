"""Casi clinici ed esercizi: etichette nascoste delle unità (macro-sezioni), recaller speciale,
tipi rigenerabili in varianti verificate, tipo "mista" e ripasso di una sola unità."""
import json
import os
from unittest.mock import patch

import pytest

from rt.core.config import JevConfig, RTConfig, RecallConfig, CustomQuestionType
from rt.core.models import (GeneratedTextVariant, RecallTextGenerationResult, RecallQuestionStatus, RecallQuestionType,
                            VariantCheck)
from rt.llm.jev_client import JevChoiceAnswer, JevResponse
from rt.llm.prompts import RecallEvalMirataResult
from rt.pipeline import recall, recall_special
from rt.services import recall_service, section_labels
from tests.test_jev_prefilter import setup_mock_lesson

from rt.services import custom_question_types as registry
from tests.test_custom_question_types import definition
CASO, ESERCIZIO = 'ragionamento-clinico', 'problema-calcolo'
ACTIVE = RTConfig(jev=JevConfig(relevance_mode='shadow', relevance_model='typesafe/jev-1.13'),
    recall=RecallConfig(custom_types=[
        CustomQuestionType(**definition(id=CASO, nome='Paziente', materie=['Medicina'], correzione='testo', varianti='subito', varianti_numero=3)),
        CustomQuestionType(**definition(id=ESERCIZIO, nome='Esercizio', materie=['Medicina'], correzione='soluzione', continua=True, varianti='subito', varianti_numero=3))]))


@pytest.fixture(autouse=True)
def custom_registry(monkeypatch):
    monkeypatch.setattr(registry, 'load_config', lambda: ACTIVE)
    monkeypatch.setattr(section_labels, 'load_config', lambda: ACTIVE)


UNITS = [
    ('1.1', 'Equilibrio acido-base', 'Il pH del sangue dipende dal rapporto tra bicarbonato e anidride carbonica.'),
    ('1.2', 'Pazienti in pronto soccorso', 'Arriva un paziente con pH 7,25 e pCO2 60: acidosi respiratoria. '
                                          'Un secondo paziente ha pH 7,50 e HCO3 35.'),
    ('2.1', 'Calcolo del gap anionico', 'Svolgiamo un esercizio: Na 140, Cl 100, HCO3 24, gap = 16.'),
    ('2.2', 'Verifica del risultato', 'Concludiamo l\'esercizio confrontando il gap con i valori normali.'),
    ('3.1', 'Organizzazione', 'Il ricevimento è il martedì.'),
]


def lesson(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=len(UNITS))
    with open(os.path.join(path, 'draft.json'), encoding='utf-8') as f:
        draft = json.load(f)
    for unit, (uid, title, content) in zip(draft['units'], UNITS):
        unit.update(unit_id=uid, title=title, content=content)
    with open(os.path.join(path, 'draft.json'), 'w', encoding='utf-8') as f:
        json.dump(draft, f)
    outline = {'schema_version': '1.0', 'macro_sections': [
        {'id': sid, 'title': title, 'units': [
            {'id': u[0], 'title': u[1], 'start_segment_id': 'seg_000001', 'end_segment_id': 'seg_000001'}
            for u in UNITS if u[0].startswith(sid + '.')]}
        for sid, title in (('1', 'Acido-base'), ('2', 'Gap anionico'), ('3', 'Avvisi'))]}
    with open(os.path.join(path, '_state', 'outline.json'), 'w', encoding='utf-8') as f:
        json.dump(outline, f)
    from pathlib import Path
    Path(path, "info.yaml").write_text("materia: Medicina\n")
    return path


def jev(esercizio, caso):
    probabilities = {ESERCIZIO: .8 if esercizio == 'presente' else .05,
                     CASO: .8 if caso == 'presente' else .05,
                     'nessuno': .8 if esercizio == caso == 'nessuno' else .05}
    return JevResponse(model='typesafe/jev-1.13', answers={
        'tipo': JevChoiceAnswer(choice=max(probabilities, key=probabilities.get), probabilities=probabilities, confidence=.9)})


def test_sections_follow_the_outline_and_mock_labels_use_keywords(tmp_path):
    path = lesson(tmp_path)
    sections = section_labels.sections(path)
    assert [(s['id'], [u.unit_id for u in s['units']]) for s in sections] == [
        ('1', ['1.1', '1.2']), ('2', ['2.1', '2.2']), ('3', ['3.1'])]
    section_labels.refresh(path, force_mock=True)
    assert section_labels.labels(path) == {
        '1': {ESERCIZIO: 'nessuno', CASO: 'presente'},
        '2': {ESERCIZIO: 'presente', CASO: 'nessuno'},
        '3': {ESERCIZIO: 'nessuno', CASO: 'nessuno'}}


def test_classifier_reads_whole_sections_once_and_keeps_user_corrections(tmp_path):
    path = lesson(tmp_path)
    def _jev_side_effect(**kwargs):
        state = kwargs.get('state', '')
        if '[1.1]' in state:
            return jev('nessuno', 'presente')
        elif '[2.1]' in state:
            return jev('presente', 'nessuno')
        elif '[3.1]' in state:
            return jev('nessuno', 'nessuno')
        return jev('nessuno', 'nessuno')

    with patch.object(section_labels, 'load_config', return_value=ACTIVE), \
            patch('rt.llm.jev_client.call_jev', side_effect=_jev_side_effect) as call:
        section_labels.refresh(path)
        assert call.call_count == 3  # una chiamata per sezione, una scelta con tutti i tipi
        states = [c.kwargs['state'] for c in call.call_args_list]
        assert any('[1.1]' in s and '[1.2]' in s for s in states)
        assert any('[2.1]' in s and '[2.2]' in s for s in states)
        assert any('[3.1]' in s for s in states)
        assert all(set(c.kwargs['questions']) == {'tipo'} for c in call.call_args_list)
        section_labels.refresh(path)  # testo invariato: nessuna nuova chiamata
        assert call.call_count == 3
        section_labels.set_override(path, '3', CASO, 'presente')
        assert section_labels.labels(path)['3'] == {ESERCIZIO: 'nessuno', CASO: 'presente'}
        assert section_labels.view(path)['sections'][2]['overrides'][CASO] == 'presente'
    with pytest.raises(ValueError):
        section_labels.set_override(path, '3', CASO, 'svolto')


def test_without_classifier_there_are_no_special_questions(tmp_path, monkeypatch):
    path = lesson(tmp_path)
    monkeypatch.setattr(section_labels, 'load_config', lambda: RTConfig(recall=ACTIVE.recall))
    assert section_labels.mode() == 'disabled'
    assert recall.generate_recall_batch(path, CASO, None, []) == []
    assert not recall.generation_available(path, CASO)


def test_exercise_groups_merge_a_continuing_section_and_cases_stay_per_section(tmp_path):
    path = lesson(tmp_path)
    sections = section_labels.sections(path)
    labels = {'1': {ESERCIZIO: 'presente', CASO: 'presente'}, '2': {ESERCIZIO: 'presente', CASO: 'presente'},
              '3': {ESERCIZIO: 'presente', CASO: 'nessuno'}}
    assert [[s['id'] for s in g] for g in recall_special.groups(path, ESERCIZIO, sections, labels)] == [['1', '2'], ['3']]
    assert [[s['id'] for s in g] for g in recall_special.groups(path, CASO, sections, labels)] == [['1'], ['2']]


def test_generation_saves_questions_and_templates_once_per_unchanged_section(tmp_path):
    path = lesson(tmp_path)
    first = recall.generate_recall_batch(path, CASO, None, [], force_mock=True)
    assert len(first) == 1 + recall_special.DEFAULT_VARIANT_BATCH
    assert first[0].unit_ids == ['1.1', '1.2'] and first[0].variant == 0
    assert [q.variant for q in first[1:]] == [1, 2, 3]
    bank = recall.load_recall_bank(path)
    template = bank.templates[0]
    assert template.kind == RecallQuestionType.PERSONALIZZATA and template.custom_type == CASO and template.section_ids == ['1'] and first[0].template_id == template.id
    # Gli originali sono già valutati: una seconda chiamata con varianti aggiunge solo un lotto di 3 varianti.
    second_call = recall.generate_recall_batch(path, CASO, None, [], force_mock=True)
    assert len(second_call) == recall_special.DEFAULT_VARIANT_BATCH
    assert all(q.variant and q.variant > 3 for q in second_call)
    exercise = recall.generate_recall_batch(path, ESERCIZIO, None, [], force_mock=True)
    assert len(exercise) == 1 + recall_special.DEFAULT_VARIANT_BATCH
    assert all(q.unit_ids == ['2.1', '2.2'] for q in exercise)
    assert len(recall.load_recall_bank(path).templates) == 2


def test_real_generation_passes_existing_templates_and_filters_unit_ids(tmp_path):
    path = lesson(tmp_path)
    section_labels.refresh(path, force_mock=True)
    section_labels.set_override(path, '1', CASO, 'presente')
    item = {'question_text': 'Paziente con pH 7,25: quale disturbo?',
            'unit_ids': ['1.2', '9.9'], 'tipo': {'scenario': 'Paziente in PS', 'obiettivo': 'Interpretare EGA',
                                                'procedimento': 'pH, pCO2, HCO3', 'presente': True,
                                                'variabili': [{'nome': 'pH', 'valore': '7,25', 'intervallo': '7,1-7,6'}]}}
    second = dict(item, question_text='Secondo paziente con HCO3 35: quale disturbo?')
    with patch.object(section_labels, 'mode', return_value='active'), \
            patch.object(section_labels, 'refresh'), \
            patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured',
                  return_value=RecallTextGenerationResult.model_validate({'items': [item, second]})) as call:
        with patch.object(recall_special, 'generate_variants', return_value=[]):
            questions = recall.generate_recall_batch(path, CASO, None, [])
            assert call.call_args.kwargs['response_model'] is RecallTextGenerationResult
            assert all(q.pregenerated_material is None for q in questions)
            assert [q.unit_ids for q in questions] == [['1.2'], ['1.2']]  # 9.9 non è nell'unità
            assert 'SUBUNITÀ 1.1' in call.call_args.kwargs['prompt']
            assert 'CONTESTO DISCIPLINARE' not in call.call_args.kwargs['prompt']
            assert 'CONTESTO DISCIPLINARE' in call.call_args.kwargs['prompt_prefix']
            recall.generate_recall_batch(path, CASO, None, [], regenerate=True)
            assert 'GIÀ PRESENTI' in call.call_args.kwargs['prompt'] and 'Paziente in PS' in call.call_args.kwargs['prompt']


def test_variants_are_verified_and_discarded_when_the_solution_does_not_match(tmp_path):
    path = lesson(tmp_path)
    recall.generate_recall_batch(path, CASO, 1, [], force_mock=True)
    template = recall.load_recall_bank(path).templates[0]
    variant = GeneratedTextVariant(question_text='Paziente con pH 7,30 e pCO2 55')
    second = variant.model_copy(update={'question_text': 'Paziente con pH 7,32 e pCO2 52'})
    calls = [recall_special.TextVariantBatch(items=[variant, second]),
             VariantCheck(coerente=False, problemi='pCO2 incoerente'), VariantCheck(coerente=True)]
    summary = {}
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured', side_effect=calls) as call:
        questions = recall_special.generate_variants(path, template.id, 2, summary=summary)
    assert call.call_args_list[0].kwargs['response_model'] is recall_special.TextVariantBatch
    question = questions[0]
    assert question.pregenerated_material is None
    assert 'SOLUZIONE PROPOSTA' not in call.call_args_list[1].kwargs['prompt']
    assert question.question_text.endswith('pCO2 52') and question.variant == 1 and question.template_id == template.id
    assert summary['verification_discarded'] == 1 and call.call_count == 3
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured', side_effect=[recall_special.TextVariantBatch(items=[variant]), VariantCheck(coerente=False)]) as call:
        assert recall_special.generate_variant(path, template.id) is None
    assert call.call_count == 2  # Nessun tentativo aggiuntivo: nuovo giro nel batch.
    assert recall.load_recall_bank(path).templates[0].variants == 1


def test_refill_of_an_exhausted_pool_creates_variants(tmp_path):
    path = lesson(tmp_path)
    recall.generate_recall_batch(path, CASO, 1, [], force_mock=True)
    asked = recall.get_next_pending_question(path, CASO)
    recall.record_recall_answer(path, asked.id, 'risposta')
    assert recall_service.is_low(path, CASO) and recall.generation_available(path, CASO, force_mock=True)
    refill = recall.generate_recall_batch(path, CASO, 4, [], force_mock=True, shuffle=True)
    assert len(refill) == 4 and refill[0].variant == 1 and 'Variante mock' in refill[0].question_text


def test_special_answers_are_evaluated_on_the_reasoning(tmp_path):
    path = lesson(tmp_path)
    question = recall.generate_recall_batch(path, ESERCIZIO, None, [], force_mock=True)[0]
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured',
                  return_value=RecallEvalMirataResult(correttezza=80, completezza=50, commento='Manca la verifica.')) as call:
        eval_res = recall.evaluate_recall_answer(path, question.id, 'gap 16')
    assert str(eval_res) == 'Manca la verifica.'
    assert eval_res.correttezza == 80
    assert eval_res.completezza == 50
    assert eval_res.attinenza is None
    assert 'PROCEDIMENTO DEL TIPO' in call.call_args.kwargs['prompt']


def test_mixed_sessions_rotate_types(tmp_path):
    path = lesson(tmp_path)
    recall_service.generate_pool(path, force_mock=True)
    bank = recall.load_recall_bank(path)
    assert {q.type for q in bank.questions} == set(RecallQuestionType)
    types = []
    for _ in range(6):
        question = recall_service.pick_pending_question(path, 'mista')
        types.append(registry.question_key(question))
        recall.record_recall_answer(path, question.id, 'Risposta', evaluation='Valutazione')
    assert types == ['quiz', 'mirata', 'vasta', CASO, ESERCIZIO, 'quiz']


def test_unit_review_filters_questions(tmp_path):
    path = lesson(tmp_path)
    recall_service.generate_pool(path, force_mock=True)
    unit = []
    while (q := recall_service.pick_pending_question(path, 'mista', unit_id='1.2')) is not None:
        unit.append(q)
        recall.record_recall_answer(path, q.id, 'Risposta', evaluation='Correttezza: 100%\nCompletezza: 100%')
    assert unit and all(q.type != RecallQuestionType.VASTA for q in unit)
    assert all('1.2' in q.unit_ids for q in unit)
    assert any(q.custom_type == CASO for q in unit)  # il caso arriva sull'ultima subunità
    assert recall_service.pick_pending_question(path, 'mista', unit_id='1.1').custom_type != CASO
    assert recall_service.pending_count(path, 'mista', unit_id='1.2') == 0


def test_reset_of_a_special_type_drops_its_templates(tmp_path):
    path = lesson(tmp_path)
    created_caso = recall.generate_recall_batch(path, CASO, None, [], force_mock=True)
    recall.generate_recall_batch(path, ESERCIZIO, None, [], force_mock=True)
    assert recall.purge_recall_by_type(path, CASO) == len(created_caso)
    bank = recall.load_recall_bank(path)
    assert [t.custom_type for t in bank.templates] == [ESERCIZIO]
    assert all(q.status == RecallQuestionStatus.PENDING for q in bank.questions)


@pytest.mark.parametrize('kind', [CASO, ESERCIZIO])
@pytest.mark.parametrize('dont_know', [False, True])
def test_special_outcome_and_clinical_reference_without_historical_solution(tmp_path, kind, dont_know):
    path = lesson(tmp_path)
    question = recall.generate_recall_batch(path, kind, None, [], force_mock=True)[0]
    if kind == CASO:
        assert question.pregenerated_material is None
        bank = recall.load_recall_bank(path)
        bank.questions[0].pregenerated_material = 'SOLUZIONE STORICA DA IGNORARE'
        bank.templates[0].tipo.procedimento = 'PROCEDIMENTO STORICO DA IGNORARE'
        recall.save_recall_bank(bank, path)
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured', return_value=RecallEvalMirataResult(
                correttezza=90, completezza=90, commento='Valutazione', outcome='corretta')) as call:
        recall_service.handle_recall_answer(path, question.id, '[Non lo so]' if dont_know else 'Risposta', force_mock=False)
    prompt = call.call_args.kwargs['prompt']
    if kind == CASO:
        assert 'SOLUZIONE STORICA' not in prompt and 'PROCEDIMENTO STORICO' not in prompt
        assert 'SOLUZIONE ATTESA' not in prompt and 'RIFERIMENTO DELLA LEZIONE' in prompt
        assert UNITS[0][2] in prompt and UNITS[1][2] in prompt
    else:
        assert question.pregenerated_material in prompt and 'PROCEDIMENTO DEL TIPO' in prompt
    assert recall.load_recall_bank(path).answers[0].outcome == ('sbagliata' if dont_know else 'corretta')


def test_mock_special_variants_and_regeneration_do_not_save_clinical_material(tmp_path):
    from rt.services.recall_regeneration import regenerate
    path = lesson(tmp_path)
    for kind in [CASO, ESERCIZIO]:
        original = recall.generate_recall_batch(path, kind, None, [], force_mock=True)[0]
        variant = recall_special.generate_variant(path, original.template_id, force_mock=True)
        replacement = regenerate(path, original.id, 'Cambia i dati', job_id=f'job-{kind}', force_mock=True)
        for q in [original, variant, replacement]:
            if kind == CASO:
                assert q.pregenerated_material is None
            else:
                assert q.pregenerated_material


def test_special_prompts_have_followup_rules():
    from rt.llm.prompts import RECALL_EVAL_RAGIONAMENTO_SYSTEM_PROMPT, RECALL_EVAL_TEXT_SYSTEM_PROMPT
    for prompt in (RECALL_EVAL_RAGIONAMENTO_SYSTEM_PROMPT, RECALL_EVAL_TEXT_SYSTEM_PROMPT):
        assert "SENZA nominarlo né descriverlo" in prompt
        assert "DOMANDA DI APPROFONDIMENTO (domanda_followup)" in prompt
        assert "Nelle materie tecniche e scientifiche" in prompt
        assert "parte_mancante" in prompt


def test_special_followup_and_legacy_score_extraction(tmp_path):
    path = lesson(tmp_path)
    question = recall.generate_recall_batch(path, ESERCIZIO, None, [], force_mock=True)[0]

    # 1. Prima risposta con followup e parte_mancante (mock)
    eval1 = recall_service.handle_recall_answer(path, question.id, 'gap = 16', force_mock=True)
    assert eval1.correttezza == 70
    assert eval1.completezza == 60
    assert eval1.attinenza is None
    assert eval1.domanda_followup is not None
    assert eval1.parte_mancante is not None
    assert 'Correttezza:' not in str(eval1)

    bank = recall.load_recall_bank(path)
    ans = bank.answers[0]
    assert ans.correttezza == 70 and ans.completezza == 60 and ans.attinenza is None
    assert ans.domanda_followup == eval1.domanda_followup
    assert ans.parte_mancante == eval1.parte_mancante

    # 2. Approfondimento reale usa la soluzione attesa come riferimento
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured',
                  return_value=RecallEvalMirataResult(
                      correttezza=95, completezza=90, commento='Ottimo approfondimento.', outcome='corretta'
                  )) as call:
        eval2 = recall_service.handle_recall_answer(
            path, question.id, 'Confronto con valori normali 8-12.', force_mock=False, is_followup=True
        )
    assert eval2.outcome == 'corretta'
    assert eval2.correttezza == 95 and eval2.completezza == 90 and eval2.attinenza is None
    assert question.pregenerated_material in call.call_args.kwargs['prompt']
    assert 'PARTE MANCANTE' in call.call_args.kwargs['prompt']

    # 3. Formato legacy in lettura (question_resume_view e recall_history)
    q2 = recall.generate_recall_batch(path, CASO, None, [], force_mock=True)[0]
    q2_asked = recall.get_next_pending_question(path, CASO, order='sequenziale')
    assert q2_asked is not None and q2_asked.id == q2.id
    recall.record_recall_answer(
        path,
        q2.id,
        'Risposta legacy',
        evaluation='Correttezza: 70%\nCompletezza: 60%\n\nConclusione corretta, manca un passaggio.',
        outcome='parziale',
        mark_answered=False,
    )
    resume = recall_service.question_resume_view(path, q2_asked)
    saved_eval = resume['saved_evaluation']
    assert saved_eval['correttezza'] == 70
    assert saved_eval['completezza'] == 60
    assert saved_eval['attinenza'] is None
    assert saved_eval['evaluation'] == 'Conclusione corretta, manca un passaggio.'

    hist = recall_service.recall_history(path)
    legacy_row = next(a for a in hist['answers'] if a['question_id'] == q2.id)
    assert legacy_row['correttezza'] == 70
    assert legacy_row['completezza'] == 60
    assert legacy_row['attinenza'] is None
    assert legacy_row['evaluation'] == 'Conclusione corretta, manca un passaggio.'


def test_multi_unit_custom_generation_batches_across_sections_up_to_8(tmp_path):
    path = lesson(tmp_path)
    calls = []

    def fake_call(**kwargs):
        calls.append(kwargs)
        return RecallTextGenerationResult.model_validate({'items': []})

    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured', side_effect=fake_call):
        # 3 unità distribuite su 2 sezioni: una sola chiamata con tutte e 3.
        recall.generate_recall_batch(path, CASO, None, [], unit_ids=['1.1', '1.2', '2.1'])

    assert len(calls) == 1
    prompt = calls[0]['prompt']
    assert 'SUBUNITÀ 1.1' in prompt and 'SUBUNITÀ 1.2' in prompt and 'SUBUNITÀ 2.1' in prompt
    assert 'CONTESTO DISCIPLINARE' in calls[0]['prompt_prefix']
    assert 'CONTESTO DISCIPLINARE' not in prompt

    # Oltre 8 sottounità: spezza in gruppi consecutivi da 8.
    from rt.pipeline.rewrite import load_draft
    draft = load_draft(path)
    extra_units = [draft.units[0].model_copy(update={'unit_id': f'4.{i}', 'title': f'Extra {i}'}) for i in range(1, 11)]
    sections = [{'id': '4', 'title': 'Lunga', 'units': extra_units}]
    chunks = recall_special._chunk_sections_by_units(sections, max_units=8)
    assert [sum(len(s['units']) for s in chunk) for chunk in chunks] == [8, 2]


def test_separate_sections_keeps_one_section_per_call(tmp_path):
    """Consigliato assegna le unità a un tipo: sezioni lontane non vanno unite in una chiamata."""
    path = lesson(tmp_path)
    calls = []

    def fake_call(**kwargs):
        calls.append(kwargs)
        return RecallTextGenerationResult.model_validate({'items': []})

    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured', side_effect=fake_call):
        recall.generate_recall_batch(path, CASO, None, [], unit_ids=['1.1', '1.2', '2.1'], separate_sections=True)

    assert len(calls) == 2
    assert 'SUBUNITÀ 2.1' not in calls[0]['prompt'] and 'SUBUNITÀ 2.1' in calls[1]['prompt']


def test_subito_no_and_dopo_variant_modes(tmp_path, monkeypatch):
    path = lesson(tmp_path)
    esercizio_dopo_id, tipo_no_id = 'esercizio-dopo', 'tipo-no'
    cfg_modes = RTConfig(jev=ACTIVE.jev, recall=RecallConfig(custom_types=[
        CustomQuestionType(**definition(id=esercizio_dopo_id, nome='Calcolo dopo', materie=['Medicina'],
                                        correzione='soluzione', continua=True, varianti='dopo', varianti_numero=2)),
        CustomQuestionType(**definition(id=tipo_no_id, nome='Senza varianti', materie=['Medicina'],
                                        correzione='testo', continua=False, varianti='no')),
        CustomQuestionType(**definition(id='subito-due', nome='Subito Due', materie=['Medicina'],
                                        correzione='soluzione', varianti='subito', varianti_numero=2)),
    ]))
    monkeypatch.setattr(registry, 'load_config', lambda: cfg_modes)
    monkeypatch.setattr(section_labels, 'load_config', lambda: cfg_modes)
    section_labels.refresh(path, force_mock=True)
    section_labels.set_override(path, '1', esercizio_dopo_id, 'presente')
    section_labels.set_override(path, '1', tipo_no_id, 'presente')
    section_labels.set_override(path, '1', 'subito-due', 'presente')

    # "no": solo originali, generate_variants non crea nulla, available resta False se le sezioni sono esaurite.
    no_qs = recall.generate_recall_batch(path, tipo_no_id, None, [], force_mock=True)
    assert len(no_qs) == 1 and no_qs[0].variant == 0
    assert recall_special.generate_variants(path, no_qs[0].template_id, 2, force_mock=True) == []
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured',
                  return_value=RecallTextGenerationResult.model_validate({'items': []})):
        recall.generate_recall_batch(path, tipo_no_id, None, [], regenerate=False)
    assert not recall_special.available(path, tipo_no_id)

    # "subito" con varianti_numero=2: subito originale + 2 varianti al primo giro.
    sub_qs = recall.generate_recall_batch(path, 'subito-due', None, [], force_mock=True)
    assert [q.variant for q in sub_qs] == [0, 1, 2]

    # "dopo" con varianti_numero=2: a Genera solo l'originale; niente varianti finché resta PENDING.
    first_dopo = recall.generate_recall_batch(path, esercizio_dopo_id, None, [], force_mock=True)
    assert len(first_dopo) == 1 and first_dopo[0].variant == 0
    assert recall.generate_recall_batch(path, esercizio_dopo_id, None, [], force_mock=True) == []

    # Segna ASKED: ancora nessuna variante.
    asked = recall.get_next_pending_question(path, esercizio_dopo_id)
    assert asked is not None and asked.status == RecallQuestionStatus.ASKED
    assert recall.generate_recall_batch(path, esercizio_dopo_id, None, [], force_mock=True) == []

    # Dopo risposta (ANSWERED) senza domande aperte: Genera aggiunge il lotto varianti_numero=2.
    recall.record_recall_answer(path, asked.id, 'gap = 16', evaluation='OK')
    assert recall_special.available(path, esercizio_dopo_id, force_mock=True)
    variants = recall.generate_recall_batch(path, esercizio_dopo_id, None, [], force_mock=True)
    assert [q.variant for q in variants] == [1, 2]

    # Finché le varianti sono PENDING, un nuovo Genera non ne aggiunge altre.
    assert recall.generate_recall_batch(path, esercizio_dopo_id, None, [], force_mock=True) == []


def test_dopo_answer_enqueues_background_variants_job(rt_db, tmp_path, monkeypatch):
    from pathlib import Path
    from rt.services import recall_editing
    from rt.services.jobs import DbJobQueue
    from rt.services.worker import Worker
    from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline

    esercizio_dopo_id = 'esercizio-dopo'
    root = isolated_workspace(tmp_path, monkeypatch)
    config = Path('config/general.yaml')
    import yaml
    data = yaml.safe_load(config.read_text())
    data.update(mock_llm=True, jev={'relevance_model': 'typesafe/jev-1.13', 'relevance_mode': 'shadow'},
                recall={'auto_refill': False, 'custom_types': [
                    CustomQuestionType(**definition(id=esercizio_dopo_id, nome='Esercizio dopo',
                                                    materie=['BIOCHIMICA'], correzione='soluzione',
                                                    varianti='dopo', varianti_numero=2)).model_dump()]})
    config.write_text(yaml.safe_dump(data))

    # Sovrascrive custom_registry autouse con la config del workspace prima di usare sl/registry.
    from rt.core.config import load_config
    monkeypatch.setattr(registry, 'load_config', load_config)
    monkeypatch.setattr(section_labels, 'load_config', load_config)

    path = make_lesson(root)
    run_mock_pipeline(path, with_review=False)
    section_labels.refresh(path, force_mock=True)
    from rt.services import section_labels as sl
    secs = sl.sections(path)
    sl.set_override(path, secs[0]['id'], esercizio_dopo_id, 'presente')

    created = recall.generate_recall_batch(path, esercizio_dopo_id, None, [], force_mock=True)
    assert len(created) == 1 and created[0].variant == 0
    template_id = created[0].template_id

    # Risposta con mark_answer_seen -> passa ad ANSWERED senza generazione sincrona, accoda recall_refill.
    q = recall.get_next_pending_question(path, esercizio_dopo_id)
    with patch.object(recall_special, 'generate_variants', side_effect=AssertionError('no sync')) as no_sync:
        recall_service.handle_recall_answer(path, q.id, 'risposta', force_mock=True, mark_answered=False)
        assert no_sync.call_count == 0
        assert DbJobQueue(rt_db).list(lesson_id=path, job_type='recall_refill') == []
        recall_editing.mark_answer_seen(path, q.id, force_mock=True)
        assert no_sync.call_count == 0

    queued = DbJobQueue(rt_db).list(state=['queued'], lesson_id=path, job_type='recall_refill')
    assert len(queued) == 1
    assert queued[0].payload['template_id'] == template_id

    # Il worker esegue recall_refill e genera varianti_numero=2 varianti.
    worker = Worker(DbJobQueue(rt_db), worker_id='dopo-worker', mock=True)
    worker.run_once()
    variants = [item for item in recall.load_recall_bank(path).questions if item.variant > 0]
    assert [v.variant for v in variants] == [1, 2]

    # generate_variants usa CUSTOM_TYPE_RULES senza duplicare lo schema degli originali.
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured',
                  return_value=recall_special.VariantBatch(items=[])) as call:
        recall_special.generate_variants(path, template_id, 1)
    assert 'REGOLE FISSE DI RT' in call.call_args.kwargs['system_prompt']
    assert 'RecallSpecialGenerationResult' not in call.call_args.kwargs['system_prompt']


def test_continua_adds_neighbor_context_on_unit_selection(tmp_path):
    path = lesson(tmp_path)
    calls = []

    def fake_call(**kwargs):
        calls.append(kwargs)
        return RecallTextGenerationResult.model_validate({'items': []})

    # Con continua=True (ESERCIZIO) e unità centrale 2.1: include 1 (prec) e 3 (succ) come "contesto".
    # Pre-esistente domanda sulla vicina 1.1 finisce nei PRECEDENTI e il fingerprint cambia al cambio della vicina.
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured', side_effect=fake_call):
        recall.save_recall_bank(
            recall.RecallBank(questions=[recall.RecallQuestion(
                id='recall_000099', type=RecallQuestionType.MIRATA, unit_ids=['1.1'],
                question_text='Domanda precedente sulla vicina 1.1'
            )]),
            path,
        )
        recall.generate_recall_batch(path, ESERCIZIO, None, [], unit_ids=['2.1'])

    assert len(calls) == 1
    prompt = calls[0]['prompt']
    assert 'SUBUNITÀ 1.1' in prompt and 'SUBUNITÀ 2.1' in prompt and 'SUBUNITÀ 3.1' in prompt
    assert '"1": "contesto"' in prompt and '"2": "selezionata"' in prompt and '"3": "contesto"' in prompt
    assert 'Le unità marcate "contesto" sono le vicine di quella scelta' in prompt
    assert 'Domanda precedente sulla vicina 1.1' in prompt

    # Modificare la vicina invalida il fingerprint (non risulta "già valutata").
    from rt.pipeline.rewrite import load_draft, save_draft
    draft = load_draft(path)
    draft.units[0].content += ' Nuovo dato nella vicina.'
    save_draft(draft, path)
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured', side_effect=fake_call):
        recall.generate_recall_batch(path, ESERCIZIO, None, [], unit_ids=['2.1'], regenerate=False)
    assert len(calls) == 2

    # Senza continua (CASO): solo l'unità scelta, nessuna vicina né label "contesto".
    with patch.object(recall_special, '_mock', return_value=False), \
            patch('rt.llm.client.LLMClient.call_structured', side_effect=fake_call):
        recall.generate_recall_batch(path, CASO, None, [], unit_ids=['2.1'])
    assert len(calls) == 3
    plain_prompt = calls[2]['prompt']
    assert 'SUBUNITÀ 2.1' in plain_prompt
    assert 'SUBUNITÀ 1.1' not in plain_prompt
    assert '"contesto"' not in plain_prompt
