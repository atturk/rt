"""Lezioni: elenco, dettaglio, stato delle fasi, documento, audio, export, outline, issue, costi."""
import errno
import logging
import os
from typing import List, Literal, Optional

from fastapi import APIRouter, Query, Request
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from rt.api import schemas
from rt.api.deps import Actor, LessonDir
from rt.api.errors import ApiError
from rt.services import lesson_service
from rt.storage import fs

router = APIRouter(tags=["lezioni"])


def _lesson_id(lesson_dir: str) -> int:
    lesson_id = lesson_service.lesson_id_for_dir(lesson_dir)
    if lesson_id is None:
        raise ApiError(404, "lesson_not_found", "Lezione non trovata.")
    return lesson_id


class SampleLessonOut(BaseModel):
    lesson_id: int = Field(description="ID della lezione di esempio importata")
    materia: str = Field(description="Materia (ESEMPIO)")
    titolo: str = Field(description="Titolo della lezione di esempio")


@router.post("/lessons/sample", response_model=SampleLessonOut, status_code=201, summary="Importa la lezione di esempio inclusa in RT")
def import_sample_lesson(_actor: Actor):
    from rt.core import paths
    from rt.services.lesson_import_service import import_archive
    sample_path = paths.sample_lesson_path()
    if not os.path.isfile(sample_path):
        from scripts.make_sample_lesson import build_sample_lesson
        build_sample_lesson(sample_path)
    lesson_id = import_archive(sample_path, on_existing="keep", is_sample=True)
    lesson_dir = lesson_service.resolve_lesson_dir(lesson_id)
    detail = lesson_service.lesson_detail(lesson_id, lesson_dir)
    return SampleLessonOut(
        lesson_id=lesson_id,
        materia="ESEMPIO" if detail.get("is_sample") else (detail.get("materia") or "ESEMPIO"),
        titolo=detail.get("titolo") or "Introduzione a RT",
    )


@router.get("/lessons", response_model=List[schemas.LessonSummary], summary="Elenco delle lezioni (come la dashboard)")
def list_lessons(
    _actor: Actor,
    materia: Optional[str] = Query(None, description="Filtra per materia"),
    state: Optional[str] = Query(None, description="Filtra per stato del workflow (es. completato)"),
    q: Optional[str] = Query(None, description="Testo libero su cartella, titolo, argomenti"),
):
    from rt.services.lesson_delete_service import recover_pending_deletions
    recover_pending_deletions()
    return lesson_service.list_lessons(materia=materia, state=state, text=q)


@router.post("/lessons/study-summary", response_model=schemas.StudySummary,
             summary="Riepilogo di studio di un gruppo o di una selezione di lezioni")
def study_summary(body: schemas.StudySummaryRequest, _actor: Actor):
    from rt.services.study_summary import build_summary
    return build_summary(body.lesson_ids)


@router.post("/lessons/recall-wrong/restore", response_model=schemas.WrongRestoreResult,
             summary="Rimette da porre le domande sbagliate delle lezioni, per ripassarle")
def restore_wrong(body: schemas.WrongRestoreRequest, _actor: Actor):
    from rt.services.study_summary import restore_wrong as restore
    return {"keys": restore(body.lesson_ids, body.keys)}


@router.post("/lessons/batch/pipeline", response_model=schemas.BatchPipelineResult, status_code=202,
             summary="Accoda la pipeline per una selezione di lezioni")
def batch_pipeline(body: schemas.BatchPipelineRequest, actor: Actor):
    from rt.api.jobs import queue
    from rt.api.routers.jobs import start_job
    from rt.api.routers.lesson_sources import UpdateRequest, update_lesson
    from rt.services.errors import ServiceError
    from rt.services.jobs import ACTIVE_STATES, LessonHasActiveJob

    queued, skipped = [], []
    # Ripetere un id nella selezione non deve accodare due lavori.
    for lesson_id in dict.fromkeys(body.lesson_ids):
        reason = None
        try:
            lesson_dir = lesson_service.resolve_lesson_dir(lesson_id)
            active = queue().list(state=list(ACTIVE_STATES), lesson_id=lesson_dir)
            if any(job.type != "documents" for job in active):
                reason = "Lezione in lavorazione"
            elif body.mode == "reingest":
                accepted = update_lesson(lesson_id, UpdateRequest(mode="rebuild", reingest=True,
                                                                  with_review=body.with_review), lesson_dir, actor)
            else:
                accepted = start_job(lesson_id, schemas.JobRequest(type="run_pipeline", force=body.mode == "force",
                                                                   with_review=body.with_review), lesson_dir, actor)
        except lesson_service.LessonNotFound:
            reason = "Lezione non trovata"
        except LessonHasActiveJob:
            reason = "Lezione in lavorazione"
        except (ApiError, ServiceError) as exc:
            if exc.code in {"lesson_busy", "document_edit_busy"}:
                reason = "Lezione in lavorazione"
            elif exc.code in {"reingest_unavailable", "sources_empty"}:
                reason = "Ripartenza da capo non disponibile"
            else:
                raise
        if reason:
            skipped.append({"lesson_id": lesson_id, "motivo": reason})
        else:
            queued.append({"lesson_id": lesson_id, "job_id": accepted["job_id"]})
    return {"queued": queued, "skipped": skipped}


