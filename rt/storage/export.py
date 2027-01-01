"""
rt.storage.export
Export su richiesta dei file di una lezione (rt export, GET /lessons/{id}/export): con le
lezioni nel database i Markdown finali non vivono più in una cartella da aprire, si
scaricano quando servono.

- scope "final": il Markdown finale (quello intitolato "[data] MATERIA - Titolo.md", o
  rielaborato.md se la lezione non ha ancora il file intitolato), "Errori concettuali.md"
  e le immagini che il Markdown richiama (assets/...), con gli stessi percorsi relativi,
  così i link continuano a funzionare;
- scope "all": tutti i file della lezione (testi, metadati, stato e media), con i nomi
  usati nel database (senza il prefisso _state/);
- scope "sources": solo le fonti attive, con il loro nome originale; l'audio è quello della
  lezione (unito, in m4a: un wav o flac si converte al volo).
Funziona allo stesso modo per le lezioni in cartella e per quelle nel database.

Il documento finale si usa se esiste ed è aggiornato (build VALID). Altrimenti, se la bozza
è pronta (prepare, outline e rewrite VALID), si esporta l'anteprima: lo stesso Markdown che
il build scriverebbe ora (rt.pipeline.build.render_lesson_documents), con "(anteprima)" nel
nome dei file e un LEGGIMI che lo spiega. Senza bozza pronta resta il documento finale
superato, se c'è.
"""
import io
import hashlib
import json
import os
import re
import zipfile
import tempfile
from typing import Callable, Dict, Iterable, List, Optional, Tuple, Union

from rt.storage import fs

SCOPES = ("final", "all", "sources", "debug")
DEBUG_TEXT_EXTENSIONS = frozenset({
    ".txt", ".md", ".json", ".jsonl", ".yaml", ".yml", ".log", ".csv", ".tsv", ".html",
})
ERRORS_FILE = "Errori concettuali.md"
_TITLED_MD = re.compile(r"^\[\d{4}-\d{2}-\d{2}\] .+\.md$")
_MD_LINK = re.compile(r"!?\[[^\]]*\]\(<?([^)>\s]+)>?(?:\s+\"[^\"]*\")?\)|<img[^>]+src=\"([^\"]+)\"")


PREVIEW_SUFFIX = " (anteprima)"
PREVIEW_README = "LEGGIMI - anteprima.txt"
PREVIEW_README_TEXT = (
    "Questo archivio contiene un'ANTEPRIMA della lezione, non il documento finale.\n\n"
    "Il documento è stato generato dalla bozza attuale, con le decisioni della revisione prese "
    "finora e le immagini aggiunte, ma non è ancora stato confermato come documento finale "
    "(fase Documento). Quando lo crei, il documento finale sarà uguale a questa anteprima, "
    "salvo modifiche successive.\n"
)
_NOT_READY = "La lezione non ha ancora una bozza pronta né un documento finale: completa prima la rielaborazione."

# Contenuto da esportare: percorso da leggere con rt.storage.fs, oppure i byte già pronti.
Source = Union[str, bytes]


class ExportError(ValueError):
    pass


def export_mode(lesson_dir: str, names: Optional[Dict[str, str]] = None) -> str:
    """"final" (documento finale aggiornato), "preview" (anteprima dalla bozza),
    "stale" (solo un documento finale superato) oppure "none"."""
    from rt.core.idempotency import PhaseStatus, check_phase_status
    names = lesson_file_names(lesson_dir) if names is None else names
    has_final = final_markdown_name(names) is not None
    if has_final and check_phase_status(lesson_dir, "build")[0] == PhaseStatus.VALID:
        return "final"
    if check_phase_status(lesson_dir, "rewrite")[0] == PhaseStatus.VALID:
        return "preview"
    return "stale" if has_final else "none"


def _preview_documents(lesson_dir: str) -> Tuple[str, bytes, bytes]:
    """(nome del Markdown, Markdown, Errori concettuali) dell'anteprima."""
    from rt.core.encoding import fix_mojibake
    from rt.pipeline.build import render_lesson_documents
    docs = render_lesson_documents(lesson_dir)
    name = docs["named_filename"][:-len(".md")] + PREVIEW_SUFFIX + ".md"
    return (name, fix_mojibake(docs["rielaborato"]).encode("utf-8"),
            fix_mojibake(docs["errori_concettuali"]).encode("utf-8"))


