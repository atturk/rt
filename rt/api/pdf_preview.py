"""Anteprima del PDF: lo stesso motore dell'esportazione, tenuto aperto mentre si provano margini e immagini.

Playwright e PyMuPDF si usano da un thread solo, sempre lo stesso: il browser resta aperto fra una
modifica e l'altra (una nuova impaginazione costa decimi di secondo) e si chiude dopo IDLE_SECONDS."""
import logging
import os
import re
import threading
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, List, Optional, Tuple

from rt.api import schemas
from rt.api.errors import ApiError

IDLE_SECONDS = 120.0
KEPT_PREVIEWS = 4
MAX_PAGE_PIXELS = 2400
_MARK = re.compile(r"^https://rt\.invalid/(img|b)/(.+)$")
logger = logging.getLogger(__name__)


class PdfPreviewer:
    def __init__(self) -> None:
        self._executor: Optional[ThreadPoolExecutor] = None
        self._lock = threading.Lock()
        self._timer: Optional[threading.Timer] = None
        # Da qui in giù: solo dal thread dell'anteprima.
        self._playwright: Any = None
        self._browser: Any = None
        self._page: Any = None
        self._auth_session: Optional[str] = None
        self._opened: Optional[Tuple[int, str]] = None
        self._stamps: Dict[str, Optional[bytes]] = {}
        self._documents: "OrderedDict[str, Tuple[int, Any]]" = OrderedDict()

    # ---------------------------------------------------------------- da qualsiasi thread

    def render(self, lesson_id: int, port: int, body: schemas.PdfPreviewRequest, *, qr: bool) -> Dict[str, Any]:
        return self._run(lambda: self._render(lesson_id, port, body, qr))

    def page_png(self, lesson_id: int, preview_id: str, number: int, width: int) -> bytes:
        return self._run(lambda: self._page_png(lesson_id, preview_id, number, width))

    def close(self) -> None:
        """Chiude il browser e dimentica le anteprime (allo spegnimento di RT)."""
        with self._lock:
            executor, self._executor = self._executor, None
            if self._timer:
                self._timer.cancel()
        if executor:
            executor.submit(self._close)
            executor.shutdown(wait=True)

    def _run(self, work: Callable[[], Any]) -> Any:
        with self._lock:
            if self._executor is None:
                self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="rt-pdf-preview")
            if self._timer:
                self._timer.cancel()
            self._timer = threading.Timer(IDLE_SECONDS, self._executor.submit, (self._close,))
            self._timer.daemon = True
            self._timer.start()
            future = self._executor.submit(work)
        return future.result()

    # ---------------------------------------------------------------- solo dal thread dell'anteprima

    def _open(self, lesson_id: int, port: int, session: str) -> Any:
        if self._opened == (lesson_id, session) and self._page is not None:
            return self._page
        from playwright.sync_api import sync_playwright
        from rt.api import auth
        from rt.api.routers.lessons import launch_pdf_browser, open_print_page
        from rt.core import components

        self._close_page()
        if self._browser is None or not self._browser.is_connected():
            self._close_browser()
            if not os.environ.get("PLAYWRIGHT_BROWSERS_PATH", "").strip():
                os.environ["PLAYWRIGHT_BROWSERS_PATH"] = components.browsers_dir()
            try:
                self._playwright = sync_playwright().start()
            except Exception as exc:
                status = components.ensure_browser_fallback_download()
                raise ApiError(409, "pdf_browser_missing", components.pdf_browser_missing_message(status)) from exc
            try:
                self._browser = launch_pdf_browser(self._playwright)
            except BaseException:
                self._close_browser()
                raise
        self._auth_session = auth.create_session()
        try:
            self._page = open_print_page(self._browser, self._auth_session, lesson_id, port)
        except BaseException:
            self._close_browser()
            raise
        self._opened = (lesson_id, session)
        return self._page

    def _render(self, lesson_id: int, port: int, body: schemas.PdfPreviewRequest, qr: bool) -> Dict[str, Any]:
        import pymupdf
        from rt.api.routers.lessons import _stamp_first_page, apply_print_layout, print_pdf, print_stamp

        options = body.options
        images = {key: place.model_dump() for key, place in body.images.items()}
        page = self._open(lesson_id, port, body.session)
        try:
            layout = apply_print_layout(page, options, images, mark=True)
            pdf = print_pdf(page, options)
            if qr and options.format not in self._stamps:
                self._stamps[options.format] = print_stamp(page, options)
        except Exception:
            # Una pagina rotta (browser chiuso dal sistema, memoria finita) non deve restare per la prossima.
            self._close_browser()
            raise
        document = pymupdf.open(stream=pdf, filetype="pdf")
        marks = _marks(document)
        stamp = self._stamps.get(options.format) if qr else None
        if stamp:
            document.close()
            document = pymupdf.open(stream=_stamp_first_page(pdf, stamp), filetype="pdf")
        preview_id = uuid.uuid4().hex
        self._documents[preview_id] = (lesson_id, document)
        while len(self._documents) > KEPT_PREVIEWS:
            self._documents.popitem(last=False)[1][1].close()
        blocks = [{**marks["b", str(block["i"])], **block} for block in layout["blocks"] if ("b", str(block["i"])) in marks]
        return {
            "id": preview_id,
            "pages": [{"width": p.rect.width, "height": p.rect.height} for p in document],
            "blocks": blocks,
            "images": [{"key": image["key"], "label": image["label"], "rect": marks.get(("img", str(n)))}
                       for n, image in enumerate(layout["images"])],
            "block_count": layout["count"],
            "fonts": layout["fonts"],
        }

    def _page_png(self, lesson_id: int, preview_id: str, number: int, width: int) -> bytes:
        import pymupdf
        owner, document = self._documents.get(preview_id, (None, None))
        if owner != lesson_id or not 1 <= number <= document.page_count:
            raise ApiError(404, "pdf_preview_expired", "L'anteprima non è più disponibile.")
        page = document[number - 1]
        scale = min(width, MAX_PAGE_PIXELS) / page.rect.width
        return page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), annots=False).tobytes("png")

    def _close_page(self) -> None:
        from rt.api import auth
        page, self._page, self._opened = self._page, None, None
        self._stamps.clear()
        session, self._auth_session = self._auth_session, None
        if page is not None:
            try:
                page.context.close()
            except Exception:
                logger.debug("Anteprima PDF: pagina già chiusa", exc_info=True)
        if session:
            auth.drop_session(session)

    def _close_browser(self) -> None:
        self._close_page()
        browser, self._browser = self._browser, None
        playwright, self._playwright = self._playwright, None
        for close in (browser and browser.close, playwright and playwright.stop):
            try:
                if close:
                    close()
            except Exception:
                logger.debug("Anteprima PDF: browser già chiuso", exc_info=True)

    def _close(self) -> None:
        self._close_browser()
        while self._documents:
            self._documents.popitem()[1][1].close()


def _marks(document: Any) -> Dict[Tuple[str, str], Dict[str, Any]]:
    """Dove sono finiti immagini e blocchi: i segni di rtPrint.apply sono link, che Chromium riporta nel PDF.
    Di un blocco a cavallo di due pagine conta il pezzo sulla prima."""
    found: Dict[Tuple[str, str], List[Any]] = {}
    for number, page in enumerate(document, start=1):
        for link in page.get_links():
            match = _MARK.match(link.get("uri") or "")
            if not match:
                continue
            key = (match[1], match[2])
            known = found.get(key)
            if known is None:
                found[key] = [number, +link["from"]]
            elif known[0] == number:
                known[1] |= link["from"]
    return {key: {"page": number, "x": rect.x0, "y": rect.y0, "width": rect.width, "height": rect.height}
            for key, (number, rect) in found.items()}


previewer = PdfPreviewer()