@router.delete("/lessons/{lesson_id}", status_code=204, summary="Elimina una lezione e i suoi media")
def delete_lesson(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.lesson_delete_service import delete_lesson as delete
    delete(lesson_id, lesson_dir)


@router.get("/lessons/{lesson_id}", response_model=schemas.LessonDetail,
            summary="Dettaglio di una lezione: fasi, costi, stato (come 'rt status' e 'rt cost')")
def get_lesson(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    return lesson_service.lesson_detail(lesson_id, lesson_dir)


@router.get("/lessons/{lesson_id}/debug-log", response_model=schemas.DebugLogOut,
            summary="Raccoglie log e dettagli tecnici della lezione per il debug (senza segreti)")
def get_lesson_debug_log(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.debug_bundle import lesson_debug_text
    text, meta = lesson_debug_text(lesson_dir, lesson_id)
    return schemas.DebugLogOut(testo=text, bytes=meta["bytes"], troncato=meta["troncato"])


@router.post("/lessons/{lesson_id}/notices/{notice_id}/dismiss", response_model=schemas.Message,
             summary="Chiude un avviso sulla lezione")
def dismiss_lesson_notice_endpoint(lesson_id: int, notice_id: str, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.lesson_notices import dismiss_lesson_notice
    dismiss_lesson_notice(lesson_dir, notice_id)
    return {"message": "Avviso chiuso."}


@router.patch("/lessons/{lesson_id}/metadata", response_model=schemas.LessonDetail,
              summary="Modifica i metadati e rinomina la cartella; 409 con un job attivo")
def patch_metadata(lesson_id: int, body: schemas.LessonMetadataUpdate, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.lesson_metadata_service import update_metadata
    return update_metadata(lesson_id, lesson_dir, body.model_dump(exclude_unset=True))


@router.get("/lessons/{lesson_id}/phases", response_model=schemas.PhaseReport,
            summary="Freschezza delle fasi e report di validazione di outline e draft")
def get_phases(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    return lesson_service.phase_report(lesson_dir)


@router.post("/lessons/{lesson_id}/phases/{phase}/validate", response_model=schemas.PhaseValidationResult,
             summary="Valida a mano una fase senza rieseguirla (come 'rt validate-phase')",
             description="Registra la fase come VALID per gli input attuali (per esempio dopo una modifica "
                         "voluta ai suoi file). 409 phase_not_validatable se l'artefatto manca o non è "
                         "valido, se una fase a monte non è valida o se la fase è incompleta; 409 "
                         "lesson_busy con un job in coda o in esecuzione sulla lezione.")
def validate_phase(lesson_id: int, phase: Literal["prepare", "outline", "rewrite", "review", "build"],
                   lesson_dir: LessonDir, actor: Actor):
    from rt.services.phase_validation_service import validate_phase as validate
    return validate(lesson_dir, phase, lesson_id=lesson_id, actor=str(actor), channel="api")


@router.get("/lessons/{lesson_id}/document", response_model=schemas.LessonDocument,
            summary="Documento Markdown finale (o anteprima) con HTML sanificato e timecode")
def get_document(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    return lesson_service.lesson_document(lesson_dir)


@router.get("/lessons/{lesson_id}/relevance", response_model=schemas.UnitRelevanceOverview,
            summary="Classificazioni del classificatore, correzioni per ogni unità e riepilogo")
def get_unit_relevance(lesson_id: int, lesson_dir: LessonDir, _actor: Actor, view: Literal["draft", "resolved"] = "draft"):
    from rt.services.unit_relevance import list_units
    return list_units(lesson_dir, view=view)


@router.post("/lessons/{lesson_id}/relevance/run", response_model=schemas.JobAccepted, status_code=202,
             summary="Accoda l'attribuzione delle etichette del classificatore alle unità (come 'rt relevance'); 409 relevance_disabled se il classificatore è spento")
def run_unit_relevance(lesson_id: int, body: schemas.UnitRelevanceRun, lesson_dir: LessonDir, actor: Actor):
    from rt.api.jobs import enqueue_job
    from rt.services.unit_relevance import ensure_can_run
    ensure_can_run()
    return enqueue_job("unit_relevance", lesson_dir, {"force": body.force, "mock": body.mock}, actor)


@router.put("/lessons/{lesson_id}/relevance/{unit_id}", response_model=schemas.UnitRelevanceOverview,
            summary="Corregge o ripristina la classificazione di un'unità")
def put_unit_relevance(lesson_id: int, unit_id: str, body: schemas.UnitRelevanceOverride,
                       lesson_dir: LessonDir, actor: Actor):
    from rt.services.classifier_view import correct, units_view
    from rt.services.unit_relevance import list_units
    try:
        correct(lesson_dir,"relevance",unit_id,body.category,actor=str(actor))
        return list_units(lesson_dir,view=units_view(lesson_dir)[1])
    except KeyError:
        raise ApiError(404, "unit_not_found", "Unità non trovata nella bozza.")


@router.get("/lessons/{lesson_id}/sections", response_model=schemas.SectionLabels,
            summary="Etichette nascoste delle unità (macro-sezioni) per casi clinici ed esercizi")
def get_section_labels(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.section_labels import view
    return view(lesson_dir)


@router.put("/lessons/{lesson_id}/sections/{section_id}", response_model=schemas.SectionLabels,
            summary="Corregge o ripristina l'etichetta di un tipo personalizzato di un'unità")
def put_section_label(lesson_id: int, section_id: str, body: schemas.SectionLabelOverride,
                      lesson_dir: LessonDir, _actor: Actor):
    from rt.services.classifier_view import correct
    from rt.services.section_labels import view
    try:
        correct(lesson_dir,"custom:" + body.kind,section_id,body.value)
        return view(lesson_dir)
    except KeyError:
        raise ApiError(404, "section_not_found", "Unità non trovata nella scaletta.")
    except ValueError as exc:
        raise ApiError(422, "validation_error", str(exc))


@router.post("/lessons/{lesson_id}/document/check", response_model=schemas.DocumentEditCheck,
             summary="Anteprima e controllo del Markdown modificato, senza salvare (funzione beta)")
def check_document(lesson_id: int, body: schemas.DocumentEditIn, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.document_edit_service import check_document_edit
    return check_document_edit(lesson_dir, body.markdown)


@router.post("/lessons/{lesson_id}/document/lease", response_model=schemas.DocumentEditLease)
def acquire_document_lease(lesson_id: int, lesson_dir: LessonDir, _actor: Actor,
                           token: Optional[str] = None, recover: bool = False):
    from rt.services.document_edit_lease import acquire
    return acquire(lesson_id, token, recover=recover)


@router.delete("/lessons/{lesson_id}/document/lease", status_code=204)
def release_document_lease(lesson_id: int, lesson_dir: LessonDir, _actor: Actor, token: str):
    from rt.services.document_edit_lease import release
    from rt.services.documents_service import flush_pending_documents
    if release(lesson_id, token):
        flush_pending_documents(lesson_dir)


@router.put("/lessons/{lesson_id}/document/draft", response_model=schemas.DocumentEditResult,
            summary="Salva l'anteprima modificata nella bozza: testo, titoli, timecode, immagini (funzione beta)")
def put_document_draft(lesson_id: int, body: schemas.DocumentEditIn, lesson_dir: LessonDir, _actor: Actor):
    from rt.api.jobs import ensure_no_running_job
    from rt.services.document_edit_lease import assert_editable
    from rt.services.document_edit_service import DocumentEditError, save_document_edit
    ensure_no_running_job(lesson_dir)
    assert_editable(lesson_id, body.lease_token)
    try:
        return save_document_edit(lesson_dir, body.markdown)
    except DocumentEditError as exc:
        raise ApiError(422, "document_invalid", "L'anteprima modificata non si può salvare: " + str(exc),
                       {"errors": exc.errors})


@router.get("/lessons/{lesson_id}/document/pipeline-version", response_model=schemas.DocumentPipelineVersion,
            summary="Versione della pipeline disponibile e conteggio delle unità modificate")
def get_pipeline_version(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.document_restore_service import pipeline_version
    return pipeline_version(lesson_dir)


@router.post("/lessons/{lesson_id}/document/restore-pipeline", response_model=schemas.DocumentRestoreResult,
             summary="Ripristina testo, titoli, timecode e immagini; mantiene le decisioni della revisione")
def restore_pipeline(lesson_id: int, lesson_dir: LessonDir, _actor: Actor,
                     body: schemas.DocumentRestoreIn = schemas.DocumentRestoreIn()):
    from rt.services.document_restore_service import restore_pipeline_version
    return restore_pipeline_version(lesson_id, lesson_dir, body.lease_token)


logger = logging.getLogger(__name__)


def _is_client_disconnect(exc: BaseException) -> bool:
    if isinstance(exc, (ConnectionResetError, BrokenPipeError, ConnectionAbortedError)):
        return True
    if isinstance(exc, OSError):
        return exc.errno in (errno.ECONNRESET, errno.EPIPE, errno.ECONNABORTED) or getattr(exc, "winerror", None) in (
            10054,
            10053,
            995,
        )
    return False


class _AudioFileResponse(FileResponse):
    """FileResponse che ignora senza traceback l'interruzione della connessione da parte del client."""

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except OSError as exc:
            if not _is_client_disconnect(exc):
                raise
            logger.debug("Streaming audio interrotto dal client (%s): %s", scope.get("path", ""), exc)


@router.get("/lessons/{lesson_id}/audio", summary="Audio della lezione (supporta Range)",
            response_class=FileResponse, responses={200: {"content": {"audio/*": {}}}, 206: {"description": "Contenuto parziale"}})
def get_audio(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.audio_service import playable_audio
    return _AudioFileResponse(playable_audio(_audio_path(lesson_dir)))


def _audio_path(lesson_dir: str) -> str:
    path = lesson_service.lesson_audio_file(lesson_dir)
    if path is None:
        raise ApiError(404, "audio_not_found", "Nessun audio disponibile per questa lezione.")
    return path


@router.get("/lessons/{lesson_id}/audio/waveform", response_model=schemas.Waveform,
            summary="Forma d'onda dell'audio per il player (ready=false mentre si calcola)")
def get_waveform(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.services.audio_service import waveform
    peaks = waveform(_audio_path(lesson_dir))
    return {"ready": peaks is not None, "peaks": peaks or []}


def _local_port(request: Request) -> int:
    """Porta su cui ascolta questo server. Da Tailscale Serve (https://mac.ts.net) l'URL della
    richiesta non ha porta: il browser del PDF deve comunque andare su 127.0.0.1:<porta locale>."""
    from rt.api.server import DEFAULT_PORT
    server = request.scope.get("server") or (None, None)
    return int(server[1] or request.url.port or DEFAULT_PORT)


RT_SITE_URL = "https://atturk.github.io/rt/"
# Preferenza personale (Impostazioni › Aspetto): false toglie il QR di RT dai PDF.
PDF_QR_PREFERENCE = "pdf.qr-sito"
# Scelte della schermata di esportazione: l'aspetto in uso e quello predefinito valgono per tutti
# i PDF, le immagini per la lezione (+ id).
PDF_OPTIONS_PREFERENCE = "pdf.opzioni"
PDF_DEFAULTS_PREFERENCE = "pdf.predefinite"
PDF_IMAGES_PREFERENCE = "pdf.immagini."


def _stamp_first_page(pdf: bytes, stamp: bytes) -> bytes:
    """Sovrappone il timbro QR alla prima pagina di `pdf`, mantenendo testo e link.
    Se qualcosa non riesce registra un avviso e restituisce `pdf` invariato."""
    try:
        import pymupdf

        with pymupdf.open(stream=pdf, filetype="pdf") as doc, pymupdf.open(stream=stamp, filetype="pdf") as st:
            if doc.page_count == 0 or st.page_count == 0:
                return pdf
            first = doc[0]
            first.show_pdf_page(first.rect, st, 0, overlay=True)
            copied_link = False
            for link in st[0].get_links():
                if link.get("kind") == pymupdf.LINK_URI and link.get("uri"):
                    first.insert_link({
                        "kind": pymupdf.LINK_URI,
                        "from": link["from"],
                        "uri": link["uri"],
                    })
                    copied_link = True
            if not copied_link:
                mm = 72.0 / 25.4
                x1 = first.rect.width - 1.5 * mm
                x0 = x1 - 14.0 * mm
                first.insert_link({
                    "kind": pymupdf.LINK_URI,
                    "from": pymupdf.Rect(x0, 1.0 * mm, x1, 15.0 * mm),
                    "uri": RT_SITE_URL,
                })
            return doc.tobytes(garbage=3, deflate=True)
    except Exception as exc:
        logging.getLogger(__name__).warning("PDF: timbro QR non applicato: %s", exc)
        return pdf


def _pdf_metadata(lesson_id: int) -> dict:
    """Metadati della scheda dettagli da scrivere nel PDF (titolo, autore, oggetto, parole chiave)."""
    from rt.core.state import read_info_yaml
    from rt.services.lesson_service import resolve_lesson_dir
    from rt.core.lesson_paths import lesson_path
    from rt.db.sync import is_sample_info

    lesson_dir = resolve_lesson_dir(lesson_id)
    info = read_info_yaml(lesson_path(lesson_dir, "info.yaml"))
    sample = is_sample_info(info)
    docente = "" if sample else str(info.get("docente") or "").strip()
    materia = "" if sample else str(info.get("materia") or "").strip().upper()
    data = str(info.get("data") or "").strip()
    topics = [t.strip() for t in str(info.get("argomenti") or "").replace("\n", ",").split(",") if t.strip()]
    return {
        "title": str(info.get("titolo") or "").strip() or os.path.basename(lesson_dir),
        "author": f"RT - {docente}" if docente else "RT",
        "subject": " · ".join(x for x in (materia, data) if x),
        "keywords": ", ".join(topics),
        "creator": "RT",
    }


def _apply_pdf_metadata(pdf: bytes, lesson_id: int) -> bytes:
    """Scrive nel PDF i metadati della lezione. Se non riesce restituisce `pdf` invariato."""
    try:
        import pymupdf

        meta = _pdf_metadata(lesson_id)
        with pymupdf.open(stream=pdf, filetype="pdf") as doc:
            current = dict(doc.metadata or {})
            current.update({k: v for k, v in meta.items() if v})
            doc.set_metadata(current)
            return doc.tobytes(garbage=3, deflate=True)
    except Exception as exc:
        logging.getLogger(__name__).warning("PDF: metadati non scritti: %s", exc)
        return pdf


def pdf_options(value) -> schemas.PdfOptions:
    """Opzioni del PDF salvate; una preferenza rovinata o vecchia vale come quella predefinita."""
    try:
        return schemas.PdfOptions.model_validate(value or {})
    except ValueError:
        return schemas.PdfOptions()


def launch_pdf_browser(p):
    from rt.core import components
    from rt.llm.enrichment_media import launch_capture_browser, BrowserMissingError
    try:
        return launch_capture_browser(p)
    except BrowserMissingError as exc:
        # Nel registro il motivo vero: nessun browser disponibile.
        logging.getLogger(__name__).warning("PDF: browser non disponibile: %s", exc)
        status = components.ensure_browser_fallback_download()
        raise ApiError(409, "pdf_browser_missing", components.pdf_browser_missing_message(status)) from exc
    except Exception as exc:
        # Un browser presente che non parte non si risolve aspettando: i dettagli vanno nel log.
        logging.getLogger(__name__).exception("PDF: avvio del browser non riuscito")
        raise ApiError(
            500,
            "pdf_browser_failed",
            "Il browser per il PDF non si avvia. Scarica il browser minimo da Impostazioni › Lavorazione delle lezioni › Componenti, oppure controlla api.log.",
        ) from exc


def open_print_page(browser, session_id: str, lesson_id: int, port: int):
    """Apre la pagina di stampa della lezione e aspetta che testo, formule e immagini siano pronti."""
    from rt.api import auth
    context = browser.new_context(
        viewport={"width": 1200, "height": 900}, device_scale_factor=1, color_scheme="light",
    )
    context.add_cookies([{
        "name": auth.SESSION_COOKIE,
        "value": session_id,
        "url": f"http://127.0.0.1:{port}",
    }])
    page = context.new_page()
    page.goto(f"http://127.0.0.1:{port}/lezioni/{lesson_id}/stampa", wait_until="commit")
    try:
        page.wait_for_selector('body[data-ready="1"]', timeout=60000)
    except Exception as exc:
        logging.getLogger(__name__).exception("PDF: pagina di stampa non pronta")
        raise ApiError(504, "pdf_timeout", "La pagina di stampa non si è caricata entro un minuto: "
                       "riprova, e se si ripete controlla api.log.") from exc
    return page


def apply_print_layout(page, options: schemas.PdfOptions, images, *, mark: bool = False) -> dict:
    """Impagina con margini, testo e posizione delle immagini scelti nell'anteprima."""
    return page.evaluate("(config) => window.rtPrint.apply(config)", {
        "options": options.model_dump(), "images": images if isinstance(images, dict) else {}, "mark": mark,
    })


def print_pdf(page, options: schemas.PdfOptions) -> bytes:
    footer = ('<div style="font-size: 8px; color: #888888; width: 100%; text-align: center;">'
              '<span class="pageNumber"></span></div>')
    return page.pdf(format=options.format, prefer_css_page_size=True, print_background=True,
                    display_header_footer=options.page_numbers, footer_template=footer,
                    header_template="<span></span>")


def print_stamp(page, options: schemas.PdfOptions) -> Optional[bytes]:
    """Il QR di RT su una pagina sola, da sovrapporre alla prima. None se non riesce."""
    stamp_page = None
    try:
        stamp_data = page.evaluate("""() => {
            const el = document.querySelector('[data-rt-stamp]');
            if (!el) return null;
            const style = document.querySelector('article.print-page style') || document.querySelector('style');
            return { html: el.innerHTML, css: style ? (style.textContent || '') : '' };
        }""")
        if not isinstance(stamp_data, dict) or not stamp_data.get("html"):
            return None
        stamp_page = page.context.new_page()
        stamp_page.set_content(
            "<!doctype html><html><head><meta charset='utf-8'><style>"
            f"{stamp_data.get('css', '')}\n"
            f"@page {{ size: {options.format}; margin: 0; }}\n"
            "html, body { margin: 0; padding: 0; background: transparent; }\n"
            ".stamp { position: absolute; top: 1mm; right: 1.5mm; }\n"
            "</style></head>"
            f"<body><div class='stamp'>{stamp_data['html']}</div></body></html>"
        )
        return stamp_page.pdf(format=options.format, prefer_css_page_size=True, print_background=False)
    except Exception as exc:
        logging.getLogger(__name__).warning("PDF: errore nella creazione del timbro QR: %s", exc)
        return None
    finally:
        if stamp_page is not None:
            stamp_page.close()


def _render_pdf(lesson_id: int, port: int, *, defaults: bool = False) -> bytes:
    return _apply_pdf_metadata(_render_pdf_pages(lesson_id, port, defaults=defaults), lesson_id)


def _render_pdf_pages(lesson_id: int, port: int, *, defaults: bool = False) -> bytes:
    from playwright.sync_api import sync_playwright
    from rt.api import auth
    from rt.core import components

    from rt.services.preferences_service import list_preferences

    # Subito, non a pagina pronta: intanto nella schermata si può già passare alla lezione dopo.
    preferences = list_preferences()
    options = pdf_options(preferences.get(PDF_DEFAULTS_PREFERENCE if defaults else PDF_OPTIONS_PREFERENCE))
    images = None if defaults else preferences.get(f"{PDF_IMAGES_PREFERENCE}{lesson_id}")

    if not os.environ.get("PLAYWRIGHT_BROWSERS_PATH", "").strip():
        os.environ["PLAYWRIGHT_BROWSERS_PATH"] = components.browsers_dir()

    session_id = auth.create_session()
    try:
        try:
            p_context = sync_playwright()
            p = p_context.__enter__()
        except Exception as exc:
            status = components.ensure_browser_fallback_download()
            raise ApiError(409, "pdf_browser_missing", components.pdf_browser_missing_message(status)) from exc

        try:
            browser = launch_pdf_browser(p)
            try:
                page = open_print_page(browser, session_id, lesson_id, port)
                apply_print_layout(page, options, images)
                pdf_main = print_pdf(page, options)
                if preferences.get(PDF_QR_PREFERENCE, True) is False:
                    return pdf_main
                stamp_pdf = print_stamp(page, options)
                return _stamp_first_page(pdf_main, stamp_pdf) if stamp_pdf else pdf_main
            finally:
                browser.close()
        finally:
            p_context.__exit__(None, None, None)
    finally:
        auth.drop_session(session_id)


def _register_pdf_renderer() -> None:
    from rt.services import api_jobs
    api_jobs.set_pdf_renderer(_render_pdf)


_register_pdf_renderer()

@router.post("/lessons/{lesson_id}/pdf-preview", response_model=schemas.PdfPreview,
             summary="Impagina il PDF con le opzioni indicate e dice dove sono immagini e paragrafi")
def preview_pdf(lesson_id: int, lesson_dir: LessonDir, body: schemas.PdfPreviewRequest, request: Request, _actor: Actor):
    from rt.api.pdf_preview import previewer
    from rt.services.documents_service import flush_pending_documents
    from rt.services.preferences_service import list_preferences
    from rt.storage.export import ExportError, final_markdown
    try:
        flush_pending_documents(lesson_dir, only_if_final_exists=True)
        final_markdown(lesson_dir)
    except ExportError as exc:
        raise ApiError(404, "export_not_available", str(exc))
    qr = list_preferences().get(PDF_QR_PREFERENCE, True) is not False
    return previewer.render(lesson_id, _local_port(request), body, qr=qr)


@router.get("/lessons/{lesson_id}/pdf-preview/{preview_id}/{page}.png", response_class=Response,
            summary="Una pagina dell'anteprima del PDF", responses={200: {"content": {"image/png": {}}}})
def preview_pdf_page(lesson_id: int, preview_id: str, page: int, _actor: Actor, width: int = Query(1200, ge=100, le=2400)):
    from rt.api.pdf_preview import previewer
    return Response(previewer.page_png(lesson_id, preview_id, page, width), media_type="image/png",
                    headers={"Cache-Control": "private, max-age=600"})


# Id con cui ritrovare per 24 ore il file appena preparato (GET /lesson-exports/recent).
EXPORT_ID_HEADER = "X-RT-Export-Id"


@router.get("/lessons/{lesson_id}/export",
            summary="Scarica il Markdown finale (o l'anteprima dalla bozza), un archivio con i dati della lezione o il PDF",
            description="Usa il documento finale se esiste ed è aggiornato; altrimenti, con la bozza pronta, "
                        "l'anteprima che il build produrrebbe ora: il nome dei file contiene \"(anteprima)\" e "
                        "lo zip ha un LEGGIMI che lo spiega.",
            response_class=Response,
            responses={200: {"content": {"text/markdown": {}, "application/zip": {}, "application/pdf": {}},
                             "description": "File da salvare (Content-Disposition: attachment)"}})
async def export_lesson(
    request: Request,
    lesson_id: int, lesson_dir: LessonDir, _actor: Actor,
    format: Literal["markdown", "zip", "pdf"] = Query("markdown", description="markdown: solo il documento finale; "
                                               "zip: archivio con i file scelti da scope; pdf: documento finale in PDF"),
    scope: Literal["final", "all", "sources", "debug"] = Query("final", description="final: Markdown finale, errori concettuali e "
                                           "immagini richiamate; all: tutti i file della lezione, audio compreso; "
                                           "sources: solo le fonti (audio della lezione in m4a, PDF e altri file); "
                                           "debug: pacchetto testuale di diagnostica senza file media"),
    study: bool = Query(False, description="Include lo stato di studio nello ZIP completo"),
):
    from urllib.parse import quote
    from starlette.concurrency import run_in_threadpool
    from rt.services.documents_service import flush_pending_documents
    from rt.services.recent_exports import keep_export, kept_file
    from rt.storage.export import ExportError, export_zip_to_tempfile, final_markdown, zip_name
    export_id = None
    try:
        if format in ("markdown", "pdf") or (format == "zip" and scope in ("final", "all")):
            await run_in_threadpool(lambda: flush_pending_documents(lesson_dir, only_if_final_exists=True))
        # Zip e anteprima leggono e comprimono file anche grandi: fuori dal ciclo degli eventi,
        # altrimenti tutta l'API (eventi live, altre pagine) resta ferma finché non finiscono.
        if format == "markdown":
            filename, content = await run_in_threadpool(final_markdown, lesson_dir)
            media_type = "text/markdown; charset=utf-8"
        elif format == "zip":
            path = await run_in_threadpool(export_zip_to_tempfile, lesson_dir, scope, study=study)
            filename = await run_in_threadpool(zip_name, lesson_dir, scope)
            disposition = f"attachment; filename*=UTF-8''{quote(filename)}"
            if scope in ("all", "sources"):
                export_id = await run_in_threadpool(keep_export, path, filename, lesson_id=lesson_id,
                                                    fmt="zip" if scope == "all" else "sources")
                kept = kept_file(export_id) if export_id else None
                if kept:
                    return FileResponse(kept, media_type="application/zip", filename=filename,
                                        headers={"Content-Disposition": disposition, EXPORT_ID_HEADER: export_id})
            return FileResponse(path, media_type="application/zip", filename=filename,
                                headers={"Content-Disposition": disposition},
                                background=BackgroundTask(os.unlink, path))
        else:
            md_filename, _ = await run_in_threadpool(final_markdown, lesson_dir)
            filename = (md_filename[:-3] if md_filename.endswith(".md") else md_filename) + ".pdf"
            port = _local_port(request)
            content = await run_in_threadpool(_render_pdf, lesson_id, port)
            media_type = "application/pdf"
            export_id = await run_in_threadpool(keep_export, content, filename, lesson_id=lesson_id, fmt="pdf")
    except ExportError as exc:
        raise ApiError(404, "export_not_available", str(exc))
    headers = {"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"}
    if export_id:
        headers[EXPORT_ID_HEADER] = export_id
    return Response(content=content, media_type=media_type, headers=headers)


@router.get("/lesson-exports", summary="Scarica più lezioni in un solo ZIP (es. un gruppo dell'elenco)",
            responses={200: {"content": {"application/zip": {}}, "description": "Archivio ZIP"}})
def export_lessons(
    _actor: Actor,
    ids: List[int] = Query(..., description="Id delle lezioni"),
    format: Literal["markdown", "zip", "sources"] = Query("markdown", description="markdown: i documenti finali aggiornati; "
                                               "zip: l'archivio completo di ogni lezione; sources: le fonti di ogni lezione"),
    name: str = Query("lezioni", max_length=120, description="Nome del file scaricato (senza estensione)"),
    study: bool = Query(False, description="Include lo stato di studio negli archivi completi"),
):
    from urllib.parse import quote
    from rt.services.lesson_service import LessonNotFound, resolve_lesson_dir
    from rt.storage.export import ExportError, export_many_to_tempfile, many_export_filename
    try:
        dirs = [resolve_lesson_dir(i) for i in dict.fromkeys(ids)]
    except LessonNotFound as exc:
        raise ApiError(404, "lesson_not_found", str(exc))
    try:
        path, _count = export_many_to_tempfile(dirs, format, study=study)
    except ExportError as exc:
        raise ApiError(404, "export_not_available", str(exc))
    filename = many_export_filename(name, format)
    return FileResponse(path, media_type="application/zip", filename=filename,
                        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
                        background=BackgroundTask(os.unlink, path))


@router.post("/lesson-exports", response_model=schemas.JobAccepted, status_code=202,
             summary="Esporta più lezioni come job con avanzamento per lezione")
def start_lesson_export(body: schemas.LessonExportRequest, actor: Actor, request: Request):
    from rt.api.jobs import enqueue_job
    from rt.services.api_jobs import EXPORT_LESSONS
    from rt.services.lesson_service import LessonNotFound, resolve_lesson_dir
    ids = list(dict.fromkeys(body.ids))
    try:
        for lesson_id in ids:
            resolve_lesson_dir(lesson_id)
    except LessonNotFound as exc:
        raise ApiError(404, "lesson_not_found", str(exc))
    port = _local_port(request)
    return enqueue_job(EXPORT_LESSONS, None, {**body.model_dump(), "ids": ids, "port": port}, actor)


@router.get("/lesson-exports/recent", response_model=List[schemas.RecentExport],
            summary="Esportazioni già pronte delle ultime 24 ore")
def list_recent_exports(_actor: Actor):
    from rt.services.recent_exports import recent_exports
    return recent_exports()


@router.get("/lesson-exports/recent/{export_id}/file", response_class=Response,
            summary="Scarica di nuovo l'esportazione di una lezione senza rifarla",
            responses={200: {"content": {"application/zip": {}, "application/pdf": {}}}})
def download_recent_export(export_id: str, _actor: Actor):
    from urllib.parse import quote
    from rt.services.recent_exports import kept_file
    path = kept_file(export_id)
    if path is None:
        raise ApiError(404, "export_not_available", "Il file non è più disponibile: esporta di nuovo la lezione.")
    filename = os.path.basename(path)
    return FileResponse(path, media_type="application/pdf" if filename.endswith(".pdf") else "application/zip", filename=filename,
                        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
                                 EXPORT_ID_HEADER: export_id})


@router.get("/lesson-exports/{job_id}/file", response_class=Response,
            summary="Scarica lo ZIP prodotto da un export di lezioni concluso",
            responses={200: {"content": {"application/zip": {}}}})
def download_lesson_export(job_id: str, _actor: Actor):
    from rt.api.jobs import queue
    from rt.services.api_jobs import EXPORT_LESSONS, job_export_path
    info = queue().get(job_id)
    if info is None or info.type != EXPORT_LESSONS or info.state != "succeeded":
        raise ApiError(404, "export_not_available", "Esportazione non disponibile.")
    filename = str((info.result or {}).get("file") or "")
    path = job_export_path(info.id, filename) if filename else ""
    if not path or not os.path.isfile(path):
        raise ApiError(404, "export_not_available", "L'archivio non è più disponibile: esporta di nuovo le lezioni.")
    return FileResponse(path, media_type="application/pdf" if path.endswith(".pdf") else "application/zip",
                        filename=os.path.basename(path))


@router.get("/lesson-exports/{job_id}/files", response_model=List[schemas.LessonExportFileItem],
            summary="Elenco dei singoli file prodotti dall'esportazione")
def list_lesson_export_files(job_id: str, _actor: Actor):
    from rt.api.jobs import queue
    from rt.services.api_jobs import EXPORT_LESSONS, exports_root
    info = queue().get(job_id)
    if info is None or info.type != EXPORT_LESSONS or info.state != "succeeded":
        raise ApiError(404, "export_not_available", "Esportazione non disponibile.")
    job_dir = os.path.join(exports_root(), os.path.basename(job_id))
    if not os.path.isdir(job_dir):
        raise ApiError(404, "export_not_available", "Esportazione non disponibile.")
    res = info.result or {}
    separate_files = res.get("files")
    if separate_files is None:
        main_file = res.get("file")
        separate_files = [f for f in sorted(os.listdir(job_dir)) if f != main_file and not f.startswith(".")]
    items = []
    for f in separate_files:
        p = os.path.join(job_dir, f)
        if os.path.isfile(p):
            items.append({"name": f, "size": os.path.getsize(p)})
    return items


@router.get("/lesson-exports/{job_id}/files/{filename}", response_class=Response,
            summary="Scarica un singolo file prodotto dall'esportazione")
def download_single_lesson_export_file(job_id: str, filename: str, _actor: Actor):
    from urllib.parse import quote
    from rt.api.jobs import queue
    from rt.services.api_jobs import EXPORT_LESSONS, exports_root
    info = queue().get(job_id)
    if info is None or info.type != EXPORT_LESSONS or info.state != "succeeded":
        raise ApiError(404, "export_not_available", "Esportazione non disponibile.")
    clean_name = os.path.basename(filename)
    path = os.path.join(exports_root(), os.path.basename(job_id), clean_name)
    if not os.path.isfile(path):
        raise ApiError(404, "export_not_available", "File non trovato.")
    media_type = {".pdf": "application/pdf", ".md": "text/markdown"}.get(os.path.splitext(clean_name)[1], "application/zip")
    disposition = f"attachment; filename*=UTF-8''{quote(clean_name)}"
    return FileResponse(path, media_type=media_type, filename=clean_name,
                        headers={"Content-Disposition": disposition})


@router.delete("/lesson-exports/{job_id}", status_code=204,
               summary="Cancella i file generati dall'esportazione sul server")
def delete_lesson_export(job_id: str, _actor: Actor):
    import shutil
    from rt.services.recent_exports import export_dir
    job_dir = export_dir(job_id)
    if job_dir:
        shutil.rmtree(job_dir, ignore_errors=True)
    return Response(status_code=204)


@router.get("/lessons/{lesson_id}/outline", response_model=schemas.Outline,
            summary="Outline ad albero con stato di approvazione")
def get_outline(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.pipeline.outline import get_outline_path
    from rt.services.outline_service import get_outline_review
    if not fs.isfile(get_outline_path(lesson_dir)):
        raise ApiError(404, "outline_not_found", "Outline non ancora generata.")
    return get_outline_review(lesson_dir)


@router.get("/lessons/{lesson_id}/issues", response_model=schemas.IssueList,
            summary="Issue della review con contesto (unità, timecode, finestra audio)")
def get_issues(lesson_id: int, lesson_dir: LessonDir, _actor: Actor,
               status: Literal["pending", "all"] = Query("pending", description="pending: solo da decidere")):
    from rt.pipeline.ledger import load_ledger, resolve_science_accept_text
    from rt.pipeline.review import load_science_issues
    from rt.services.review_service import issue_context, issue_quote_status, is_review_complete
    issues = load_science_issues(lesson_dir)
    decisions = {}
    for d in load_ledger(lesson_dir).decisions:
        decisions[d.issue_id] = d
    from rt.core.segments import load_segments_json
    from rt.core.lesson_paths import lesson_path
    from rt.pipeline.ledger import load_resolved_draft
    from rt.pipeline.rewrite import get_draft_path
    if not issues:  # Anche prima della trascrizione, quando segments.json non esiste ancora.
        return {"pending": 0, "total": 0, "review_complete": True, "items": []}
    segments = load_segments_json(lesson_path(lesson_dir, "segments.json"))
    missing = set()
    draft = load_resolved_draft(lesson_dir, missing_decisions=missing) if fs.isfile(get_draft_path(lesson_dir)) else None
    if draft is None:
        missing.update(decisions)
    items = []
    for issue in issues:
        decision = decisions.get(issue.id)
        if status == "pending" and decision is not None and issue.id not in missing:
            continue
        context = issue_context(lesson_dir, issue, segments=segments, draft=draft, loaded=True)
        items.append({
            "quote_status": issue_quote_status(issue, context["unit_content"]) if decision is None or issue.id in missing else None,
            "issue": issue.model_dump(mode="json"),
            "fix_text": resolve_science_accept_text(issue),
            "needs_reconfirmation": issue.id in missing,
            "context": context,
            "decision": decision.model_dump(mode="json") if decision else None,
        })
    pending = sum(1 for i in issues if i.id not in decisions or i.id in missing)
    return {"pending": pending, "total": len(issues), "review_complete": pending == 0, "items": items}


@router.get("/lessons/{lesson_id}/decisions", response_model=List[schemas.Decision],
            summary="Ledger delle decisioni (review_decisions.json)")
def get_decisions(lesson_id: int, lesson_dir: LessonDir, _actor: Actor):
    from rt.pipeline.ledger import load_ledger
    return [d.model_dump(mode="json") for d in load_ledger(lesson_dir).decisions]


@router.get("/costs", response_model=schemas.CostSummary, summary="Riepilogo dei costi LLM di tutte le lezioni")
def get_costs(_actor: Actor):
    return lesson_service.costs_summary()


@router.get("/lessons/{lesson_id}/classifier", response_model=schemas.ClassifierOverview)
def get_classifier(lesson_id: int, lesson_dir: LessonDir, actor: Actor):
    from rt.services.classifier_view import overview
    return overview(lesson_dir)


@router.put("/lessons/{lesson_id}/classifier/{job}/{cell_id}", response_model=schemas.ClassifierOverview)
def correct_classifier(lesson_id: int, job: str, cell_id: str, body: schemas.ClassifierCorrection, lesson_dir: LessonDir, actor: Actor):
    from rt.services.classifier_view import correct
    try:
        return correct(lesson_dir, job, cell_id, body.value)
    except KeyError as exc:
        raise ApiError(404,"classifier_cell_missing","Cella non trovata") from exc
    except ValueError as exc:
        raise ApiError(422,"classifier_value_invalid",str(exc)) from exc


@router.post("/lessons/{lesson_id}/classifier/run", response_model=schemas.JobAccepted, status_code=202)
def run_classifier(lesson_id: int, body: schemas.ClassifierRun, lesson_dir: LessonDir, actor: Actor):
    from rt.api.jobs import enqueue_job
    return enqueue_job("classifier",lesson_dir,body.model_dump(),actor)


@router.post("/lessons/{lesson_id}/classifier/{job}/run", response_model=schemas.JobAccepted, status_code=202)
def run_classifier_job(lesson_id: int, job: str, body: schemas.ClassifierRun, lesson_dir: LessonDir, actor: Actor):
    from rt.api.jobs import enqueue_job
    from rt.services.classifier_view import jobs_for
    from rt.core.config import load_config, classifier_job
    if job not in jobs_for(lesson_dir):
        raise ApiError(422,"classifier_job_invalid","Job non valido")
    if classifier_job(load_config(),jobs_for(lesson_dir)[job]).mode == "off":
        raise ApiError(409,"classifier_job_off","Job spento")
    return enqueue_job("classifier",lesson_dir,{**body.model_dump(),"job":job},actor)
