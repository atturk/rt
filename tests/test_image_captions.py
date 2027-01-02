"""Didascalie (testo alternativo) scritte dall'utente: documento, descrizioni, ritagli ed elementi generati."""
import io
import json
import os

from PIL import Image
import pytest

from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


@pytest.fixture
def lesson(tmp_path, monkeypatch, rt_db):
    root = isolated_workspace(tmp_path, monkeypatch)
    path = make_lesson(root)
    run_mock_pipeline(path)
    return path


def _png(color='red'):
    stream = io.BytesIO()
    Image.new('RGB', (40, 40), color).save(stream, format='PNG')
    return stream.getvalue()


def _id(client):
    return client.get('/api/v1/lessons').json()[0]['id']


def _upload(client, lid, name='cuore.png', color='red'):
    return client.post(f'/api/v1/lessons/{lid}/media/images', files={'file': (name, _png(color), 'image/png')}).json()


def _document(client, lid):
    return client.get(f'/api/v1/lessons/{lid}/document').json()['markdown']


def _caption(client, lid, name, caption, **extra):
    return client.put(f'/api/v1/lessons/{lid}/media/caption', json={'name': name, 'caption': caption, **extra})


def _image(client, lid, name):
    return next(i for i in client.get(f'/api/v1/lessons/{lid}/images').json()['images'] if i['name'] == name)


def _under_title(client, lid, path):
    """Mette l'immagine nella sezione della prima unità e la ripete nel suo testo."""
    lines = _document(client, lid).split('\n')
    title = next(i for i, line in enumerate(lines) if line.startswith('### '))
    timecode = next(i for i in range(title + 1, len(lines)) if lines[i].strip())
    lines[timecode + 1:timecode + 1] = ['', f'![x]({path})', '']
    following = next((i for i in range(timecode + 1, len(lines)) if lines[i].startswith('#')), len(lines))
    lines[following:following] = ['', f'![x]({path}#w=200)', '']
    saved = client.put(f'/api/v1/lessons/{lid}/document/draft', json={'markdown': '\n'.join(lines)})
    assert saved.status_code == 200, saved.text


@pytest.mark.parametrize('storage', ['folder', 'db'])
def test_caption_reaches_section_and_text_and_can_be_reset(api_client, lesson, storage):
    if storage == 'db':
        from rt.storage.migrate import migrate_storage
        assert migrate_storage(os.path.dirname(lesson)).errors == []
    lid = _id(api_client)
    image = _upload(api_client, lid)
    _under_title(api_client, lid, image['path'])
    from rt.services.documents_service import flush_pending_documents
    flush_pending_documents(lesson)

    result = _caption(api_client, lid, image['name'], '  Atrio [destro]\n— vista ')
    assert result.status_code == 200, result.text
    alt = 'Atrio destro - vista — cuore.png'
    assert result.json()['alt_text'] == alt
    document = _document(api_client, lid)
    assert f"![{alt}]({image['path']})" in document
    assert f"![{alt}]({image['path']}#w=200)" in document
    listed = _image(api_client, lid, image['name'])
    assert (listed['alt_text'], listed['caption'], listed['caption_auto']) == (alt, 'Atrio destro - vista', 'cuore')
    assert api_client.get(f'/api/v1/lessons/{lid}/media/info', params={'name': image['name']}).json()['descrizione']['alt_text'] == alt
    flush_pending_documents(lesson)
    assert f"![{alt}]({image['path']})" in api_client.get(f'/api/v1/lessons/{lid}/export?format=markdown').text

    assert _caption(api_client, lid, image['name'], ' ').json()['alt_text'] == 'cuore'
    document = _document(api_client, lid)
    assert 'Atrio' not in document
    assert document.count('![cuore](') == 2
    from rt.pipeline.image_captions import load_image_captions
    assert load_image_captions(lesson) == {}


