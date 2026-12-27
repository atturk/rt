"""Regole dai voti per tipo e materia, aggiornate solo su richiesta o all'inizio del job."""
import json
import logging
import os
from types import SimpleNamespace
from datetime import datetime
from pydantic import BaseModel, Field
from rt.core.config import load_config
from rt.core.filelock import file_lock
from rt.storage import fs

_LOG = logging.getLogger(__name__)


class DistilledRules(BaseModel):
    rules: list[str] = Field(max_length=8)


class RuleCheck(BaseModel):
    rejected: list[int] = Field(default_factory=list)


class DuplicateCheck(BaseModel):
    rejected: list[int] = Field(default_factory=list, description="Indici delle domande NUOVE da scartare, da zero")


DUPLICATE_SYSTEM = (
    "Ricevi domande ESISTENTI di una lezione e domande NUOVE dello stesso tipo. Scarta una domanda nuova solo se "
    "chiede la stessa conoscenza (la stessa risposta attesa) di una domanda esistente o di una nuova che la precede "
    "nell'elenco, anche con parole diverse o nel verso opposto della stessa relazione. Domande sullo stesso argomento "
    "che chiedono cose diverse restano. Restituisci DuplicateCheck con gli indici delle nuove da scartare.")
# Testo massimo delle domande esistenti passate al controllo (le più recenti).
MAX_EXISTING_CHARS = 12000


def path():
    return os.path.join(load_config().telegram.state_dir, 'recall_rules.json')


def load():
    if not fs.isfile(path()):
        return {}
    with fs.open(path(), encoding='utf-8') as stream:
        return json.load(stream)


def _save(data):
    from rt.pipeline.recall import _atomic_write
    fs.makedirs(os.path.dirname(path()), exist_ok=True)
    _atomic_write(path(), data)


def votes(qtype, subject):
    from rt.pipeline.recall import _load_fewshot, fewshot_history
    return [r for r in fewshot_history(_load_fewshot().get(qtype, [])) if r.get('subject', '') == subject]


def update(qtype, subject, *, manual=False, mock=False):
    from rt.llm.client import LLMClient
    row = load().get(qtype, {}).get(subject, {})
    history = votes(qtype, subject)
    new = [v for v in history if v.get('voted_at', '') > row.get('processed_at', '')]
    if not manual and (row.get('manual') or len(new) < 5):
        return row.get('rules', [])
    if not history:
        return row.get('rules', [])
    watermark = max(v.get('voted_at', '') for v in history)
    client = LLMClient(force_mock=mock)
    if client.force_mock:
        rules = ['Formula una domanda chiara e pertinente alla propria unità.']
    else:
        result = client.call_structured(
            system_prompt='Riassumi i voti in massimo 8 regole brevi di forma e livello. Non importare contenuti o scenari degli esempi. Restituisci DistilledRules.',
            prompt=json.dumps({'tipo': qtype, 'materia': subject, 'voti': [
                {k: v[k] for k in ('question_text', 'vote', 'reasons', 'comment') if v.get(k)} for v in history]},
                ensure_ascii=False),
            response_model=DistilledRules, job_name='recall')
        rules = [r.strip() for r in result.rules if r.strip()][:8]
    with file_lock(fs.lock_path(path() + '.lock')):
        data = load()
        current = data.get(qtype, {}).get(subject, {})
        # Una modifica manuale arrivata durante la chiamata prevale sull'automatico.
        if not manual and current.get('manual'):
            return current.get('rules', [])
        data.setdefault(qtype, {})[subject] = {'rules': rules, 'updated_at': datetime.now().isoformat(),
            'processed_at': watermark, 'manual': False}
        _save(data)
    return rules


def edit(qtype, subject, rules):
    with file_lock(fs.lock_path(path() + '.lock')):
        data = load()
        row = data.setdefault(qtype, {}).setdefault(subject, {})
        row.update(rules=[r.strip() for r in rules if r.strip()][:8], manual=True)
        _save(data)


