"""Sessioni di studio della bussola: tratto di unità, pausa in fondo, tempi, riepilogo della lezione."""
from datetime import datetime, timedelta

import pytest

from rt.services import study_sessions
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


@pytest.fixture
def ready(tmp_path, monkeypatch, rt_db, api_client):
    root = isolated_workspace(tmp_path, monkeypatch)
    path = make_lesson(root)
    assert not run_mock_pipeline(path).error
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]
    from rt.core.idempotency import PhaseStatus
    from rt.pipeline.rewrite import load_draft, save_draft
    draft = load_draft(path)
    for n in ("2.1", "3.1"):
        draft.units.append(draft.units[0].model_copy(update={"unit_id": n, "title": f"Unità {n}"}))
    save_draft(draft, path, manual=True)
    monkeypatch.setattr("rt.core.idempotency.check_phase_status", lambda *_a, **_kw: (PhaseStatus.VALID, "ok"))
    monkeypatch.setattr("rt.services.study_progress_service.current_unit_ids", lambda _d: {u.unit_id for u in draft.units})
    units = [u["id"] for u in api_client.get(f"/api/v1/lessons/{lid}/study").json()["units"]]
    assert len(units) == 3
    sent = []
    monkeypatch.setattr("rt.telegram.notify.send_notification", lambda kind, text, **kw: sent.append((kind, text)) or True)
    monkeypatch.setattr(study_sessions, "_notify_later", lambda *a, **k: sent.append(("timer", a[-1])))
    return lid, units, f"/api/v1/lessons/{lid}/study", sent


def _status(api_client, base, uid, status):
    r = api_client.put(f"{base}/units/{uid}", json={"status": status})
    assert r.status_code == 200, r.text


def test_session_pause_and_history(api_client, ready):
    lid, units, base, sent = ready
    plan = api_client.get(f"{base}/session").json()
    assert plan["session"] is None and plan["compass"] == "normale"
    assert plan["rate"] == {"wpm": 180.0, "source": "impostata", "speed": 180, "lesson_samples": 0}
    assert set(plan["estimates"]) == set(units)
    r = api_client.put(f"{base}/session", json={"first": units[1], "last": units[0], "pause_minutes": 10})
    assert r.status_code == 200, r.text
    session = r.json()["session"]
    assert session["unit_ids"] == units[:2] and session["pause_minutes"] == 10 and session["pause"] is None
    # Tempo attivo: conta per la sessione solo sulle sue unità.
    assert api_client.post(f"{base}/time", json={"unit_id": units[0], "seconds": 30}).status_code == 204
    _status(api_client, base, units[0], "in-apprendimento")
    plan = api_client.get(f"{base}/session").json()
    assert plan["session"]["done_unit_ids"] == [units[0]] and plan["session"]["active_seconds"] == 30
    _status(api_client, base, units[1], "appreso")
    plan = api_client.get(f"{base}/session").json()
    assert plan["session"]["completed_at"] and plan["session"]["pause"]["state"] == "ready"
    assert plan["compass"] == "pausa"
    plan = api_client.post(f"{base}/session/pause/start").json()
    assert plan["session"]["pause"]["state"] == "running" and plan["session"]["pause"]["ends_at"]
    assert ("timer", 600) in sent
    plan = api_client.post(f"{base}/session/pause/skip").json()
    assert plan["session"] is None and plan["compass"] == "normale"
    # Saltata a metà: resta nella sessione fatta come pausa saltata, non come pausa fatta.
    assert [h["unit_ids"] for h in plan["history"]] == [units[:2]] and plan["history"][0]["pause_done"] is False
    assert plan["history"][0]["pause"]["state"] == "skipped"


def test_already_studied_units_need_a_new_status(api_client, ready):
    lid, units, base, _ = ready
    _status(api_client, base, units[0], "in-apprendimento")
    _status(api_client, base, units[1], "ignorata")
    plan = api_client.put(f"{base}/session", json={"first": units[0], "last": units[1]}).json()
    # La prima era già «In apprendimento» prima: la sessione non finisce subito. L'ignorata non conta.
    assert plan["session"]["completed_at"] is None and plan["session"]["excluded_unit_ids"] == [units[1]]
    api_client.post(f"{base}/time", json={"unit_id": units[0], "seconds": 20})
    _status(api_client, base, units[0], "in-apprendimento")  # stesso stato, dato durante la sessione
    plan = api_client.get(f"{base}/session").json()
    # Senza pausa la sessione finita va subito fra quelle fatte.
    assert plan["session"] is None and len(plan["history"]) == 1


