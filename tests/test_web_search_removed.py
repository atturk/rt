"""
La ricerca web (SearXNG) è stata tolta nella 4.3.12: le chiavi rimaste nei general.yaml
esistenti si eliminano al primo caricamento, senza errori, e le API non la espongono più.
"""
import yaml

from rt.core.config import load_config
from tests.api_support import isolated_workspace


def test_old_web_search_keys_are_dropped_from_general_yaml(tmp_path, monkeypatch):
    isolated_workspace(tmp_path, monkeypatch)
    general = tmp_path / "work" / "config" / "general.yaml"
    data = yaml.safe_load(general.read_text(encoding="utf-8")) or {}
    data.update(searxng_base_url="http://localhost:8088", contextual_web_search=True)
    general.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")

    cfg = load_config()
    assert not hasattr(cfg, "searxng_base_url")
    saved = yaml.safe_load(general.read_text(encoding="utf-8"))
    assert "searxng_base_url" not in saved and "contextual_web_search" not in saved
    assert {k: v for k, v in data.items() if k not in ("searxng_base_url", "contextual_web_search")}.items() <= saved.items()
