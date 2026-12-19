"""Test di regressione per gli avvisi CodeQL: regex lineari su input patologici e niente dettagli di eccezioni esterne nelle risposte API."""
import time
from unittest.mock import patch

from pydantic import BaseModel

from rt.llm.client import LLMClient
from rt.llm.jev_client import JevError
from rt.services.document_edit_service import _parse_structure
from rt.services.enrichment_service import strip_generated
from rt.telegram.client import TelegramAPIError
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


def test_parse_preview_handles_pathological_spaces_in_linear_time():
    payload = "## 1. " + (" " * 50000) + "Sezione\n### 1.1 " + (" " * 50000) + "Unità\nCorpo.\n"
    bad_payload = "## " + (" " * 50000) + "\n### " + (" " * 50000) + "\n"

    t0 = time.monotonic()
    macros, errors = _parse_structure(payload)
    bad_macros, bad_errors = _parse_structure(bad_payload)
    elapsed = time.monotonic() - t0

    assert elapsed < 1.0
    assert len(macros) == 1 and macros[0].title == "Sezione"
    assert macros[0].units[0].title == "Unità"
    assert errors == []
    assert bad_macros == [] and len(bad_errors) == 2


def test_strip_generated_handles_repeated_unclosed_markers_in_linear_time():
    unclosed = ("<!-- rt-enrichment:start:abcd1234 -->\n" * 5000) + "testo finale"
    t0 = time.monotonic()
    out = strip_generated(unclosed)
    elapsed = time.monotonic() - t0
    assert elapsed < 1.0
    assert out == unclosed

    closed = "prima\n<!-- rt-enrichment:start:abcd1234 -->\n![x](a.png)\n<!-- rt-enrichment:end -->\ndopo"
    assert strip_generated(closed) == "prima\n\n\n\ndopo"


def test_mock_review_handles_repeated_source_markers_in_linear_time():
    class _ReviewFindingList(BaseModel):
        issues: list = []

    _ReviewFindingList.__name__ = "ReviewFindingList"
    prompt = (
        "UNITÀ: 1.1\nTESTO RIELABORATO:\nTesto di prova.\n\n"
        + ("TRASCRIZIONE SORGENTE senza chiusura " * 5000)
        + "\nTRASCRIZIONE SORGENTE:\n[seg_000001] Frase sorgente\n"
    )
    client = LLMClient(force_mock=True)
    t0 = time.monotonic()
    result = client._generate_mock_response("review", prompt, _ReviewFindingList)
    elapsed = time.monotonic() - t0

    assert elapsed < 1.0
    assert result.issues


def test_api_does_not_leak_external_exception_details(api_client, rt_db, tmp_path, monkeypatch, caplog):
    from rt.core import components

    ws = isolated_workspace(tmp_path, monkeypatch)
    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]

    monkeypatch.setenv("PLAYWRIGHT_BROWSERS_PATH", str(tmp_path / "browsers"))
    monkeypatch.setattr(components, "start_download", lambda cid: None)
    monkeypatch.setattr(
        "rt.llm.enrichment_media.launch_capture_browser",
        lambda p, **kw: (_ for _ in ()).throw(RuntimeError("internal-secret-browser-trace")),
    )

    with caplog.at_level("ERROR"):
        pdf_res = api_client.get(f"/api/v1/lessons/{lid}/export?format=pdf")
    assert pdf_res.status_code == 500
    assert pdf_res.json()["error"]["code"] == "pdf_browser_failed"
    assert "internal-secret-browser-trace" not in pdf_res.text

    with caplog.at_level("WARNING"):
        with patch("rt.telegram.notify.detect_private_chat", side_effect=TelegramAPIError("raw-telegram-trace")):
            tg_res = api_client.post("/api/v1/settings/telegram/chat", json={"bot_token": "123456:ABC"})
    assert tg_res.status_code == 502
    assert tg_res.json()["error"]["code"] == "telegram_unreachable"
    assert "raw-telegram-trace" not in tg_res.text

    with caplog.at_level("ERROR"):
        with patch("rt.llm.jev_client.call_jev", side_effect=JevError("raw-jev-probe-trace")):
            dm_res = api_client.post("/api/v1/settings/decision-model/probe", json={
                "model": "decision/example", "credential": "openrouter", "enabled": True,
                "shadow": True, "threshold": 0.9, "prefilter_type": "choice",
            })
            clf_res = api_client.post("/api/v1/settings/classifier/probe", json={
                "model": "decision/example", "credential": "openrouter", "timeout_seconds": 15.0,
                "request_type": "choice",
            })
    assert dm_res.status_code == 422, dm_res.text
    assert dm_res.json()["error"]["code"] == "decision_protocol_failed"
    assert clf_res.status_code == 422, clf_res.text
    assert clf_res.json()["error"]["code"] == "decision_protocol_failed"
    assert "raw-jev-probe-trace" not in dm_res.text
    assert "raw-jev-probe-trace" not in clf_res.text
    assert any("raw-jev-probe-trace" in r.getMessage() or (r.exc_text and "raw-jev-probe-trace" in r.exc_text) for r in caplog.records)
