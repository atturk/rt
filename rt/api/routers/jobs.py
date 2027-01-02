"""Job: importazione audio, pipeline e fasi, immagini, prova credenziali; stato, annullamento
ed eventi live (Server-Sent Events). I job li esegue 'rt worker'."""
import asyncio
import json
import os
import shutil
import time
import uuid
from typing import AsyncIterator, Dict, Iterator, List, Optional, Tuple

from fastapi import APIRouter, File, Form, Header, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from rt.api import schemas
from rt.api.deps import Actor, LessonDir
from rt.api.errors import ApiError
from rt.api.jobs import enqueue_job, job_accepted, job_view, queue
from rt.storage import fs

router = APIRouter(tags=["job"])


@router.get("/uploads", response_model=List[schemas.UploadInventoryItem], summary="Upload temporanei attivi, riferiti e orfani")
def get_uploads(_actor: Actor):
    from rt.services.upload_cleanup import list_uploads
    return list_uploads()


@router.delete("/uploads/{upload_id}", status_code=204, summary="Elimina un upload non più in uso dopo conferma esplicita")
def delete_orphan_upload(upload_id: str, _actor: Actor, include_referenced: bool = False):
    from rt.services.upload_cleanup import delete_orphan
    delete_orphan(upload_id, include_referenced=include_referenced)

MAX_UPLOAD_ENV = "RT_API_MAX_UPLOAD_MB"
DEFAULT_MAX_UPLOAD_MB = 2048
CHUNK = 1024 * 1024
IMAGE_SUFFIXES = {".pdf", ".png", ".jpg", ".jpeg", ".webp", ".heic", ".gif"}
SSE_KEEPALIVE_SECONDS = 15.0
SSE_POLL_SECONDS = 0.5
# Lo stream di tutti i job (GET /events) si chiude dopo questo tempo e il browser lo riapre
# da solo con Last-Event-ID, senza perdere eventi: nessuna connessione resta aperta per sempre.
SSE_APP_STREAM_SECONDS = 300.0


def _max_upload_bytes() -> int:
    try:
        return int(float(os.environ.get(MAX_UPLOAD_ENV, DEFAULT_MAX_UPLOAD_MB)) * 1024 * 1024)
    except ValueError:
        return DEFAULT_MAX_UPLOAD_MB * 1024 * 1024


def _upload_dir() -> str:
    """Cartella temporanea per i file caricati, sullo stesso disco dei media delle lezioni."""
    from rt.services.lesson_service import work_dir
    path = os.path.join(work_dir(), "uploads", uuid.uuid4().hex)
    os.makedirs(path, mode=0o700)
    return path


def _save_uploads(files: List[UploadFile], allowed: set, target: str, prefix: str = "") -> List[str]:
    """Salva i file a blocchi con limite di dimensione complessiva; solo estensioni ammesse,
    solo il nome base (nessun percorso dal client). prefix distingue file omonimi salvati con
    chiamate diverse nella stessa cartella."""
    limit, total, saved = _max_upload_bytes(), 0, []
    seen = set()
    for upload in files:
        name = os.path.basename((upload.filename or "").replace("\\", "/")).strip()
        if not name or name.startswith(".") or os.path.splitext(name)[1].lower() not in allowed:
            raise ApiError(415, "unsupported_media_type", f"Tipo di file non ammesso: {name or '(senza nome)'}.")
        if name.casefold() in seen:
            raise ApiError(422, "duplicate_filename", f"Due file hanno lo stesso nome: {name}. Rinomina uno dei file prima di importare.")
        seen.add(name.casefold())
        path = os.path.join(target, prefix + name)
        with open(path, "wb") as out:
            while True:
                chunk = upload.file.read(CHUNK)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise ApiError(413, "payload_too_large", f"File troppo grandi (limite {limit // (1024 * 1024)} MB).")
                out.write(chunk)
        if os.path.getsize(path) == 0:
            raise ApiError(422, "empty_file", f"File vuoto: {name}.")
        saved.append(path)
    return saved


def _check_pages(path: str, pagine) -> None:
    """Il materiale si legge e le pagine scelte esistono: due errori diversi, perché un
    intervallo sbagliato si corregge nel campo Pagine, un file illeggibile no."""
    from rt.core.materials import page_count
    from rt.core.source_options import parse_pages
    try:
        total = page_count(path)
    except Exception:
        raise ApiError(422, "validation_error", f"Materiale non leggibile: {os.path.basename(path)}.") from None
    try:
        parse_pages(pagine, total)
    except ValueError as exc:
        raise ApiError(422, "validation_error", f"{exc}: {os.path.basename(path)}.") from None


