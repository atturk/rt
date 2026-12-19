"""
rt.services.debug_bundle
Raccolta e mascheramento dei log di debug per una singola lezione o per l'intera
istanza RT (endpoint "Copia log" e "Copia registri", più collect_diagnostic_text).
"""
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
import getpass
import io
import ipaddress
import json
import os
import platform
import re
from typing import Any, Callable, Dict, List, Optional, Tuple
import zipfile

from rt.core import paths
from rt.core.lesson_paths import lesson_path
from rt.storage import fs

LESSON_LIMIT = 2 * 1024 * 1024  # 2 MiB UTF-8
LOGS_LIMIT = 1024 * 1024        # 1 MiB UTF-8
SAVE_LOGS_LIMIT = 5 * 1024 * 1024  # 5 MiB UTF-8 per il salvataggio su file
FEEDBACK_ZIP_LIMIT = 9 * 1024 * 1024  # 9 MiB zip compresso (limite gratuito Tally 10 MB)
FEEDBACK_MIN_MAX_BYTES = 256 * 1024   # 256 KiB minimo nel taglio progressivo
MAX_READ_BYTES = 20 * 1024 * 1024
DEFAULT_TAIL_LINES = 200
MIN_KEPT_LINES = 50
LLM_TRUNCATE_CHARS = 1500
SUMMARY_LINE_CHARS = 300
MAX_SUMMARY_SLOW = 8
MAX_SUMMARY_ERRORS = 30
MAX_SUMMARY_WARNINGS = 20
REDUCED_NOTICE = (
    "(Testo ridotto per stare negli appunti: "
    "le risposte complete sono in llm_debug.log nella cartella della lezione.)"
)
PREPARE_TIMING_NOTE = (
    "(prepare_timing.json è scritto alla prima elaborazione: "
    "se le fonti sono cambiate dopo, può citare file vecchi)"
)
POLLING_PATHS = frozenset({
    "/api/v1/components",
    "/api/v1/jobs",
    "/api/v1/workers",
    "/api/v1/events",
    "/api/v1/system/update",
    "/api/v1/preferences",
    "/api/v1/settings",
})

_RE_TELEGRAM = re.compile(r"\b\d{6,12}:[A-Za-z0-9_-]{30,}\b")
_RE_QUERY_PARAM = re.compile(
    r"(?i)\b(api[_-]?key|key|token|access_token|secret|password|code)=([^&\s\"']{6,})"
)
_RE_JSON_FIELD = re.compile(
    r'(?i)"(api[_-]?key|authorization|token|secret|password)"\s*:\s*"[^"]{6,}"'
)
_RE_HEADER = re.compile(
    r"(?i)(x-api-key|x-goog-api-key|authorization)\s*:\s*(?:Bearer\s+|Basic\s+|Token\s+)?\S+"
)
_RE_EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_RE_IPV4 = re.compile(
    r"(?<![A-Za-z0-9_.])"
    r"((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})"
    r"(?!(?:\.\d|[A-Za-z0-9_]))"
)

_RE_LOG_TIMESTAMP = re.compile(
    r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:[.,]\d+)?"
)
_RE_WORKER_JOB_START = re.compile(r"▶ job ([A-Za-z0-9_-]+)")
_RE_PROGRESS_BAR = re.compile(r"^\s*\|[■\s\ufffd]*\|\s*\d+% of ")
_RE_CLIENT_PORT = re.compile(r"(?<!://)\b(\d{1,3}(?:\.\d{1,3}){3}):\d+\b")
_RE_ACCESS_POLL = re.compile(r'"GET\s+([^\s"?]+)(?:\?[^\s"]*)?\s+HTTP/[\d.]+"\s+(\d{3})\b')
_RE_SLOW_REQUEST = re.compile(r"WARNING:\s+Richiesta lenta\s+([A-Z]+)\s+(\S+?):\s+(\d+(?:\.\d+)?)\s*ms")
_RE_NUMERIC_SEGMENT = re.compile(r"/\d+(?=/|$)")
_RE_ERROR_LINE = re.compile(r"(?i)(?:\b(?:ERROR|CRITICAL)\b|🔴|❌|Exception|non riuscit|fallit|interrott)")
_RE_WARNING_LINE = re.compile(r"(?:WARNING|🟡|⚠️)")
_RE_COMP_START = re.compile(r"\[componenti\]\s+Download\s+(.+?)\s+avviato\b")
_RE_COMP_END = re.compile(r"\[componenti\]\s+Download\s+(.+?)\s+(?:completato|interrotto)\b")
_RE_LOG_LEVEL_START = re.compile(r"^(?:INFO|WARNING|ERROR|CRITICAL|DEBUG):|^(?:\[componenti\]|▶|■)")


def mask_secrets(text: str) -> str:
    """Maschera credenziali, chiavi API, token Telegram, query parameter e header."""
    if not text:
        return text
    sanitized = text
    try:
        from rt.llm.credentials import GLOBAL_CREDENTIALS
        sanitized = GLOBAL_CREDENTIALS.sanitize_secrets(sanitized)
    except Exception:
        pass
    sanitized = _RE_TELEGRAM.sub("[REDACTED_TELEGRAM]", sanitized)
    sanitized = _RE_QUERY_PARAM.sub(r"\1=[REDACTED]", sanitized)
    sanitized = _RE_JSON_FIELD.sub(r'"\1": "[REDACTED]"', sanitized)
    sanitized = _RE_HEADER.sub(r"\1: [REDACTED]", sanitized)
    return sanitized


def _home_variants() -> List[str]:
    candidates: List[str] = []
    for raw in (os.path.expanduser("~"), os.environ.get("HOME"), os.environ.get("USERPROFILE")):
        if not raw or raw == "~":
            continue
        forms = [raw]
        if os.path.isabs(raw):
            forms.append(os.path.realpath(raw))
        for candidate in forms:
            cleaned = candidate.rstrip("/\\")
            if len(cleaned) < 3:
                continue
            candidates.append(cleaned)
            if "\\" in cleaned:
                candidates.append(cleaned.replace("\\", "/"))
                candidates.append(cleaned.replace("\\", "\\\\"))
            elif "/" in cleaned and len(cleaned) > 2 and cleaned[1] == ":":
                candidates.append(cleaned.replace("/", "\\"))
                candidates.append(cleaned.replace("/", "\\\\"))
    return sorted(set(candidates), key=len, reverse=True)


def _collect_db_anonymization_map() -> Dict[str, str]:
    mapping: Dict[str, str] = {}
    try:
        from sqlalchemy import select
        from rt.db.engine import get_database
        from rt.db.models import (
            CalendarOverride,
            CalendarTemplateEntry,
            Lesson,
            Subject,
            SubjectTeacher,
        )
        from rt.db.session import read_scope

        db = get_database()
        if db is None:
            return {}

        lessons: List[Tuple[int, str, str]] = []
        subjects_set: set[str] = set()
        teachers_set: set[str] = set()

        with read_scope(db) as session:
            for lid, titolo, folder_name, materia, docente in session.execute(
                select(Lesson.id, Lesson.titolo, Lesson.folder_name, Lesson.materia, Lesson.docente)
            ).all():
                lessons.append((int(lid), (titolo or "").strip(), (folder_name or "").strip()))
                if materia and materia.strip():
                    subjects_set.add(materia.strip())
                if docente and docente.strip():
                    teachers_set.add(docente.strip())

            for (nome,) in session.execute(select(Subject.nome)).all():
                if nome and nome.strip():
                    subjects_set.add(nome.strip())

            for materia, nome in session.execute(select(SubjectTeacher.materia, SubjectTeacher.nome)).all():
                if materia and materia.strip():
                    subjects_set.add(materia.strip())
                if nome and nome.strip():
                    teachers_set.add(nome.strip())

            for materia, docente in session.execute(
                select(CalendarTemplateEntry.materia, CalendarTemplateEntry.docente)
            ).all():
                if materia and materia.strip():
                    subjects_set.add(materia.strip())
                if docente and docente.strip():
                    teachers_set.add(docente.strip())

            for materia, docente in session.execute(
                select(CalendarOverride.materia, CalendarOverride.docente)
            ).all():
                if materia and materia.strip():
                    subjects_set.add(materia.strip())
                if docente and docente.strip():
                    teachers_set.add(docente.strip())

        for idx, nome in enumerate(sorted(s for s in teachers_set if len(s) >= 4), start=1):
            mapping[nome] = f"docente-{idx}"
        for idx, nome in enumerate(sorted(s for s in subjects_set if len(s) >= 4), start=1):
            mapping[nome] = f"materia-{idx}"
        for lid, titolo, folder_name in lessons:
            placeholder = f"lezione-{lid}"
            if len(titolo) >= 4:
                mapping[titolo] = placeholder
            if len(folder_name) >= 4:
                mapping[folder_name] = placeholder
    except Exception:
        return {}
    return mapping


