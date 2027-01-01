"""Consultazione dell'archivio e delle lezioni che ne usano i file."""
import logging
import os
import subprocess

from rt.core import archive
from rt.core.sources import load_sources


def usage_index():
    """Costruisce un indice {impronta: [usage, ...]} in un solo passaggio sulle lezioni."""
    from rt.services.archive_backfill import lesson_directories
    from rt.services.lesson_service import lesson_id_for_dir
    from rt.core.state import read_info_yaml
    from rt.core.lesson_paths import lesson_path
    from rt.pipeline.add_images import load_image_descriptions
    from rt.storage import fs

    alias_map = archive.read_json(os.path.join(archive.archive_dir(), 'alias.json'), {})
    index = {}

    from rt.db.sync import is_sample_info
    for directory in lesson_directories():
        info_path = lesson_path(directory, 'info.yaml')
        if not fs.isfile(info_path):
            continue  # lezione registrata ma senza info.yaml: non blocca l'archivio
        info = read_info_yaml(info_path)
        if is_sample_info(info):
            continue
        titolo = info.get('titolo') or info.get('argomenti') or os.path.basename(directory)
        data = str(info.get('data') or '')
        materia = info.get('materia') or ''

        sources_by_sha = {}
        for s in load_sources(directory):
            if s.impronta:
                canonical = alias_map.get(s.impronta, s.impronta)
                sources_by_sha.setdefault(canonical, []).append(s)

        descriptions = load_image_descriptions(directory)
        images_by_sha = set()
        for h, desc in descriptions.items():
            if h not in sources_by_sha:
                fn = desc.get('filename', '')
                if fn and fs.isfile(os.path.join(directory, fn)):
                    images_by_sha.add(h)

        all_shas = set(sources_by_sha.keys()) | images_by_sha
        if not all_shas:
            continue

        try:
            lid = lesson_id_for_dir(directory)
        except Exception:
            lid = None
        for sha in all_shas:
            if sha in sources_by_sha:
                srcs = sources_by_sha[sha]
                pages = None if any(s.pagine is None for s in srcs) else sorted({n for s in srcs for n in s.pagine})
            else:
                pages = None
            index.setdefault(sha, []).append({
                'lezione_id': lid,
                'titolo': titolo,
                'data': data,
                'pagine': pages,
                'materia': materia,
            })

    for sha, usages in index.items():
        usages.sort(key=lambda u: (u['data'], u['lezione_id'] or 0))

    return index


def archive_usages(sha, index=None):
    if index is not None:
        return index.get(sha, [])
    return usage_index().get(sha, [])


def continuation(meta, usages):
    total = meta.get('pagine_totali')
    if meta['tipo'] != 'slide' or not total or not usages or any(u['pagine'] is None for u in usages):
        return None
    last = max((n for u in usages for n in u['pagine']), default=0)
    return f'{last + 1}–{total}' if 0 < last < total else None


def lookup(hashes, index=None):
    index = usage_index() if index is None else index
    results = {}
    for sha in hashes:
        meta = archive.find(sha)
        if meta is None:
            results[sha] = None
            continue
        usages = index.get(meta['impronta'], [])
        results[sha] = {'impronta': meta['impronta'], 'pagine_totali': meta.get('pagine_totali'),
            'usate': usages, 'da_continuare': continuation(meta, usages), 'estrai': default_mode(meta)}
    return results


def default_mode(meta):
    from rt.core.source_options import default_extraction
    try:
        return default_extraction(meta['nome'], archive.original_path(meta['impronta']))
    except (OSError, ValueError, KeyError):
        return default_extraction(meta.get('nome', ''))


PREVIEW_LIMIT = 20_000


