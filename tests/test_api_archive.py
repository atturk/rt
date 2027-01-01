import io
from pathlib import Path
from unittest.mock import Mock

import pymupdf as fitz
import pytest
from PIL import Image

from rt.core import archive
from rt.core.sources import add_source
from rt.core.materials import material_pages
from tests.api_support import isolated_workspace, make_lesson


def pdf(count=4):
    document = fitz.open()
    for n in range(count):
        page = document.new_page(width=100, height=120)
        page.insert_text((10, 30), f'Pagina {n + 1}: testo dello studio')
    data = document.tobytes()
    document.close()
    return data


@pytest.fixture
def archive_lesson(api_client, rt_db, tmp_path, monkeypatch):
    root = isolated_workspace(tmp_path, monkeypatch)
    directory = make_lesson(root)
    lid = api_client.get('/api/v1/lessons').json()[0]['id']
    source = add_source(directory, 'materiale', 'Libro.pdf', pdf(), pagine=[1, 2], estrai='immagini')
    material_pages(directory, source)
    return lid, directory, source, root


def test_filters_summary_detail_and_continuation(api_client, archive_lesson):
    lid, directory, source, root = archive_lesson
    url = f'/api/v1/archive/{source.impronta}'
    listing = api_client.get('/api/v1/archive').json()
    assert len(listing) == 1 and listing[0]['da_continuare'] == '3–4'
    subject = listing[0]['materie'][0]
    assert api_client.get('/api/v1/archive', params={'materia': subject, 'tipo': 'slide', 'q': 'LIBRO'}).json() == listing
    assert api_client.get('/api/v1/archive?tipo=audio').json() == []
    assert api_client.get('/api/v1/archive?materia=Assente').json() == []
    assert api_client.get('/api/v1/archive?q=assente').json() == []
    assert api_client.get('/api/v1/archive/summary').json() == {'file': 1, 'da_continuare': 1}
    detail = api_client.get(url).json()
    assert [p['lezione_id'] for p in detail['pagine']] == [lid, lid, None, None]
    assert api_client.delete(url).status_code == 409


def test_continuation_across_lessons(api_client, archive_lesson):
    lid, directory, source, root = archive_lesson
    second = make_lesson(root, name='Seconda lezione')
    add_source(second, 'materiale', 'Libro.pdf', (Path(directory) / source.file).read_bytes(), pagine=[3])
    assert api_client.get(f'/api/v1/archive/{source.impronta}').json()['da_continuare'] == '4–4'
    # Le pagine di due lezioni, 1–18 e 19–30, su 64.
    from rt.services.archive_service import continuation
    assert continuation({'tipo': 'slide', 'pagine_totali': 64}, [{'pagine': list(range(1, 19))}, {'pagine': list(range(19, 31))}]) == '31–64'


def test_ignored_and_deleted_pages(api_client, archive_lesson):
    _, directory, source, _ = archive_lesson
    url = f'/api/v1/archive/{source.impronta}'
    response = api_client.put(url + '/ignored', json={'pagine': [1], 'ignorata': True})
    assert response.status_code == 200, response.text
    assert response.json()['pagine'][0]['ignorata']
    assert [p['numero'] for p in archive.pages_for_use(source.impronta)] == [2, 3, 4]
    api_client.put(url + '/ignored', json={'pagine': [1], 'ignorata': False})
    assert len(archive.pages_for_use(source.impronta)) == 4
    deleted = api_client.post(url + '/pages/delete', json={'pagine': [3]})
    assert [p['numero'] for p in deleted.json()['pagine']] == [1, 2, 4]
    assert not Path(archive.page_image_path(source.impronta, 'page-3-1.png')).exists()
    assert [p['numero'] for p in archive.pages_for_use(source.impronta)] == [1, 2, 4]
    assert api_client.get(url + '/pages/3.png').status_code == 404
    assert api_client.put(url + '/ignored', json={'pagine': [99], 'ignorata': True}).status_code == 422


