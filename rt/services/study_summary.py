"""Riepilogo dello studio di un gruppo o di una selezione di lezioni.

Serve al pannello «i» dei gruppi e ai dettagli della selezione: attività per giorno
(unità diventate apprese e risposte ai ripassi), esiti dei ripassi, domande sbagliate da
riprendere, prossima unità da studiare e una stima della fine basata sul ritmo reale.

La stima usa il ritmo di calendario (unità apprese diviso giorni di calendario della
finestra), non per giorno di studio: così tiene già conto dei giorni in cui le lezioni del
gruppo non si studiano affatto. Con pochi dati non si stima niente.
"""
from __future__ import annotations

import logging
import math
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional

from sqlalchemy import select

LOG = logging.getLogger(__name__)

LEARNED = "appreso"
IGNORED = "ignorata"
HEATMAP_DAYS = 371  # 53 settimane: la griglia annuale parte sempre da un lunedì
CHART_WEEKS = 12
# Soglie minime per una stima: almeno queste unità apprese e questi giorni attivi nelle
# ultime 8 settimane; sotto, il pannello dice che i dati non bastano.
MIN_LEARNED = 5
MIN_ACTIVE_DAYS = 3
MAX_ETA_DAYS = 730


def _local_day(value: Optional[datetime]) -> Optional[date]:
    """status_at nel database è UTC senza fuso; il giorno è quello locale."""
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone().date()


def _answer_day(value: str) -> Optional[date]:
    """answered_at è ISO in ora locale (a volte con il fuso)."""
    try:
        parsed = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone()
    return parsed.date()


def _outline_units(lesson_dir: str) -> List[Dict[str, str]]:
    from rt.pipeline.outline import load_outline
    try:
        outline = load_outline(lesson_dir)
    except (OSError, ValueError):
        return []
    return [{"id": unit.id, "title": unit.title} for macro in outline.macro_sections for unit in macro.units]


def _study_rows(lesson_ids: Iterable[int]) -> Dict[int, Dict[str, Any]]:
    from rt.db.engine import get_database
    from rt.db.models import StudyUnit
    from rt.db.session import read_scope
    db = get_database()
    result: Dict[int, Dict[str, Any]] = {}
    if db is None:
        return result
    with read_scope(db) as session:
        for row in session.scalars(select(StudyUnit).where(StudyUnit.lesson_id.in_(list(lesson_ids)))):
            result.setdefault(row.lesson_id, {})[row.unit_id] = (row.status, row.status_at, row.last_read_at)
    return result


def forecast(learned_days: List[Optional[date]], remaining: int, active_days: set, today: date) -> Dict[str, Any]:
    """Stima della fine dal ritmo delle ultime 4 e 8 settimane (di calendario).

    learned_days: il giorno in cui ogni unità ora appresa lo è diventata (None se non si sa).
    active_days: giorni con unità apprese o risposte ai ripassi su queste lezioni.
    """
    if remaining <= 0:
        return {"status": "done", "remaining": 0}
    start56, start28 = today - timedelta(days=55), today - timedelta(days=27)
    n56 = sum(1 for d in learned_days if d is not None and start56 <= d <= today)
    n28 = sum(1 for d in learned_days if d is not None and start28 <= d <= today)
    active56 = sum(1 for d in active_days if start56 <= d <= today)
    active28 = sum(1 for d in active_days if start28 <= d <= today)
    # Se lo studio è cominciato da poco, la finestra parte dal primo giorno attivo (almeno
    # 14 giorni), altrimenti le settimane prima dell'inizio abbasserebbero il ritmo.
    first = min((d for d in active_days if d >= start56), default=None)
    span56 = max(14, (today - first).days + 1) if first else 56
    span56 = min(span56, 56)
    span28 = min(28, span56)
    base = {"status": "few_data", "remaining": remaining, "active_days_per_week": round(active28 / span28 * 7, 1)}
    if n56 < MIN_LEARNED or active56 < MIN_ACTIVE_DAYS:
        return base
    rate56 = n56 / span56
    rate28 = n28 / span28
    # Il ritmo recente conta di più, ma una settimana ferma non azzera la stima.
    rate = 0.6 * rate28 + 0.4 * rate56 if n28 else 0.5 * rate56
    if rate <= 0:
        return base
    days = math.ceil(remaining / rate)
    fast, slow = max(rate28, rate56), min(r for r in (rate28, rate56, rate) if r > 0)
    days_min, days_max = math.ceil(remaining / fast), math.ceil(remaining / slow)
    if days > MAX_ETA_DAYS:
        return {**base, "status": "far", "per_week": round(rate * 7, 1)}
    return {**base, "status": "ok", "per_week": round(rate * 7, 1),
            "eta": (today + timedelta(days=days)).isoformat(),
            "eta_min": (today + timedelta(days=days_min)).isoformat(),
            "eta_max": (today + timedelta(days=min(days_max, MAX_ETA_DAYS))).isoformat()}


