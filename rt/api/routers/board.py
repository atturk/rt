"""Lavagna della lezione: scena, immagini e canale live tra i dispositivi."""
import asyncio
import json
import time
from datetime import datetime
from typing import Annotated, Any, AsyncIterator, Dict, List, Optional

from fastapi import APIRouter, File, Path, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from rt.api.deps import Actor, LessonDir
from rt.api.errors import ApiError
from rt.api.schemas import Stamp, StampPlace
from rt.services import board_service

router = APIRouter(tags=["lavagna"])
# Il dispositivo si accorge che il computer non risponde quando i ping mancano (sync.ts, SILENCE_MS).
KEEPALIVE_SECONDS = 3.0
STREAM_SECONDS = 3600.0
FileId = Annotated[str, Path(min_length=1, max_length=100)]


class BoardScene(BaseModel):
    elements: List[Dict[str, Any]] = Field(description="Elementi di Excalidraw, compresi quelli eliminati di recente")
    background: Optional[str] = Field(None, description="Colore di sfondo; null = predefinito")


class BoardChanges(BaseModel):
    elements: List[Dict[str, Any]] = Field(default_factory=list, max_length=board_service.MAX_ELEMENTS)
    background: Optional[str] = None
    client: str = Field("", max_length=64, description="Chi invia: non riceve indietro le sue modifiche")


class BoardApplied(BaseModel):
    accepted: int = Field(description="Elementi più recenti di quelli già salvati")


class BoardSummary(BaseModel):
    lesson_id: int
    titolo: str
    argomenti: str
    materia: str
    data: str
    is_sample: bool = False
    updated_at: datetime = Field(description="Ultima modifica della lavagna")
    element_count: int
    image_count: int


@router.get("/boards", response_model=List[BoardSummary], summary="Lavagne con qualcosa dentro, dalla più recente")
def list_boards(_actor: Actor):
    return board_service.list_boards()


@router.get("/lessons/{lesson_id}/board", response_model=BoardScene, summary="Lavagna della lezione")
def get_board(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    return board_service.read_board(lesson_id, lesson_dir)


@router.post("/lessons/{lesson_id}/board", response_model=BoardApplied,
             summary="Unisce alla lavagna gli elementi cambiati e li invia agli altri dispositivi")
def change_board(lesson_id: int, body: BoardChanges, lesson_dir: LessonDir, _actor: Actor):
    return {"accepted": board_service.apply_changes(lesson_id, lesson_dir, body.elements, body.background, body.client)}


@router.put("/lessons/{lesson_id}/board/files/{file_id}", status_code=204,
            summary="Salva un'immagine della lavagna")
async def put_board_file(lesson_id: int, file_id: FileId, lesson_dir: LessonDir, _actor: Actor, file: UploadFile = File(...)):
    try:
        content = await file.read(board_service.MAX_FILE_BYTES + 1)
        await run_in_threadpool(board_service.save_file, lesson_dir, file_id, content)
    finally:
        await file.close()
    return Response(status_code=204)


@router.get("/lessons/{lesson_id}/board/files/{file_id}", summary="Immagine della lavagna",
            response_class=Response, responses={200: {"content": {"image/*": {}}}})
def get_board_file(lesson_id: int, file_id: FileId, lesson_dir: LessonDir, _actor: Actor):
    content, media_type = board_service.read_file(lesson_dir, file_id)
    # Un SVG aperto da solo non deve poter eseguire script con la sessione di RT.
    return Response(content, media_type=media_type, headers={
        "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"})


async def board_stream(lesson_id: int, lesson_dir: str, client: str, request: Optional[Request] = None,
                       keepalive: float = KEEPALIVE_SECONDS, lifetime: float = STREAM_SECONDS) -> AsyncIterator[str]:
    from rt.api.routers.jobs import _server_exiting
    queue = await run_in_threadpool(board_service.subscribe, lesson_id, lesson_dir, client, asyncio.get_running_loop())
    start = last_sent = time.monotonic()
    try:
        yield "retry: 1500\n\n"
        while time.monotonic() - start < lifetime and not _server_exiting(request):
            try:
                event, data = await asyncio.wait_for(queue.get(), timeout=min(0.5, keepalive))
            except asyncio.TimeoutError:
                if time.monotonic() - last_sent >= keepalive:
                    yield "event: ping\ndata: {}\n\n"
                    last_sent = time.monotonic()
                continue
            yield f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, separators=(',', ':'))}\n\n"
            last_sent = time.monotonic()
    finally:
        board_service.unsubscribe(lesson_id, client, queue)