def _document_preview(path, name):
    """Pagine totali e testo iniziale (prime pagine unite con riga vuota, max 20.000 caratteri)."""
    from rt.core.materials import _document_pages
    from rt.core.source_options import TEXT_DOCUMENTS
    from rt.storage import fs

    suffix = os.path.splitext(name or path)[1].lower()
    if suffix not in TEXT_DOCUMENTS:
        return None
    with fs.materialize(path) as real:
        pages = list(_document_pages(real))
    chunks = []
    length = 0
    for text, *_ in pages:
        if not text:
            continue
        if chunks:
            length += 2
        chunks.append(text)
        length += len(text)
        if length >= PREVIEW_LIMIT:
            break
    return len(pages), '\n\n'.join(chunks)[:PREVIEW_LIMIT]


def inspect_upload(path, name):
    """Pagine, modalità predefinita ed eventuale anteprima testo di un file (popup di import)."""
    from rt.core.materials import page_count
    from rt.core.source_options import default_extraction

    preview = None
    try:
        doc_info = _document_preview(path, name)
        if doc_info is not None:
            total, preview = doc_info
        else:
            total = page_count(path)
    except Exception:
        total = None
    ready = False
    if name.lower().endswith('.pptx'):
        from rt.core.idempotency import compute_file_sha256
        from rt.core.materials import slide_preview_path
        try:
            ready = os.path.isfile(slide_preview_path(compute_file_sha256(path)))
        except (OSError, ValueError):
            ready = False
    return {'pagine_totali': total, 'estrai': default_extraction(name, path), 'anteprima': preview,
            'slide_pronte': ready}


def require_entry(sha):
    from rt.services.errors import NotFound
    try:
        meta = archive.find(sha)
    except ValueError:
        meta = None
    if meta is None:
        raise NotFound('archive_not_found', 'File non trovato.')
    return meta


def _entry_version(sha):
    folder = archive.entry_dir(sha)
    pages_path = os.path.join(folder, 'pages.json')
    meta_path = os.path.join(folder, 'meta.json')
    target = pages_path if os.path.isfile(pages_path) else meta_path
    try:
        return int(os.path.getmtime(target))
    except OSError:
        return 0


def _audio_duration(meta):
    """Durata dell'audio: quella della trascrizione o, se manca, letta una volta dal file e salvata."""
    if meta.get('tipo') != 'audio' or meta.get('durata_s') or meta.get('durata_ignota'):
        return meta.get('durata_s')
    from rt.core.media_tools import audio_duration
    sha = meta['impronta']
    try:
        duration = audio_duration(archive.original_path(sha))
    except (OSError, subprocess.TimeoutExpired):
        return None  # file o ffmpeg mancanti: si riprova alla prossima lettura
    except (ValueError, subprocess.SubprocessError):
        logging.getLogger(__name__).warning('Durata audio non leggibile: %s', sha[:12])
        archive.save_meta(sha, {'durata_ignota': True})
        return None
    archive.save_meta(sha, {'durata_s': duration})
    return duration


def audio_file(sha):
    from rt.services.audio_service import playable_audio
    from rt.services.errors import NotFound
    meta = require_entry(sha)
    path = archive.original_path(meta['impronta'])
    if meta['tipo'] != 'audio' or not os.path.isfile(path):
        raise NotFound('archive_audio_not_found', 'Audio non disponibile.')
    return playable_audio(path)


def row(meta, usages=None, index=None):
    if usages is None:
        usages = index.get(meta['impronta'], []) if index is not None else archive_usages(meta['impronta'])
    return {**{key: meta.get(key) for key in ('impronta', 'nome', 'tipo', 'pagine_totali', 'dimensione')},
        'durata_s': _audio_duration(meta),
        'aggiunto_il': meta.get('aggiunto_il') or '',
        'materie': sorted({u['materia'] for u in usages if u['materia']}),
        'usi': len(usages),
        'lezioni': [{'id': u['lezione_id'], 'titolo': u['titolo'], 'data': u['data'], 'materia': u.get('materia', ''), 'pagine': u['pagine']} for u in usages],
        'da_continuare': continuation(meta, usages),
        'versione': _entry_version(meta['impronta'])}