def test_caption_survives_new_description_and_names_crops(api_client, lesson):
    from rt.pipeline.add_images import load_image_descriptions, save_image_descriptions
    lid = _id(api_client)
    image = _upload(api_client, lid)
    assert _caption(api_client, lid, image['name'], 'Valvola').status_code == 200
    descriptions = load_image_descriptions(lesson)
    assert next(iter(descriptions.values()))['alt_text'] == 'cuore'  # l'originale non si tocca
    for entry in descriptions.values():
        entry.update(alt_text='Foto di un cuore', slide_title='Titolo letto')
    save_image_descriptions(lesson, descriptions)
    listed = _image(api_client, lid, image['name'])
    assert listed['alt_text'] == 'Valvola — cuore.png'
    assert listed['caption_auto'] == 'Titolo letto'
    crop = api_client.post(f'/api/v1/lessons/{lid}/media/crop', json={'image_name': image['name'], 'rect': [0, 0, .5, .5]})
    assert crop.json()['alt_text'] == 'Valvola · ritaglio 1'


def test_references_and_legacy_upgrade(tmp_path):
    from rt.pipeline.image_captions import automatic_caption, with_caption
    lesson = str(tmp_path)
    (tmp_path / 'info.yaml').write_text('titolo: Prova\n', encoding='utf-8')

    def alt(source, previous=''):
        return with_caption(lesson, {'source': source, 'alt_text': previous}, 'Cuore')['alt_text']
    assert alt('pdf:Lez 1.pdf#3') == 'Cuore — Lez 1.pdf, pagina 3'
    assert alt('folder:foto.jpg') == 'Cuore — foto.jpg'
    assert alt('lavagna:abc') == 'Cuore — Lavagna'
    assert alt('websearch:cuore', 'Cuore — vista anteriore') == 'Cuore — Dal web'
    assert alt('material:tolta:2', 'Titolo — Lez.pdf, pagina 2') == 'Cuore — Lez.pdf, pagina 2'
    assert alt('archive:sha:2', 'Lez.pdf, pagina 2') == 'Cuore — Lez.pdf, pagina 2'
    assert alt('editor:[a] b.png') == 'Cuore — a  b.png'
    assert automatic_caption(lesson, {'source': 'pdf:Lez.pdf#3', 'alt_text': 'Lez.pdf, pagina 3'}) == ''
    assert automatic_caption(lesson, {'source': 'folder:foto.jpg', 'alt_text': 'foto.jpg'}) == ''
    assert automatic_caption(lesson, {'source': 'pdf:Lez.pdf#3', 'alt_text': 'Aorta — Lez.pdf, pagina 3'}) == 'Aorta'


def test_caption_errors_and_open_editor(api_client, lesson):
    lid = _id(api_client)
    image = _upload(api_client, lid)
    assert _caption(api_client, lid, 'manca.png', 'x').status_code == 404
    assert _caption(api_client, lid, image['name'], 'x' * 301).status_code == 422
    lease = api_client.post(f'/api/v1/lessons/{lid}/document/lease').json()['token']
    assert _caption(api_client, lid, image['name'], 'Valvola').status_code == 409
    assert _caption(api_client, lid, image['name'], 'Valvola', update_document=False).status_code == 200
    assert _caption(api_client, lid, image['name'], 'Valvola 2', lease_token=lease).status_code == 200


def test_generated_element_caption_keeps_title_and_brief(api_client, lesson):
    from rt.services import enrichment_service as service
    lid = _id(api_client)
    unit = service.units(lesson)[0]
    element = service.create_manual(lesson, unit['id'], 'image', service.IdeaText(title='Cuore', description='Il cuore'))
    state = service.load(lesson)
    state.elements[0].status, state.elements[0].asset_image = 'ready', 'assets/enrichment/a.png'
    state.elements[0].brief = {'subject': 'cuore'}
    service.save(lesson, state)
    url = f'/api/v1/lessons/{lid}/enrichment/{element.id}/caption'
    saved = api_client.put(url, json={'caption': 'Cuore [aperto]'})
    assert saved.status_code == 200, saved.text
    shown = saved.json()['elements'][0]
    assert (shown['title'], shown['caption'], shown['brief']) == ('Cuore', 'Cuore aperto', {'subject': 'cuore'})
    assert '![Cuore aperto](assets/enrichment/a.png)' in service.document_blocks(lesson)[unit['id']][0]
    api_client.put(url, json={'caption': ''})
    with open(os.path.join(lesson, service.MANIFEST), encoding='utf-8') as f:
        assert 'alt' not in json.load(f)[0]
