"""Immagini messe dall'utente nelle unità: contesto della rielaborazione, ricollocazione, fonti."""
import json
from pathlib import Path

from rt.core.lesson_paths import lesson_path
from rt.core.models import Outline, OutlineMacro, OutlineUnit
from rt.core.sources import load_sources
from rt.pipeline import unit_media
from rt.pipeline.add_images import compute_image_hash, load_image_descriptions, save_image_descriptions, save_raw_image
from rt.pipeline.image_placement import load_image_placement, save_image_placement
from rt.pipeline.material_mapping import material_context_for_unit
from rt.pipeline.outline import load_outline, save_outline
from tests.test_add_images_mapping import lesson  # noqa: F401 - fixture


def _image(lesson_dir, name, source, **fields):
    data = name.encode()
    h = compute_image_hash(data)
    descriptions = load_image_descriptions(lesson_dir)
    descriptions[h] = {'filename': save_raw_image(lesson_dir, data, h), 'source': source, 'alt_text': name, **fields}
    save_image_descriptions(lesson_dir, descriptions)
    return h


def test_context_uses_only_user_images_of_unit_and_macro(lesson):  # noqa: F811
    slide = _image(lesson, 'piede', 'pdf:piede.pdf#2', ocr_text='Piede diabetico: ulcera neuropatica')
    macro = _image(lesson, 'schema', 'editor:schema.png', visual_elements='Schema degli organelli')
    source_page = _image(lesson, 'fonte', 'material:src_000002:1', ocr_text='Pagina della fonte')
    save_image_placement(lesson, {'1': [macro]}, False, units={'1.1': [slide, source_page]})

    assert unit_media.user_media(lesson) == {'units': {'1.1': [slide]}, 'macros': {'1': [macro]}}
    text = material_context_for_unit(lesson, '1.1', '1')
    assert 'ulcera neuropatica' in text and 'Schema degli organelli' in text
    assert 'Pagina della fonte' not in text
    assert text.index('Schema') < text.index('ulcera')
    assert 'ulcera' not in material_context_for_unit(lesson, '1.2', '1')
    assert 'ulcera' in text.by_reliability['normale']

    with unit_media.context_scope(lesson, False):
        assert material_context_for_unit(lesson, '1.1', '1') == ''
    assert material_context_for_unit(lesson, '1.1', '1')


def test_images_without_text_are_described_once(lesson, monkeypatch):  # noqa: F811
    bare = _image(lesson, 'foto', 'editor:foto.png')
    _image(lesson, 'letta', 'editor:letta.png', ocr_text='testo')
    save_image_placement(lesson, {}, False, units={'1.2': [bare]})
    calls = []

    def describe(lesson_dir, pending, **kwargs):
        calls.append([h for _, h in pending])
        descriptions = load_image_descriptions(lesson_dir)
        descriptions[bare]['visual_elements'] = 'Foto di un mitocondrio'
        save_image_descriptions(lesson_dir, descriptions)

    monkeypatch.setattr('rt.pipeline.add_images.describe_new_images', describe)
    assert unit_media.describe_missing(lesson) == 1
    assert unit_media.describe_missing(lesson) == 0
    assert calls == [[bare]]
    with unit_media.context_scope(lesson, False):
        assert unit_media.describe_missing(lesson) == 0


