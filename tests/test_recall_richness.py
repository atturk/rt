"""Contratto variabile, contesto, adattamento score e checkpoint del recall."""
import json
import threading
from unittest.mock import patch

import pytest
from pydantic import ValidationError

from rt.core.config import RTConfig, JevConfig
from rt.core.lesson_paths import lesson_path
from rt.core.models import RecallQuestionType, RecallQuizGenerationResult, RecallMirataGenerationResult, RecallVastaGenerationResult
from rt.llm.jev_client import JevResponse, JevScoreAnswer
from rt.pipeline import recall
from rt.pipeline.rewrite import load_draft
from rt.services import unit_relevance as gate
from rt.services.recall_context import lesson_context
from tests.test_jev_prefilter import setup_mock_lesson


def score_response(level, confidence=.99, probabilities=None):
    return JevResponse(model="typesafe/jev-1.13", answers={"rilevanza": JevScoreAnswer(
        score=level, confidence=confidence, probabilities=probabilities if probabilities is not None else {str(i): float(i == level) for i in range(3)})})


def test_context_handles_yaml_list_and_fallback(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=1)
    with open(lesson_path(path, 'outline.json'), 'w') as stream:
        json.dump({'lesson_title': 'Cuore', 'generated_topics': ['Fallback']}, stream)
    with open(lesson_path(path, 'info.yaml'), 'w') as stream:
        stream.write('materia: Anatomia\nargomenti:\n - Cuore\n - Vasi\n - Cuore\n')
    assert lesson_context(path) == {'materia': 'Anatomia', 'titolo_lezione': 'Cuore', 'argomenti_lezione': ['Cuore', 'Vasi']}
    with open(lesson_path(path, 'info.yaml'), 'w') as stream:
        stream.write('materia: Anatomia\n')
    assert lesson_context(path)['argomenti_lezione'] == ['Fallback']


def test_context_unchanged_when_build_copies_generated_topics(tmp_path):
    """Il build scrive in info.yaml gli argomenti generati uniti da ", ": un argomento con una
    virgola non deve cambiare il contesto (le etichette risulterebbero da rifare a pipeline finita)."""
    from rt.core.state import update_info_yaml
    path = setup_mock_lesson(tmp_path, num_units=1)
    topics = ['Strutture algebriche, vincoli e variabili', 'Problemi di trasporto']
    with open(lesson_path(path, 'outline.json'), 'w') as stream:
        json.dump({'lesson_title': 'Ottimizzazione', 'generated_topics': topics}, stream)
    with open(lesson_path(path, 'info.yaml'), 'w') as stream:
        stream.write('materia: RO\n')
    before = lesson_context(path)
    update_info_yaml(lesson_path(path, 'info.yaml'), {'argomenti': ', '.join(topics), 'titolo': 'Ottimizzazione'})
    assert lesson_context(path) == before == {'materia': 'RO', 'titolo_lezione': 'Ottimizzazione', 'argomenti_lezione': topics}


@pytest.mark.parametrize('level', [0, 1, 2])
def test_score_levels_are_guidance_and_never_exclude(tmp_path, level):
    path = setup_mock_lesson(tmp_path, num_units=1)
    cfg = RTConfig(jev=JevConfig(relevance_mode='active', relevance_model='typesafe/jev-1.13'))
    with patch.object(gate, 'load_config', return_value=cfg), patch('rt.llm.jev_client.call_jev', return_value=score_response(level)):
        gate.refresh(path, view='resolved')
        unit = load_draft(path).units[0]
        assert gate.included(path, unit, view='resolved')
        assert gate.recall_assessment(path, unit)['level'] == level
        with open(lesson_path(path, 'info.yaml'), 'w') as stream:
            stream.write('materia: Contesto diverso\n')
        assert gate.recall_assessment(path, unit)['level'] is None


@pytest.mark.parametrize('score,confidence,probabilities', [
    (0, .3, {'0': 1., '1': 0., '2': 0.}),
    (1, .99, {'0': .5, '1': .5, '2': 0.}),
    (1, .99, {'0': .1, '1': .7, '2': .2}),
    (1, .99, {'0': .1, '1': .9}),
    (1, .99, {'0': .2, '1': .9, '2': .1}),
])
def test_uncertainty_does_not_become_zero(tmp_path, score, confidence, probabilities):
    path = setup_mock_lesson(tmp_path, num_units=1)
    cfg = RTConfig(jev=JevConfig(relevance_mode='active', relevance_model='typesafe/jev-1.13'))
    with patch.object(gate, 'load_config', return_value=cfg), patch('rt.llm.jev_client.call_jev', return_value=score_response(score, confidence, probabilities)):
        gate.refresh(path, view='resolved')
        assert gate.recall_assessment(path, load_draft(path).units[0])['level'] is None


