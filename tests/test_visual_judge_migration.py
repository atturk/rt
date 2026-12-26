"""4.3.15: Controllo visivo acceso solo se ha un modello; il modello messo dalla guidata non lo accende."""
from pathlib import Path

import pytest
import yaml

from rt.core.config import _load_config_dir, load_config
from rt.llm.enrichment_media import visual_judge_enabled


def _write(tmp_path, flag):
    (tmp_path / "rt").mkdir()
    judge = tmp_path / "rt" / "enrichment_judge.yaml"
    judge.write_text(yaml.safe_dump({"primary": {"provider": "openrouter", "credential": "openrouter", "model": "main/model"}}))
    general = tmp_path / "general.yaml"
    data = {"recall": {"custom_types": []}}
    if flag is not None:
        data["enrichment"] = {"mode": "manual", "visual_judge": flag}
    general.write_text(yaml.safe_dump(data))
    return general, judge


@pytest.mark.parametrize("flag", [None, False])
def test_wizard_model_is_removed_once_when_flag_was_off(tmp_path, flag):
    general, judge = _write(tmp_path, flag)
    load_config(str(general))  # la migrazione gira alla lettura di general.yaml
    assert not judge.exists()
    assert not visual_judge_enabled(_load_config_dir(str(tmp_path)))
    saved = yaml.safe_load(general.read_text())
    assert saved["_migrations"]["visual_judge_route"] is True
    assert "visual_judge" not in (saved.get("enrichment") or {})
    # Scelto dopo, da Impostazioni → Modelli: resta e accende il controllo.
    judge.write_text(yaml.safe_dump({"primary": {"provider": "openrouter", "credential": "openrouter", "model": "vision/model"}}))
    load_config(str(general))
    assert judge.exists()
    assert visual_judge_enabled(_load_config_dir(str(tmp_path)))


def test_model_kept_when_flag_was_on(tmp_path):
    general, judge = _write(tmp_path, True)
    load_config(str(general))
    assert judge.exists() and visual_judge_enabled(_load_config_dir(str(tmp_path)))


def test_clear_phase_turns_visual_judge_off(tmp_path, monkeypatch):
    from tests.api_support import isolated_workspace
    from rt.services.connections_service import clear_phase
    from rt.services.settings_service import save_route

    isolated_workspace(tmp_path, monkeypatch)
    root = Path.cwd()
    with (root / "config" / "general.yaml").open("a") as f:
        f.write("credentials:\n  - name: openrouter\n    provider: openrouter\n    env_var: OPENROUTER_API_KEY\n")
    save_route(root, "enrichment_judge", "primary", "openrouter", "openrouter", "vision/model", "https://openrouter.ai/api/v1", False)
    assert (root / "config" / "rt" / "enrichment_judge.yaml").is_file()
    assert clear_phase(root, "enrichment_judge") == "Controllo visivo spento."
    assert not (root / "config" / "rt" / "enrichment_judge.yaml").exists()
    with pytest.raises(ValueError):
        clear_phase(root, "rewrite")
