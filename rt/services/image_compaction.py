"""Servizio di alleggerimento delle immagini: converte i PNG in assets/ e archivio/ in WebP."""
import json
import os
import re
from typing import Any, Dict, List, Optional, Tuple

from rt.core import archive, paths
from rt.core.lesson_lock import lesson_lock
from rt.core.lesson_paths import lesson_path
from rt.core.materials import _page_image
from rt.core.sources import load_sources
from rt.pipeline.add_images import get_descriptions_path, get_images_dir
from rt.storage import fs

_ARCHIVE_PAGE_PNG_RE = re.compile(r"^page-\d+-\d+\.png$", re.IGNORECASE)
_ARCHIVE_PAGE_JSON_RE = re.compile(r"^page-\d+\.json$", re.IGNORECASE)


def _webp_supported() -> bool:
    from PIL import features
    return bool(features.check("webp"))


def _existing_archive_dir() -> Optional[str]:
    arch = os.path.join(paths.data_dir(), "archivio")
    return arch if os.path.isdir(arch) and not os.path.islink(arch) else None


def _history_dirs(ldir: str) -> List[str]:
    history_dir = os.path.join(ldir, "history")
    if not fs.isdir(history_dir):
        return []
    return [
        os.path.join(history_dir, v)
        for v in fs.listdir(history_dir)
        if fs.isdir(os.path.join(history_dir, v))
    ]


def _lesson_list(lesson_dirs: Optional[List[str]]) -> List[str]:
    if lesson_dirs is not None:
        return lesson_dirs
    from rt.services import audio_compaction
    return audio_compaction.all_lessons_list(None)


def preview_compact_images(
    lesson_dirs: Optional[List[str]] = None,
    *,
    include_archive: Optional[bool] = None,
) -> Dict[str, int]:
    """Conta i PNG convertibili in WebP in assets/images e archivio/ e la loro dimensione."""
    if not _webp_supported():
        return {"immagini_png": 0, "bytes_immagini_png": 0}
    include_archive = (lesson_dirs is None) if include_archive is None else include_archive
    count = 0
    total_bytes = 0

    for ldir in _lesson_list(lesson_dirs):
        images_dir = get_images_dir(ldir)
        if not fs.isdir(images_dir):
            continue
        for name in fs.listdir(images_dir):
            if not name.lower().endswith(".png"):
                continue
            stem = os.path.splitext(name)[0]
            if fs.isfile(os.path.join(images_dir, stem + ".webp")):
                continue
            p = os.path.join(images_dir, name)
            if fs.isfile(p):
                count += 1
                total_bytes += fs.getsize(p)

    if include_archive:
        arch = _existing_archive_dir()
        if arch:
            for sha in os.listdir(arch):
                if len(sha) != 64:
                    continue
                entry = os.path.join(arch, sha)
                if not os.path.isdir(entry):
                    continue
                for name in os.listdir(entry):
                    if not _ARCHIVE_PAGE_PNG_RE.match(name):
                        continue
                    stem = os.path.splitext(name)[0]
                    if os.path.isfile(os.path.join(entry, stem + ".webp")):
                        continue
                    p = os.path.join(entry, name)
                    if os.path.isfile(p):
                        count += 1
                        total_bytes += os.path.getsize(p)

    return {"immagini_png": count, "bytes_immagini_png": total_bytes}


def _convert_png_bytes(old_bytes: bytes) -> Optional[bytes]:
    try:
        new_bytes, ext = _page_image(old_bytes)
    except Exception:
        return None
    if ext != ".webp" or len(new_bytes) >= len(old_bytes):
        return None
    return new_bytes


def _replace_image_refs(text: str, renamed: Dict[str, str]) -> str:
    for old_name, new_name in renamed.items():
        pattern = r"(?<![A-Za-z0-9_.-])((?:assets/images/)?)" + re.escape(old_name) + r"(?![A-Za-z0-9_.-])"
        text = re.sub(pattern, lambda m, n=new_name: m.group(1) + n, text)
    return text


def _write_fs_json(path: str, data: Any) -> None:
    tmp = path + ".tmp"
    with fs.open(tmp, "w", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2)
    fs.replace(tmp, path)