def _weekly_cumulative(learned_days: List[Optional[date]], today: date) -> List[Dict[str, Any]]:
    """Unità apprese (fra quelle apprese oggi) alla fine di ognuna delle ultime settimane."""
    points = []
    for back in range(CHART_WEEKS - 1, -1, -1):
        end = today - timedelta(days=7 * back)
        points.append({"date": end.isoformat(),
                       "learned": sum(1 for d in learned_days if d is None or d <= end)})
    return points


def _learned_statuses() -> set:
    """Appresa più gli stati personalizzati con «Considera come appresa»."""
    from rt.core.config import read_config
    statuses = getattr(read_config().ui, "study_statuses", []) or []
    return {LEARNED} | {s.id for s in statuses if getattr(s, "appresa", False)}


def build_summary(lesson_ids: List[int], today: Optional[date] = None) -> Dict[str, Any]:
    from rt.core.config import read_config
    from rt.core.models import RecallQuestionStatus
    from rt.services import study_sessions
    from rt.pipeline.recall import load_recall_bank
    from rt.services.lesson_service import LessonNotFound, resolve_lesson_dir
    from rt.services.pipeline_service import lesson_title
    from rt.services.recall_editing import question_outcome_and_scores

    today = today or date.today()
    threshold = read_config().recall.correct_threshold
    ids = list(dict.fromkeys(lesson_ids))
    dirs: Dict[int, str] = {}
    for lesson_id in ids:
        try:
            dirs[lesson_id] = resolve_lesson_dir(lesson_id)
        except LessonNotFound:
            continue
    rows = _study_rows(dirs)
    learned_statuses = _learned_statuses()
    heat_start = today - timedelta(days=HEATMAP_DAYS - 1)
    activity: Dict[date, Dict[str, int]] = {}
    learned_days: List[Optional[date]] = []
    remaining = 0
    lessons_out: List[Dict[str, Any]] = []
    wrong: List[Dict[str, Any]] = []
    answered = correct = wrong_total = answers_total = 0
    for lesson_id, lesson_dir in dirs.items():
        units = _outline_units(lesson_dir)
        titles = {u["id"]: u["title"] for u in units}
        states = rows.get(lesson_id, {})
        next_unit = None
        last_at = None
        for unit in units:
            status, status_at, read_at = states.get(unit["id"], ("da-imparare", None, None))
            if status in learned_statuses:
                day = _local_day(status_at)
                learned_days.append(day)
                if day and day >= heat_start:
                    activity.setdefault(day, {"units": 0, "answers": 0})["units"] += 1
            elif status != IGNORED:
                remaining += 1
                if next_unit is None:
                    next_unit = unit
            for value in (status_at, read_at):
                if value is not None and (last_at is None or value > last_at):
                    last_at = value
        title = lesson_title(lesson_dir)
        lessons_out.append({"lesson_id": lesson_id, "next_unit_id": next_unit["id"] if next_unit else None,
                            "next_unit_title": next_unit["title"] if next_unit else None,
                            "last_at": last_at.replace(tzinfo=timezone.utc) if last_at else None,
                            "title": title})
        try:
            bank = load_recall_bank(lesson_dir)
        except Exception:  # noqa: BLE001 - un pool illeggibile non deve rompere il riepilogo
            LOG.warning("Pool domande illeggibile per %s", lesson_dir, exc_info=True)
            continue
        for answer in bank.answers:
            answers_total += 1
            day = _answer_day(answer.answered_at)
            if day and day >= heat_start:
                activity.setdefault(day, {"units": 0, "answers": 0})["answers"] += 1
        blocked = _blocked_units(lesson_dir)
        for question in bank.questions:
            # Anche le sbagliate già rimesse da porre (ripasso iniziato e non finito) restano
            # da riprendere finché l'ultima risposta non è corretta; le scartate no.
            if question.status == RecallQuestionStatus.DISCARDED:
                continue
            outcome, _ = question_outcome_and_scores(bank, question, threshold=threshold)
            if outcome is None:
                continue
            answered += 1
            if outcome == "corretta":
                correct += 1
                continue
            wrong_total += 1
            if blocked.intersection(question.unit_ids):
                continue  # in attesa della Verifica: il ripasso non la proporrebbe
            last = max((a.answered_at for a in bank.answers if a.question_id == question.id), default=None)
            unit_id = question.unit_ids[0] if question.unit_ids else ""
            wrong.append({"lesson_id": lesson_id, "question_id": question.id, "unit_id": unit_id,
                          "unit_title": titles.get(unit_id, ""), "lesson_title": title,
                          "question_text": question.question_text, "answered_at": last})
    active_days = {d for d, v in activity.items() if v["units"] or v["answers"]}
    # La prossima unità: della lezione studiata più di recente fra quelle non finite,
    # altrimenti della prima lezione non finita (in ordine di data, come nella selezione).
    pending = [item for item in lessons_out if item["next_unit_id"]]
    started = [item for item in pending if item["last_at"]]
    pick = max(started, key=lambda item: item["last_at"]) if started else (pending[0] if pending else None)
    wrong.sort(key=lambda item: item["answered_at"] or "", reverse=True)
    return {
        "days": [{"date": d.isoformat(), **v} for d, v in sorted(activity.items())],
        "heatmap_start": heat_start.isoformat(),
        "today": today.isoformat(),
        "active_days": len(active_days),
        "streak": _streak(active_days, today),
        "weekly": _weekly_cumulative(learned_days, today),
        "forecast": forecast(learned_days, remaining, active_days, today),
        "recall": {"answers": answers_total, "answered_questions": answered, "correct": correct,
                   "wrong": wrong_total},
        "wrong": wrong,
        "time": study_sessions.time_totals(dirs.values()),
        "next_unit": ({"lesson_id": pick["lesson_id"], "unit_id": pick["next_unit_id"],
                       "unit_title": pick["next_unit_title"], "lesson_title": pick["title"]} if pick else None),
    }


