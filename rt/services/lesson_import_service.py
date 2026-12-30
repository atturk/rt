"""Valida gli archivi completi delle lezioni e gli ZIP di gruppo prima dell'importazione."""

import hashlib
import json
import os
import shutil
import stat
import tempfile
import zipfile
from typing import BinaryIO, List, Optional, Union

from rt.services.errors import Conflict, Invalid, TooLarge
from rt.core.lesson_paths import lesson_path
from rt.db.engine import get_database
from rt.db.models import Lesson
from rt.db.repositories import LessonRepository
from rt.db.session import read_scope, session_scope
from rt.services.lesson_service import lessons_root, work_dir
from rt.storage import fs
from rt.storage.export import PREVIEW_README, PREVIEW_SUFFIX

MAX_FILES = 1000
MAX_BYTES = 2 * 1024 ** 3
MAX_RATIO = 200


def _checked_files(zipped: zipfile.ZipFile) -> List[zipfile.ZipInfo]:
    """Controlli comuni agli archivi di lezione e ai contenitori di più ZIP."""
    files = [item for item in zipped.infolist() if not item.is_dir()]
    if len(files) > MAX_FILES or sum(item.file_size for item in files) > MAX_BYTES:
        raise TooLarge("archive_too_large", "Archivio troppo grande.")
    names = [item.filename for item in files]
    if len(names) != len({n.casefold() for n in names}):
        raise Invalid("invalid_archive", "L'archivio contiene nomi duplicati.")
    if any(any(s in ("", ".", "..") for s in name.split("/")) or "\\" in name or name.startswith("/")
           for name in names):
        raise Invalid("invalid_archive", "Percorsi non validi nell'archivio.")
    if any(stat.S_ISLNK(item.external_attr >> 16) or item.flag_bits & 1 or
           (item.file_size and item.file_size > MAX_RATIO * max(1, item.compress_size)) for item in files):
        raise Invalid("invalid_archive", "L'archivio contiene link, file cifrati o compressione sospetta.")
    return files


def group_archive_members(archive: str) -> Optional[List[str]]:
    """I nomi delle lezioni se l'archivio contiene solo ZIP; altrimenti è un export singolo.

    Si leggono solo i metadati: il worker apre una lezione alla volta, senza estrarre il
    gruppo intero né usare i nomi dell'archivio come percorsi sul disco.
    """
    with zipfile.ZipFile(archive) as zipped:
        files = [item for item in zipped.infolist() if not item.is_dir()]
        if not files or not all(item.filename.lower().endswith((".zip", ".rt")) for item in files):
            return None
        return [item.filename for item in _checked_files(zipped)]


def import_group_member(archive: str, member: str, **choice) -> int:
    """Ogni ZIP interno passa dall'importatore normale, inclusi manifesto e checksum."""
    with zipfile.ZipFile(archive) as zipped, tempfile.TemporaryFile() as temporary:
        with zipped.open(member) as source:
            shutil.copyfileobj(source, temporary, length=1 << 20)
        temporary.seek(0)
        return import_archive(temporary, **choice)


EXISTING_ACTIONS = ("ask", "replace", "keep")


class LessonAlreadyPresent(Conflict):
    """Nell'archivio c'è una lezione che l'utente ha già (stessa data, materia e ora):
    l'importazione si ferma e chiede se rimpiazzarla, tenerle entrambe o saltarla."""

    def __init__(self, existing: dict, incoming: dict, can_keep_both: bool):
        from datetime import date as calendar_date
        try:
            day = calendar_date.fromisoformat(existing["data"]).strftime("%d/%m/%Y")
        except ValueError:
            day = existing["data"]
        when = f"del {day}" + (f" alle {existing['ora']}" if existing.get("ora") else "")
        super().__init__("lesson_already_present",
                         f"Hai già una lezione di {existing['materia']} {when}: «{existing['titolo']}».",
                         {"existing": existing, "incoming": incoming, "can_keep_both": can_keep_both})


def _iso_day(value) -> str:
    from rt.pipeline.setup import parse_flexible_date
    text = str(value or "").strip()
    if not text:
        return ""
    try:
        return parse_flexible_date(text)
    except Exception:  # noqa: BLE001 - una data illeggibile non identifica nessuna lezione
        return ""