def _check_audio_file(path: str) -> None:
    import subprocess
    from rt.core.media_tools import audio_duration
    try:
        audio_duration(path)
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return
    except (ValueError, subprocess.CalledProcessError):
        raise ApiError(422, "invalid_audio", f'"{os.path.basename(path)}" non è un file audio leggibile.')


def _format_readable_date(d_str: str) -> str:
    if not d_str:
        return ""
    months = ["", "gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"]
    try:
        parts = d_str.split("T")[0].split("-")
        if len(parts) == 3:
            year, month, day = int(parts[0]), int(parts[1]), int(parts[2])
            if 1 <= month <= 12:
                return f"{day} {months[month]} {year}"
    except Exception:
        pass
    return d_str


def _check_duplicate_audio(path: str, consenti_duplicato: bool) -> None:
    from rt.core.idempotency import compute_file_sha256
    from rt.services.lesson_conflicts import lesson_with_audio
    sha = compute_file_sha256(path)
    existing = lesson_with_audio(sha)
    if existing and not consenti_duplicato:
        titolo = existing.get("titolo") or "Senza titolo"
        data_fmt = _format_readable_date(str(existing.get("data") or ""))
        msg = f"Questa registrazione è già nella lezione «{titolo}» del {data_fmt}" if data_fmt else f"Questa registrazione è già nella lezione «{titolo}»"
        raise ApiError(
            409,
            "audio_duplicate",
            msg,
            details=existing,
        )


def _with_upload_cleanup(target: str, fn):
    try:
        return fn()
    except BaseException:
        shutil.rmtree(target, ignore_errors=True)
        raise


# ---------------------------------------------------------------- creazione

MAX_ZIP_ARCHIVES = 20
ZIP_SIGNATURES = (b"PK\x03\x04", b"PK\x05\x06")


def _zip_signature_ok(path: str) -> bool:
    with open(path, "rb") as stream:
        return stream.read(4) in ZIP_SIGNATURES


@router.post("/lessons/import-zip", response_model=schemas.JobAccepted, status_code=202,
             summary="Importa archivi completi di lezioni o ZIP di gruppo (job import_lesson_zips)")
def import_lesson_zips(actor: Actor, archives: List[UploadFile] = File(...),
                       decisions: Optional[str] = Form(None, description=(
                           "JSON: scelte per le lezioni già presenti segnalate da un import precedente "
                           "(status 'conflict'), [{file, member?, action: 'replace'|'keep', lesson_id?}]. "
                           "Con 'replace' lesson_id è la lezione da rimpiazzare (existing.lesson_id). "
                           "Di un gruppo si importano solo le lezioni con una scelta."))):
    """Salva gli archivi e accoda il job: estrazione e controlli completi li fa 'rt worker'.
    Qui solo i controlli immediati (nome, dimensione, firma ZIP): un archivio che non li
    supera finisce tra i rifiutati del risultato senza fermare gli altri."""
    if len(archives) > MAX_ZIP_ARCHIVES:
        raise ApiError(413, "too_many_archives", f"Carica al massimo {MAX_ZIP_ARCHIVES} archivi alla volta.")
    chosen = _import_decisions(decisions)
    target = _upload_dir()

    def _go():
        entries = []
        for index, archive in enumerate(archives):
            filename = os.path.basename((archive.filename or "").replace("\\", "/"))
            entry = {"file": filename, "path": None, "reason": None}
            if filename in chosen:
                entry["decisions"] = chosen[filename]
            entries.append(entry)
            if not filename.lower().endswith((".zip", ".rt")):
                entry["reason"] = "Serve un archivio ZIP."
                continue
            try:
                # Ogni archivio è indipendente (limite di dimensione compreso): il prefisso
                # evita che due archivi con lo stesso nome si sovrascrivano.
                path = _save_uploads([archive], {".zip", ".rt"}, target, prefix=f"{index:02d}-")[0]
            except ApiError as exc:
                entry["reason"] = exc.message
                _remove_partial(os.path.join(target, f"{index:02d}-{filename.strip()}"))
                continue
            if not _zip_signature_ok(path):
                entry["reason"] = "Archivio ZIP non valido."
                os.unlink(path)
                continue
            entry["path"] = path
        if not any(entry["path"] for entry in entries):
            reasons = "; ".join(f"{e['file'] or '(senza nome)'}: {e['reason']}" for e in entries)
            raise ApiError(422, "invalid_archive", f"Nessun archivio valido da importare ({reasons})",
                           {"results": [{"file": e["file"], "status": "rejected", "reason": e["reason"]} for e in entries]})
        return enqueue_job("import_lesson_zips", None, {"archives": entries, "upload_dir": target}, actor)
    return _with_upload_cleanup(target, _go)


