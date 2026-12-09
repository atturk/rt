"""Modifica a mano delle domande (4.2.2b3): testo e alternative, stato posta/da porre,
ripescaggio delle domande già poste e rigenerazione del solo commento dell'IA."""
import pytest

from rt.core.models import RecallQuestionStatus, RecallQuestionType
from rt.pipeline import recall
from rt.services import recall_editing as editing
from rt.services import recall_service as service
from rt.services.errors import Conflict, NotFound
from tests.api_support import isolated_workspace
from tests.test_document_edit import _synthetic_lesson


@pytest.fixture
def lesson(tmp_path, monkeypatch, rt_db):
    root = isolated_workspace(tmp_path, monkeypatch)
    path = _synthetic_lesson(root)
    from rt.services.lesson_service import ensure_indexed
    ensure_indexed([path])
    service.generate_pool(path, force_mock=True, qtypes=['quiz', 'mirata'])
    return path


def _first(lesson, qtype):
    return next(q for q in recall.load_recall_bank(lesson).questions if q.type == qtype)


def test_edit_quiz_rewrites_it_and_puts_it_back_among_the_pending(lesson):
    quiz = _first(lesson, RecallQuestionType.QUIZ)
    recall.get_next_pending_question(lesson, RecallQuestionType.QUIZ)  # la prima diventa 'posta'
    service.answer_quiz(lesson, quiz.id, 0)
    assert service.find_question(lesson, quiz.id).status == RecallQuestionStatus.ANSWERED

    edited = editing.edit_question(lesson, quiz.id, question_text='Quale misura è ammessa sui nominali?',
                                   options=['Moda', 'Mediana', 'Media', 'Varianza'], correct_index=0,
                                   explanation='Sui nominali si può solo contare.')
    assert edited.question_text == 'Quale misura è ammessa sui nominali?'
    assert edited.correct_index == 0 and edited.options[1] == 'Mediana'
    assert edited.status == RecallQuestionStatus.PENDING
    # la risposta già data resta nello storico
    assert [a.question_id for a in recall.load_recall_bank(lesson).answers] == [quiz.id]


def test_edit_refuses_what_the_model_would_refuse(lesson):
    quiz = _first(lesson, RecallQuestionType.QUIZ)
    with pytest.raises(ValueError):
        editing.edit_question(lesson, quiz.id, question_text='Domanda', options=['A', 'B'], correct_index=0,
                              explanation='Spiegazione')
    with pytest.raises(ValueError):  # quiz senza spiegazione
        editing.edit_question(lesson, quiz.id, question_text='Domanda', options=['A', 'B', 'C', 'D'],
                              correct_index=0, explanation='')
    mirata = _first(lesson, RecallQuestionType.MIRATA)
    # Su una mirata opzioni e commento si ignorano: il modello non li prevede.
    edited = editing.edit_question(lesson, mirata.id, question_text='Spiega la differenza.',
                                   options=['A', 'B', 'C', 'D'], correct_index=1, explanation='no')
    assert edited.options is None and edited.correct_index is None and edited.pregenerated_material is None
    with pytest.raises(NotFound):
        editing.edit_question(lesson, 'recall_999999', question_text='Invalido')


def test_status_marks_asked_or_pending(lesson):
    quiz = _first(lesson, RecallQuestionType.QUIZ)
    # A mano «posta» chiude la domanda (risposta): il ripasso non la ripropone.
    assert editing.set_question_status(lesson, quiz.id, 'asked').status == RecallQuestionStatus.ANSWERED
    assert quiz.id not in {q.id for q in [service.next_question_for(lesson, 'quiz')] if q}
    assert service.pending_count(lesson, RecallQuestionType.QUIZ, include_asked=False) < len(
        [q for q in recall.load_recall_bank(lesson).questions if q.type == RecallQuestionType.QUIZ])
    assert editing.set_question_status(lesson, quiz.id, 'pending').status == RecallQuestionStatus.PENDING
    with pytest.raises(ValueError):
        editing.set_question_status(lesson, quiz.id, 'discarded')