def _identity(info: dict) -> dict:
    from rt.services.calendar_service import normalize_subject, normalize_time
    return {"data": _iso_day(info.get("data")), "materia": normalize_subject(info.get("materia")),
            "ora": normalize_time(str(info.get("ora") or "")),
            "titolo": str(info.get("titolo") or ""), "argomenti": str(info.get("argomenti") or ""),
            "docente": " ".join(str(info.get("docente") or "").casefold().split())}


def _archive_info(zipped: zipfile.ZipFile, name: str) -> dict:
    return _parse_archive_info(zipped.read(name))


def _parse_archive_info(content: bytes) -> dict:
    import yaml
    try:
        info = yaml.safe_load(content.decode("utf-8"))
    except (yaml.YAMLError, UnicodeDecodeError):
        raise Invalid("invalid_archive", "info.yaml dell'archivio illeggibile.")
    return info if isinstance(info, dict) else {}


def _same_lesson(session, target: str, incoming: dict) -> Optional[dict]:
    """La lezione già presente che corrisponde a quella dell'archivio: prima quella con lo
    stesso nome di cartella, poi una con stessa data e materia e, se entrambe hanno l'ora,
    la stessa ora. Argomenti e fonti non contano: due studenti alla stessa lezione li
    scrivono diversi, ma la lezione è la stessa."""
    from sqlalchemy import select
    from rt.core.state import read_info_yaml
    same_folder = LessonRepository(session).get_by_path(target)
    candidates = [same_folder] if same_folder is not None else []
    if incoming["data"] and incoming["materia"]:
        candidates += [row for row in session.scalars(select(Lesson).order_by(Lesson.id)) if row is not same_folder]
    for row in candidates:
        try:
            info_file = lesson_path(row.path, "info.yaml")
            info = read_info_yaml(info_file) if fs.isfile(info_file) else {}
        except Exception:  # noqa: BLE001 - una lezione illeggibile non blocca l'import
            info = {}
        have = _identity({"data": info.get("data") or row.data, "materia": info.get("materia") or row.materia,
                          "ora": info.get("ora"), "titolo": info.get("titolo") or row.titolo,
                          "argomenti": info.get("argomenti") or row.argomenti, "docente": info.get("docente")})
        if row is not same_folder and (have["data"] != incoming["data"] or have["materia"] != incoming["materia"]
                                       or (have["ora"] and incoming["ora"] and have["ora"] != incoming["ora"])):
            continue
        if (row is not same_folder and not (have["ora"] and incoming["ora"])
                and have["docente"] and incoming["docente"] and have["docente"] != incoming["docente"]):
            # Senza l'ora su un lato, due docenti diversi nello stesso giorno sono due lezioni diverse.
            continue
        return {**have, "lesson_id": row.id, "folder_name": row.folder_name,
                "titolo": have["titolo"] or row.folder_name}
    return None


def _backup_for_replace(lesson_id: int) -> str:
    """ZIP completo (stato dello studio compreso) della lezione da rimpiazzare: se la
    sostituzione si interrompe, la lezione torna com'era."""
    from rt.services.lesson_service import resolve_lesson_dir
    from rt.storage.export import ExportError, export_zip_to_tempfile
    try:
        return export_zip_to_tempfile(resolve_lesson_dir(lesson_id), "all", study=True)
    except ExportError as exc:
        raise Conflict("replace_backup_failed",
                       f"Non riesco a fare la copia di sicurezza della lezione da rimpiazzare: {exc}")


def _calendar_links(session, lesson_id: int) -> List[int]:
    from sqlalchemy import select
    from rt.db.models import CalendarEntryState
    return list(session.scalars(select(CalendarEntryState.id).where(CalendarEntryState.lesson_id == lesson_id)))


def _relink_calendar(session, state_ids: List[int], lesson_id: int) -> None:
    from sqlalchemy import update
    from rt.db.models import CalendarEntryState
    if state_ids:
        session.execute(update(CalendarEntryState).where(CalendarEntryState.id.in_(state_ids))
                        .values(lesson_id=lesson_id))


def _remove_lesson(lesson_id: int) -> None:
    from rt.services.lesson_delete_service import delete_lesson
    from rt.services.lesson_service import resolve_lesson_dir
    delete_lesson(lesson_id, resolve_lesson_dir(lesson_id))