def _import_decisions(raw: Optional[str]) -> Dict[str, Dict[str, dict]]:
    """{nome dell'archivio: {membro del gruppo o "": {action, lesson_id}}}."""
    if not raw:
        return {}
    try:
        items = json.loads(raw)
        if not isinstance(items, list):
            raise ValueError
        chosen: Dict[str, Dict[str, dict]] = {}
        for item in items:
            action, lesson_id = item.get("action"), item.get("lesson_id")
            if not isinstance(item.get("file"), str) or action not in ("replace", "keep"):
                raise ValueError
            if action == "replace" and (not isinstance(lesson_id, int) or isinstance(lesson_id, bool)):
                raise ValueError
            chosen.setdefault(item["file"], {})[str(item.get("member") or "")] = {"action": action, "lesson_id": lesson_id}
        return chosen
    except (ValueError, TypeError, AttributeError):
        raise ApiError(422, "invalid_decision", "Scelte per le lezioni già presenti non valide.")


def _remove_partial(path: str) -> None:
    if os.path.isfile(path):
        os.unlink(path)


@router.post("/lessons", response_model=schemas.JobAccepted, status_code=202,
             summary="Importa una lezione da audio (upload): job ingest_audio, o run_pipeline con run=true")
def create_lesson(
    actor: Actor,
    audio: List[UploadFile] = File([], description="Uno o più file audio della stessa lezione; facoltativo con soli appunti"),
    date: str = Form(..., description="Data della lezione (YYYY-MM-DD o formati accettati da 'rt setup')"),
    materia: str = Form(...),
    docente: str = Form("", description="Nome del docente (facoltativo)"),
    ora: str = Form("", pattern=r"^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$", description="Ora della lezione (HH:MM, facoltativa)"),
    run: bool = Form(False, description="True: esegue tutta la pipeline dopo l'importazione (come 'rt run audio')"),
    mock: bool = Form(False),
    with_review: bool = Form(False),
    with_enrichment: Optional[bool] = Form(None),
    auto_accept: bool = Form(False),
    appunti: str = Form("", description="Testo per creare una lezione senza audio"),
    materiali: List[UploadFile] = File([], json_schema_extra=lambda schema: schema.pop("default", None)),
    principale: Optional[str] = Form(None),
    opzioni: str = Form("{}"),
    allega_materiali: Optional[bool] = Form(None),
    calendar_entry_id: Optional[str] = Form(None),
    calendar_date: Optional[str] = Form(None),
    unisci: bool = Form(True),
    consenti_duplicato: bool = Form(False),
    commento_ia: str = Form(""),
):
    from rt.pipeline.setup import SUPPORTED_AUDIO_EXTENSIONS
    from rt.services.lesson_service import lessons_root
    from rt.services.lesson_conflicts import require_no_lesson_conflict
    commento = commento_ia.replace("\r\n", "\n").strip()
    if len(commento) > 4000:
        raise ApiError(422, "validation_error", "Il commento per l'IA può contenere al massimo 4000 caratteri.")
    try:
        require_no_lesson_conflict(date, materia, ora, lessons_root())
    except ValueError as exc:
        from rt.services.lesson_conflicts import LessonConflict
        if isinstance(exc, LessonConflict):
            raise
        raise ApiError(422, 'validation_error', str(exc)) from None
    calendar = {}
    if calendar_entry_id or calendar_date:
        from datetime import date as calendar_day
        from rt.services.calendar_service import require_linkable_event
        from rt.db.engine import get_database
        from rt.db.session import read_scope
        if not calendar_entry_id or not calendar_date:
            raise ApiError(422, "validation_error", "Indica ora e data del calendario insieme.")
        try:
            if calendar_day.fromisoformat(calendar_date).isoformat() != calendar_date:
                raise ValueError()
            with read_scope(get_database()) as session:
                event = require_linkable_event(calendar_date, calendar_entry_id, session)
        except ValueError:
            raise ApiError(422, "validation_error", "Ora del calendario non trovata per questa data.") from None
        calendar = {"calendar_entry_id": calendar_entry_id, "calendar_date": calendar_date,
                    "calendar_materia": event.materia, "calendar_start": event.start_time}
    import json
    from rt.api.routers.lesson_sources import SourceOptions
    try:
        raw_options = json.loads(opzioni)
        if not isinstance(raw_options, dict):
            raise ValueError('Opzioni non valide')
        source_options = {name: SourceOptions.model_validate(value).model_dump(exclude_unset=True)
                          for name, value in raw_options.items()}
    except (ValueError, TypeError):
        raise ApiError(422, 'validation_error', 'Opzioni delle fonti non valide.') from None
    # Audio con appunti passa dalle fonti miste come con i materiali (prima era rifiutato).
    if materiali or (audio and appunti.strip()):
        from rt.core.materials import MATERIAL_EXTENSIONS
        if len(appunti.encode("utf-8")) > _max_upload_bytes():
            raise ApiError(413, "payload_too_large", "Gli appunti superano la dimensione massima.")
        target = _upload_dir()
        def _mixed():
            # Un solo limite complessivo; l'ordine audio è quello ricevuto dal popup.
            paths = _save_uploads([*audio, *materiali], SUPPORTED_AUDIO_EXTENSIONS | MATERIAL_EXTENSIONS, target)
            for path in paths[:len(audio)]:
                if os.path.splitext(path)[1].lower() not in SUPPORTED_AUDIO_EXTENSIONS:
                    raise ApiError(415, "unsupported_media_type", "Tipo di file audio non ammesso.")
                _check_audio_file(path)
            if len(audio) == 1:
                _check_duplicate_audio(paths[0], consenti_duplicato)
            documents = paths[len(audio):]
            for path in documents:
                if os.path.splitext(path)[1].lower() not in MATERIAL_EXTENSIONS:
                    raise ApiError(415, "unsupported_media_type", "Tipo di materiale non ammesso.")
                _check_pages(path, source_options.get(os.path.basename(path), {}).get('pagine'))
            if not audio and principale and principale not in {os.path.basename(p) for p in documents} | ({"Appunti", "appunti.txt"} if appunti.strip() else set()):
                raise ApiError(422, "validation_error", "Fonte principale inesistente.")
            options = {"date": date, "materia": materia, "docente": docente.strip(),
                "ora": ora, "dest_dir": lessons_root(), "mock": mock, "with_review": with_review,
                "with_enrichment": with_enrichment, "auto_accept": auto_accept, "channel": "api",
                "commento_ia": commento}
            return enqueue_job("ingest_sources", None, {"audio": paths[:len(audio)], "materiali": documents,
                "appunti": appunti, "principale": principale, "opzioni": source_options,
                "allega_materiali": True if allega_materiali is None else allega_materiali,
                "unisci": unisci,
                "run": run, "options": options, "upload_dir": target, **calendar}, actor)
        return _with_upload_cleanup(target, _mixed)
    if not audio:
        if not appunti.strip():
            raise ApiError(422, "validation_error", "Carica un audio o inserisci gli appunti.")
        if len(appunti.encode("utf-8")) > _max_upload_bytes():
            raise ApiError(413, "payload_too_large", "Gli appunti superano la dimensione massima.")
        options = {"date": date, "materia": materia, "docente": docente.strip(),
                   "ora": ora, "dest_dir": lessons_root(), "mock": mock, "with_review": with_review,
                   "with_enrichment": with_enrichment, "auto_accept": auto_accept, "channel": "api",
                   "commento_ia": commento}
        return enqueue_job("ingest_notes", None, {"text": appunti, "run": run, "options": options, **calendar}, actor)
    target = _upload_dir()

    def _go():
        paths = _save_uploads(audio, SUPPORTED_AUDIO_EXTENSIONS, target)
        for path in paths:
            _check_audio_file(path)
        if len(paths) == 1:
            _check_duplicate_audio(paths[0], consenti_duplicato)
        options = {"date": date, "materia": materia, "docente": docente.strip() or None, "ora": ora or None,
                   "dest_dir": lessons_root(),
                   "mock": mock, "with_review": with_review, "with_enrichment": with_enrichment,
                   "auto_accept": auto_accept, "channel": "api", "commento_ia": commento}
        if len(paths) > 1:
            return enqueue_job("ingest_sources", None, {"audio": paths, "materiali": [],
                "appunti": "", "principale": None, "allega_materiali": False, "unisci": unisci,
                "run": run, "options": options, "upload_dir": target, **calendar}, actor)
        # run=true: tutta la pipeline dall'audio (come 'rt run audio'); altrimenti solo setup
        return enqueue_job("run_pipeline" if run else "ingest_audio", None,
                           {"inputs": paths, "options": options, "upload_dir": target, **calendar}, actor)
    return _with_upload_cleanup(target, _go)


