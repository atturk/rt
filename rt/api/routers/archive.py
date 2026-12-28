"""Archivio delle fonti, autenticato come gli altri dati della lezione."""
from typing import Annotated, Literal

from fastapi import APIRouter, File, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, field_validator

from rt.api.deps import Actor
from rt.api.routers.images import EditorImage, ImageInfo, image_info
from rt.core.sources import Source, normalize_source_nota
from rt.services import archive_service

router = APIRouter(tags=['archivio'])


class LookupRequest(BaseModel):
    sha: list[str] = Field(max_length=100)


class ArchiveUsage(BaseModel):
    lezione_id: int | None
    titolo: str
    data: str
    pagine: list[int] | None
    materia: str


class LookupEntry(BaseModel):
    impronta: str
    pagine_totali: int | None
    usate: list[ArchiveUsage]
    da_continuare: str | None
    estrai: Literal['testo', 'immagini', 'solo_immagini'] = 'immagini'


class InspectedFile(BaseModel):
    pagine_totali: int | None
    estrai: Literal['testo', 'immagini', 'solo_immagini']
    anteprima: str | None = None
    # Presentazione già convertita per l'anteprima (POST /archive/slides-preview).
    slide_pronte: bool = False


@router.post('/archive/lookup', response_model=dict[str, LookupEntry | None])
def lookup(body: LookupRequest, _actor: Actor):
    try:
        return archive_service.lookup(body.sha)
    except ValueError:
        from rt.api.errors import ApiError
        raise ApiError(422, 'validation_error', 'Impronta non valida.') from None


@router.post('/archive/inspect', response_model=InspectedFile)
def inspect(_actor: Actor, file: UploadFile = File(...)):
    """Pagine e modalità predefinita (un PDF orizzontale sono slide) di un file nuovo."""
    import os
    import tempfile
    from rt.api.routers.jobs import _save_uploads
    from rt.core.materials import MATERIAL_EXTENSIONS
    # Stesso limite di dimensione, stessi tipi e stesso controllo del nome degli altri upload
    # (prima un nome vuoto dava 500 e la copia non aveva limite).
    with tempfile.TemporaryDirectory(prefix='rt-inspect-') as folder:
        path = _save_uploads([file], MATERIAL_EXTENSIONS, folder)[0]
        return archive_service.inspect_upload(path, os.path.basename(path))


@router.post('/archive/slides-preview', response_class=Response,
             responses={200: {'content': {'application/pdf': {}}}},
             summary='Converte una presentazione nuova in un PDF di immagini per le anteprime')
def slides_preview(_actor: Actor, file: UploadFile = File(...)):
    """Rende le slide sul computer (convertitore di RT, Keynote, PowerPoint o LibreOffice) e
    le tiene nell'archivio: alla creazione della lezione non si convertono di nuovo."""
    import os
    import tempfile
    from rt.api.errors import ApiError
    from rt.api.routers.jobs import _save_uploads
    from rt.core.materials import render_slide_preview
    with tempfile.TemporaryDirectory(prefix='rt-slides-preview-') as folder:
        path = _save_uploads([file], {'.pptx'}, folder)[0]
        try:
            pdf = render_slide_preview(path)
        except Exception:
            raise ApiError(422, 'validation_error', f'Presentazione non leggibile: {os.path.basename(path)}.') from None
        if pdf is None:
            raise ApiError(409, 'slides_unavailable', 'Nessun convertitore delle slide disponibile su questo computer.')
        return FileResponse(pdf, media_type='application/pdf')


class ArchiveLesson(BaseModel):
    id: int | None
    titolo: str
    data: str
    materia: str = ''
    pagine: list[int] | None


class ArchiveRow(BaseModel):
    impronta: str
    nome: str
    tipo: str
    pagine_totali: int | None
    durata_s: float | None
    dimensione: int
    aggiunto_il: str
    materie: list[str]
    usi: int
    lezioni: list[ArchiveLesson]
    da_continuare: str | None
    versione: int


class ArchivePage(BaseModel):
    numero: int
    ignorata: bool
    lezione_id: int | None


class ArchiveDetail(ArchiveRow):
    pagine: list[ArchivePage]
    trascrizione_inizio: str


class ArchiveSummary(BaseModel):
    file: int
    da_continuare: int