def validate_snapshot_paths(folder: str, names: list[str]) -> None:
    from pathlib import PureWindowsPath

    def valid_part(part):
        return (part and part not in {".", ".."} and part.rstrip(" .") == part
                and not PureWindowsPath(part).is_reserved()
                and not any(char in '/\\<>:"|?*' or ord(char) < 32 for char in part))

    if not valid_part(folder) or folder.startswith("."):
        raise Invalid("invalid_archive", "Nome della cartella della lezione non valido.")
    if ("info.yaml" not in names or len(names) != len({name.casefold() for name in names})
            or any(not all(valid_part(part) for part in name.split("/")) for name in names)
            or any(name.split("/")[0].casefold() in {"_state", "rt-export.json"} for name in names)):
        raise Invalid("invalid_archive", "Nomi dei file della lezione mancanti o non validi.")


def _selective_conflicts(session, target: str, incoming: dict) -> list[dict]:
    from sqlalchemy import select
    from rt.db.models import Job, LessonFile
    from rt.services.document_edit_lease import is_being_edited
    from rt.services.jobs import ACTIVE_STATES

    conflicts = []
    same_path = False
    for row in session.scalars(select(Lesson).order_by(Lesson.id)):
        occupies_target = row.path.casefold() == target.casefold()
        same_path |= occupies_target
        identity = _identity({"data": row.data, "materia": row.materia, "docente": row.docente})
        candidate = bool(incoming["data"] and incoming["materia"] and all(
            identity[key] == incoming[key] for key in ("data", "materia")))
        if candidate and row.storage == fs.STORAGE_DB:
            content = session.scalar(select(LessonFile.content).where(
                LessonFile.lesson_id == row.id, LessonFile.name == "info.yaml"))
            if content:
                try:
                    identity = _identity({**identity, **_parse_archive_info(content)})
                except Invalid:
                    pass
        candidate = candidate and all(
            not identity[key] or not incoming[key] or identity[key] == incoming[key]
            for key in ("data", "materia", "docente", "ora"))
        if not (occupies_target or candidate):
            continue
        reason = "Lezione già presente."
        replaceable = (candidate and row.storage == fs.STORAGE_DB and row.path == os.path.realpath(row.path)
                       and not os.path.lexists(row.path))
        if not replaceable:
            reason = "Percorso già usato da un’altra lezione." if not candidate else "La lezione è in una cartella."
        elif is_being_edited(session, row.id) or session.scalar(select(Job.id).where(
                Job.lesson_path == row.path, Job.state.in_(ACTIVE_STATES)).limit(1)) is not None:
            replaceable = False
            reason = "La lezione è in modifica o in lavorazione."
        conflicts.append({"id": row.id, "cartella": row.folder_name, "titolo": row.titolo,
                          "docente": row.docente, "ora": identity["ora"],
                          "motivo": reason, "sostituibile": replaceable,
                          "collegamenti_locali": len(_calendar_links(session, row.id))})
    if not same_path and os.path.lexists(target):
        conflicts.append({"id": None, "cartella": incoming["folder_name"],
                          "motivo": "Esiste già un file o una cartella con questo nome.", "sostituibile": False})
    return conflicts


def preview_selective_import(folder: str, info: Optional[bytes]) -> list[dict]:
    validate_snapshot_paths(folder, ["info.yaml"] if info else [])
    incoming = {**_identity(_parse_archive_info(info)), "folder_name": folder}
    db = get_database(migrate=False)
    if db is None or db.engine.dialect.name != "sqlite":
        raise Conflict("setup_required", "Apri RT con un database SQLite aggiornato e riprova.")
    target = os.path.join(os.path.realpath(lessons_root()), folder)
    with read_scope(db) as session:
        return _selective_conflicts(session, target, incoming)


def _save_local_lesson(db, row):
    from rt.services.study_progress_service import list_units
    from rt.storage.export import lesson_file_names, write_lesson_snapshot

    directory = os.path.join(fs.data_dir(db), "backups")
    os.makedirs(directory, exist_ok=True)

    def files():
        media_root = os.path.realpath(fs.media_dir(db)) + os.sep
        for name, path in sorted(lesson_file_names(row.path).items()):
            real = fs.real_path(path)
            if real is not None:
                if not os.path.realpath(real).startswith(media_root):
                    raise Conflict("unsafe_media_path", "Il percorso di un file media locale non è valido.")
                yield name, real
            else:
                with fs.open(path, "rb") as stream:
                    yield name, stream.read()

    with tempfile.NamedTemporaryFile(prefix=f"prima-del-ripristino-lezione-{row.id}-", suffix=".part",
                                     dir=directory, delete=False) as output:
        temporary = output.name
        try:
            write_lesson_snapshot(row.folder_name, files(), list_units(row.id, db=db), output)
            output.close()
            archive = temporary.removesuffix(".part") + ".rt"
            os.replace(temporary, archive)
            return archive
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)


