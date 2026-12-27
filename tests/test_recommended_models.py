"""Test per modelli consigliati da file, aggiornamento remoto, parsing e catalogo per fase."""
from __future__ import annotations

import json
import re
from types import SimpleNamespace

import pytest
import requests

from rt.services import connections_service as cs
from rt.services import recommended_models as rm
from tests.api_support import workspace_with_example_config

KEY = "sk-or-v1-rec-test-key-1234567890"


class _FakeResponse:
    def __init__(self, status_code=200, content=b"", headers=None, chunks=None):
        self.status_code = status_code
        self.headers = dict(headers or {})
        self._content = content
        self._chunks = chunks

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def iter_content(self, chunk_size=8192):
        if self._chunks is not None:
            for chunk in self._chunks:
                yield chunk
        elif self._content:
            yield self._content


@pytest.fixture
def rec_env(tmp_path, monkeypatch):
    data_dir = tmp_path / "rt-data"
    data_dir.mkdir()
    monkeypatch.setenv("RT_DATA_DIR", str(data_dir))
    monkeypatch.delenv(rm.OFFLINE_ENV, raising=False)
    monkeypatch.delenv("RT_API_MOCK", raising=False)
    rm.clear_cache()
    cs.clear_catalog_cache()
    yield data_dir
    rm.clear_cache()
    cs.clear_catalog_cache()


@pytest.fixture
def ws(tmp_path, monkeypatch, rt_db):
    rm.clear_cache()
    cs.clear_catalog_cache()
    yield workspace_with_example_config(tmp_path, monkeypatch)
    rm.clear_cache()
    cs.clear_catalog_cache()


# ---------------------------------------------------------------- test CI sul file della repo

def test_bundled_yaml_contract():
    path = rm.bundled_path()
    assert path.is_file()
    raw_bytes = path.read_bytes()
    assert len(raw_bytes) < rm.MAX_BYTES
    text = raw_bytes.decode("utf-8")

    import yaml
    doc = yaml.safe_load(text)
    assert isinstance(doc, dict)
    assert doc.get("versione") == 1
    assert set(doc.keys()) == {"versione", *rm.KNOWN_SECTIONS}

    id_re = re.compile(r"^~?[A-Za-z0-9._-]+/[A-Za-z0-9._:-]+$")
    for section in rm.KNOWN_SECTIONS:
        entries = doc[section]
        assert isinstance(entries, list) and len(entries) > 0
        assert len(entries) == len(set(entries)), f"Duplicati nella sezione {section}"
        for entry in entries:
            assert isinstance(entry, str) and id_re.match(entry), f"ID non valido: {entry!r}"

    parsed = rm.parse_recommended(text, defaults={s: [] for s in rm.KNOWN_SECTIONS})
    assert parsed is not None
    assert set(parsed.keys()) == set(rm.KNOWN_SECTIONS)


# ---------------------------------------------------------------- parsing tollerante

def test_parse_recommended_tolerant():
    defaults = {
        "generico": ["a/default"],
        "descrizione_immagini": ["b/default"],
        "generazione_immagini": ["c/default"],
    }
    text = """
versione: 1
sezione_ignota:
  - foo/bar
generico:
  - "  vendor/one  "
  - 123
  - ""
  - "   "
  - vendor/one
  - null
  - vendor/two
  - vendor/one
generazione_immagini:
  - img/one
"""
    parsed = rm.parse_recommended(text, defaults=defaults)
    assert parsed == {
        "generico": ["vendor/one", "vendor/two"],
        "descrizione_immagini": ["b/default"],
        "generazione_immagini": ["img/one"],
        "decisionale": [],
    }


@pytest.mark.parametrize("bad_text", [
    ":::not: [valid yaml",
    "- just\n- a\n- list\n",
    "versione: 2\ngenerico:\n  - a/b\n",
    "versione: true\ngenerico:\n  - a/b\n",
    "generico:\n  - a/b\n",
])
def test_parse_recommended_rejects_invalid_or_wrong_version(bad_text):
    assert rm.parse_recommended(bad_text) is None


# ---------------------------------------------------------------- match_rank