def prepare(qtype, lesson_dir, *, mock=False):
    from rt.services.recall_context import lesson_context
    if not load_config().recall.votes_enabled:
        return []
    subject = lesson_context(lesson_dir).get('materia', '')
    try:
        return update(qtype, subject, mock=mock)
    except Exception as exc:  # un modello che sbaglia il JSON non ferma la generazione
        from rt.llm.cancel import RunCancelled
        from rt.llm.errors import DeferredCall, DeferredPhase
        if isinstance(exc, (RunCancelled, DeferredCall, DeferredPhase)):
            raise
        _LOG.warning("Regole dai voti non aggiornate (%s, %s): %s", qtype, subject, exc)
        return load().get(qtype, {}).get(subject, {}).get('rules', [])


def block(rules):
    return ('REGOLE DAI VOTI (forma e livello):\n' + '\n'.join('- ' + r for r in rules) + '\n\n') if rules else ''


def filter_group(questions, rules, *, mock=False, summary=None, lesson_dir=None):
    cfg = load_config().recall
    if not questions or not rules or not cfg.votes_enabled or not cfg.presave_check or mock:
        return questions
    from rt.llm.client import LLMClient
    from rt.llm.cancel import RunCancelled
    try:
        result = LLMClient(force_mock=False).call_structured(
            system_prompt='Confronta le domande con le regole. Scarta solo violazioni chiare; restituisci RuleCheck con gli indici da scartare, a partire da zero.',
            prompt=json.dumps({'regole': rules, 'domande': [q.model_dump(mode='json') for q in questions]}, ensure_ascii=False),
            response_model=RuleCheck, job_name='recall', lesson_dir=lesson_dir)
    except (RunCancelled,):
        raise
    except Exception as exc:  # controllo non riuscito: le domande generate si tengono
        from rt.llm.errors import DeferredCall, DeferredPhase
        if isinstance(exc, (DeferredCall, DeferredPhase)):
            raise
        _LOG.warning("Controllo prima di salvare non riuscito: %s", exc)
        return questions
    rejected = set(i for i in result.rejected if 0 <= i < len(questions))
    if summary is not None:
        summary['presave_discarded'] = summary.get('presave_discarded', 0) + len(rejected)
    return [q for i, q in enumerate(questions) if i not in rejected]


def filter_duplicates(questions, existing, *, mock=False, summary=None, lesson_dir=None, unit_id=None):
    """Toglie le domande nuove che chiedono la stessa cosa di un'altra (nuova o già nel pool).

    Le unità si generano in parallelo e ciascuna vede solo le proprie domande: i doppioni tra
    unità vicine (stesso concetto ripreso) si trovano solo qui. Se il controllo fallisce si tiene tutto.
    """
    if mock or not questions or (len(questions) < 2 and not existing):
        return questions
    if os.environ.get('RT_RECALL_DUPLICATE_CHECK') == '0':  # i test che contano le chiamate lo spengono
        return questions
    kept, total = [], 0
    for text in reversed(existing):
        total += len(text)
        if total > MAX_EXISTING_CHARS:
            break
        kept.append(text)
    from rt.llm.client import LLMClient
    from rt.llm.cancel import RunCancelled
    try:
        # Chiamata immediata anche con la modalità batch: un controllo da pochi centesimi di
        # millesimo non deve sospendere la generazione in attesa del provider.
        result = LLMClient(force_mock=False, interactive=True).call_structured(
            system_prompt=DUPLICATE_SYSTEM,
            prompt=json.dumps({'esistenti': list(reversed(kept)),
                               'nuove': [f'{i}. {q.question_text}' for i, q in enumerate(questions)]}, ensure_ascii=False),
            response_model=DuplicateCheck, job_name='recall', unit_id=unit_id, lesson_dir=lesson_dir)
    except RunCancelled:
        raise
    except Exception as exc:  # controllo non riuscito: le domande generate si tengono
        from rt.llm.errors import DeferredCall, DeferredPhase
        if isinstance(exc, (DeferredCall, DeferredPhase)):
            raise
        _LOG.warning("Controllo dei doppioni non riuscito: %s", exc)
        return questions
    rejected = set(i for i in result.rejected if 0 <= i < len(questions))
    if summary is not None and rejected:
        summary['local_discarded'] = summary.get('local_discarded', 0) + len(rejected)
    return [q for i, q in enumerate(questions) if i not in rejected]


class GuessItem(BaseModel):
    n: int
    scelta: int = Field(ge=0, le=3)
    indizio: str = ""


class GuessCheck(BaseModel):
    risposte: list[GuessItem] = Field(default_factory=list)