@router.post("/lessons/{lesson_id}/jobs", response_model=schemas.JobAccepted, status_code=202,
             summary="Avvia la pipeline o una fase sulla lezione (come 'rt run' o 'rt <fase>')")
def start_job(lesson_id: int, body: schemas.JobRequest, lesson_dir: LessonDir, actor: Actor):
    if (body.skip_prefilter or body.include_excluded) and (body.type != "run_phase" or body.phase != "review"):
        raise ApiError(422, "validation_error", "Il bypass del classificatore vale solo per la verifica.")
    if body.include_excluded and len(set(body.units or ([body.unit] if body.unit else []))) != 1:
        raise ApiError(422, "validation_error", "L'esclusione si può ignorare solo per una singola unità.")
    if body.mock_fail_once and not body.mock:
        raise ApiError(422, "validation_error", "mock_fail_once vale solo in modalità prova (mock).")
    if body.extra_prompt is not None and (body.type != "run_phase" or body.phase not in ("outline", "rewrite", "review")):
        raise ApiError(422, "validation_error", "Le istruzioni aggiuntive sono disponibili solo per outline, rewrite e review.")
    extra = {"mock_fail_once": body.mock_fail_once} if body.mock_fail_once else {}
    if not body.unit_media:
        extra["unit_media"] = False
    if body.type == "review_part":
        from rt.pipeline.review import prepare_review_parts
        try:
            parts = prepare_review_parts(lesson_dir, [part.model_dump() for part in body.parts or []])
        except KeyError:
            raise ApiError(404, "unit_not_found", "Unità non trovata nella bozza.")
        except ValueError as exc:
            raise ApiError(422, "selection_changed", str(exc))
        return enqueue_job("review_part", lesson_dir,
                           {"parts": parts, "units": [part["unit_id"] for part in parts], "options": {"mock": body.mock}}, actor)
    if body.type == "run_phase":
        if not body.phase:
            raise ApiError(422, "validation_error", "Indica la fase da eseguire.")
        options = {"force": body.force, "mock": body.mock, "rename": body.rename}
        if body.skip_prefilter:
            options["skip_prefilter"] = True
        if body.include_excluded:
            options["include_excluded"] = True
        prompt_payload = {"extra_prompt": body.extra_prompt} if body.extra_prompt is not None else {}
        if body.unit or body.units:
            if body.phase not in ("rewrite", "review"):
                raise ApiError(422, "validation_error", "L'unità si indica solo per rewrite o review.")
            units = list(dict.fromkeys(body.units or [body.unit]))
            if not units or any(not unit or not unit.strip() for unit in units):
                raise ApiError(422, "validation_error", "Seleziona unità valide.")
            context = {"parent_context": True} if body.parent_context and body.phase == "review" else {}
            return enqueue_job("rewrite_unit" if body.phase == "rewrite" else "review_unit", lesson_dir,
                               {"units": units, "options": options, **prompt_payload, **context,
                                **({"unit_media": False} if not body.unit_media else {})}, actor)
        return enqueue_job("run_phase", lesson_dir, {"phase": body.phase, "options": options, **extra, **prompt_payload}, actor)
    options = {"force": body.force, "mock": body.mock, "with_review": body.with_review,
               "with_enrichment": body.with_enrichment,
               "auto_accept": body.auto_accept, "rename": body.rename, "channel": "api"}
    return enqueue_job("run_pipeline", lesson_dir, {"inputs": [lesson_dir], "options": options, **extra}, actor)