def test_match_rank_openrouter_and_direct_providers():
    recs = ["mistralai/mistral-5-flash", "~openai/gpt-luna-latest", "~deepseek/deepseek-flash-latest"]

    # OpenRouter: confronto esatto sull'ID
    assert rm.match_rank("openrouter", "mistralai/mistral-5-flash", recs) == 0
    assert rm.match_rank("openrouter", "~openai/gpt-luna-latest", recs) == 1
    assert rm.match_rank("openrouter", "openai/gpt-luna-latest", recs) is None
    assert rm.match_rank("openrouter", "gpt-luna-latest", recs) is None

    # Provider diretti: rimuove ~ iniziale e prefisso provider/
    assert rm.match_rank("openai", "gpt-luna-latest", recs) == 1
    assert rm.match_rank("openai", "openai/gpt-luna-latest", recs) == 1
    assert rm.match_rank("deepseek", "deepseek-flash-latest", recs) == 2
    assert rm.match_rank("google", "gpt-luna-latest", recs) is None
    assert rm.match_rank("openai", "", recs) is None


# ---------------------------------------------------------------- copia remota e cache 24 h

def test_remote_refresh_success_writes_cache_and_respects_24h(rec_env, monkeypatch):
    remote_yaml = (
        "versione: 1\n"
        "generico:\n"
        "  - custom/alpha\n"
        "descrizione_immagini:\n"
        "  - custom/vision\n"
        "generazione_immagini:\n"
        "  - custom/img\n"
    ).encode("utf-8")

    now = [1_700_000_000.0]
    monkeypatch.setattr(rm.time, "time", lambda: now[0])
    calls = []

    def fake_get(url, headers=None, timeout=None, stream=None):
        calls.append((url, dict(headers or {}), timeout, stream))
        return _FakeResponse(
            status_code=200,
            content=remote_yaml,
            headers={"ETag": '"v1"', "Last-Modified": "Wed, 01 Jan 2026 00:00:00 GMT"},
        )

    monkeypatch.setattr(rm.requests, "get", fake_get)

    assert rm.refresh_remote() is True
    assert len(calls) == 1
    assert calls[0][0] == rm.REMOTE_URL
    assert calls[0][2] == rm.REQUEST_TIMEOUT_SECONDS
    assert calls[0][3] is True
    assert rm.cache_path().is_file()
    assert rm.load_recommended()["generico"] == ["custom/alpha"]
    assert rm.recommended_for_phase("enrichment_image") == ["custom/img"]

    # Prima di 24 h non ritenta
    now[0] += rm.REFRESH_INTERVAL_SECONDS - 60
    assert rm.refresh_remote() is False
    assert rm.maybe_refresh_in_background() is False
    assert len(calls) == 1

    # Dopo 24 h ritenta inviando ETag / Last-Modified
    now[0] += 120
    assert rm.refresh_remote() is True
    assert len(calls) == 2
    assert calls[1][1]["If-None-Match"] == '"v1"'
    assert calls[1][1]["If-Modified-Since"] == "Wed, 01 Jan 2026 00:00:00 GMT"


@pytest.mark.parametrize("mode", ["error", "timeout", "too_big", "too_big_header", "bad_yaml", "bad_version", "http_500"])
def test_remote_refresh_failure_keeps_old_cache_and_records_attempt(rec_env, monkeypatch, mode):
    old_yaml = "versione: 1\ngenerico:\n  - old/model\n"
    rm.cache_path().parent.mkdir(parents=True, exist_ok=True)
    rm.cache_path().write_text(old_yaml, encoding="utf-8")

    now = [1_700_000_000.0]
    monkeypatch.setattr(rm.time, "time", lambda: now[0])
    calls = 0

    def fake_get(url, headers=None, timeout=None, stream=None):
        nonlocal calls
        calls += 1
        if mode == "error":
            raise requests.ConnectionError("offline")
        if mode == "timeout":
            raise requests.Timeout("timed out")
        if mode == "too_big":
            return _FakeResponse(status_code=200, chunks=[b"x" * 40_000, b"y" * 30_000])
        if mode == "too_big_header":
            return _FakeResponse(status_code=200, headers={"Content-Length": str(rm.MAX_BYTES + 1)}, content=b"versione: 1\n")
        if mode == "bad_yaml":
            return _FakeResponse(status_code=200, content=b":::broken: [yaml")
        if mode == "bad_version":
            return _FakeResponse(status_code=200, content=b"versione: 99\ngenerico:\n  - new/model\n")
        return _FakeResponse(status_code=500, content=b"error")

    monkeypatch.setattr(rm.requests, "get", fake_get)

    assert rm.refresh_remote() is False
    assert calls == 1
    assert rm.cache_path().read_text(encoding="utf-8") == old_yaml
    meta = json.loads(rm.meta_path().read_text(encoding="utf-8"))
    assert meta["last_attempt"] == now[0]

    # Tentativo fallito registrato: non ritenta prima di 24 h
    now[0] += 3600
    assert rm.refresh_remote() is False
    assert calls == 1


