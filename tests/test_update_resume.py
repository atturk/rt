"""Aggiornamento fonti fallito a metà per la rete: secondo giro sulle unità e «Riprendi»."""
import json

import pytest

from rt.core.lesson_paths import lesson_path
from rt.core.sources import add_source
from rt.llm.client import LLMClient
from rt.llm.errors import NetworkFailure, classify_failure
from tests.test_source_update import legacy


NOTES = "\n\n".join(f"Paragrafo {i}: argomento numero {i} della lezione." for i in range(1, 9)).encode()


def _lesson(tmp_path, monkeypatch):
    legacy(tmp_path)
    lesson = str(tmp_path)
    monkeypatch.setattr('rt.services.classifier.classify_units', lambda *a, **k: None)
    from rt.pipeline.source_update import run_source_update
    add_source(lesson, 'appunti', 'notes.txt', NOTES)
    _patch_rewrite(monkeypatch, [])
    run_source_update(lesson, mode='rebuild', mock=True)
    add_source(lesson, 'appunti', 'nuovi.txt', b"Altro paragrafo nuovo.\n\nE ancora un altro.")
    return lesson


def _read(lesson, name):
    with open(lesson_path(lesson, name), 'rb') as stream:
        return stream.read()


def _outline(prompt):
    """Quattro unità in due capitoli, contigue sui segmenti del prompt (il mock ne fa una sola)."""
    import re
    from rt.core.models import Outline, OutlineMacro, OutlineUnit
    segs = list(dict.fromkeys(re.findall(r"\[(seg_\d{6,})\]", prompt)))
    assert len(segs) >= 4, segs
    cuts = [0, len(segs) // 4, len(segs) // 2, 3 * len(segs) // 4, len(segs)]
    units = [OutlineUnit(id=f"{1 + i // 2}.{1 + i % 2}", title=f"Unità {i + 1}", start_segment_id=segs[cuts[i]],
                         end_segment_id=segs[cuts[i + 1] - 1], key_concepts=["a"]) for i in range(4)]
    return Outline(schema_version="1.0", lesson_title="Lezione",
                   macro_sections=[OutlineMacro(id="1", title="Uno", units=units[:2]),
                                   OutlineMacro(id="2", title="Due", units=units[2:])])


def _patch_rewrite(monkeypatch, fail_unit_ids, *, times=None):
    """Fa fallire per rete la rielaborazione di alcune unità (sempre, o le prime `times` volte)."""
    original = getattr(LLMClient.call_structured, "unpatched", LLMClient.call_structured)
    calls = {"rewrite": [], "outline": 0, "failed": 0}

    def call(self, *args, **kwargs):
        job = kwargs.get("job_name")
        if job == "rewrite":
            label = kwargs.get("unit_id") or ""
            calls["rewrite"].append(label)
            if any(f"({uid}" in label for uid in fail_unit_ids) and (times is None or calls["failed"] < times):
                calls["failed"] += 1
                raise NetworkFailure("('Connection aborted.', RemoteDisconnected('closed'))")
        elif kwargs.get("response_model") is not None and kwargs["response_model"].__name__ == "Outline":
            calls["outline"] += 1
            return _outline(kwargs.get("prompt") or (args[0] if args else ""))
        return original(self, *args, **kwargs)

    call.unpatched = original
    monkeypatch.setattr(LLMClient, "call_structured", call)
    return calls


def test_ssl_eof_and_connection_errors_are_network_failures():
    import requests
    ssl_text = ("HTTPSConnectionPool(host='openrouter.ai', port=443): Max retries exceeded with url: "
                "/api/v1/chat/completions (Caused by SSLError(SSLEOFError(8, '[SSL: UNEXPECTED_EOF_WHILE_READING] "
                "EOF occurred in violation of protocol')))")
    assert isinstance(classify_failure(requests.exceptions.SSLError(ssl_text)), NetworkFailure)
    assert isinstance(classify_failure(Exception(ssl_text)), NetworkFailure)
    aborted = requests.exceptions.ConnectionError("('Connection aborted.', RemoteDisconnected('Remote end closed'))")
    assert isinstance(classify_failure(aborted), NetworkFailure)


def test_network_error_is_retried_on_same_route_before_fallback(monkeypatch):
    from unittest.mock import MagicMock, patch
    import requests
    from pydantic import BaseModel
    from rt.core.config import JobFallbackConfig, JobRoutingConfig, RouteConfig
    from rt.llm.credentials import GLOBAL_CREDENTIALS

    class Item(BaseModel):
        title: str
        summary: str

    monkeypatch.setenv("GOOGLE_API_KEY_1", "key-g1")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "key-deepseek")
    GLOBAL_CREDENTIALS.reload_from_env()
    monkeypatch.setattr("rt.llm.client.time.sleep", lambda s: None)
    client = LLMClient(force_mock=False)
    client.config.jobs["outline"] = JobRoutingConfig(
        max_attempts=2,
        primary_routes=[RouteConfig(route_id="r_g", provider="google", credential="google_1", model="gemini-2.0-flash")],
        fallback=JobFallbackConfig(generic=RouteConfig(route_id="r_d", provider="deepseek", credential="deepseek",
                                                       model="deepseek-chat")))
    calls = []

    def post(url, **kwargs):
        calls.append(url)
        if len(calls) <= 2:
            raise requests.exceptions.SSLError("Max retries exceeded (Caused by SSLError(SSLEOFError(8, 'EOF')))")
        resp = MagicMock()
        resp.status_code = 200
        resp.encoding = "utf-8"
        body = json.dumps({"title": "ok", "summary": "ok"})
        resp.iter_lines.return_value = [
            f'data: {{"choices": [{{"delta": {{"content": {json.dumps(body)}}}, "finish_reason": "stop"}}]}}\n\n'.encode()]
        return resp

    with patch("requests.post", side_effect=post):
        result = client.call_structured(prompt="p", system_prompt="s", response_model=Item, job_name="outline",
                                        unit_id="u1")
    assert result.title == "ok"
    # Due strappi di rete e poi la stessa route risponde: nessun passaggio al ripiego.
    assert len(calls) == 3 and all("googleapis" in url or "generativelanguage" in url for url in calls)


