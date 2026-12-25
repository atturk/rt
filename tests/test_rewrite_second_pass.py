from rt.pipeline import rewrite


def test_second_pass_keeps_phase_counter(monkeypatch):
    """Il ritentativo delle unità fallite per rete continua il contatore della fase intera."""
    seen = {}

    def fake_run(lesson_dir, **kwargs):
        seen.update(kwargs)
        return {"status": "draft_validated", "processed_units": 4}

    monkeypatch.setattr(rewrite, "_run_rewrite", fake_run)
    first = {"processed_units": 1, "failed_units": [{"unit_id": u} for u in ("1.2", "1.3", "2.1", "2.2")]}
    result = rewrite._second_pass("lesson", first, force_mock=True, ctx=None)
    assert seen["changed_unit_ids"] == ["1.2", "1.3", "2.1", "2.2"]
    assert seen["progress_base"] == (1, 5)
    assert result["processed_units"] == 5
