"""Test per il gestore dei componenti scaricabili (/api/v1/components, desktop browser, attesa job)."""
import io
import json
import sys
import threading
import time
from types import SimpleNamespace

import pytest

from rt import desktop
from rt.core import components, onnx_stt
from rt.core.filelock import acquire_file_lock, release_file_lock
from rt.services.context import CancelToken, RunCancelled, RunContext
from rt.services.pipeline_service import emit_stt_progress


@pytest.fixture(autouse=True)
def _playwright_revision(monkeypatch):
    # I test usano chromium_headless_shell-1243: la revisione non dipende dal playwright installato.
    monkeypatch.setattr(components, "current_playwright_headless_revision", lambda: "1243")
    # Di base il download passa da Playwright; i test della ripresa forniscono il proprio elenco.
    monkeypatch.setattr(components, "_playwright_dry_run_downloads", lambda env, kwargs: None)


@pytest.fixture
def isolated_data(tmp_path, monkeypatch):
    fake_home = tmp_path / "fake_home"
    fake_home.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    monkeypatch.setenv("PYTHON_KEYRING_BACKEND", "keyring.backends.null.Keyring")
    monkeypatch.setenv("RT_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("RT_STT_MODELS_DIR", raising=False)
    monkeypatch.setenv("PLAYWRIGHT_BROWSERS_PATH", str(tmp_path / "browsers"))
    components._active.clear()
    onnx_stt.clear_loaded()
    yield tmp_path
    components._active.clear()
    onnx_stt.clear_loaded()


def test_components_api_initial_and_404(api_client, isolated_data, monkeypatch):
    from rt.core import materials
    from rt.llm import enrichment_media

    monkeypatch.setattr(onnx_stt, "available", lambda: True)
    monkeypatch.setattr(components, "browser_available", lambda: True)
    monkeypatch.setattr(components.sys, "platform", "darwin")
    monkeypatch.setattr("rt.core.config.is_apple_silicon", lambda: True)
    monkeypatch.setattr("rt.core.config.effective_engine", lambda cfg=None: "macparakeet")
    monkeypatch.setattr(enrichment_media, "detect_system_browser", lambda: None)
    monkeypatch.setattr(materials, "_has_keynote", lambda: False)
    monkeypatch.setattr(materials, "_has_powerpoint", lambda: False)
    monkeypatch.setattr(materials, "_soffice", lambda: None)

    res = api_client.get("/api/v1/components")
    assert res.status_code == 200
    items = {c["id"]: c for c in res.json()}
    assert set(items) == {"macparakeet", "transcription", "browser", "libreoffice"}
    assert items["macparakeet"]["state"] == "not_downloaded"
    assert items["macparakeet"]["required"] is True
    assert items["macparakeet"]["name"] == "Motore di trascrizione RT"
    assert items["macparakeet"]["detail"] == "Parakeet v3 di NVIDIA, ottimizzato per Apple Silicon"
    assert items["transcription"]["state"] == "not_downloaded"
    assert items["transcription"]["required"] is False
    assert items["transcription"]["name"] == "Motore di trascrizione RT"
    assert items["transcription"]["approx_bytes"] == 900 * 1024 * 1024
    assert items["transcription"]["description"] == "non più usato: puoi eliminarlo per liberare spazio"
    assert items["transcription"]["detail"] == "Parakeet v3 di NVIDIA, adattato da RT"
    assert items["browser"]["state"] == "not_downloaded"
    assert items["browser"]["required"] is True
    assert items["browser"]["system_browser"] is None
    assert items["browser"]["in_use"] is None
    assert items["browser"]["name"] == "Browser per PDF e catture"
    assert items["browser"]["detail"] == "Chrome Headless Shell (versione minima)"
    assert items["browser"]["description"] == "Serve per esportare in PDF e per le visualizzazioni: scaricalo"
    assert items["libreoffice"]["state"] == "not_downloaded"
    assert items["libreoffice"]["required"] is True
    assert items["libreoffice"]["system_app"] is None
    assert items["libreoffice"]["in_use"] is None
    assert items["libreoffice"]["name"] == "Convertitore delle presentazioni"
    assert items["libreoffice"]["detail"] == f"LibreOffice {components.LIBREOFFICE_VERSION} (MPL-2.0)"
    assert items["libreoffice"]["approx_bytes"] == components.LIBREOFFICE_MAC_BYTES
    assert items["libreoffice"]["description"] == "Serve per trasformare le presentazioni (.pptx) in slide: scaricalo"

    monkeypatch.setattr(
        enrichment_media,
        "detect_system_browser",
        lambda: enrichment_media.SystemBrowser(name="Microsoft Edge", channel="msedge"),
    )
    items_with_edge = {c["id"]: c for c in api_client.get("/api/v1/components").json()}
    assert items_with_edge["browser"]["required"] is True
    assert items_with_edge["browser"]["system_browser"] == "Microsoft Edge"
    assert items_with_edge["browser"]["in_use"] == "system"

    monkeypatch.setattr("rt.core.config.effective_engine", lambda cfg=None: "parakeet")
    items_onnx = {c["id"]: c for c in api_client.get("/api/v1/components").json()}
    assert items_onnx["macparakeet"]["required"] is False
    assert items_onnx["transcription"]["required"] is True

    assert api_client.post("/api/v1/components/unknown/download").status_code == 404
    assert api_client.post("/api/v1/components/unknown/cancel").status_code == 404
    assert api_client.delete("/api/v1/components/unknown").status_code == 404


def test_transcription_download_progress_lock_pause_resume_and_delete(api_client, isolated_data, monkeypatch):
    monkeypatch.setattr(onnx_stt, "available", lambda: True)
    models_root = isolated_data / "models"
    # Pre-popola vecchio modello int8 e VAD Silero per verificare la pulizia post-download
    legacy_int8 = models_root / onnx_stt.LEGACY_MODEL_NAME
    legacy_vad = models_root / onnx_stt.LEGACY_VAD_NAME
    legacy_int8.mkdir(parents=True)
    legacy_vad.mkdir(parents=True)
    (legacy_int8 / "encoder-model.int8.onnx").write_bytes(b"old")
    (legacy_vad / "silero_vad.onnx").write_bytes(b"vad")

    lock_seen = []
    started = threading.Event()
    allow_finish = threading.Event()

    def fake_download(name=onnx_stt.MODEL_DIR_NAME, quantization=onnx_stt.QUANTIZATION, *, on_progress=None, on_stats=None, cancel_token=None):
        lock_seen.append((name, (models_root / ".lock").exists()))
        target = models_root / name
        partial = models_root / f"{name}.partial"
        partial.mkdir(parents=True, exist_ok=True)
        (partial / "encoder-model.q8pc.onnx.part").write_bytes(b"123456")
        if on_stats:
            on_stats({
                "downloaded_bytes": 450 * 1024 * 1024,
                "total_bytes": 900 * 1024 * 1024,
                "percent": 50,
                "eta_seconds": 120.0,
                "eta_label": "circa 2 min",
            })
        started.set()
        while not allow_finish.is_set():
            if cancel_token is not None and getattr(cancel_token, "cancelled", False):
                raise RuntimeError("Trascrizione annullata")
            time.sleep(0.02)
        target.mkdir(parents=True, exist_ok=True)
        (target / "encoder-model.q8pc.onnx").write_bytes(b"ok" * 100)
        return str(target)

    monkeypatch.setattr(onnx_stt, "_download_resumable", fake_download)

    # 1. Avvio download e seconda chiamata idempotente (niente doppio download)
    res = api_client.post("/api/v1/components/transcription/download")
    assert res.status_code == 202
    assert started.wait(timeout=3.0)
    assert lock_seen == [(onnx_stt.MODEL_DIR_NAME, True)]

    res_dup = api_client.post("/api/v1/components/transcription/download")
    assert res_dup.status_code == 202

    listed = {c["id"]: c for c in api_client.get("/api/v1/components").json()}
    t = listed["transcription"]
    assert t["state"] == "downloading"
    assert t["percent"] == 50
    assert t["eta_label"] == "circa 2 min"

    # 2. Pausa: ferma il thread, mantiene i .part e passa a paused
    paused = api_client.post("/api/v1/components/transcription/cancel")
    assert paused.status_code == 200
    assert paused.json()["state"] == "paused"
    assert (models_root / f"{onnx_stt.MODEL_DIR_NAME}.partial" / "encoder-model.q8pc.onnx.part").is_file()
    assert not (models_root / ".lock").exists()

    # 3. Riprendi e completa -> ready (e vecchio int8 + silero eliminati)
    allow_finish.set()
    resumed = api_client.post("/api/v1/components/transcription/download")
    assert resumed.status_code == 202
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        t = {c["id"]: c for c in api_client.get("/api/v1/components").json()}["transcription"]
        if t["state"] == "ready":
            break
        time.sleep(0.02)
    assert t["state"] == "ready"
    assert t["percent"] == 100
    assert onnx_stt.model_ready()
    assert not legacy_int8.exists()
    assert not legacy_vad.exists()

    # 4. Elimina -> pulisce file e stato in memoria
    onnx_stt._loaded["asr"] = object()
    deleted = api_client.delete("/api/v1/components/transcription")
    assert deleted.status_code == 200
    assert deleted.json()["state"] == "not_downloaded"
    assert not onnx_stt.model_ready()
    assert "asr" not in onnx_stt._loaded


def test_browser_download_parses_progress_logs_and_deletes(api_client, isolated_data, monkeypatch):
    monkeypatch.setattr(components, "browser_available", lambda: True)
    commands = []

    class FakeProc:
        def __init__(self, cmd, *a, **kw):
            commands.append(cmd)
            self.pid = 424242
            self.stdout = io.BytesIO(
                b"Downloading Chromium\r"
                b"|====      |  45% of 105.4 MiB\r"
                b"|==========| 100% of 105.4 MiB\n"
            )
            self.returncode = 0

        def poll(self):
            return self.returncode

        def wait(self):
            target = isolated_data / "browsers" / "chromium_headless_shell-1243"
            target.mkdir(parents=True, exist_ok=True)
            (target / "chrome-headless-shell").write_bytes(b"binary")
            return 0

    monkeypatch.setattr(components.subprocess, "Popen", FakeProc)

    res = api_client.post("/api/v1/components/browser/download")
    assert res.status_code == 202
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        b = {c["id"]: c for c in api_client.get("/api/v1/components").json()}["browser"]
        if b["state"] == "ready":
            break
        time.sleep(0.02)
    assert b["state"] == "ready"
    assert commands == [components._playwright_install_command()]
    log_text = (isolated_data / "logs" / "browser-install.log").read_text(encoding="utf-8")
    assert "45% of 105.4 MiB" in log_text

    deleted = api_client.delete("/api/v1/components/browser")
    assert deleted.status_code == 200
    assert deleted.json()["state"] == "not_downloaded"
    assert not components.browser_ready()


def test_browser_download_progress_follows_partial_zip_between_playwright_steps(isolated_data, monkeypatch, tmp_path):
    """Senza terminale Playwright scrive il % solo ogni 10%: i byte vengono dallo zip parziale."""
    monkeypatch.setattr(components, "browser_available", lambda: True)
    tmp = tmp_path / "tmp"
    for name in ("TMPDIR", "TEMP", "TMP"):
        monkeypatch.setenv(name, str(tmp))
    zip_dir = tmp / "playwright-download-abc"
    zip_dir.mkdir(parents=True)
    zip_path = zip_dir / "playwright-download-chromium-headless-shell-mac-arm64-1260.zip"
    seen = []

    class SlowStdout:
        def __init__(self):
            self.step = 0

        def read(self, _n):
            self.step += 1
            if self.step == 1:
                return b"|          |   0% of 10 MiB\n"
            if self.step == 2:
                zip_path.write_bytes(b"x" * (3 * 1024 * 1024))
                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline:
                    st = components._read_all_states().get(components.BROWSER_ID) or {}
                    if (st.get("downloaded_bytes") or 0) > 0:
                        seen.append(st)
                        break
                    time.sleep(0.05)
                return b"|==========| 100% of 10 MiB\n"
            return b""

    class FakeProc:
        def __init__(self, cmd, *a, **kw):
            self.pid = 4242
            self.stdout = SlowStdout()

        def poll(self):
            return 0

        def wait(self):
            target = isolated_data / "browsers" / "chromium_headless_shell-1260"
            target.mkdir(parents=True, exist_ok=True)
            (target / "chrome-headless-shell").write_bytes(b"binary")
            return 0

    monkeypatch.setattr(components.subprocess, "Popen", FakeProc)
    assert components.run_browser_download_sync() is True
    assert seen and seen[0]["downloaded_bytes"] == 3 * 1024 * 1024
    assert seen[0]["percent"] == 30 and seen[0]["total_bytes"] == 10 * 1024 * 1024


def test_parse_playwright_dry_run_lists_urls_with_fallbacks():
    text = (
        "Chrome Headless Shell 161 (playwright chromium-headless-shell v1260)\n"
        "  Install location:    /b/chromium_headless_shell-1260\n"
        "  Download url:        https://cdn.example/builds/cft/161/mac-arm64/chrome-headless-shell-mac-arm64.zip\n"
        "\n"
        "FFmpeg (playwright ffmpeg v1013)\n"
        "  Install location:    /b/ffmpeg-1013\n"
        "  Download url:        https://cdn.example/a/builds/ffmpeg/1013/ffmpeg-mac-arm64.zip\n"
        "  Download fallback 1: https://mirror.example/a/builds/ffmpeg/1013/ffmpeg-mac-arm64.zip\n"
    )
    items = components._parse_playwright_dry_run(text)
    assert [it["dir"] for it in items] == ["/b/chromium_headless_shell-1260", "/b/ffmpeg-1013"]
    assert len(items[1]["urls"]) == 2


def _range_server(files):
    """Server HTTP locale con Range (206/416), come il CDN di Playwright."""
    import http.server
    import re as _re

    hits = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            data = files.get(self.path)
            if data is None:
                self.send_error(404)
                return
            hits.append((self.path, self.headers.get("Range")))
            start = 0
            m = _re.match(r"bytes=(\d+)-", self.headers.get("Range") or "")
            if m:
                start = int(m.group(1))
                if start >= len(data):
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{len(data)}")
                    self.end_headers()
                    return
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {start}-{len(data) - 1}/{len(data)}")
            else:
                self.send_response(200)
            self.send_header("Content-Length", str(len(data) - start))
            self.end_headers()
            self.wfile.write(data[start:])

        def log_message(self, *_a):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}", hits