def _replace_non_loopback_ip(match: re.Match[str]) -> str:
    ip_str = match.group(1)
    try:
        if ipaddress.IPv4Address(ip_str).is_loopback:
            return ip_str
    except ValueError:
        return ip_str
    return "[ip]"


def _build_anonymizer() -> Callable[[str], str]:
    home_variants = _home_variants()
    home_re = (
        re.compile("(?:" + "|".join(re.escape(h) for h in home_variants) + r")(?![A-Za-z0-9_.-])")
        if home_variants
        else None
    )

    db_map = _collect_db_anonymization_map()
    if db_map:
        ordered_keys = sorted(db_map.keys(), key=len, reverse=True)
        db_re = re.compile("|".join(re.escape(k) for k in ordered_keys))
    else:
        db_re = None

    try:
        username = (getpass.getuser() or "").strip()
    except Exception:
        username = ""
    user_re = (
        re.compile(rf"(?<!\w){re.escape(username)}(?!\w)")
        if len(username) >= 3
        else None
    )

    try:
        node = (platform.node() or "").strip()
    except Exception:
        node = ""
    full_node = node if len(node) >= 3 and node.lower() not in ("localhost", "127.0.0.1") else ""
    short_node = node.split(".", 1)[0].strip() if "." in node else ""
    if len(short_node) < 3 or short_node.lower() in ("localhost", "127.0.0.1"):
        short_node = ""
    full_node_re = re.compile(rf"(?<!\w){re.escape(full_node)}(?!\w)") if full_node else None
    short_node_re = (
        re.compile(rf"(?<!\w){re.escape(short_node)}(?!\w)")
        if short_node and short_node != full_node
        else None
    )

    def _apply(text: str) -> str:
        if not text:
            return text
        try:
            out = text
            if home_re is not None:
                out = home_re.sub("~", out)
            if db_re is not None:
                out = db_re.sub(lambda m: db_map[m.group(0)], out)
            if full_node_re is not None and "." in full_node:
                out = full_node_re.sub("computer", out)
            if user_re is not None:
                out = user_re.sub("utente", out)
            if full_node_re is not None and "." not in full_node:
                out = full_node_re.sub("computer", out)
            if short_node_re is not None:
                out = short_node_re.sub("computer", out)
            out = _RE_EMAIL.sub("[email]", out)
            out = _RE_IPV4.sub(_replace_non_loopback_ip, out)
            return out
        except Exception:
            return text

    return _apply


def anonymize_text(text: str) -> str:
    """Anonimizza un testo già mascherato rimuovendo percorsi, nomi utente/host, lezioni, email e IP."""
    if not text:
        return text
    try:
        return _build_anonymizer()(text)
    except Exception:
        return text


def _local_timezone_label(local_now: datetime) -> str:
    offset = local_now.utcoffset()
    if offset is not None:
        total_mins = int(offset.total_seconds()) // 60
        sign = "+" if total_mins >= 0 else "-"
        hh, mm = divmod(abs(total_mins), 60)
        offset_str = f"UTC{sign}{hh:02d}:{mm:02d}"
    else:
        offset_str = "UTC"
    tz_name = getattr(local_now.tzinfo, "key", None) or local_now.tzname()
    if tz_name and tz_name != offset_str:
        return f"{tz_name} ({offset_str})"
    return offset_str


def _abbreviate_home(path_str: str) -> str:
    """Sostituisce il prefisso della home utente con '~' nei percorsi di sistema."""
    if not path_str:
        return path_str
    raw_home = os.path.expanduser("~")
    real_home = os.path.realpath(raw_home)
    real_path = os.path.realpath(path_str)
    for base_path, base_home in ((path_str, raw_home), (real_path, real_home)):
        if not base_home:
            continue
        if base_path == base_home:
            return "~"
        if base_path.startswith(base_home + os.sep):
            return "~" + base_path[len(base_home):]
    return path_str


def rt_header() -> List[str]:
    """Intestazione comune con versione di RT, sistema operativo, cartella dati, data e fuso locale."""
    try:
        from rt.core.version import get_current_version
        version = get_current_version(paths.project_root())
    except Exception:
        version = "?"
    data_dir = paths.data_dir()
    local_now = datetime.now().astimezone()
    return [
        f"RT {version} · {platform.system()} {platform.release()} ({platform.machine()})",
        f"Cartella dati: {data_dir}",
        f"Generato: {local_now.isoformat(timespec='seconds')}",
        f"Fuso orario: {_local_timezone_label(local_now)}",
    ]


def system_info_lines() -> List[str]:
    """Intestazione estesa con canale, componenti, STT, connessioni (senza chiavi) e fasi."""
    from pathlib import Path

    root = paths.project_root()
    try:
        from rt.core.version import get_current_version, get_update_channel
        version = get_current_version(root)
        channel = get_update_channel()
    except Exception:
        version, channel = "?", "?"

    local_now = datetime.now().astimezone()
    lines: List[str] = [
        f"RT {version} (canale {channel}) · {platform.system()} {platform.release()} ({platform.machine()})",
        f"Cartella dati: {_abbreviate_home(paths.data_dir())}",
        f"Generato: {local_now.isoformat(timespec='seconds')}",
        f"Fuso orario: {_local_timezone_label(local_now)}",
    ]

    lines.append("Componenti:")
    try:
        from rt.core import components
        for comp in components.list_components():
            cid = comp.get("id") or "?"
            name = comp.get("name") or cid
            state = comp.get("state") or "?"
            in_use = comp.get("in_use")
            detail = f" ({in_use})" if in_use else ""
            err = f" — {comp['error']}" if state == "error" and comp.get("error") else ""
            lines.append(f"  - {name} [{cid}]: {state}{detail}{err}")
    except Exception as exc:
        lines.append(f"  - (non disponibile: {type(exc).__name__})")

    lines.append("Motore di trascrizione:")
    try:
        from rt.core.config import load_config
        from rt.services.settings_service import transcription_engines
        cfg = load_config()
        stt_cfg = cfg.transcription
        engines = transcription_engines(stt_cfg)
        configured = "custom" if getattr(stt_cfg, "engine", "local") == "custom" else "local"
        eff = engines.get("effective_engine") or "-"
        model_info = f", modello={stt_cfg.model}" if configured == "custom" and getattr(stt_cfg, "model", "") else ""
        lines.append(
            f"  - configurato={configured}, effettivo={eff}{model_info}"
            f" (macparakeet={engines.get('macparakeet_installed')}, parakeet={engines.get('parakeet_model_ready')})"
        )
    except Exception as exc:
        lines.append(f"  - (non disponibile: {type(exc).__name__})")

    lines.append("Connessioni configurate:")
    connections: List[Dict[str, Any]] = []
    try:
        from rt.services.connections_service import list_connections
        connections = list_connections(Path(root))
        if not connections:
            lines.append("  - nessuna connessione configurata")
        for conn in connections:
            provider = conn.get("provider") or "?"
            models = conn.get("models") or []
            models_str = ", ".join(str(m) for m in models) if models else "(nessun modello)"
            lines.append(f"  - provider={provider} · modelli: {models_str}")
    except Exception as exc:
        lines.append(f"  - (non disponibile: {type(exc).__name__})")

    lines.append("Fasi configurate:")
    try:
        from rt.services.connections_service import PHASES, phase_selection
        conn_by_name = {c.get("name"): c for c in connections if c.get("name")}
        for job, label in PHASES:
            conn_name, model = phase_selection(Path(root), job, connections)
            provider = (conn_by_name.get(conn_name) or {}).get("provider") if conn_name else None
            route_desc = f"{provider or '-'} / {model or '-'}"
            lines.append(f"  - {label} ({job}): {route_desc}")
    except Exception as exc:
        lines.append(f"  - (non disponibile: {type(exc).__name__})")

    return lines


