"""
Sessioni di studio della bussola: lo studente fissa un tratto continuo di unità (un blocco di
lavoro senza pause), alla fine c'è una pausa facoltativa; RT misura il tempo attivo di lettura
e stima i tempi delle unità.

Stato per lezione in study_sessions.json; i ritmi di lettura validi di tutte le lezioni (per la
stima «il tuo ritmo») in tempi-lettura.json nella cartella dati.

Regole (decise con lo studente):
- una sessione per lezione; finisce quando ogni unità ha ricevuto uno stato durante la sessione
  (le unità ignorate o con stati «Salta in Studio» non appresi, già segnate prima, non contano);
- con la pausa, a sessione finita la pausa è «pronta» (bussola gialla) per 3 ore; poi sparisce;
- tempi: solo tempo attivo inviato dallo Studio; ritmi fuori da 10–600 parole/min scartati (velocità impostata 15–600), mediana;
  stima generale = parole ÷ velocità impostata; «il tuo ritmo» dopo 8 unità valide in 2 lezioni;
  il ritmo della lezione pesa n/(n+3) sul ritmo di base;
- riepilogo della lezione quando tutte le unità che contano sono apprese (o stato equivalente).
"""
from __future__ import annotations

import json
import logging
import os
import statistics
import threading
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional

from rt.core.filelock import file_lock
from rt.core.lesson_paths import lesson_path
from rt.services import study_changes, study_files

LOG = logging.getLogger(__name__)
FILENAME = "study_sessions.json"
GLOBAL_FILENAME = "tempi-lettura.json"
DEFAULT_WPM = 180
MIN_WPM, MAX_WPM = 10, 600  # tempi misurati: un po' sotto il minimo impostabile
MIN_SPEED = 15
GLOBAL_MIN_UNITS, GLOBAL_MIN_LESSONS = 8, 2
LESSON_PRIOR = 3  # con 3 unità della lezione il suo ritmo pesa metà
PAUSE_READY_HOURS = 3
MAX_HEARTBEAT = 120  # secondi accettati per singolo invio
MAX_SAMPLES = 2000
LEARNED = "appreso"
IGNORED = "ignorata"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value else None


def _parse(value: Any) -> Optional[datetime]:
    if not value:
        return None
    try:
        out = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return out if out.tzinfo else out.replace(tzinfo=timezone.utc)


# ---------------------------------------------------------------- file

def _path(lesson_dir: str) -> str:
    return lesson_path(lesson_dir, FILENAME)


def _lock(lesson_dir: str):
    return study_files.lock(_path(lesson_dir))


def _load(lesson_dir: str) -> Dict[str, Any]:
    data = study_files.read_json(_path(lesson_dir))
    if not isinstance(data, dict):
        data = {}
    data.setdefault("session", None)
    data["history"] = [h for h in data.get("history") or [] if isinstance(h, dict)]
    data["unit_seconds"] = {k: float(v) for k, v in (data.get("unit_seconds") or {}).items()
                            if isinstance(v, (int, float))}
    data.setdefault("summary_seen_at", None)
    if (data.get("times_version") or 1) < RATE_VERSION:
        data["times_version"] = RATE_VERSION
        data["legacy_rate_units"] = sorted(data["unit_seconds"])
    return data


def _save(lesson_dir: str, data: Dict[str, Any]) -> None:
    study_files.write_json(_path(lesson_dir), {"version": 1, **data}, indent=1)


def _global_path() -> str:
    from rt.core import paths
    return os.path.join(paths.data_dir(), GLOBAL_FILENAME)