def test_browser_download_resumes_partial_zip_and_installs_from_local_copy(isolated_data, monkeypatch):
    """Dopo Pausa RT riprende lo zip da dove era (Range) e Playwright lo installa dalla copia locale."""
    import urllib.request

    monkeypatch.setattr(components, "browser_available", lambda: True)
    payload = bytes(range(256)) * 4096  # 1 MiB
    path = "/builds/cft/161/mac-arm64/chrome-headless-shell-mac-arm64.zip"
    srv, base, hits = _range_server({path: payload})
    browsers = isolated_data / "browsers"
    monkeypatch.setattr(components, "_playwright_dry_run_downloads", lambda env, kwargs: [
        {"dir": str(browsers / "chromium_headless_shell-1243"), "urls": [base + path]},
    ])
    # Pausa precedente: metà zip già scaricata, annotata come lo fa RT
    part = browsers / ".rt-download" / "chrome-headless-shell-mac-arm64.zip.part"
    part.parent.mkdir(parents=True)
    part.write_bytes(payload[:400_000])
    components._write_part_meta(str(part), "url:" + base + path, None)
    assert components.get_component("browser")["state"] == "paused"
    assert components.get_component("browser")["downloaded_bytes"] >= 400_000

    served = {}

    class FakeProc:
        def __init__(self, cmd, *a, env=None, **kw):
            host = env["PLAYWRIGHT_DOWNLOAD_HOST"]
            assert host.startswith("http://127.0.0.1:") and host != base
            assert "127.0.0.1" in env["NO_PROXY"]
            with urllib.request.urlopen(host + path) as resp:
                served["bytes"] = resp.read()
            self.pid = 4243
            self.stdout = io.BytesIO(b"|==========| 100% of 1 MiB\n")

        def poll(self):
            return 0

        def wait(self):
            target = browsers / "chromium_headless_shell-1243"
            target.mkdir(parents=True, exist_ok=True)
            (target / "chrome-headless-shell").write_bytes(b"binary")
            return 0

    monkeypatch.setattr(components.subprocess, "Popen", FakeProc)
    try:
        assert components.run_browser_download_sync() is True
    finally:
        srv.shutdown()
    assert hits == [(path, "bytes=400000-")]
    assert served["bytes"] == payload
    assert not (browsers / ".rt-download").exists()
    assert components.get_component("browser")["state"] == "ready"


def test_browser_download_pause_keeps_partial_zip(isolated_data, monkeypatch):
    monkeypatch.setattr(components, "browser_available", lambda: True)
    browsers = isolated_data / "browsers"
    monkeypatch.setattr(components, "_playwright_dry_run_downloads", lambda env, kwargs: [
        {"dir": str(browsers / "chromium_headless_shell-1243"), "urls": ["https://cdn.example/x/shell.zip"]},
    ])
    cancel = threading.Event()

    def fake_download(url, part_path, **kw):
        with open(part_path, "wb") as fh:
            fh.write(b"x" * 1000)
        kw["on_bytes"](1000, 5000)
        cancel.set()
        raise RuntimeError(kw["cancel_message"])

    monkeypatch.setattr(components, "_download_resumable_file", fake_download)
    monkeypatch.setattr(components.subprocess, "Popen", lambda *a, **kw: pytest.fail("Playwright non deve partire"))
    assert components.run_browser_download_sync(cancel_event=cancel) is False
    st = components.get_component("browser")
    assert st["state"] == "paused"
    assert st["downloaded_bytes"] == 1000
    assert (browsers / ".rt-download" / "shell.zip.part").exists()

    components.delete_component("browser")
    assert not (browsers / ".rt-download").exists()


def test_browser_network_error_keeps_partial_zip_with_clear_message(isolated_data, monkeypatch):
    monkeypatch.setattr(components, "browser_available", lambda: True)
    browsers = isolated_data / "browsers"
    monkeypatch.setattr(components, "_playwright_dry_run_downloads", lambda env, kwargs: [
        {"dir": str(browsers / "chromium_headless_shell-1243"),
         "urls": ["https://cdn.example/x/shell.zip", "https://mirror.example/x/shell.zip"]},
    ])
    tried = []

    def fake_download(url, part_path, **kw):
        tried.append(url)
        with open(part_path, "ab") as fh:
            fh.write(b"x" * 500)
        raise components.ComponentError("Download di browser non riuscito: getaddrinfo ENOTFOUND")

    monkeypatch.setattr(components, "_download_resumable_file", fake_download)
    assert components.run_browser_download_sync() is False
    st = components.get_component("browser")
    assert tried == ["https://cdn.example/x/shell.zip", "https://mirror.example/x/shell.zip"]
    assert st["state"] == "error" and st["error"] == components.BROWSER_NETWORK_ERROR
    assert "ENOTFOUND" in st["error_detail"]
    assert st["downloaded_bytes"] == 1000  # Riprova riparte da qui


def test_playwright_error_message_skips_node_stack():
    lines = ["|■■■■      |  53% of 139 MiB", "Error: getaddrinfo ENOTFOUND cdn.playwright.dev",
             "    at ClientRequest.<anonymous>", "at ChildProcess._handle.onexit (node:internal/child_process:324:12)"]
    assert components._playwright_error_message(lines, 1) == components.BROWSER_NETWORK_ERROR
    assert components._playwright_error_message(["Error: spazio esaurito", "at x (y:1:2)"], 1) == "spazio esaurito"


def test_resume_interrupted_downloads_restarts_only_auto_resume(isolated_data, monkeypatch):
    monkeypatch.setattr(onnx_stt, "available", lambda: True)
    started = []
    monkeypatch.setattr(components, "start_download", lambda cid: started.append(cid) or components.get_component(cid))

    components._write_component_state(components.TRANSCRIPTION_ID, {
        "state": "downloading",
        "auto_resume": True,
        "percent": 35,
    })
    components._write_component_state(components.BROWSER_ID, {
        "state": "paused",
        "auto_resume": False,
        "percent": 20,
    })

    resumed = components.resume_interrupted_downloads()
    assert resumed == ["transcription"]
    assert started == ["transcription"]


def test_ensure_capture_browser_does_not_download_and_cleans_old_browsers(isolated_data, monkeypatch):
    monkeypatch.setattr(desktop.bundle, "kind", lambda: "macos")
    monkeypatch.setattr(components, "current_playwright_headless_revision", lambda: "1243")

    browsers = isolated_data / "browsers"
    old_full = browsers / "chromium-1200"
    old_shell = browsers / "chromium_headless_shell-1100"
    cur_shell = browsers / "chromium_headless_shell-1243" / "chrome-headless-shell-mac-arm64" / "chrome-headless-shell"
    old_full.mkdir(parents=True)
    (old_full / "big.bin").write_bytes(b"x" * 2048)
    old_shell.mkdir(parents=True)
    (old_shell / "old.bin").write_bytes(b"y" * 1024)
    cur_shell.parent.mkdir(parents=True)
    cur_shell.write_bytes(b"shell")

    monkeypatch.setattr(
        components.subprocess,
        "Popen",
        lambda *a, **kw: (_ for _ in ()).throw(AssertionError("Nessun download automatico all'avvio")),
    )
    messages = []
    desktop.ensure_capture_browser(messages.append)

    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline and (old_full.exists() or old_shell.exists()):
        time.sleep(0.02)

    assert messages == []
    assert not old_full.exists()
    assert not old_shell.exists()
    assert cur_shell.is_file()
    assert components.get_component(components.BROWSER_ID)["state"] == "ready"