def test_pause_ready_expires_and_new_session_drops_it(api_client, ready, monkeypatch):
    lid, units, base, _ = ready
    api_client.put(f"{base}/session", json={"first": units[0], "last": units[0], "pause_minutes": 5})
    api_client.post(f"{base}/time", json={"unit_id": units[0], "seconds": 20})
    _status(api_client, base, units[0], "appreso")
    assert api_client.get(f"{base}/session").json()["compass"] == "pausa"
    # Una nuova sessione con la pausa ancora da fare: la pausa sparisce.
    plan = api_client.put(f"{base}/session", json={"first": units[1], "last": units[1], "pause_minutes": 5}).json()
    assert plan["session"]["unit_ids"] == [units[1]] and plan["session"]["pause"] is None
    assert plan["history"][0]["pause_done"] is False
    _status(api_client, base, units[1], "appreso")
    assert api_client.get(f"{base}/session").json()["compass"] == "pausa"
    later = study_sessions._now() + timedelta(hours=study_sessions.PAUSE_READY_HOURS, minutes=1)
    monkeypatch.setattr(study_sessions, "_now", lambda: later)
    plan = api_client.get(f"{base}/session").json()
    assert plan["session"] is None and plan["compass"] != "pausa"


def test_move_edges_and_remove_pause(api_client, ready):
    lid, units, base, _ = ready
    first = api_client.put(f"{base}/session", json={"first": units[0], "last": units[0], "pause_minutes": 10}).json()["session"]
    moved = api_client.put(f"{base}/session", json={"first": units[0], "last": units[1]}).json()["session"]
    assert moved["id"] == first["id"] and moved["unit_ids"] == units[:2] and moved["pause_minutes"] == 10
    assert api_client.put(f"{base}/session/pause", json={"minutes": 0}).json()["session"]["pause_minutes"] is None
    assert api_client.post(f"{base}/session/pause/start").status_code == 409
    assert api_client.put(f"{base}/session", json={"first": "zzz", "last": units[0]}).status_code == 404
    assert api_client.delete(f"{base}/session").json()["session"] is None


def test_lesson_summary_turns_green_once(api_client, ready):
    lid, units, base, _ = ready
    for uid in units[:-1]:
        _status(api_client, base, uid, "appreso")
    _status(api_client, base, units[-1], "ignorata")
    plan = api_client.get(f"{base}/session").json()
    assert plan["lesson_complete"] is True and plan["compass"] == "riepilogo"
    plan = api_client.post(f"{base}/summary/seen").json()
    assert plan["compass"] == "normale" and plan["summary_seen"] is True
    _status(api_client, base, units[0], "in-apprendimento")
    _status(api_client, base, units[0], "appreso")
    assert api_client.get(f"{base}/session").json()["compass"] == "normale"


def test_reading_rate_from_samples(api_client, ready, monkeypatch):
    lid, units, base, _ = ready
    words = {u["id"]: u["words"] for u in study_sessions._units(ready_dir(api_client, lid))}
    uid = units[0]
    # Un ritmo esatto di 120 parole al minuto sull'unità: entra nella stima della lezione.
    seconds = words[uid] / 120 * 60
    while seconds > 0:
        chunk = min(seconds, 120)
        api_client.post(f"{base}/time", json={"unit_id": uid, "seconds": chunk})
        seconds -= chunk
    _status(api_client, base, uid, "appreso")
    rate = api_client.get(f"{base}/session").json()["rate"]
    assert rate["source"] == "lezione" and rate["lesson_samples"] == 1
    assert rate["wpm"] == pytest.approx((120 + 3 * 180) / 4, abs=0.2)


def ready_dir(api_client, lid):
    from rt.services.lesson_service import resolve_lesson_dir
    return resolve_lesson_dir(lid)


def test_outliers_are_ignored():
    assert study_sessions._wpm(600, 30) is None  # 1200 parole/min: sfogliata
    assert study_sessions._wpm(50, 600) is None  # 5 parole/min: qualcosa non va
    assert study_sessions._wpm(150, 600) == 15  # studio lento: conta
    assert study_sessions._wpm(300, 120) == 150