def test_crop_both_modes_and_delete_unused(api_client, archive_lesson):
    _, _, source, _ = archive_lesson
    url = f'/api/v1/archive/{source.impronta}'
    original = Path(archive.page_image_path(source.impronta, 'page-1-1.png')).read_bytes()
    cropped = api_client.post(url + '/pages/1/crop', json={'rect': [0, 0, .5, .5]})
    assert cropped.status_code == 200, cropped.text
    new_sha = cropped.json()['impronta']
    assert new_sha != source.impronta
    assert archive.load_meta(new_sha)['ritaglio_di'] == {'sha': source.impronta, 'pagina': 1}
    assert Path(archive.page_image_path(source.impronta, 'page-1-1.png')).read_bytes() == original
    replaced = api_client.post(url + '/pages/1/crop', json={'rect': [0, 0, .5, .5], 'sostituisci': True})
    assert replaced.status_code == 200
    with Image.open(archive.page_image_path(source.impronta, 'page-1-1.png')) as image:
        assert image.size == (100, 120)
    from rt.core.materials import slide_preview_path
    preview = Path(slide_preview_path(new_sha))
    preview.parent.mkdir(parents=True, exist_ok=True)
    preview.write_bytes(b'%PDF')
    assert api_client.delete(f'/api/v1/archive/{new_sha}').status_code == 204
    assert archive.find(new_sha) is None
    assert not preview.exists()
    assert api_client.post(url + '/pages/1/crop', json={'rect': [0, 0, 0, .5]}).status_code == 422


def test_reuse_as_source_and_media_without_models(api_client, archive_lesson, monkeypatch):
    _, _, source, root = archive_lesson
    second = make_lesson(root, name='Seconda lezione')
    lid = next(l['id'] for l in api_client.get('/api/v1/lessons').json() if l['path'] == second)
    monkeypatch.setattr('rt.core.materials._extract', Mock(side_effect=AssertionError('estrazione')))
    monkeypatch.setattr('rt.core.materials._describe', Mock(side_effect=AssertionError('vision')))
    monkeypatch.setattr('rt.pipeline.source_update._transcribe', Mock(side_effect=AssertionError('trascrizione')))
    url = f'/api/v1/archive/{source.impronta}'
    result = api_client.post(url + '/add-to-lesson', json={'lesson_id': lid, 'pagine': [2, 4], 'uso': 'guida', 'estrai': 'immagini'})
    assert result.status_code == 201, result.text
    assert result.json()['pagine'] == [2, 4]
    assert api_client.get(f'/api/v1/lessons/{lid}/sources').json()['principale'] == result.json()['id']
    assert [p['numero'] for p in material_pages(second, __import__('rt.core.sources', fromlist=['Source']).Source.model_validate(result.json()))] == [2, 4]
    media = api_client.post(url + '/add-to-media', json={'lesson_id': lid, 'pagine': [1, 3]})
    assert media.status_code == 201, media.text
    assert len(media.json()) == 2
    assert len(list((Path(second) / 'assets/images').glob('*.webp'))) == 2


def test_archive_page_route_serves_png_jpg_webp_and_legacy_png_cache_copies(api_client, archive_lesson):
    from rt.pipeline.add_images import save_image_descriptions
    lid, directory, _source, root = archive_lesson
    # 1. Cache esistente con page-1-1.png
    legacy_pdf = pdf(1)
    legacy_src = add_source(directory, 'materiale', 'Legacy.pdf', legacy_pdf, estrai='immagini')
    folder = Path(archive.entry_dir(legacy_src.impronta))
    folder.mkdir(parents=True, exist_ok=True)
    png_buf = io.BytesIO()
    Image.new('RGB', (40, 40), 'blue').save(png_buf, format='PNG')
    png_data = png_buf.getvalue()
    (folder / 'page-1-1.png').write_bytes(png_data)
    archive.write_json(str(folder / 'pages.json'), {
        'impronta': legacy_src.impronta,
        'pages': [{'numero': 1, 'testo': 'Pagina legacy', 'immagini': ['page-1-1.png'], 'has_figures': True}],
    })
    assert archive.page_image_path(legacy_src.impronta, 'page-1-1.png') == str(folder / 'page-1-1.png')
    res_png = api_client.get(f'/api/v1/archive/{legacy_src.impronta}/pages/1.png')
    assert res_png.status_code == 200
    assert res_png.headers['content-type'] == 'image/png'
    assert res_png.content == png_data

    second = make_lesson(root, name='Lezione Legacy Copia')
    lid2 = next(l['id'] for l in api_client.get('/api/v1/lessons').json() if l['path'] == second)
    copied = api_client.post(f'/api/v1/archive/{legacy_src.impronta}/add-to-media', json={'lesson_id': lid2, 'pagine': [1]})
    assert copied.status_code == 201
    assert copied.json()[0]['path'].endswith('.png')

    # 2. jpg e webp con media type giusto
    jpg_buf = io.BytesIO()
    Image.new('RGB', (80, 80), 'green').save(jpg_buf, format='JPEG')
    jpg_data = jpg_buf.getvalue()
    (folder / 'page-1-1.png').unlink()
    (folder / 'page-1-1.jpg').write_bytes(jpg_data)
    archive.write_json(str(folder / 'pages.json'), {
        'impronta': legacy_src.impronta,
        'pages': [{'numero': 1, 'testo': 'Pagina jpg', 'immagini': ['page-1-1.jpg'], 'has_figures': True}],
    })
    res_jpg = api_client.get(f'/api/v1/archive/{legacy_src.impronta}/pages/1.png')
    assert res_jpg.status_code == 200
    assert res_jpg.headers['content-type'] == 'image/jpeg'

    webp_buf = io.BytesIO()
    Image.new('RGB', (80, 80), 'yellow').save(webp_buf, format='WEBP')
    webp_data = webp_buf.getvalue()
    (folder / 'page-1-1.jpg').unlink()
    (folder / 'page-1-1.webp').write_bytes(webp_data)
    archive.write_json(str(folder / 'pages.json'), {
        'impronta': legacy_src.impronta,
        'pages': [{'numero': 1, 'testo': 'Pagina webp', 'immagini': ['page-1-1.webp'], 'has_figures': True}],
    })
    res_webp = api_client.get(f'/api/v1/archive/{legacy_src.impronta}/pages/1.png')
    assert res_webp.status_code == 200
    assert res_webp.headers['content-type'] == 'image/webp'