def test_identical_views_reuse_classification_and_shadow_is_neutral(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=1)
    cfg = RTConfig(jev=JevConfig(relevance_mode='shadow', relevance_model='typesafe/jev-1.13'))
    with patch.object(gate, 'load_config', return_value=cfg), patch('rt.llm.jev_client.call_jev', return_value=score_response(2)) as called:
        gate.refresh(path)
        gate.refresh(path, view='resolved')
        assert called.call_count == 1
        assert gate.recall_assessment(path, load_draft(path).units[0])['level'] is None


def test_prompt_suffix_and_fewshot_remain_intact():
    from rt.llm.prompts import build_recall_quiz_user_prompt, contextualize_recall_prompt, RICHNESS_GUIDANCE
    prompt = build_recall_quiz_user_prompt('2.1', 'Definizione', 'Una nozione breve.', [
        {'question_text': 'Esempio buono', 'vote': 'up'}, {'question_text': 'Esempio cattivo', 'vote': 'down'},
        {'question_text': 'Esempio banale', 'vote': 'lightning'}])
    context = {'materia': 'Anatomia', 'argomenti_lezione': ['Cuore']}
    low = contextualize_recall_prompt(prompt, context, {'level': 0}, [])
    high = contextualize_recall_prompt(prompt, context, {'level': 2}, [])
    assert low.split('VALUTAZIONE CLASSIFICATORE:')[0] == high.split('VALUTAZIONE CLASSIFICATORE:')[0]
    assert low.endswith(RICHNESS_GUIDANCE[0]) and high.endswith(RICHNESS_GUIDANCE[2])
    assert all(s in high for s in ['Esempio buono', 'Esempio cattivo', 'Esempio banale', 'Una nozione breve.'])
    assert high.index('Esempio buono') < high.index('CONTESTO DISCIPLINARE') < high.index('CONTENUTO:')


@pytest.mark.parametrize('model', [RecallQuizGenerationResult, RecallMirataGenerationResult, RecallVastaGenerationResult])
def test_empty_is_valid_but_missing_or_safe_is_invalid(model):
    assert model.model_validate({'questions': []}).questions == []
    with pytest.raises(ValidationError):
        model.model_validate({})
    for raw in ['safe', '"safe"', '{"status":"safe"}']:
        with pytest.raises(ValidationError):
            model.model_validate_json(raw)


@pytest.mark.parametrize('change', [{'options': ['A', 'A', 'B', 'C']}, {'correct_index': 4}, {'correct_index': True},
    {'options': ['A'*201, 'B', 'C', 'D']}, {'question_text': 'A'*600}, {'question_text': ' '}, {'pregenerated_material': None}, {'type': 'mirata'}])
def test_invalid_quiz_rejected(change):
    data = {'type': 'quiz', 'question_text': 'Domanda?', 'options': ['A', 'B', 'C', 'D'], 'correct_index': 0, 'pregenerated_material': 'Spiegazione'}
    with pytest.raises(ValidationError):
        RecallQuizGenerationResult.model_validate({'questions': [{**data, **change}]})


def test_quiz_limits_and_12_question_cap():
    quiz_item = {
        'type': 'quiz',
        'question_text': 'D' * 599,
        'options': ['O' * 200, 'B', 'C', 'D'],
        'correct_index': 0,
        'pregenerated_material': 'Spiegazione',
    }
    res_quiz = RecallQuizGenerationResult.model_validate({'questions': [{**quiz_item, 'question_text': f'Domanda {i}?' + 'x' * 580} for i in range(15)]})
    assert len(res_quiz.questions) == 12
    res_mirata = RecallMirataGenerationResult.model_validate({'questions': [{'type': 'mirata', 'question_text': f'Mirata {i}?'} for i in range(15)]})
    assert len(res_mirata.questions) == 12
    res_vasta = RecallVastaGenerationResult.model_validate({'questions': [{'type': 'vasta', 'question_text': f'Vasta {i}?', 'punti': ['Punto uno', 'Punto due', 'Punto tre'], 'pregenerated_material': 'Scaletta'} for i in range(15)]})
    assert len(res_vasta.questions) == 12