@router.post("/lessons/{lesson_id}/images", response_model=schemas.JobAccepted, status_code=202,
             summary="Integra slide/foto caricate o immagini già nei media (come 'rt add-images')")
def add_images(
    lesson_id: int, lesson_dir: LessonDir, actor: Actor,
    files: Optional[List[UploadFile]] = File(None, description="PDF o immagini"),
    selected_images: Optional[List[str]] = Form(None, description="Nomi o hash delle immagini selezionate da collocare"),
    pages_only: bool = Form(False, description="Estrae solo le pagine nei media senza descriverle né collocarle"),
    mock: bool = Form(False),
):
    if not files and not selected_images:
        raise ApiError(422, "validation_error", "Carica almeno un file o seleziona immagini da collocare.")
    target = _upload_dir() if files else None

    def _go():
        input_path = None
        if files:
            saved = _save_uploads(files, IMAGE_SUFFIXES, target)
            # un PDF da solo si passa com'è; le immagini come cartella (come 'rt add-images -i')
            single_pdf = len(saved) == 1 and saved[0].lower().endswith(".pdf")
            input_path = saved[0] if single_pdf else target
        payload = {
            "input_path": input_path,
            "selected_images": selected_images,
            "pages_only": pages_only,
            "mock": mock,
            "upload_dir": target,
        }
        return enqueue_job("add_images", lesson_dir, payload, actor)
    return _with_upload_cleanup(target, _go) if target else _go()


