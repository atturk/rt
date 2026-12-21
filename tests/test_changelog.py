"""Parsing delle note installate e API autenticata."""
from rt.core.changelog import hide_released_betas, parse_changelog, read_changelog, release_notes

TEXT = """# Novità

## 4.2.4b1 — 2026-10-09

### Novità
- Zen.
  Continuazione.
- Linguetta.

### Correzioni
- Frecce.

## 4.2.3 — 2026-10-08

### Cambiamenti
- Prima.

Per le versioni precedenti: [GitHub](https://github.com/atturk/rt/releases).
"""


def test_parser_keeps_order_groups_and_continuations():
    sections = parse_changelog(TEXT)
    assert sections == [
        {'version': '4.2.4b1', 'date': '2026-10-09', 'groups': [
            {'title': 'Novità', 'items': ['Zen. Continuazione.', 'Linguetta.']},
            {'title': 'Correzioni', 'items': ['Frecce.']}]},
        {'version': '4.2.3', 'date': '2026-10-08', 'groups': [{'title': 'Cambiamenti', 'items': ['Prima.']}]}]
    assert '4.2.3' not in release_notes(TEXT, '4.2.4b1')
    assert 'Per le versioni precedenti' not in release_notes(TEXT, '4.2.3')


def test_app_hides_betas_of_released_versions(tmp_path):
    text = ("# Novità\n\n## 4.3.14b1 — 2026-12-22\n- Nuova.\n\n## 4.3.13 — 2026-12-19\n- Stabile.\n\n"
            "## 4.3.13b8 — 2026-12-19\n- Beta.\n\n## 4.3.12 — 2026-12-09\n- Vecchia.\n")
    (tmp_path / 'CHANGELOG.md').write_text(text, encoding='utf-8')
    assert [s['version'] for s in read_changelog(tmp_path)] == ['4.3.14b1', '4.3.13', '4.3.12']
    # Senza stabili (o con solo beta) non si nasconde nulla.
    assert [s['version'] for s in hide_released_betas(parse_changelog(TEXT.replace('## 4.2.3 ', '## 4.2.3b9 ')))] == ['4.2.4b1', '4.2.3b9']
    # Le note della release su GitHub restano complete.
    assert 'Beta.' in release_notes(text, '4.3.13b8')


def test_missing_and_empty_changelog(tmp_path):
    assert read_changelog(tmp_path) == []
    (tmp_path / 'CHANGELOG.md').write_text('# Novità\n', encoding='utf-8')
    assert read_changelog(tmp_path) == []


def test_changelog_api_reads_installation_and_requires_auth(api_client, tmp_path, monkeypatch):
    monkeypatch.setattr('rt.core.config._default_project_root', lambda: str(tmp_path))
    assert api_client.get('/api/v1/system/changelog').json() == []
    (tmp_path / 'CHANGELOG.md').write_text(TEXT, encoding='utf-8')
    response = api_client.get('/api/v1/system/changelog')
    assert response.status_code == 200
    assert response.json() == parse_changelog(TEXT)
    api_client.headers.pop('Authorization')
    assert api_client.get('/api/v1/system/changelog').status_code == 401


def test_bullets_without_group_title_are_shown_as_news():
    from rt.core.changelog import parse_changelog
    text = "# Novità di RT\n\n## 4.2.6b1 — 2026-10-15\n\n- Prima novità.\n- Seconda.\n"
    assert parse_changelog(text)[0]['groups'] == [{'title': 'Novità', 'items': ['Prima novità.', 'Seconda.']}]


def test_every_release_section_has_items():
    """Una sezione senza punti si vedrebbe vuota nella pagina Novità."""
    from pathlib import Path
    from rt.core.changelog import parse_changelog
    text = (Path(__file__).resolve().parent.parent / 'CHANGELOG.md').read_text(encoding='utf-8')
    for release in parse_changelog(text):
        assert any(group['items'] for group in release['groups']), release['version']