def test_empty_remembered_until_context_changes_or_explicit_regeneration(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=1)
    with patch('rt.llm.client.LLMClient.call_structured', side_effect=lambda **kw: kw['response_model'](questions=[])) as called:
        assert recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 5, []) == []
        assert recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 5, []) == []
        assert called.call_count == 1 and not recall.generation_available(path, RecallQuestionType.MIRATA)
        recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 5, [], regenerate=True)
        assert called.call_count == 2
        with open(lesson_path(path, 'info.yaml'), 'w') as stream:
            stream.write('materia: Nuova materia\n')
        assert recall.generation_available(path, RecallQuestionType.MIRATA)


def test_multiple_questions_unique_ids_deduplicate_and_keep_answers(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=1)
    def generate(**kw):
        return kw['response_model'].model_validate({'questions': [{'type': 'mirata', 'question_text': t} for t in ['Qual è il contenuto primo?', 'Descrivi il contenuto secondo?', 'Qual è il contenuto primo?']]})
    with patch('rt.llm.client.LLMClient.call_structured', side_effect=generate):
        result = recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 1, [])
    assert [q.id for q in result] == ['recall_000001', 'recall_000002']
    recall.record_recall_answer(path, result[1].id, 'Risposta')
    bank = recall.load_recall_bank(path)
    assert bank.answers[0].question_id == result[1].id
    assert len(bank.questions) == 2 and all(q.generation_version for q in bank.questions)


def test_override_applies_to_both_identical_views_and_can_be_reset(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=1)
    cfg = RTConfig(jev=JevConfig(relevance_mode='active', relevance_model='typesafe/jev-1.13'))
    with patch.object(gate, 'load_config', return_value=cfg), patch('rt.llm.jev_client.call_jev', return_value=score_response(0)):
        gate.refresh(path)
        gate.refresh(path, view='resolved')
        unit = load_draft(path).units[0]
        gate.set_override(path, unit.unit_id, 'no_content')
        assert not gate.included(path, unit, view='resolved')
        gate.set_override(path, unit.unit_id, None)
        assert gate.included(path, unit, view='resolved')


def test_completed_unit_checkpoint_survives_later_failure(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=2)
    response = RecallMirataGenerationResult.model_validate({'questions': [{'type': 'mirata', 'question_text': 'Qual è il contenuto primo?'}]})
    with patch('rt.llm.client.LLMClient.call_structured', side_effect=[response, RuntimeError('Job interrotto')]):
        with pytest.raises(RuntimeError, match='Job interrotto'):
            recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 10, [])
    bank = recall.load_recall_bank(path)
    assert len(bank.questions) == 1
    assert bank.generation_attempts['mirata:1.1']['question_ids'] == [bank.questions[0].id]


def test_concurrent_generations_deduplicate_and_remember_exhaustion(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=1)
    barrier = threading.Barrier(2)
    errors = []
    def generate(**kw):
        barrier.wait(timeout=5)
        return kw['response_model'].model_validate({'questions': [{'type': 'mirata', 'question_text': 'Qual è il contenuto identico?'}]})
    def worker():
        try:
            recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 1, [])
        except Exception as exc:
            errors.append(exc)
    with patch('rt.llm.client.LLMClient.call_structured', side_effect=generate):
        threads = [threading.Thread(target=worker) for _ in range(2)]
        for thread in threads: thread.start()
        for thread in threads: thread.join(timeout=10)
    assert not errors
    bank = recall.load_recall_bank(path)
    assert len(bank.questions) == 1 and bank.questions[0].id == 'recall_000001'
    assert bank.generation_attempts['mirata:1.1']['exhausted']
    assert not recall.generation_available(path, RecallQuestionType.MIRATA)


def test_resolved_changed_text_has_own_classification_and_overrides(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=1)
    draft = load_draft(path)
    corrected = draft.model_copy(update={'units': [draft.units[0].model_copy(update={'content': 'Testo corretto con nozioni diverse.'})]})
    cfg = RTConfig(jev=JevConfig(relevance_mode='active', relevance_model='typesafe/jev-1.13'))
    with patch.object(gate, 'load_config', return_value=cfg), patch('rt.llm.jev_client.call_jev', side_effect=[score_response(0), score_response(2)]) as called:
        gate.refresh(path)
        with patch('rt.pipeline.ledger.load_resolved_draft', return_value=corrected):
            gate.refresh(path, view='resolved')
            assert called.call_count == 2
            assert 'Testo corretto' in called.call_args.kwargs['state']
            gate.set_override(path, draft.units[0].unit_id, 'no_content')
            assert not gate.included(path, draft.units[0])
            assert gate.included(path, corrected.units[0], view='resolved')
            assert gate.recall_assessment(path, corrected.units[0])['level'] == 2
            assert gate._load(path)[draft.units[0].unit_id]['answer']['score'] == 0