def test_worker_waits_for_active_download_and_emits_progress(isolated_data, monkeypatch):
    models_root = isolated_data / "models"
    lpath = components.lock_path_for(components.TRANSCRIPTION_ID)
    acquire_file_lock(lpath)
    components._write_component_state(components.TRANSCRIPTION_ID, {
        "state": "downloading",
        "auto_resume": True,
        "downloaded_bytes": 378 * 1024 * 1024,
        "total_bytes": 900 * 1024 * 1024,
        "percent": 42,
        "eta_label": "circa 6 min",
    })

    def finish_other_download():
        time.sleep(0.15)
        (models_root / onnx_stt.MODEL_DIR_NAME).mkdir(parents=True, exist_ok=True)
        release_file_lock(lpath)

    t = threading.Thread(target=finish_other_download, daemon=True)
    t.start()

    seen = []
    model_path = components.ensure_transcription_model(on_progress=seen.append)
    t.join(timeout=2.0)

    assert model_path == str(models_root / onnx_stt.MODEL_DIR_NAME)
    assert any("42%" in m and "circa 6 min" in m for m in seen)


def test_worker_wait_respects_cancel_token(isolated_data):
    lpath = components.lock_path_for(components.TRANSCRIPTION_ID)
    acquire_file_lock(lpath)
    try:
        token = CancelToken()
        token.cancel()
        with pytest.raises(RunCancelled):
            components.ensure_transcription_model(cancel_token=token)
    finally:
        release_file_lock(lpath)


def test_emit_stt_progress_extracts_percentage():
    events = []
    reporter = SimpleNamespace(emit=events.append)
    ctx = RunContext(reporter=reporter)
    emit_stt_progress(ctx, "prepare", "Scarico il modello di trascrizione: 42% (281 di 670 MB, circa 6 minuti)")
    assert len(events) == 1
    assert events[0].phase == "prepare"
    assert events[0].current == 42
    assert events[0].total == 100


def test_cancel_never_kills_other_process_downloading_model(isolated_data, monkeypatch):
    """La pausa da Impostazioni non deve mai terminare il worker che scarica il modello per una
    lezione (né un PID salvato e magari riusato): risponde «occupato»."""
    monkeypatch.setattr(onnx_stt, "available", lambda: True)
    killed = []
    monkeypatch.setattr(components.os, "kill", lambda pid, sig: killed.append(pid))
    lock = components.lock_path_for(components.TRANSCRIPTION_ID)
    import os as _os
    _os.makedirs(_os.path.dirname(lock), exist_ok=True)
    acquire_file_lock(lock, retries=1, stale_sec=30)
    try:
        components._write_component_state(components.TRANSCRIPTION_ID, {"state": "downloading", "pid": 424242})
        with pytest.raises(components.ComponentBusy):
            components.cancel_download(components.TRANSCRIPTION_ID)
    finally:
        release_file_lock(lock)
    assert killed == []
    components._write_component_state(components.BROWSER_ID, {"state": "downloading", "pid": 424243, "helper_pid": 424244})
    components.cancel_download(components.BROWSER_ID)
    assert killed == []


def _make_macparakeet_tarball(script_bytes: bytes, *, extra_files: dict[str, bytes] | None = None, member_name: str = components.MACPARAKEET_TARBALL_MEMBER) -> bytes:
    import io as _io
    import tarfile as _tarfile

    buf = _io.BytesIO()
    with _tarfile.open(fileobj=buf, mode="w:gz") as tar:
        if extra_files:
            for name, content in extra_files.items():
                info = _tarfile.TarInfo(name)
                info.size = len(content)
                tar.addfile(info, _io.BytesIO(content))
        info = _tarfile.TarInfo(member_name)
        info.size = len(script_bytes)
        info.mode = 0o644
        tar.addfile(info, _io.BytesIO(script_bytes))
    return buf.getvalue()


def _serve_files(files: dict, last_modified: str = "Sat, 28 Nov 2026 13:14:42 GMT"):
    """Server locale con più file (percorso -> byte), Range, If-Range e Last-Modified come i mirror di LibreOffice.
    `files` e `state` si possono cambiare durante il test (es. file ripubblicato)."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    state = {"last_modified": last_modified, "requests": []}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            state["requests"].append((self.path, dict(self.headers)))
            payload = files.get(self.path)
            if payload is None:
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            rng = self.headers.get("Range")
            if_range = self.headers.get("If-Range")
            range_ok = rng and rng.startswith("bytes=") and (if_range is None or if_range == state["last_modified"])
            if range_ok:
                start = int(rng.removeprefix("bytes=").split("-", 1)[0] or "0")
                if start >= len(payload):
                    self.send_response(416)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                chunk = payload[start:]
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {start}-{len(payload) - 1}/{len(payload)}")
            else:
                chunk = payload
                self.send_response(200)
            self.send_header("Last-Modified", state["last_modified"])
            self.send_header("Content-Length", str(len(chunk)))
            self.end_headers()
            self.wfile.write(chunk)

        def log_message(self, *args):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}", state


def _libreoffice_paths(platform: str):
    """(percorso in stable, percorso nell'archivio) del file di LibreOffice per la piattaforma."""
    v, b = components.LIBREOFFICE_VERSION, components.LIBREOFFICE_BUILD
    if platform == "darwin":
        return (
            f"/stable/{v}/mac/aarch64/LibreOffice_{v}_MacOS_aarch64.dmg",
            f"/old/{b}/mac/aarch64/LibreOffice_{b}_MacOS_aarch64.dmg",
        )
    return (
        f"/stable/{v}/win/x86_64/LibreOffice_{v}_Win_x86-64.msi",
        f"/old/{b}/win/x86_64/LibreOffice_{b}_Win_x86-64.msi",
    )


def _publish_libreoffice(files: dict, path: str, payload: bytes, sha: str = None) -> None:
    import hashlib
    files[path] = payload
    name = path.rsplit("/", 1)[-1]
    files[path + ".sha256"] = f"{sha or hashlib.sha256(payload).hexdigest()}  {name}\n".encode()


def _point_libreoffice_to(monkeypatch, base: str) -> None:
    monkeypatch.setattr(components, "LIBREOFFICE_STABLE_BASE", f"{base}/stable")
    monkeypatch.setattr(components, "LIBREOFFICE_ARCHIVE_BASE", f"{base}/old")


def _serve_bytes(payload: bytes):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            rng = self.headers.get("Range")
            if rng and rng.startswith("bytes="):
                start = int(rng.removeprefix("bytes=").split("-", 1)[0] or "0")
                chunk = payload[start:]
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {start}-{len(payload) - 1}/{len(payload)}")
                self.send_header("Content-Length", str(len(chunk)))
                self.end_headers()
                self.wfile.write(chunk)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}/macparakeet-cli.tar.gz"


@pytest.mark.skipif(sys.platform == "win32", reason="macparakeet esiste solo su macOS: il finto eseguibile è uno script shell")
def test_macparakeet_download_verifies_sha256_extracts_member_and_deletes(api_client, isolated_data, monkeypatch):
    import hashlib
    import os as _os
    import stat as _stat
    from rt.pipeline import setup

    fake_home = isolated_data / "home"
    fake_home.mkdir()
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))  # Windows: expanduser usa USERPROFILE
    monkeypatch.delenv("RT_MACPARAKEET_MODELS_DIR", raising=False)
    monkeypatch.setattr("rt.core.config.is_apple_silicon", lambda: True)
    monkeypatch.setattr("rt.core.config.effective_engine", lambda cfg=None: "macparakeet")
    monkeypatch.setattr(setup.shutil, "which", lambda _n: None)
    monkeypatch.setattr(setup, "_MACPARAKEET_SYSTEM_PATHS", ())

    script = (
        f"#!{sys.executable}\n"
        "import os, sys, time\n"
        "if sys.argv[1:4] == ['models', 'download', 'parakeet-v3']:\n"
        "    models = os.path.join(os.path.expanduser('~'), 'Library', 'Application Support', 'FluidAudio', 'Models', 'parakeet-v3')\n"
        "    os.makedirs(models, exist_ok=True)\n"
        "    with open(os.path.join(models, 'model.bin'), 'wb') as f:\n"
        "        f.write(b'M' * 4096)\n"
        "    print('Downloading parakeet-v3 60%', flush=True)\n"
        "    time.sleep(0.05)\n"
        "    print('100%', flush=True)\n"
        "    sys.exit(0)\n"
        "sys.exit(1)\n"
    ).encode("utf-8")

    tarball = _make_macparakeet_tarball(script, extra_files={"macparakeet-cli-5.1.0-darwin-arm64/README.txt": b"ignore"})
    tar_sha = hashlib.sha256(tarball).hexdigest()
    bin_sha = hashlib.sha256(script).hexdigest()

    srv, url = _serve_bytes(tarball)
    try:
        monkeypatch.setattr(components, "MACPARAKEET_URL", url)
        monkeypatch.setattr(components, "MACPARAKEET_TARBALL_BYTES", len(tarball))
        monkeypatch.setattr(components, "MACPARAKEET_MODEL_APPROX_BYTES", 8192)

        # 1. SHA256 del .tar.gz errato -> errore e nessun binario installato
        monkeypatch.setattr(components, "MACPARAKEET_TARBALL_SHA256", "0" * 64)
        monkeypatch.setattr(components, "MACPARAKEET_BINARY_SHA256", bin_sha)
        with pytest.raises(components.ComponentError, match="SHA256"):
            components.ensure_macparakeet()
        assert not components.macparakeet_bin_path().endswith(".part")
        assert not _os.path.exists(components.macparakeet_bin_path())

        # 2. SHA256 del binario errato -> errore e nessun binario installato
        monkeypatch.setattr(components, "MACPARAKEET_TARBALL_SHA256", tar_sha)
        monkeypatch.setattr(components, "MACPARAKEET_BINARY_SHA256", "f" * 64)
        with pytest.raises(components.ComponentError, match="SHA256"):
            components.ensure_macparakeet()
        assert not _os.path.exists(components.macparakeet_bin_path())

        # 3. Tutto valido -> scarica via API, verifica entrambi gli SHA256, estrae solo il membro, scarica modello
        monkeypatch.setattr(components, "MACPARAKEET_BINARY_SHA256", bin_sha)
        res = api_client.post("/api/v1/components/macparakeet/download")
        assert res.status_code == 202

        deadline = time.monotonic() + 5.0
        item = {}
        while time.monotonic() < deadline:
            item = {c["id"]: c for c in api_client.get("/api/v1/components").json()}["macparakeet"]
            if item["state"] == "ready":
                break
            assert item["state"] != "error", item.get("error")
            time.sleep(0.02)

        assert item["state"] == "ready"
        assert item["percent"] == 100
        bin_path = isolated_data / "bin" / "macparakeet-cli"
        assert bin_path.is_file()
        assert _stat.S_IMODE(bin_path.stat().st_mode) == 0o755
        assert not (isolated_data / "bin" / "README.txt").exists()
        assert not (isolated_data / "bin" / "macparakeet-cli.tar.gz.part").exists()
        assert setup.find_macparakeet_binary() == str(bin_path)
        model_dir = fake_home / "Library" / "Application Support" / "FluidAudio" / "Models" / "parakeet-v3"
        assert (model_dir / "model.bin").is_file()

        # 4. Elimina -> rimuove binario e cartella del modello
        deleted = api_client.delete("/api/v1/components/macparakeet")
        assert deleted.status_code == 200
        assert deleted.json()["state"] == "not_downloaded"
        assert not bin_path.exists()
        assert not model_dir.exists()
    finally:
        srv.shutdown()
        srv.server_close()