def test_transient_unit_failure_gets_a_second_pass(tmp_path, monkeypatch):
    from rt.pipeline.source_update import run_source_update
    lesson = _lesson(tmp_path, monkeypatch)
    calls = _patch_rewrite(monkeypatch, ["1.2"], times=1)
    result = run_source_update(lesson, mode='rebuild', mock=True)
    assert result["status"] == "draft_validated"
    assert calls["failed"] == 1 and result.get("second_pass")


def test_failed_update_keeps_work_and_resume_redoes_only_missing_units(tmp_path, monkeypatch):
    from rt.pipeline.source_update import run_source_update
    from rt.pipeline import update_resume
    from rt.pipeline.outline import load_outline
    from rt.services.sources_view import sources_view
    lesson = _lesson(tmp_path, monkeypatch)
    before = {name: _read(lesson, name) for name in ("outline.json", "draft.json", "sources.json")}
    units = [u.id for m in load_outline(lesson).macro_sections for u in m.units]
    assert len(units) >= 2
    target = units[-1]
    calls = _patch_rewrite(monkeypatch, [target])

    with pytest.raises(RuntimeError, match=r"2 unità su 3 sono già fatte"):  # solo le unità da riscrivere (una resta uguale)
        run_source_update(lesson, mode='rebuild', mock=True)
    # La lezione è tornata com'era...
    assert {name: _read(lesson, name) for name in before} == before
    # ...ma il lavoro fatto è da parte.
    view = sources_view(lesson)["ripresa"]
    assert view["modo"] == "rebuild"
    assert view["unita_totali"] >= 2 and view["unita_fatte"] == view["unita_totali"] - 1
    assert view["unita_fatte"] >= 1

    calls = _patch_rewrite(monkeypatch, [])
    result = run_source_update(lesson, resume=True, mock=True)
    assert result["status"] == "draft_validated"
    assert calls["outline"] == 0
    assert len(calls["rewrite"]) == 1 and f"({target}" in calls["rewrite"][0]
    assert result["applied_options"]["mode"] == "rebuild"
    assert update_resume.load(lesson) is None
    assert sources_view(lesson)["has_unused_sources"] is False


def test_saved_work_is_dropped_when_sources_change(tmp_path, monkeypatch):
    from rt.pipeline.source_update import run_source_update
    from rt.pipeline import update_resume
    from rt.pipeline.outline import load_outline
    lesson = _lesson(tmp_path, monkeypatch)
    target = [u.id for m in load_outline(lesson).macro_sections for u in m.units][-1]
    _patch_rewrite(monkeypatch, [target])
    with pytest.raises(RuntimeError):
        run_source_update(lesson, mode='rebuild', mock=True)
    assert update_resume.load(lesson) is not None
    add_source(lesson, 'appunti', 'altri.txt', b"Fonte arrivata dopo.")
    assert update_resume.load(lesson) is None
    with pytest.raises(ValueError, match="da riprendere"):
        run_source_update(lesson, resume=True, mock=True)


def test_new_update_replaces_saved_work(tmp_path, monkeypatch):
    from rt.pipeline.source_update import run_source_update
    from rt.pipeline import update_resume
    from rt.pipeline.outline import load_outline
    lesson = _lesson(tmp_path, monkeypatch)
    target = [u.id for m in load_outline(lesson).macro_sections for u in m.units][-1]
    _patch_rewrite(monkeypatch, [target])
    with pytest.raises(RuntimeError):
        run_source_update(lesson, mode='rebuild', mock=True)
    _patch_rewrite(monkeypatch, [])
    run_source_update(lesson, mode='rebuild', mock=True)
    assert update_resume.load(lesson) is None