def _utf8_bytes(text: str) -> int:
    return len(text.encode("utf-8"))


def _read_tail_lines(path: str, max_bytes: int = MAX_READ_BYTES) -> List[str]:
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            offset = max(0, size - max_bytes)
            if offset > 0:
                f.seek(offset)
                f.readline()  # scarta la prima riga parziale ed eventuali byte UTF-8 spezzati
            raw = f.read()
        return raw.decode("utf-8", errors="replace").splitlines()
    except OSError:
        return []


def _read_lesson_text(lesson_dir: str, filename: str) -> Optional[str]:
    if not fs.is_db_path(lesson_dir) and not fs.isdir(lesson_dir):
        return None
    target = lesson_path(lesson_dir, filename)
    if not fs.isfile(target):
        return None
    try:
        with fs.open(target, "r", encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return None


def _format_dt(dt: Optional[datetime]) -> str:
    if dt is None:
        return "-"
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone().strftime("%Y-%m-%d %H:%M:%S")


def _lesson_meta(lesson_id: int, lesson_dir: str) -> Dict[str, Any]:
    from rt.db.engine import get_database
    from rt.services import lesson_service

    if get_database() is not None:
        try:
            return lesson_service.lesson_detail(lesson_id, lesson_dir)
        except Exception:
            pass
    try:
        return lesson_service.lesson_summary(lesson_id, lesson_dir)
    except Exception:
        return {
            "id": lesson_id,
            "folder_name": os.path.basename(lesson_dir.rstrip("/\\")),
            "path": lesson_dir,
            "titolo": "",
            "data": "",
            "materia": "",
            "state": None,
        }


def _summarize_pipeline_version(raw_text: str) -> str:
    try:
        obj = json.loads(raw_text)
    except Exception:
        kb = max(1, round(_utf8_bytes(raw_text) / 1024)) if raw_text else 0
        return f"pipeline_version.json: presente ({kb} KB)"
    if not isinstance(obj, dict):
        kb = max(1, round(_utf8_bytes(raw_text) / 1024)) if raw_text else 0
        return f"pipeline_version.json: presente ({kb} KB)"

    parts: List[str] = []
    files_val = obj.get("files")
    if isinstance(files_val, dict):
        saved: List[str] = []
        for fname, content in files_val.items():
            if content is None:
                continue
            if isinstance(content, str):
                byte_len = _utf8_bytes(content)
            else:
                byte_len = _utf8_bytes(json.dumps(content, ensure_ascii=False))
            kb = 0 if byte_len == 0 else max(1, round(byte_len / 1024))
            saved.append(f"{fname} {kb} KB")
        if saved:
            parts.append(f"{len(saved)} file salvati ({', '.join(saved)})")
        else:
            parts.append("0 file salvati")

    scalars = [
        f"{k}: {v}"
        for k, v in obj.items()
        if k != "files" and isinstance(v, (str, int, float, bool))
    ]
    if scalars:
        parts.append(", ".join(scalars))

    if not parts:
        return "pipeline_version.json: presente"
    return f"pipeline_version.json: {'; '.join(parts)}"


def _job_matches_lesson(job: Any, folder_name: str, lesson_id: Optional[int]) -> bool:
    for blob in (job.payload, job.result):
        if not blob:
            continue
        try:
            serialized = json.dumps(blob, ensure_ascii=False)
        except Exception:
            continue
        if folder_name and folder_name in serialized:
            return True
        if lesson_id is not None and (
            f'"lesson_id": {lesson_id}' in serialized or f'"lesson_id":{lesson_id}' in serialized
        ):
            return True
    return False


def collect_lesson_jobs_data(
    lesson_dir: str,
    lesson_id: Optional[int] = None,
    *,
    event_limit: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """Restituisce lo storico dei job e dei rispettivi eventi per una lezione."""
    from sqlalchemy import select
    from rt.db.engine import get_database
    from rt.db.models import Job, JobEvent, Lesson
    from rt.db.repositories import normalize_lesson_path
    from rt.db.session import read_scope

    db = get_database()
    if db is None:
        return []

    norm_dir = normalize_lesson_path(lesson_dir)
    candidates = list({lesson_dir, norm_dir})
    folder_name = os.path.basename(lesson_dir.rstrip("/\\"))
    out: List[Dict[str, Any]] = []

    with read_scope(db) as session:
        direct_jobs = session.scalars(
            select(Job)
            .where(Job.lesson_path.in_(candidates))
            .order_by(Job.created_at.desc(), Job.id.desc())
            .limit(30)
        ).all()

        lesson_row = session.get(Lesson, lesson_id) if lesson_id is not None else None
        if lesson_row is None:
            lesson_row = session.scalars(select(Lesson).where(Lesson.path.in_(candidates))).first()
        lesson_created_at = lesson_row.created_at if lesson_row is not None else None

        null_query = select(Job).where(Job.lesson_path.is_(None))
        if lesson_created_at is not None:
            null_query = null_query.where(Job.created_at >= lesson_created_at - timedelta(hours=48))
        null_candidates = session.scalars(
            null_query.order_by(Job.created_at.desc(), Job.id.desc()).limit(200)
        ).all()
        matched_null = [j for j in null_candidates if _job_matches_lesson(j, folder_name, lesson_id)]

        by_id: Dict[str, Job] = {}
        for job in (*direct_jobs, *matched_null):
            by_id[job.id] = job
        jobs = sorted(
            by_id.values(),
            key=lambda j: (j.created_at or datetime.min, j.id),
            reverse=True,
        )[:30]

        for job in jobs:
            if event_limit is not None:
                non_progress = list(reversed(session.scalars(
                    select(JobEvent)
                    .where(JobEvent.job_id == job.id, JobEvent.type != "phase_progress")
                    .order_by(JobEvent.id.desc())
                    .limit(event_limit)
                ).all()))
                last_progress = session.scalars(
                    select(JobEvent)
                    .where(JobEvent.job_id == job.id, JobEvent.type == "phase_progress")
                    .order_by(JobEvent.id.desc())
                    .limit(1)
                ).first()
                events = list(non_progress)
                if last_progress is not None:
                    events.append(last_progress)
                events.sort(key=lambda ev: ev.id)
            else:
                events = list(session.scalars(
                    select(JobEvent)
                    .where(JobEvent.job_id == job.id)
                    .order_by(JobEvent.id.asc())
                ).all())

            out.append({
                "id": job.id,
                "type": job.type,
                "state": job.state,
                "attempts": job.attempts,
                "max_attempts": job.max_attempts,
                "error": job.error,
                "progress": job.progress,
                "result": job.result,
                "created_at": _format_dt(job.created_at),
                "started_at": _format_dt(job.started_at),
                "finished_at": _format_dt(job.finished_at),
                "events": [
                    {
                        "id": ev.id,
                        "type": ev.type,
                        "payload": ev.payload if isinstance(ev.payload, dict) else {},
                        "created_at": _format_dt(ev.created_at),
                    }
                    for ev in events
                ],
            })
    return out


def collect_lesson_llm_calls(
    lesson_dir: str,
    lesson_id: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """Restituisce le righe llm_calls della lezione ordinate per id."""
    from sqlalchemy import select
    from rt.db.engine import get_database
    from rt.db.models import Lesson, LlmCall
    from rt.db.repositories import normalize_lesson_path
    from rt.db.session import read_scope

    db = get_database()
    if db is None:
        return []

    norm_dir = normalize_lesson_path(lesson_dir)
    candidates = list({lesson_dir, norm_dir})
    with read_scope(db) as session:
        lid = lesson_id
        if lid is None:
            row = session.scalars(select(Lesson).where(Lesson.path.in_(candidates))).first()
            lid = row.id if row is not None else None
        if lid is None:
            return []
        rows = session.scalars(
            select(LlmCall)
            .where(LlmCall.lesson_id == lid)
            .order_by(LlmCall.id.asc())
        ).all()
        return [
            {
                "id": row.id,
                "lesson_id": row.lesson_id,
                "execution_id": row.execution_id,
                "request_id": row.request_id,
                "job": row.job,
                "unit_id": row.unit_id,
                "route_role": row.route_role,
                "provider": row.provider,
                "model": row.model,
                "cached_input_tokens": row.cached_input_tokens,
                "input_tokens": row.input_tokens,
                "output_tokens": row.output_tokens,
                "reasoning_tokens": row.reasoning_tokens,
                "total_tokens": row.total_tokens,
                "estimated_cost": row.estimated_cost,
                "status": row.status,
                "failure_class": row.failure_class,
                "timestamp": row.timestamp,
                "payload": row.payload,
            }
            for row in rows
        ]


def _collect_jobs_section(
    lesson_dir: str,
    lesson_id: Optional[int] = None,
) -> Tuple[str, List[str], List[Dict[str, Any]]]:
    from rt.db.engine import get_database

    if get_database() is None:
        return "(database non disponibile)", [], []

    jobs = collect_lesson_jobs_data(lesson_dir, lesson_id, event_limit=15)
    if not jobs:
        return "(nessun job registrato)", [], []

    lines: List[str] = []
    job_ids: List[str] = []
    non_succeeded: List[Dict[str, Any]] = []
    for job in jobs:
        job_ids.append(job["id"])
        if job["state"] != "succeeded":
            non_succeeded.append({
                "id8": job["id"][:8],
                "type": job["type"],
                "state": job["state"],
                "error": job["error"],
            })
        lines.append(
            f"- {job['id'][:8]} | {job['type']} | {job['state']} "
            f"| tentativi {job['attempts']}/{job['max_attempts']} "
            f"| creato={job['created_at']} "
            f"| avviato={job['started_at']} "
            f"| finito={job['finished_at']}"
        )
        if job["error"]:
            lines.append(f"  errore: {job['error']}")
        for ev in job["events"]:
            payload = ev["payload"]
            brief = payload.get("message")
            if not brief and payload:
                brief = json.dumps(payload, ensure_ascii=False)
            if brief and len(str(brief)) > 200:
                brief = str(brief)[:200] + "…"
            suffix = f": {brief}" if brief else ""
            lines.append(f"  [{ev['created_at']}] {ev['type']}{suffix}")
    return "\n".join(lines), job_ids, non_succeeded


def _collect_worker_log_section(lesson_dir: str, job_ids: List[str]) -> str:
    worker_log = os.path.join(paths.data_dir(), "logs", "worker.log")
    if not os.path.isfile(worker_log):
        return "(worker.log assente)"
    lines = _read_tail_lines(worker_log, max_bytes=MAX_READ_BYTES)
    if not lines:
        return "(vuoto)"

    job_prefixes = {jid[:8] for jid in job_ids if jid}
    folder_name = os.path.basename(lesson_dir.rstrip("/\\"))

    kept: List[str] = []
    active_job: Optional[str] = None
    for line in lines:
        match = _RE_WORKER_JOB_START.search(line)
        if match:
            started_id = match.group(1)
            if started_id in job_prefixes:
                active_job = started_id
                kept.append(line)
            else:
                active_job = None
                if folder_name and folder_name in line:
                    kept.append(line)
            continue
        if active_job is not None:
            kept.append(line)
            if f"■ job {active_job}" in line:
                active_job = None
            continue
        if any(jid8 in line for jid8 in job_prefixes) or (folder_name and folder_name in line):
            kept.append(line)

    return "\n".join(kept) if kept else "(nessuna riga trovata per questa lezione)"


def _format_pages(pages: List[int]) -> str:
    if not pages:
        return ""
    nums = sorted(set(int(p) for p in pages))
    ranges: List[str] = []
    start = prev = nums[0]
    for n in nums[1:]:
        if n == prev + 1:
            prev = n
        else:
            ranges.append(f"{start}-{prev}" if start != prev else str(start))
            start = prev = n
    ranges.append(f"{start}-{prev}" if start != prev else str(start))
    return ", ".join(ranges)


def _collect_sources_lines(lesson_dir: str) -> List[str]:
    if not fs.is_db_path(lesson_dir) and not fs.isdir(lesson_dir):
        return []
    try:
        from rt.core.sources import load_sources
        has_sources_file = fs.isfile(lesson_path(lesson_dir, "sources.json"))
        readonly_sources = load_sources(lesson_dir, readonly=True)
        if not has_sources_file and not readonly_sources:
            return []
        from rt.services.sources_view import sources_view
        view = sources_view(lesson_dir)
        sources = view.get("sources") or []
        principale = view.get("principale")
    except Exception:
        try:
            from rt.core.sources import load_sources
            sources = load_sources(lesson_dir, readonly=True)
            principale = None
        except Exception:
            return []

    lines: List[str] = []
    for src in sources:
        nome = getattr(src, "nome", None) or (
            "Appunti" if src.tipo == "appunti" else os.path.basename(src.file)
        )
        details: List[str] = [src.tipo]
        if principale and src.id == principale:
            details.append("principale")
        if getattr(src, "uso", None):
            details.append(src.uso)
        if getattr(src, "estrai", None):
            details.append(f"estrai={src.estrai}")
        pagine = getattr(src, "pagine", None)
        pagine_totali = getattr(src, "pagine_totali", None)
        if pagine:
            p_str = f"pagine {_format_pages(pagine)}"
            if pagine_totali:
                p_str += f" su {pagine_totali}"
            details.append(p_str)
        elif pagine_totali:
            details.append(f"{pagine_totali} pagine")
        lines.append(f"- {nome} ({', '.join(details)})")
    return lines


def _collect_notices_and_timing_section(lesson_dir: str) -> str:
    parts: List[str] = []
    notices = _read_lesson_text(lesson_dir, "lesson_notices.json")
    if notices is not None:
        parts.append(f"--- lesson_notices.json ---\n{notices.rstrip()}")

    source_lines = _collect_sources_lines(lesson_dir)
    if source_lines:
        parts.append("--- fonti attuali ---\n" + "\n".join(source_lines))

    timing = _read_lesson_text(lesson_dir, "prepare_timing.json")
    if timing is not None:
        parts.append(f"--- prepare_timing.json ---\n{timing.rstrip()}\n{PREPARE_TIMING_NOTE}")

    telemetry = _read_lesson_text(lesson_dir, "telemetry_summary.json")
    if telemetry is not None:
        parts.append(f"--- telemetry_summary.json ---\n{telemetry.rstrip()}")

    return "\n\n".join(parts) if parts else "(nessuno)"


def _collect_llm_records(lesson_dir: str) -> List[Dict[str, Any]]:
    raw_text = _read_lesson_text(lesson_dir, "llm_debug.log")
    raw_lines: List[str] = []
    if raw_text is not None:
        raw_lines = [ln for ln in raw_text.splitlines() if ln.strip()]
    else:
        from rt.db.llm_calls import load_entries
        entries = load_entries(lesson_dir)
        if entries:
            raw_lines = [json.dumps(entry, ensure_ascii=False) for entry in entries]

    main_records: List[Dict[str, Any]] = []
    judge_records: List[Dict[str, Any]] = []
    for line in raw_lines:
        parsed: Optional[Dict[str, Any]] = None
        try:
            obj = json.loads(line)
            if isinstance(obj, dict):
                parsed = obj
        except Exception:
            parsed = None
        rec = {
            "obj": parsed,
            "text": mask_secrets(line),
            "dropped": False,
        }
        if isinstance(parsed, dict) and parsed.get("job") == "image_unit_judge":
            judge_records.append(rec)
        else:
            main_records.append(rec)
    return main_records + judge_records


def _is_judge_record(rec: Dict[str, Any]) -> bool:
    obj = rec.get("obj")
    return isinstance(obj, dict) and obj.get("job") == "image_unit_judge"


def _build_lesson_summary(
    llm_records: List[Dict[str, Any]],
    non_succeeded_jobs: List[Dict[str, Any]],
) -> str:
    counts_by_job: "OrderedDict[str, OrderedDict[str, int]]" = OrderedDict()
    failed_calls: List[str] = []

    for rec in llm_records:
        obj = rec.get("obj")
        if not isinstance(obj, dict):
            continue
        job_name = str(obj.get("job") or "?")
        status = str(obj.get("status") or "?")
        by_status = counts_by_job.setdefault(job_name, OrderedDict())
        by_status[status] = by_status.get(status, 0) + 1

        if status != "success":
            unit = obj.get("unit_id") or obj.get("unit") or "-"
            model = obj.get("resolved_model") or obj.get("model") or "?"
            err = str(obj.get("error_message") or obj.get("error") or "").strip()
            if len(err) > SUMMARY_LINE_CHARS:
                err = err[:SUMMARY_LINE_CHARS] + "…"
            line = f"- [{status}] {job_name} | unità={unit} | modello={model}"
            if err:
                line += f": {err}"
            failed_calls.append(line)

    lines: List[str] = ["=== In breve ==="]
    if counts_by_job:
        job_summaries: List[str] = []
        for job_name, by_status in counts_by_job.items():
            parts = [
                f"{cnt} {'ok' if st == 'success' else st}"
                for st, cnt in by_status.items()
            ]
            job_summaries.append(f"{job_name}: {', '.join(parts)}")
        lines.append("Chiamate IA: " + " · ".join(job_summaries))

    for call_line in failed_calls:
        lines.append(call_line)

    for job in non_succeeded_jobs:
        err = str(job.get("error") or "").strip()
        if len(err) > SUMMARY_LINE_CHARS:
            err = err[:SUMMARY_LINE_CHARS] + "…"
        jline = f"- job {job['id8']} ({job['type']}) stato={job['state']}"
        if err:
            jline += f": {err}"
        lines.append(jline)

    if not failed_calls and not non_succeeded_jobs:
        lines.append("Nessun errore registrato.")

    return mask_secrets("\n".join(lines))


def _truncate_from_head(body: str, excess_bytes: int) -> str:
    if excess_bytes <= 0 or not body:
        return body
    lines = body.splitlines()
    removed = 0
    idx = 0
    while idx < len(lines) and removed < excess_bytes:
        removed += _utf8_bytes(lines[idx]) + 1
        idx += 1
    remaining_lines = lines[idx:]
    if remaining_lines:
        result = "\n".join(remaining_lines)
        if _utf8_bytes(body) - _utf8_bytes(result) >= excess_bytes:
            return result
        body = result
    # Una singola riga residua troppo lunga: taglia dalla testa per caratteri.
    target_bytes = max(0, _utf8_bytes(body) - excess_bytes)
    if target_bytes == 0:
        return ""
    encoded = body.encode("utf-8")
    if len(encoded) <= target_bytes:
        return body
    sliced = encoded[-target_bytes:]
    # Salta eventuali byte di continuazione UTF-8 all'inizio
    return sliced.decode("utf-8", errors="ignore")


def _assemble_lesson_text(
    header_block: str,
    sec1: str,
    summary_sec: str,
    sec2: str,
    sec3_body: str,
    sec4_body: str,
    llm_records: List[Dict[str, Any]],
    *,
    reduced: bool,
) -> str:
    main_lines = [rec["text"] for rec in llm_records if not rec["dropped"] and not _is_judge_record(rec)]
    judge_lines = [rec["text"] for rec in llm_records if not rec["dropped"] and _is_judge_record(rec)]
    sec5_parts: List[str] = []
    if main_lines:
        sec5_parts.append("\n".join(main_lines))
    if judge_lines:
        sec5_parts.append("--- classificatore immagini (image_unit_judge) ---\n" + "\n".join(judge_lines))
    sec5_body = "\n\n".join(sec5_parts) if sec5_parts else "(assente)"
    parts = [
        header_block,
        sec1,
        summary_sec,
        sec2,
        f"=== worker.log ===\n{sec3_body}",
        f"=== Avvisi e tempi ===\n{sec4_body}",
        f"=== llm_debug.log ===\n{sec5_body}",
    ]
    if reduced:
        parts.insert(0, REDUCED_NOTICE)
    return "\n\n".join(parts)


def lesson_debug_text(lesson_dir: str, lesson_id: int) -> Tuple[str, Dict[str, Any]]:
    """Costruisce il bundle di debug di una lezione rispettando il tetto di 2 MiB."""
    meta = _lesson_meta(lesson_id, lesson_dir)
    storage_kind = "db" if fs.is_db_path(lesson_dir) else "cartella"
    pipeline_ver = _read_lesson_text(lesson_dir, "pipeline_version.json")

    header_block = mask_secrets("\n".join(rt_header()))

    sec1_lines = [
        "=== Lezione ===",
        f"ID: {lesson_id}",
        f"Titolo: {meta.get('titolo') or ''}",
        f"Data: {meta.get('data') or ''}",
        f"Materia: {meta.get('materia') or ''}",
        f"Stato: {meta.get('state') or ''}",
        f"Cartella: {lesson_dir}",
        f"Storage: {storage_kind}",
    ]
    if pipeline_ver is not None:
        sec1_lines.append(_summarize_pipeline_version(pipeline_ver))
    sec1 = mask_secrets("\n".join(sec1_lines))

    jobs_body, job_ids, non_succeeded_jobs = _collect_jobs_section(lesson_dir, lesson_id)
    sec2 = mask_secrets(f"=== Lavorazioni ===\n{jobs_body}")

    sec3_body = mask_secrets(_collect_worker_log_section(lesson_dir, job_ids))
    sec4_body = mask_secrets(_collect_notices_and_timing_section(lesson_dir))
    llm_records = _collect_llm_records(lesson_dir)
    summary_sec = _build_lesson_summary(llm_records, non_succeeded_jobs)

    text = mask_secrets(
        _assemble_lesson_text(
            header_block, sec1, summary_sec, sec2, sec3_body, sec4_body, llm_records, reduced=False
        )
    )
    total_bytes = _utf8_bytes(text)
    if total_bytes <= LESSON_LIMIT:
        return text, {"bytes": total_bytes, "troncato": False}

    # Da qui in poi il testo è ridotto: includiamo subito l'avviso in cima per il calcolo esatto.
    current_bytes = _utf8_bytes(
        _assemble_lesson_text(
            header_block, sec1, summary_sec, sec2, sec3_body, sec4_body, llm_records, reduced=True
        )
    )

    # Ordine di riduzione: prima le righe image_unit_judge più vecchie, poi le altre.
    reduction_order = (
        [r for r in llm_records if _is_judge_record(r)]
        + [r for r in llm_records if not _is_judge_record(r)]
    )

    # (a) Nelle righe di llm_debug con status == "success" accorcia content_text e reasoning_text
    # a 1500 caratteri + "… [accorciato, N caratteri]".
    for rec in reduction_order:
        if current_bytes <= LESSON_LIMIT:
            break
        obj = rec["obj"]
        if not isinstance(obj, dict) or obj.get("status") != "success":
            continue
        changed = False
        for field in ("content_text", "reasoning_text"):
            val = obj.get(field)
            if isinstance(val, str) and len(val) > LLM_TRUNCATE_CHARS:
                obj[field] = val[:LLM_TRUNCATE_CHARS] + f"… [accorciato, {len(val)} caratteri]"
                changed = True
        if changed:
            old_bytes = _utf8_bytes(rec["text"])
            new_line = mask_secrets(json.dumps(obj, ensure_ascii=False))
            rec["text"] = new_line
            current_bytes += _utf8_bytes(new_line) - old_bytes

    # (b) Togli le righe success più vecchie intere (prima image_unit_judge, poi le altre).
    if current_bytes > LESSON_LIMIT:
        judge_remaining = sum(1 for r in llm_records if not r["dropped"] and _is_judge_record(r))
        main_remaining = sum(1 for r in llm_records if not r["dropped"] and not _is_judge_record(r))
        for rec in reduction_order:
            if current_bytes <= LESSON_LIMIT:
                break
            obj = rec["obj"]
            if not isinstance(obj, dict) or obj.get("status") != "success":
                continue
            rec["dropped"] = True
            line_bytes = _utf8_bytes(rec["text"])
            is_judge = _is_judge_record(rec)
            if is_judge:
                judge_remaining -= 1
                if judge_remaining == 0:
                    extra = _utf8_bytes("--- classificatore immagini (image_unit_judge) ---\n")
                    sep = 2 if main_remaining > 0 else -_utf8_bytes("(assente)")
                    current_bytes -= line_bytes + extra + sep
                else:
                    current_bytes -= line_bytes + 1
            else:
                main_remaining -= 1
                if main_remaining == 0:
                    sep = 2 if judge_remaining > 0 else -_utf8_bytes("(assente)")
                    current_bytes -= line_bytes + sep
                else:
                    current_bytes -= line_bytes + 1

    # (c) Tronca le sezioni 3 e 4 dalla testa.
    current_bytes = _utf8_bytes(
        _assemble_lesson_text(
            header_block, sec1, summary_sec, sec2, sec3_body, sec4_body, llm_records, reduced=True
        )
    )
    if current_bytes > LESSON_LIMIT:
        excess = current_bytes - LESSON_LIMIT
        before = _utf8_bytes(sec3_body)
        sec3_body = _truncate_from_head(sec3_body, excess)
        current_bytes -= before - _utf8_bytes(sec3_body)

    if current_bytes > LESSON_LIMIT:
        excess = current_bytes - LESSON_LIMIT
        before = _utf8_bytes(sec4_body)
        sec4_body = _truncate_from_head(sec4_body, excess)
        current_bytes -= before - _utf8_bytes(sec4_body)

    final_text = mask_secrets(
        _assemble_lesson_text(
            header_block, sec1, summary_sec, sec2, sec3_body, sec4_body, llm_records, reduced=True
        )
    )
    final_bytes = _utf8_bytes(final_text)
    return final_text, {"bytes": final_bytes, "troncato": True}


def _collect_log_files() -> List[Tuple[str, str]]:
    logs_dir = os.path.join(paths.data_dir(), "logs")
    ordered: List[Tuple[str, str]] = []
    primary = ("desktop.log", "api.log", "worker.log")
    for name in primary:
        full = os.path.join(logs_dir, name)
        if os.path.isfile(full):
            ordered.append((name, full))
    if os.path.isdir(logs_dir):
        others = sorted(
            fn for fn in os.listdir(logs_dir)
            if fn.endswith(".log") and not fn.endswith(".1")
            and fn not in primary
            and os.path.isfile(os.path.join(logs_dir, fn))
        )
        for name in others:
            ordered.append((name, os.path.join(logs_dir, name)))
    try:
        from rt.core.app_update import _updates_dir
        install_log = os.path.join(_updates_dir(), "install.log")
        if os.path.isfile(install_log):
            ordered.append(("updates/install.log", install_log))
    except Exception:
        pass
    return ordered


def _select_log_lines(
    path: str,
    lines: List[str],
    hours: int,
    now: datetime,
) -> Tuple[List[str], str, Optional[str]]:
    """Applica la finestra temporale e il controllo mtime per i file senza orari o fuori finestra."""
    cutoff = now - timedelta(hours=hours)
    try:
        mtime_dt = datetime.fromtimestamp(os.path.getmtime(path))
    except OSError:
        mtime_dt = now

    has_timestamps = any(_RE_LOG_TIMESTAMP.match(line) for line in lines)
    if not has_timestamps:
        if mtime_dt < cutoff:
            return [], "", mtime_dt.strftime("%d/%m %H:%M")
        return (
            lines[-DEFAULT_TAIL_LINES:],
            f"senza orari: ultime {DEFAULT_TAIL_LINES} righe, file modificato alle {mtime_dt.strftime('%H:%M')}",
            None,
        )

    kept: List[str] = []
    current_dt: Optional[datetime] = None
    for line in lines:
        match = _RE_LOG_TIMESTAMP.match(line)
        if match:
            try:
                current_dt = datetime.strptime(
                    f"{match.group(1)} {match.group(2)}", "%Y-%m-%d %H:%M:%S"
                )
            except ValueError:
                pass
        if current_dt is not None and current_dt >= cutoff:
            kept.append(line)

    if kept:
        return kept, f"ultime {hours} ore", None
    if mtime_dt < cutoff:
        return [], "", mtime_dt.strftime("%d/%m %H:%M")
    return lines[-DEFAULT_TAIL_LINES:], f"ultime {DEFAULT_TAIL_LINES} righe", None


def _strip_timestamp(line: str) -> Tuple[Optional[str], str]:
    match = _RE_LOG_TIMESTAMP.match(line)
    if not match:
        return None, line
    rest = line[match.end():]
    if rest.startswith(" "):
        rest = rest[1:]
    return match.group(2), rest


_RE_HEX_ADDR = re.compile(r"0x[0-9a-fA-F]{6,}")


def _normalize_for_dedup(line: str) -> str:
    _, body = _strip_timestamp(line)
    return _RE_HEX_ADDR.sub("0x…", _RE_CLIENT_PORT.sub(r"\1", body.lstrip()))


def _collapse_api_polling(lines: List[str]) -> List[str]:
    out: List[str] = []
    idx = 0
    n = len(lines)
    while idx < n:
        line = lines[idx]
        m = _RE_ACCESS_POLL.search(line)
        is_poll = False
        if m:
            req_path = m.group(1)
            status = int(m.group(2))
            is_poll = req_path in POLLING_PATHS and ((200 <= status < 300) or status == 304)
        if not is_poll:
            out.append(line)
            idx += 1
            continue

        seq_lines: List[str] = []
        first_by_path: "OrderedDict[str, str]" = OrderedDict()
        counts: "OrderedDict[str, int]" = OrderedDict()
        first_hms: Optional[str] = None
        last_hms: Optional[str] = None

        while idx < n:
            cur = lines[idx]
            cm = _RE_ACCESS_POLL.search(cur)
            if not cm:
                break
            cpath = cm.group(1)
            cstatus = int(cm.group(2))
            if not (cpath in POLLING_PATHS and ((200 <= cstatus < 300) or cstatus == 304)):
                break
            seq_lines.append(cur)
            first_by_path.setdefault(cpath, cur)
            counts[cpath] = counts.get(cpath, 0) + 1
            hms, _ = _strip_timestamp(cur)
            if hms:
                if first_hms is None:
                    first_hms = hms
                last_hms = hms
            idx += 1

        if len(seq_lines) <= len(first_by_path):
            out.extend(seq_lines)
        else:
            out.extend(first_by_path.values())
            summary_items = ", ".join(f"GET {p} ×{c}" for p, c in counts.items())
            if first_hms and last_hms and first_hms != last_hms:
                time_part = f" ({first_hms}–{last_hms})"
            elif first_hms:
                time_part = f" ({first_hms})"
            else:
                time_part = ""
            out.append(f"    … polling: {summary_items}{time_part}")
    return out


def _collapse_consecutive_duplicates(lines: List[str]) -> List[str]:
    out: List[str] = []
    idx = 0
    n = len(lines)
    while idx < n:
        first_line = lines[idx]
        norm = _normalize_for_dedup(first_line)
        out.append(first_line)
        if not norm.strip():
            idx += 1
            continue
        j = idx + 1
        last_line = first_line
        while j < n and _normalize_for_dedup(lines[j]) == norm:
            last_line = lines[j]
            j += 1
        extra = j - idx - 1
        if extra == 1:  # una sola ripetizione: la riga costa meno del riassunto
            out.append(last_line)
        elif extra > 1:
            hms, _ = _strip_timestamp(last_line)
            if hms:
                out.append(f"    … (ripetuta altre {extra} volte, fino alle {hms})")
            else:
                out.append(f"    … (ripetuta altre {extra} volte)")
        idx = j
    return out


def _denoise_log_lines(lines: List[str], *, is_api_log: bool) -> List[str]:
    cleaned = [ln for ln in lines if not _RE_PROGRESS_BAR.match(ln)]
    if is_api_log:
        cleaned = _collapse_api_polling(cleaned)
    return _collapse_consecutive_duplicates(cleaned)


def _record_summary_item(
    bucket: "OrderedDict[Tuple[str, str], Dict[str, Any]]",
    file_name: str,
    hms: Optional[str],
    body: str,
) -> None:
    # Gli indirizzi di memoria (0x10ee00d60) cambiano a ogni crash: senza toglierli lo stesso errore
    # ripetuto non si raggruppa.
    norm_body = _RE_HEX_ADDR.sub("0x…", _RE_CLIENT_PORT.sub(r"\1", body)).strip()
    if len(norm_body) > SUMMARY_LINE_CHARS:
        norm_body = norm_body[:SUMMARY_LINE_CHARS] + "…"
    key = (file_name, norm_body)
    existing = bucket.pop(key, None)
    if existing is None:
        bucket[key] = {
            "file": file_name,
            "body": norm_body,
            "first_hms": hms,
            "last_hms": hms,
            "count": 1,
        }
    else:
        existing["count"] += 1
        if existing["first_hms"] is None:
            existing["first_hms"] = hms
        if hms is not None:
            existing["last_hms"] = hms
        bucket[key] = existing


def _format_summary_items(
    bucket: "OrderedDict[Tuple[str, str], Dict[str, Any]]",
    limit: int,
) -> List[str]:
    out: List[str] = []
    for item in list(bucket.values())[-limit:]:
        first_hms = item["first_hms"]
        last_hms = item["last_hms"]
        prefix = f"[{item['file']} {first_hms}]" if first_hms else f"[{item['file']}]"
        line = f"{prefix} {item['body']}"
        if item["count"] > 1:
            if first_hms and last_hms and first_hms != last_hms:
                line += f" (×{item['count']}, {first_hms}–{last_hms})"
            else:
                line += f" (×{item['count']})"
        out.append(line)
    return out


def _build_logs_summary(kept_by_file: List[Tuple[str, List[str]]], hours: int) -> str:
    slow_stats: Dict[str, Dict[str, Any]] = {}
    errors: "OrderedDict[Tuple[str, str], Dict[str, Any]]" = OrderedDict()
    warnings: "OrderedDict[Tuple[str, str], Dict[str, Any]]" = OrderedDict()
    unfinished_downloads: List[Tuple[str, Optional[str]]] = []

    for file_name, lines in kept_by_file:
        pending_downloads: "OrderedDict[str, Optional[str]]" = OrderedDict()
        last_hms: Optional[str] = None
        i = 0
        n = len(lines)
        while i < n:
            line = lines[i]
            line_hms, body = _strip_timestamp(line)
            if line_hms:
                last_hms = line_hms
            hms = line_hms or last_hms

            m_start = _RE_COMP_START.search(body)
            if m_start:
                pending_downloads[m_start.group(1).strip()] = hms
            else:
                m_end = _RE_COMP_END.search(body)
                if m_end:
                    pending_downloads.pop(m_end.group(1).strip(), None)

            m_slow = _RE_SLOW_REQUEST.search(body)
            if m_slow:
                method = m_slow.group(1)
                raw_path = m_slow.group(2).split("?", 1)[0]
                norm_path = _RE_NUMERIC_SEGMENT.sub("/{id}", raw_path)
                ms_val = float(m_slow.group(3))
                req_key = f"{method} {norm_path}"
                stat = slow_stats.setdefault(req_key, {"count": 0, "max_ms": -1.0, "max_hms": None})
                stat["count"] += 1
                if ms_val > stat["max_ms"]:
                    stat["max_ms"] = ms_val
                    stat["max_hms"] = hms
                i += 1
                continue

            if "Traceback (most recent call last):" in body:
                j = i + 1
                exc_idx: Optional[int] = None
                exc_body = ""
                exc_hms = hms
                while j < n:
                    j_hms, j_body = _strip_timestamp(lines[j])
                    if j_hms:
                        last_hms = j_hms
                    if not j_body:
                        j += 1
                        continue
                    if j_body[0].isspace():
                        j += 1
                        continue
                    if j_hms and _RE_LOG_LEVEL_START.match(j_body):
                        break
                    exc_idx = j
                    exc_body = j_body
                    exc_hms = j_hms or last_hms
                    break
                if exc_idx is not None:
                    _record_summary_item(errors, file_name, exc_hms, exc_body)
                    i = exc_idx + 1
                    continue

            if _RE_ERROR_LINE.search(body):
                _record_summary_item(errors, file_name, hms, body)
            elif _RE_WARNING_LINE.search(body):
                _record_summary_item(warnings, file_name, hms, body)

            i += 1

        for comp_name, start_hms in pending_downloads.items():
            unfinished_downloads.append((comp_name, start_hms))

    sec_lines: List[str] = ["=== In breve ==="]
    if slow_stats:
        sorted_slow = sorted(slow_stats.items(), key=lambda kv: kv[1]["max_ms"], reverse=True)
        top_slow = sorted_slow[:MAX_SUMMARY_SLOW]
        slow_parts = []
        for req_key, st in top_slow:
            max_ms_int = round(st["max_ms"])
            if st["max_hms"]:
                slow_parts.append(f"{req_key} ×{st['count']} (max {max_ms_int} ms alle {st['max_hms']})")
            else:
                slow_parts.append(f"{req_key} ×{st['count']} (max {max_ms_int} ms)")
        suffix = " …" if len(sorted_slow) > MAX_SUMMARY_SLOW else ""
        sec_lines.append("Richieste lente: " + ", ".join(slow_parts) + suffix)

    for comp_name, start_hms in unfinished_downloads:
        if start_hms:
            sec_lines.append(f"Download {comp_name} avviato alle {start_hms} senza esito registrato")
        else:
            sec_lines.append(f"Download {comp_name} avviato senza esito registrato")

    error_lines = _format_summary_items(errors, MAX_SUMMARY_ERRORS)
    if error_lines:
        sec_lines.append("Errori:")
        sec_lines.extend(error_lines)

    warning_lines = _format_summary_items(warnings, MAX_SUMMARY_WARNINGS)
    if warning_lines:
        sec_lines.append("Avvisi:")
        sec_lines.extend(warning_lines)

    if len(sec_lines) == 1:
        sec_lines.append(f"Nessun errore o avviso nelle ultime {hours} ore.")

    return mask_secrets("\n".join(sec_lines))


def _format_log_section(entry: Dict[str, Any]) -> str:
    if entry.get("not_modified_since"):
        return f"=== {entry['name']} (non modificato dal {entry['not_modified_since']}, nessuna riga) ==="
    kept_count = len(entry["lines"])
    suffix = ", ridotto" if entry["reduced"] else ""
    header = f"=== {entry['name']} ({kept_count} di {entry['total']}, {entry['mode']}{suffix}) ==="
    body = "\n".join(entry["lines"])
    return f"{header}\n{body}" if body else header


def _assemble_logs_text(
    header_block: str,
    summary_block: str,
    entries: List[Dict[str, Any]],
) -> str:
    sections = [header_block, summary_block] + [_format_log_section(entry) for entry in entries]
    return "\n\n".join(sections)


def logs_debug_text(
    hours: int = 12,
    *,
    include_system_info: bool = False,
    max_bytes: int = LOGS_LIMIT,
    anonymize: bool = False,
) -> Tuple[str, Dict[str, Any]]:
    """Raccoglie i log di RT delle ultime `hours` ore rispettando `max_bytes` (1 MiB di default, 5 MiB per file)."""
    now = datetime.now()
    anonymizer = _build_anonymizer() if anonymize else None

    def _sanitize(value: str) -> str:
        masked = mask_secrets(value)
        return anonymizer(masked) if anonymizer is not None else masked

    header_lines = system_info_lines() if include_system_info else rt_header()
    header_block = _sanitize("\n".join(header_lines))
    files = _collect_log_files()

    if not files:
        text = _sanitize(f"{header_block}\n\n(nessun file di registro trovato)")
        return text, {"bytes": _utf8_bytes(text), "troncato": False}

    raw_selected: List[Tuple[str, int, List[str], str, Optional[str]]] = []
    for name, path in files:
        lines = _read_tail_lines(path, max_bytes=MAX_READ_BYTES)
        total = len(lines)
        kept, mode, not_modified_since = _select_log_lines(path, lines, hours, now)
        raw_selected.append((name, total, kept, mode, not_modified_since))

    summary_block = _build_logs_summary(
        [(name, kept) for name, _total, kept, _mode, not_mod in raw_selected if not not_mod],
        hours,
    )
    if anonymizer is not None:
        summary_block = anonymizer(summary_block)

    entries: List[Dict[str, Any]] = []
    for name, total, kept, mode, not_modified_since in raw_selected:
        if not_modified_since is not None:
            entries.append({
                "name": name,
                "total": total,
                "mode": "",
                "not_modified_since": not_modified_since,
                "lines": [],
                "min_keep": 0,
                "reduced": False,
            })
            continue

        denoised = _denoise_log_lines(kept, is_api_log=(name == "api.log"))
        # Il risultato non supera max_bytes: inutile mascherare più di 2× quel volume per file.
        budget, start = 2 * max_bytes, len(denoised)
        while start > 0 and budget > 0:
            start -= 1
            budget -= _utf8_bytes(denoised[start]) + 1
        capped = start > 0
        if capped:
            denoised = denoised[start:]
        # Maschera (e anonimizza, se richiesto) prima di misurare
        masked_text = _sanitize("\n".join(denoised))
        masked_lines = masked_text.split("\n") if denoised else []
        min_keep = min(MIN_KEPT_LINES, len(masked_lines))
        entries.append({
            "name": name,
            "total": total,
            "mode": mode,
            "not_modified_since": None,
            "lines": masked_lines,
            "min_keep": min_keep,
            "reduced": capped,
        })

    text = _sanitize(_assemble_logs_text(header_block, summary_block, entries))
    total_bytes = _utf8_bytes(text)
    if total_bytes <= max_bytes:
        return text, {"bytes": total_bytes, "troncato": False}

    # Riduci dalla testa del file più grande (in byte), tenendo almeno min_keep (50) righe per file:
    # così i registri piccoli (es. worker.log) restano interi e paga chi ha scritto di più (di solito api.log).
    sizes = [sum(_utf8_bytes(ln) + 1 for ln in e["lines"]) for e in entries]
    current = total_bytes
    while current > max_bytes:
        candidates = [i for i, e in enumerate(entries) if len(e["lines"]) > e["min_keep"]]
        if not candidates:
            break
        idx = max(candidates, key=lambda i: sizes[i])
        entry = entries[idx]
        removed = _utf8_bytes(entry["lines"].pop(0)) + 1
        sizes[idx] -= removed
        current -= removed
        if not entry["reduced"]:
            entry["reduced"] = True
            current += len(", ridotto")
    text = _sanitize(_assemble_logs_text(header_block, summary_block, entries))

    troncato = any(entry["reduced"] for entry in entries)
    return text, {"bytes": _utf8_bytes(text), "troncato": troncato}


def _zip_registri(text: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("registri.txt", text.encode("utf-8"))
    return buf.getvalue()


def feedback_bundle_zip(hours: int = 12) -> Tuple[bytes, int]:
    """Costruisce lo zip anonimizzato per le segnalazioni restando sotto FEEDBACK_ZIP_LIMIT."""
    hour_candidates: List[int] = []
    for h in (hours, 12, 6, 3, 1):
        if h <= hours and h not in hour_candidates:
            hour_candidates.append(h)
    if not hour_candidates:
        hour_candidates = [1]

    def _build(h: int, max_b: int) -> Tuple[str, bytes]:
        body, _meta = logs_debug_text(
            hours=h,
            include_system_info=True,
            max_bytes=max_b,
            anonymize=True,
        )
        text = f"Registri delle ultime {h} ore\n{body}"
        return text, _zip_registri(text)

    last_hours = hour_candidates[-1]
    last_text = ""
    last_zip = b""
    for h in hour_candidates:
        last_hours = h
        last_text, last_zip = _build(h, SAVE_LOGS_LIMIT)
        if len(last_zip) <= FEEDBACK_ZIP_LIMIT:
            return last_zip, h

    max_b = SAVE_LOGS_LIMIT // 2
    while max_b >= FEEDBACK_MIN_MAX_BYTES:
        last_text, last_zip = _build(last_hours, max_b)
        if len(last_zip) <= FEEDBACK_ZIP_LIMIT:
            return last_zip, last_hours
        if max_b == FEEDBACK_MIN_MAX_BYTES:
            break
        max_b = max(FEEDBACK_MIN_MAX_BYTES, max_b // 2)

    header_line = f"Registri delle ultime {last_hours} ore"
    body_only = last_text[len(header_line) + 1:] if last_text.startswith(header_line + "\n") else last_text
    while len(last_zip) > FEEDBACK_ZIP_LIMIT and body_only:
        excess = max(1024, len(last_zip) - FEEDBACK_ZIP_LIMIT)
        body_only = _truncate_from_head(body_only, excess)
        last_zip = _zip_registri(f"{header_line}\n{body_only}")

    return last_zip, last_hours