def test_media_image_is_counted_as_in_use(api_client, archive_lesson):
    lid, directory, _source, _root = archive_lesson
    from rt.pipeline.add_images import save_raw_image, save_image_descriptions, compute_image_hash
    from tests.test_materials import png_bytes
    content = png_bytes()
    sha = compute_image_hash(content)
    path = save_raw_image(directory, content, sha)
    save_image_descriptions(directory, {sha: {'filename': path, 'source': 'editor:photo.png'}})
    detail = api_client.get(f'/api/v1/archive/{sha}').json()
    assert detail['usi'] == 1 and detail['lezioni'][0]['id'] == lid
    assert api_client.delete(f'/api/v1/archive/{sha}').status_code == 409


def test_text_only_preview_does_not_populate_image_cache(api_client, archive_lesson):
    _, directory, _, _ = archive_lesson
    source = add_source(directory, 'materiale', 'Testo.txt', b'Pagina di testo senza immagini')
    material_pages(directory, source)
    response = api_client.get(f'/api/v1/archive/{source.impronta}/pages/1.png')
    assert response.status_code == 200 and response.headers['content-type'] == 'image/png'
    assert list(Path(archive.entry_dir(source.impronta)).glob('*.png')) == []
    assert archive.load_meta(source.impronta)['estrai'] == 'testo'


def test_history_snapshots_are_not_counted_as_lessons(api_client, archive_lesson):
    lid, directory, source, _ = archive_lesson
    from rt.core.sources import _save
    history = Path(directory) / 'history' / 'old-version'
    history.mkdir(parents=True)
    (history / 'info.yaml').write_text('materia: Storica\ndata: 2026-01-01\n')
    _save(str(history), [source])
    response = api_client.get(f'/api/v1/archive/{source.impronta}')
    assert response.status_code == 200
    assert response.json()['usi'] == 1
    assert response.json()['lezioni'][0]['id'] == lid


def test_list_entries_includes_new_row_fields_with_two_lessons(api_client, archive_lesson):
    lid1, directory, source, root = archive_lesson
    second = make_lesson(root, name='Seconda lezione')
    (Path(second) / 'info.yaml').write_text(
        'titolo: Seconda lezione\ndata: 2026-11-20\nmateria: Patologia\n',
        encoding='utf-8',
    )
    lid2 = next(l['id'] for l in api_client.get('/api/v1/lessons').json() if l['path'] == second)
    add_source(second, 'materiale', 'Libro.pdf', (Path(directory) / source.file).read_bytes(), pagine=[3])

    listing = api_client.get('/api/v1/archive').json()
    assert len(listing) == 1
    entry = listing[0]
    assert isinstance(entry['aggiunto_il'], str) and len(entry['aggiunto_il']) > 0
    assert isinstance(entry['versione'], int) and entry['versione'] > 0
    assert len(entry['lezioni']) == 2
    assert {l['id'] for l in entry['lezioni']} == {lid1, lid2}
    for lesson_item in entry['lezioni']:
        assert set(lesson_item.keys()) == {'id', 'titolo', 'data', 'materia', 'pagine'}
    assert api_client.get('/api/v1/archive', params={'q': 'Seconda lezione'}).json() == listing


