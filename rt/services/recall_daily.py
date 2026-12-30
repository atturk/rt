"""Calendario locale del ripasso, calcolato dagli esiti del banco."""
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from rt.core.lesson_lock import lesson_lock
from rt.core.models import RecallAnswer, RecallBank, RecallOutcome, RecallQuestion, RecallQuestionStatus, RecallQuestionType
from rt.db.engine import require_database
from rt.db.repositories import SettingRepository
from rt.db.session import read_scope, session_scope
from rt.pipeline.recall import (
    load_recall_bank, pending_issue_unit_ids, recall_bank_lock, repair_duplicate_ids, save_recall_bank,
)
from rt.services.errors import Conflict, NotFound
from rt.services.lesson_service import lesson_summary, list_lessons
from rt.services.preferences_service import PREFIX
from rt.services.recall_subject import _ready, question_key
from rt.storage import fs

_ENABLED_KEY = PREFIX + "recall.daily"
_POSTPONED_KEY = "recall.daily.postponed"
_INTERVALS = {"sbagliata": 1, "parziale": 3, "corretta": 7}


@dataclass(frozen=True)
class _Schedule:
    answer: RecallAnswer
    at: datetime
    outcome: RecallOutcome

    @property
    def interval_days(self) -> int:
        return _INTERVALS[self.outcome]

    @property
    def due_on(self) -> date:
        return self.at.date() + timedelta(days=self.interval_days)

    def postponed_until(self, entry: dict) -> date:
        if entry.get("answered_at") == self.answer.answered_at:
            return date.fromisoformat(entry["until"])
        return self.due_on


def _outcome(answer: RecallAnswer, question: RecallQuestion) -> RecallOutcome | None:
    if not answer.answer_text.strip() or answer.domanda_followup or (answer.rounds and not answer.evaluation):
        return None
    if answer.dont_know or answer.answer_text.strip() == "[Non lo so]":
        return "sbagliata"
    if answer.outcome is not None:
        return answer.outcome
    # I quiz delle versioni precedenti potevano avere solo il testo dell'opzione scelta.
    if (question.type == RecallQuestionType.QUIZ and question.options and question.correct_index is not None
            and 0 <= question.correct_index < len(question.options)):
        return "corretta" if answer.answer_text == question.options[question.correct_index] else "sbagliata"
    return None


def _eligible(lesson: dict) -> bool:
    return not lesson.get("is_sample") and _ready(lesson)


def _due_items(bank: RecallBank, lesson_dir: str, today: date, *,
               resume: str | None = None) -> dict[str, tuple[RecallQuestion, _Schedule]]:
    questions = {q.id: q for q in bank.questions if q.status != RecallQuestionStatus.DISCARDED and not q.da_verificare}
    resumed = questions.get(resume) if resume is not None else None
    opened_at = resumed.asked_at if resumed and resumed.status == RecallQuestionStatus.ASKED else None
    latest: dict[str, _Schedule] = {}
    for answer in bank.answers:
        question = questions.get(answer.question_id)
        if question is None or (outcome := _outcome(answer, question)) is None:
            continue
        # Ricaricando la domanda prima di aver visto la valutazione, si riprende il giro aperto.
        if opened_at and question.id == resume and answer.answered_at >= opened_at:
            continue
        try:
            at = datetime.fromisoformat(answer.answered_at)
            if at.tzinfo is not None:
                at = at.astimezone().replace(tzinfo=None)
        except (OverflowError, ValueError):
            continue
        previous = latest.get(question.id)
        if at.date() <= today and (previous is None or at >= previous.at):
            latest[question.id] = _Schedule(answer, at, outcome)
    due = {qid: schedule for qid, schedule in latest.items()
           if (today - schedule.at.date()).days >= schedule.interval_days}
    if not due:
        return {}
    blocked = pending_issue_unit_ids(lesson_dir)
    return {qid: (questions[qid], schedule) for qid, schedule in due.items()
            if not blocked.intersection(questions[qid].unit_ids)}


def _require_enabled(settings: SettingRepository) -> None:
    if settings.get(_ENABLED_KEY, True) is False:
        raise Conflict("daily_review_disabled", "Il ripasso giornaliero è disattivato. Attivalo in Impostazioni › Domande.")


def daily_review(materia: str | None = None) -> dict:
    with read_scope(require_database()) as session:
        settings = SettingRepository(session)
        if settings.get(_ENABLED_KEY, True) is False:
            return {"enabled": False, "items": []}
        postponed = settings.get(_POSTPONED_KEY, {})

    today = datetime.now().date()
    items = []
    with fs.read_snapshot():
        for lesson in list_lessons(materia=(materia or "").strip() or None):
            if not _eligible(lesson):
                continue
            path, lesson_id = lesson["path"], lesson["id"]
            bank = load_recall_bank(path)
            repair_duplicate_ids(bank)  # Il calendario non salva il banco durante la lettura.
            for qid, (question, schedule) in _due_items(bank, path, today).items():
                due_on = schedule.postponed_until(postponed.get(question_key(lesson_id, qid), {}))
                if due_on <= today:
                    items.append({
                        "lesson_id": lesson_id,
                        "lesson_title": lesson["titolo"] or lesson["argomenti"] or lesson["folder_name"],
                        "materia": lesson["materia"],
                        "question_id": qid,
                        "question_text": question.question_text,
                        "answered_on": schedule.at.date(),
                        "outcome": schedule.outcome,
                        "interval_days": schedule.interval_days,
                        "due_on": due_on,
                        "postponed": due_on > schedule.due_on,
                    })
    items.sort(key=lambda item: (item["due_on"], item["lesson_id"], item["question_id"]))
    return {"enabled": True, "items": items}


def update_daily_question(lesson_id: int, lesson_dir: str, qid: str, *, postpone: bool = False) -> RecallQuestion:
    """Ricontrolla la scadenza sotto il lock del banco prima di aprire o rinviare la domanda."""
    db = require_database()
    with read_scope(db) as session:
        _require_enabled(SettingRepository(session))
    unavailable = NotFound("daily_question_unavailable", "La domanda non è più in programma per oggi.")
    if not _eligible(lesson_summary(lesson_id, lesson_dir)):
        raise unavailable
    with lesson_lock(lesson_dir), recall_bank_lock(lesson_dir):
        bank = load_recall_bank(lesson_dir)
        repaired = repair_duplicate_ids(bank)
        now = datetime.now()
        today = now.date()
        candidate = _due_items(bank, lesson_dir, today, resume=None if postpone else qid).get(qid)
        if candidate is None:
            raise unavailable
        question, schedule = candidate
        key = question_key(lesson_id, qid)
        with session_scope(db) as session:
            settings = SettingRepository(session)
            _require_enabled(settings)
            postponed = settings.get(_POSTPONED_KEY, {})
            if postpone:
                entry = {"answered_at": schedule.answer.answered_at,
                         "until": (today + timedelta(days=1)).isoformat()}
                settings.set(_POSTPONED_KEY, {**postponed, key: entry})
            elif schedule.postponed_until(postponed.get(key, {})) > today:
                raise unavailable
            else:
                opening = question.status != RecallQuestionStatus.ASKED or not question.asked_at
                if opening:
                    question.status = RecallQuestionStatus.ASKED
                    question.asked_at = now.isoformat()
                if opening or repaired:
                    save_recall_bank(bank, lesson_dir)
        return question
