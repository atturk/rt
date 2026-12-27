"""Stato di studio e letture delle unità."""
from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Response

from rt.api import schemas
from rt.api.deps import Actor, LessonDir
from rt.services import study_progress_service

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