def _streak(active_days: set, today: date) -> int:
    """Giorni attivi di fila fino a oggi (o fino a ieri, se oggi non si è ancora studiato)."""
    day = today if today in active_days else today - timedelta(days=1)
    count = 0
    while day in active_days:
        count += 1
        day -= timedelta(days=1)
    return count


def _blocked_units(lesson_dir: str) -> set:
    """Unità le cui domande il ripasso non propone (segnalazioni da decidere nella Verifica)."""
    from rt.pipeline.recall import pending_issue_unit_ids
    try:
        return pending_issue_unit_ids(lesson_dir)
    except Exception:  # noqa: BLE001 - un registro illeggibile non deve rompere il riepilogo
        LOG.warning("Segnalazioni illeggibili per %s", lesson_dir, exc_info=True)
        return set()


def restore_wrong(lesson_ids: List[int], keys: Optional[List[str]] = None) -> List[str]:
    """Rimette fra quelle da porre le domande sbagliate delle lezioni (o solo quelle indicate
    come "<id lezione>:<id domanda>") e ne restituisce le chiavi, per il ripasso mirato."""
    from rt.core.config import read_config
    from rt.core.models import RecallQuestionStatus
    from rt.pipeline.recall import load_recall_bank, recall_bank_lock, save_recall_bank
    from rt.services.lesson_service import LessonNotFound, resolve_lesson_dir
    from rt.services.recall_editing import question_outcome_and_scores

    threshold = read_config().recall.correct_threshold
    wanted: Optional[Dict[int, set]] = None
    if keys is not None:
        wanted = {}
        for key in keys:
            lesson, _, question = key.partition(":")
            if lesson.isdigit() and question:
                wanted.setdefault(int(lesson), set()).add(question)
    restored: List[str] = []
    for lesson_id in dict.fromkeys(lesson_ids):
        if wanted is not None and lesson_id not in wanted:
            continue
        try:
            lesson_dir = resolve_lesson_dir(lesson_id)
        except LessonNotFound:
            continue
        with recall_bank_lock(lesson_dir):
            bank = load_recall_bank(lesson_dir)
            changed = False
            blocked = _blocked_units(lesson_dir)
            for question in bank.questions:
                if wanted is not None and question.id not in wanted[lesson_id]:
                    continue
                if blocked.intersection(question.unit_ids):
                    continue  # in attesa della Verifica: il ripasso non la proporrebbe
                if question.status == RecallQuestionStatus.ANSWERED:
                    if question_outcome_and_scores(bank, question, threshold=threshold)[0] != "sbagliata":
                        continue
                    question.status = RecallQuestionStatus.PENDING
                    changed = True
                elif question.status not in (RecallQuestionStatus.PENDING, RecallQuestionStatus.ASKED):
                    continue  # scartate: fuori dal ripasso
                elif wanted is None:
                    continue  # senza chiavi si riprendono solo le sbagliate già risposte
                restored.append(f"{lesson_id}:{question.id}")
            if changed:
                save_recall_bank(bank, lesson_dir)
    return restored