def _replacement_version(session, row):
    from sqlalchemy import select
    from rt.db.models import LessonFile
    from rt.services.study_progress_service import list_units

    files = session.execute(select(
        LessonFile.name, LessonFile.sha256, LessonFile.mtime, LessonFile.size, LessonFile.media_path,
    ).where(LessonFile.lesson_id == row.id).order_by(LessonFile.name)).all()
    return row.path, row.folder_name, files, list_units(row.id)


def _import_selective(db, target, incoming, staging, checksums, study, replace_id):
    from contextlib import ExitStack
    from sqlalchemy import delete, select
    from rt.core.lesson_lock import lesson_lock
    from rt.core.process_lock import LessonBusy, lesson_work_lock
    from rt.db.models import LessonFile, LessonSummaryCache, LlmCall, StudyUnit
    from rt.db.sync import sync_lesson
    from rt.pipeline.ledger import load_ledger
    from rt.pipeline.recall import recall_bank_lock
    from rt.services.study_progress_service import restore_units

    load_ledger(staging, strict=True, _migrate=False)
    added_media, old_media = [], []
    backup = None

    def check_target(session):
        conflicts = _selective_conflicts(session, target, incoming)
        if replace_id is None and not conflicts:
            return None
        if replace_id is not None and any(entry["id"] == replace_id and entry["sostituibile"]
                                          for entry in conflicts):
            return session.get(Lesson, replace_id)
        raise Conflict("selective_import_conflict",
                       "La lezione è in conflitto con i dati locali. Controlla l’anteprima.", conflicts)

    with ExitStack() as locks:
        try:
            if replace_id is not None:
                # Leggere audio e PDF per la copia può richiedere minuti. Non tenere
                # BEGIN IMMEDIATE e ricontrollare file, studio, job e modifiche al commit.
                with read_scope(db) as session:
                    row = check_target(session)
                    try:
                        locks.enter_context(lesson_work_lock(row.path))
                    except LessonBusy as exc:
                        raise Conflict("lesson_busy", "La lezione è già in lavorazione.") from exc
                    version = _replacement_version(session, row)
                    backup = _save_local_lesson(db, row)
                    local_path = row.path
                # Stesso ordine del ripasso giornaliero, prima del lock di scrittura SQLite.
                locks.enter_context(lesson_lock(local_path))
                locks.enter_context(recall_bank_lock(local_path))
            with session_scope(db) as session:
                row = check_target(session)
                if row is not None:
                    if _replacement_version(session, row) != version:
                        raise Conflict("selective_import_conflict", "La lezione è cambiata. Controlla l’anteprima.")
                    target = row.path
                    old_media = list(session.scalars(select(LessonFile.media_path).where(
                        LessonFile.lesson_id == row.id, LessonFile.media_path.is_not(None))))
                    for model in (LessonFile, LessonSummaryCache, LlmCall):
                        session.execute(delete(model).where(model.lesson_id == row.id))
                    if isinstance(study, list):
                        session.execute(delete(StudyUnit).where(StudyUnit.lesson_id == row.id))
                else:
                    row = LessonRepository(session).get_or_create(target)
                    row.storage = fs.STORAGE_DB
                    session.flush()
                for name, sha256 in checksums.items():
                    fs.move_import_file(os.path.join(staging, *name.split("/")), lesson_path(target, name),
                                        row.id, added_media, sha256)
                synced = sync_lesson(session, target, strict_ledger=True, migrate_review=False)
                if synced is None or synced.id != row.id:
                    raise Invalid("invalid_archive", "Metadati della lezione importata mancanti o non validi.")
                restore_units(session, row.id, study)
                lesson_id = row.id
        except BaseException:
            fs.forget(target)
            for path in added_media + ([backup] if backup else []):
                if os.path.isfile(path):
                    os.unlink(path)
            raise
        if old_media:
            _cleanup_replaced_media(db, old_media)
    return lesson_id