def list_entries(materia=None, tipo=None, q=None, index=None):
    index = usage_index() if index is None else index
    entries = []
    arch_dir = archive.archive_dir()
    needle = q.casefold() if q else None
    if os.path.isdir(arch_dir):
        for sha in os.listdir(arch_dir):
            if len(sha) != 64:
                continue
            meta = archive.load_meta(sha)
            if not meta or (tipo and meta['tipo'] != tipo):
                continue
            usages = index.get(meta['impronta'], [])
            if needle and not archive.matches(meta, q) and not any(needle in (u.get('titolo') or '').casefold() for u in usages):
                continue
            item = row(meta, usages=usages, index=index)
            if materia and materia not in item['materie']:
                continue
            entries.append((meta['aggiunto_il'], item))
    return [item for _, item in sorted(entries, key=lambda e: e[0], reverse=True)]


def summary(materia=None, index=None):
    if materia:
        entries = list_entries(materia=materia, index=index)
        return {'file': len(entries), 'da_continuare': sum(bool(e['da_continuare']) for e in entries)}
    index = usage_index() if index is None else index
    arch_dir = archive.archive_dir()
    count = 0
    to_continue = 0
    if os.path.isdir(arch_dir):
        for sha in os.listdir(arch_dir):
            if len(sha) != 64:
                continue
            meta = archive.load_meta(sha)
            if not meta:
                continue
            count += 1
            usages = index.get(meta['impronta'], [])
            if continuation(meta, usages):
                to_continue += 1
    return {'file': count, 'da_continuare': to_continue}


def detail(sha, index=None):
    from pathlib import Path
    meta = require_entry(sha)
    sha = meta['impronta']
    usages = index.get(sha, []) if index is not None else archive_usages(sha)
    pages = archive.read_json(os.path.join(archive.entry_dir(sha), 'pages.json'), {}).get('pages', [])
    by_page = []
    for page in pages:
        n = page['numero']
        if n in meta.get('eliminate', []):
            continue
        used = [u for u in usages if u['pagine'] is None or n in u['pagine']]
        by_page.append({'numero': n, 'ignorata': n in meta.get('ignorate', []),
                        'lezione_id': used[-1]['lezione_id'] if used else None})
    transcript = ''
    if meta['tipo'] == 'audio':
        for path in sorted(Path(archive.entry_dir(sha)).glob('trascrizione-*.json'), key=lambda p: p.stat().st_mtime, reverse=True):
            data = archive.read_json(str(path), {})
            transcript = '\n'.join(s.get('text_raw', s.get('text', '')) for s in data.get('segments', [])[:5])
            if transcript:
                break
    return {**row(meta, usages=usages), 'pagine': by_page,
        'trascrizione_inizio': transcript}


def image_path(sha, n):
    from rt.services.errors import NotFound
    meta = require_entry(sha)
    if n in meta.get('eliminate', []):
        raise NotFound('page_not_found', 'Pagina non trovata.')
    pages = archive.read_json(os.path.join(archive.entry_dir(meta['impronta']), 'pages.json'), {}).get('pages', [])
    page = next((p for p in pages if p['numero'] == n), None)
    images = (page or {}).get('immagini', [])
    path = archive.page_image_path(meta['impronta'], images[0]) if images else None
    if not path or not os.path.isfile(path):
        raise NotFound('page_not_found', 'Immagine della pagina non disponibile.')
    return path



def page_info(sha, n):
    """(descrizione, testo) di una pagina: testo da pages.json, descrizione dell'immagine se c'è."""
    from rt.services.errors import NotFound
    meta = require_entry(sha)
    folder = archive.entry_dir(meta['impronta'])
    data = archive.read_json(os.path.join(folder, 'pages.json'), {})
    page = next((p for p in data.get('pages', []) if p['numero'] == n), None)
    if page is None:
        raise NotFound('page_not_found', 'Pagina non trovata.')
    description = archive.read_json(os.path.join(folder, 'descrizione.json'), {}) if n == 1 else {}
    return description or {}, page.get('testo') or ''


