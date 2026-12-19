"""Icone dell'app nella guida del sito: «:icona-nome:» diventa l'SVG di docs/guida/icone."""
import os

import pytest

from scripts.build_docs_site import inserisci_icone, prepare_site_docs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def test_inserisce_svg_e_lascia_i_due_punti(tmp_path):
    (tmp_path / "brain.svg").write_text('<svg class="lucide lucide-brain"></svg>\n', encoding="utf-8")
    out = inserisci_icone("| :icona-brain: **Domande** | ore 10:30 |", str(tmp_path))
    assert out == '| <span class="rt-icona"><svg class="lucide lucide-brain"></svg></span> **Domande** | ore 10:30 |'


def test_icona_mancante_ferma_la_build(tmp_path):
    with pytest.raises(FileNotFoundError):
        inserisci_icone(":icona-inesistente:", str(tmp_path))


def test_pagine_del_sito_senza_segnaposto(tmp_path):
    prepare_site_docs(str(tmp_path / "site_docs"), update_mkdocs=False)
    testi = [p.read_text(encoding="utf-8") for p in (tmp_path / "site_docs").glob("*.md")]
    assert any('class="rt-icona"' in t for t in testi)
    assert not any(":icona-" in t for t in testi)