def _load_global() -> List[Dict[str, Any]]:
    try:
        with open(_global_path(), encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return []
    rows = data.get("samples") if isinstance(data, dict) else None
    return [r for r in rows or [] if isinstance(r, dict) and isinstance(r.get("wpm"), (int, float))]


def _save_global_sample(lesson_id: int, unit_id: str, wpm: Optional[float]) -> None:
    path = _global_path()
    with file_lock(path + ".lock"):
        rows = [r for r in _load_global() if not (r.get("lesson_id") == lesson_id and r.get("unit_id") == unit_id)]
        if wpm is not None:
            rows.append({"lesson_id": lesson_id, "unit_id": unit_id, "wpm": round(wpm, 1), "at": _iso(_now()), "v": RATE_VERSION})
        rows = rows[-MAX_SAMPLES:]
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "samples": rows}, f, ensure_ascii=False)
        os.replace(tmp, path)


# ---------------------------------------------------------------- lezione

def _units(lesson_dir: str) -> List[Dict[str, Any]]:
    """Unità nell'ordine della lezione, con il numero di parole."""
    from rt.pipeline.ledger import load_resolved_draft
    try:
        draft = load_resolved_draft(lesson_dir)
    except Exception:  # noqa: BLE001 - lezione senza rielaborazione: nessuna unità
        return []
    return [{"id": u.unit_id, "words": len((u.content or "").split())} for u in draft.units]


def _progress(lesson_id: int) -> Dict[str, Dict[str, Any]]:
    from rt.services.study_progress_service import list_units
    return {row["unit_id"]: row for row in list_units(lesson_id)}


def _status_sets() -> tuple[set, set]:
    """(stati che non contano, stati che valgono come appresa)."""
    from rt.services.study_progress_service import custom_statuses
    out_of_count, learned = {IGNORED}, {LEARNED}
    for s in custom_statuses():
        if not isinstance(s, dict) or "id" not in s:
            continue
        if s.get("appresa"):
            learned.add(s["id"])
        elif s.get("salta"):
            out_of_count.add(s["id"])
    return out_of_count, learned


def _preference(name: str, default):
    try:
        from rt.services.preferences_service import list_preferences
        value = list_preferences().get(name, default)
    except Exception:  # noqa: BLE001
        return default
    return default if value is None else value


# ---------------------------------------------------------------- tempi

# Fino alla 4.3.15b6 il tempo con RT accanto ad Anki o a un'altra app non si contava: i ritmi
# misurati allora sono troppo veloci. Le stime usano solo i campioni presi dopo (v 2); i tempi restano.
RATE_VERSION = 2


def _rate_rows() -> List[Dict[str, Any]]:
    return [r for r in _load_global() if (r.get("v") or 1) >= RATE_VERSION]


def _wpm(words: int, seconds: float) -> Optional[float]:
    if words <= 0 or seconds <= 0:
        return None
    value = words / (seconds / 60.0)
    return value if MIN_WPM <= value <= MAX_WPM else None


def _lesson_samples(data, units, progress) -> List[float]:
    words = {u["id"]: u["words"] for u in units}
    out = []
    old = set(data.get("legacy_rate_units") or [])
    for uid, seconds in data["unit_seconds"].items():
        if uid in old:
            continue
        status = (progress.get(uid) or {}).get("status") or "da-imparare"
        if uid in words and status != "da-imparare":
            value = _wpm(words[uid], seconds)
            if value is not None:
                out.append(value)
    return out


def _rates(lesson_id: int, data, units, progress) -> Dict[str, Any]:
    try:
        speed = int(_preference("study.velocita-lettura", DEFAULT_WPM))
    except (TypeError, ValueError):
        speed = DEFAULT_WPM
    speed = min(max(speed, MIN_SPEED), MAX_WPM)
    base, source = float(speed), "impostata"
    if _preference("study.stime-dinamiche", True) is False:
        return {"wpm": round(base, 1), "source": source, "speed": speed, "lesson_samples": 0}
    lesson = _lesson_samples(data, units, progress)
    others = [r for r in _rate_rows() if r.get("lesson_id") != lesson_id]
    everything = [float(r["wpm"]) for r in others] + lesson
    lessons = len({r.get("lesson_id") for r in others}) + (1 if lesson else 0)
    if len(everything) >= GLOBAL_MIN_UNITS and lessons >= GLOBAL_MIN_LESSONS:
        base, source = float(statistics.median(everything)), "tuo-ritmo"
    rate = base
    if lesson:
        n = len(lesson)
        rate = (n * statistics.median(lesson) + LESSON_PRIOR * base) / (n + LESSON_PRIOR)
        source = "lezione"
    return {"wpm": round(rate, 1), "source": source, "speed": speed, "lesson_samples": len(lesson)}


