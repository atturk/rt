"""Stato e gestione dei componenti scaricabili di RT (modello STT e browser per le catture)."""
import os
import threading
import time
from typing import Any, Literal, Optional

from fastapi import APIRouter
from pydantic import BaseModel, Field

from rt.api.deps import Actor
from rt.api.errors import ApiError, ErrorResponse
from rt.core import components

router = APIRouter(tags=["componenti"])

_COMPONENTS_CACHE_TTL = 10.0
_cache_lock = threading.Lock()
_cache_entry: Optional[tuple[tuple[Any, ...], float, list[dict[str, Any]]]] = None


def _state_file_stamp() -> Optional[tuple[int, int]]:
    try:
        st = os.stat(components._state_file())
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _cache_key() -> tuple[Any, ...]:
    from rt.core import config as rt_config, materials, onnx_stt
    from rt.llm import enrichment_media

    return (
        os.environ.get("RT_DATA_DIR", ""),
        os.environ.get("RT_STT_MODELS_DIR", ""),
        os.environ.get("PLAYWRIGHT_BROWSERS_PATH", ""),
        os.environ.get("RT_MACPARAKEET_MODELS_DIR", ""),
        os.environ.get("HOME", ""),
        _state_file_stamp(),
        id(components.list_components),
        id(components.get_component),
        id(components.browser_available),
        id(onnx_stt.available),
        id(rt_config.effective_engine),
        id(rt_config.is_apple_silicon),
        id(enrichment_media.detect_system_browser),
        id(materials._has_keynote),
        id(materials._has_powerpoint),
        id(materials._soffice),
        id(components.sys.platform),
    )


def invalidate_components_cache() -> None:
    global _cache_entry
    with _cache_lock:
        _cache_entry = None


def cached_list_components() -> list[dict[str, Any]]:
    global _cache_entry
    if any(components.is_download_active(cid) for cid in components.VALID_COMPONENT_IDS):
        invalidate_components_cache()
        return components.list_components()

    key = _cache_key()
    now = time.monotonic()
    with _cache_lock:
        if _cache_entry is not None:
            cached_key, cached_at, cached_items = _cache_entry
            if cached_key == key and (now - cached_at) < _COMPONENTS_CACHE_TTL:
                return [dict(item) for item in cached_items]

    items = components.list_components()
    if any(item.get("state") == "downloading" for item in items):
        return items
    with _cache_lock:
        _cache_entry = (_cache_key(), time.monotonic(), [dict(item) for item in items])
    return items


def warm_components_cache() -> None:
    try:
        cached_list_components()
    except Exception:
        pass


class ComponentStatus(BaseModel):
    id: Literal["transcription", "macparakeet", "browser", "libreoffice"]
    name: str
    description: str
    detail: str
    required: bool
    state: Literal["not_downloaded", "downloading", "paused", "ready", "error"]
    downloaded_bytes: int = Field(0, ge=0)
    total_bytes: Optional[int] = Field(None, ge=0)
    download_bytes: Optional[int] = Field(None, ge=0)
    disk_bytes: Optional[int] = Field(None, ge=0)
    approx_bytes: int = Field(ge=0)
    percent: Optional[int] = Field(None, ge=0, le=100)
    eta_seconds: Optional[float] = None
    eta_label: Optional[str] = None
    error: Optional[str] = None
    error_detail: Optional[str] = None
    available: bool = True
    unavailable_reason: Optional[str] = None
    system_browser: Optional[str] = None
    system_app: Optional[str] = None
    in_use: Optional[Literal["component", "system"]] = None


def _handle_error(exc: components.ComponentError) -> ApiError:
    if isinstance(exc, components.ComponentNotFound):
        return ApiError(404, "component_not_found", str(exc))
    if isinstance(exc, components.ComponentUnavailable):
        return ApiError(409, "component_unavailable", str(exc))
    if isinstance(exc, components.ComponentBusy):
        return ApiError(409, "component_busy", str(exc))
    return ApiError(500, "component_error", str(exc))


@router.get("/components", response_model=list[ComponentStatus],
            summary="Stato e avanzamento dei componenti scaricabili di RT")
def list_components_endpoint(_actor: Actor) -> list[ComponentStatus]:
    return [ComponentStatus(**item) for item in cached_list_components()]


@router.post("/components/{component_id}/download", response_model=ComponentStatus, status_code=202,
             summary="Avvia o riprende il download in background di un componente",
             responses={404: {"model": ErrorResponse}, 409: {"model": ErrorResponse}})
def download_component_endpoint(component_id: str, _actor: Actor) -> ComponentStatus:
    try:
        invalidate_components_cache()
        return ComponentStatus(**components.start_download(component_id))
    except components.ComponentError as exc:
        raise _handle_error(exc) from None


@router.post("/components/{component_id}/cancel", response_model=ComponentStatus,
             summary="Mette in pausa o annulla il download in corso di un componente",
             responses={404: {"model": ErrorResponse}})
def cancel_component_endpoint(component_id: str, _actor: Actor) -> ComponentStatus:
    try:
        invalidate_components_cache()
        return ComponentStatus(**components.cancel_download(component_id))
    except components.ComponentError as exc:
        raise _handle_error(exc) from None


@router.delete("/components/{component_id}", response_model=ComponentStatus,
               summary="Elimina da disco i file di un componente scaricato",
               responses={404: {"model": ErrorResponse}, 409: {"model": ErrorResponse}})
def delete_component_endpoint(component_id: str, _actor: Actor) -> ComponentStatus:
    try:
        invalidate_components_cache()
        return ComponentStatus(**components.delete_component(component_id))
    except components.ComponentError as exc:
        raise _handle_error(exc) from None