def test_macparakeet_rejects_path_traversal_member(isolated_data, monkeypatch):
    import hashlib
    from rt.pipeline import setup

    script = b"#!/bin/sh\nexit 0\n"
    tarball = _make_macparakeet_tarball(script, member_name="../evil")
    srv, url = _serve_bytes(tarball)
    try:
        monkeypatch.setattr("rt.core.config.is_apple_silicon", lambda: True)
        monkeypatch.setattr(setup.shutil, "which", lambda _n: None)
        monkeypatch.setattr(setup, "_MACPARAKEET_SYSTEM_PATHS", ())
        monkeypatch.setattr(components, "MACPARAKEET_URL", url)
        monkeypatch.setattr(components, "MACPARAKEET_TARBALL_MEMBER", "../evil")
        monkeypatch.setattr(components, "MACPARAKEET_TARBALL_SHA256", hashlib.sha256(tarball).hexdigest())
        monkeypatch.setattr(components, "MACPARAKEET_BINARY_SHA256", hashlib.sha256(script).hexdigest())
        with pytest.raises(components.ComponentError, match="Percorso non sicuro"):
            components.ensure_macparakeet()
        assert not (isolated_data / "evil").exists()
        assert not (isolated_data / "bin" / "macparakeet-cli").exists()
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.skipif(sys.platform == "win32", reason="macparakeet esiste solo su macOS: il finto eseguibile è uno script shell")
def test_macparakeet_folder_growth_progress_and_pause_resume(isolated_data, monkeypatch):
    import hashlib
    from rt.pipeline import setup

    fake_home = isolated_data / "home"
    fake_home.mkdir()
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))  # Windows: expanduser usa USERPROFILE
    monkeypatch.delenv("RT_MACPARAKEET_MODELS_DIR", raising=False)
    monkeypatch.setattr("rt.core.config.is_apple_silicon", lambda: True)
    monkeypatch.setattr(setup.shutil, "which", lambda _n: None)
    monkeypatch.setattr(setup, "_MACPARAKEET_SYSTEM_PATHS", ())
    monkeypatch.setattr(components, "MACPARAKEET_MODEL_APPROX_BYTES", 10_000)

    # Script che NON stampa percentuali: l'avanzamento viene calcolato dalla crescita della cartella.
    script = (
        f"#!{sys.executable}\n"
        "import os, sys, time\n"
        "models = os.path.join(os.path.expanduser('~'), 'Library', 'Application Support', 'FluidAudio', 'Models', 'parakeet-v3')\n"
        "os.makedirs(models, exist_ok=True)\n"
        "with open(os.path.join(models, 'weights.bin'), 'wb') as f:\n"
        "    f.write(b'W' * 5000)\n"
        "    f.flush()\n"
        "    time.sleep(0.3)\n"
        "    f.write(b'W' * 5000)\n"
        "    f.flush()\n"
    ).encode("utf-8")

    tarball = _make_macparakeet_tarball(script)
    srv, url = _serve_bytes(tarball)
    try:
        monkeypatch.setattr(components, "MACPARAKEET_URL", url)
        monkeypatch.setattr(components, "MACPARAKEET_TARBALL_BYTES", len(tarball))
        monkeypatch.setattr(components, "MACPARAKEET_TARBALL_SHA256", hashlib.sha256(tarball).hexdigest())
        monkeypatch.setattr(components, "MACPARAKEET_BINARY_SHA256", hashlib.sha256(script).hexdigest())

        seen = []
        bin_path = components.ensure_macparakeet(on_progress=seen.append)
        assert bin_path == str(isolated_data / "bin" / "macparakeet-cli")
        assert any("Scarico il motore di trascrizione:" in m and "%" in m for m in seen)
        assert components.get_component("macparakeet")["state"] == "ready"
    finally:
        srv.shutdown()
        srv.server_close()


def test_find_capture_browser_executable_finds_headless_shell(tmp_path, monkeypatch):
    from rt.llm.enrichment_media import find_capture_browser_executable

    browsers = tmp_path / "browsers"
    shell_bin = browsers / "chromium_headless_shell-1243" / "chrome-headless-shell-mac-arm64" / "chrome-headless-shell"
    shell_bin.parent.mkdir(parents=True)
    shell_bin.write_bytes(b"shell")

    monkeypatch.setenv("PLAYWRIGHT_BROWSERS_PATH", str(browsers))
    monkeypatch.delenv("RT_ENRICHMENT_CHROMIUM", raising=False)
    monkeypatch.setattr("shutil.which", lambda _name: None)

    fake_playwright = SimpleNamespace(
        chromium=SimpleNamespace(executable_path=str(browsers / "chromium-1243" / "chrome-mac-arm64" / "Google Chrome"))
    )
    assert find_capture_browser_executable(fake_playwright) == str(shell_bin)


def test_detect_system_browser_windows_mac_linux(isolated_data, monkeypatch):
    import os as _os
    from rt.llm import enrichment_media

    # 1. Windows: Edge ha precedenza su Chrome
    monkeypatch.setattr(enrichment_media.sys, "platform", "win32")
    monkeypatch.setenv("ProgramFiles(x86)", "C:/PF86")
    monkeypatch.setenv("ProgramFiles", "C:/PF")
    monkeypatch.setenv("LOCALAPPDATA", "C:/Local")
    edge_path = _os.path.join("C:/PF86", "Microsoft", "Edge", "Application", "msedge.exe")
    chrome_path = _os.path.join("C:/PF", "Google", "Chrome", "Application", "chrome.exe")

    present = {edge_path, chrome_path}
    monkeypatch.setattr(enrichment_media.os.path, "isfile", lambda p: p in present)
    sb = enrichment_media.detect_system_browser()
    assert sb == enrichment_media.SystemBrowser(name="Microsoft Edge", channel="msedge")

    # Solo Chrome presente su Windows
    present = {chrome_path}
    sb = enrichment_media.detect_system_browser()
    assert sb == enrichment_media.SystemBrowser(name="Google Chrome", channel="chrome")

    # Niente su Windows
    present = set()
    assert enrichment_media.detect_system_browser() is None

    if _os.name == "nt":
        return  # i percorsi Mac/Linux simulati non hanno senso con ntpath
    # 2. Mac: i browser installati non si usano (avviso «modificare le app» di macOS)
    monkeypatch.setattr(enrichment_media.sys, "platform", "darwin")
    present = {
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
    }
    assert enrichment_media.detect_system_browser() is None

    # 3. Linux/Docker: chromium poi google-chrome
    monkeypatch.setattr(enrichment_media.sys, "platform", "linux")
    monkeypatch.setattr(enrichment_media.shutil, "which", lambda cmd: "/usr/bin/chromium" if cmd == "chromium" else "/usr/bin/google-chrome")
    assert enrichment_media.detect_system_browser() == enrichment_media.SystemBrowser(name="Chromium", executable_path="/usr/bin/chromium")
    monkeypatch.setattr(enrichment_media.shutil, "which", lambda cmd: "/usr/bin/google-chrome" if cmd == "google-chrome" else None)
    assert enrichment_media.detect_system_browser() == enrichment_media.SystemBrowser(name="Google Chrome", executable_path="/usr/bin/google-chrome")
    monkeypatch.setattr(enrichment_media.shutil, "which", lambda _cmd: None)
    assert enrichment_media.detect_system_browser() is None


def test_launch_capture_browser_priority_fallback_and_missing(isolated_data, monkeypatch, caplog):
    from rt.llm import enrichment_media

    monkeypatch.delenv("RT_ENRICHMENT_CHROMIUM", raising=False)
    browsers = isolated_data / "browsers"
    shell_bin = browsers / "chromium_headless_shell-1243" / "chrome-headless-shell-mac-arm64" / "chrome-headless-shell"
    shell_bin.parent.mkdir(parents=True)
    shell_bin.write_bytes(b"shell")

    edge = enrichment_media.SystemBrowser(name="Microsoft Edge", channel="msedge")
    chrome = enrichment_media.SystemBrowser(name="Google Chrome", channel="chrome")
    monkeypatch.setattr(
        enrichment_media,
        "_iter_system_browser_candidates",
        lambda: [(edge, "/fake/msedge"), (chrome, "/fake/chrome")],
    )

    calls = []
    fake_browser = object()

    def make_p(fail_on=()):
        def fake_launch(**kw):
            calls.append(kw)
            key = kw.get("channel") or kw.get("executable_path") or "component"
            if key in fail_on:
                raise RuntimeError(f"boom {key}")
            return fake_browser

        return SimpleNamespace(chromium=SimpleNamespace(launch=fake_launch, executable_path=""))

    # 1. Componente pronto -> usato per primo anche se c'è Edge
    calls.clear()
    with caplog.at_level("INFO"):
        res = enrichment_media.launch_capture_browser(make_p())
    assert res is fake_browser
    assert calls == [{"headless": True, "executable_path": str(shell_bin)}]
    assert any("uso browser scaricato" in r.message for r in caplog.records)

    # 2. Componente che non parte -> passa a Edge (sistema)
    calls.clear()
    caplog.clear()
    with caplog.at_level("WARNING"):
        res = enrichment_media.launch_capture_browser(make_p(fail_on=(str(shell_bin),)))
    assert res is fake_browser
    assert calls == [{"headless": True, "executable_path": str(shell_bin)}, {"headless": True, "channel": "msedge"}]
    assert any("browser scaricato non si avvia" in r.message for r in caplog.records)

    # 3. Componente assente -> usa subito canale di sistema (Edge)
    shell_bin.unlink()
    calls.clear()
    res = enrichment_media.launch_capture_browser(make_p())
    assert res is fake_browser
    assert calls == [{"headless": True, "channel": "msedge"}]

    # 4. Edge non parte -> passa a Chrome
    calls.clear()
    res = enrichment_media.launch_capture_browser(make_p(fail_on=("msedge",)))
    assert res is fake_browser
    assert calls == [{"headless": True, "channel": "msedge"}, {"headless": True, "channel": "chrome"}]

    # 5. Tutti i candidati falliscono -> RuntimeError con motivo e suggerimento
    with pytest.raises(RuntimeError, match="boom chrome.*Impostazioni › Lavorazione delle lezioni › Componenti"):
        enrichment_media.launch_capture_browser(make_p(fail_on=("msedge", "chrome")))

    # 6. Nessun candidato -> BrowserMissingError
    monkeypatch.setattr(enrichment_media, "_iter_system_browser_candidates", lambda: [])
    with pytest.raises(enrichment_media.BrowserMissingError):
        enrichment_media.launch_capture_browser(make_p())


