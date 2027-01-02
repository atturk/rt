"""
rt.services.lesson_service
Lettura delle lezioni per API e interfacce: indice (DB), riepilogo, stato delle fasi con i
report di validazione, documento Markdown con timecode strutturati, audio, costi. Tutto si
calcola dai file della lezione (fonte di verità per artefatti e freschezza delle fasi); il
DB dà l'id stabile della lezione (Lesson.id) e l'elenco delle cartelle note.
"""
import copy
from datetime import datetime
import os
import re
import threading
from typing import Any, Dict, Iterable, List, Optional, Tuple

from rt.core.lesson_paths import lesson_path
from rt.storage import fs

PHASES = ("prepare", "outline", "rewrite", "review", "build")
AUDIO_SUFFIXES = {".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg", ".opus", ".mp4", ".webm", ".aiff", ".aif"}


class LessonNotFound(LookupError):
    """Nessuna lezione con quell'id, oppure la sua cartella non esiste più."""


# ---------------------------------------------------------------- indice

def configured_lessons_root() -> Optional[str]:
    """telegram.lessons_root se impostato (installazioni 3.x e 4.0): serve alla conversione
    delle lezioni a cartelle e a tenere validi i percorsi già nel database."""
    from rt.core.config import read_config
    root = (read_config().telegram.lessons_root or "").strip()
    return os.path.abspath(os.path.expanduser(root)) if root else None


def lessons_root() -> str:
    """Prefisso dei percorsi (Lesson.path) delle lezioni: quello configurato, altrimenti
    <cartella dati>/lessons. Le lezioni stanno nel database: la cartella può non esistere."""
    from rt.core.paths import data_dir
    return configured_lessons_root() or os.path.join(data_dir(), "lessons")


def work_dir() -> str:
    """Cartella per i file temporanei (upload, export, import): <lessons_root>/.rt come prima
    se la cartella configurata esiste, altrimenti la cartella dati di RT."""
    from rt.core.paths import data_dir
    root = configured_lessons_root()
    return os.path.join(root, ".rt") if root and os.path.isdir(root) else data_dir()


def _require_db():
    from rt.db.engine import get_database
    db = get_database()
    if db is None:
        raise RuntimeError("Database non disponibile.")
    return db


def has_info_yaml(path: str) -> bool:
    """Lezione a cartella con info.yaml, alla radice o in _state/ (layout nuovo)."""
    from rt.core.lesson_paths import STATE_SUBDIR
    return any(os.path.isfile(os.path.join(path, *parts)) for parts in (("info.yaml",), (STATE_SUBDIR, "info.yaml")))


