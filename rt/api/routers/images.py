"""Immagini integrate da 'rt add-images' (RT4-F6): elenco con le descrizioni e file serviti
per l'anteprima nel documento. Il caricamento (POST /lessons/{id}/images) è un job, in jobs.py."""
from rt.core.archive import page_image_path, import_material_cache
from contextlib import suppress
import mimetypes
import os
import posixpath
import re
import tempfile
from typing import List, Optional
from urllib.parse import unquote, urlsplit

from fastapi import APIRouter, File, Form, Query, UploadFile
from starlette.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from rt.api import schemas
from rt.api.deps import Actor, LessonDir
from rt.api.errors import ApiError
from rt.core.portable import replace_file
from rt.storage import fs

router = APIRouter(tags=["immagini"])
# nomi scritti da add-images (hash breve + estensione): niente percorsi né file nascosti
_IMAGE_NAME = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(png|jpe?g|webp|gif|heic)$", re.IGNORECASE)


class LessonImage(BaseModel):
    macro_ids: List[str] = Field(default_factory=list, description="Macro unità a cui è assegnata")
    name: str = Field(description="Nome del file in assets/images o identificativo")
    url: str = Field(description="Percorso dell'API che serve il file")
    source: str = Field("", description="Origine: pdf:<file>#<pagina>, folder:<file>, websearch:<query>, material:...")
    source_name: str = Field("", description="Nome leggibile della fonte: nome del file, Dal web, Dall'editor")
    page: Optional[int] = Field(None, description="Numero di pagina per documenti multipagina")
    in_assets: bool = Field(True, description="True se il file è già presente in assets/images")
    units: List[str] = Field(default_factory=list, description="Unità in cui compare nel documento")
    slide_title: str = ""
    alt_text: str = ""
    caption: Optional[str] = Field(None, description="Didascalia scritta dall'utente; assente se è quella automatica")
    caption_auto: Optional[str] = Field(None, description="Didascalia automatica, che torna se quella dell'utente si toglie")
    in_document: bool = Field(description="True se il documento la richiama (finale se aggiornato, "
                                          "altrimenti l'anteprima dalla bozza)")
    crop_of: Optional[str] = Field(None, description="Hash o identificativo dell'immagine originale se ritaglio")
    crop_index: Optional[int] = Field(None, description="Indice progressivo del ritaglio per la pagina")
    descritta: bool = Field(True, description="True se l'immagine ha una descrizione vision (summary_keywords, ocr_text o visual_elements)")
    unplaced: bool = Field(False, description="True se la pagina dei materiali non è stata collocata automaticamente")
    suggested_macro: Optional[str] = Field(None, description="Macro unità più probabile per i materiali non collocati")
    text_excerpt: str = Field("", description="Estratto di testo per pagine dei materiali senza immagine")
    foreign_source: bool = Field(False, description="True se il file sorgente sembra appartenere a un'altra lezione")


class LessonImages(BaseModel):
    images: List[LessonImage]


class EditorImage(BaseModel):
    path: str = Field(description="Riferimento relativo da inserire nel Markdown: assets/images/…")
    name: str
    url: str
    alt_text: str


class MaterialPageRequest(BaseModel):
    source_id: str
    page: int
    lease_token: Optional[str] = None


@router.post("/lessons/{lesson_id}/media/images", response_model=EditorImage, status_code=201,
             summary="Carica un'immagine PNG, JPEG o GIF dall'editor nei media della lezione")
async def upload_editor_image(lesson_id: int, lesson_dir: LessonDir, _actor: Actor,
                              file: UploadFile = File(...), lease_token: Optional[str] = Form(None)):
    from rt.services.editor_media_service import MAX_IMAGE_BYTES, upload_image
    try:
        content = await file.read(MAX_IMAGE_BYTES + 1)
        return await run_in_threadpool(upload_image, lesson_id, lesson_dir, content, file.filename or '', lease_token)
    finally:
        await file.close()


@router.post("/lessons/{lesson_id}/media/material-page", response_model=EditorImage, status_code=201,
             summary="Copia una pagina dei materiali in assets/images")
