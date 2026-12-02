"""
rt.services.debug_bundle
Raccolta e mascheramento dei log di debug per una singola lezione o per l'intera
istanza RT (endpoint "Copia log" e "Copia registri", più collect_diagnostic_text).
"""
from datetime import datetime, timedelta
import json
import math
import os
import platform
import re
from typing import Any, Dict, List, Optional, Tuple

from rt.core import paths
from rt.core.lesson_paths import lesson_path
from rt.storage import fs

LESSON_LIMIT = 2 * 1024 * 1024  # 2 MiB UTF-8
LOGS_LIMIT = 1024 * 1024        # 1 MiB UTF-8
MAX_READ_BYTES = 20 * 1024 * 1024
DEFAULT_TAIL_LINES = 200
MIN_KEPT_LINES = 50
LLM_TRUNCATE_CHARS = 1500
REDUCED_NOTICE = (
    "(Testo ridotto per stare negli appunti: "
    "le risposte complete sono in llm_debug.log nella cartella della lezione.)"
)

_RE_TELEGRAM = re.compile(r"\b\d{6,12}:[A-Za-z0-9_-]{30,}\b")
_RE_QUERY_PARAM = re.compile(
    r"(?i)\b(api[_-]?key|key|token|access_token|secret|password|code)=([^&\s\"']{6,})"
)
_RE_JSON_FIELD = re.compile(
    r'(?i)"(api[_-]?key|authorization|token|secret|password)"\s*:\s*"[^"]{6,}"'
)
_RE_HEADER = re.compile(
    r"(?i)(x-api-key|x-goog-api-key|authorization)\s*:\s*\S+"
)

_RE_LOG_TIMESTAMP = re.compile(
    r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:[.,]\d+)?"
)
_RE_WORKER_JOB_START = re.compile(r"▶ job ([A-Za-z0-9_-]+)")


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


def rt_header() -> List[str]:
    """Intestazione comune con versione di RT, sistema operativo, cartella dati e data locale."""
    try:
        from rt.core.version import get_current_version
        version = get_current_version(paths.project_root())
    except Exception:
        version = "?"
    data_dir = paths.data_dir()
    now_iso = datetime.now().astimezone().isoformat(timespec="seconds")
    return [
        f"RT {version} · {platform.system()} {platform.release()} ({platform.machine()})",
        f"Cartella dati: {data_dir}",
        f"Generato: {now_iso}",
    ]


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
        return dt.isoformat(timespec="seconds") + "Z"
    return dt.isoformat(timespec="seconds")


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


def _collect_jobs_section(lesson_dir: str) -> Tuple[str, List[str]]:
    from sqlalchemy import select
    from rt.db.engine import get_database
    from rt.db.models import Job, JobEvent
    from rt.db.repositories import normalize_lesson_path
    from rt.db.session import read_scope

    db = get_database()
    if db is None:
        return "(database non disponibile)", []

    norm_dir = normalize_lesson_path(lesson_dir)
    candidates = list({lesson_dir, norm_dir})
    lines: List[str] = []
    job_ids: List[str] = []

    with read_scope(db) as session:
        jobs = session.scalars(
            select(Job)
            .where(Job.lesson_path.in_(candidates))
            .order_by(Job.created_at.desc(), Job.id.desc())
            .limit(30)
        ).all()
        if not jobs:
            return "(nessun job registrato)", []
        for job in jobs:
            job_ids.append(job.id)
            lines.append(
                f"- {job.id[:8]} | {job.type} | {job.state} "
                f"| tentativi {job.attempts}/{job.max_attempts} "
                f"| creato={_format_dt(job.created_at)} "
                f"| avviato={_format_dt(job.started_at)} "
                f"| finito={_format_dt(job.finished_at)}"
            )
            if job.error:
                lines.append(f"  errore: {job.error}")
            events = session.scalars(
                select(JobEvent)
                .where(JobEvent.job_id == job.id)
                .order_by(JobEvent.id.desc())
                .limit(10)
            ).all()
            for ev in reversed(events):
                payload = ev.payload if isinstance(ev.payload, dict) else {}
                brief = payload.get("message")
                if not brief and payload:
                    brief = json.dumps(payload, ensure_ascii=False)
                if brief and len(str(brief)) > 200:
                    brief = str(brief)[:200] + "…"
                suffix = f": {brief}" if brief else ""
                lines.append(f"  [{_format_dt(ev.created_at)}] {ev.type}{suffix}")
    return "\n".join(lines), job_ids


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