def _update_descriptions_json(path: str, renamed: Dict[str, str]) -> bool:
    if not fs.isfile(path):
        return False
    try:
        with fs.open(path, "r", encoding="utf-8") as stream:
            data = json.load(stream)
    except (OSError, ValueError):
        return False
    if not isinstance(data, dict):
        return False
    changed = False
    for entry in data.values():
        if not isinstance(entry, dict):
            continue
        fn = entry.get("filename")
        if not isinstance(fn, str):
            continue
        base = os.path.basename(fn)
        if base in renamed:
            prefix = fn[:len(fn) - len(base)]
            entry["filename"] = prefix + renamed[base]
            changed = True
    if changed:
        _write_fs_json(path, data)
    return changed


def _update_draft_json(path: str, renamed: Dict[str, str]) -> bool:
    if not fs.isfile(path):
        return False
    try:
        with fs.open(path, "r", encoding="utf-8") as stream:
            data = json.load(stream)
    except (OSError, ValueError):
        return False
    if not isinstance(data, dict):
        return False
    changed = False
    for unit in data.get("units") or []:
        if not isinstance(unit, dict):
            continue
        content = unit.get("content")
        if isinstance(content, str):
            updated = _replace_image_refs(content, renamed)
            if updated != content:
                unit["content"] = updated
                changed = True
    if changed:
        _write_fs_json(path, data)
    return changed


def _update_markdown_file(path: str, renamed: Dict[str, str]) -> bool:
    if not fs.isfile(path):
        return False
    try:
        with fs.open(path, "r", encoding="utf-8") as stream:
            text = stream.read()
    except (OSError, UnicodeDecodeError):
        return False
    updated = _replace_image_refs(text, renamed)
    if updated == text:
        return False
    tmp = path + ".tmp"
    with fs.open(tmp, "w", encoding="utf-8") as stream:
        stream.write(updated)
    fs.replace(tmp, path)
    return True


def _lesson_markdown_paths(ldir: str) -> List[str]:
    paths_seen: List[str] = []
    seen: set[str] = set()

    def add(p: str) -> None:
        norm = os.path.normpath(p)
        if norm not in seen and fs.isfile(p):
            seen.add(norm)
            paths_seen.append(p)

    if fs.isdir(ldir):
        for name in fs.listdir(ldir):
            if name.endswith(".md"):
                add(os.path.join(ldir, name))
    for name in ("rielaborato.md", "pre-elaborato.md"):
        add(lesson_path(ldir, name))
    for folder in _history_dirs(ldir):
        for name in fs.listdir(folder):
            if name.endswith(".md"):
                add(os.path.join(folder, name))
    return paths_seen


def _snapshot_manifest_matches(ldir: str) -> Tuple[Any, set[str], set[Tuple[str, str]]]:
    from rt.core.idempotency import compute_file_sha256, compute_source_fingerprint
    from rt.core.manifest import load_manifest

    manifest = load_manifest(ldir)
    src_matched: set[str] = set()
    art_matched: set[Tuple[str, str]] = set()
    if manifest is None:
        return None, src_matched, art_matched

    for phase in ("review", "build"):
        rec = manifest.phase_records.get(phase)
        if isinstance(rec, dict) and rec.get("source_fingerprint"):
            try:
                if rec["source_fingerprint"] == compute_source_fingerprint(ldir, phase):
                    src_matched.add(phase)
            except Exception:
                pass

    for phase, fname in (("rewrite", "draft.json"), ("build", "rielaborato.md")):
        rec = manifest.phase_records.get(phase)
        path = lesson_path(ldir, fname)
        if isinstance(rec, dict) and fs.isfile(path):
            art_fps = rec.get("artifact_fingerprints") or {}
            if fname in art_fps and art_fps[fname] == compute_file_sha256(path):
                art_matched.add((phase, fname))

    return manifest, src_matched, art_matched