def lesson_file_names(lesson_dir: str) -> Dict[str, str]:
    """Nome nella lezione -> percorso da passare a rt.storage.fs (DB o cartella)."""
    if fs.is_db_lesson(lesson_dir):
        return {row["name"]: os.path.join(lesson_dir, str(row["name"])) for row in fs.lesson_files(lesson_dir)}
    if not os.path.isdir(lesson_dir):
        raise ExportError(f"Lezione non trovata: {lesson_dir}")
    from rt.storage.migrate import plan_lesson
    return dict(plan_lesson(lesson_dir).files)


def final_markdown_name(names: Dict[str, str]) -> Optional[str]:
    titled = sorted(n for n in names if "/" not in n and _TITLED_MD.match(n))
    if titled:
        return titled[-1]
    return "rielaborato.md" if "rielaborato.md" in names else None


COMPRESSED_EXTENSIONS = frozenset({
    ".m4a", ".mp3", ".aac", ".ogg", ".opus", ".flac", ".mp4", ".m4v", ".mov", ".webm",
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".pdf", ".zip", ".docx", ".pptx", ".xlsx", ".gz",
})


def _read(path: str) -> bytes:
    with fs.open(path, "rb") as f:
        return f.read()


def referenced_assets(markdown: str, names: Dict[str, str]) -> List[str]:
    out = []
    for m in _MD_LINK.finditer(markdown):
        ref = (m.group(1) or m.group(2) or "").split("#", 1)[0]
        if not ref or "://" in ref or ref.startswith("/"):
            continue
        ref = os.path.normpath(ref).replace(os.sep, "/")
        if ref in names and ref not in out:
            out.append(ref)
    return out


def is_preview(lesson_dir: str) -> bool:
    """True se l'export della lezione è un'anteprima e non il documento finale."""
    return export_mode(lesson_dir) == "preview"


def collect(lesson_dir: str, scope: str = "final") -> List[Tuple[str, Source]]:
    """(nome relativo nell'export, percorso di lettura o contenuto) dei file da esportare."""
    if scope not in SCOPES:
        raise ExportError(f"Ambito di export sconosciuto: {scope} (usa {', '.join(SCOPES)})")
    if scope == "sources":
        return _collect_sources(lesson_dir)
    if scope == "debug":
        return _collect_debug(lesson_dir)
    from rt.services.documents_service import flush_pending_documents
    flush_pending_documents(lesson_dir, only_if_final_exists=True)
    if scope == "all":
        from rt.services.board_service import flush_path
        flush_path(lesson_dir)
    names = lesson_file_names(lesson_dir)
    mode = export_mode(lesson_dir, names)
    if scope == "all":
        items: List[Tuple[str, Source]] = sorted(names.items())
        if mode == "preview":
            md_name, markdown, _errors = _preview_documents(lesson_dir)
            items += [(md_name, markdown), (PREVIEW_README, PREVIEW_README_TEXT.encode("utf-8"))]
        return items
    if mode == "none":
        raise ExportError(_NOT_READY)
    if mode == "preview":
        md_name, markdown, errors = _preview_documents(lesson_dir)
        picked: List[Tuple[str, Source]] = [(md_name, markdown), (ERRORS_FILE, errors)]
        assets = referenced_assets(markdown.decode("utf-8", errors="replace"), names)
        return picked + [(n, names[n]) for n in assets] + [(PREVIEW_README, PREVIEW_README_TEXT.encode("utf-8"))]
    final = final_markdown_name(names)
    picked_names = [final]
    if ERRORS_FILE in names:
        picked_names.append(ERRORS_FILE)
    markdown_text = _read(names[final]).decode("utf-8", errors="replace")
    picked_names += referenced_assets(markdown_text, names)
    return [(n, names[n]) for n in picked_names]