def _cleanup_replaced_media(db, old_media):
    import logging
    from sqlalchemy import select
    from rt.db.models import LessonFile

    root = os.path.realpath(fs.media_dir(db))
    with session_scope(db) as session:
        referenced = {os.path.realpath(os.path.join(root, name)) for name in session.scalars(
            select(LessonFile.media_path).where(LessonFile.media_path.is_not(None)))}
        for name in set(old_media):
            path = os.path.join(root, name)
            if os.path.realpath(path) != path or not path.startswith(root + os.sep) or path in referenced:
                continue
            try:
                os.unlink(path)
            except FileNotFoundError:
                pass
            except OSError as exc:
                logging.getLogger(__name__).warning("Media della lezione da rimuovere (%s): %s", path, exc)


def import_archive(archive: Union[str, BinaryIO], on_existing: str = "ask",
                   replace_id: Optional[int] = None, is_sample: bool = False, *, selective: bool = False) -> int:
    """Importa un export completo. Se la lezione c'è già (vedi _same_lesson):
    on_existing="ask" la rifiuta con LessonAlreadyPresent; "replace" sostituisce per intero
    la lezione replace_id (file, scaletta, stato dello studio), con ripristino automatico se
    qualcosa va storto; "keep" la importa accanto, se il nome della cartella è libero.
    Per le raccolte, selective=True aggiorna soltanto la lezione locale indicata da replace_id
    oppure crea una nuova lezione se l'anteprima non rileva conflitti."""
    if on_existing not in EXISTING_ACTIONS:
        raise Invalid("invalid_decision", "Scelta non valida per una lezione già presente.")
    root = lessons_root()
    db = get_database(migrate=False) if selective else get_database()
    if selective and (db is None or db.engine.dialect.name != "sqlite"):
        raise Conflict("setup_required", "Apri RT con un database SQLite aggiornato e riprova.")
    if db is None:
        raise Conflict("setup_required", "Database non disponibile: impossibile importare.")
    with zipfile.ZipFile(archive) as zipped:
        files = _checked_files(zipped)
        names = [item.filename for item in files]
        parts = [name.split("/") for name in names]
        if not parts or any(len(p) < 2 for p in parts):
            raise Invalid("invalid_archive", "Percorsi non validi nell'archivio.")
        folder = parts[0][0]
        if any(p[0] != folder for p in parts) or folder.startswith(".") or folder.endswith(" "):
            raise Invalid("invalid_archive", "L'archivio deve contenere una sola lezione.")
        manifest_name = f"{folder}/rt-export.json"
        if manifest_name not in names:
            raise Invalid("invalid_archive", "Manca il manifesto di un export completo di RT.")
        manifest = json.loads(zipped.read(manifest_name))
        if manifest.get("format") != "rt-lesson" or manifest.get("version") != 1 or manifest.get("scope") != "all":
            raise Invalid("invalid_archive", "Formato o versione dell'archivio non supportati.")
        rows = manifest.get("files")
        if not isinstance(rows, list) or len(rows) != len({row.get("path") for row in rows if isinstance(row, dict)}):
            raise Invalid("invalid_archive", "Manifesto non valido.")
        declared = {f"{folder}/{row['path']}": row for row in rows if isinstance(row, dict) and isinstance(row.get("path"), str)}
        # L'export di un'anteprima aggiunge il LEGGIMI e il Markdown "(anteprima)", fuori dal manifesto.
        extras = {n for n in set(names) - set(declared) - {manifest_name}
                  if n != f"{folder}/{PREVIEW_README}" and not n.endswith(PREVIEW_SUFFIX + ".md")}
        if extras:
            raise Invalid("invalid_archive", "File non dichiarati nel manifesto.")
        if not declared or not f"{folder}/info.yaml" in declared or set(declared) - set(names):
            raise Invalid("invalid_archive", "Archivio incompleto: manca info.yaml o un file dichiarato.")
        relatives = [name[len(folder) + 1:] for name in declared]
        if selective:
            validate_snapshot_paths(folder, relatives)
        incoming = {**_identity(_archive_info(zipped, f"{folder}/info.yaml")), "folder_name": folder}

        target = os.path.join(os.path.realpath(root), folder)
        replacing = None
        if not selective:
            with session_scope(db) as session:
                existing = LessonRepository(session).get_by_path(target)
                if existing is not None and existing.storage != fs.STORAGE_DB and not os.path.lexists(target):
                    # Riga orfana: la cartella della lezione non esiste più. Non blocca l'import.
                    from rt.services.lesson_delete_service import purge_lesson_records
                    purge_lesson_records(session, existing)
                    session.delete(existing)
                    session.flush()
                    existing = None
                folder_taken = existing is not None or os.path.lexists(target)
                existing_id = existing.id if existing is not None else None
                match = _same_lesson(session, target, incoming)
            if match is None and folder_taken:
                raise Conflict("duplicate_lesson", f"La lezione {folder} esiste già.")
            if match is not None:
                if on_existing == "replace" and replace_id == match["lesson_id"]:
                    replacing = match
                elif not (on_existing == "keep" and not folder_taken):
                    raise LessonAlreadyPresent(match, incoming, can_keep_both=not folder_taken)
                if replacing and folder_taken and existing_id != match["lesson_id"]:
                    raise Conflict("duplicate_lesson", f"La lezione {folder} esiste già.")
        staging_base = fs.data_dir(db) if selective else work_dir()
        os.makedirs(staging_base, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="rt-import-", dir=staging_base) as staging:
            for name, row in declared.items():
                item = zipped.getinfo(name)
                if item.file_size != row.get("size") or item.file_size > MAX_BYTES:
                    raise Invalid("invalid_archive", "Dimensione del file incoerente.")
                rel = name[len(folder) + 1:]
                destination = os.path.join(staging, *rel.split("/"))
                os.makedirs(os.path.dirname(destination), exist_ok=True)
                digest = hashlib.sha256()
                with zipped.open(item) as source, open(destination, "wb") as output:
                    while chunk := source.read(1 << 20):
                        digest.update(chunk)
                        output.write(chunk)
                if digest.hexdigest() != row.get("sha256"):
                    raise Invalid("invalid_archive", "Checksum dei file non corrispondente.")
            if selective:
                checksums = {row["path"]: row["sha256"] for row in declared.values()}
                return _import_selective(db, target, incoming, staging, checksums, manifest.get("study"), replace_id)
            # La lezione da rimpiazzare si toglie solo dopo che l'archivio ha passato ogni
            # controllo, e prima se ne fa una copia completa per poterla rimettere.
            backup, links = None, []
            if replacing:
                from rt.pipeline.ledger import UnreadableLedger, load_ledger
                try:
                    load_ledger(staging, strict=True, _migrate=False)
                except UnreadableLedger as exc:
                    raise Invalid("invalid_archive", "Il registro delle decisioni nell’archivio è illeggibile.") from exc
                backup = _backup_for_replace(replacing["lesson_id"])
                with session_scope(db) as session:
                    links = _calendar_links(session, replacing["lesson_id"])
                try:
                    _remove_lesson(replacing["lesson_id"])
                except BaseException:
                    os.unlink(backup)
                    raise
            created_id = None
            try:
                target = fs.create_db_lesson(target)
                with session_scope(db) as session:
                    created = LessonRepository(session).get_by_path(target)
                    if is_sample:
                        created.is_sample = True
                    created_id = created.id
                for name in declared:
                    rel = name[len(folder) + 1:]
                    fs.copy2(os.path.join(staging, *rel.split("/")), lesson_path(target, rel))
                from rt.db.sync import sync_lesson
                from rt.services.study_progress_service import restore_units
                with session_scope(db) as session:
                    synced = sync_lesson(session, target, strict_ledger=bool(replacing))
                    if synced is None or synced.id != created_id:
                        raise Invalid("invalid_archive", "Metadati della lezione importata mancanti o non validi.")
                    restore_units(session, created_id, manifest.get("study"))
                    _relink_calendar(session, links, created_id)
            except BaseException:
                if created_id is not None:
                    _remove_lesson(created_id)
                if backup:
                    _restore_replaced(backup, links)
                raise
            if backup:
                os.unlink(backup)
            return created_id


def _restore_replaced(backup: str, links: List[int]) -> None:
    """Rimette la lezione rimpiazzata dalla sua copia. Se nemmeno questo riesce, la copia
    resta nella cartella dei backup di RT invece di essere cancellata."""
    try:
        restored = import_archive(backup, on_existing="keep")
        with session_scope(get_database()) as session:
            _relink_calendar(session, links, restored)
    except BaseException as exc:
        from rt.core.paths import data_dir
        folder = os.path.join(data_dir(), "backups")
        os.makedirs(folder, exist_ok=True)
        kept = os.path.join(folder, "lezione-rimpiazzata-" + os.path.basename(backup))
        shutil.move(backup, kept)
        raise Conflict("replace_restore_failed",
                       f"Sostituzione non riuscita e lezione originale non ripristinata: la sua copia è in {kept}. "
                       f"Importala da lì.") from exc
    os.unlink(backup)