def test_offline_env_skips_remote_download(rec_env, monkeypatch):
    monkeypatch.setenv(rm.OFFLINE_ENV, "1")
    called = False

    def fake_get(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("Non deve chiamare requests.get in modalità offline")

    monkeypatch.setattr(rm.requests, "get", fake_get)
    assert rm.refresh_remote() is False
    assert rm.maybe_refresh_in_background() is False
    assert called is False


# ---------------------------------------------------------------- catalogo per fase e modalità

def _create_conn(client, name="OpenRouter", provider="openrouter", base_url=""):
    res = client.post(
        "/api/v1/settings/connections",
        json={"name": name, "provider": provider, "base_url": base_url, "api_keys": [KEY]},
    )
    assert res.status_code == 201, res.text


def test_catalog_openrouter_modalities_and_phase_filtering(api_client, ws, monkeypatch):
    _create_conn(api_client)
    seen_urls = []

    rows = [
        {
            "id": "other/text-only",
            "name": "Text Only",
            "architecture": {"input_modalities": ["text"], "output_modalities": ["text"]},
        },
        {
            "id": "black-forest-labs/flux-3-image-klein",
            "name": "Flux Klein",
            "architecture": {"input_modalities": ["text"], "output_modalities": ["image"]},
        },
        {
            "id": "other/img-gen",
            "name": "Other Image Gen",
            "architecture": {"input_modalities": ["text"], "output_modalities": ["image"]},
        },
        {
            "id": "meta/muse-image-2",
            "name": "Muse Image 2",
            "architecture": {"input_modalities": ["text"], "output_modalities": ["image"]},
        },
        {
            "id": "bytedance-seed/seedream-5-5",
            "name": "Seedream 5.5",
            "architecture": {"input_modalities": ["text"], "output_modalities": ["image"]},
        },
        {
            "id": "other/vision",
            "name": "Vision Reader",
            "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
        },
        {
            "id": "~deepseek/deepseek-flash-latest",
            "name": "DeepSeek Flash",
            "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
        },
        {
            "id": "mistralai/mistral-5-flash",
            "name": "Mistral 5 Flash",
            "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
        },
        {
            "id": "unknown/modalities",
            "name": "Unknown Modalities",
        },
        {
            "id": "video/maker",
            "name": "Video Maker",
            "architecture": {"input_modalities": ["text"], "output_modalities": ["video"]},
        },
        {
            "id": "audio/tts",
            "name": "Speech TTS",
            "architecture": {"input_modalities": ["text"], "output_modalities": ["speech"]},
        },
        {
            "id": "audio/stt",
            "name": "Transcription",
            "architecture": {"input_modalities": ["audio"], "output_modalities": ["transcription"]},
        },
    ]

    def fake_get(url, headers=None, timeout=None):
        seen_urls.append(url)
        return SimpleNamespace(status_code=200, json=lambda: {"data": rows})

    monkeypatch.setattr(cs.requests, "get", fake_get)

    # enrichment_image: solo output image (o sconosciute), 3 consigliati in cima nell'ordine del file
    img_res = api_client.get("/api/v1/settings/connections/OpenRouter/catalog?phase=enrichment_image")
    assert img_res.status_code == 200
    assert seen_urls == ["https://openrouter.ai/api/v1/models?output_modalities=all"]
    img_items = img_res.json()
    img_ids = [item["id"] for item in img_items]
    assert img_ids == [
        "meta/muse-image-2",
        "bytedance-seed/seedream-5-5",
        "black-forest-labs/flux-3-image-klein",
        "other/img-gen",
        "unknown/modalities",
    ]
    assert [item["recommended_rank"] for item in img_items[:3]] == [0, 1, 2]
    assert all(item["recommended"] for item in img_items[:3])
    assert all(not item["recommended"] and item["recommended_rank"] is None for item in img_items[3:])

    # image_description: stessa cache grezza (nessuna seconda chiamata HTTP), solo input image (o sconosciute)
    desc_res = api_client.get("/api/v1/settings/connections/OpenRouter/catalog?phase=image_description")
    assert desc_res.status_code == 200
    assert len(seen_urls) == 1
    desc_ids = [item["id"] for item in desc_res.json()]
    assert desc_ids == [
        "mistralai/mistral-5-flash",
        "~deepseek/deepseek-flash-latest",
        "other/vision",
        "unknown/modalities",
    ]

    # fase generica: esclude generatori di sole immagini, video, speech e transcription
    gen_res = api_client.get("/api/v1/settings/connections/OpenRouter/catalog?phase=outline")
    assert gen_res.status_code == 200
    assert len(seen_urls) == 1
    gen_ids = [item["id"] for item in gen_res.json()]
    assert gen_ids == [
        "mistralai/mistral-5-flash",
        "~deepseek/deepseek-flash-latest",
        "other/text-only",
        "other/vision",
        "unknown/modalities",
    ]


def test_catalog_fallback_does_not_filter_and_applies_recommended_order(api_client, ws, monkeypatch):
    _create_conn(api_client)
    for model_id in ("other/text", "black-forest-labs/flux-3-image-klein", "meta/muse-image-2"):
        assert api_client.post(
            "/api/v1/settings/connections/OpenRouter/models",
            json={"model": model_id},
        ).status_code == 200

    def fake_get(*args, **kwargs):
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(cs.requests, "get", fake_get)
    res = api_client.get("/api/v1/settings/connections/OpenRouter/catalog?phase=enrichment_image")
    assert res.status_code == 200
    assert res.headers.get("X-Catalog-Fallback") == "1"
    items = res.json()
    assert [item["id"] for item in items] == [
        "meta/muse-image-2",
        "black-forest-labs/flux-3-image-klein",
        "other/text",
    ]
    assert items[0]["recommended"] is True and items[0]["recommended_rank"] == 0
    assert items[1]["recommended"] is True and items[1]["recommended_rank"] == 2
    assert items[2]["recommended"] is False and items[2]["recommended_rank"] is None


def test_recommended_reads_decisionale_section(rec_env):
    assert rm.load_recommended()["decisionale"] == ["typesafe/jev-1.13", "typesafe/jev-1.14"]
    assert rm.recommended_for_phase("classifier") == ["typesafe/jev-1.13", "typesafe/jev-1.14"]


def test_cache_without_decisionale_returns_empty_list(rec_env):
    old_yaml = (
        "versione: 1\n"
        "generico:\n"
        "  - vendor/text\n"
        "descrizione_immagini:\n"
        "  - vendor/vision\n"
        "generazione_immagini:\n"
        "  - vendor/image\n"
    )
    rm.cache_path().parent.mkdir(parents=True, exist_ok=True)
    rm.cache_path().write_text(old_yaml, encoding="utf-8")

    data = rm.load_recommended()
    assert data["generico"] == ["vendor/text"]
    assert data["decisionale"] == []
    assert rm.recommended_for_phase("classifier") == []


def test_catalog_openrouter_classifier_decisions_filter(api_client, ws, monkeypatch):
    _create_conn(api_client)
    rows = [
        {
            "id": "other/text-only",
            "name": "Text Only",
            "architecture": {"input_modalities": ["text"], "output_modalities": ["text"]},
        },
        {
            "id": "vendor/decision-alt",
            "name": "Decision Alt",
            "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["decisions"]},
        },
        {
            "id": "typesafe/jev-1.14",
            "name": "Jev 1.14",
            "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["decisions"]},
        },
    ]

    def fake_get(url, headers=None, timeout=None):
        return SimpleNamespace(status_code=200, json=lambda: {"data": rows})

    monkeypatch.setattr(cs.requests, "get", fake_get)

    res = api_client.get("/api/v1/settings/connections/OpenRouter/catalog?phase=classifier")
    assert res.status_code == 200
    items = res.json()
    assert [i["id"] for i in items] == ["typesafe/jev-1.13", "typesafe/jev-1.14", "vendor/decision-alt"]
    assert items[0]["recommended"] is True and items[0]["recommended_rank"] == 0
    assert items[1]["recommended"] is True and items[1]["recommended_rank"] == 1
    assert items[2]["recommended"] is False

    # I modelli solo `decisions` non finiscono nei selettori testo o descrizione immagini
    gen_ids = [i["id"] for i in api_client.get("/api/v1/settings/connections/OpenRouter/catalog?phase=outline").json()]
    assert gen_ids == ["other/text-only"]
    desc_ids = [i["id"] for i in api_client.get("/api/v1/settings/connections/OpenRouter/catalog?phase=image_description").json()]
    assert desc_ids == []