def test_restore_brings_back_all_the_asked_or_only_the_wrong_ones(lesson):
    quiz = _first(lesson, RecallQuestionType.QUIZ)
    other = [q for q in recall.load_recall_bank(lesson).questions if q.type == RecallQuestionType.QUIZ][1]
    wrong = 0 if quiz.correct_index != 0 else 1
    service.answer_quiz(lesson, quiz.id, wrong)  # sbagliata
    service.answer_quiz(lesson, other.id, other.correct_index)  # corretta
    assert editing.restorable(lesson) == {'asked': 2, 'wrong': 1}

    assert editing.restore_questions(lesson, 'wrong') == 1
    assert service.find_question(lesson, quiz.id).status == RecallQuestionStatus.PENDING
    assert service.find_question(lesson, other.id).status == RecallQuestionStatus.ANSWERED
    assert editing.restore_questions(lesson, 'asked') == 1
    assert service.find_question(lesson, other.id).status == RecallQuestionStatus.PENDING
    with pytest.raises(ValueError):
        editing.restore_questions(lesson, 'scartate')


def test_restore_leaves_the_discarded_ones_out(lesson):
    quiz = _first(lesson, RecallQuestionType.QUIZ)
    service.vote_question(lesson, quiz.id, 'down', reasons=['ambigua'])
    assert editing.restorable(lesson)['asked'] == 0
    assert editing.restore_questions(lesson, 'asked') == 0
    assert service.find_question(lesson, quiz.id).status == RecallQuestionStatus.DISCARDED


def test_comment_is_regenerated_only_where_the_model_has_one(lesson):
    quiz = _first(lesson, RecallQuestionType.QUIZ)
    before = quiz.question_text
    question = editing.regenerate_comment(lesson, quiz.id, force_mock=True)
    assert question.question_text == before and question.options == quiz.options
    assert quiz.id in question.pregenerated_material
    with pytest.raises(Conflict):
        editing.regenerate_comment(lesson, _first(lesson, RecallQuestionType.MIRATA).id, force_mock=True)


def test_endpoints(api_client, lesson):
    lesson_id = api_client.get('/api/v1/lessons').json()[0]['id']
    base = f'/api/v1/lessons/{lesson_id}/recall'
    quiz = _first(lesson, RecallQuestionType.QUIZ)

    edited = api_client.post(f'{base}/questions/{quiz.id}/edit', json={
        'question_text': 'Domanda corretta a mano?', 'options': ['Uno', 'Due', 'Tre', 'Quattro'],
        'correct_index': 2, 'explanation': 'Perché tre.'})
    assert edited.status_code == 200, edited.text
    assert edited.json()['question_text'] == 'Domanda corretta a mano?'
    assert edited.json()['correct_index'] == 2 and edited.json()['explanation'] == 'Perché tre.'

    bad = api_client.post(f'{base}/questions/{quiz.id}/edit', json={'question_text': 'Senza opzioni'})
    assert bad.status_code == 422 and bad.json()['error']['code'] == 'validation_error'

    assert api_client.post(f'{base}/questions/{quiz.id}/status', json={'status': 'asked'}).json()['status'] == 'answered'
    assert api_client.get(f'{base}/questions/restorable').json() == {'asked': 1, 'wrong': 0}
    answered = api_client.post(f'{base}/answer', json={'question_id': quiz.id, 'choice': 2})
    assert answered.status_code == 200
    assert api_client.get(f'{base}/questions/restorable').json() == {'asked': 1, 'wrong': 0}
    assert api_client.post(f'{base}/questions/restore', json={'scope': 'asked'}).json() == {'restored': 1}

    accepted = api_client.post(f'{base}/questions/{quiz.id}/comment?mock=true')
    assert accepted.status_code == 202 and accepted.json()['job_id']
    mirata = _first(lesson, RecallQuestionType.MIRATA)
    refused = api_client.post(f'{base}/questions/{mirata.id}/comment?mock=true')
    assert refused.status_code == 409 and refused.json()['error']['code'] == 'comment_not_supported'
    assert api_client.post(f'{base}/questions/recall_999999/comment').status_code == 404


def test_comment_job(api_client, lesson, rt_db):
    from rt.services.api_jobs import recall_comment_job
    from rt.services.context import RunContext
    from rt.services.jobs import DbJobQueue
    from rt.services.lesson_service import lesson_id_for_dir
    quiz = _first(lesson, RecallQuestionType.QUIZ)
    accepted = api_client.post(f'/api/v1/lessons/{lesson_id_for_dir(lesson)}/recall/questions/{quiz.id}/comment?mock=true')
    job = DbJobQueue(rt_db).get(accepted.json()['job_id'])
    result = recall_comment_job(job, RunContext()).result['question']
    assert result['id'] == quiz.id and quiz.id in result['explanation']
    assert result['question_text'] == quiz.question_text


