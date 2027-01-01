"""Lezione aperta sul computer, per gli altri dispositivi."""
from typing import Optional

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from rt.api.deps import Actor
from rt.api.readonly_auth import is_local_request
from rt.services import computer_lesson

router = APIRouter(tags=["studio"])


class OpenLesson(BaseModel):
    id: int
    title: str


class ComputerLesson(BaseModel):
    here: bool = Field(description="Chi chiede è il computer su cui gira RT")
    lesson: Optional[OpenLesson] = Field(None, description="Lezione aperta sul computer; sul computer stesso è sempre null")


class ComputerLessonReport(BaseModel):
    client: str = Field(min_length=1, max_length=64, description="La pagina che la mostra")
    lesson_id: Optional[int] = Field(None, description="null: nessuna lezione aperta")
    seq: int = Field(ge=0, description="Cresce a ogni avviso della pagina: uno arrivato in ritardo si scarta")
    active: bool = Field(False, description="La pagina è tornata davanti: vale più delle altre")
    open: bool = Field(True, description="false: la pagina si chiude")


@router.get("/computer/lesson", response_model=ComputerLesson, summary="Lezione aperta adesso sul computer")
def get_computer_lesson(request: Request, _actor: Actor):
    if is_local_request(request):
        return {"here": True}
    lesson_id = computer_lesson.current()
    if lesson_id is None:
        return {"here": False}
    from rt.services.lesson_service import LessonNotFound, lesson_summary, resolve_lesson_dir
    try:
        lesson = lesson_summary(lesson_id, resolve_lesson_dir(lesson_id))
    except LessonNotFound:  # eliminata mentre era aperta
        return {"here": False}
    return {"here": False, "lesson": {"id": lesson_id, "title": lesson.get("titolo") or lesson.get("argomenti") or "Lezione"}}


@router.put("/computer/lesson", status_code=204, summary="Dice quale lezione mostra una pagina aperta sul computer")
def put_computer_lesson(body: ComputerLessonReport, request: Request, _actor: Actor):
    if is_local_request(request):  # un altro dispositivo non parla per il computer
        computer_lesson.report(body.client, body.lesson_id, body.seq, body.active, body.open)
    return Response(status_code=204)