def _collect_debug(lesson_dir: str) -> List[Tuple[str, Source]]:
    """Pacchetto diagnostico testuale della lezione (zero media, segreti mascherati)."""
    from datetime import datetime
    from rt.core import paths
    from rt.core.idempotency import PROCESSOR_VERSIONS, check_phase_status
    from rt.core.lesson_paths import lesson_path
    from rt.core.sources import load_sources
    from rt.core.version import get_current_version, get_update_channel
    from rt.services.debug_bundle import (
        _collect_worker_log_section,
        _lesson_meta,
        collect_lesson_jobs_data,
        collect_lesson_llm_calls,
        mask_secrets,
        system_info_lines,
    )
    from rt.services.lesson_service import lesson_id_for_dir

    def masked_bytes(text: str) -> bytes:
        return mask_secrets(text).encode("utf-8")

    names = lesson_file_names(lesson_dir)
    lid = lesson_id_for_dir(lesson_dir)

    try:
        sources = load_sources(lesson_dir, include_removed=True, readonly=True)
    except Exception:
        sources = []
    source_paths = {
        s.file.replace(os.sep, "/").lstrip("./")
        for s in sources
        if getattr(s, "file", None)
    }

    items: List[Tuple[str, Source]] = []
    included_paths: set = set()
    for rel, src in sorted(names.items()):
        rel_norm = rel.replace(os.sep, "/").lstrip("./")
        if rel_norm in source_paths or fs.is_media_name(rel_norm) or rel_norm.startswith("history/"):
            continue  # le versioni precedenti duplicano i file correnti: restano fuori
        ext = os.path.splitext(rel_norm)[1].lower()
        if ext in COMPRESSED_EXTENSIONS or ext not in DEBUG_TEXT_EXTENSIONS:
            continue
        content = _read(src).decode("utf-8", errors="replace")
        items.append((rel_norm, masked_bytes(content)))
        included_paths.add(rel_norm)

    # Stato pipeline, versioni e metadati della lezione
    phases_out = {}
    for phase in ("prepare", "outline", "rewrite", "review", "build"):
        try:
            st, detail = check_phase_status(lesson_dir, phase)
            phases_out[phase] = {"status": getattr(st, "value", str(st)), "detail": detail}
        except Exception as exc:
            phases_out[phase] = {"status": "error", "detail": str(exc)}

    try:
        mode = export_mode(lesson_dir, names)
    except Exception:
        mode = "unknown"

    meta_out = _lesson_meta(lid, lesson_dir) if lid is not None else None
    pipeline_status = {
        "lesson_id": lid,
        "folder_name": os.path.basename(os.path.normpath(lesson_dir)),
        "storage": "db" if fs.is_db_lesson(lesson_dir) else "folder",
        "export_mode": mode,
        "processor_versions": dict(PROCESSOR_VERSIONS),
        "phases": phases_out,
        "lesson_meta": meta_out,
    }
    items.append(("debug/phase_statuses.json", masked_bytes(json.dumps(pipeline_status, ensure_ascii=False, indent=2, default=str))))

    # Metadati delle fonti (MAI il contenuto)
    sources_meta = []
    for s in sources:
        src_path = os.path.join(lesson_dir, s.file)
        size_bytes = None
        try:
            if fs.isfile(src_path):
                size_bytes = fs.getsize(src_path)
        except OSError:
            size_bytes = None
        sources_meta.append({
            "id": s.id,
            "name": os.path.basename(s.file),
            "file": s.file,
            "tipo": s.tipo,
            "size_bytes": size_bytes,
            "hash": s.impronta,
            "pagine": s.pagine,
            "ordine": s.ordine,
            "aggiunta_il": s.aggiunta_il,
            "rimossa_il": s.rimossa_il,
            "estrai": s.estrai,
            "uso": s.uso,
            "affidabilita": s.affidabilita,
            "nota": s.nota,
            "parti": [p.model_dump() for p in s.parti] if s.parti else None,
        })
    items.append(("debug/sources_metadata.json", masked_bytes(json.dumps(sources_meta, ensure_ascii=False, indent=2))))

    # Storico job + eventi ed errori
    jobs_data = collect_lesson_jobs_data(lesson_dir, lid)
    items.append(("debug/jobs.json", masked_bytes(json.dumps(jobs_data, ensure_ascii=False, indent=2, default=str))))

    job_ids = [j["id"] for j in jobs_data if j.get("id")]
    worker_excerpt = _collect_worker_log_section(lesson_dir, job_ids)
    items.append(("debug/worker.log", masked_bytes(worker_excerpt + "\n")))

    # Righe llm_calls dal database (JSONL)
    llm_rows = collect_lesson_llm_calls(lesson_dir, lid)
    llm_jsonl = "\n".join(json.dumps(row, ensure_ascii=False, default=str) for row in llm_rows)
    if llm_jsonl:
        llm_jsonl += "\n"
    items.append(("debug/llm_calls.jsonl", masked_bytes(llm_jsonl)))

    # Informazioni di sistema (senza segreti)
    items.append(("debug/system_info.txt", masked_bytes("\n".join(system_info_lines()) + "\n")))

    # LEGGIMI con versione di RT e data
    try:
        root = paths.project_root()
        version = get_current_version(root)
        channel = get_update_channel()
    except Exception:
        version, channel = "?", "?"
    now_local = datetime.now().astimezone()
    leggimi = (
        f"Pacchetto di debug RT {version} (canale {channel})\n"
        f"Esportato il: {now_local.isoformat(timespec='seconds')}\n"
        f"Lezione: {_short_debug_title(lesson_dir)} (id={lid if lid is not None else '-'})\n\n"
        "Questo archivio contiene esclusivamente file di testo utili alla diagnostica "
        "(metadati, trascrizione, scaletta, bozza, documento finale, stato pipeline, "
        "log della lezione, storico dei job, chiamate LLM, elenco delle fonti senza contenuto "
        "e domande di recall), con chiavi API e token mascherati.\n"
        "Nessun file audio, immagine o documento media originale è incluso.\n"
    )
    if "LEGGIMI.txt" not in included_paths:
        items.insert(0, ("LEGGIMI.txt", masked_bytes(leggimi)))
    else:
        items.insert(0, ("debug/LEGGIMI.txt", masked_bytes(leggimi)))

    return items