def test_web_resumes_unanswered_before_unasked_even_with_mixed_types(lesson):
    mirata = _first(lesson, RecallQuestionType.MIRATA)
    with recall.recall_bank_lock(lesson):
        bank = recall.load_recall_bank(lesson)
        next(q for q in bank.questions if q.id == mirata.id).status = RecallQuestionStatus.ASKED
        recall.save_recall_bank(bank, lesson)
    assert service.pending_count(lesson, 'mirata') > 0
    assert service.next_question_for(lesson, 'mista').id == mirata.id
    assert service.next_question_for(lesson, 'mista').id == mirata.id
    assert editing.restorable(lesson) == {'asked': 0, 'wrong': 0}
    assert editing.restore_questions(lesson, 'asked') == 0
    assert service.find_question(lesson, mirata.id).status == RecallQuestionStatus.ASKED
    # Il canale deprecato mantiene la selezione delle sole mai poste.
    selected = recall.get_next_pending_question(lesson, RecallQuestionType.MIRATA)
    assert selected is None or selected.id != mirata.id


def test_open_answer_becomes_answered_when_evaluation_is_seen_not_on_next(lesson):
    mirata = service.next_question_for(lesson, 'mirata')
    service.handle_recall_answer(lesson, mirata.id, 'Una risposta.', force_mock=True, mark_answered=False)
    assert service.find_question(lesson, mirata.id).status == RecallQuestionStatus.ASKED
    assert service.next_question_for(lesson, 'mirata').id == mirata.id
    editing.mark_answer_seen(lesson, mirata.id)
    service.skip_question(lesson, mirata.id)
    assert service.find_question(lesson, mirata.id).status == RecallQuestionStatus.ANSWERED
    assert editing.restorable(lesson)['asked'] == 1
    assert editing.restore_questions(lesson, 'asked') == 1
    assert service.find_question(lesson, mirata.id).status == RecallQuestionStatus.PENDING


def test_seen_endpoint_marks_saved_evaluation(api_client, lesson):
    from rt.services.lesson_service import lesson_id_for_dir
    question = service.next_question_for(lesson, 'mirata')
    service.handle_recall_answer(lesson, question.id, 'Risposta', force_mock=True, mark_answered=False)
    resumed = service.question_resume_view(lesson, service.find_question(lesson, question.id))
    assert resumed['saved_evaluation']['answer_text'] == 'Risposta'
    assert resumed['saved_evaluation']['evaluation']
    assert service.find_question(lesson, question.id).status == RecallQuestionStatus.ASKED
    base = f'/api/v1/lessons/{lesson_id_for_dir(lesson)}/recall'
    assert api_client.post(f'{base}/seen', json={'question_id': question.id}).status_code == 200
    assert service.find_question(lesson, question.id).status == RecallQuestionStatus.ANSWERED
    assert api_client.post(f'{base}/skip', json={'question_id': question.id}).status_code == 200
    assert service.find_question(lesson, question.id).status == RecallQuestionStatus.ANSWERED


def test_resume_view_reconnects_only_the_actors_pending_evaluation(lesson, rt_db):
    from rt.services.jobs import DbJobQueue
    question = service.next_question_for(lesson, 'mirata')
    job_id = DbJobQueue(rt_db).enqueue('recall_evaluate', lesson_id=lesson,
        payload={'question_id': question.id, 'answer': 'Risposta'}, created_by='studente')
    assert service.question_resume_view(lesson, question, 'studente')['evaluation_job_id'] == job_id
    assert 'evaluation_job_id' not in service.question_resume_view(lesson, question, 'altro')