class QuizCheck(BaseModel):
    n: int
    scelta: int = Field(ge=0, le=3)
    altre_corrette: list[int] = Field(default_factory=list)


class QuizChecks(BaseModel):
    risposte: list[QuizCheck] = Field(default_factory=list)


class RewrittenQuiz(BaseModel):
    n: int
    options: list[str] = Field(min_length=4, max_length=4, description="La corretta in options[0]")
    pregenerated_material: str = Field(min_length=1)


class RewrittenQuizzes(BaseModel):
    items: list[RewrittenQuiz] = Field(default_factory=list)


GUESS_SYSTEM = (
    "Vedi SOLO le quattro opzioni di alcuni quiz, non le domande. Per ciascun quiz indovina quale opzione è la "
    "corretta usando la forma (tono, prudenza, assoluti, lunghezza, coerenza interna, opzioni a specchio, quella che "
    "sembra vera da sola). Restituisci GuessCheck: per ogni quiz n, scelta (0-3) e l'indizio usato in poche parole.")

REWRITE_SYSTEM = (
    "Sei un docente universitario. Chi vedeva solo le opzioni di questi quiz ha indovinato la risposta corretta: "
    "ti indico l'indizio che ha usato. Riscrivi le quattro opzioni di ciascun quiz. La domanda resta; la corretta resta "
    "corretta (puoi accorciarla o renderla più neutra senza cambiarne il senso) e va in options[0]. I tre distrattori "
    "sono rifatti. Il modo migliore: affermazioni VERE della stessa lezione che però non rispondono a questa domanda "
    "(un altro meccanismo, un'altra sede, un altro effetto), così chi non legge la domanda non può riconoscere la "
    "corretta come l'unica vera; in alternativa confusioni tipiche, sbagliate nel contenuto. Niente coppie a specchio "
    "(un'opzione e il suo contrario). Tutte "
    "coerenti al loro interno, con lo stesso tono, la stessa prudenza e la stessa lunghezza della corretta, senza "
    "assoluti che non ha anche la corretta e senza essere la corretta con un solo elemento cambiato. Opzioni brevi "
    "(di norma 2-15 parole) che senza la domanda non si riconoscono vere. pregenerated_material spiega perché la "
    "corretta è giusta e perché ciascuna delle altre è sbagliata, citandole per contenuto (mai per lettera o posizione), "
    "con una breve citazione dell'unità. Usa solo il testo dell'unità. Restituisci RewrittenQuizzes con n e i campi.")


VERIFY_SYSTEM = (
    "Sei un docente esperto della materia. Per ogni quiz (domanda e quattro opzioni) indica l'opzione corretta e, in "
    "altre_corrette, gli indici di altre opzioni che sarebbero anch'esse una risposta accettabile alla domanda secondo il "
    "testo dell'unità. Restituisci QuizChecks.")


def _llm_call(**kwargs):
    from rt.llm.client import LLMClient
    return LLMClient(force_mock=False, interactive=True).call_structured(job_name='recall', **kwargs)