def time_totals(lesson_dirs) -> Dict[str, Any]:
    """Tempo di studio misurato davvero (lo stesso delle stime) su più lezioni: totale, lezioni e unità con tempo."""
    seconds = 0.0
    lessons = units = 0
    for lesson_dir in lesson_dirs:
        times = [v for v in _load(lesson_dir)["unit_seconds"].values() if v > 0]
        if times:
            seconds += sum(times)
            lessons += 1
            units += len(times)
    return {"seconds": round(seconds), "lessons": lessons, "units": units}


def global_rate() -> Dict[str, Any]:
    """Il tuo ritmo su tutte le lezioni (mediana delle unità valide), o None se non ce n'è ancora."""
    samples = [float(r["wpm"]) for r in _rate_rows()]
    return {"wpm": round(statistics.median(samples), 1) if samples else None, "samples": len(samples)}


def record_time(lesson_id: int, lesson_dir: str, unit_id: str, seconds: float) -> None:
    """Tempo attivo di lettura di un'unità (inviato dallo Studio a piccoli pezzi)."""
    seconds = max(0.0, min(float(seconds), MAX_HEARTBEAT))
    if seconds <= 0:
        return
    with _lock(lesson_dir):
        data = _load(lesson_dir)
        data["unit_seconds"][unit_id] = data["unit_seconds"].get(unit_id, 0.0) + seconds
        session = data.get("session")
        if session and not session.get("completed_at") and unit_id in session.get("unit_ids", []):
            session["active_seconds"] = float(session.get("active_seconds") or 0) + seconds
            if not session.get("first_at"):
                start = _now() - timedelta(seconds=seconds)
                created = _parse(session.get("created_at"))
                session["first_at"] = _iso(max(start, created) if created else start)
        _save(lesson_dir, data)


# ---------------------------------------------------------------- stato