def test_restored_question_presented_empty_and_not_marked_answered_by_old_eval(lesson):
    mirata = service.next_question_for(lesson, 'mirata')
    # Tieni solo questa domanda nel pool per il test deterministico
    bank = recall.load_recall_bank(lesson)
    bank.questions = [q for q in bank.questions if q.id == mirata.id]
    recall.save_recall_bank(bank, lesson)

    # Prima risposta con valutazione
    service.handle_recall_answer(lesson, mirata.id, 'Prima risposta.', force_mock=True, mark_answered=False)
    editing.mark_answer_seen(lesson, mirata.id)
    assert service.find_question(lesson, mirata.id).status == RecallQuestionStatus.ANSWERED

    # Ripristina la domanda
    assert editing.restore_questions(lesson, 'asked') == 1
    assert service.find_question(lesson, mirata.id).status == RecallQuestionStatus.PENDING

    # Ripresa con next_question: asked_at viene aggiornato
    rep_q = service.next_question_for(lesson, 'mirata')
    assert rep_q.id == mirata.id
    assert rep_q.status == RecallQuestionStatus.ASKED
    assert rep_q.asked_at is not None

    # Resume view non ha saved_evaluation della vecchia risposta
    resumed = service.question_resume_view(lesson, rep_q)
    assert 'saved_evaluation' not in resumed

    # mark_answer_seen non la segna ANSWERED perché non ci sono valutazioni nel giro corrente
    editing.mark_answer_seen(lesson, rep_q.id)
    assert service.find_question(lesson, rep_q.id).status == RecallQuestionStatus.ASKED

    # Ora invia una nuova risposta nel nuovo giro
    service.handle_recall_answer(lesson, rep_q.id, 'Seconda risposta.', force_mock=True, mark_answered=False)
    resumed2 = service.question_resume_view(lesson, service.find_question(lesson, rep_q.id))
    assert 'saved_evaluation' in resumed2
    assert resumed2['saved_evaluation']['answer_text'] == 'Seconda risposta.'

    # Ora mark_answer_seen la segna ANSWERED
    editing.mark_answer_seen(lesson, rep_q.id)
    assert service.find_question(lesson, rep_q.id).status == RecallQuestionStatus.ANSWERED


def test_legacy_question_without_asked_at_resumes_saved_evaluation(lesson):
    mirata = service.next_question_for(lesson, 'mirata')
    service.handle_recall_answer(lesson, mirata.id, 'Risposta vecchia.', force_mock=True, mark_answered=False)

    # Rimuovi asked_at per simulare una banca legacy
    bank = recall.load_recall_bank(lesson)
    q = next(item for item in bank.questions if item.id == mirata.id)
    q.asked_at = None
    recall.save_recall_bank(bank, lesson)

    resumed = service.question_resume_view(lesson, service.find_question(lesson, mirata.id))
    assert 'saved_evaluation' in resumed
    assert resumed['saved_evaluation']['answer_text'] == 'Risposta vecchia.'


def test_asked_at_does_not_change_when_fetching_already_asked_question(lesson):
    mirata = service.next_question_for(lesson, 'mirata')
    initial_asked_at = mirata.asked_at
    assert initial_asked_at is not None

    # Richiesta successiva con include_asked (default di next_question_for)
    same_q = service.next_question_for(lesson, 'mirata')
    assert same_q.id == mirata.id
    assert same_q.asked_at == initial_asked_at