def test_custom_scale_requires_explicit_richness_mapping(tmp_path):
    from rt.core.jev_decision import JevDecisionConfig, validate_for_phase
    path = setup_mock_lesson(tmp_path, num_units=1)
    custom = JevDecisionConfig(question='Tre livelli diversi', type='score', levels=['A', 'B', 'C'])
    cfg = RTConfig(jev=JevConfig(relevance_mode='active', relevance_model='typesafe/jev-1.13', relevance_decision=custom))
    with patch.object(gate, 'load_config', return_value=cfg), patch('rt.llm.jev_client.call_jev', return_value=score_response(2)):
        gate.refresh(path, view='resolved')
        assert gate.recall_assessment(path, load_draft(path).units[0])['level'] is None
    with pytest.raises(ValidationError, match='tre livelli'):
        JevDecisionConfig(question='Non valido', type='score', levels=['A'], recall_richness=True)
    with pytest.raises(ValueError, match='soltanto'):
        validate_for_phase('prefilter', custom.model_copy(update={'recall_richness': True}))


def test_empty_checkpoint_and_resolved_cache_survive_database_export(tmp_path, rt_db):
    import io
    import zipfile
    from pathlib import Path
    from rt.storage.migrate import migrate_lesson
    from rt.storage.export import export_zip
    from rt.storage import fs
    lesson_folder = tmp_path / 'lesson'
    lesson_folder.mkdir()
    path = setup_mock_lesson(lesson_folder, num_units=1)
    cfg = RTConfig(jev=JevConfig(relevance_mode='active', relevance_model='typesafe/jev-1.13'))
    with patch.object(gate, 'load_config', return_value=cfg), patch('rt.llm.jev_client.call_jev', return_value=score_response(0)):
        gate.refresh(path, view='resolved')
    with patch('rt.llm.client.LLMClient.call_structured', side_effect=lambda **kw: kw['response_model'](questions=[])):
        recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 5, [])
    before = recall.load_recall_bank(path).model_dump(mode='json')
    assert migrate_lesson(rt_db, path, str(tmp_path / 'backup')) == []
    assert fs.is_db_lesson(path)
    assert recall.load_recall_bank(path).model_dump(mode='json') == before
    with zipfile.ZipFile(io.BytesIO(export_zip(path, 'all'))) as archive:
        names = {Path(n).name: n for n in archive.namelist()}
        exported = json.loads(archive.read(names['recall_questions.json']))
        assert exported['generation_attempts']['mirata:1.1']['exhausted']
        assert json.loads(archive.read(names['unit_relevance_resolved.json']))['1.1']['answer']['score'] == 0


def test_mock_refill_uses_same_checkpoint_policy(tmp_path):
    from rt.services import recall_service
    from rt.services.recall_service import needs_refill
    path = setup_mock_lesson(tmp_path, num_units=1)
    first = recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 1, [], force_mock=True)
    # Il mock numera le domande: un refill successivo aggiunge domande nuove, non duplicati,
    # così le API in mock non restano senza riserva dopo la prima domanda.
    second = recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 1, [], force_mock=True)
    assert len(first) == len(second) == 1 and first[0].question_text != second[0].question_text
    # Con auto_refill spento (predefinito) needs_refill è sempre False.
    assert not needs_refill(path, RecallQuestionType.MIRATA, force_mock=True)
    cfg_on = RTConfig(recall={'auto_refill': True})
    with patch('rt.core.config.read_config', return_value=cfg_on):
        assert needs_refill(path, RecallQuestionType.MIRATA, force_mock=True)
        # Un'astensione reale esaurisce il gruppo e ferma i refill invariati.
        with patch('rt.llm.client.LLMClient.call_structured', side_effect=lambda **kw: kw['response_model'](questions=[])):
            assert recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 1, []) == []
        assert not needs_refill(path, RecallQuestionType.MIRATA, force_mock=False)