def test_whole_set_makes_one_vasta_on_the_session():
    from types import SimpleNamespace
    from rt.core.models import RecallBank, RecallQuestionType
    from rt.pipeline.recall import _generation_groups
    units = [SimpleNamespace(unit_id=f"{i}.1") for i in range(1, 7)]
    bank = RecallBank(questions=[])
    assert [len(g) for g in _generation_groups(units, bank, RecallQuestionType.VASTA)] != [6]
    assert [len(g) for g in _generation_groups(units, bank, RecallQuestionType.VASTA, whole_set=True)] == [6]
    many = [SimpleNamespace(unit_id=f"{i}.1") for i in range(1, 12)]
    assert [len(g) for g in _generation_groups(many, bank, RecallQuestionType.VASTA, whole_set=True)] == [6, 5]
    assert len(_generation_groups(units, bank, RecallQuestionType.QUIZ, whole_set=True)) == 6


def test_closed_session_keeps_its_active_time(api_client, ready):
    lid, units, base, _ = ready
    api_client.put(f"{base}/session", json={"first": units[0], "last": units[1]})
    assert api_client.delete(f"{base}/session").json()["history"] == []  # senza tempo non resta niente
    api_client.put(f"{base}/session", json={"first": units[0], "last": units[1]})
    assert api_client.post(f"{base}/time", json={"unit_id": units[0], "seconds": 37}).status_code == 204
    history = api_client.delete(f"{base}/session").json()["history"]
    assert len(history) == 1
    assert history[0]["interrupted"] and history[0]["active_seconds"] == 37 and history[0]["closed_at"]
    assert history[0]["completed_at"] is None


def test_speed_setting_is_clamped_to_15(api_client, ready, monkeypatch):
    lid, units, base, _ = ready
    monkeypatch.setattr(study_sessions, "_preference", lambda name, default: 1 if name == "study.velocita-lettura" else default)
    plan = api_client.get(f"{base}/session").json()
    assert plan["rate"]["speed"] == 15 and plan["rate"]["wpm"] == 15


def test_session_of_only_ignored_units_is_refused_and_instant_ones_are_not_kept(api_client, ready):
    lid, units, base, _ = ready
    _status(api_client, base, units[0], "ignorata")
    r = api_client.put(f"{base}/session", json={"first": units[0], "last": units[0]})
    assert r.status_code == 409
    # Con un'unità ignorata dentro, la stima conta solo le altre.
    one = api_client.put(f"{base}/session", json={"first": units[1], "last": units[1]}).json()["session"]
    both = api_client.put(f"{base}/session", json={"first": units[0], "last": units[1]}).json()["session"]
    assert both["estimate_minutes"] == one["estimate_minutes"]
    # Stato dato subito, senza tempo attivo: la sessione si chiude ma non va in cronologia.
    _status(api_client, base, units[1], "appreso")
    plan = api_client.get(f"{base}/session").json()
    assert plan["session"] is None and plan["history"] == []


def test_unit_put_back_to_learn_reopens_the_session(api_client, ready):
    """Unità segnata, bussola gialla, poi rimessa «Da imparare» prima della pausa: la sessione riprende."""
    lid, units, base, sent = ready
    api_client.put(f"{base}/session", json={"first": units[0], "last": units[1], "pause_minutes": 10})
    _status(api_client, base, units[0], "appreso")
    _status(api_client, base, units[1], "appreso")
    assert api_client.get(f"{base}/session").json()["compass"] == "pausa"
    _status(api_client, base, units[0], "da-imparare")
    plan = api_client.get(f"{base}/session").json()
    assert plan["compass"] == "normale"
    assert plan["session"]["completed_at"] is None and plan["session"]["pause"] is None
    assert plan["session"]["done_unit_ids"] == [units[1]]
    _status(api_client, base, units[0], "in-apprendimento")
    assert api_client.get(f"{base}/session").json()["compass"] == "pausa"


def test_measured_times_per_unit_lesson_and_all(api_client, ready):
    lid, units, base, _ = ready
    for seconds in (60, 30):
        assert api_client.post(f"{base}/time", json={"unit_id": units[0], "seconds": seconds}).status_code == 204
    assert api_client.post(f"{base}/time", json={"unit_id": units[1], "seconds": 45}).status_code == 204
    plan = api_client.get(f"{base}/session").json()
    assert plan["studied"] == {units[0]: 90, units[1]: 45}
    summary = api_client.post("/api/v1/lessons/study-summary", json={"lesson_ids": [lid]}).json()
    assert summary["time"] == {"seconds": 135, "lessons": 1, "units": 2}
    times = api_client.get("/api/v1/study/times").json()
    assert times["seconds"] == 135 and times["lessons"] == 1 and times["units"] == 2
    assert times["wpm"] is None and times["samples"] == 0