def _pause_seconds(session: Dict[str, Any]) -> int:
    """Durata esatta della pausa: i secondi se scelti, altrimenti i minuti (sessioni delle versioni precedenti)."""
    minutes = int(session.get("pause_minutes") or 0)
    seconds = session.get("pause_seconds")
    # Una versione precedente cambia solo i minuti: i secondi valgono finché corrispondono.
    return int(seconds) if seconds and -(-int(seconds) // 60) == minutes else minutes * 60


def _close(data: Dict[str, Any], pause_done: bool = False, pause_end: Optional[str] = None) -> None:
    """Chiude la sessione. Una pausa già partita non sparisce: resta nella sessione fatta, ancora in
    corso se la si chiude per un altro motivo (nuova sessione, ×), «done» a fine tempo, «skipped» saltata."""
    session = data.get("session")
    if not session:
        return
    entry = {k: session.get(k) for k in ("id", "unit_ids", "created_at", "first_at", "completed_at", "active_seconds",
                                         "estimate_minutes", "pause_minutes", "pause_seconds")}
    pause = session.get("pause") or {}
    if pause.get("state") == "running":
        state = pause_end or "running"
        entry["pause"] = {"state": state, "minutes": session.get("pause_minutes"),
                          "seconds": _pause_seconds(session), "started_at": pause.get("started_at"),
                          "ends_at": pause.get("ends_at"), "notified": bool(pause.get("notified")),
                          "ended_at": None if state == "running" else _iso(_now())}
        pause_done = state != "skipped"
    entry["pause_done"] = bool(pause_done and session.get("pause_minutes"))
    studied = int(session.get("active_seconds") or 0) > 0
    created, completed = _parse(session.get("created_at")), _parse(session.get("completed_at"))
    # Finita all'istante senza tempo attivo (es. stati già dati altrove): non è una sessione di studio.
    instant = bool(created and completed and completed - created < timedelta(seconds=60))
    if completed and (studied or entry["pause_done"] or entry.get("pause") or not instant):
        data["history"].append(entry)
    elif studied:
        # Chiusa (×, nuova sessione, unità sparite) prima della fine: resta il tempo studiato.
        entry["interrupted"] = True
        entry["closed_at"] = _iso(_now())
        data["history"].append(entry)
    data["session"] = None


def _done_in_session(row: Dict[str, Any], created: datetime) -> bool:
    """Un'unità è fatta se durante la sessione ha avuto uno stato; rimetterla «Da imparare» la riapre."""
    status_at = _parse(row.get("status_at"))
    return bool(status_at and status_at >= created and (row.get("status") or "da-imparare") != "da-imparare")


def _session_done(session: Dict[str, Any], kept, progress, now: datetime) -> bool:
    created = _parse(session.get("created_at")) or now
    out_of_count, _ = _status_sets()
    for uid in kept:
        row = progress.get(uid) or {}
        if _done_in_session(row, created):
            continue
        if (row.get("status") or "da-imparare") in out_of_count:
            continue
        return False
    return True


def _refresh_past_pauses(lesson_id: int, lesson_dir: str, data: Dict[str, Any], now: datetime) -> bool:
    """Le pause rimaste in corso in una sessione già chiusa finiscono da sole, con l'avviso."""
    changed = False
    for h in data["history"]:
        pause = h.get("pause") or {}
        if pause.get("state") != "running":
            continue
        ends = _parse(pause.get("ends_at"))
        if ends and now >= ends:
            if not pause.get("notified") and now - ends < timedelta(minutes=10):
                _notify_later(lesson_id, lesson_dir, h.get("id") or "", 0)
            pause["state"] = "done"
            pause["ended_at"] = pause.get("ends_at")
            changed = True
    return changed


def _refresh(lesson_id: int, lesson_dir: str, data: Dict[str, Any], units, progress, now: datetime) -> bool:
    """Aggiorna la sessione (fine, pausa pronta/finita/scaduta). True se va salvato."""
    changed = _refresh_past_pauses(lesson_id, lesson_dir, data, now)
    session = data.get("session")
    if not session:
        return changed
    present = [u["id"] for u in units]
    kept = [uid for uid in session.get("unit_ids", []) if uid in present]
    if kept != session.get("unit_ids"):
        session["unit_ids"] = kept
        changed = True
    if not kept:
        data["session"] = None
        return True
    pause = session.get("pause") or {}
    if session.get("completed_at") and pause.get("state") == "ready" and not _session_done(session, kept, progress, now):
        # Un'unità rimessa «Da imparare» prima di iniziare la pausa: la sessione riprende, bussola normale.
        session["completed_at"] = None
        session["pause"] = None
        changed = True
    if not session.get("completed_at"):
        if _session_done(session, kept, progress, now):
            session["completed_at"] = _iso(now)
            changed = True
            if session.get("pause_minutes"):
                session["pause"] = {"state": "ready", "ready_at": _iso(now)}
            else:
                _close(data, pause_done=False)
                return True
    pause = session.get("pause") or {}
    if pause.get("state") == "ready":
        ready_at = _parse(pause.get("ready_at")) or now
        if now - ready_at > timedelta(hours=PAUSE_READY_HOURS):
            _close(data, pause_done=False)
            return True
    if pause.get("state") == "running":
        ends = _parse(pause.get("ends_at"))
        if ends and now >= ends:
            late = now - ends
            if not pause.get("notified") and late < timedelta(minutes=10):
                _notify_later(lesson_id, lesson_dir, session["id"], 0)
            _close(data, pause_done=True, pause_end="done")
            return True
    return changed


def plan(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    """Lo stato della bussola: sessione, pausa, sessioni fatte, stime dei tempi, riepilogo."""
    units = _units(lesson_dir)
    progress = _progress(lesson_id)
    now = _now()
    with _lock(lesson_dir):
        data = _load(lesson_dir)
        if _refresh(lesson_id, lesson_dir, data, units, progress, now):
            _save(lesson_dir, data)
    return _view(lesson_id, data, units, progress, now)


def _view(lesson_id: int, data, units, progress, now) -> Dict[str, Any]:
    rates = _rates(lesson_id, data, units, progress)
    wpm = rates["wpm"]
    estimates = {u["id"]: round(u["words"] / wpm, 1) if wpm else 0.0 for u in units}
    out_of_count, learned = _status_sets()
    counted = [u["id"] for u in units if ((progress.get(u["id"]) or {}).get("status") or "da-imparare") not in out_of_count]
    complete = bool(counted) and all(((progress.get(uid) or {}).get("status")) in learned for uid in counted)
    session = data.get("session")
    view_session = None
    if session:
        created = _parse(session.get("created_at")) or now
        done_ids, excluded = [], []
        for uid in session.get("unit_ids", []):
            row = progress.get(uid) or {}
            if _done_in_session(row, created):
                done_ids.append(uid)
            elif (row.get("status") or "da-imparare") in out_of_count:
                excluded.append(uid)
        pause = session.get("pause") or None
        view_session = {
            "id": session["id"], "unit_ids": session.get("unit_ids", []),
            "created_at": session.get("created_at"), "completed_at": session.get("completed_at"),
            "pause_minutes": session.get("pause_minutes"), "pause_seconds": _pause_seconds(session) or None,
            "active_seconds": round(float(session.get("active_seconds") or 0)),
            "estimate_minutes": round(sum(estimates.get(uid, 0) for uid in session.get("unit_ids", []) if uid not in excluded), 1),
            "done_unit_ids": done_ids, "excluded_unit_ids": excluded,
            "pause": {k: pause.get(k) for k in ("state", "ready_at", "started_at", "ends_at")} if pause else None,
        }
    history = [{
        "id": h.get("id"), "unit_ids": h.get("unit_ids") or [], "created_at": h.get("created_at"),
        "started_at": h.get("first_at") or h.get("created_at"),
        "completed_at": h.get("completed_at"), "active_seconds": round(float(h.get("active_seconds") or 0)),
        "estimate_minutes": h.get("estimate_minutes"), "pause_minutes": h.get("pause_minutes"),
        "pause_seconds": _pause_seconds(h) or None, "pause_done": bool(h.get("pause_done")), "interrupted": bool(h.get("interrupted")),
        "closed_at": h.get("closed_at"),
        "pause": {k: (h.get("pause") or {}).get(k) for k in ("state", "minutes", "seconds", "started_at", "ends_at", "ended_at")}
        if h.get("pause") else None,
    } for h in data["history"]]
    pause_state = (view_session or {}).get("pause") or {}
    summary_seen = bool(data.get("summary_seen_at"))
    compass = "pausa" if pause_state.get("state") in ("ready", "running") else (
        "riepilogo" if complete and not summary_seen else "normale")
    return {
        "session": view_session, "history": history, "estimates": estimates,
        "studied": {k: round(v) for k, v in data["unit_seconds"].items() if v >= 1},
        "rate": rates, "lesson_complete": complete, "summary_seen": summary_seen,
        "compass": compass, "now": _iso(now),
    }


def _range(units, first: str, last: str) -> List[str]:
    ids = [u["id"] for u in units]
    if first not in ids or last not in ids:
        raise KeyError("unit")
    a, b = ids.index(first), ids.index(last)
    if a > b:
        a, b = b, a
    return ids[a:b + 1]


def set_session(lesson_id: int, lesson_dir: str, first: str, last: str, pause_minutes: Optional[int]) -> Dict[str, Any]:
    """Fissa la sessione (o ne sposta gli estremi, se ce n'è una non ancora finita)."""
    units = _units(lesson_dir)
    progress = _progress(lesson_id)
    ids = _range(units, first, last)
    now = _now()
    with _lock(lesson_dir):
        data = _load(lesson_dir)
        _refresh(lesson_id, lesson_dir, data, units, progress, now)
        session = data.get("session")
        if session and session.get("completed_at"):
            # Una sessione nuova con la pausa ancora da fare: la pausa sparisce.
            _close(data, pause_done=False)
            session = None
        out_of_count, _learned = _status_sets()
        counted = [uid for uid in ids if ((progress.get(uid) or {}).get("status") or "da-imparare") not in out_of_count]
        if not counted:
            raise ValueError("Nella sessione ci sono solo unità ignorate o saltate.")
        rates = _rates(lesson_id, data, units, progress)
        words = {u["id"]: u["words"] for u in units}
        estimate = round(sum(words[uid] for uid in counted) / rates["wpm"], 1) if rates["wpm"] else 0.0
        if session:
            session["unit_ids"] = ids
            session["estimate_minutes"] = estimate
            if pause_minutes is not None:
                if pause_minutes != session.get("pause_minutes"):
                    session["pause_seconds"] = None  # stessa durata: restano i secondi scelti
                session["pause_minutes"] = pause_minutes or None
        else:
            data["session"] = {"id": uuid.uuid4().hex[:12], "unit_ids": ids, "created_at": _iso(now),
                               "completed_at": None, "active_seconds": 0.0, "estimate_minutes": estimate,
                               "pause_minutes": pause_minutes or None, "pause": None}
        _refresh(lesson_id, lesson_dir, data, units, progress, now)
        _save(lesson_dir, data)
    study_changes.announce()
    return _view(lesson_id, data, units, progress, now)


def _mutate(lesson_id: int, lesson_dir: str, change) -> Dict[str, Any]:
    units = _units(lesson_dir)
    progress = _progress(lesson_id)
    now = _now()
    with _lock(lesson_dir):
        data = _load(lesson_dir)
        _refresh(lesson_id, lesson_dir, data, units, progress, now)
        change(data, now)
        _save(lesson_dir, data)
    study_changes.announce()
    return _view(lesson_id, data, units, progress, now)


def clear_session(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    return _mutate(lesson_id, lesson_dir, lambda data, now: _close(data, pause_done=False))


def set_pause(lesson_id: int, lesson_dir: str, seconds: Optional[int]) -> Dict[str, Any]:
    """Durata in secondi della pausa in fondo alla sessione; 0 o None la toglie."""
    def change(data, now):
        session = data.get("session")
        if not session:
            raise LookupError("session")
        state = (session.get("pause") or {}).get("state")
        if state == "running":
            raise ValueError("La pausa è già in corso.")
        if not seconds:
            session["pause_minutes"] = session["pause_seconds"] = None
            if session.get("completed_at"):
                _close(data, pause_done=False)
            return
        # I minuti, per eccesso, restano per le versioni che non conoscono i secondi.
        session["pause_minutes"] = -(-int(seconds) // 60)
        session["pause_seconds"] = int(seconds)
    return _mutate(lesson_id, lesson_dir, change)


def start_pause(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    def change(data, now):
        session = data.get("session")
        pause = (session or {}).get("pause") or {}
        if not session or pause.get("state") != "ready":
            raise ValueError("Nessuna pausa pronta.")
        seconds = _pause_seconds(session)
        ends = now + timedelta(seconds=seconds)
        session["pause"] = {**pause, "state": "running", "started_at": _iso(now), "ends_at": _iso(ends), "notified": False}
        _notify_later(lesson_id, lesson_dir, session["id"], seconds)
    return _mutate(lesson_id, lesson_dir, change)


def skip_pause(lesson_id: int, lesson_dir: str, session_id: Optional[str] = None) -> Dict[str, Any]:
    """Salta la pausa della sessione aperta o, con session_id, quella ancora in corso di una sessione chiusa.
    Una pausa saltata non manda l'avviso di fine pausa."""
    def change(data, now):
        session = data.get("session")
        if session_id and (not session or session.get("id") != session_id):
            entry = next((h for h in data["history"] if h.get("id") == session_id), None)
            pause = (entry or {}).get("pause") or {}
            if pause.get("state") != "running":
                raise ValueError("Nessuna pausa da saltare.")
            pause["state"] = "skipped"
            pause["ended_at"] = _iso(now)
            entry["pause_done"] = False
            _cancel_timer(session_id)
            return
        state = ((session or {}).get("pause") or {}).get("state")
        if state not in ("ready", "running"):
            raise ValueError("Nessuna pausa da saltare.")
        if state == "running":
            _cancel_timer(session["id"])
            _close(data, pause_end="skipped")
        else:
            _close(data)
    return _mutate(lesson_id, lesson_dir, change)


def summary_seen(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    def change(data, now):
        data["summary_seen_at"] = data.get("summary_seen_at") or _iso(now)
    return _mutate(lesson_id, lesson_dir, change)


def on_status(lesson_id: int, lesson_dir: str, unit_id: str, status: str) -> None:
    """Dopo un cambio di stato: il ritmo dell'unità entra (o esce) dai ritmi di tutte le lezioni."""
    try:
        data = _load(lesson_dir)
        seconds = data["unit_seconds"].get(unit_id)
        if not seconds:
            return
        words = {u["id"]: u["words"] for u in _units(lesson_dir)}.get(unit_id, 0)
        _save_global_sample(lesson_id, unit_id, _wpm(words, seconds) if status != "da-imparare" else None)
    except Exception:  # noqa: BLE001 - i tempi non devono mai bloccare lo stato
        LOG.warning("Ritmo di lettura non registrato", exc_info=True)


# ---------------------------------------------------------------- fine pausa

_TIMERS: Dict[str, threading.Timer] = {}


def _cancel_timer(session_id: str) -> None:
    timer = _TIMERS.pop(session_id, None)
    if timer:
        timer.cancel()


def _notify_later(lesson_id: int, lesson_dir: str, session_id: str, delay: float) -> None:
    old = _TIMERS.pop(session_id, None)
    if old:
        old.cancel()
    timer = threading.Timer(max(0.0, delay), _pause_finished, args=(lesson_id, lesson_dir, session_id))
    timer.daemon = True
    _TIMERS[session_id] = timer
    timer.start()


# Chi invia l'avviso di fine pausa (kind, testo): lo imposta l'interfaccia (rt/api con Telegram),
# perché il motore non importa rt.telegram.
pause_notifier: Optional[Callable[[str, str], Any]] = None


def _pause_finished(lesson_id: int, lesson_dir: str, session_id: str) -> None:
    _TIMERS.pop(session_id, None)
    try:
        with _lock(lesson_dir):
            data = _load(lesson_dir)
            session = data.get("session")
            if session and session.get("id") == session_id:
                pause = session.get("pause") or {}
            else:
                entry = next((h for h in data["history"] if h.get("id") == session_id), None)
                pause = (entry or {}).get("pause") or {}
            # Saltata (o mai partita, o già avvisata): niente messaggio. A fine tempo diventa «done».
            if pause.get("notified") or pause.get("state") not in ("running", "done"):
                return
            pause["notified"] = True
            _save(lesson_dir, data)
        if pause_notifier is None:
            return
        title = _lesson_title(lesson_id)
        pause_notifier("pausa_finita", f"⏰ Pausa finita: fissa la prossima sessione di «{title}»." if title
                          else "⏰ Pausa finita: fissa la prossima sessione.")
    except Exception:  # noqa: BLE001
        LOG.warning("Avviso di fine pausa non inviato", exc_info=True)


def _lesson_title(lesson_id: int) -> str:
    try:
        from rt.db.engine import get_database
        from rt.db.models import Lesson
        from rt.db.session import read_scope
        with read_scope(get_database()) as session:
            row = session.get(Lesson, lesson_id)
            return (getattr(row, "titolo", None) or getattr(row, "title", None) or "") if row else ""
    except Exception:  # noqa: BLE001
        return ""
