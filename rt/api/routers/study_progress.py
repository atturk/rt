"""Stato di studio e letture delle unità."""
from typing import Annotated, Optional

from fastapi import APIRouter, HTTPException, Path, Query, Request, Response

from rt.api import schemas
from rt.api.deps import Actor, LessonDir
from rt.services import board_service, study_progress_service, study_sessions


def _send_pause_notification(kind: str, text: str) -> bool:
    from rt.telegram.notify import send_notification
    return send_notification(kind, text)


study_sessions.pause_notifier = _send_pause_notification

router = APIRouter(tags=["studio"])
UnitId = Annotated[str, Path(min_length=1, max_length=64)]


@router.put("/lessons/{lesson_id}/study/units/{unit_id}", response_model=schemas.StudyProgress,
            summary="Cambia lo stato di studio di un'unità")
def set_status(lesson_id: int, unit_id: UnitId, body: schemas.StudyStatusUpdate, _dir: LessonDir, _actor: Actor):
    try:
        return study_progress_service.set_status(lesson_id, _dir, unit_id, body.status)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.post("/lessons/{lesson_id}/study/units/{unit_id}/read", status_code=204,
             summary="Segna l'ultima lettura di un'unità")
def mark_read(lesson_id: int, unit_id: UnitId, _dir: LessonDir, _actor: Actor):
    study_progress_service.mark_read(lesson_id, _dir, unit_id)
    board_service.announce_unit(lesson_id, unit_id)
    return Response(status_code=204)


@router.get("/lessons/{lesson_id}/study/predictions", response_model=schemas.StudyPredictionList,
            summary="Previsioni delle unità (prima pagina dello Studio) con i loro punteggi")
def predictions(lesson_id: int, _dir: LessonDir, _actor: Actor):
    from rt.services.study_prediction import load_predictions
    return {key: {uid: {"unit_id": uid, **row} for uid, row in load_predictions(_dir, kind).items()}
            for key, kind in (("units", "previsione"), ("recalls", "richiamo"))}


@router.put("/lessons/{lesson_id}/study/predictions/{unit_id}", response_model=schemas.StudyPrediction,
            summary="Salva la previsione di un'unità (sostituisce la precedente) e la confronta con il testo")
def save_prediction(lesson_id: int, unit_id: UnitId, body: schemas.StudyPredictionIn, _dir: LessonDir, _actor: Actor):
    from rt.api.errors import ApiError
    from rt.services import study_prediction
    try:
        return study_prediction.save_prediction(_dir, unit_id, body.text, body.is_voice, force_mock=body.mock, kind=body.kind)
    except KeyError:
        raise ApiError(404, "unit_not_found", "Unità non trovata.")
    except ValueError as exc:
        raise ApiError(422, "validation_error", str(exc))
    except Exception:
        import logging
        logging.getLogger(__name__).exception("Previsione non valutata")
        raise ApiError(502, "prediction_failed", "Non sono riuscito a confrontare la previsione con il testo: riprova tra poco.")


@router.delete("/lessons/{lesson_id}/study/predictions/{unit_id}", status_code=204,
               summary="Dimentica la previsione di un'unità")
def forget_prediction(lesson_id: int, unit_id: UnitId, _dir: LessonDir, _actor: Actor):
    from rt.services import study_prediction
    study_prediction.forget_prediction(_dir, unit_id)
    return Response(status_code=204)


@router.get("/study/statuses/{status_id}/usage", response_model=schemas.StatusUsage,
            summary="Numero di unità con questo stato")
def status_usage(status_id: str, _actor: Actor):
    return {"count": study_progress_service.count_units_with_status(status_id)}


@router.delete("/study/statuses/{status_id}", response_model=schemas.DeleteStatusResult,
               summary="Elimina uno stato personalizzato e riporta le unità a in-apprendimento")
def delete_status(status_id: str, _actor: Actor):
    if status_id in study_progress_service.DEFAULT_STATUSES:
        raise HTTPException(status_code=422, detail="Gli stati predefiniti non si possono eliminare.")
    count = study_progress_service.delete_status_and_reassign(status_id)
    try:
        from pathlib import Path
        from rt.core import paths
        from rt.services.settings_service import general_config_path, _read_yaml, _atomic_yaml
        path = general_config_path(Path(paths.project_root()))
        data = _read_yaml(path)
        ui_data = data.setdefault("ui", {})
        statuses = ui_data.get("study_statuses", [])
        ui_data["study_statuses"] = [s for s in statuses if isinstance(s, dict) and s.get("id") != status_id]
        order = ui_data.get("study_status_order", [])
        ui_data["study_status_order"] = [x for x in order if x != status_id]
        _atomic_yaml(path, data)
    except Exception:
        pass
    return {"reassigned": count}