def _finish_with_running_pause(api_client, base, units):
    api_client.put(f"{base}/session", json={"first": units[0], "last": units[0], "pause_minutes": 10})
    _status(api_client, base, units[0], "appreso")
    plan = api_client.post(f"{base}/session/pause/start").json()
    assert plan["session"]["pause"]["state"] == "running"
    return plan["session"]["id"]


def test_running_pause_survives_a_new_session_and_still_notifies(api_client, ready, monkeypatch):
    lid, units, base, sent = ready
    sid = _finish_with_running_pause(api_client, base, units)
    plan = api_client.put(f"{base}/session", json={"first": units[1], "last": units[2]}).json()
    assert plan["session"]["unit_ids"] == units[1:]
    past = [h for h in plan["history"] if h["id"] == sid][0]
    assert past["pause"]["state"] == "running" and past["pause_done"] is True
    # A fine tempo diventa «finita» e l'avviso parte.
    later = study_sessions._now() + timedelta(minutes=11)
    monkeypatch.setattr(study_sessions, "_now", lambda: later)
    plan = api_client.get(f"{base}/session").json()
    past = [h for h in plan["history"] if h["id"] == sid][0]
    assert past["pause"]["state"] == "done" and past["pause"]["ended_at"]
    assert ("timer", 0) in sent


def test_skipped_pause_stays_as_a_row_and_sends_nothing(api_client, ready, monkeypatch):
    lid, units, base, sent = ready
    monkeypatch.setattr(study_sessions, "_notify_later", lambda *a, **k: None)
    sid = _finish_with_running_pause(api_client, base, units)
    api_client.put(f"{base}/session", json={"first": units[1], "last": units[2]})
    plan = api_client.post(f"{base}/session/pause/skip", params={"session_id": sid}).json()
    past = [h for h in plan["history"] if h["id"] == sid][0]
    assert past["pause"]["state"] == "skipped" and past["pause_done"] is False
    assert plan["session"]["unit_ids"] == units[1:]
    # L'avviso di una pausa saltata non parte.
    notified = []
    monkeypatch.setattr(study_sessions, "pause_notifier", lambda kind, text: notified.append(kind))
    from rt.services.lesson_service import resolve_lesson_dir
    study_sessions._pause_finished(lid, resolve_lesson_dir(lid), sid)
    assert notified == []


def test_pause_skipped_in_the_open_session_is_kept(api_client, ready):
    lid, units, base, _ = ready
    sid = _finish_with_running_pause(api_client, base, units)
    plan = api_client.post(f"{base}/session/pause/skip").json()
    assert plan["session"] is None
    assert [h["pause"]["state"] for h in plan["history"] if h["id"] == sid] == ["skipped"]


def _rate_120(api_client, base, uid, words):
    seconds = words / 120 * 60
    while seconds > 0:
        chunk = min(seconds, 120)
        api_client.post(f"{base}/time", json={"unit_id": uid, "seconds": chunk})
        seconds -= chunk
    _status(api_client, base, uid, "appreso")


def test_rates_measured_before_the_anki_fix_do_not_count(api_client, ready):
    lid, units, base, _ = ready
    lesson_dir = ready_dir(api_client, lid)
    words = {u["id"]: u["words"] for u in study_sessions._units(lesson_dir)}
    _rate_120(api_client, base, units[0], words[units[0]])
    # Come un file della 4.3.15b6: niente versione dei tempi, campioni globali senza «v».
    data = study_sessions._load(lesson_dir)
    for key in ("times_version", "legacy_rate_units"):
        data.pop(key)
    study_sessions._save(lesson_dir, data)
    rows = study_sessions._load_global()
    for row in rows:
        row.pop("v")
    from rt.services import study_files
    study_files.write_json(study_sessions._global_path(), {"version": 1, "samples": rows})
    plan = api_client.get(f"{base}/session").json()
    assert plan["rate"]["source"] == "impostata" and plan["rate"]["lesson_samples"] == 0
    assert plan["studied"][units[0]] > 0  # il tempo misurato resta
    assert api_client.get("/api/v1/study/times").json()["samples"] == 0
    # Le unità studiate dopo contano di nuovo.
    _rate_120(api_client, base, units[1], words[units[1]])
    assert api_client.get(f"{base}/session").json()["rate"]["lesson_samples"] == 1