def _sync_manifest_matches(
    ldir: str,
    manifest: Any,
    src_matched: set[str],
    art_matched: set[Tuple[str, str]],
) -> None:
    if manifest is None or (not src_matched and not art_matched):
        return
    from rt.core.idempotency import compute_file_sha256, compute_source_fingerprint
    from rt.core.manifest import save_manifest

    changed = False
    for phase in src_matched:
        rec = manifest.phase_records.get(phase)
        if isinstance(rec, dict):
            try:
                new_fp = compute_source_fingerprint(ldir, phase)
                if rec.get("source_fingerprint") != new_fp:
                    rec["source_fingerprint"] = new_fp
                    changed = True
            except Exception:
                pass
    for phase, fname in art_matched:
        rec = manifest.phase_records.get(phase)
        path = lesson_path(ldir, fname)
        if isinstance(rec, dict) and fs.isfile(path):
            art_fps = rec.setdefault("artifact_fingerprints", {})
            new_h = compute_file_sha256(path)
            if art_fps.get(fname) != new_h:
                art_fps[fname] = new_h
                changed = True
    if changed:
        save_manifest(manifest, ldir)


def _compact_lesson_images(ldir: str) -> Tuple[int, int]:
    if not _webp_supported():
        return 0, 0
    images_dir = get_images_dir(ldir)
    if not fs.isdir(images_dir):
        return 0, 0

    renamed: Dict[str, str] = {}
    converted = 0
    freed = 0

    for name in sorted(fs.listdir(images_dir)):
        if not name.lower().endswith(".png"):
            continue
        old_path = os.path.join(images_dir, name)
        if not fs.isfile(old_path):
            continue
        stem = os.path.splitext(name)[0]
        new_name = stem + ".webp"
        new_path = os.path.join(images_dir, new_name)
        if fs.isfile(new_path):
            continue
        with fs.open(old_path, "rb") as stream:
            old_bytes = stream.read()
        new_bytes = _convert_png_bytes(old_bytes)
        if new_bytes is None:
            continue
        tmp_path = new_path + ".tmp"
        with fs.open(tmp_path, "wb") as stream:
            stream.write(new_bytes)
        fs.replace(tmp_path, new_path)
        fs.remove(old_path)
        renamed[name] = new_name
        converted += 1
        freed += max(0, len(old_bytes) - len(new_bytes))

    if not renamed:
        return 0, 0

    manifest, src_matched, art_matched = _snapshot_manifest_matches(ldir)

    desc_paths = [get_descriptions_path(ldir)] + [
        os.path.join(h, "assets", "images", "descriptions.json") for h in _history_dirs(ldir)
    ]
    for desc_path in desc_paths:
        _update_descriptions_json(desc_path, renamed)

    draft_changed = False
    draft_paths = [lesson_path(ldir, "draft.json")] + [
        os.path.join(h, "draft.json") for h in _history_dirs(ldir)
    ]
    for idx, dpath in enumerate(draft_paths):
        if _update_draft_json(dpath, renamed) and idx == 0:
            draft_changed = True

    md_changed = False
    rielaborato_norm = os.path.normpath(lesson_path(ldir, "rielaborato.md"))
    for md_path in _lesson_markdown_paths(ldir):
        if _update_markdown_file(md_path, renamed) and os.path.normpath(md_path) == rielaborato_norm:
            md_changed = True

    if draft_changed or md_changed:
        _sync_manifest_matches(ldir, manifest, src_matched, art_matched)

    return converted, freed