def _short_debug_title(lesson_dir: str) -> str:
    try:
        from rt.core.lesson_paths import lesson_path
        from rt.core.state import read_info_yaml
        info = read_info_yaml(lesson_path(lesson_dir, "info.yaml"))
        raw = str((info or {}).get("titolo") or "").strip()
    except Exception:
        raw = ""
    if not raw:
        raw = os.path.basename(os.path.normpath(lesson_dir))
    cleaned = "".join(c for c in raw if c not in '/\\:*?"<>|').strip()
    cleaned = " ".join(cleaned.split())
    if len(cleaned) > 60:
        cleaned = cleaned[:60].rstrip(" -_.")
    return cleaned or "lezione"


def _collect_sources(lesson_dir: str) -> List[Tuple[str, Source]]:
    """Fonti attive nell'ordine delle Fonti: un solo audio (quello che suona il player) e
    gli altri file con il loro nome. Le fonti tolte non ci sono."""
    from rt.core.sources import load_sources
    from rt.services.lesson_service import lesson_audio_file
    items: List[Tuple[str, Source]] = []
    used: set = set()

    def add(name: str, src: Source) -> None:
        stem, ext = os.path.splitext(name)
        candidate, n = name, 2
        while candidate in used:
            candidate, n = f"{stem} ({n}){ext}", n + 1
        used.add(candidate)
        items.append((candidate, src))

    sources = load_sources(lesson_dir)
    audio = lesson_audio_file(lesson_dir)
    if audio:
        add(*_light_audio(audio, sources))
    for s in sources:
        if s.tipo == "audio" and s.parti and len(s.parti) > 1:
            parti_lines = [f"{i}. {p.nome}" for i, p in enumerate(s.parti, 1)]
            parti_content = "\n".join(parti_lines) + "\n"
            add("parti.txt", parti_content.encode("utf-8"))
    for source in sources:
        if source.tipo == "audio":
            continue
        path = os.path.join(lesson_dir, source.file)
        if fs.isfile(path):
            add(os.path.basename(source.file), path)
    if not items:
        raise ExportError("La lezione non ha fonti da scaricare.")
    return items


def _light_audio(audio: str, sources) -> Tuple[str, Source]:
    """(nome, contenuto) dell'audio della lezione in m4a."""
    audio_sources = [s for s in sources if s.tipo == "audio"]
    name = os.path.basename(audio_sources[0].file) if len(audio_sources) == 1 else "audio completo.m4a"
    stem, ext = os.path.splitext(name)
    if os.path.splitext(audio)[1].lower() not in (".wav", ".flac", ".aif", ".aiff"):
        return f"{stem}{os.path.splitext(audio)[1]}", audio
    from rt.pipeline.setup import transcode_audio_for_storage
    with tempfile.TemporaryDirectory(prefix="rt-export-audio-") as tmp:
        out = os.path.join(tmp, "audio.m4a")
        if transcode_audio_for_storage(audio, out):
            with open(out, "rb") as f:
                return f"{stem}.m4a", f.read()
    return f"{stem}{os.path.splitext(audio)[1]}", audio