def test_dynamic_estimates_off_use_only_the_set_speed(api_client, ready, monkeypatch):
    lid, units, base, _ = ready
    words = {u["id"]: u["words"] for u in study_sessions._units(ready_dir(api_client, lid))}
    _rate_120(api_client, base, units[0], words[units[0]])
    assert api_client.get(f"{base}/session").json()["rate"]["source"] == "lezione"
    real = study_sessions._preference
    monkeypatch.setattr(study_sessions, "_preference", lambda name, default: False if name == "study.stime-dinamiche" else real(name, default))
    rate = api_client.get(f"{base}/session").json()["rate"]
    assert rate == {"wpm": 180.0, "source": "impostata", "speed": 180, "lesson_samples": 0}


def test_done_session_has_its_real_start(api_client, ready):
    lid, units, base, _ = ready
    api_client.put(f"{base}/session", json={"first": units[0], "last": units[0]})
    api_client.post(f"{base}/time", json={"unit_id": units[0], "seconds": 30})
    _status(api_client, base, units[0], "appreso")
    done = api_client.get(f"{base}/session").json()["history"][-1]
    assert done["started_at"] and done["started_at"] >= done["created_at"]


def test_db_lesson_keeps_sessions_and_predictions_in_the_database(tmp_path, monkeypatch, rt_db):
    import json
    import os
    from rt.services import study_files, study_prediction
    from rt.storage import fs
    root = isolated_workspace(tmp_path, monkeypatch)
    lesson_dir = os.path.join(root, "[2026-10-30] PATOLOGIA GENERALE 2")
    # Il file scritto da una 4.3.15b6 al vecchio percorso: si legge ancora, poi passa nel database.
    os.makedirs(lesson_dir)
    with open(os.path.join(lesson_dir, "study_sessions.json"), "w", encoding="utf-8") as f:
        json.dump({"version": 1, "session": None, "history": [], "unit_seconds": {"1.1": 42.0}}, f)
    path = fs.create_db_lesson(lesson_dir)
    assert fs.is_db_lesson(path)
    assert study_sessions._load(path)["unit_seconds"] == {"1.1": 42.0}
    study_sessions.record_time(0, path, "1.1", 8)
    study_prediction._save(path, {"units": {"1.1": {"text": "x"}}, "recalls": {}})
    target = os.path.join(path, "study_sessions.json")
    assert fs.resolve(target) is not None
    assert study_files.read_json(target)["unit_seconds"] == {"1.1": 50.0}
    assert study_prediction.load_predictions(path) == {"1.1": {"text": "x"}}
    assert not os.path.exists(os.path.join(path, "study_predictions.json"))


def test_pause_keeps_exact_seconds(api_client, ready):
    _lid, units, base, _sent = ready
    api_client.put(f"{base}/session", json={"first": units[0], "last": units[0], "pause_minutes": 10})
    session = api_client.put(f"{base}/session/pause", json={"seconds": 270}).json()["session"]
    assert (session["pause_seconds"], session["pause_minutes"]) == (270, 5)
    # Spostare gli estremi con la stessa durata non arrotonda.
    session = api_client.put(f"{base}/session", json={"first": units[0], "last": units[1], "pause_minutes": 5}).json()["session"]
    assert session["pause_seconds"] == 270
    session = api_client.put(f"{base}/session", json={"first": units[0], "last": units[0]}).json()["session"]
    assert session["pause_seconds"] == 270
    _status(api_client, base, units[0], "appreso")
    pause = api_client.post(f"{base}/session/pause/start").json()["session"]["pause"]
    assert (datetime.fromisoformat(pause["ends_at"]) - datetime.fromisoformat(pause["started_at"])).total_seconds() == 270
    done = api_client.post(f"{base}/session/pause/skip").json()["history"][0]
    assert done["pause_seconds"] == 270 and done["pause"]["seconds"] == 270
    # Una versione precedente cambia solo i minuti: contano quelli.
    api_client.put(f"{base}/session", json={"first": units[1], "last": units[1], "pause_minutes": 5})
    assert api_client.put(f"{base}/session/pause", json={"minutes": 7}).json()["session"]["pause_seconds"] == 420
    assert api_client.put(f"{base}/session/pause", json={"seconds": 0}).json()["session"]["pause_minutes"] is None