def _is_temp_path(p: str) -> bool:
    import tempfile
    real_p = os.path.realpath(p)
    temp_dirs = [tempfile.gettempdir(), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"]
    for td in temp_dirs:
        real_td = os.path.realpath(td)
        try:
            if os.path.commonpath([real_p, real_td]) == real_td:
                return True
        except ValueError:
            pass
    return False


def ensure_indexed(lesson_dirs: List[str]) -> Dict[str, int]:
    """Porta nel DB le cartelle non ancora note e restituisce percorso reale -> Lesson.id."""
    import logging
    from rt.core import paths
    from rt.db.repositories import LessonRepository, normalize_lesson_path
    from rt.db.session import session_scope
    from rt.db.sync import sync_lesson
    data_dir = paths.data_dir()
    allow_temp = _is_temp_path(data_dir)
    db = _require_db()
    ids: Dict[str, int] = {}
    with session_scope(db) as session:
        repo = LessonRepository(session)
        for lesson_dir in lesson_dirs:
            path = normalize_lesson_path(lesson_dir)
            if not allow_temp and _is_temp_path(path):
                logging.getLogger("rt.api").warning("ensure_indexed: ignorato percorso temporaneo %s", path)
                continue
            lesson = repo.get_by_path(path)
            if lesson is None:
                # Solo una cartella reale può mancare dal DB: una lezione "db" ha sempre la sua
                # riga. Un percorso senza riga che fs vede come lezione "db" è il vecchio nome di
                # una lezione rinominata o spostata da un altro processo (il worker, a fine build):
                # la cache di fs di questo processo lo ricorda ancora. Indicizzarlo creerebbe una
                # seconda riga che legge gli stessi file (lezione doppia nell'elenco, 4.1.0b2).
                if not os.path.isdir(path):
                    fs.forget(path)
                    continue
                lesson = sync_lesson(session, path)
            if lesson is not None:
                ids[path] = lesson.id
    return ids


def lesson_id_for_dir(lesson_dir: str) -> Optional[int]:
    return ensure_indexed([lesson_dir]).get(os.path.realpath(os.path.abspath(lesson_dir)))


def lesson_references(lesson_dirs: Iterable[Optional[str]]) -> Dict[str, Tuple[int, Optional[str]]]:
    """Legge ID e titolo insieme. Indicizza su richiesta solo le cartelle reali sconosciute."""
    from sqlalchemy import select

    from rt.db.models import Lesson
    from rt.db.repositories import normalize_lesson_path
    from rt.db.session import read_scope

    paths = {path: normalize_lesson_path(path) for path in set(lesson_dirs) if path}
    if not paths:
        return {}
    db = _require_db()

    def load(normalized_paths):
        with read_scope(db) as session:
            stmt = select(Lesson.path, Lesson.id, Lesson.titolo, Lesson.folder_name, Lesson.storage)
            return {row.path: row for row in session.execute(stmt.where(Lesson.path.in_(normalized_paths)))}

    rows = load(set(paths.values()))
    missing = {path for path in paths.values() if path not in rows and os.path.isdir(path)}
    if missing:
        indexed = ensure_indexed(sorted(missing))
        if indexed:
            rows.update(load(indexed.keys()))
    references = {}
    for original, normalized in paths.items():
        row = rows.get(normalized)
        if row and (row.storage == fs.STORAGE_DB or os.path.isdir(normalized)):
            references[original] = (row.id, (row.titolo or row.folder_name or "").strip() or None)
    return references


def known_lesson_dirs() -> List[str]:
    """Percorsi delle lezioni indicizzate dal database, senza scansione della root."""
    return list(indexed_lesson_ids())


def indexed_lesson_ids() -> Dict[str, int]:
    """Mappa path/ID dal DB. L'esistenza virtuale è verificata dal backend storage."""
    from rt.db.repositories import LessonRepository
    from rt.db.session import read_scope
    with read_scope(_require_db()) as session:
        # Una lezione "folder" esiste solo come cartella reale: os.path, non fs, che potrebbe
        # vedere nel percorso una lezione "db" dal vecchio nome rimasto nella sua cache.
        # Inoltre, le lezioni folder senza info.yaml non vengono mostrate.
        return {
            lesson.path: lesson.id
            for lesson in LessonRepository(session).list_all()
            if lesson.storage == fs.STORAGE_DB
            or has_info_yaml(lesson.path)
        }


def resolve_lesson_dir(lesson_id: int) -> str:
    from rt.db.models import Lesson
    from rt.db.session import read_scope
    with read_scope(_require_db()) as session:
        lesson = session.get(Lesson, lesson_id)
        path = lesson.path if lesson is not None else None
    if not path or not fs.isdir(path):
        raise LessonNotFound(f"Lezione {lesson_id} non trovata.")
    return path


# ---------------------------------------------------------------- riepilogo e dettaglio

def _pending_count(lesson_dir: str) -> int:
    from rt.pipeline.ledger import load_ledger
    from rt.pipeline.review import load_science_issues
    decided = {d.issue_id for d in load_ledger(lesson_dir).decisions}
    return sum(1 for i in load_science_issues(lesson_dir) if i.id not in decided)


def _parse_iso(val: Any) -> Optional[datetime]:
    if not val or not isinstance(val, str):
        return None
    try:
        dt = datetime.fromisoformat(val)
        return dt if dt.tzinfo else dt.astimezone()
    except Exception:
        return None


def _pipeline_at(manifest: Any) -> Optional[datetime]:
    if not manifest:
        return None
    records = getattr(manifest, "phase_records", None) or {}
    candidates: List[datetime] = []
    for ph in ("outline", "rewrite"):
        rec = records.get(ph) or {}
        dt = _parse_iso(rec.get("updated_at"))
        if dt:
            candidates.append(dt)
    build_rec = records.get("build") or {}
    build_dt = _parse_iso(build_rec.get("pipeline_at"))
    if build_dt:
        candidates.append(build_dt)
    return max(candidates) if candidates else None


def count_lesson_images(lesson_dir: str) -> int:
    """Conta le immagini visibili nella Galleria senza caricare file pesanti.
    Stessa logica di list_images (immagini dei materiali + descriptions.json)."""
    try:
        from rt.pipeline.add_images import load_image_descriptions
        import re

        descriptions = load_image_descriptions(lesson_dir)
        by_source_tag: Dict[str, str] = {}
        for h, d in descriptions.items():
            if d.get("crop_of"):
                continue
            s_tag = str(d.get("source") or "")
            if s_tag and s_tag not in by_source_tag:
                by_source_tag[s_tag] = h
        processed_desc_hashes = set()
        count = 0

        sources_path = lesson_path(lesson_dir, "sources.json")
        if fs.isfile(sources_path):
            from rt.core.sources import load_sources
            from rt.core.archive import import_material_cache, page_numbers_for_use
            sources = load_sources(lesson_dir)
            for src in sources:
                if src.rimossa_il or not src.impronta:
                    continue
                import_material_cache(lesson_dir, src)
                page_nums = page_numbers_for_use(src.impronta, getattr(src, "pagine", None))
                if not page_nums:
                    continue
                count += len(page_nums)
                if not by_source_tag:
                    continue
                src_name = os.path.basename(src.file)
                for num in page_nums:
                    for tag in (f"material:{src.id}:{num}", f"material:{src.impronta}:{num}",
                                f"pdf:{src_name}#{num}", f"pdf:{src.file}#{num}"):
                        found = by_source_tag.get(tag)
                        if found is not None:
                            processed_desc_hashes.add(found)
                            break

        image_name_re = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(png|jpe?g|webp|gif|heic)$", re.IGNORECASE)
        for h, desc in descriptions.items():
            if h in processed_desc_hashes:
                continue
            rel = str(desc.get("filename") or "")
            name = os.path.basename(rel)
            if not image_name_re.match(name):
                continue
            count += 1

        return count
    except Exception:
        return 0


def _info_counts(lesson_dir: str) -> Dict[str, Any]:
    """Numeri del popup Info della pagina Lezioni: unità della scaletta, durata dell'audio,
    domande nel pool e da fare, media. Ognuno manca (None o 0) se il suo file non c'è ancora."""
    from rt.core.manifest import load_manifest
    from rt.core.models import RecallQuestionStatus
    from rt.pipeline.outline import get_outline_path, load_outline
    from rt.pipeline.recall import load_recall_bank
    units = None
    if fs.isfile(get_outline_path(lesson_dir)):
        try:
            units = sum(len(macro.units) for macro in load_outline(lesson_dir).macro_sections)
        except Exception:
            units = None
    manifest = load_manifest(lesson_dir)
    questions = load_recall_bank(lesson_dir).questions
    return {
        "unit_count": units,
        "duration_seconds": (manifest.audio_duration_seconds if manifest else None) or None,
        "recall_questions": sum(q.status != RecallQuestionStatus.DISCARDED for q in questions),
        "recall_pending": sum(q.status == RecallQuestionStatus.PENDING for q in questions),
        "pipeline_at": _pipeline_at(manifest),
        "media_count": count_lesson_images(lesson_dir),
    }


def _lesson_is_sample(lesson_id: int) -> bool:
    from sqlalchemy import select
    from rt.db.engine import get_database
    from rt.db.models import Lesson
    from rt.db.session import read_scope
    db = get_database()
    if db is None:
        return False
    with read_scope(db) as s:
        return bool(s.scalar(select(Lesson.is_sample).where(Lesson.id == lesson_id)))


def lesson_summary(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    """Stessi dati della dashboard (rt/tui/data.py) in forma JSON."""
    with fs.read_snapshot():
        return _lesson_summary(lesson_id, lesson_dir)


def _lesson_summary(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    from rt.core.idempotency import check_phase_status
    from rt.core.state import compute_effective_workflow_state, read_info_yaml
    from rt.db.sync import is_sample_info
    from rt.pipeline.cost import compute_lesson_cost
    out: Dict[str, Any] = {
        "id": lesson_id, "folder_name": os.path.basename(lesson_dir), "path": lesson_dir,
        "data": "", "ora": "", "materia": "", "titolo": "", "argomenti": "", "docente": "",
        "commento_ia": "",
        "is_sample": False, "state": None,
        "phases": {ph: "MISSING" for ph in PHASES}, "pending_issues": 0, "cost_usd": None, "error": None,
        "error_message": None,
        "unit_count": None, "duration_seconds": None, "recall_questions": 0, "recall_pending": 0,
        "pipeline_at": None, "media_count": 0,
    }
    try:
        info = read_info_yaml(lesson_path(lesson_dir, "info.yaml"))
        sample = is_sample_info(info) or _lesson_is_sample(lesson_id)
        state = compute_effective_workflow_state(lesson_dir)
        out.update({
            "data": str(info.get("data") or ""),
            "ora": str(info.get("ora") or ""),
            "materia": "" if sample else str(info.get("materia") or "").strip().upper(),
            "titolo": str(info.get("titolo") or ""),
            "argomenti": str(info.get("argomenti") or ""),
            "docente": "" if sample else str(info.get("docente") or ""),
            "commento_ia": "" if sample else str(info.get("commento_ia") or ""),
            "is_sample": sample,
            "state": state.value if state else info.get("fase_corrente"),
            "phases": {ph: check_phase_status(lesson_dir, ph)[0].value for ph in PHASES},
            "pending_issues": _pending_count(lesson_dir),
            "cost_usd": (compute_lesson_cost(lesson_dir) or {}).get("total_estimated_cost_usd"),
            **_info_counts(lesson_dir),
        })
    except Exception as exc:  # una lezione illeggibile non blocca l'elenco
        out["error"] = str(exc)
        from rt.services.human_error import human_error
        out["error_message"] = human_error(str(exc))
    return out


SUMMARY_SCHEMA = 3


def _persisted_fingerprint(fingerprint: str) -> str:
    """Impronta salvata nella vetrina: con la versione di RT, così dopo un aggiornamento
    i riepiloghi calcolati dal codice vecchio si ricalcolano invece di restare in elenco."""
    from rt.core.version import get_current_version
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    return f"{get_current_version(root)}|{fingerprint}"

# Cache dei riepiloghi per l'elenco: Lesson.id -> (impronta degli input, riepilogo). Il
# riepilogo costa centinaia di letture per lezione (freschezza delle fasi con gli hash dei
# file, issue, costi); l'impronta costa due query per tutto l'elenco più uno stat per file
# delle lezioni in cartella. Ogni scrittura, anche da un altro processo (worker, CLI, bot),
# cambia l'impronta: file della lezione (hash e mtime, nel DB o su disco) e chiamate LLM.
_summary_cache: Dict[int, Tuple[str, Dict[str, Any]]] = {}
_summary_lock = threading.Lock()
_lesson_locks: Dict[int, threading.Lock] = {}
_lesson_locks_guard = threading.Lock()


def _get_lesson_lock(lesson_id: int) -> threading.Lock:
    with _lesson_locks_guard:
        lock = _lesson_locks.get(lesson_id)
        if lock is None:
            lock = threading.Lock()
            _lesson_locks[lesson_id] = lock
        return lock


def _folder_fingerprint(lesson_dir: str) -> str:
    parts: List[str] = []
    for top, dirs, files in os.walk(lesson_dir):
        dirs.sort()
        for name in sorted(files):
            try:
                st = os.stat(os.path.join(top, name))
            except OSError:
                continue
            parts.append(f"{os.path.relpath(os.path.join(top, name), lesson_dir)}|{st.st_size}|{st.st_mtime_ns}")
    return "\n".join(parts)


def _input_fingerprints(ids: Dict[str, int]) -> Dict[int, str]:
    """Impronta degli input del riepilogo di ogni lezione (vedi _summary_cache)."""
    import hashlib
    from sqlalchemy import func, select
    from rt.db.models import Lesson, LessonFile, LlmCall, Setting
    from rt.db.session import read_scope
    lesson_ids = list(ids.values())
    rows: Dict[int, List[str]] = {i: [] for i in lesson_ids}
    # Un cambio ai modelli o alle istruzioni globali può rendere STALE rewrite/review
    # senza modificare alcun file della lezione. La cache deve seguirlo.
    config_parts: List[str] = []
    from rt.core.paths import config_dir as active_config_dir
    config_dir = active_config_dir()
    for top, dirs, files in os.walk(config_dir):
        dirs.sort()
        for name in sorted(files):
            if not name.endswith((".yaml", ".yml")):
                continue
            path = os.path.join(top, name)
            try:
                stat = os.stat(path)
            except OSError:
                continue
            config_parts.append(f"{os.path.relpath(path, config_dir)}|{stat.st_size}|{stat.st_mtime_ns}")
    with read_scope(_require_db()) as s:
        for key, value in s.execute(select(Setting.key, Setting.value).where(
                Setting.key.like("prompt_text:%") | Setting.key.like("prompt_override:%")).order_by(Setting.key)):
            config_parts.append(f"{key}|{value}")
        lesson_meta = {lid: (st, bool(samp)) for lid, st, samp in s.execute(
            select(Lesson.id, Lesson.storage, Lesson.is_sample).where(Lesson.id.in_(lesson_ids))).all()}
        storage = {lid: st for lid, (st, _) in lesson_meta.items()}
        for lesson_id, name, sha, mtime, size in s.execute(
                select(LessonFile.lesson_id, LessonFile.name, LessonFile.sha256, LessonFile.mtime, LessonFile.size)
                .where(LessonFile.lesson_id.in_(lesson_ids)).order_by(LessonFile.lesson_id, LessonFile.name)):
            rows[lesson_id].append(f"{name}|{sha}|{mtime}|{size}")
        for lesson_id, count, last in s.execute(
                select(LlmCall.lesson_id, func.count(LlmCall.id), func.max(LlmCall.id))
                .where(LlmCall.lesson_id.in_(lesson_ids)).group_by(LlmCall.lesson_id)):
            rows[lesson_id].append(f"llm|{count}|{last}")
    out: Dict[int, str] = {}
    for path, lesson_id in ids.items():
        if storage.get(lesson_id) != fs.STORAGE_DB:
            rows[lesson_id].append(_folder_fingerprint(path))
        body = f"{path}\n{lesson_meta.get(lesson_id)}\n" + "\n".join(config_parts + rows[lesson_id])
        out[lesson_id] = hashlib.sha256(body.encode("utf-8", "surrogateescape")).hexdigest()
    return out


def _serialize_summary(summary: Dict[str, Any]) -> Dict[str, Any]:
    copy_sum = copy.deepcopy(summary)
    if isinstance(copy_sum.get("pipeline_at"), datetime):
        copy_sum["pipeline_at"] = copy_sum["pipeline_at"].isoformat()
    return copy_sum


def _deserialize_summary(summary: Dict[str, Any]) -> Dict[str, Any]:
    copy_sum = copy.deepcopy(summary)
    if isinstance(copy_sum.get("pipeline_at"), str):
        try:
            copy_sum["pipeline_at"] = datetime.fromisoformat(copy_sum["pipeline_at"])
        except Exception:
            pass
    return copy_sum


def _working_summary(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    """Riepilogo leggero per una lezione in lavorazione senza cache precedente."""
    from rt.core.state import read_info_yaml
    from rt.db.sync import is_sample_info
    out: Dict[str, Any] = {
        "id": lesson_id, "folder_name": os.path.basename(lesson_dir), "path": lesson_dir,
        "data": "", "ora": "", "materia": "", "titolo": "", "argomenti": "", "docente": "",
        "commento_ia": "",
        "is_sample": False, "state": "in_lavorazione",
        "phases": {ph: "MISSING" for ph in PHASES}, "pending_issues": 0, "cost_usd": None, "error": None,
        "error_message": None,
        "unit_count": None, "duration_seconds": None, "recall_questions": 0, "recall_pending": 0,
        "pipeline_at": None, "media_count": 0,
    }
    try:
        info = read_info_yaml(lesson_path(lesson_dir, "info.yaml"))
        sample = is_sample_info(info) or _lesson_is_sample(lesson_id)
        out.update({
            "data": str(info.get("data") or ""),
            "ora": str(info.get("ora") or ""),
            "materia": "" if sample else str(info.get("materia") or "").strip().upper(),
            "titolo": str(info.get("titolo") or ""),
            "argomenti": str(info.get("argomenti") or ""),
            "docente": "" if sample else str(info.get("docente") or ""),
            "commento_ia": "" if sample else str(info.get("commento_ia") or ""),
            "is_sample": sample,
        })
    except Exception:
        pass
    return out


def _cached_summaries(ids: Dict[str, int], *, prune: bool = True, populate_cache: bool = True,
                      serve_running_from_cache: bool = True) -> List[Dict[str, Any]]:
    # serve_running_from_cache: solo per l'elenco; il dettaglio di una lezione resta sempre aggiornato
    # (decisioni e issue della review cambiano mentre il job è attivo).
    import time
    from rt.core.version import get_current_version
    from rt.db.repositories import normalize_lesson_path
    from rt.services.jobs import JobState
    started = time.perf_counter()
    if not ids:
        return []
    fingerprints = _input_fingerprints(ids)
    path_by_id = {lid: path for path, lid in ids.items()}

    from sqlalchemy import select
    from rt.db.models import Job, Lesson, LessonSummaryCache
    from rt.db.session import read_scope
    with read_scope(_require_db()) as s:
        active_lessons = set(s.scalars(
            select(Job.active_lesson).where(Job.state == JobState.RUNNING.value, Job.active_lesson.is_not(None))
        ).all())
        existing_ids = set(s.scalars(select(Lesson.id).where(Lesson.id.in_(list(path_by_id)))).all())

    running_ids = ({lid for path, lid in ids.items() if normalize_lesson_path(path) in active_lessons}
                   if serve_running_from_cache else set())

    results: Dict[int, Dict[str, Any]] = {}
    missing_ids: List[int] = []

    # 1. Memoria
    for path, lesson_id in ids.items():
        key = fingerprints[lesson_id]
        with _summary_lock:
            hit = _summary_cache.get(lesson_id)
        if lesson_id in running_ids:
            if hit is not None:
                cached = copy.deepcopy(hit[1])
                cached["state"] = "in_lavorazione"
                results[lesson_id] = cached
            else:
                missing_ids.append(lesson_id)
        elif hit is not None and hit[0] == key:
            results[lesson_id] = copy.deepcopy(hit[1])
        else:
            missing_ids.append(lesson_id)

    from_vetrina = 0
    recomputed = 0
    to_persist: List[Tuple[int, str, int, Dict[str, Any]]] = []
    has_stale_in_db = False
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    version_prefix = f"{get_current_version(root)}|"

    # 2. Vetrina persistente (tabella lesson_summary_cache)
    if missing_ids:
        with read_scope(_require_db()) as s:
            rows = s.execute(
                select(LessonSummaryCache.lesson_id, LessonSummaryCache.fingerprint,
                       LessonSummaryCache.schema, LessonSummaryCache.summary)
                .where(LessonSummaryCache.lesson_id.in_(missing_ids))
            ).all()
            if prune and fingerprints:
                has_stale_in_db = s.execute(
                    select(LessonSummaryCache.lesson_id)
                    .where(LessonSummaryCache.lesson_id.not_in(list(fingerprints.keys())))
                    .limit(1)
                ).first() is not None
        for lid, fp, sch, raw_summ in rows:
            if lid in running_ids:
                if sch == SUMMARY_SCHEMA and str(fp).startswith(version_prefix):
                    from_vetrina += 1
                    summ = _deserialize_summary(raw_summ)
                    summ["path"] = path_by_id[lid]
                    summ["state"] = "in_lavorazione"
                    results[lid] = summ
                continue
            if fp == _persisted_fingerprint(fingerprints[lid]) and sch == SUMMARY_SCHEMA:
                from_vetrina += 1
                summ = _deserialize_summary(raw_summ)
                summ["path"] = path_by_id[lid]
                results[lid] = copy.deepcopy(summ)
                if populate_cache:
                    with _summary_lock:
                        _summary_cache[lid] = (fingerprints[lid], copy.deepcopy(summ))

    # 3. Ricalcolo (saltato per le lezioni in lavorazione: non bloccare la GET durante il job)
    for lid in running_ids:
        if lid not in results:
            results[lid] = _working_summary(lid, path_by_id[lid])

    remaining = [lid for lid in missing_ids if lid not in results]
    for lid in remaining:
        lock = _get_lesson_lock(lid)
        with lock:
            with _summary_lock:
                hit = _summary_cache.get(lid)
            if hit is not None and hit[0] == fingerprints[lid]:
                results[lid] = copy.deepcopy(hit[1])
                continue
            summary = lesson_summary(lid, path_by_id[lid])
            recomputed += 1
            if summary["error"] is None and lid in existing_ids and populate_cache:
                to_persist.append((lid, _persisted_fingerprint(fingerprints[lid]), SUMMARY_SCHEMA, _serialize_summary(summary)))
                with _summary_lock:
                    _summary_cache[lid] = (fingerprints[lid], copy.deepcopy(summary))
            results[lid] = summary

    # Pulizia memoria (stale)
    stale_memory = set()
    if prune:
        with _summary_lock:
            stale_memory = set(_summary_cache) - set(fingerprints)
            for stale in stale_memory:
                del _summary_cache[stale]

    # Scrittura persistente e pulizia tabella in un'unica transazione
    if to_persist or (prune and (stale_memory or has_stale_in_db)):
        from sqlalchemy import delete
        from rt.db.models import LessonSummaryCache
        from rt.db.session import session_scope
        with session_scope(_require_db()) as session:
            # Una lezione può essere eliminata mentre l'elenco si ricalcola: la sua riga violerebbe la FK.
            alive = set(session.scalars(select(Lesson.id).where(Lesson.id.in_([row[0] for row in to_persist]))))
            for lid, fp, sch, summ in to_persist:
                if lid not in alive:
                    continue
                session.merge(LessonSummaryCache(lesson_id=lid, fingerprint=fp, schema=sch, summary=summ))
            if prune:
                if fingerprints:
                    session.execute(delete(LessonSummaryCache).where(LessonSummaryCache.lesson_id.not_in(list(fingerprints.keys()))))
                else:
                    session.execute(delete(LessonSummaryCache))

    items = [results[lid] for lid in ids.values()]
    if recomputed or from_vetrina:
        print(f"📋 Elenco lezioni: {len(items)} lezioni, {from_vetrina} dalla vetrina, {recomputed} ricalcolate, "
              f"{(time.perf_counter() - started) * 1000:.0f} ms", flush=True)
    return items


def clear_summary_cache() -> None:
    with _summary_lock:
        _summary_cache.clear()
    from rt.db.engine import get_database
    db = get_database()
    if db is not None:
        from sqlalchemy import delete
        from rt.db.models import LessonSummaryCache
        from rt.db.session import session_scope
        with session_scope(db) as session:
            session.execute(delete(LessonSummaryCache))


def forget_summary(lesson_id: int) -> None:
    """Toglie dalla cache il riepilogo di una sola lezione (le altre restano valide)."""
    with _summary_lock:
        _summary_cache.pop(lesson_id, None)
    from rt.db.engine import get_database
    db = get_database()
    if db is not None:
        from sqlalchemy import delete
        from rt.db.models import LessonSummaryCache
        from rt.db.session import session_scope
        with session_scope(db) as session:
            session.execute(delete(LessonSummaryCache).where(LessonSummaryCache.lesson_id == lesson_id))


def list_lessons(materia: Optional[str] = None, state: Optional[str] = None,
                 text: Optional[str] = None) -> List[Dict[str, Any]]:
    with fs.read_snapshot():  # centinaia di letture per lezione, una query ciascuna senza
        ids = indexed_lesson_ids()
        items = _cached_summaries(ids)
        from rt.services.study_progress_service import summaries
        progress = summaries({lid: path for path, lid in ids.items()})
        for item in items:
            item.update(progress[item["id"]])
    if materia:
        items = [i for i in items if not i.get("is_sample") and i["materia"] == materia.strip().upper()]
    if state:
        items = [i for i in items if i["state"] == state]
    if text:
        needle = text.casefold()
        def _search_fields(item: Dict[str, Any]):
            if item.get("is_sample"):
                return (item["folder_name"], item["titolo"], item["argomenti"], "Esempio")
            return (item["folder_name"], item["titolo"], item["argomenti"], item["materia"], item["docente"])
        items = [i for i in items if any(needle in str(val).casefold() for val in _search_fields(i))]
    items.sort(key=lambda i: (i["data"], i["ora"], i["folder_name"]), reverse=True)
    return items


@fs.read_snapshot()
def phase_report(lesson_dir: str, *, include_validation: bool = True) -> Dict[str, Any]:
    """Freschezza di ogni fase (come 'rt status') e report di validazione di outline e draft
    (come 'rt validate-outline' e 'rt validate-draft')."""
    from rt.core.idempotency import check_phase_status
    from rt.core.segments import load_segments_json
    from rt.pipeline.outline import get_outline_path, load_outline
    from rt.pipeline.rewrite import get_draft_path, load_draft
    from rt.pipeline.validator import validate_draft, validate_outline

    from rt.services.review_service import build_warnings

    from rt.core.manifest import load_manifest
    manifest = load_manifest(lesson_dir)
    records = (getattr(manifest, "phase_records", None) or {}) if manifest else {}
    phases = []
    for ph in PHASES:
        status, reason = check_phase_status(lesson_dir, ph)
        item = {"phase": ph, "status": status.value, "reason": reason, "warnings": [],
                "manual_validation": (records.get(ph) or {}).get("manual_validation")}
        if ph == "build":
            try:
                item["warnings"] = build_warnings(lesson_dir)
            except Exception as exc:
                item["warnings"] = [{"code": "check_failed", "count": None,
                                     "message": f"Controlli della revisione non riusciti: {exc}."}]
        phases.append(item)
    report: Dict[str, Any] = {"phases": phases, "outline_validation": None, "draft_validation": None}
    if not include_validation:
        return report
    seg_path = lesson_path(lesson_dir, "segments.json")
    try:
        if fs.isfile(get_outline_path(lesson_dir)) and fs.isfile(seg_path):
            outline, segments = load_outline(lesson_dir), load_segments_json(seg_path)
            report["outline_validation"] = validate_outline(outline, segments)
            if fs.isfile(get_draft_path(lesson_dir)):
                report["draft_validation"] = validate_draft(load_draft(lesson_dir), outline, segments)
    except Exception as exc:
        report["validation_error"] = str(exc)
    from rt.services.unit_states import unit_states
    report["unit_states"] = unit_states(lesson_dir)
    return report


@fs.read_snapshot()
def lesson_detail(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    from rt.core.manifest import load_manifest
    from rt.db.engine import get_database
    from rt.pipeline.cost import compute_lesson_cost
    from rt.services.outline_service import is_outline_approved
    db = get_database()
    if db is not None:
        out = _cached_summaries({lesson_dir: lesson_id}, prune=False, populate_cache=False,
                                serve_running_from_cache=False)[0]
    else:
        out = lesson_summary(lesson_id, lesson_dir)
    from rt.services.study_progress_service import summaries
    out.update(summaries({lesson_id: lesson_dir})[lesson_id])
    manifest = load_manifest(lesson_dir)
    out["phase_report"] = phase_report(lesson_dir, include_validation=False)["phases"]
    review_record = (manifest.phase_records or {}).get("review") if manifest else None
    out["review_progress"] = None
    if review_record is not None:
        from rt.pipeline.review_units import review_completed_once
        from rt.pipeline.rewrite import load_draft
        try:
            draft = load_draft(lesson_dir)
        except (FileNotFoundError, ValueError):
            draft = None
        out["review_progress"] = {
            "reviewed": len(review_record.get("completed_items") or []),
            "total": len(draft.units) if draft else 0,
            "completed_once": review_completed_once(lesson_dir),
        }
    out["segment_count"] = manifest.segment_count if manifest else 0
    out["outline_approved"] = is_outline_approved(lesson_dir)
    out["has_audio"] = lesson_audio_file(lesson_dir) is not None
    out["cost"] = compute_lesson_cost(lesson_dir)
    out["actions"] = lesson_actions(lesson_dir)
    from rt.services.lesson_notices import active_lesson_notices
    out["notices"] = active_lesson_notices(lesson_dir)
    if out.get("error") and not out.get("error_message"):
        from rt.services.human_error import human_error
        out["error_message"] = human_error(out["error"])
    return out


def lesson_actions(lesson_dir: str) -> Dict[str, Dict[str, Any]]:
    """Azioni di studio e download della vista lezione: se sono disponibili e, se no, cosa
    manca. Recall, immagini e download richiedono solo la bozza pronta (prepare, outline e
    rewrite VALID), non il documento finale; il download usa il documento finale se è
    aggiornato, altrimenti l'anteprima."""
    from rt.core.idempotency import PhaseStatus, check_phase_status
    from rt.storage.export import ExportError, export_mode
    status, _reason = check_phase_status(lesson_dir, "rewrite")
    ready = status == PhaseStatus.VALID
    if ready:
        missing = None
    elif status == PhaseStatus.PARTIAL:
        missing = "La rielaborazione non è completa: servono tutte le unità della bozza."
    elif status == PhaseStatus.MISSING:
        missing = "Serve prima la rielaborazione della lezione (fase Rielaborazione)."
    else:
        missing = "La bozza non è aggiornata: rifai la rielaborazione."
    try:
        mode = export_mode(lesson_dir)
    except ExportError:
        mode = "none"
    download = {
        "available": mode != "none",
        "reason": None if mode != "none" else missing,
        "preview": mode == "preview",
    }
    return {
        "recall": {"available": ready, "reason": missing, "preview": False},
        "images": {"available": ready, "reason": missing, "preview": False},
        "export_markdown": dict(download),
        "export_zip": dict(download),
    }


# ---------------------------------------------------------------- documento

def strip_yaml_frontmatter(content: str) -> str:
    """Rimuove un eventuale blocco di frontmatter YAML in testa alla stringa
    (es. '---\n...\n---\n') per evitare che appaia come testo corrotto nel widget
    MarkdownViewer, preservando intatto il resto del Markdown."""
    if not content or not content.startswith("---"):
        return content
    pattern = r"^---\r?\n.*?\r?\n---\r?\n?"
    return re.sub(pattern, "", content, count=1, flags=re.DOTALL).lstrip("\r\n")


def _document_is_final(lesson_dir: str) -> bool:
    """True se il documento finale esiste ed è aggiornato (build VALID e nessun aggiornamento pendente)."""
    from rt.core.idempotency import PhaseStatus, check_phase_status
    from rt.services.documents_service import documents_pending
    return (fs.isfile(lesson_path(lesson_dir, "rielaborato.md"))
            and check_phase_status(lesson_dir, "build")[0] == PhaseStatus.VALID
            and not documents_pending(lesson_dir))


def _read_rielaborato(lesson_dir: str) -> Optional[str]:
    try:
        with fs.open(lesson_path(lesson_dir, "rielaborato.md"), "r", encoding="utf-8") as f:
            return strip_yaml_frontmatter(f.read())
    except OSError:
        return None


NO_PREVIEW_MARKDOWN = (
    "Questa lezione non è ancora pronta. Avvia l'elaborazione o riprova se si è interrotta."
)
TRANSCRIPTION_READY_MARKDOWN = "Trascrizione pronta."


def load_markdown_preview(lesson_dir: str) -> str:
    """Il documento da mostrare, senza frontmatter YAML:
    1. il documento finale, se esiste ed è aggiornato (build VALID);
    2. altrimenti, con la bozza pronta (rewrite VALID), l'anteprima: lo stesso Markdown che
       il build scriverebbe ora (bozza, decisioni della revisione, immagini posizionate);
    3. altrimenti la bozza parziale (checkpoint della rielaborazione);
    4. in assenza di una bozza leggibile, il documento finale superato o un placeholder."""
    from rt.core.idempotency import PhaseStatus, check_phase_status
    if _document_is_final(lesson_dir):
        final = _read_rielaborato(lesson_dir)
        if final is not None:
            return final
    if check_phase_status(lesson_dir, "rewrite")[0] == PhaseStatus.VALID:
        try:
            from rt.pipeline.build import render_lesson_documents
            return strip_yaml_frontmatter(render_lesson_documents(lesson_dir)["rielaborato"])
        except Exception:
            pass
    try:
        # bozza non ancora valida (es. rewrite parziale): anteprima di quello che c'è
        from rt.pipeline.build import render_lesson_documents
        return strip_yaml_frontmatter(render_lesson_documents(lesson_dir)["rielaborato"])
    except Exception:
        final = _read_rielaborato(lesson_dir)
        if final is not None:
            return final
        if (check_phase_status(lesson_dir, "prepare")[0] == PhaseStatus.VALID
                and check_phase_status(lesson_dir, "outline")[0] == PhaseStatus.MISSING):
            return TRANSCRIPTION_READY_MARKDOWN
        return NO_PREVIEW_MARKDOWN


def unit_section_images(lesson_dir: str):
    """Immagini posizionate nelle sottounità, nello stesso ordine del documento/PDF."""
    from rt.pipeline.image_placement import images_for_document
    from rt.pipeline.outline import load_outline
    try:
        outline = load_outline(lesson_dir)
    except FileNotFoundError:
        return {}
    return images_for_document(lesson_dir, outline).by_unit


def document_sections(lesson_dir: str) -> List[Dict[str, Any]]:
    """Timecode strutturati: per ogni unità del draft (un blocco del documento) i secondi di
    inizio e fine presi da segments.json, non ricavati dal testo."""
    from rt.core.idempotency import _get_segments_data
    from rt.pipeline.ledger import load_resolved_draft
    try:
        draft = load_resolved_draft(lesson_dir)
        segments = _get_segments_data(lesson_path(lesson_dir, "segments.json"))
    except Exception:
        return []
    from rt.pipeline.document_edits import load_document_edits, unit_start_segment, unit_title
    edits = load_document_edits(lesson_dir)
    from rt.services.unit_relevance import list_units
    relevance = {row["unit_id"]: row["effective"] for row in list_units(lesson_dir)["units"]}
    seg_list = segments.segments if segments else []
    positions = {s.id: idx for idx, s in enumerate(seg_list)}
    by_id = {s.id: s for s in seg_list}
    section_images = unit_section_images(lesson_dir)
    concepts = _unit_key_concepts(lesson_dir)
    out = []
    for unit in draft.units:
        # un timecode spostato nell'anteprima vale anche per il player (RT4-FA3)
        start_id = unit_start_segment(edits, unit.unit_id, unit.start_segment_id)
        start, end = by_id.get(start_id), by_id.get(unit.end_segment_id)
        speech_segments = None
        s_idx = positions.get(start_id)
        e_idx = positions.get(unit.end_segment_id)
        if s_idx is not None and e_idx is not None and s_idx <= e_idx:
            speech_segments = [
                [round(s.start_seconds, 2), round(s.end_seconds, 2)]
                for s in seg_list[s_idx:e_idx + 1]
            ]
        out.append({
            "unit_id": unit.unit_id,
            "immagini_sezione": [os.path.basename(img["filename"]) for img in section_images.get(unit.unit_id, [])],
            "title": unit_title(edits, unit.unit_id, unit.title),
            "start_segment_id": start_id,
            "end_segment_id": unit.end_segment_id,
            "start_seconds": start.start_seconds if start else None,
            "end_seconds": end.end_seconds if end else None,
            "start_formatted": start.start_formatted if start else None,
            "relevance": relevance.get(unit.unit_id) if relevance.get(unit.unit_id) in ("organizational", "no_content") else None,
            "speech_segments": speech_segments,
            "key_concepts": concepts.get(unit.unit_id, []),
        })
    return out


def _unit_key_concepts(lesson_dir: str) -> Dict[str, List[str]]:
    """Keywords (key_concepts) della scaletta per unità; vuoto se la scaletta manca."""
    from rt.pipeline.outline import load_outline
    try:
        outline = load_outline(lesson_dir)
    except Exception:
        return {}
    return {u.id: [k.strip() for k in u.key_concepts if k and k.strip()]
            for m in outline.macro_sections for u in m.units}


@fs.read_snapshot()
def lesson_document(lesson_dir: str) -> Dict[str, Any]:
    from rt.core.markdown_render import markdown_parser, table_source
    markdown = load_markdown_preview(lesson_dir)
    final = _document_is_final(lesson_dir)
    sections = document_sections(lesson_dir)
    md = markdown_parser(tables=True)  # HTML grezzo escapato, formule intatte
    from rt.services.enrichment_service import strip_generated
    tokens = md.parse(table_source(strip_generated(markdown)))
    _mark_unit_blocks(tokens, sections)
    html = md.renderer.render(tokens, md.options, {})
    return {"final": final, "pending": markdown in (NO_PREVIEW_MARKDOWN, TRANSCRIPTION_READY_MARKDOWN), "markdown": markdown,
            "html": html, "sections": sections}


def _mark_unit_blocks(tokens: list, sections: List[Dict[str, Any]]) -> None:
    """Marca nell'HTML l'intestazione di ogni unità ('### <id> <titolo>', come la scrive
    build) con data-unit-id, e la riga del timecode che la segue con data-unit-timecode:
    la SPA ci aggancia i timecode strutturati di 'sections' senza cercarli nel testo."""
    by_id = {s["unit_id"]: s for s in sections}
    for i, token in enumerate(tokens):
        if token.type != "heading_open" or token.tag not in ("h2", "h3") or i + 1 >= len(tokens):
            continue
        unit_id = tokens[i + 1].content.split(" ", 1)[0].rstrip(".")
        section = by_id.get(unit_id)
        if section is None:
            continue
        token.attrSet("data-unit-id", unit_id)
        token.attrSet("id", f"unit-{unit_id}")
        nxt = i + 3
        if (nxt + 1 < len(tokens) and tokens[nxt].type == "paragraph_open"
                and section.get("start_formatted")
                and tokens[nxt + 1].content.strip() == section["start_formatted"]):
            tokens[nxt].attrSet("data-unit-timecode", unit_id)


# ---------------------------------------------------------------- audio

def lesson_audio_file(lesson_dir: str) -> Optional[str]:
    """Audio della lezione, solo se è un file audio dentro la cartella della lezione."""
    from rt.core.audio_clip import resolve_audio_path
    from rt.core.state import read_info_yaml
    root = os.path.realpath(lesson_dir)
    candidates = []
    try:
        candidates.append(resolve_audio_path(lesson_dir))
    except Exception:
        pass
    try:
        raw = read_info_yaml(lesson_path(lesson_dir, "info.yaml")).get("file_audio")
        if raw:
            candidates.append(os.path.join(lesson_dir, str(raw)))
            candidates.append(os.path.join(lesson_dir, os.path.basename(str(raw))))
    except Exception:
        pass
    if fs.is_db_lesson(lesson_dir):
        # lezione nel database: l'audio è un media registrato della lezione
        for cand in candidates:
            if cand and os.path.splitext(cand)[1].lower() in AUDIO_SUFFIXES:
                if os.path.dirname(cand) == fs.media_dir() and os.path.isfile(cand):
                    return cand
                inside = os.path.commonpath([os.path.abspath(lesson_dir), os.path.abspath(cand)]) == os.path.abspath(lesson_dir)
                # Le fonti stanno in sources/<id>/: si tiene il percorso dentro la lezione.
                rel = os.path.relpath(cand, lesson_dir) if inside else os.path.basename(cand)
                real = fs.real_path(os.path.join(lesson_dir, rel))
                if real:
                    return real
        return None
    for cand in candidates:
        if not cand:
            continue
        real = os.path.realpath(cand)
        if (fs.isfile(real) and os.path.commonpath([root, real]) == root
                and os.path.splitext(real)[1].lower() in AUDIO_SUFFIXES):
            return real
    return None


# ---------------------------------------------------------------- costi

def costs_summary() -> Dict[str, Any]:
    """Riepilogo dei costi di tutte le lezioni note (stessi numeri di 'rt cost')."""
    from rt.pipeline.cost import compute_lesson_cost
    ids = indexed_lesson_ids()
    lessons, by_job, total, requests = [], {}, 0.0, 0
    for path, lesson_id in ids.items():
        data = compute_lesson_cost(path)
        if not data:
            continue
        cost = float(data.get("total_estimated_cost_usd") or 0.0)
        total += cost
        calls = int(data.get("total_calls") or 0)
        requests += calls
        lessons.append({"id": lesson_id, "folder_name": os.path.basename(path), "cost_usd": cost,
                        "calls": calls, "has_unknown_cost": bool(data.get("has_unknown_cost"))})
        for job, info in (data.get("by_job") or {}).items():
            agg = by_job.setdefault(job, {"cost_usd": 0.0, "calls": 0})
            agg["cost_usd"] += float(info.get("total_cost") or 0.0)
            agg["calls"] += int(info.get("total_calls") or 0)
    lessons.sort(key=lambda x: x["cost_usd"], reverse=True)
    return {"total_cost_usd": round(total, 6), "total_calls": requests, "by_job": by_job, "lessons": lessons}