class PagesRequest(BaseModel):
    pagine: list[int] = Field(min_length=1, max_length=100000)


class IgnoreRequest(PagesRequest):
    ignorata: bool


class CropRequest(BaseModel):
    rect: list[Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]] = Field(min_length=4, max_length=4)
    sostituisci: bool = False


class AddToLessonRequest(BaseModel):
    lesson_id: int
    uso: Literal['guida', 'contesto', 'integra'] = 'contesto'
    pagine: list[int] | None = None
    estrai: Literal['testo', 'immagini', 'solo_immagini'] = 'immagini'
    affidabilita: Literal['alta', 'normale', 'bassa'] | None = None
    nota: str | None = None

    @field_validator('nota')
    @classmethod
    def _validate_nota(cls, value: str | None) -> str | None:
        return normalize_source_nota(value)


class AddToMediaRequest(PagesRequest):
    lesson_id: int


# Le rotte statiche precedono quella con l'impronta.
@router.get('/archive', response_model=list[ArchiveRow])
def list_archive(_actor: Actor, materia: str | None = None, tipo: str | None = None, q: str | None = None):
    return archive_service.list_entries(materia, tipo, q)


@router.get('/archive/summary', response_model=ArchiveSummary)
def summary(_actor: Actor, materia: str | None = None):
    return archive_service.summary(materia=materia)


@router.get('/archive/{sha}', response_model=ArchiveDetail)
def detail(sha: str, _actor: Actor):
    return archive_service.detail(sha)


@router.get('/archive/{sha}/pages/{n}.png', response_class=Response,
            responses={200: {'content': {'image/png': {}, 'image/webp': {}, 'image/jpeg': {}}}})
def page_image(sha: str, n: int, _actor: Actor):
    from rt.core.materials import image_mime
    data = archive_service.page_bytes(sha, n)
    return Response(data, media_type=image_mime(data),
        headers={'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff'})


@router.get('/archive/{sha}/pages/{n}/thumb.webp', response_class=Response,
            responses={200: {'content': {'image/webp': {}}}})
def page_thumb(sha: str, n: int, _actor: Actor, v: int | str | None = None):
    data = archive_service.page_thumb_bytes(sha, n)
    return Response(
        data,
        media_type='image/webp',
        headers={
            'Cache-Control': 'private, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
        },
    )


@router.get('/archive/{sha}/audio', summary="Audio dell'archivio (supporta Range)",
            response_class=FileResponse, responses={200: {'content': {'audio/*': {}}}, 206: {'description': 'Contenuto parziale'}})
def audio(sha: str, _actor: Actor):
    from rt.api.routers.lessons import _AudioFileResponse
    return _AudioFileResponse(archive_service.audio_file(sha))


@router.get('/archive/{sha}/pages/{n}/info', response_model=ImageInfo)
def page_info(sha: str, n: int, _actor: Actor):
    description, text = archive_service.page_info(sha, n)
    return image_info(description, text)


@router.put('/archive/{sha}/ignored', response_model=ArchiveDetail)
def ignored(sha: str, body: IgnoreRequest, _actor: Actor):
    return archive_service.set_ignored(sha, body.pagine, body.ignorata)


@router.post('/archive/{sha}/pages/delete', response_model=ArchiveDetail)
def delete_pages(sha: str, body: PagesRequest, _actor: Actor):
    return archive_service.delete_pages(sha, body.pagine)


@router.post('/archive/{sha}/pages/{n}/crop', response_model=ArchiveRow)
def crop(sha: str, n: int, body: CropRequest, _actor: Actor):
    return archive_service.crop(sha, n, body.rect, body.sostituisci)


@router.delete('/archive/{sha}', status_code=204)
def delete_entry(sha: str, _actor: Actor):
    archive_service.delete_entry(sha)


@router.post('/archive/{sha}/add-to-lesson', response_model=Source, status_code=201)
def add_to_lesson(sha: str, body: AddToLessonRequest, _actor: Actor):
    return archive_service.add_to_lesson(sha, body.lesson_id, body.uso, body.pagine, body.estrai, body.affidabilita, body.nota)


@router.post('/archive/{sha}/add-to-media', response_model=list[EditorImage], status_code=201)
def add_to_media(sha: str, body: AddToMediaRequest, _actor: Actor):
    return archive_service.add_to_media(sha, body.lesson_id, body.pagine)