def copy_material_page(lesson_id: int, lesson_dir: LessonDir, _actor: Actor, req: MaterialPageRequest):
    from rt.services.editor_media_service import copy_material_page_to_assets
    return copy_material_page_to_assets(
        lesson_id=lesson_id,
        lesson_dir=lesson_dir,
        source_id=req.source_id,
        page_number=req.page,
        lease_token=req.lease_token,
    )


def _archive_group_name(sha: str, desc: dict) -> str:
    """Nome del file d'archivio da cui viene la pagina: le pagine dello stesso PDF stanno in un gruppo."""
    import re
    from rt.core import archive
    try:
        meta = archive.find(sha) if sha else None
    except Exception:
        meta = None
    if meta and meta.get("nome"):
        return os.path.basename(str(meta["nome"]))
    # Lezione importata da un altro Mac: il file non è nel mio Archivio, ma l'alt lo nomina.
    ref = str(desc.get("alt_text") or "").rsplit(" — ", 1)[-1].strip()
    match = re.match(r"^(.*?),\s*pagina\s*\d+$", ref)
    name = (match[1] if match else ref).strip()
    return name or "Archivio"


def _asset_url(lesson_id: int, name: str) -> str:
    return f"/api/v1/lessons/{lesson_id}/assets/images/{name}"


def _is_described(desc: Optional[dict]) -> bool:
    if not desc:
        return False
    return bool(desc.get("summary_keywords") or desc.get("ocr_text") or desc.get("visual_elements"))


def _document_image_units(document: str) -> dict[str, dict[str, None]]:
    """Indicizza le immagini per nome. Una mappa vuota indica un'immagine prima dei titoli."""
    from rt.core.markdown_render import markdown_parser

    units_by_name: dict[str, dict[str, None]] = {}
    current_unit = None
    heading = None
    for token in markdown_parser().parse(document):
        if token.type == "heading_open" and token.level == 0:
            heading = token.tag
        if token.type != "inline":
            continue
        if heading in {"h2", "h3"}:
            pattern = r"^([0-9]+(?:\.[0-9]+)*)" if heading == "h3" else r"^([0-9]+)"
            match = re.match(pattern, token.content)
            if match:
                current_unit = match.group(1)
        heading = None
        for child in token.children or ():
            if child.type != "image":
                continue
            try:
                target = urlsplit(child.attrGet("src") or "")
            except ValueError:
                continue
            if target.scheme or target.netloc:
                continue
            path = posixpath.normpath(unquote(target.path).replace("\\", "/"))
            parent, name = posixpath.split(path)
            if parent in {"", "assets/images", "images"} and _IMAGE_NAME.fullmatch(name):
                units = units_by_name.setdefault(name, {})
                if current_unit is not None:
                    units[current_unit] = None
    return units_by_name


@router.get("/lessons/{lesson_id}/images", response_model=LessonImages,
            summary="Immagini della lezione con descrizione e presenza nel documento")