def test_new_outline_moves_user_images_by_content(lesson):  # noqa: F811
    image = _image(lesson, 'clorofilla', 'pdf:luce.pdf#1',
                   ocr_text='Cloroplasti fotosintesi clorofilla vegetale luce')
    save_image_placement(lesson, {}, False, units={'1.1': [image]})
    outline = load_outline(lesson)
    # Titolo cambiato a mano: stessi numeri e segmenti, le immagini restano dove sono.
    retitled = outline.model_copy(deep=True)
    retitled.macro_sections[0].units[0].title = 'Mitocondri e respirazione'
    save_outline(retitled, lesson)
    assert unit_media.replace_if_needed(lesson, retitled, force_mock=True) == 0

    units = outline.macro_sections[0].units
    renumbered = Outline(lesson_title='Cellule', macro_sections=[OutlineMacro(id='1', title='Organelli', units=[
        OutlineUnit(id='1.1', title='Cloroplasti', start_segment_id=units[1].start_segment_id,
                    end_segment_id=units[1].end_segment_id),
        OutlineUnit(id='1.2', title='Mitocondri', start_segment_id=units[0].start_segment_id,
                    end_segment_id=units[0].end_segment_id),
    ])])
    save_outline(renumbered, lesson)
    assert unit_media.replace_if_needed(lesson, renumbered, force_mock=True) == 1
    placement = load_image_placement(lesson)
    placed = [section for section, hashes in {**placement['units'], **placement['macros']}.items() if image in hashes]
    assert placed and placed != ['1.2']
    assert unit_media.replace_if_needed(lesson, renumbered, force_mock=True) == 0


def test_summary_and_become_sources(lesson, tmp_path):  # noqa: F811
    loose = _image(lesson, 'foto', 'editor:foto.png', ocr_text='Mitocondrio')
    orphan = _image(lesson, 'pagina', 'pdf:sparito.pdf#3', ocr_text='Pagina 3')
    save_image_placement(lesson, {}, False, units={'1.1': [loose], '1.2': [orphan]})
    info = unit_media.summary(lesson)
    assert info['unita'] == {'1.1': 1, '1.2': 1}
    assert info['documenti'] == []
    assert {i['chiave']: i['unita'] for i in info['immagini']} == {loose: ['1.1'], orphan: ['1.2']}
    assert any(i['nome'] == 'sparito.pdf, pag. 3' for i in info['immagini'])

    before = len(load_sources(lesson))
    added = unit_media.become_sources(lesson, [{'chiave': loose, 'affidabilita': 'alta', 'nota': 'dal pannello'}])
    sources = load_sources(lesson)
    assert len(added) == 1 and len(sources) == before + 1
    new = next(s for s in sources if s.id == added[0])
    assert new.affidabilita == 'alta' and new.nota == 'dal pannello' and new.file.endswith('.png')
    placement = load_image_placement(lesson)
    assert loose not in sum(placement['units'].values(), [])
    assert orphan in placement['units']['1.2']


def test_archived_pdf_becomes_one_source_and_leaves_the_panel(lesson, tmp_path):  # noqa: F811
    from rt.core.archive import entry_dir, register_file, write_json
    pdf_path = tmp_path / 'piede.pdf'
    import pymupdf as fitz
    with fitz.open() as document:
        for _ in range(3):
            document.new_page(width=200, height=100)
        document.save(pdf_path)
    from rt.core.idempotency import compute_file_sha256
    sha = compute_file_sha256(str(pdf_path))
    register_file(str(pdf_path), nome='piede.pdf', tipo='slide', sha=sha)
    page_hashes = {}
    pages = []
    for n in (1, 2, 3):
        data = f'piede-{n}'.encode()
        Path(entry_dir(sha), f'page-{n}-1.png').write_bytes(data)
        pages.append({'numero': n, 'immagini': [f'page-{n}-1.png']})
        page_hashes[n] = _image(lesson, f'piede-{n}', f'pdf:piede.pdf#{n}', ocr_text=f'pag {n}')
    write_json(str(Path(entry_dir(sha), 'pages.json')), {'impronta': sha, 'pages': pages})
    save_image_placement(lesson, {}, False, units={'1.1': [page_hashes[2]]})
    info = unit_media.summary(lesson)
    assert [(d['impronta'], d['pagine']) for d in info['documenti']] == [(sha, [{'pagina': 2, 'unita': ['1.1']}])]

    added = unit_media.become_sources(lesson, [{'chiave': sha, 'pagine': '2-3', 'uso': 'contesto'}])
    source = next(s for s in load_sources(lesson) if s.id == added[0])
    assert source.file.endswith('piede.pdf') and source.pagine == [2, 3]
    assert load_image_placement(lesson)['units'] == {}
    assert json.loads(Path(lesson_path(lesson, 'sources.json')).read_text())