def page_bytes(sha, n):
    """Anteprima su richiesta: il modo testo non crea una cache di immagini."""
    from rt.services.errors import NotFound
    meta = require_entry(sha)
    try:
        with open(image_path(sha, n), 'rb') as stream:
            return stream.read()
    except NotFound:
        data = archive.read_json(os.path.join(archive.entry_dir(meta['impronta']), 'pages.json'), {})
        page = next((p for p in data.get('pages', []) if p['numero'] == n), None)
        if not page or n in meta.get('eliminate', []):
            raise
    if meta['estensione'] == '.pdf':
        import pymupdf as fitz
        with fitz.open(archive.original_path(sha)) as document:
            return document[n - 1].get_pixmap(matrix=fitz.Matrix(1.5, 1.5)).tobytes('png')
    import io
    import textwrap
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new('RGB', (900, 1200), 'white')
    draw = ImageDraw.Draw(image)
    text = '\n'.join(textwrap.fill(line, width=70) for line in page.get('testo', '').splitlines())
    draw.multiline_text((45, 45), text[:5000], fill='#26313b', font=ImageFont.load_default(size=20), spacing=6)
    output = io.BytesIO()
    image.save(output, 'PNG')
    return output.getvalue()


def _thumb_path(sha, n):
    return os.path.join(archive.entry_dir(sha), 'miniature', f'page-{n}.webp')


def _delete_thumb(sha, n):
    path = _thumb_path(sha, n)
    if os.path.isfile(path):
        os.unlink(path)