@router.post("/settings/test-credential", response_model=schemas.JobAccepted, status_code=202, tags=["impostazioni"],
             summary="Prova una credenziale con una chiamata minima al provider (job; esito sanificato)")
def test_credential(body: schemas.CredentialTest, actor: Actor):
    return enqueue_job("credential_test", None, body.model_dump(), actor)


# ---------------------------------------------------------------- consultazione

@router.get("/jobs", response_model=List[schemas.Job], summary="Job recenti")
def list_jobs(_actor: Actor, state: Optional[str] = Query(None), lesson_id: Optional[int] = Query(None),
              limit: int = Query(50, ge=1, le=500),
              include_documents: bool = Query(False, description="Include i job automatici 'documents' non falliti")):
    from rt.services.jobs import ACTIVE_STATES
    from rt.services.lesson_service import lesson_references
    lesson_path = None
    if lesson_id is not None:
        from rt.api.deps import lesson_dir as resolve
        lesson_path = resolve(lesson_id)
    state_filter = list(ACTIVE_STATES) if state == "active" else state
    jobs = queue().list(
        state=state_filter, lesson_id=lesson_path, limit=limit,
        exclude_non_failed_documents=not include_documents,
    )
    lessons = lesson_references(j.lesson_path for j in jobs)
    return [job_view(j, lessons) for j in jobs]


def _get(job_id: str):
    info = queue().get(job_id)
    if info is None:
        raise ApiError(404, "job_not_found", "Job inesistente.")
    return info


@router.get("/jobs/{job_id}", response_model=schemas.Job, summary="Stato di un job")
def get_job(job_id: str, _actor: Actor):
    return job_view(_get(job_id))


@router.post("/jobs/{job_id}/cancel", response_model=schemas.Job,
             summary="Annulla un job (quello in esecuzione si ferma al prossimo punto sicuro)")
def cancel_job(job_id: str, _actor: Actor):
    info = _get(job_id)
    from rt.services.jobs import TERMINAL_STATES
    if info.state in TERMINAL_STATES:
        raise ApiError(409, "job_not_running", "Il job è già concluso.")
    return job_view(queue().cancel(job_id))


@router.post("/jobs/{job_id}/confirm-spend", response_model=schemas.Job,
             summary="Conferma la spesa e riprendi la lavorazione")
def confirm_job_spend(job_id: str, _actor: Actor):
    from rt.services.jobs import JobError
    _get(job_id)
    try:
        return job_view(queue().resume(job_id, confirm_spend=True))
    except JobError as exc:
        raise ApiError(409, "job_spend_not_waiting", str(exc))


@router.post("/jobs/{job_id}/close", response_model=schemas.Job,
             summary="Chiude un job in attesa di una decisione senza annullarlo (come 'rt jobs close')",
             description="Il job finisce (succeeded, result.closed con il messaggio); le issue restano da "
                         "valutare in Revisione o la scaletta da approvare, e decidere dopo non fa ripartire "
                         "la pipeline. 409 job_not_closable se il job non è in attesa di una decisione "
                         "che abbia una sua schermata.")
def close_job(job_id: str, _actor: Actor):
    from rt.services.jobs import JobError
    _get(job_id)
    try:
        return job_view(queue().close_waiting(job_id))
    except JobError as exc:
        raise ApiError(409, "job_not_closable", str(exc))


@router.post("/jobs/{job_id}/dismiss", response_model=schemas.Job,
             summary="Chiude l'avviso di un job fallito (il job resta nella cronologia)")
def dismiss_job(job_id: str, _actor: Actor):
    from rt.services.jobs import JobError
    _get(job_id)
    try:
        return job_view(queue().dismiss(job_id))
    except JobError as exc:
        raise ApiError(409, "job_not_dismissible", str(exc))


@router.post("/jobs/{job_id}/retry", response_model=schemas.JobAccepted, status_code=202,
             summary="Riprova un job fallito: job nuovo con lo stesso tipo e payload (retry_of), che riparte dalla fase fallita")