def _compact_archive_entry(sha: str) -> Tuple[int, int, Dict[str, str]]:
    if not _webp_supported():
        return 0, 0, {}
    folder = archive.entry_dir(sha)
    if not os.path.isdir(folder):
        return 0, 0, {}

    renamed: Dict[str, str] = {}
    converted = 0
    freed = 0

    with archive.archive_lock(sha + "-extract"), archive.archive_lock(sha):
        for name in sorted(os.listdir(folder)):
            if not _ARCHIVE_PAGE_PNG_RE.match(name):
                continue
            old_path = os.path.join(folder, name)
            if not os.path.isfile(old_path):
                continue
            stem = os.path.splitext(name)[0]
            new_name = stem + ".webp"
            new_path = os.path.join(folder, new_name)
            if os.path.isfile(new_path):
                continue
            with open(old_path, "rb") as stream:
                old_bytes = stream.read()
            new_bytes = _convert_png_bytes(old_bytes)
            if new_bytes is None:
                continue
            tmp_path = new_path + ".tmp"
            with open(tmp_path, "wb") as stream:
                stream.write(new_bytes)
            os.replace(tmp_path, new_path)
            os.unlink(old_path)
            renamed[name] = new_name
            converted += 1
            freed += max(0, len(old_bytes) - len(new_bytes))

        if renamed:
            pages_path = os.path.join(folder, "pages.json")
            pages_data = archive.read_json(pages_path)
            if isinstance(pages_data, dict):
                changed = False
                for page in pages_data.get("pages") or []:
                    imgs = page.get("immagini")
                    if isinstance(imgs, list):
                        updated = [renamed.get(img, img) for img in imgs]
                        if updated != imgs:
                            page["immagini"] = updated
                            changed = True
                if changed:
                    archive.write_json(pages_path, pages_data)

            for fname in os.listdir(folder):
                if not _ARCHIVE_PAGE_JSON_RE.match(fname):
                    continue
                pjson = os.path.join(folder, fname)
                pdata = archive.read_json(pjson)
                if isinstance(pdata, dict) and isinstance(pdata.get("immagini"), list):
                    updated = [renamed.get(img, img) for img in pdata["immagini"]]
                    if updated != pdata["immagini"]:
                        pdata["immagini"] = updated
                        archive.write_json(pjson, pdata)

    return converted, freed, renamed


def _update_lesson_material_attachments(ldir: str, renamed_by_sha: Dict[str, Dict[str, str]]) -> None:
    if not renamed_by_sha:
        return
    mat_path = lesson_path(ldir, "material_attachments.json")
    if not fs.isfile(mat_path):
        return
    try:
        source_sha = {s.id: s.impronta for s in load_sources(ldir, include_removed=True, readonly=True) if s.impronta}
        with fs.open(mat_path, "r", encoding="utf-8") as stream:
            state = json.load(stream)
    except Exception:
        return
    if not isinstance(state, dict) or not source_sha:
        return

    changed = False

    def fix_items(items: Any) -> None:
        nonlocal changed
        if not isinstance(items, list):
            return
        for item in items:
            if not isinstance(item, dict) or not isinstance(item.get("immagini"), list):
                continue
            sha = source_sha.get(str(item.get("source_id") or ""))
            mapping = renamed_by_sha.get(sha or "")
            if not mapping:
                continue
            updated = [mapping.get(img, img) for img in item["immagini"]]
            if updated != item["immagini"]:
                item["immagini"] = updated
                changed = True

    for key in ("pages_by_unit", "pages_by_macro"):
        group = state.get(key)
        if isinstance(group, dict):
            for items in group.values():
                fix_items(items)
    for key in ("unplaced", "off_topic"):
        fix_items(state.get(key))

    if changed:
        _write_fs_json(mat_path, state)


def compact_images(
    lesson_dirs: Optional[List[str]] = None,
    *,
    include_archive: Optional[bool] = None,
    ctx=None,
) -> Dict[str, int]:
    """Converte in WebP le immagini PNG di assets/images/ e archivio/ aggiornando i riferimenti."""
    include_archive = (lesson_dirs is None) if include_archive is None else include_archive
    dirs = _lesson_list(lesson_dirs)
    converted_total = 0
    freed_total = 0
    renamed_by_sha: Dict[str, Dict[str, str]] = {}

    if include_archive:
        arch = _existing_archive_dir()
        if arch:
            for sha in sorted(os.listdir(arch)):
                if len(sha) != 64 or not os.path.isdir(os.path.join(arch, sha)):
                    continue
                if ctx:
                    ctx.check_cancelled()
                conv, freed, renamed = _compact_archive_entry(sha)
                converted_total += conv
                freed_total += freed
                if renamed:
                    renamed_by_sha[sha] = renamed

    for ldir in dirs:
        if ctx:
            ctx.check_cancelled()
        with lesson_lock(ldir):
            conv, freed = _compact_lesson_images(ldir)
            if renamed_by_sha:
                _update_lesson_material_attachments(ldir, renamed_by_sha)
        converted_total += conv
        freed_total += freed

    if converted_total > 0:
        from rt.services.lesson_service import clear_summary_cache
        clear_summary_cache()

    return {"immagini_convertite": converted_total, "bytes_liberati": freed_total}