def test_vasta_receives_each_unit_assessment_without_inventing_group_score(tmp_path):
    from rt.llm.prompts import GROUP_GUIDANCE
    path = setup_mock_lesson(tmp_path, num_units=2)
    cfg = RTConfig(jev=JevConfig(relevance_mode='active', relevance_model='typesafe/jev-1.13'))
    scores = {"1.1": 0, "1.2": 2}
    with patch.object(gate, 'load_config', return_value=cfg), \
            patch('rt.llm.jev_client.call_jev', side_effect=lambda **kw: score_response(scores.get(kw.get("unit_id"), 0))):
        gate.refresh(path, view='resolved')
        # L'unità di livello 0 non è selezionata di predefinito: l'utente la aggiunge.
        from rt.services.recall_units import set_selection
        set_selection(path, ['1.1', '1.2'])
        with patch('rt.llm.client.LLMClient.call_structured', side_effect=lambda **kw: kw['response_model'](questions=[])) as called:
            recall.generate_recall_batch(path, RecallQuestionType.VASTA, 1, [])
        prompt = called.call_args.kwargs['prompt']
        data = json.loads(prompt.split('VALUTAZIONE CLASSIFICATORE:\n')[1].split('\n')[0])
        assert data['level'] is None and [(u['unit_id'], u['level']) for u in data['units']] == [('1.1', 0), ('1.2', 2)]
        assert prompt.endswith(GROUP_GUIDANCE)


def test_previous_questions_include_other_types_and_complete_json():
    from rt.core.models import RecallBank, RecallQuestion
    from rt.llm.prompts import recall_previous_block
    bank = RecallBank(questions=[
        RecallQuestion(id='q1', type='quiz', unit_ids=['1'], question_text='Qual è il ruolo di ADH?'),
        RecallQuestion(id='q2', type='mirata', unit_ids=['1'], question_text='Descrivi il compenso respiratorio.'),
        RecallQuestion(id='q3', type='vasta', unit_ids=['2'], question_text='Spiega la glicolisi.'),
    ])
    previous = recall.previous_questions_on_units(bank, ['1'])
    assert previous == ['[quiz] Qual è il ruolo di ADH?', '[mirata] Descrivi il compenso respiratorio.']
    block = recall_previous_block(previous)
    assert 'di ogni tipo: cerca altri concetti, non parafrasi' in block
    assert json.loads(block.split(':\n', 1)[1]) == previous
    previous = [f'[quiz] Domanda {n} ' + 'x' * 900 for n in range(40)]
    block = recall_previous_block(previous)
    encoded = block.split(':\n', 1)[1]
    values = json.loads(encoded)
    assert len(values) <= 30 and len(encoded) <= 12000
    assert values[-1] == previous[-1]


@pytest.mark.parametrize('sizes, expected, calls', [([1, 1, 1], 3, 3), ([1, 0], 1, 2), ([2], 2, 1)])
def test_up_to_three_rounds_keep_excess_and_stop_on_empty(tmp_path, sizes, expected, calls):
    path = setup_mock_lesson(tmp_path, num_units=1)
    seen = []
    def generate(**kw):
        seen.append(kw['prompt'])
        batch = sizes[len(seen) - 1]
        return kw['response_model'].model_validate({'questions': [
            {'type': 'mirata', 'question_text': f'Qual è il contenuto del giro {len(seen)} domanda {i}?'} for i in range(batch)]})
    wanted = 1 if sizes == [2] else 10
    with patch('rt.llm.client.LLMClient.call_structured', side_effect=generate):
        results = recall.generate_recall_batch(path, RecallQuestionType.MIRATA, wanted, [])
    assert len(results) == expected and len(seen) == calls
    if calls > 1:
        assert '[mirata] Qual è il contenuto del giro 1 domanda 0?' in seen[1]
    assert all('obiettivo 10' not in prompt for prompt in seen)


def test_local_checks_reject_broken_generation_before_saving(tmp_path):
    path = setup_mock_lesson(tmp_path, num_units=1)
    summary = {}
    def generate(**kw):
        return kw['response_model'].model_validate({'questions': [
            {'type': 'mirata', 'question_text': 'Domanda 1: Qual è il contenuto?'},
            {'type': 'mirata', 'question_text': 'Qual è il contenuto della unità?'}]})
    with patch('rt.llm.client.LLMClient.call_structured', side_effect=generate):
        result = recall.generate_recall_batch(path, RecallQuestionType.MIRATA, 1, [], summary=summary)
    assert len(result) == 1 and len(recall.load_recall_bank(path).questions) == 1
    assert summary['local_discarded'] == 1