def test_browser_ready_ignores_full_chromium_and_checks_headless_executable(isolated_data):
    browsers = isolated_data / "browsers"
    full_dir = browsers / "chromium-1243" / "chrome-mac-arm64"
    full_dir.mkdir(parents=True)
    (full_dir / "Google Chrome").write_bytes(b"full")
    assert not components.browser_ready()

    empty_shell = browsers / "chromium_headless_shell-1243"
    empty_shell.mkdir(parents=True)
    assert not components.browser_ready()

    shell_exe = empty_shell / "chrome-headless-shell-mac-arm64" / "chrome-headless-shell"
    shell_exe.parent.mkdir(parents=True)
    shell_exe.write_bytes(b"shell")
    assert components.browser_ready()


def test_cleanup_old_browsers_and_skips_when_download_active(isolated_data, monkeypatch):
    monkeypatch.setattr(components, "current_playwright_headless_revision", lambda: "1243")
    browsers = isolated_data / "browsers"
    old_full = browsers / "chromium-1243"
    old_shell = browsers / "chromium_headless_shell-1100"
    cur_shell = browsers / "chromium_headless_shell-1243" / "chrome-headless-shell-mac-arm64" / "chrome-headless-shell"
    for folder in (old_full, old_shell):
        folder.mkdir(parents=True)
        (folder / "data.bin").write_bytes(b"a" * (1024 * 1024))
    cur_shell.parent.mkdir(parents=True)
    cur_shell.write_bytes(b"keep")

    # Con download attivo non tocca nulla
    lpath = components.lock_path_for(components.BROWSER_ID)
    acquire_file_lock(lpath)
    try:
        assert components.cleanup_old_browsers() == 0
        assert old_full.exists()
        assert old_shell.exists()
    finally:
        release_file_lock(lpath)

    freed = components.cleanup_old_browsers()
    assert freed == 2 * 1024 * 1024
    assert not old_full.exists()
    assert not old_shell.exists()
    assert cur_shell.is_file()
    log_text = (isolated_data / "logs" / "browser-install.log").read_text(encoding="utf-8")
    assert "Pulizia browser obsoleti" in log_text
    assert "2.0 MB" in log_text


def test_component_meta_browser_three_cases(isolated_data, monkeypatch):
    from rt.llm import enrichment_media

    monkeypatch.setattr(components, "browser_available", lambda: True)

    # Caso 1: non scaricato, niente browser
    monkeypatch.setattr(enrichment_media, "detect_system_browser", lambda: None)
    meta_missing = components._component_meta(components.BROWSER_ID)
    assert meta_missing["required"] is True
    assert meta_missing["system_browser"] is None
    assert meta_missing["in_use"] is None
    assert meta_missing["detail"] == "Chrome Headless Shell (versione minima)"
    assert meta_missing["description"] == "Serve per esportare in PDF e per le visualizzazioni: scaricalo"

    # Caso 2: non scaricato, browser di sistema rilevato
    monkeypatch.setattr(
        enrichment_media,
        "detect_system_browser",
        lambda: enrichment_media.SystemBrowser(name="Google Chrome", channel="chrome"),
    )
    meta_sys = components._component_meta(components.BROWSER_ID)
    assert meta_sys["required"] is True
    assert meta_sys["system_browser"] == "Google Chrome"
    assert meta_sys["in_use"] == "system"
    assert meta_sys["description"] == (
        "Serve per esportare in PDF e per le visualizzazioni. Finché non è pronto RT usa Google Chrome"
    )

    # Caso 3: componente pronto (ha precedenza sul browser di sistema)
    shell_exe = isolated_data / "browsers" / "chromium_headless_shell-1243" / "chrome-headless-shell"
    shell_exe.parent.mkdir(parents=True)
    shell_exe.write_bytes(b"shell")
    meta_ready = components._component_meta(components.BROWSER_ID)
    assert meta_ready["required"] is True
    assert meta_ready["system_browser"] == "Google Chrome"
    assert meta_ready["in_use"] == "component"
    assert meta_ready["description"] == "RT usa il browser scaricato per esportare in PDF e per le visualizzazioni"


def test_snapshot_triggers_fallback_download_on_missing_browser(isolated_data, monkeypatch):
    from rt.llm import enrichment_media

    started = []
    monkeypatch.setattr(components, "browser_available", lambda: True)
    monkeypatch.setattr(enrichment_media, "detect_system_browser", lambda: None)
    monkeypatch.setattr(
        components,
        "start_download",
        lambda cid: started.append(cid) or {**components.get_component(cid), "state": "downloading"},
    )

    class FakeSyncPlaywright:
        def __enter__(self):
            return SimpleNamespace(chromium=SimpleNamespace(launch=lambda **kw: None, executable_path=""))

        def __exit__(self, *a):
            return False

    import playwright.sync_api as sync_api
    monkeypatch.setattr(sync_api, "sync_playwright", FakeSyncPlaywright)
    monkeypatch.setattr(
        enrichment_media,
        "launch_capture_browser",
        lambda _p: (_ for _ in ()).throw(enrichment_media.BrowserMissingError("manca")),
    )

    with pytest.raises(enrichment_media.BrowserMissingError):
        enrichment_media.snapshot("<html></html>")
    assert started == [components.BROWSER_ID]