def retry_job(job_id: str, actor: Actor):
    from rt.services.jobs import JobAlreadyRetried, JobError, LessonHasActiveJob
    info = _get(job_id)
    if info.state == "failed" and not (info.lesson_path and fs.isdir(info.lesson_path)):
        # Nessuna lezione ancora creata (es. fallito durante l'importazione): servono i file caricati
        inputs = [p for p in (info.payload.get("inputs") or []) if isinstance(p, str)]
        if inputs and not all(os.path.exists(p) for p in inputs):
            raise ApiError(409, "retry_unavailable", "I file caricati non ci sono più: importa di nuovo la lezione.")
    try:
        new_id = queue().retry(job_id, created_by=actor)
    except LessonHasActiveJob as exc:
        raise ApiError(409, "lesson_busy", str(exc), {"job_id": exc.job_id})
    except JobAlreadyRetried as exc:
        raise ApiError(409, "already_retried", str(exc), {"job_id": exc.job_id})
    except JobError as exc:
        raise ApiError(409, "job_not_retryable", str(exc))
    return job_accepted(new_id)


@router.get("/jobs/{job_id}/events/list", response_model=List[schemas.JobEvent], summary="Eventi di un job (senza streaming)")
def list_events(job_id: str, _actor: Actor, after: int = Query(0, ge=0)):
    _get(job_id)
    return [e.to_dict() for e in queue().events(job_id, after)]


def sse_stream(job_id: str, after: int, request: Optional[Request] = None,
               keepalive: float = SSE_KEEPALIVE_SECONDS, poll: float = SSE_POLL_SECONDS) -> Iterator[str]:
    """Eventi del job come SSE (id = id dell'evento, così Last-Event-ID riprende da lì). Si
    chiude quando il job è concluso o in attesa di decisione e non restano eventi."""
    from rt.services.jobs import JobState, TERMINAL_STATES
    q = queue()
    cursor, last_sent = after, time.monotonic()
    yield "retry: 3000\n\n"
    while True:
        batch = q.events(job_id, cursor)
        for event in batch:
            cursor = event.id
            data = json.dumps(event.to_dict(), ensure_ascii=False)
            yield f"id: {event.id}\nevent: {event.type}\ndata: {data}\n\n"
            last_sent = time.monotonic()
        if batch:
            continue
        job = q.get(job_id)
        if job is None or job.state in TERMINAL_STATES or job.state in (
            JobState.WAITING_FOR_DECISION.value,
            JobState.WAITING_FOR_PROVIDER.value,
        ):
            if not q.events(job_id, cursor):
                yield f"event: end\ndata: {json.dumps({'state': job.state if job else None})}\n\n"
                return
            continue
        if _server_exiting(request):
            return
        if time.monotonic() - last_sent >= keepalive:
            yield ": keepalive\n\n"
            last_sent = time.monotonic()
        time.sleep(poll)


def _resume_from(after: Optional[int], last_event_id: Optional[str]) -> Optional[int]:
    """Punto di ripresa dello stream: il maggiore fra ?after= e Last-Event-ID. Si controlla prima
    di rispondere: a stream avviato un id fuori dai 64 bit di SQLite non sarebbe più un errore."""
    start = after
    if last_event_id and last_event_id.strip().isdigit():
        start = max(start or 0, int(last_event_id.strip()))
    if start is not None and start >= 2 ** 63:
        raise ApiError(422, "validation_error", "Id dell'evento fuori intervallo.")
    return start


@router.get("/jobs/{job_id}/events", summary="Eventi live del job (Server-Sent Events; riprende da Last-Event-ID)",
            response_class=StreamingResponse, responses={200: {"content": {"text/event-stream": {}}}})