def _collect_notices_and_timing_section(lesson_dir: str) -> str:
    parts: List[str] = []
    for fname in ("lesson_notices.json", "prepare_timing.json", "telemetry_summary.json"):
        content = _read_lesson_text(lesson_dir, fname)
        if content is not None:
            parts.append(f"--- {fname} ---\n{content.rstrip()}")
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

    records: List[Dict[str, Any]] = []
    for line in raw_lines:
        parsed: Optional[Dict[str, Any]] = None
        try:
            obj = json.loads(line)
            if isinstance(obj, dict):
                parsed = obj
        except Exception:
            parsed = None
        records.append({
            "obj": parsed,
            "text": mask_secrets(line),
            "dropped": False,
        })
    return records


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
    sec2: str,
    sec3_body: str,
    sec4_body: str,
    llm_records: List[Dict[str, Any]],
    *,
    reduced: bool,
) -> str:
    llm_lines = [rec["text"] for rec in llm_records if not rec["dropped"]]
    sec5_body = "\n".join(llm_lines) if llm_lines else "(assente)"
    parts = [
        header_block,
        sec1,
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
        sec1_lines.append("pipeline_version.json:")
        sec1_lines.append(pipeline_ver.rstrip())
    sec1 = mask_secrets("\n".join(sec1_lines))

    jobs_body, job_ids = _collect_jobs_section(lesson_dir)
    sec2 = mask_secrets(f"=== Lavorazioni ===\n{jobs_body}")

    sec3_body = mask_secrets(_collect_worker_log_section(lesson_dir, job_ids))
    sec4_body = mask_secrets(_collect_notices_and_timing_section(lesson_dir))
    llm_records = _collect_llm_records(lesson_dir)

    text = mask_secrets(
        _assemble_lesson_text(
            header_block, sec1, sec2, sec3_body, sec4_body, llm_records, reduced=False
        )
    )
    total_bytes = _utf8_bytes(text)
    if total_bytes <= LESSON_LIMIT:
        return text, {"bytes": total_bytes, "troncato": False}

    # Da qui in poi il testo è ridotto: includiamo subito l'avviso in cima per il calcolo esatto.
    current_bytes = _utf8_bytes(
        _assemble_lesson_text(
            header_block, sec1, sec2, sec3_body, sec4_body, llm_records, reduced=True
        )
    )

    # (a) Nelle righe di llm_debug con status == "success" accorcia content_text e reasoning_text
    # a 1500 caratteri + "… [accorciato, N caratteri]", partendo dalle più vecchie.
    for rec in llm_records:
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

    # (b) Togli le righe success più vecchie intere.
    if current_bytes > LESSON_LIMIT:
        remaining_count = sum(1 for r in llm_records if not r["dropped"])
        for rec in llm_records:
            if current_bytes <= LESSON_LIMIT:
                break
            obj = rec["obj"]
            if not isinstance(obj, dict) or obj.get("status") != "success":
                continue
            rec["dropped"] = True
            line_bytes = _utf8_bytes(rec["text"])
            remaining_count -= 1
            # Ogni riga separata da '\n' (1 byte), tranne se diventa "(assente)"
            sep_delta = 1 if remaining_count > 0 else -_utf8_bytes("(assente)")
            current_bytes -= line_bytes + sep_delta

    # (c) Tronca le sezioni 3 e 4 dalla testa.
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
            header_block, sec1, sec2, sec3_body, sec4_body, llm_records, reduced=True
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
            if fn.endswith(".log") and fn not in primary and os.path.isfile(os.path.join(logs_dir, fn))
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


def _filter_recent_lines(lines: List[str], hours: int, now: datetime) -> Tuple[List[str], str]:
    cutoff = now - timedelta(hours=hours)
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
        return kept, f"ultime {hours} ore"
    return lines[-DEFAULT_TAIL_LINES:], f"ultime {DEFAULT_TAIL_LINES} righe"


def _format_log_section(entry: Dict[str, Any]) -> str:
    kept_count = len(entry["lines"])
    suffix = ", ridotto" if entry["reduced"] else ""
    header = f"=== {entry['name']} ({kept_count} di {entry['total']}, {entry['mode']}{suffix}) ==="
    body = "\n".join(entry["lines"])
    return f"{header}\n{body}" if body else header


def _assemble_logs_text(header_block: str, entries: List[Dict[str, Any]]) -> str:
    sections = [header_block] + [_format_log_section(entry) for entry in entries]
    return "\n\n".join(sections)


def logs_debug_text(hours: int = 12) -> Tuple[str, Dict[str, Any]]:
    """Raccoglie i log di RT delle ultime `hours` ore rispettando il tetto di 1 MiB."""
    now = datetime.now()
    header_block = mask_secrets("\n".join(rt_header()))
    files = _collect_log_files()

    entries: List[Dict[str, Any]] = []
    for name, path in files:
        lines = _read_tail_lines(path, max_bytes=MAX_READ_BYTES)
        total = len(lines)
        kept, mode = _filter_recent_lines(lines, hours, now)
        # Maschera prima di misurare
        masked_text = mask_secrets("\n".join(kept))
        masked_lines = masked_text.split("\n") if kept else []
        min_keep = min(MIN_KEPT_LINES, len(masked_lines))
        entries.append({
            "name": name,
            "total": total,
            "mode": mode,
            "lines": masked_lines,
            "min_keep": min_keep,
            "reduced": False,
        })

    if not entries:
        text = mask_secrets(f"{header_block}\n\n(nessun file di registro trovato)")
        return text, {"bytes": _utf8_bytes(text), "troncato": False}

    text = mask_secrets(_assemble_logs_text(header_block, entries))
    total_bytes = _utf8_bytes(text)
    if total_bytes <= LOGS_LIMIT:
        return text, {"bytes": total_bytes, "troncato": False}

    # Riduci proporzionalmente dalla testa di ogni file, tenendo almeno min_keep (50) righe.
    excess = total_bytes - LOGS_LIMIT + len(entries) * len(", ridotto") + 64
    trimmable_bytes = []
    for entry in entries:
        trimmable_count = max(0, len(entry["lines"]) - entry["min_keep"])
        tb = sum(_utf8_bytes(ln) + 1 for ln in entry["lines"][:trimmable_count])
        trimmable_bytes.append(tb)

    total_trimmable = sum(trimmable_bytes)
    if total_trimmable > 0:
        for entry, tb in zip(entries, trimmable_bytes):
            if tb <= 0:
                continue
            target_drop = math.ceil(excess * (tb / total_trimmable))
            dropped = 0
            drop_idx = 0
            max_drop = len(entry["lines"]) - entry["min_keep"]
            while drop_idx < max_drop and dropped < target_drop:
                dropped += _utf8_bytes(entry["lines"][drop_idx]) + 1
                drop_idx += 1
            if drop_idx > 0:
                entry["lines"] = entry["lines"][drop_idx:]
                entry["reduced"] = True

    # Aggiustamento fine nel caso manchi qualche byte, sempre rispettando min_keep.
    text = mask_secrets(_assemble_logs_text(header_block, entries))
    while _utf8_bytes(text) > LOGS_LIMIT:
        # Trova il file con più byte trimmabili residui sopra min_keep
        best_idx = -1
        best_tb = 0
        for idx, entry in enumerate(entries):
            trimmable_count = len(entry["lines"]) - entry["min_keep"]
            if trimmable_count > 0:
                tb = sum(_utf8_bytes(ln) + 1 for ln in entry["lines"][:trimmable_count])
                if tb > best_tb:
                    best_tb = tb
                    best_idx = idx
        if best_idx < 0:
            break
        entry = entries[best_idx]
        entry["lines"].pop(0)
        entry["reduced"] = True
        text = mask_secrets(_assemble_logs_text(header_block, entries))

    troncato = any(entry["reduced"] for entry in entries)
    return text, {"bytes": _utf8_bytes(text), "troncato": troncato}
