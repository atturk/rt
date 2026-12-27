"""Senza modello decisionale utilizzabile RT non mostra errori tecnici."""
from unittest.mock import MagicMock, patch

import pytest

from rt.llm import jev_client as jev
from rt.pipeline.add_images import compute_image_hash, run_add_images
from rt.services.errors import Conflict
from tests.api_support import mock_png
from tests.test_add_images_mapping import lesson  # noqa: F401  (fixture)


@pytest.fixture
def no_key(monkeypatch):
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    monkeypatch.setattr(GLOBAL_CREDENTIALS, "get_api_key", lambda name: None)


def test_images_without_decision_model_are_placed_from_text(lesson, tmp_path, monkeypatch, no_key):  # noqa: F811
    import rt.pipeline.add_images as add_images
    monkeypatch.delenv("RT_IMAGES_READER", raising=False)
    monkeypatch.setattr(jev, "call_jev", MagicMock(side_effect=AssertionError("niente chiamata")))
    monkeypatch.setattr(jev, "_ORIG_CALL_JEV", jev.call_jev)
    fallback = []

    def by_description(lesson_dir, outline, images, **kwargs):
        fallback.extend(h for h, _, _ in images)
        return {"1.1": list(fallback)}, {}
    monkeypatch.setattr(add_images, "_place_by_description", by_description)
    folder = tmp_path / "foto"
    folder.mkdir()
    for i in range(3):
        (folder / f"f{i}.png").write_bytes(mock_png(f"foto{i}"))
    result = run_add_images(lesson, input_path=str(folder), tolerate_failures=True)
    assert not result["failed_units"]
    assert sorted(fallback) == sorted(compute_image_hash(mock_png(f"foto{i}")) for i in range(3))


def test_refusal_answer_is_a_readable_refused_error(monkeypatch):
    from rt.llm.credentials import GLOBAL_CREDENTIALS
    monkeypatch.setattr(GLOBAL_CREDENTIALS, "get_api_key", lambda name: "k")
    response = MagicMock(status_code=200)
    response.json.return_value = {"model": "m", "answers": {"a": {"type": "refusal"}}, "usage": {}}
    with patch("rt.llm.jev_client.requests.post", return_value=response):
        with pytest.raises(jev.JevError) as err:
            jev.call_jev("x", {"a": jev.JevNoulQuestion(instructions="?")}, job_name="t")
    assert err.value.refused and "non ha voluto rispondere" in str(err.value)


def test_manual_job_without_key_is_a_clear_conflict(no_key):
    from types import SimpleNamespace
    with pytest.raises(Conflict) as err:
        jev.ensure_classifier_job(SimpleNamespace(mode="manual", model="typesafe/jev-1.13", credential="openrouter"))
    assert "Modelli decisionali" in err.value.message
    jev.ensure_classifier_job(SimpleNamespace(mode="off", model="", credential=""))