def rewrite_guessable(questions, unit_text, *, mock=False, summary=None, lesson_dir=None, unit_id=None):
    """Quiz che si indovinano guardando solo le opzioni: le opzioni si riscrivono una volta.

    Prova del 27/12: con le sole opzioni un modello indovinava più della metà dei quiz. Un quiz
    riscritto che non supera i controlli locali resta com'era. Se una chiamata fallisce si tiene tutto.
    """
    quizzes = [q for q in questions if getattr(q, 'type', None) == 'quiz' or getattr(getattr(q, 'type', None), 'value', None) == 'quiz']
    if mock or not quizzes or os.environ.get('RT_RECALL_GUESS_CHECK') == '0' or not load_config().recall.quiz_rewrite_check:
        return questions
    from rt.llm.cancel import RunCancelled
    from rt.llm.errors import DeferredCall, DeferredPhase
    try:
        guess = _llm_call(system_prompt=GUESS_SYSTEM, response_model=GuessCheck, unit_id=unit_id, lesson_dir=lesson_dir,
            prompt=json.dumps([{'n': i, 'opzioni': q.options} for i, q in enumerate(quizzes)], ensure_ascii=False))
        guessed = {g.n: g.indizio for g in guess.risposte if 0 <= g.n < len(quizzes) and g.scelta == quizzes[g.n].correct_index}
        if not guessed:
            return questions
        rewritten = _llm_call(system_prompt=REWRITE_SYSTEM, response_model=RewrittenQuizzes, unit_id=unit_id, lesson_dir=lesson_dir,
            prompt=json.dumps({'unita': unit_text, 'quiz': [
                {'n': n, 'domanda': quizzes[n].question_text, 'corretta': quizzes[n].options[quizzes[n].correct_index],
                 'opzioni_attuali': quizzes[n].options, 'indizio_usato': hint} for n, hint in guessed.items()]}, ensure_ascii=False))
    except RunCancelled:
        raise
    except (DeferredCall, DeferredPhase):
        return questions
    except Exception as exc:
        _LOG.warning("Controllo dei quiz indovinabili non riuscito: %s", exc)
        return questions
    from rt.core.models import GeneratedRecallQuestion
    from rt.pipeline.recall import shuffle_quiz_options
    from rt.pipeline.recall_checks import question_issue
    candidates = {}
    for item in rewritten.items:
        if item.n not in guessed:
            continue
        original = quizzes[item.n]
        candidate = {'type': 'quiz', 'question_text': original.question_text, 'options': [o.strip() for o in item.options],
                     'correct_index': 0, 'pregenerated_material': item.pregenerated_material.strip()}
        try:
            GeneratedRecallQuestion.model_validate(candidate)
        except Exception:
            continue
        if question_issue(candidate, unit_text):
            continue
        shuffled = shuffle_quiz_options(SimpleNamespace(type=original.type, options=list(candidate['options']), correct_index=0))
        candidates[item.n] = (candidate, shuffled)
    if not candidates:
        return questions
    # Con distrattori nuovi una seconda opzione può diventare accettabile: si tiene la riscrittura solo se un
    # controllo indipendente trova la stessa corretta e nessun'altra.
    try:
        checks = _llm_call(system_prompt=VERIFY_SYSTEM, response_model=QuizChecks, unit_id=unit_id, lesson_dir=lesson_dir,
            prompt=json.dumps({'unita': unit_text, 'quiz': [{'n': n, 'domanda': quizzes[n].question_text, 'opzioni': sh.options}
                                                            for n, (_, sh) in candidates.items()]}, ensure_ascii=False))
    except RunCancelled:
        raise
    except Exception as exc:
        _LOG.warning("Verifica dei quiz riscritti non riuscita: %s", exc)
        return questions
    changed = 0
    for check in checks.risposte:
        if check.n not in candidates:
            continue
        candidate, shuffled = candidates.pop(check.n)
        if check.scelta != shuffled.correct_index or any(i != check.scelta for i in check.altre_corrette):
            continue
        original = quizzes[check.n]
        original.options, original.correct_index = shuffled.options, shuffled.correct_index
        original.pregenerated_material = candidate['pregenerated_material']
        changed += 1
    if summary is not None and changed:
        summary['quiz_rewritten'] = summary.get('quiz_rewritten', 0) + changed
    return questions


def view():
    from rt.pipeline.recall import _load_fewshot, fewshot_history
    cfg = load_config().recall
    data = load()
    rows = []
    for qtype, saved in _load_fewshot().items():
        history = fewshot_history(saved)
        for subject in dict.fromkeys(v.get('subject', '') for v in history):
            rows.append({'type': qtype, 'subject': subject, 'votes': sum(v.get('subject', '') == subject for v in history),
                         'rules': [], 'updated_at': None, **data.get(qtype, {}).get(subject, {})})
    return {'votes_enabled': cfg.votes_enabled, 'presave_check': cfg.presave_check,
            'auto_refill': cfg.auto_refill, 'correct_threshold': cfg.correct_threshold, 'groups': rows}


def settings(votes_enabled, presave_check, auto_refill=None, correct_threshold=None):
    from rt.services.config_service import general_config_path, read_yaml, write_yaml_atomic
    target = general_config_path()
    with file_lock(str(target) + '.lock'):
        data = read_yaml(target)
        updates = dict(votes_enabled=votes_enabled, presave_check=presave_check)
        if auto_refill is not None:
            updates['auto_refill'] = auto_refill
        if correct_threshold is not None:
            updates['correct_threshold'] = int(correct_threshold)
        data.setdefault('recall', {}).update(updates)
        write_yaml_atomic(target, data)
    return view()