def test_thumbnails_created_resized_regenerated_and_404_when_deleted(api_client, archive_lesson):
    _, directory, _, _ = archive_lesson
    wide_pdf = fitz.open()
    for _ in range(2):
        wide_pdf.new_page(width=800, height=400)
    src = add_source(directory, 'materiale', 'Slides.pdf', wide_pdf.tobytes(), pagine=[1], estrai='immagini')
    wide_pdf.close()

    # Salva immagine pagina 1 a piena risoluzione (> 320 px) e pagina 2.
    folder = Path(archive.entry_dir(src.impronta))
    folder.mkdir(parents=True, exist_ok=True)
    for page_num, color in ((1, 'red'), (2, 'blue')):
        buf = io.BytesIO()
        Image.new('RGB', (800, 400), color).save(buf, format='PNG')
        (folder / f'page-{page_num}-1.png').write_bytes(buf.getvalue())
    archive.write_json(str(folder / 'pages.json'), {
        'impronta': src.impronta,
        'pages': [
            {'numero': 1, 'testo': 'S1', 'immagini': ['page-1-1.png'], 'has_figures': True},
            {'numero': 2, 'testo': 'S2', 'immagini': ['page-2-1.png'], 'has_figures': True},
        ],
    })

    # 1. Miniatura creata e ridotta a 320 px in proporzione
    res = api_client.get(f'/api/v1/archive/{src.impronta}/pages/1/thumb.webp?v=1')
    assert res.status_code == 200
    assert res.headers['content-type'] == 'image/webp'
    assert 'immutable' in res.headers['cache-control']
    thumb_path = folder / 'miniature' / 'page-1.webp'
    assert thumb_path.is_file()
    with Image.open(io.BytesIO(res.content)) as thumb:
        assert thumb.format == 'WEBP'
        assert thumb.size == (320, 160)

    # 2. Dopo crop con sostituzione la cache viene eliminata e la miniatura rigenerata
    crop_res = api_client.post(
        f'/api/v1/archive/{src.impronta}/pages/1/crop',
        json={'rect': [0, 0, 0.5, 1.0], 'sostituisci': True},
    )
    assert crop_res.status_code == 200
    assert not thumb_path.exists()
    res_after_crop = api_client.get(f'/api/v1/archive/{src.impronta}/pages/1/thumb.webp?v=2')
    assert res_after_crop.status_code == 200
    assert thumb_path.is_file()
    with Image.open(io.BytesIO(res_after_crop.content)) as thumb:
        assert thumb.size == (320, 320)

    # 3. 404 dopo eliminazione della pagina
    res2 = api_client.get(f'/api/v1/archive/{src.impronta}/pages/2/thumb.webp')
    assert res2.status_code == 200
    assert (folder / 'miniature' / 'page-2.webp').is_file()
    del_res = api_client.post(f'/api/v1/archive/{src.impronta}/pages/delete', json={'pagine': [2]})
    assert del_res.status_code == 200
    assert not (folder / 'miniature' / 'page-2.webp').exists()
    assert api_client.get(f'/api/v1/archive/{src.impronta}/pages/2/thumb.webp').status_code == 404