@router.get("/lessons/{lesson_id}/board/events", response_class=StreamingResponse,
            responses={200: {"content": {"text/event-stream": {}}}},
            summary="Modifiche live della lavagna (Server-Sent Events: prima la scena intera, poi i cambiamenti)")
async def stream_board(lesson_id: int, lesson_dir: LessonDir, request: Request, _actor: Actor,
                       client: str = Query(min_length=1, max_length=64)):
    return StreamingResponse(board_stream(lesson_id, lesson_dir, client, request), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ---- Stampe: una vista della lavagna lasciata nel testo dell'unità

class StampInput(StampPlace):
    elements: List[Dict[str, Any]] = Field(default_factory=list, max_length=board_service.MAX_ELEMENTS,
                                           description="Copia dei disegni inquadrati")


class StampDrawings(BaseModel):
    elements: List[Dict[str, Any]]


# Una pagina fitta scritta a mano passa il MB, il limite dei campi di testo di un modulo: i dati viaggiano come file.
MAX_STAMP_DATA = 50 * 1024 * 1024


async def _save_stamp(lesson_id: int, lesson_dir: str, data: UploadFile, light: UploadFile, dark: UploadFile, stamp_id: Optional[str] = None):
    from rt.services.editor_media_service import MAX_IMAGE_BYTES
    try:
        drawings = await data.read(MAX_STAMP_DATA + 1)
        images = [await f.read(MAX_IMAGE_BYTES + 1) for f in (light, dark)]
    finally:
        for upload in (data, light, dark):
            await upload.close()
    if len(drawings) > MAX_STAMP_DATA:
        raise ApiError(413, "stamp_too_large", "Troppi disegni in una stampa sola: inquadrane una parte.")
    try:
        place = await run_in_threadpool(StampInput.model_validate_json, drawings)
    except ValidationError:
        raise ApiError(422, "stamp_invalid", "Stampa non valida.") from None
    from rt.services import stamp_service  # al primo uso: porta con sé il client dell'IA, lento da caricare
    return await run_in_threadpool(stamp_service.save, lesson_id, lesson_dir, place.model_dump(), *images, stamp_id)


@router.post("/lessons/{lesson_id}/stamps", response_model=Stamp, status_code=201,
             summary="Lascia nel testo dell'unità un'immagine di quello che si vede della lavagna")
async def add_stamp(lesson_id: int, lesson_dir: LessonDir, _actor: Actor, data: UploadFile = File(description="StampInput in JSON"),
                    light: UploadFile = File(...), dark: UploadFile = File(...)):
    return await _save_stamp(lesson_id, lesson_dir, data, light, dark)


@router.put("/lessons/{lesson_id}/stamps/{stamp_id}", response_model=Stamp, summary="Sostituisce una stampa")
async def replace_stamp(lesson_id: int, stamp_id: FileId, lesson_dir: LessonDir, _actor: Actor, data: UploadFile = File(description="StampInput in JSON"),
                        light: UploadFile = File(...), dark: UploadFile = File(...)):
    return await _save_stamp(lesson_id, lesson_dir, data, light, dark, stamp_id)


@router.get("/lessons/{lesson_id}/stamps/{stamp_id}", response_model=StampDrawings, summary="Disegni di una stampa, com'erano")
def get_stamp(lesson_id: int, stamp_id: FileId, lesson_dir: LessonDir, _actor: Actor):
    from rt.services import stamp_service
    return stamp_service.read(lesson_dir, stamp_id)


@router.delete("/lessons/{lesson_id}/stamps/{stamp_id}", status_code=204, summary="Toglie una stampa dal testo e dai media")
def delete_stamp(lesson_id: int, stamp_id: FileId, lesson_dir: LessonDir, _actor: Actor):
    from rt.services import stamp_service
    stamp_service.delete(lesson_id, lesson_dir, stamp_id)
    return Response(status_code=204)