def test_libreoffice_download_sha256_extract_mac_and_delete(api_client, isolated_data, monkeypatch):
    import hashlib
    from pathlib import Path
    from rt.core import materials

    payload = b"fake-libreoffice-dmg-payload" * 1024
    files: dict = {}
    stable_path, _archive_path = _libreoffice_paths("darwin")
    srv, base, _state = _serve_files(files)
    try:
        monkeypatch.setattr(components.sys, "platform", "darwin")
        monkeypatch.setattr("rt.core.config.is_apple_silicon", lambda: True)
        monkeypatch.setattr(materials, "_has_keynote", lambda: False)
        monkeypatch.setattr(materials, "_soffice", lambda: None)
        _point_libreoffice_to(monkeypatch, base)
        monkeypatch.setattr(components, "LIBREOFFICE_MAC_BYTES", len(payload))

        # 1. Il file non corrisponde all'hash ufficiale -> errore con hash nel dettaglio, nessuna cartella finale
        _publish_libreoffice(files, stable_path, payload, sha="0" * 64)
        with pytest.raises(components.ComponentError, match="non corrisponde a quello ufficiale") as excinfo:
            components._download_libreoffice_under_lock()
        assert "0" * 64 in excinfo.value.detail
        assert hashlib.sha256(payload).hexdigest() in excinfo.value.detail
        assert not components.libreoffice_ready()
        assert not Path(components.libreoffice_part_path()).exists()
        assert not Path(components.libreoffice_partial_dir()).exists()

        # 2. Download valido + estrazione finta hdiutil/ditto + firma + controllo --version + 99% Preparo…
        _publish_libreoffice(files, stable_path, payload)
        seen_states = []
        orig_write = components._write_component_state

        def spy_write(cid, patch):
            if cid == components.LIBREOFFICE_ID:
                seen_states.append(dict(patch))
            orig_write(cid, patch)

        monkeypatch.setattr(components, "_write_component_state", spy_write)

        commands = []

        def fake_run(cmd, **kwargs):
            commands.append(cmd)
            if cmd[:2] == ["hdiutil", "attach"]:
                mountpoint = cmd[cmd.index("-mountpoint") + 1]
                (Path(mountpoint) / "LibreOffice.app" / "Contents" / "MacOS").mkdir(parents=True, exist_ok=True)
                (Path(mountpoint) / "LibreOffice.app" / "Contents" / "MacOS" / "soffice").write_bytes(b"soffice-bin")
            elif cmd[0] == "ditto":
                src, dst = Path(cmd[1]), Path(cmd[2])
                (dst / "Contents" / "MacOS").mkdir(parents=True, exist_ok=True)
                (dst / "Contents" / "MacOS" / "soffice").write_bytes((src / "Contents" / "MacOS" / "soffice").read_bytes())
            elif cmd[0] == "codesign":
                assert "--deep" in cmd and "--strict" in cmd
                assert components.LIBREOFFICE_MAC_TEAM_ID in cmd[cmd.index("-R") + 1]
                assert cmd[-1].endswith("LibreOffice.app") and "libreoffice.partial" in cmd[-1]
            elif len(cmd) >= 2 and cmd[1] == "--version":
                assert kwargs.get("timeout") == 60
                assert "libreoffice.partial" in cmd[0]
            elif "--convert-to" in cmd:
                outdir = Path(cmd[cmd.index("--outdir") + 1])
                (outdir / "verify.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
            return SimpleNamespace(returncode=0, stdout="LibreOffice 26.8.3\n", stderr="")

        monkeypatch.setattr(components.subprocess, "run", fake_run)

        res = api_client.post("/api/v1/components/libreoffice/download")
        assert res.status_code == 202

        deadline = time.monotonic() + 5.0
        item = {}
        while time.monotonic() < deadline:
            item = {c["id"]: c for c in api_client.get("/api/v1/components").json()}["libreoffice"]
            # in_use si calcola prima dello stato: a cavallo della fine del download può restare indietro di un giro
            if item["state"] == "ready" and item["in_use"] == "component":
                break
            assert item["state"] != "error", item.get("error")
            time.sleep(0.02)

        assert item["state"] == "ready"
        assert item["percent"] == 100
        assert item["in_use"] == "component"
        assert any(s.get("percent") == 99 and s.get("eta_label") == "Preparo…" for s in seen_states)
        assert any(c[:2] == ["hdiutil", "attach"] for c in commands)
        assert any(c[:2] == ["hdiutil", "detach"] for c in commands)
        assert any(c[0] == "ditto" for c in commands)
        assert any(c[0] == "codesign" for c in commands)
        assert components.libreoffice_ready()
        assert not Path(components.libreoffice_partial_dir()).exists()
        assert not Path(components.libreoffice_part_path()).exists()
        assert (isolated_data / "components" / "libreoffice-fonts.conf").is_file()
        assert (isolated_data / "components" / "libreoffice-profile").is_dir()

        # 3. Elimina -> toglie app, profilo, fontconfig e fontcache
        (isolated_data / "components" / "libreoffice-fontcache" / "cache.bin").write_bytes(b"cache")
        deleted = api_client.delete("/api/v1/components/libreoffice")
        assert deleted.status_code == 200
        assert deleted.json()["state"] == "not_downloaded"
        assert not (isolated_data / "components" / "libreoffice").exists()
        assert not (isolated_data / "components" / "libreoffice-profile").exists()
        assert not (isolated_data / "components" / "libreoffice-fontcache").exists()
        assert not (isolated_data / "components" / "libreoffice-fonts.conf").exists()
    finally:
        srv.shutdown()
        srv.server_close()


def test_libreoffice_windows_extract_and_resume_range(isolated_data, monkeypatch):
    import hashlib
    from pathlib import Path

    payload = b"fake-msi-payload" * 512
    sha = hashlib.sha256(payload).hexdigest()
    files: dict = {}
    stable_path, _archive_path = _libreoffice_paths("win32")
    _publish_libreoffice(files, stable_path, payload)
    srv, base, state = _serve_files(files)
    try:
        monkeypatch.setattr(components.sys, "platform", "win32")
        _point_libreoffice_to(monkeypatch, base)
        monkeypatch.setattr(components, "LIBREOFFICE_WIN_BYTES", len(payload))

        # Pre-popola metà .part (dello stesso file, annotato) per verificare ripresa con Range e If-Range
        part = Path(components.libreoffice_part_path())
        part.parent.mkdir(parents=True, exist_ok=True)
        half = len(payload) // 2
        part.write_bytes(payload[:half])
        components._write_part_meta(str(part), sha, state["last_modified"])

        def fake_run(cmd, **kwargs):
            if cmd[0] == "msiexec":
                assert cmd[1] == "/a" and "/qn" in cmd
                target_arg = next(arg for arg in cmd if arg.startswith("TARGETDIR="))
                target_dir = Path(target_arg.removeprefix("TARGETDIR="))
                prog = target_dir / "LibreOffice" / "program"
                prog.mkdir(parents=True, exist_ok=True)
                (prog / "soffice.exe").write_bytes(b"win-soffice")
                (prog / "soffice.bin").write_bytes(b"win-soffice-bin")
                (prog / "version.ini").write_text("[Version]\n")
            elif len(cmd) >= 2 and cmd[1] == "--version":
                raise AssertionError("su Windows soffice --version apre una console in attesa di Invio")
            elif "--convert-to" in cmd:
                outdir = Path(cmd[cmd.index("--outdir") + 1])
                (outdir / "verify.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        monkeypatch.setattr(components.subprocess, "run", fake_run)
        components._download_libreoffice_under_lock()

        exe = isolated_data / "components" / "libreoffice" / "program" / "soffice.exe"
        assert exe.is_file()
        assert exe.read_bytes() == b"win-soffice"
        assert not (isolated_data / "components" / "libreoffice-tmp").exists()
        assert not Path(components.libreoffice_partial_dir()).exists()
        assert not part.exists()
        assert not Path(components._part_meta_path(str(part))).exists()
        file_requests = [h for p, h in state["requests"] if p == stable_path]
        assert file_requests[0].get("Range") == f"bytes={half}-"
        assert file_requests[0].get("If-Range") == state["last_modified"]
    finally:
        srv.shutdown()
        srv.server_close()


def test_component_meta_libreoffice_cases(isolated_data, monkeypatch):
    from rt.core import materials

    monkeypatch.setattr(components.sys, "platform", "darwin")
    monkeypatch.setattr("rt.core.config.is_apple_silicon", lambda: True)
    monkeypatch.setattr(materials, "_has_keynote", lambda: False)
    monkeypatch.setattr(materials, "_has_powerpoint", lambda: False)
    monkeypatch.setattr(materials, "_soffice", lambda: None)

    # 1. Nessuna app di sistema -> required=True
    meta_missing = components._component_meta(components.LIBREOFFICE_ID)
    assert meta_missing["required"] is True
    assert meta_missing["system_app"] is None
    assert meta_missing["in_use"] is None
    assert meta_missing["description"] == "Serve per trasformare le presentazioni (.pptx) in slide: scaricalo"

    # 2. Keynote presente -> required resta True (RT scarica comunque il suo), system_app="Keynote"
    monkeypatch.setattr(materials, "_has_keynote", lambda: True)
    meta_keynote = components._component_meta(components.LIBREOFFICE_ID)
    assert meta_keynote["required"] is True
    assert meta_keynote["system_app"] == "Keynote"
    assert meta_keynote["in_use"] == "system"
    assert meta_keynote["description"] == (
        "Serve per trasformare le presentazioni (.pptx) in slide. Finché non è pronto RT usa Keynote"
    )

    # 3. Keynote bloccato (senza LibreOffice di sistema) -> NON conta come app rilevata, required=True, avviso
    components.mark_keynote_blocked()
    meta_blocked = components._component_meta(components.LIBREOFFICE_ID)
    assert meta_blocked["required"] is True
    assert meta_blocked["system_app"] is None
    assert meta_blocked["in_use"] is None
    assert meta_blocked["description"].startswith("Keynote non risponde: consenti a RT di controllarlo")

    # 4. LibreOffice di sistema presente (anche con Keynote bloccato) -> required resta True, system_app="LibreOffice"
    monkeypatch.setattr(materials, "_soffice", lambda: "/Applications/LibreOffice.app/Contents/MacOS/soffice")
    meta_sys_lo = components._component_meta(components.LIBREOFFICE_ID)
    assert meta_sys_lo["required"] is True
    assert meta_sys_lo["system_app"] == "LibreOffice"
    assert meta_sys_lo["in_use"] == "system"

    # 5. Componente pronto -> in_use="component"
    exe = isolated_data / "components" / "libreoffice" / "LibreOffice.app" / "Contents" / "MacOS" / "soffice"
    exe.parent.mkdir(parents=True)
    exe.write_bytes(b"soffice")
    meta_ready = components._component_meta(components.LIBREOFFICE_ID)
    assert meta_ready["required"] is True
    assert meta_ready["in_use"] == "component"
    assert meta_ready["description"] == "RT usa questo convertitore per le slide delle presentazioni"


def test_resumed_download_percent_counts_bytes_already_on_disk(isolated_data, monkeypatch):
    from rt.core import components
    components._write_component_state(components.MACPARAKEET_ID, {
        "state": "downloading", "auto_resume": True, "downloaded_bytes": 0,
        "total_bytes": 500 * 1024 * 1024, "percent": 0,
    })
    monkeypatch.setattr(components, "is_download_active", lambda cid: cid == components.MACPARAKEET_ID)
    monkeypatch.setattr(components, "_macparakeet_partial_bytes", lambda: 466 * 1024 * 1024)
    status = components.get_component(components.MACPARAKEET_ID)
    assert status["state"] == "downloading"
    assert status["percent"] == 93


def test_libreoffice_verification_error_keeps_extraction_and_reuses_part(api_client, isolated_data, monkeypatch):
    import hashlib
    from pathlib import Path
    from rt.core import materials

    payload = b"fake-msi-payload" * 512
    files: dict = {}
    _publish_libreoffice(files, _libreoffice_paths("win32")[0], payload)
    srv, base, _state = _serve_files(files)
    try:
        monkeypatch.setattr(components.sys, "platform", "win32")
        monkeypatch.setattr(materials, "_has_powerpoint", lambda: False)
        monkeypatch.setattr(materials, "_soffice", lambda: None)
        monkeypatch.setattr("rt.pipeline.setup.find_macparakeet_binary", lambda: None)
        _point_libreoffice_to(monkeypatch, base)
        monkeypatch.setattr(components, "LIBREOFFICE_WIN_BYTES", len(payload))

        # Prima estrazione senza soffice.bin/version.ini -> verifica fallisce:
        # l'estrazione parziale e il .msi.part restano su disco, e il messaggio è in italiano.
        def fake_run_fail(cmd, **kwargs):
            if cmd[0] == "msiexec":
                target_arg = next(arg for arg in cmd if arg.startswith("TARGETDIR="))
                prog = Path(target_arg.removeprefix("TARGETDIR=")) / "LibreOffice" / "program"
                prog.mkdir(parents=True, exist_ok=True)
                (prog / "soffice.exe").write_bytes(b"win-soffice")
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        monkeypatch.setattr(components.subprocess, "run", fake_run_fail)
        res = api_client.post("/api/v1/components/libreoffice/download")
        assert res.status_code == 202

        deadline = time.monotonic() + 5.0
        item = {}
        while time.monotonic() < deadline:
            item = {c["id"]: c for c in api_client.get("/api/v1/components").json()}["libreoffice"]
            if item["state"] == "error":
                break
            time.sleep(0.02)

        assert item["state"] == "error"
        assert item["error"] == "Non sono riuscito a preparare il convertitore delle presentazioni."
        assert item["error_detail"]
        assert Path(components.libreoffice_partial_dir(), "program", "soffice.exe").is_file()
        assert Path(components.libreoffice_part_path()).is_file()
    finally:
        srv.shutdown()
        srv.server_close()

    # Riprova: il server non c'è più, ma il .msi.part già scaricato e verificato viene riusato senza scaricare!
    def fake_run_ok(cmd, **kwargs):
        if cmd[0] == "msiexec":
            target_arg = next(arg for arg in cmd if arg.startswith("TARGETDIR="))
            prog = Path(target_arg.removeprefix("TARGETDIR=")) / "LibreOffice" / "program"
            prog.mkdir(parents=True, exist_ok=True)
            (prog / "soffice.exe").write_bytes(b"win-soffice")
            (prog / "soffice.bin").write_bytes(b"win-soffice-bin")
            (prog / "version.ini").write_text("[Version]\n")
        elif "--convert-to" in cmd:
            outdir = Path(cmd[cmd.index("--outdir") + 1])
            (outdir / "verify.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(components.subprocess, "run", fake_run_ok)
    components._download_libreoffice_under_lock()
    assert components.libreoffice_ready()
    assert not Path(components.libreoffice_part_path()).exists()


def test_libreoffice_vc_runtime_copied_next_to_soffice_on_windows(tmp_path, monkeypatch):
    from rt.core import components
    python_dir = tmp_path / "python"
    python_dir.mkdir()
    (python_dir / "python.exe").write_bytes(b"")
    (python_dir / "msvcp140.dll").write_bytes(b"vc")
    (python_dir / "vcruntime140.dll").write_bytes(b"vc")
    program = tmp_path / "libreoffice" / "program"
    program.mkdir(parents=True)
    (program / "vcruntime140.dll").write_bytes(b"own")
    monkeypatch.setattr(components.sys, "platform", "win32")
    monkeypatch.setattr(components.sys, "executable", str(python_dir / "python.exe"))
    components.ensure_libreoffice_vc_runtime(str(program))
    assert (program / "msvcp140.dll").read_bytes() == b"vc"
    assert (program / "vcruntime140.dll").read_bytes() == b"own"  # non sovrascrive
    assert not (program / "msvcp140_1.dll").exists()  # manca anche in RT: nessun errore


def test_ready_dir_size_is_cached_until_folder_changes(tmp_path, monkeypatch):
    from rt.core import components
    folder = tmp_path / "libreoffice"
    folder.mkdir()
    (folder / "a.bin").write_bytes(b"x" * 10)
    calls = []
    real = components._dir_size
    monkeypatch.setattr(components, "_dir_size", lambda p: calls.append(p) or real(p))
    assert components._ready_dir_size(str(folder)) == 10
    assert components._ready_dir_size(str(folder)) == 10
    assert len(calls) == 1
    import os, time
    (folder / "b.bin").write_bytes(b"y" * 5)
    os.utime(folder, ns=(time.time_ns(), time.time_ns() + 1_000_000))
    assert components._ready_dir_size(str(folder)) == 15
    assert components._ready_dir_size(str(tmp_path / "manca")) == 0


def test_ensure_all_components_downloads_all_in_order(isolated_data, monkeypatch):
    """Stabilità: RT scarica subito motore, browser e LibreOffice, uno dopo l'altro."""
    monkeypatch.setenv("RT_COMPONENTS_AUTO", "1")
    monkeypatch.setattr(components, "_effective_engine_safe", lambda: "macparakeet")
    monkeypatch.setattr(components, "macparakeet_available", lambda: True)
    statuses = {cid: "not_downloaded" for cid in components.VALID_COMPONENT_IDS}
    started = []

    monkeypatch.setattr(components, "get_component",
                        lambda cid: {"id": cid, "available": True, "state": statuses[cid]})
    monkeypatch.setattr(components, "is_download_active", lambda cid: False)

    def fake_start(cid):
        started.append(cid)
        return {}

    monkeypatch.setattr(components, "start_download", fake_start)
    assert components.ensure_all_components() == ["macparakeet", "browser", "libreoffice"]
    assert started == ["macparakeet", "browser", "libreoffice"]

    # Pronti, in pausa, in errore o eliminati a mano: non si riscaricano
    started.clear()
    statuses.update({"macparakeet": "ready", "browser": "error"})
    components._write_component_state("libreoffice", {"user_deleted": True})
    assert components.ensure_all_components() == []
    components._write_component_state("libreoffice", {"user_deleted": False, "state": "paused"})
    assert components.ensure_all_components() == []
    assert started == []

    # Motore ONNX (Windows): scarica quello, non macparakeet; server personalizzato: nessun motore
    statuses.update({"browser": "ready", "libreoffice": "ready"})
    monkeypatch.setattr(components, "_effective_engine_safe", lambda: "parakeet")
    assert components.auto_download_targets() == ["transcription", "browser", "libreoffice"]
    assert components.ensure_all_components() == ["transcription"]
    monkeypatch.setattr(components, "_effective_engine_safe", lambda: "custom")
    assert components.auto_download_targets() == ["browser", "libreoffice"]

    # Spento nei test e negli smoke della CI
    monkeypatch.setenv("RT_COMPONENTS_AUTO", "0")
    assert components.ensure_all_components() == []
    assert components.start_auto_downloads() is None


def test_delete_marks_user_deleted_and_download_clears_it(isolated_data, monkeypatch):
    monkeypatch.setattr(components, "cancel_download", lambda cid: {})
    components.delete_component(components.BROWSER_ID)
    assert components._read_all_states()["browser"]["user_deleted"] is True


def test_wait_for_libreoffice_waits_for_running_download(isolated_data, monkeypatch):
    """Prima .pptx mentre LibreOffice si scarica: si aspetta (con avanzamento) invece di perdere le slide."""
    active = iter([True, True, False])
    ready = {"v": False}
    monkeypatch.setattr(components, "libreoffice_ready", lambda: ready["v"])
    monkeypatch.setattr(components, "ensure_libreoffice_fallback_download",
                        lambda: {"available": True, "state": "downloading"})

    def fake_active(cid):
        value = next(active)
        if not value:
            ready["v"] = True
        return value

    monkeypatch.setattr(components, "is_download_active", fake_active)
    monkeypatch.setattr(components, "get_component", lambda cid: {"percent": 40})
    messages = []
    assert components.wait_for_libreoffice(on_progress=messages.append, poll_seconds=0) is True
    assert messages and "si sta scaricando (40%)" in messages[0]

    # Non disponibile su questo computer: si prosegue subito col solo testo
    ready["v"] = False
    monkeypatch.setattr(components, "ensure_libreoffice_fallback_download", lambda: {"available": False})
    assert components.wait_for_libreoffice(poll_seconds=0) is False


def _fake_run_windows_libreoffice(cmd, **kwargs):
    from pathlib import Path
    if cmd[0] == "msiexec":
        target_arg = next(arg for arg in cmd if arg.startswith("TARGETDIR="))
        prog = Path(target_arg.removeprefix("TARGETDIR=")) / "LibreOffice" / "program"
        prog.mkdir(parents=True, exist_ok=True)
        (prog / "soffice.exe").write_bytes(b"win-soffice")
        (prog / "soffice.bin").write_bytes(b"win-soffice-bin")
        (prog / "version.ini").write_text("[Version]\n")
    elif "--convert-to" in cmd:
        outdir = Path(cmd[cmd.index("--outdir") + 1])
        (outdir / "verify.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
    return SimpleNamespace(returncode=0, stdout="", stderr="")


def _setup_windows_libreoffice(monkeypatch, base):
    monkeypatch.setattr(components.sys, "platform", "win32")
    _point_libreoffice_to(monkeypatch, base)
    monkeypatch.setattr(components.subprocess, "run", _fake_run_windows_libreoffice)


def test_libreoffice_hash_read_from_official_sha256_after_republish(isolated_data, monkeypatch):
    """Caso reale del 28/11/2026: TDF ripubblica il file con lo stesso nome. RT non ha più un hash
    fisso, quindi accetta il file nuovo; il .part del file vecchio non viene ripreso."""
    import hashlib
    from pathlib import Path

    old_payload = b"dmg-pubblicato-prima" * 400
    new_payload = b"dmg-ripubblicato-dopo" * 500
    files: dict = {}
    stable_path, _ = _libreoffice_paths("win32")
    _publish_libreoffice(files, stable_path, new_payload)
    srv, base, state = _serve_files(files)
    try:
        _setup_windows_libreoffice(monkeypatch, base)
        part = Path(components.libreoffice_part_path())
        part.parent.mkdir(parents=True, exist_ok=True)
        part.write_bytes(old_payload[:1000])
        components._write_part_meta(str(part), hashlib.sha256(old_payload).hexdigest(), "Fri, 27 Nov 2026 10:00:00 GMT")

        components._download_libreoffice_under_lock()

        assert components.libreoffice_ready()
        file_requests = [h for p, h in state["requests"] if p == stable_path]
        assert "Range" not in file_requests[0]
    finally:
        srv.shutdown()
        srv.server_close()


def test_libreoffice_part_without_meta_is_not_resumed(isolated_data, monkeypatch):
    """Un .part lasciato da una versione di RT che non annotava l'hash non si sa di quale file sia."""
    from pathlib import Path

    payload = b"msi" * 3000
    files: dict = {}
    stable_path, _ = _libreoffice_paths("win32")
    _publish_libreoffice(files, stable_path, payload)
    srv, base, state = _serve_files(files)
    try:
        _setup_windows_libreoffice(monkeypatch, base)
        part = Path(components.libreoffice_part_path())
        part.parent.mkdir(parents=True, exist_ok=True)
        part.write_bytes(b"x" * 500)

        components._download_libreoffice_under_lock()

        assert components.libreoffice_ready()
        assert "Range" not in [h for p, h in state["requests"] if p == stable_path][0]
    finally:
        srv.shutdown()
        srv.server_close()


def test_libreoffice_resume_restarts_when_file_changed_on_server(isolated_data, monkeypatch):
    """If-Range: se il Last-Modified non è più quello annotato il server manda il file intero,
    che sostituisce il .part invece di esserci attaccato in coda."""
    import hashlib
    from pathlib import Path

    payload = b"stesso-hash-nuova-data" * 300
    sha = hashlib.sha256(payload).hexdigest()
    files: dict = {}
    stable_path, _ = _libreoffice_paths("win32")
    _publish_libreoffice(files, stable_path, payload)
    srv, base, state = _serve_files(files)
    try:
        _setup_windows_libreoffice(monkeypatch, base)
        part = Path(components.libreoffice_part_path())
        part.parent.mkdir(parents=True, exist_ok=True)
        part.write_bytes(b"Z" * 700)  # byte che non sono l'inizio del file attuale
        components._write_part_meta(str(part), sha, "Fri, 27 Nov 2026 10:00:00 GMT")

        components._download_libreoffice_under_lock()

        assert components.libreoffice_ready()
        req = [h for p, h in state["requests"] if p == stable_path][0]
        assert req.get("Range") == "bytes=700-"
        assert req.get("If-Range") == "Fri, 27 Nov 2026 10:00:00 GMT"
    finally:
        srv.shutdown()
        srv.server_close()


def test_libreoffice_uses_archive_when_version_leaves_stable(isolated_data, monkeypatch):
    payload = b"archivio" * 2000
    files: dict = {}
    stable_path, archive_path = _libreoffice_paths("win32")
    _publish_libreoffice(files, archive_path, payload)
    srv, base, state = _serve_files(files)
    try:
        _setup_windows_libreoffice(monkeypatch, base)
        components._download_libreoffice_under_lock()
        assert components.libreoffice_ready()
        paths = [p for p, _h in state["requests"]]
        assert stable_path + ".sha256" in paths
        assert archive_path in paths
        assert stable_path not in paths
    finally:
        srv.shutdown()
        srv.server_close()


def test_libreoffice_missing_everywhere_and_bad_sha256_file(isolated_data, monkeypatch):
    files: dict = {}
    stable_path, _ = _libreoffice_paths("win32")
    srv, base, _state = _serve_files(files)
    try:
        _setup_windows_libreoffice(monkeypatch, base)
        with pytest.raises(components.ComponentError, match="non si trova più sul sito ufficiale"):
            components._download_libreoffice_under_lock()

        # .sha256 di un altro file: non va usato
        files[stable_path] = b"payload"
        files[stable_path + ".sha256"] = ("a" * 64 + "  LibreOffice_altro.msi\n").encode()
        with pytest.raises(components.ComponentError, match="non è nel formato atteso"):
            components._download_libreoffice_under_lock()
        assert not components.libreoffice_ready()
    finally:
        srv.shutdown()
        srv.server_close()


def test_libreoffice_retries_once_when_official_hash_changes_during_download(isolated_data, monkeypatch):
    import hashlib

    old_payload = b"vecchio" * 1000
    new_payload = b"nuovo-file" * 1000
    files: dict = {}
    stable_path, _ = _libreoffice_paths("win32")
    _publish_libreoffice(files, stable_path, new_payload, sha=hashlib.sha256(old_payload).hexdigest())
    srv, base, state = _serve_files(files)
    try:
        _setup_windows_libreoffice(monkeypatch, base)
        real_download = components._download_resumable_file

        def download_then_publish(*args, **kwargs):
            real_download(*args, **kwargs)
            # TDF aggiorna il .sha256 mentre il primo download finiva
            _publish_libreoffice(files, stable_path, new_payload)

        monkeypatch.setattr(components, "_download_resumable_file", download_then_publish)
        components._download_libreoffice_under_lock()
        assert components.libreoffice_ready()
        assert len([p for p, _h in state["requests"] if p == stable_path]) == 2
    finally:
        srv.shutdown()
        srv.server_close()


def test_libreoffice_mac_rejects_app_without_tdf_signature(isolated_data, monkeypatch):
    from pathlib import Path

    payload = b"dmg-con-firma-sbagliata" * 200
    files: dict = {}
    stable_path, _ = _libreoffice_paths("darwin")
    _publish_libreoffice(files, stable_path, payload)
    srv, base, _state = _serve_files(files)
    try:
        monkeypatch.setattr(components.sys, "platform", "darwin")
        monkeypatch.setattr("rt.core.config.is_apple_silicon", lambda: True)
        _point_libreoffice_to(monkeypatch, base)
        ran_soffice = []

        def fake_run(cmd, **kwargs):
            if cmd[:2] == ["hdiutil", "attach"]:
                mountpoint = cmd[cmd.index("-mountpoint") + 1]
                (Path(mountpoint) / "LibreOffice.app" / "Contents" / "MacOS").mkdir(parents=True, exist_ok=True)
                (Path(mountpoint) / "LibreOffice.app" / "Contents" / "MacOS" / "soffice").write_bytes(b"x")
            elif cmd[0] == "ditto":
                dst = Path(cmd[2])
                (dst / "Contents" / "MacOS").mkdir(parents=True, exist_ok=True)
                (dst / "Contents" / "MacOS" / "soffice").write_bytes(b"x")
            elif cmd[0] == "codesign":
                return SimpleNamespace(returncode=3, stdout="", stderr="test-requirement: code failed to satisfy specified code requirement(s)")
            elif cmd[0].endswith("soffice"):
                ran_soffice.append(cmd)
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        monkeypatch.setattr(components.subprocess, "run", fake_run)
        with pytest.raises(components.ComponentVerificationError, match="firma") as excinfo:
            components._download_libreoffice_under_lock()
        assert "failed to satisfy" in excinfo.value.detail
        assert not ran_soffice  # un'app non firmata da TDF non viene mai avviata
        assert not components.libreoffice_ready()
    finally:
        srv.shutdown()
        srv.server_close()


def test_pause_is_immediate_when_download_stream_stalls(isolated_data, monkeypatch):
    """Rete ferma a metà file: Pausa chiude la connessione e mette in pausa subito,
    senza aspettare il timeout di lettura (prima il pulsante tornava «Pausa» e il download restava attivo)."""
    import time as _time
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from rt.core import onnx_stt

    size = 4 * 1024 * 1024
    release = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Length", str(size))
            self.end_headers()
            try:
                self.wfile.write(b"\0" * (256 * 1024))
                self.wfile.flush()
                release.wait(30)
            except OSError:
                pass

        def log_message(self, *args):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}/encoder.onnx"
    monkeypatch.delenv("RT_ONNX_OFFLINE", raising=False)
    monkeypatch.setattr(onnx_stt, "_model_files", lambda: [("encoder.onnx", url, size, None)])
    try:
        components.start_download(components.TRANSCRIPTION_ID)
        deadline = _time.monotonic() + 10
        # Basta che il flusso sia partito: quanti byte arrivano su disco prima dello stallo dipende dai buffer.
        while components._transcription_partial_bytes() == 0 and _time.monotonic() < deadline:
            _time.sleep(0.05)
        assert components._transcription_partial_bytes() > 0
        _time.sleep(0.2)

        started = _time.monotonic()
        status = components.cancel_download(components.TRANSCRIPTION_ID)
        assert _time.monotonic() - started < 1.5
        assert status["state"] == "paused"
        assert not components.is_download_active(components.TRANSCRIPTION_ID)
        assert components.get_component(components.TRANSCRIPTION_ID)["state"] == "paused"
    finally:
        release.set()
        srv.shutdown()


def test_pause_retries_lock_removal_that_fails_once(isolated_data, monkeypatch):
    """Windows: la prima rimozione del lock può fallire; Pausa deve comunque lasciare il componente in pausa."""
    import os as _os

    lpath = components.lock_path_for(components.TRANSCRIPTION_ID)
    _os.makedirs(_os.path.dirname(lpath), exist_ok=True)
    finished = threading.Event()

    def target(entry):
        components._acquire_nonblocking(lpath)
        finished.set()

    entry = components._ActiveDownload(thread=threading.Thread(), cancel_event=threading.Event())
    entry.thread = threading.Thread(target=target, args=(entry,), daemon=True)
    components._active[components.TRANSCRIPTION_ID] = entry
    entry.thread.start()
    assert finished.wait(5)
    entry.thread.join(5)

    real_release = components.release_file_lock
    calls = []

    def flaky_release(path):
        calls.append(path)
        if len(calls) > 1:
            real_release(path)

    monkeypatch.setattr(components, "release_file_lock", flaky_release)
    try:
        status = components.cancel_download(components.TRANSCRIPTION_ID)
    finally:
        components._active.pop(components.TRANSCRIPTION_ID, None)
    assert len(calls) >= 2
    assert not _os.path.exists(lpath)
    assert status["state"] != "downloading"


def test_promote_dir_retries_while_windows_keeps_files_open(tmp_path, monkeypatch):
    """Windows: la cartella estratta di LibreOffice non si rinomina finché un file è aperto
    (soffice.bin che si chiude, antivirus): si riprova invece di fallire con «Accesso negato»."""
    import os as _os

    src = tmp_path / "libreoffice.partial"
    dst = tmp_path / "libreoffice"
    (src / "program").mkdir(parents=True)
    (src / "program" / "soffice.exe").write_bytes(b"x")
    real_replace = _os.replace
    calls = []

    def flaky_replace(a, b):
        calls.append(a)
        if len(calls) < 3:
            raise PermissionError(5, "Accesso negato")
        real_replace(a, b)

    monkeypatch.setattr(components.os, "replace", flaky_replace)
    monkeypatch.setattr(components.time, "sleep", lambda _s: None)
    components._promote_dir_with_retry(str(src), str(dst))
    assert len(calls) == 3
    assert (dst / "program" / "soffice.exe").is_file()


def test_promote_dir_gives_up_keeping_extraction_for_retry(tmp_path, monkeypatch):
    src = tmp_path / "libreoffice.partial"
    src.mkdir()

    def always_denied(a, b):
        raise PermissionError(5, "Accesso negato")

    monkeypatch.setattr(components.os, "replace", always_denied)
    monkeypatch.setattr(components.time, "sleep", lambda _s: None)
    with pytest.raises(components.ComponentVerificationError) as info:
        components._promote_dir_with_retry(str(src), str(tmp_path / "libreoffice"), timeout=0)
    assert "Riprova" in str(info.value)
    assert "Accesso negato" in (info.value.detail or "")
    assert src.is_dir()


def test_playwright_install_on_windows_calls_node_directly(monkeypatch):
    """Con «python -m playwright» node.exe aprirebbe una console visibile su Windows."""
    from playwright._impl import _driver

    monkeypatch.setattr(components.sys, "platform", "win32")
    monkeypatch.setattr(_driver, "compute_driver_executable", lambda: ("C:/rt/node.exe", "C:/rt/cli.js"))
    assert components._playwright_install_command() == [
        "C:/rt/node.exe", "C:/rt/cli.js", "install", "chromium", "--only-shell"]


def test_killed_browser_install_restarts_at_next_launch(api_client, isolated_data, monkeypatch):
    """RT chiuso a forza durante il download (codice 4294967295 su Windows): non resta in errore."""
    monkeypatch.setattr(components, "browser_available", lambda: True)

    class KilledProc:
        def __init__(self, cmd, *a, **kw):
            self.pid = 424243
            self.stdout = io.BytesIO(b"Downloading Chromium\n")
            self.returncode = 0xFFFFFFFF

        def poll(self):
            return self.returncode

        def wait(self):
            return 0xFFFFFFFF

    monkeypatch.setattr(components.subprocess, "Popen", KilledProc)
    assert api_client.post("/api/v1/components/browser/download").status_code == 202
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline and components.is_download_active(components.BROWSER_ID):
        time.sleep(0.02)
    status = components.get_component(components.BROWSER_ID)
    assert status["state"] == "not_downloaded" and status["error"] is None

    started = []
    monkeypatch.setattr(components, "auto_download_targets", lambda: [components.BROWSER_ID])
    monkeypatch.setattr(components, "auto_downloads_enabled", lambda: True)
    monkeypatch.setattr(components, "start_download", lambda cid: started.append(cid))
    components.ensure_all_components(wait=False)
    assert started == [components.BROWSER_ID]


def test_saved_killed_browser_error_counts_as_interrupted(isolated_data, monkeypatch):
    """Lo stato «errore (codice 4294967295)» scritto da una versione precedente non blocca la ripresa."""
    monkeypatch.setattr(components, "browser_available", lambda: True)
    components._write_component_state(components.BROWSER_ID, {
        "state": "error", "auto_resume": False,
        "error": "Installazione browser non riuscita (codice 4294967295).",
    })
    assert components.get_component(components.BROWSER_ID)["state"] == "not_downloaded"
    components._write_component_state(components.BROWSER_ID, {
        "state": "error", "error": "Installazione browser non riuscita (codice 1).",
    })
    assert components.get_component(components.BROWSER_ID)["state"] == "error"


def test_cleanup_keeps_old_shell_until_new_revision_is_installed(isolated_data, monkeypatch):
    """Il browser vecchio resta come riserva finché quello nuovo non è scaricato."""
    monkeypatch.setattr(components, "current_playwright_headless_revision", lambda: "1300")
    old_shell = isolated_data / "browsers" / "chromium_headless_shell-1259"
    old_shell.mkdir(parents=True)
    (old_shell / "data.bin").write_bytes(b"a")
    components.cleanup_old_browsers()
    assert old_shell.exists()
    (isolated_data / "browsers" / "chromium_headless_shell-1300").mkdir()
    components.cleanup_old_browsers()
    assert not old_shell.exists()


def test_mac_without_onnx_engine_shows_no_reinstall_warning(monkeypatch):
    from rt.core import components, onnx_stt

    monkeypatch.setattr(onnx_stt, "available", lambda: False)
    monkeypatch.setattr(onnx_stt, "unavailable_reason", lambda: "Pacchetto onnx-asr non installato: reinstalla RT.")
    monkeypatch.setattr(components, "_effective_engine_safe", lambda: "macparakeet")
    monkeypatch.setattr(components, "macparakeet_available", lambda: True)
    assert components._component_meta("transcription")["unavailable_reason"] is None
    monkeypatch.setattr(components, "_effective_engine_safe", lambda: "parakeet")
    assert "reinstalla" in components._component_meta("transcription")["unavailable_reason"]