def final_markdown(lesson_dir: str) -> Tuple[str, bytes]:
    """(nome del file, contenuto) del Markdown da scaricare: il documento finale se
    aggiornato, altrimenti l'anteprima dalla bozza (nome con "(anteprima)")."""
    from rt.services.documents_service import flush_pending_documents
    flush_pending_documents(lesson_dir, only_if_final_exists=True)
    names = lesson_file_names(lesson_dir)
    mode = export_mode(lesson_dir, names)
    if mode == "none":
        raise ExportError(_NOT_READY)
    if mode == "preview":
        md_name, markdown, _errors = _preview_documents(lesson_dir)
        return md_name, markdown
    final = final_markdown_name(names)
    return final, _read(names[final])


def zip_name(lesson_dir: str, scope: str = "all") -> str:
    """Nome dell'archivio: con "(anteprima)" se non contiene il documento finale."""
    base = os.path.basename(os.path.normpath(lesson_dir))
    if scope == "sources":
        return f"{base} - fonti.zip"
    if scope == "debug":
        return f"{_short_debug_title(lesson_dir)}-debug.zip"
    from rt.services.documents_service import flush_pending_documents
    flush_pending_documents(lesson_dir, only_if_final_exists=True)
    return f"{base}{PREVIEW_SUFFIX if is_preview(lesson_dir) else ''}.rt"


def _write_source(out, src: Source) -> None:
    if isinstance(src, bytes):
        out.write(src)
        return
    real = fs.real_path(src)
    if real is None:
        out.write(_read(src))
        return
    with open(real, "rb") as f:
        while True:
            chunk = f.read(1 << 20)
            if not chunk:
                break
            out.write(chunk)


def export_to_dir(lesson_dir: str, out_dir: str, scope: str = "final") -> List[str]:
    """Scrive i file in <out_dir>/<nome lezione>/ e restituisce i percorsi scritti."""
    base = os.path.join(os.path.abspath(os.path.expanduser(out_dir)), os.path.basename(os.path.normpath(lesson_dir)))
    written = []
    for rel, src in collect(lesson_dir, scope):
        target = os.path.join(base, *rel.split("/"))
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as out:
            _write_source(out, src)
        written.append(target)
    return written


def export_zip(lesson_dir: str, scope: str = "final", study: bool = False) -> bytes:
    """Archivio zip con i file nella cartella <nome lezione>/."""
    buf = io.BytesIO()
    _export_zip_into(lesson_dir, scope, buf, study=study)
    return buf.getvalue()


def export_zip_to_tempfile(lesson_dir: str, scope: str = "final", study: bool = False) -> str:
    """Build a large ZIP on disk so FastAPI can stream it without buffering all media."""
    with tempfile.NamedTemporaryFile(prefix="rt-export-", suffix=".zip", delete=False) as output:
        path = output.name
        try:
            _export_zip_into(lesson_dir, scope, output, study=study)
        except BaseException:
            os.unlink(path)
            raise
    return path


def _export_zip_into(lesson_dir: str, scope: str, buf, study: bool = False) -> None:
    folder = os.path.basename(os.path.normpath(lesson_dir))
    items = collect(lesson_dir, scope)
    units = None
    if scope == "all" and study:
        from rt.services.lesson_service import lesson_id_for_dir
        from rt.services.study_progress_service import list_units
        lid = lesson_id_for_dir(lesson_dir)
        units = list_units(lid) if lid is not None else []
    _write_zip(folder, items, scope, buf, units, snapshot=False)


def write_lesson_snapshot(folder: str, items: Iterable[Tuple[str, Source]], units: Optional[list[dict]], output) -> None:
    """Scrive un .rt da byte e percorsi reali, senza calcolare anteprime o aggiornare documenti."""
    _write_zip(folder, items, "all", output, units, snapshot=True)