# ---- Sessioni di studio della bussola: tratto di unità, pausa in fondo, tempi e riepilogo.

def _session_call(fn, *args):
    from rt.api.errors import ApiError
    try:
        return fn(*args)
    except KeyError:
        raise ApiError(404, "unit_not_found", "Unità non trovata.")
    except LookupError:
        raise ApiError(404, "session_not_found", "Nessuna sessione aperta.")
    except ValueError as exc:
        raise ApiError(409, "session_conflict", str(exc))


@router.get("/lessons/{lesson_id}/study/session", response_model=schemas.StudyPlan,
            summary="Bussola: sessione aperta, pausa, sessioni fatte, stime dei tempi e riepilogo")
def study_plan(lesson_id: int, _dir: LessonDir, _actor: Actor):
    from rt.services import study_sessions
    return study_sessions.plan(lesson_id, _dir)


@router.put("/lessons/{lesson_id}/study/session", response_model=schemas.StudyPlan,
            summary="Fissa la sessione (da un'unità a un'altra) o ne sposta gli estremi")
def put_session(lesson_id: int, body: schemas.StudySessionIn, _dir: LessonDir, _actor: Actor):
    from rt.services import study_sessions
    return _session_call(study_sessions.set_session, lesson_id, _dir, body.first, body.last, body.pause_minutes)


@router.delete("/lessons/{lesson_id}/study/session", response_model=schemas.StudyPlan,
               summary="Chiude la sessione aperta")
def delete_session(lesson_id: int, _dir: LessonDir, _actor: Actor):
    from rt.services import study_sessions
    return study_sessions.clear_session(lesson_id, _dir)


@router.put("/lessons/{lesson_id}/study/session/pause", response_model=schemas.StudyPlan,
            summary="Durata della pausa in fondo alla sessione, in minuti o in secondi (0 o null la toglie)")
def put_pause(lesson_id: int, body: schemas.StudyPauseIn, _dir: LessonDir, _actor: Actor):
    from rt.services import study_sessions
    return _session_call(study_sessions.set_pause, lesson_id, _dir,
                         body.seconds if body.seconds is not None else (body.minutes or 0) * 60)


@router.post("/lessons/{lesson_id}/study/session/pause/start", response_model=schemas.StudyPlan,
             summary="Avvia la pausa pronta (alla fine: messaggio Telegram, se attivo)")
def start_pause(lesson_id: int, _dir: LessonDir, _actor: Actor):
    from rt.services import study_sessions
    return _session_call(study_sessions.start_pause, lesson_id, _dir)


@router.post("/lessons/{lesson_id}/study/session/pause/skip", response_model=schemas.StudyPlan,
             summary="Salta la pausa (pronta o in corso) e chiude la sessione; con session_id, la pausa ancora in corso di una sessione chiusa")
def skip_pause(lesson_id: int, _dir: LessonDir, _actor: Actor,
               session_id: Annotated[Optional[str], Query(max_length=64)] = None):
    from rt.services import study_sessions
    return _session_call(study_sessions.skip_pause, lesson_id, _dir, session_id)


@router.post("/lessons/{lesson_id}/study/summary/seen", response_model=schemas.StudyPlan,
             summary="Segna letto il riepilogo della lezione (la bussola torna normale)")
def summary_seen(lesson_id: int, _dir: LessonDir, _actor: Actor):
    from rt.services import study_sessions
    return study_sessions.summary_seen(lesson_id, _dir)


@router.post("/lessons/{lesson_id}/study/time", status_code=204,
             summary="Tempo attivo di lettura di un'unità (a pezzi di al massimo 120 s)")
def study_time(lesson_id: int, body: schemas.StudyTimeIn, _dir: LessonDir, _actor: Actor):
    from rt.services import study_clock, study_sessions
    study_sessions.record_time(lesson_id, _dir, body.unit_id, study_clock.new_seconds(body.client, body.seconds, body.ago))
    return Response(status_code=204)


@router.get("/study/system-idle", response_model=schemas.SystemIdle,
            summary="Da quanti secondi non si usano mouse e tastiera sul computer di RT (solo in locale)")
def system_idle(request: Request, _actor: Actor):
    # Da un altro dispositivo (rete locale, Tailscale) il computer di RT non è quello che si usa.
    from rt.api.readonly_auth import is_local_request
    from rt.core.system_idle import idle_seconds
    return {"seconds": idle_seconds() if is_local_request(request) else None}


@router.get("/study/times", response_model=schemas.StudyGlobalTimes,
            summary="Tempo di studio misurato su tutte le lezioni e il tuo ritmo")
def study_times(_actor: Actor):
    from rt.services.lesson_service import indexed_lesson_ids
    totals = study_sessions.time_totals(indexed_lesson_ids().keys())
    return {**totals, **study_sessions.global_rate()}