def page_thumb_bytes(sha, n):
    """Miniatura WEBP larga 320 px (qualità 75), messa in cache su disco."""
    import io
    import tempfile
    from PIL import Image, ImageOps
    from rt.services.errors import NotFound

    meta = require_entry(sha)
    canonical_sha = meta['impronta']
    if n in meta.get('eliminate', []):
        raise NotFound('page_not_found', 'Pagina non trovata.')

    thumb_path = _thumb_path(canonical_sha, n)
    folder = archive.entry_dir(canonical_sha)
    try:
        src_path = image_path(canonical_sha, n)
    except NotFound:
        pages_path = os.path.join(folder, 'pages.json')
        src_path = pages_path if os.path.isfile(pages_path) else os.path.join(folder, 'meta.json')

    if os.path.isfile(thumb_path) and os.path.isfile(src_path):
        if os.stat(thumb_path).st_mtime_ns >= os.stat(src_path).st_mtime_ns:
            with open(thumb_path, 'rb') as stream:
                return stream.read()

    raw = page_bytes(canonical_sha, n)
    with Image.open(io.BytesIO(raw)) as opened:
        image = ImageOps.exif_transpose(opened)
        image.load()
    if image.mode in ('RGBA', 'LA', 'PA') or (image.mode == 'P' and 'transparency' in image.info):
        image = image.convert('RGBA')
    elif image.mode != 'RGB':
        image = image.convert('RGB')

    w, h = image.size
    if w > 320:
        new_h = max(1, round(h * 320 / w))
        image = image.resize((320, new_h), Image.Resampling.LANCZOS)

    out = io.BytesIO()
    image.save(out, format='WEBP', quality=75)
    thumb_data = out.getvalue()

    thumb_dir = os.path.dirname(thumb_path)
    os.makedirs(thumb_dir, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=thumb_dir, suffix='.webp.tmp')
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(thumb_data)
        os.replace(tmp, thumb_path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    return thumb_data

def validate_pages(sha, pages):
    from rt.services.errors import Invalid
    meta = require_entry(sha)
    data = archive.read_json(os.path.join(archive.entry_dir(meta['impronta']), 'pages.json'), {})
    numbers = {p['numero'] for p in data.get('pages', []) if p['numero'] not in meta.get('eliminate', [])}
    if not pages or not set(pages) <= numbers:
        raise Invalid('pages_invalid', 'Pagine fuori intervallo.')


def set_ignored(sha, pages, ignored):
    meta = require_entry(sha)
    sha = meta['impronta']
    with archive.archive_lock(sha + '-extract'), archive.archive_lock(sha):
        validate_pages(sha, pages)
        meta = require_entry(sha)
        previous = set(meta.get('ignorate', []))
        meta['ignorate'] = sorted(previous | set(pages) if ignored else previous - set(pages))
        archive.write_json(os.path.join(archive.entry_dir(sha), 'meta.json'), meta)
    from rt.services.lesson_service import clear_summary_cache
    clear_summary_cache()
    return detail(sha)


def delete_pages(sha, pages):
    meta = require_entry(sha)
    sha = meta['impronta']
    with archive.archive_lock(sha + '-extract'), archive.archive_lock(sha):
        validate_pages(sha, pages)
        meta = require_entry(sha)
        meta['eliminate'] = sorted(set(meta.get('eliminate', [])) | set(pages))
        folder = archive.entry_dir(sha)
        data = archive.read_json(os.path.join(folder, 'pages.json'), {})
        for page in data.get('pages', []):
            if page['numero'] in pages:
                for name in page.get('immagini', []):
                    path = archive.page_image_path(sha, name)
                    if os.path.isfile(path):
                        os.unlink(path)
                path = os.path.join(folder, f"page-{page['numero']}.json")
                if os.path.isfile(path):
                    os.unlink(path)
                _delete_thumb(sha, page['numero'])
        archive.write_json(os.path.join(folder, 'meta.json'), meta)
    from rt.services.lesson_service import clear_summary_cache
    clear_summary_cache()
    return detail(sha)


def crop(sha, n, rect, replace=False):
    import io
    import tempfile
    from PIL import Image
    from rt.services.errors import Invalid
    meta = require_entry(sha)
    sha = meta['impronta']
    left, top, width, height = rect
    if width <= 0 or height <= 0 or left + width > 1.000001 or top + height > 1.000001:
        raise Invalid('crop_invalid', 'Ritaglio non valido.')
    with archive.archive_lock(sha + '-extract'), archive.archive_lock(sha):
        from rt.core.materials import _page_image
        data = page_bytes(sha, n)
        old_path = archive.page_image_path(sha, f'page-{n}-1.png')
        with Image.open(io.BytesIO(data)) as image:
            w, h = image.size
            box = (int(left * w), int(top * h), max(int(left * w) + 1, round((left + width) * w)),
                   max(int(top * h) + 1, round((top + height) * h)))
            output = io.BytesIO()
            image.crop(box).save(output, 'PNG')
        if replace:
            cropped_bytes, ext = _page_image(output.getvalue())
            target = os.path.join(archive.entry_dir(sha), f'page-{n}-1{ext}')
            # os.replace evita di modificare un eventuale hardlink all'originale.
            fd, temp = tempfile.mkstemp(dir=archive.entry_dir(sha), suffix=f'{ext}.tmp')
            with os.fdopen(fd, 'wb') as stream:
                stream.write(cropped_bytes)
            os.replace(temp, target)
            if old_path != target and os.path.isfile(old_path):
                os.unlink(old_path)
            pages_path = os.path.join(archive.entry_dir(sha), 'pages.json')
            pages_data = archive.read_json(pages_path)
            for page in pages_data['pages']:
                if page['numero'] == n:
                    page['immagini'] = [os.path.basename(target)]
            archive.write_json(pages_path, pages_data)
            meta['ritagli'] = {**meta.get('ritagli', {}), str(n): rect}
            archive.write_json(os.path.join(archive.entry_dir(sha), 'meta.json'), meta)
            _delete_thumb(sha, n)
            return row(meta)
    # delete=False: su Windows un file temporaneo aperto non si riapre per leggerlo.
    with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as temp:
        temp.write(output.getvalue())
    try:
        result = archive.register_image(temp.name)
    finally:
        os.unlink(temp.name)
    archive.save_meta(result['impronta'], {'nome': f"{meta['nome']} · pag. {n}", 'ritaglio_di': {'sha': sha, 'pagina': n}})
    return row(require_entry(result['impronta']))


def delete_entry(sha, index=None):
    import shutil
    from rt.services.errors import Conflict
    meta = require_entry(sha)
    sha = meta['impronta']
    with archive.archive_lock(sha + '-mutation'):
        usages = index.get(sha, []) if index is not None else archive_usages(sha)
        if usages:
            raise Conflict('archive_in_use', 'File usato da una lezione.', {'lezioni': usages})
        with archive.archive_lock(sha + '-extract'), archive.archive_lock(sha):
            entry_p = archive.entry_dir(sha)
            if os.path.exists(entry_p):
                shutil.rmtree(entry_p)
            from rt.core.materials import slide_preview_path
            preview = slide_preview_path(sha)
            if os.path.isfile(preview):
                os.unlink(preview)
        with archive.archive_lock():
            index_path = os.path.join(archive.archive_dir(), 'alias.json')
            aliases = archive.read_json(index_path, {})
            archive.write_json(index_path, {k: v for k, v in aliases.items() if v != sha})


def add_to_lesson(sha, lesson_id, uso, pages, estrai, affidabilita=None, nota=None):
    from rt.services.source_mutation import source_mutation
    from rt.core.sources import add_source
    meta = require_entry(sha)
    directory = resolve_lesson(lesson_id)
    with archive.archive_lock(meta['impronta'] + '-mutation'), source_mutation(lesson_id, directory):
        if pages is not None:
            validate_pages(sha, pages)
        return add_source(directory, 'audio' if meta['tipo'] == 'audio' else 'materiale',
            meta['nome'], None, source_path=archive.original_path(sha), pagine=pages, estrai=estrai, uso=uso, affidabilita=affidabilita, nota=nota)


def add_to_media(sha, lesson_id, pages):
    from rt.services.editor_media_service import _guard, _editor_image
    from rt.services.lesson_service import _require_db
    from rt.core.process_lock import lesson_work_lock, LessonBusy
    from rt.db.session import session_scope
    from rt.services.errors import Conflict
    from rt.pipeline.add_images import compute_image_hash, save_raw_image, load_image_descriptions, save_image_descriptions
    meta = require_entry(sha)
    directory = resolve_lesson(lesson_id)
    results = []
    try:
        with lesson_work_lock(directory):
            with session_scope(_require_db()) as session:
                _guard(session, lesson_id, directory, None, document=False)
            validate_pages(sha, pages)
            # Controlla tutte le immagini prima di iniziare la copia.
            contents = [(n, page_bytes(sha, n)) for n in pages]
            descriptions = load_image_descriptions(directory)
            for n, data in contents:
                from rt.core.captions import caption_from_description, clean_caption, page_alt
                from rt.core.materials import image_ext
                image_hash = compute_image_hash(data)
                relative = save_raw_image(directory, data, image_hash, ext=image_ext(data))
                description = archive.read_json(os.path.join(archive.entry_dir(image_hash), 'descrizione.json'), {})
                page = next((p for p in archive.read_json(os.path.join(archive.entry_dir(meta['impronta']), 'pages.json'), {}).get('pages', []) if p['numero'] == n), {})
                single_page = archive.file_type(meta['nome']) == 'immagine'
                titolo = page.get('titolo') or caption_from_description(description)
                if not titolo and single_page and page.get('testo'):
                    first_line = next((l for l in str(page['testo']).splitlines() if l.strip()), '')
                    titolo = clean_caption(first_line)
                description = {**description, 'ocr_text': description.get('ocr_text') or page.get('testo', ''), 'filename': relative, 'source': f'archive:{meta["impronta"]}:{n}',
                    'alt_text': page_alt(meta['nome'], n, titolo, single_page=single_page)}
                descriptions.setdefault(image_hash, description)
                results.append(_editor_image(lesson_id, descriptions[image_hash]))
            save_image_descriptions(directory, descriptions)
    except LessonBusy:
        raise Conflict('lesson_busy', 'La lezione è in lavorazione.') from None
    return results


def resolve_lesson(lesson_id):
    from rt.services.lesson_service import resolve_lesson_dir, LessonNotFound
    from rt.services.errors import NotFound
    try:
        return resolve_lesson_dir(lesson_id)
    except LessonNotFound as exc:
        raise NotFound('lesson_not_found', str(exc)) from None