def test_inspect_upload_docx_preview_and_non_text_none(api_client, tmp_path, monkeypatch):
    from docx import Document
    from rt.services.archive_service import inspect_upload

    data_dir = tmp_path / 'rt-data'
    data_dir.mkdir()
    monkeypatch.setenv('RT_DATA_DIR', str(data_dir))
    monkeypatch.setenv('HOME', str(tmp_path))

    doc = Document()
    doc.add_heading('Titolo uno', level=1)
    doc.add_paragraph('Primo paragrafo del documento Word.')
    doc.add_heading('Titolo due', level=1)
    doc.add_paragraph('Secondo paragrafo del documento Word.')
    docx_path = tmp_path / 'appunti.docx'
    doc.save(docx_path)

    info = inspect_upload(str(docx_path), 'appunti.docx')
    assert info['estrai'] == 'testo'
    assert info['pagine_totali'] == 2
    assert 'Primo paragrafo del documento Word.' in info['anteprima']
    assert 'Secondo paragrafo del documento Word.' in info['anteprima']

    res = api_client.post('/api/v1/archive/inspect', files={'file': ('appunti.docx', docx_path.read_bytes(), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')})
    assert res.status_code == 200, res.text
    assert res.json()['anteprima'] == info['anteprima']

    pdf_res = api_client.post('/api/v1/archive/inspect', files={'file': ('slide.pdf', pdf(1), 'application/pdf')})
    assert pdf_res.status_code == 200, pdf_res.text
    assert pdf_res.json()['anteprima'] is None

    long_doc = Document()
    long_doc.add_paragraph('a' * 25000)
    long_path = tmp_path / 'lungo.docx'
    long_doc.save(long_path)
    assert len(inspect_upload(str(long_path), 'lungo.docx')['anteprima']) == 20000


def test_audio_without_transcript_gets_duration_and_is_playable(api_client, archive_lesson, tmp_path):
    import wave
    path = tmp_path / 'lezione.wav'
    with wave.open(str(path), 'wb') as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(8000)
        out.writeframes(b'\0\0' * 8000 * 90)
    meta = archive.register_file(str(path), nome='lezione.wav', tipo='audio')
    sha = meta['impronta']
    assert archive.load_meta(sha)['durata_s'] is None
    row = next(r for r in api_client.get('/api/v1/archive').json() if r['impronta'] == sha)
    assert row['durata_s'] == pytest.approx(90, abs=1)
    assert archive.load_meta(sha)['durata_s'] == pytest.approx(90, abs=1)
    response = api_client.get(f'/api/v1/archive/{sha}/audio', headers={'Range': 'bytes=0-9'})
    assert response.status_code == 206 and len(response.content) == 10


def test_audio_route_rejects_non_audio(api_client, archive_lesson):
    lid, directory, source, root = archive_lesson
    assert api_client.get(f'/api/v1/archive/{source.impronta}/audio').status_code == 404


def test_slides_preview_converts_once_and_lesson_reuses_it(api_client, tmp_path, monkeypatch):
    import os
    from contextlib import contextmanager
    from pptx import Presentation
    import pymupdf as fitz
    from rt.core import materials

    data_dir = tmp_path / 'rt-data'
    data_dir.mkdir()
    monkeypatch.setenv('RT_DATA_DIR', str(data_dir))
    monkeypatch.setenv('HOME', str(tmp_path))
    deck = Presentation()
    for _ in range(2):
        deck.slides.add_slide(deck.slide_layouts[6])
    path = tmp_path / 'lezione.pptx'
    deck.save(path)
    data = path.read_bytes()

    calls = []
    page = fitz.open()
    page.new_page(width=80, height=60)
    png = page[0].get_pixmap().tobytes('png')

    @contextmanager
    def fake_render(real, count):
        calls.append(count)
        yield (lambda i: png) if os.environ.get('RT_TEST_SLIDES') != 'no' else None

    monkeypatch.setattr(materials, '_render_slides', fake_render)

    before = api_client.post('/api/v1/archive/inspect', files={'file': ('lezione.pptx', data)})
    assert before.status_code == 200 and before.json()['slide_pronte'] is False

    monkeypatch.setenv('RT_TEST_SLIDES', 'no')
    missing = api_client.post('/api/v1/archive/slides-preview', files={'file': ('lezione.pptx', data)})
    assert missing.status_code == 409 and missing.json()['error']['code'] == 'slides_unavailable'

    monkeypatch.delenv('RT_TEST_SLIDES')
    res = api_client.post('/api/v1/archive/slides-preview', files={'file': ('lezione.pptx', data)})
    assert res.status_code == 200, res.text
    assert res.headers['content-type'] == 'application/pdf'
    assert len(fitz.open(stream=res.content, filetype='pdf')) == 2
    assert api_client.post('/api/v1/archive/inspect', files={'file': ('lezione.pptx', data)}).json()['slide_pronte'] is True

    # Seconda richiesta e creazione della lezione: niente nuova conversione.
    calls.clear()
    assert api_client.post('/api/v1/archive/slides-preview', files={'file': ('lezione.pptx', data)}).status_code == 200
    with materials._quicklook_slides(str(path), 2) as render:
        assert render(0).startswith(b'\x89PNG')
    assert calls == []
    # Con un numero di slide diverso la copia non vale.
    with materials._quicklook_slides(str(path), 3):
        pass
    assert calls == [3]

    assert api_client.post('/api/v1/archive/slides-preview', files={'file': ('x.pdf', b'%PDF')}).status_code == 415