def _write_zip(folder: str, items, scope: str, buf, units, *, snapshot: bool) -> None:
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        entries = []
        for rel, src in items:
            name = f"{folder}/{rel}"
            # Audio, immagini e PDF sono già compressi: ricomprimerli costa minuti e non riduce nulla.
            stored = snapshot or os.path.splitext(rel)[1].lower() in COMPRESSED_EXTENSIONS
            method = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
            real = None
            if isinstance(src, str):
                real = src if snapshot else fs.real_path(src)
            digest = hashlib.sha256()
            if real is not None:
                # Una sola lettura del file, a pezzi: copia nello zip e impronta insieme.
                info = zipfile.ZipInfo.from_file(real, name)
                info.compress_type = method
                size = 0
                with open(real, "rb") as f, zf.open(info, "w", force_zip64=True) as out:
                    while chunk := f.read(1 << 20):
                        out.write(chunk)
                        digest.update(chunk)
                        size += len(chunk)
            else:
                payload = src if isinstance(src, bytes) else _read(src)
                zf.writestr(name, payload, compress_type=method)
                digest.update(payload)
                size = len(payload)
            if scope == "all" and (snapshot or (rel != PREVIEW_README and not rel.endswith(PREVIEW_SUFFIX + ".md"))):
                entries.append({"path": rel, "size": size, "sha256": digest.hexdigest()})
        if scope == "all":
            manifest = {"format": "rt-lesson", "version": 1, "scope": "all", "files": entries}
            if units is not None:
                manifest["study"] = [{**row, "status_at": row["status_at"].isoformat() if row["status_at"] else None,
                    "last_read_at": row["last_read_at"].isoformat() if row["last_read_at"] else None}
                    for row in units]
            zf.writestr(f"{folder}/rt-export.json", json.dumps(manifest, ensure_ascii=False))


def many_export_filename(name: str, fmt: str) -> str:
    """Nome del download di gruppo, senza separatori o caratteri riservati."""
    base = "".join(c for c in name if c not in '/\\:*?"<>|').strip() or "lezioni"
    return f"{base}{' - archivi' if fmt == 'zip' else ' - fonti' if fmt == 'sources' else ''}.zip"


def export_many_to_tempfile(lesson_dirs: List[str], fmt: str,
                            progress: Optional[Callable[[int, int, str], None]] = None,
                            study: bool = False) -> Tuple[str, int]:
    """Un gruppo di lezioni in un solo ZIP (percorso, lezioni incluse).

    markdown: il documento finale di ogni lezione che ne ha uno aggiornato (le altre si
    saltano, come il download da Option nell'elenco); zip: l'archivio completo di ogni
    lezione (scope all), ciascuno come file .zip reimportabile da «Importa lezioni da ZIP»;
    sources: le fonti di ogni lezione in una cartella col suo nome (le lezioni senza fonti
    si saltano).
    """
    if fmt not in ("markdown", "zip", "sources"):
        raise ExportError(f"Formato sconosciuto: {fmt} (usa markdown, zip o sources)")
    included = 0
    used: set = set()

    def unique(name: str) -> str:
        stem, ext = os.path.splitext(name)
        candidate, n = name, 2
        while candidate in used:
            candidate, n = f"{stem} ({n}){ext}", n + 1
        used.add(candidate)
        return candidate

    with tempfile.NamedTemporaryFile(prefix="rt-export-many-", suffix=".zip", delete=False) as output:
        path = output.name
    try:
        # Gli archivi delle lezioni sono già compressi: dentro l'archivio del gruppo si salvano così.
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED if fmt == "markdown" else zipfile.ZIP_STORED) as zf:
            for index, lesson_dir in enumerate(lesson_dirs):
                if progress:
                    progress(index, len(lesson_dirs), lesson_dir)
                if fmt == "markdown":
                    from rt.services.documents_service import flush_pending_documents
                    flush_pending_documents(lesson_dir, only_if_final_exists=True)
                    names = lesson_file_names(lesson_dir)
                    if export_mode(lesson_dir, names) != "final":
                        continue
                    final = final_markdown_name(names)
                    zf.writestr(unique(final), _read(names[final]))
                elif fmt == "sources":
                    try:
                        files = _collect_sources(lesson_dir)
                    except ExportError:
                        continue
                    folder = unique(os.path.basename(os.path.normpath(lesson_dir)))
                    for rel, src in files:
                        real = None if isinstance(src, bytes) else fs.real_path(src)
                        if real is not None:
                            zf.write(real, f"{folder}/{rel}")
                        else:
                            zf.writestr(f"{folder}/{rel}", src if isinstance(src, bytes) else _read(src))
                else:
                    single = export_zip_to_tempfile(lesson_dir, "all", study=study)
                    try:
                        zf.write(single, unique(zip_name(lesson_dir)))
                    finally:
                        os.unlink(single)
                included += 1
        if not included:
            raise ExportError("Nessuna lezione del gruppo ha un documento finale aggiornato."
                              if fmt == "markdown" else "Nessuna lezione del gruppo ha fonti da scaricare."
                              if fmt == "sources" else "Nessuna lezione da esportare.")
    except BaseException:
        os.unlink(path)
        raise
    return path, included