def test_outcome_rule_all_types_followup_legacy_and_threshold(lesson, monkeypatch):
    from pathlib import Path
    import yaml
    from rt.core.models import RecallAnswer, RecallQuestion

    bank = recall.load_recall_bank(lesson)
    q_quiz_ok = RecallQuestion(id='q_quiz_ok', type=RecallQuestionType.QUIZ, unit_ids=['1.1'],
                               question_text='Q ok?', options=['A', 'B', 'C', 'D'], correct_index=1,
                               pregenerated_material='Spieg.', status=RecallQuestionStatus.ANSWERED)
    q_quiz_bad = RecallQuestion(id='q_quiz_bad', type=RecallQuestionType.QUIZ, unit_ids=['1.1'],
                                question_text='Q bad?', options=['A', 'B', 'C', 'D'], correct_index=1,
                                pregenerated_material='Spieg.', status=RecallQuestionStatus.ANSWERED)
    q_quiz_dk = RecallQuestion(id='q_quiz_dk', type=RecallQuestionType.QUIZ, unit_ids=['1.1'],
                               question_text='Q dk?', options=['A', 'B', 'C', 'D'], correct_index=1,
                               pregenerated_material='Spieg.', status=RecallQuestionStatus.ANSWERED)
    q_quiz_unanswered = RecallQuestion(id='q_quiz_new', type=RecallQuestionType.QUIZ, unit_ids=['1.1'],
                                       question_text='Q new?', options=['A', 'B', 'C', 'D'], correct_index=1,
                                       pregenerated_material='Spieg.', status=RecallQuestionStatus.PENDING)
    q_mirata = RecallQuestion(id='q_mirata', type=RecallQuestionType.MIRATA, unit_ids=['1.1'],
                              question_text='M1?', status=RecallQuestionStatus.ANSWERED)
    q_mirata_fu = RecallQuestion(id='q_mirata_fu', type=RecallQuestionType.MIRATA, unit_ids=['1.1'],
                                 question_text='M2?', status=RecallQuestionStatus.ANSWERED)
    q_vasta = RecallQuestion(id='q_vasta', type=RecallQuestionType.VASTA, unit_ids=['1.1'],
                             question_text='V1?', pregenerated_material='Scaletta', status=RecallQuestionStatus.ANSWERED)
    q_custom = RecallQuestion(id='q_custom', type=RecallQuestionType.PERSONALIZZATA, custom_type='esercizio',
                              unit_ids=['1.1'], question_text='C1?', status=RecallQuestionStatus.ANSWERED)
    q_legacy_partial = RecallQuestion(id='q_leg_part', type=RecallQuestionType.MIRATA, unit_ids=['1.1'],
                                      question_text='L1?', status=RecallQuestionStatus.ANSWERED)
    q_legacy_wrong = RecallQuestion(id='q_leg_wrong', type=RecallQuestionType.MIRATA, unit_ids=['1.1'],
                                    question_text='L2?', status=RecallQuestionStatus.ANSWERED)

    bank.questions = [q_quiz_ok, q_quiz_bad, q_quiz_dk, q_quiz_unanswered,
                      q_mirata, q_mirata_fu, q_vasta, q_custom, q_legacy_partial, q_legacy_wrong]
    bank.answers = [
        RecallAnswer(question_id='q_quiz_ok', answer_text='B', outcome='corretta'),
        RecallAnswer(question_id='q_quiz_bad', answer_text='A', outcome='sbagliata'),
        RecallAnswer(question_id='q_quiz_dk', answer_text='[Non lo so]', dont_know=True, outcome='sbagliata'),
        RecallAnswer(question_id='q_mirata', answer_text='R', evaluation='OK',
                     correttezza=90, completezza=82, attinenza=88, outcome='corretta'),
        RecallAnswer(question_id='q_mirata_fu', answer_text='R1', evaluation='Parz',
                     correttezza=70, completezza=60, attinenza=80, outcome='parziale',
                     followup_question='Approf?', followup_answer='R2', followup_evaluation='Bene',
                     followup_correttezza=92, followup_completezza=88, followup_attinenza=90),
        RecallAnswer(question_id='q_vasta', answer_text='R', evaluation='Parz',
                     correttezza=85, completezza=85, attinenza=85, outcome='corretta'),
        RecallAnswer(question_id='q_custom', answer_text='R', evaluation='OK',
                     correttezza=88, completezza=86, attinenza=40, outcome='corretta'),
        RecallAnswer(question_id='q_leg_part', answer_text='R', evaluation='Vecchia senza numeri', outcome='parziale'),
        RecallAnswer(question_id='q_leg_wrong', answer_text='R', evaluation='Vecchia errata', outcome='sbagliata'),
    ]
    recall.save_recall_bank(bank, lesson)

    # Soglia predefinita = 85
    listed = {q['id']: q for q in service.question_list(lesson)['questions']}
    assert listed['q_quiz_ok']['esito'] == 'corretta' and listed['q_quiz_ok']['punteggi'] is None
    assert listed['q_quiz_bad']['esito'] == 'sbagliata' and listed['q_quiz_bad']['punteggi'] is None
    assert listed['q_quiz_dk']['esito'] == 'sbagliata'
    assert listed['q_quiz_new']['esito'] is None and listed['q_quiz_new']['punteggi'] is None
    assert listed['q_mirata']['esito'] == 'sbagliata'  # completezza 82 < 85
    assert listed['q_mirata']['punteggi'] == {'correttezza': 90, 'completezza': 82, 'attinenza': 88}
    assert listed['q_mirata_fu']['esito'] == 'corretta'  # valgono i followup_*
    assert listed['q_mirata_fu']['punteggi'] == {'correttezza': 92, 'completezza': 88, 'attinenza': 90}
    assert listed['q_vasta']['esito'] == 'corretta'
    assert listed['q_custom']['esito'] == 'corretta'
    assert listed['q_custom']['punteggi'] == {'correttezza': 88, 'completezza': 86}  # niente attinenza
    assert listed['q_leg_part']['esito'] == 'corretta' and listed['q_leg_part']['punteggi'] is None
    assert listed['q_leg_wrong']['esito'] == 'sbagliata'

    wrong_from_list = sum(1 for q in listed.values() if q['status'] == 'answered' and q['esito'] == 'sbagliata')
    assert editing.restorable(lesson)['wrong'] == wrong_from_list == 4  # quiz_bad, quiz_dk, mirata, legacy_wrong

    # Abbassa la soglia a 80: mirata (82 >= 80) diventa corretta e restorable cala
    cfg_path = Path('config/general.yaml')
    cfg_data = yaml.safe_load(cfg_path.read_text()) if cfg_path.exists() else {}
    cfg_data.setdefault('recall', {})['correct_threshold'] = 80
    cfg_path.write_text(yaml.safe_dump(cfg_data))
    listed_80 = {q['id']: q for q in service.question_list(lesson)['questions']}
    assert listed_80['q_mirata']['esito'] == 'corretta'
    assert editing.restorable(lesson)['wrong'] == 3
    assert editing.restore_questions(lesson, 'wrong') == 3