def list_images(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.pipeline.add_images import fill_material_texts, load_image_descriptions
    from rt.services.lesson_service import load_markdown_preview
    from rt.pipeline.image_placement import load_image_placement
    from rt.core.lesson_paths import lesson_path
    from rt.core.sources import load_sources
    from rt.core.materials import cached_pages
    import json

    placement = load_image_placement(lesson_dir) or {}
    document_images = _document_image_units(load_markdown_preview(lesson_dir) or "")
    descriptions = load_image_descriptions(lesson_dir)
    fill_material_texts(lesson_dir, descriptions)  # solo in memoria: la GET non scrive
    from rt.pipeline.image_captions import automatic_caption, load_image_captions, with_caption
    captions = load_image_captions(lesson_dir)

    unplaced_by_key: dict[tuple[str, int], dict] = {}
    mat_path = lesson_path(lesson_dir, "material_attachments.json")
    if fs.isfile(mat_path):
        try:
            with fs.open(mat_path, "r", encoding="utf-8") as f:
                mat_state = json.load(f)
            for item in mat_state.get("unplaced") or []:
                sid = item.get("source_id")
                pnum = item.get("page")
                if sid is not None and pnum is not None:
                    unplaced_by_key[(str(sid), int(pnum))] = item
        except Exception:
            pass

    images: list[LessonImage] = []
    processed_desc_hashes = set()
    covered_by_group: dict[str, dict[str, float]] = {}
    try:
        from rt.pipeline.image_decision import load_cache as load_image_decisions
        decisions = load_image_decisions(lesson_dir)
    except Exception:
        decisions = {}

    def _record_covered(group_name: str, source_tag: str, image_hash: str) -> None:
        if not source_tag.startswith(("pdf:", "folder:", "material:")):
            return
        entry = decisions.get(image_hash)
        if not isinstance(entry, dict):
            return
        cov = entry.get("covered")
        if isinstance(cov, (int, float)) and not isinstance(cov, bool):
            covered_by_group.setdefault(group_name, {})[image_hash] = float(cov)

    # 1. Pagine delle fonti materiali
    from rt.core.archive import file_type
    from rt.core.captions import page_alt
    sources = load_sources(lesson_dir)
    for src in sources:
        if src.rimossa_il:
            continue
        pages = cached_pages(lesson_dir, src)
        if not pages:
            continue
        src_name = os.path.basename(src.file)
        single_page = file_type(src.file) == "immagine"
        for page in pages:
            num = int(page.get("numero", 1))
            page_title = page.get("titolo")
            default_alt = page_alt(src_name, num, page_title, single_page=single_page)
            # Cerca se questa pagina è già in descriptions.json
            found_hash = None
            found_desc = None
            for h, d in descriptions.items():
                if d.get("crop_of"):
                    continue  # i ritagli stanno accanto alla pagina, non al suo posto
                s_tag = str(d.get("source") or "")
                if s_tag in (f"material:{src.id}:{num}", f"material:{src.impronta}:{num}",
                             f"pdf:{src_name}#{num}", f"pdf:{src.file}#{num}"):
                    found_hash = h
                    found_desc = d
                    break

            unplaced_entry = unplaced_by_key.get((src.id, num))
            if found_desc and found_hash:
                processed_desc_hashes.add(found_hash)
                rel = str(found_desc.get("filename") or "")
                name = os.path.basename(rel)
                units = list(document_images.get(name, ()))
                in_doc = name in document_images
                is_unplaced = (not in_doc) and bool(unplaced_entry is not None or found_desc.get("unplaced"))
                suggested_macro = (
                    str(unplaced_entry["macro_id"])
                    if (is_unplaced and unplaced_entry and unplaced_entry.get("macro_id") is not None)
                    else None
                )
                img_source = str(found_desc.get("source") or f"material:{src.id}:{num}")
                _record_covered(src_name, img_source, found_hash)
                images.append(LessonImage(
                    name=name,
                    url=_asset_url(lesson_id, name),
                    source=img_source,
                    source_name=src_name,
                    page=num,
                    in_assets=True,
                    units=units,
                    in_document=in_doc,
                    slide_title=str(found_desc.get("slide_title") or page_title or ""),
                    alt_text=str(with_caption(lesson_dir, found_desc, captions.get(found_hash)).get("alt_text") or default_alt),
                    caption=captions.get(found_hash),
                    caption_auto=automatic_caption(lesson_dir, {"alt_text": default_alt, **found_desc}),
                    crop_of=found_desc.get("crop_of"),
                    crop_index=found_desc.get("crop_index"),
                    descritta=_is_described(found_desc),
                    macro_ids=[mid for mid, hashes in placement.get("macros", {}).items() if found_hash in hashes],
                    unplaced=is_unplaced,
                    suggested_macro=suggested_macro,
                ))
            else:
                # Non ancora in assets: servita dal suo file in materials/<impronta>/, oppure scheda testo
                imgs = page.get("immagini", [])
                is_unplaced = unplaced_entry is not None
                suggested_macro = (
                    str(unplaced_entry["macro_id"])
                    if (is_unplaced and unplaced_entry and unplaced_entry.get("macro_id") is not None)
                    else None
                )
                if imgs:
                    page_img_rel = imgs[0]
                    img_filename = os.path.basename(page_img_rel)
                    url = f"/api/v1/lessons/{lesson_id}/materials/{src.impronta}/{img_filename}"
                    text_excerpt = ""
                    descritta = False
                else:
                    url = ""
                    raw_text = str(
                        page.get("testo")
                        or page.get("mapping_text")
                        or (unplaced_entry.get("text") if unplaced_entry else "")
                        or ""
                    ).strip()
                    text_excerpt = raw_text[:300]
                    descritta = True
                images.append(LessonImage(
                    name=f"material:{src.id}:{num}",
                    url=url,
                    source=f"material:{src.id}:{num}",
                    source_name=src_name,
                    page=num,
                    in_assets=False,
                    units=[],
                    in_document=False,
                    slide_title=str(page_title or ""),
                    alt_text=default_alt,
                    caption_auto=str(page_title or ""),
                    descritta=descritta,
                    macro_ids=[],
                    unplaced=is_unplaced,
                    suggested_macro=suggested_macro,
                    text_excerpt=text_excerpt,
                ))

    # 2. Immagini rimaste in descriptions.json (Arricchimento, web, editor, altre)
    for h, desc in descriptions.items():
        if h in processed_desc_hashes:
            continue
        rel = str(desc.get("filename") or "")
        name = os.path.basename(rel)
        if not _IMAGE_NAME.match(name):
            continue
        s_tag = str(desc.get("source") or "")
        page_num = None
        if s_tag.startswith("editor:"):
            group_name = "Dall'editor"
        elif s_tag.startswith("lavagna:"):
            group_name = "Lavagna"
        elif s_tag.startswith("websearch:") or s_tag.startswith("web:"):
            group_name = "Dal web"
        elif s_tag.startswith("pdf:"):
            target = s_tag.removeprefix("pdf:")
            if "#" in target:
                fn, pstr = target.rsplit("#", 1)
                group_name = os.path.basename(fn)
                page_num = int(pstr) if pstr.isdigit() else None
            else:
                group_name = os.path.basename(target)
        elif s_tag.startswith("folder:"):
            group_name = os.path.basename(s_tag.removeprefix("folder:"))
        elif s_tag.startswith("material:"):
            parts = s_tag.split(":")
            source_files = {src.id: os.path.basename(src.file) for src in sources}
            group_name = source_files.get(parts[1], "Materiali") if len(parts) > 1 else "Materiali"
            page_num = int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else None
        elif s_tag.startswith("archive:"):
            parts = s_tag.split(":")
            group_name = _archive_group_name(parts[1] if len(parts) > 1 else "", desc)
            page_num = int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else None
        else:
            group_name = s_tag or "Altre immagini"

        units = list(document_images.get(name, ()))
        in_doc = name in document_images
        unplaced_entry = None
        if s_tag.startswith("material:") and page_num is not None:
            parts = s_tag.split(":")
            if len(parts) > 1:
                unplaced_entry = unplaced_by_key.get((parts[1], page_num))
        is_unplaced = (not in_doc) and bool(unplaced_entry is not None or desc.get("unplaced"))
        suggested_macro = (
            str(unplaced_entry["macro_id"])
            if (is_unplaced and unplaced_entry and unplaced_entry.get("macro_id") is not None)
            else None
        )
        if not desc.get("crop_of"):
            _record_covered(group_name, s_tag, h)
        images.append(LessonImage(
            name=name,
            url=_asset_url(lesson_id, name),
            source=s_tag,
            source_name=group_name,
            page=page_num,
            in_assets=True,
            units=units,
            in_document=in_doc,
            slide_title=str(desc.get("slide_title") or ""),
            alt_text=str(with_caption(lesson_dir, desc, captions.get(h)).get("alt_text") or ""),
            caption=captions.get(h),
            caption_auto=automatic_caption(lesson_dir, desc),
            crop_of=desc.get("crop_of"),
            crop_index=desc.get("crop_index"),
            descritta=_is_described(desc),
            macro_ids=[mid for mid, hashes in placement.get("macros", {}).items() if h in hashes],
            unplaced=is_unplaced,
            suggested_macro=suggested_macro,
        ))

    foreign_groups = {
        group_name
        for group_name, scores in covered_by_group.items()
        if len(scores) >= 5 and sum(1 for c in scores.values() if c < 0.5) * 10 > len(scores) * 7
    }
    if foreign_groups:
        for img in images:
            if img.source.startswith(("pdf:", "folder:", "material:")) and img.source_name in foreign_groups:
                img.foreign_source = True

    def sort_key(img: LessonImage):
        priority = 0
        if img.source_name == "Dal web":
            priority = 2
        elif img.source_name == "Dall'editor":
            priority = 3
        return (priority, img.source_name, img.page if img.page is not None else 999999, img.crop_index or 0, img.name)

    images.sort(key=sort_key)
    return LessonImages(images=images)


@router.get("/lessons/{lesson_id}/assets/images/{name}", summary="File di un'immagine della lezione",
            response_class=Response, responses={200: {"content": {"image/*": {}}}})
def get_image(lesson_id: int, name: str, lesson_dir: LessonDir, _actor: Actor, max_dim: Optional[int] = Query(None, alias="max")):
    import hashlib
    import io
    from PIL import Image
    from rt.pipeline.add_images import get_images_dir
    if not _IMAGE_NAME.match(name):
        raise ApiError(404, "image_not_found", "Immagine inesistente.")
    path = os.path.join(get_images_dir(lesson_dir), name)
    if not fs.isfile(path):
        raise ApiError(404, "image_not_found", "Immagine inesistente.")
    headers = {"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff"}

    if max_dim is not None and max_dim > 0:
        with fs.open(path, "rb") as f:
            raw_bytes = f.read()
        sha = hashlib.sha256(raw_bytes).hexdigest()
        cache_dir = os.path.join(fs.data_dir(), "cache", "pdf-images")
        for extension, media_type in (("png", "image/png"), ("jpg", "image/jpeg")):
            cache_path = os.path.join(cache_dir, f"{sha}-{max_dim}.{extension}")
            try:
                with open(cache_path, "rb") as cf:
                    return Response(content=cf.read(), media_type=media_type, headers=headers)
            except FileNotFoundError:
                continue

        im = Image.open(io.BytesIO(raw_bytes))
        w, h = im.size
        longest = max(w, h)
        if longest > max_dim:
            ratio = max_dim / longest
            new_w = max(1, int(round(w * ratio)))
            new_h = max(1, int(round(h * ratio)))
            im = im.resize((new_w, new_h), Image.Resampling.LANCZOS)

        has_transparency = False
        if im.mode in ("RGBA", "LA"):
            alpha = im.getchannel("A")
            min_a, _max_a = alpha.getextrema()
            if min_a < 255:
                has_transparency = True
        elif im.mode == "P" and "transparency" in im.info:
            has_transparency = True

        if has_transparency:
            png_buf = io.BytesIO()
            im.save(png_buf, format="PNG", optimize=True)
            final_bytes = png_buf.getvalue()
            ext = "png"
            media_type = "image/png"
        else:
            rgb_im = im.convert("RGB") if im.mode != "RGB" else im
            jpeg_buf = io.BytesIO()
            rgb_im.save(jpeg_buf, format="JPEG", quality=82, optimize=True)
            jpeg_bytes = jpeg_buf.getvalue()

            png_buf = io.BytesIO()
            im.save(png_buf, format="PNG", optimize=True)
            png_bytes = png_buf.getvalue()

            if len(png_bytes) < len(jpeg_bytes):
                final_bytes = png_bytes
                ext = "png"
                media_type = "image/png"
            else:
                final_bytes = jpeg_bytes
                ext = "jpg"
                media_type = "image/jpeg"

        os.makedirs(cache_dir, exist_ok=True)
        cache_path = os.path.join(cache_dir, f"{sha}-{max_dim}.{ext}")
        # Due richieste nello stesso processo possono generare la stessa miniatura.
        fd, tmp_path = tempfile.mkstemp(dir=cache_dir, suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as cf:
                cf.write(final_bytes)
            replace_file(tmp_path, cache_path)
        finally:
            with suppress(FileNotFoundError):
                os.unlink(tmp_path)
        return Response(content=final_bytes, media_type=media_type, headers=headers)

    ext_map = {'.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif'}
    media_type: Optional[str] = ext_map.get(os.path.splitext(name)[1].lower()) or mimetypes.guess_type(name)[0] or "application/octet-stream"
    real = fs.real_path(path)
    if real:
        return FileResponse(real, media_type=media_type, headers=headers)
    with fs.open(path, "rb") as f:
        return Response(content=f.read(), media_type=media_type, headers=headers)


_MATERIAL_IMG_NAME = re.compile(r"^[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$", re.IGNORECASE)
_IMPRONTA_RE = re.compile(r"^[a-fA-F0-9]{16,64}$")


@router.get("/lessons/{lesson_id}/materials/{impronta}/{name}", summary="File di una pagina dei materiali",
            response_class=Response, responses={200: {"content": {"image/png": {}, "image/webp": {}, "image/jpeg": {}}}})
def get_material_image(lesson_id: int, impronta: str, name: str, lesson_dir: LessonDir, _actor: Actor):
    if not _IMPRONTA_RE.match(impronta) or not _MATERIAL_IMG_NAME.match(name):
        raise ApiError(404, "image_not_found", "Immagine inesistente.")
    from rt.core.sources import load_sources
    source = next((s for s in load_sources(lesson_dir) if s.impronta == impronta), None)
    if source is None:
        raise ApiError(404, 'image_not_found', 'Immagine inesistente.')
    import_material_cache(lesson_dir, source)
    path = page_image_path(impronta, name)
    if not fs.isfile(path):
        raise ApiError(404, "image_not_found", "Immagine inesistente.")
    ext = os.path.splitext(path)[1].lower()
    media_type = "image/webp" if ext == ".webp" else "image/jpeg" if ext in (".jpg", ".jpeg") else "image/png"
    headers = {"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff"}
    real = fs.real_path(path)
    if real:
        return FileResponse(real, media_type=media_type, headers=headers)
    with fs.open(path, "rb") as f:
        return Response(content=f.read(), media_type=media_type, headers=headers)


class RemoveFromTextRequest(BaseModel):
    image_names: list[str]
    lease_token: Optional[str] = None


@router.post("/lessons/{lesson_id}/media/remove-from-text", summary="Toglie immagini dal testo e da placement")
def remove_from_text(
    lesson_id: int,
    lesson_dir: LessonDir,
    _actor: Actor,
    req: RemoveFromTextRequest,
):
    from rt.services.editor_media_service import remove_images_from_lesson
    return remove_images_from_lesson(
        lesson_id=lesson_id,
        lesson_dir=lesson_dir,
        image_names=req.image_names,
        lease_token=req.lease_token,
    )


class ImageCaptionRequest(BaseModel):
    name: str = Field(..., description="Nome o identificativo dell'immagine")
    caption: str = Field("", max_length=300, description="Didascalia; vuota rimette quella automatica")
    lease_token: Optional[str] = None
    update_document: bool = Field(True, description="False se il testo lo cambia l'editor aperto")


@router.put("/lessons/{lesson_id}/media/caption", response_model=EditorImage,
            summary="Cambia la didascalia (testo alternativo) di un'immagine, ovunque compaia nella lezione")
def put_media_caption(lesson_id: int, lesson_dir: LessonDir, _actor: Actor, req: ImageCaptionRequest):
    from rt.services.editor_media_service import set_image_caption
    return set_image_caption(lesson_id=lesson_id, lesson_dir=lesson_dir, image_name=req.name, caption=req.caption,
                             lease_token=req.lease_token, update_document=req.update_document)


class DescribeImagesRequest(BaseModel):
    names: list[str] = Field(..., description="Nomi o identificativi delle immagini da descrivere")
    mock: bool = Field(False, description="Usa mock LLM")


@router.post("/lessons/{lesson_id}/media/describe", response_model=schemas.JobAccepted, status_code=202,
             summary="Descrive le immagini indicate con vision (o usa la descrizione in archivio)")
def describe_media(lesson_id: int, lesson_dir: LessonDir, actor: Actor, req: DescribeImagesRequest):
    from rt.api.jobs import enqueue_job
    return enqueue_job("describe_images", lesson_dir, {"names": req.names, "mock": req.mock}, actor)


class DeleteImagesRequest(BaseModel):
    names: list[str] = Field(default_factory=list, description="Nomi delle immagini da eliminare")
    image_names: Optional[list[str]] = Field(None, description="Alias per names")
    lease_token: Optional[str] = None
    update_document: bool = Field(True, description="False se il testo lo cambia l'editor aperto")

    def get_names(self) -> list[str]:
        return self.names or self.image_names or []


@router.post("/lessons/{lesson_id}/media/delete",
             summary="Elimina immagini dalla lezione (testo, posizionamento e file); le pagine dei materiali restano")
def delete_media(lesson_id: int, lesson_dir: LessonDir, _actor: Actor, req: DeleteImagesRequest):
    from rt.services.editor_media_service import delete_images
    return delete_images(lesson_id=lesson_id, lesson_dir=lesson_dir, image_names=req.get_names(),
                         lease_token=req.lease_token, update_document=req.update_document)


class CropImageRequest(BaseModel):
    image_name: str = Field(..., description="Nome o identificativo dell'immagine da ritagliare")
    rect: list[float] = Field(..., min_length=4, max_length=4,
                              description="Rettangolo relativo [left, top, width, height] tra 0.0 e 1.0")
    replace: bool = Field(False, description="Se True, sostituisce la pagina nel documento e in placement")
    lease_token: Optional[str] = Field(None, description="Token di lease dell'editor se aperto")
    update_document: bool = Field(True, description="False se il testo lo cambia l'editor aperto")


@router.post("/lessons/{lesson_id}/media/crop", response_model=EditorImage, status_code=201,
             summary="Ritaglia un'immagine o pagina (nuova immagine o sostituzione)")
def crop_media(
    lesson_id: int,
    lesson_dir: LessonDir,
    _actor: Actor,
    req: CropImageRequest,
) -> EditorImage:
    from rt.services.editor_media_service import crop_image
    res = crop_image(
        lesson_id=lesson_id,
        lesson_dir=lesson_dir,
        image_name=req.image_name,
        rect=req.rect,
        replace=req.replace,
        lease_token=req.lease_token,
        update_document=req.update_document,
    )
    return EditorImage(**res)





class ImageInfo(BaseModel):
    testo: str = Field("", description="Testo estratto: OCR o testo della pagina")
    descrizione: dict[str, str] = Field(default_factory=dict,
        description="Campi della descrizione presenti: slide_title, visual_elements, summary_keywords, alt_text")
    ruolo: Optional[str] = Field(None, description="Ruolo scelto dal modello decisionale: contenuto, introduttiva, irrilevante")


DESCRIPTION_FIELDS = ("slide_title", "visual_elements", "summary_keywords", "alt_text")


def image_info(description: dict, text: str = "") -> ImageInfo:
    def clean(value):
        return ", ".join(map(str, value)) if isinstance(value, list) else str(value or "").strip()
    return ImageInfo(testo=clean(description.get("ocr_text")) or text.strip(),
                     descrizione={k: clean(description.get(k)) for k in DESCRIPTION_FIELDS if clean(description.get(k))},
                     ruolo=description.get("ruolo"))


@router.get("/lessons/{lesson_id}/media/info", response_model=ImageInfo,
            summary="Testo estratto, descrizione e ruolo di un'immagine della lezione")
def media_info(lesson_id: int, lesson_dir: LessonDir, _actor: Actor, name: str = Query(...)):
    from rt.pipeline.add_images import load_image_descriptions
    from rt.pipeline.image_captions import with_captions
    descriptions = with_captions(lesson_dir, load_image_descriptions(lesson_dir))
    found = descriptions.get(name) or next((d for d in descriptions.values()
        if os.path.basename(d.get("filename", "")) == os.path.basename(name) or d.get("source") == name), None)
    if found is None:
        raise ApiError(404, "image_not_found", "Immagine non trovata.")
    return image_info(found)