def stream_events(job_id: str, request: Request, _actor: Actor,
                  after: int = Query(0, ge=0, description="Id dell'ultimo evento già ricevuto"),
                  last_event_id: Optional[str] = Header(None, alias="Last-Event-ID")):
    _get(job_id)
    start = _resume_from(after, last_event_id)
    return StreamingResponse(sse_stream(job_id, start, request), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _app_events(after: int) -> List[Tuple[int, str]]:
    """Blocchi SSE degli eventi di tutti i job dopo after. Solo chi e cosa (job, tipo del job,
    lezione, tipo dell'evento): la web app rilegge dall'API le query interessate."""
    from rt.services.lesson_service import lesson_references
    events = queue().events_since(after)
    lessons = lesson_references(path for _, _, path in events)
    blocks = []
    for event, job_type, lesson_path in events:
        lesson_id, _ = lessons.get(lesson_path, (None, None))
        data = json.dumps({"id": event.id, "job_id": event.job_id, "job_type": job_type,
                           "lesson_id": lesson_id, "type": event.type})
        blocks.append((event.id, f"id: {event.id}\nevent: job\ndata: {data}\n\n"))
    return blocks


def _server_exiting(request: Optional[Request]) -> bool:
    """Esci/riavvio: gli stream si chiudono subito, così uvicorn non arriva al timeout di
    chiusura e non scrive in api.log il traceback dei task cancellati."""
    server = getattr(getattr(getattr(request, "app", None), "state", None), "uvicorn_server", None)
    return bool(getattr(server, "should_exit", False))


async def app_sse_stream(after: int, keepalive: float = SSE_KEEPALIVE_SECONDS, poll: float = SSE_POLL_SECONDS,
                         lifetime: Optional[float] = None, request: Optional[Request] = None) -> AsyncIterator[str]:
    """Eventi di tutti i job dopo after come SSE (evento 'job'), per il canale live della web
    app; l'evento 'computer' avvisa che sul computer è cambiata la lezione aperta,
    'review' che un ripasso è andato avanti, 'study' che è cambiato lo stato di un'unità
    o la sessione di studio. L'id di partenza va subito al browser, così una riconnessione
    (Last-Event-ID) riprende senza buchi. Asincrono: mentre aspetta non tiene un thread."""
    lifetime = SSE_APP_STREAM_SECONDS if lifetime is None else lifetime
    from rt.services import computer_lesson, shared_review, study_changes
    cursor = after
    live = {"computer": computer_lesson.version, "review": shared_review.version, "study": study_changes.version}
    seen = {name: version() for name, version in live.items()}
    yield f"retry: 3000\nid: {cursor}\n\n"
    start = last_sent = time.monotonic()
    while time.monotonic() - start < lifetime and not _server_exiting(request):
        blocks = await run_in_threadpool(_app_events, cursor)
        for cursor, block in blocks:
            yield block
        now = time.monotonic()
        for name, version in live.items():
            if seen[name] != version():
                seen[name] = version()
                yield f"event: {name}\ndata: {{}}\n\n"
                last_sent = now
        if blocks:
            last_sent = now
            continue
        if now - last_sent >= keepalive:
            yield ": keepalive\n\n"
            last_sent = now
        await asyncio.sleep(poll)


@router.get("/events", summary="Eventi live di tutti i job (Server-Sent Events per la web app; riprende da Last-Event-ID)",
            response_class=StreamingResponse, responses={200: {"content": {"text/event-stream": {}}}})
async def stream_app_events(request: Request, _actor: Actor,
                            after: Optional[int] = Query(None, ge=0, description="Id dell'ultimo evento già ricevuto (senza: da adesso)"),
                            last_event_id: Optional[str] = Header(None, alias="Last-Event-ID")):
    start = _resume_from(after, last_event_id)
    if start is None:
        # Il punto di partenza si fissa prima di rispondere: quello che la pagina rilegge
        # all'apertura dello stream (onopen) è già successivo, quindi niente buchi.
        start = await run_in_threadpool(lambda: queue().last_event_id())
    return StreamingResponse(app_sse_stream(start, request=request), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/workers", response_model=List[schemas.WorkerInfo], summary="Worker attivi ('rt worker')")
def list_workers(_actor: Actor):
    return queue().live_workers()


from pydantic import BaseModel, Field


class RecreateLessonRequest(BaseModel):
    date: str
    materia: str = Field(min_length=1)
    docente: str = ''
    ora: str = Field(default='', pattern=r'^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$')


@router.post('/jobs/{job_id}/recreate-lesson', response_model=schemas.JobAccepted, status_code=202,
             summary='Corregge i metadati di una lezione in conflitto riusando le fonti caricate')
def recreate_lesson(job_id: str, body: RecreateLessonRequest, actor: Actor):
    import copy
    from rt.services.lesson_conflicts import require_no_lesson_conflict
    from rt.services.lesson_service import lessons_root
    info = _get(job_id)
    if info.state != 'failed' or (info.result or {}).get('code') != 'lesson_exists':
        raise ApiError(409, 'job_not_retryable', 'Il job non ha metadati da correggere.')
    try:
        require_no_lesson_conflict(body.date, body.materia, body.ora, lessons_root())
    except ValueError as exc:
        from rt.services.lesson_conflicts import LessonConflict
        if isinstance(exc, LessonConflict):
            raise
        raise ApiError(422, 'validation_error', str(exc)) from None
    payload = copy.deepcopy(info.payload)
    paths = [p for key in ('inputs', 'audio', 'materiali') for p in payload.get(key, [])]
    if not all(os.path.isfile(p) for p in paths):
        raise ApiError(409, 'retry_unavailable', 'I file caricati non ci sono più: importa di nuovo la lezione.')
    payload.setdefault('options', {}).update(body.model_dump())
    payload['options']['dest_dir'] = lessons_root()
    for name in ('calendar_entry_id', 'calendar_date', 'calendar_materia', 'calendar_start'):
        payload.pop(name, None)
    return enqueue_job(info.type, None, payload, actor)