def test_batch_status_endpoint_and_next_question_ids(api_client, lesson):
    from rt.services.lesson_service import lesson_id_for_dir
    lesson_id = lesson_id_for_dir(lesson)
    base = f'/api/v1/lessons/{lesson_id}/recall'
    bank = recall.load_recall_bank(lesson)
    qids = [q.id for q in bank.questions[:3]]
    assert len(qids) == 3

    res = api_client.post(f'{base}/questions/status', json={'question_ids': qids, 'status': 'asked'})
    assert res.status_code == 200, res.text
    assert res.json() == {'updated': 3}
    # Ripetere lo stesso stato non cambia altre righe
    assert api_client.post(f'{base}/questions/status', json={'question_ids': qids, 'status': 'asked'}).json() == {'updated': 0}

    # Stato non valido -> 422
    assert api_client.post(f'{base}/questions/status', json={'question_ids': qids, 'status': 'discarded'}).status_code == 422

    # Segna due domande come pending e limita /next a quelle due
    subset = qids[:2]
    assert api_client.post(f'{base}/questions/status', json={'question_ids': subset, 'status': 'pending'}).json() == {'updated': 2}
    seen_ids = []
    for _ in range(2):
        nxt = api_client.post(f"{base}/next?qtype=mista&question_ids={','.join(subset)}")
        assert nxt.status_code == 200, nxt.text
        qid = nxt.json()['id']
        assert qid in subset
        seen_ids.append(qid)
        # Segna risposta/asked in modo che non venga ripescata
        editing.set_question_status(lesson, qid, 'asked')
        bank_now = recall.load_recall_bank(lesson)
        target_q = next(q for q in bank_now.questions if q.id == qid)
        target_q.status = RecallQuestionStatus.ANSWERED
        recall.save_recall_bank(bank_now, lesson)

    assert set(seen_ids) == set(subset)
    empty = api_client.post(f"{base}/next?qtype=mista&question_ids={','.join(subset)}")
    assert empty.status_code == 404


def test_correct_threshold_setting_endpoint(api_client, lesson):
    assert api_client.get('/api/v1/settings/recall-rules').json()['correct_threshold'] == 85
    updated = api_client.put('/api/v1/settings/recall-votes', json={
        'votes_enabled': True, 'presave_check': True, 'auto_refill': False, 'correct_threshold': 75,
    })
    assert updated.status_code == 200, updated.text
    assert updated.json()['correct_threshold'] == 75
    assert api_client.get('/api/v1/settings/recall-rules').json()['correct_threshold'] == 75
    assert api_client.put('/api/v1/settings/recall-votes', json={
        'votes_enabled': True, 'presave_check': True, 'correct_threshold': 40,
    }).status_code == 422


