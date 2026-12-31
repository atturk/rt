"""
tests/test_api_images_mock.py
RT4-F6: endpoint delle immagini della lezione (elenco e file per l'anteprima), 'rt worker --mock'
e bot Telegram finto usati dai test end-to-end della SPA.
"""
import os

import pytest

from rt.services.jobs import DbJobQueue
from rt.services.worker import Worker, mock_payload
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline
from tests.golden_support import AUDIO_FIXTURE


@pytest.fixture
def ws(tmp_path, monkeypatch, rt_db):
    root = isolated_workspace(tmp_path, monkeypatch)
    rt_dir = os.path.join("config", "rt")
    os.makedirs(rt_dir, exist_ok=True)
    with open(os.path.join(rt_dir, "default.yaml"), "w", encoding="utf-8") as f:
        f.write("primary:\n  provider: deepseek\n  model: deepseek-v4-flash\n")
    return root


def drain(worker, limit=10):
    done = 0
    while worker.run_once() is not None:
        done += 1
        assert done <= limit


def _lesson_id(client):
    return client.get("/api/v1/lessons").json()[0]["id"]


def _png(path):
    from PIL import Image
    Image.new("RGB", (24, 24), (200, 30, 30)).save(path, format="PNG")
    return path


def test_mock_payload_forces_mock_everywhere():
    assert mock_payload({"phase": "outline", "options": {"mock": False, "force": True}}) == {
        "phase": "outline", "options": {"mock": True, "force": True}, "mock": True, "force_mock": True}
    assert mock_payload({})["mock"] is True


def test_images_list_and_file(api_client, ws, rt_db, tmp_path, monkeypatch):
    from tests.api_support import mock_image_description_for_unit
    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    mock_image_description_for_unit(monkeypatch, lesson)
    lid = _lesson_id(api_client)
    assert api_client.get(f"/api/v1/lessons/{lid}/images").json() == {"images": []}

    with open(_png(tmp_path / "slide.png"), "rb") as f:
        res = api_client.post(f"/api/v1/lessons/{lid}/images", files={"files": ("slide.png", f, "image/png")})
    assert res.status_code == 202
    # il client non chiede il mock: lo impone il worker, come 'rt worker --mock'
    drain(Worker(DbJobQueue(rt_db), worker_id="w", mock=True))
    assert api_client.get(f"/api/v1/jobs/{res.json()['job_id']}").json()["state"] == "succeeded"

    images = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    assert len(images) == 1
    image = images[0]
    assert image["source"].startswith("folder:") and image["url"].endswith("/assets/images/" + image["name"])
    document = api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    # La descrizione mock è pertinente: il mapping la mette nella sottounità candidata.
    assert image["in_document"] is True and f"assets/images/{image['name']}" in document

    served = api_client.get(image["url"])
    assert served.status_code == 200 and served.headers["content-type"] == "image/png"
    assert served.content.startswith(b"\x89PNG")


@pytest.mark.parametrize(("extension", "image_format", "media_type"), [
    ("png", "PNG", "image/png"),
    ("jpg", "JPEG", "image/jpeg"),
])
def test_image_thumbnail_cache_hit_does_not_list_directory(
    api_client, ws, tmp_path, monkeypatch, extension, image_format, media_type,
):
    import hashlib
    from pathlib import Path

    from PIL import Image

    from rt.pipeline.add_images import get_images_dir
    from rt.storage import fs

    lesson = make_lesson(ws)
    lid = _lesson_id(api_client)
    img_dir = Path(get_images_dir(lesson))
    img_dir.mkdir(parents=True, exist_ok=True)
    source = img_dir / "slide.png"
    source.write_bytes(_png(tmp_path / "source.png").read_bytes())

    cache_dir = Path(fs.data_dir()) / "cache" / "pdf-images"
    cache_dir.mkdir(parents=True, exist_ok=True)
    fingerprint = hashlib.sha256(source.read_bytes()).hexdigest()
    cached = cache_dir / f"{fingerprint}-12.{extension}"
    Image.new("RGB", (12, 12), (0, 100, 200)).save(cached, format=image_format)
    original_listdir = os.listdir

    def listdir(path="."):
        assert path != str(cache_dir) and path != cache_dir, "La lettura in cache non deve elencare la directory"
        return original_listdir(path)

    monkeypatch.setattr(os, "listdir", listdir)
    response = api_client.get(f"/api/v1/lessons/{lid}/assets/images/{source.name}", params={"max": 12})
    assert response.status_code == 200
    assert response.headers["content-type"] == media_type
    assert response.content == cached.read_bytes()


def test_concurrent_thumbnail_cache_misses(ws, tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from pathlib import Path
    from threading import Barrier
    from types import SimpleNamespace

    from rt.api.routers.images import get_image
    from rt.core import portable
    from rt.pipeline.add_images import get_images_dir
    from rt.storage import fs

    lesson = make_lesson(ws)
    directory = Path(get_images_dir(lesson))
    directory.mkdir(parents=True, exist_ok=True)
    source = _png(directory / "slide.png")
    cache = Path(fs.data_dir()) / "cache" / "pdf-images"
    ready = Barrier(2)
    replace = os.replace
    tried = set()

    def publish(src, dst):
        if Path(dst).parent == cache and src not in tried:
            tried.add(src)
            if ready.wait(timeout=5) == 0:  # Windows: un'altra richiesta sta sostituendo lo stesso file
                raise PermissionError(5, "Access is denied")
        replace(src, dst)

    monkeypatch.setattr(portable, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(os, "replace", publish)
    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = [pool.submit(get_image, 1, source.name, lesson, None, 12) for _ in range(2)]
        first, second = [request.result() for request in requests]
    cached, = cache.iterdir()
    assert first.body == second.body == cached.read_bytes()


@pytest.mark.parametrize("name", ["descriptions.json", "..%2Finfo.yaml", ".hidden.png", "nope.png"])
def test_image_file_rejects_other_files(api_client, ws, name):
    run_mock_pipeline(make_lesson(ws))
    lid = _lesson_id(api_client)
    res = api_client.get(f"/api/v1/lessons/{lid}/assets/images/{name}")
    assert res.status_code == 404


def test_voice_answer_in_mock_skips_stt(api_client, ws, rt_db):
    run_mock_pipeline(make_lesson(ws))
    lid = _lesson_id(api_client)
    worker = Worker(DbJobQueue(rt_db), worker_id="w", mock=True)
    assert api_client.post(f"/api/v1/lessons/{lid}/recall/generate", json={}).status_code == 202
    drain(worker)
    question = api_client.post(f"/api/v1/lessons/{lid}/recall/next", params={"qtype": "mirata"}).json()
    with open(AUDIO_FIXTURE, "rb") as f:
        res = api_client.post(f"/api/v1/lessons/{lid}/recall/answer-voice",
                              files={"audio": ("risposta.webm", f, "audio/webm")}, data={"question_id": question["id"]})
    assert res.status_code == 202
    drain(worker)
    job = api_client.get(f"/api/v1/jobs/{res.json()['job_id']}").json()
    assert job["state"] == "succeeded", job
    from rt.services.api_jobs import MOCK_VOICE_TRANSCRIPT
    answers = api_client.get(f"/api/v1/lessons/{lid}/recall/history").json()["answers"]
    voice = [a for a in answers if a["question_id"] == question["id"]]
    assert voice and voice[-1]["is_voice"] and voice[-1]["answer_text"] == MOCK_VOICE_TRANSCRIPT
    assert voice[-1]["evaluation"]


def test_silent_voice_answer_fails_without_evaluation(ws, tmp_path, monkeypatch):
    """Registrazione senza parlato: il job fallisce con un messaggio chiaro e non valuta né salva nulla."""
    from types import SimpleNamespace

    import rt.core.recall_stt as recall_stt
    import rt.services.recall_service as recall_service
    from rt.services.api_jobs import NO_SPEECH, recall_evaluate_job
    audio = tmp_path / "risposta.webm"
    audio.write_bytes(b"x")
    monkeypatch.setattr(recall_stt, "transcribe_voice_answer", lambda path, engine: "  ")
    monkeypatch.setattr(recall_service, "handle_recall_answer", lambda *a, **k: pytest.fail("valutata"))
    job = SimpleNamespace(payload={"question_id": "q1", "audio_path": str(audio), "mock": False}, lesson_path=str(ws))
    with pytest.raises(ValueError, match=NO_SPEECH):
        recall_evaluate_job(job, None)


def test_material_pages_list_serve_and_copy(api_client, ws, rt_db, tmp_path):
    import json
    from rt.core.sources import Source, _save
    from rt.storage import fs

    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)

    # Crea una fonte materiale fittizia con due pagine
    impronta = "a" * 64
    source = Source(id="src-mat-1", tipo="materiale", file="slides.pdf", impronta=impronta, aggiunta_il="2026-10-15", ordine=1)
    _save(lesson, [source])

    mat_dir = os.path.join(lesson, "materials", impronta)
    fs.makedirs(mat_dir, exist_ok=True)
    _png(os.path.join(mat_dir, "page-1-1.png"))
    _png(os.path.join(mat_dir, "page-2-1.png"))
    pages = [
        {"numero": 1, "testo": "Testo slide 1", "immagini": [f"materials/{impronta}/page-1-1.png"]},
        {"numero": 2, "testo": "Testo slide 2", "immagini": [f"materials/{impronta}/page-2-1.png"]},
    ]
    with fs.open(os.path.join(mat_dir, "pages.json"), "w", encoding="utf-8") as f:
        json.dump({"impronta": impronta, "pages": pages}, f)

    # 1. Elenco include le pagine dei materiali non ancora in assets
    res = api_client.get(f"/api/v1/lessons/{lid}/images").json()
    images = res["images"]
    assert len(images) == 2
    img1 = images[0]
    assert img1["source_name"] == "slides.pdf"
    assert img1["page"] == 1
    assert img1["in_assets"] is False
    assert img1["in_document"] is False
    assert img1["url"] == f"/api/v1/lessons/{lid}/materials/{impronta}/page-1-1.png"

    # 2. Servire il file della pagina direttamente da materials/
    served = api_client.get(img1["url"])
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/png"
    assert served.content.startswith(b"\x89PNG")

    # 3. Copia della pagina 1 in assets/images, anche con l'editor aperto (non tocca il testo)
    assert api_client.post(f"/api/v1/lessons/{lid}/document/lease").status_code == 200
    copy_res = api_client.post(
        f"/api/v1/lessons/{lid}/media/material-page",
        json={"source_id": "src-mat-1", "page": 1},
    )
    assert copy_res.status_code == 201
    asset_img = copy_res.json()
    assert asset_img["path"].startswith("assets/images/")
    assert asset_img["alt_text"] == "slides.pdf, pagina 1"

    # Ora la pagina 1 risulta in_assets=True
    res2 = api_client.get(f"/api/v1/lessons/{lid}/images").json()
    images2 = res2["images"]
    assert len(images2) == 2
    assert images2[0]["in_assets"] is True
    assert images2[0]["source"].startswith("material:src-mat-1:1")
    assert images2[0]["url"].endswith(asset_img["name"])
    assert images2[1]["in_assets"] is False

    # 4. Ritaglio di una pagina non ancora in assets
    crop = api_client.post(f"/api/v1/lessons/{lid}/media/crop",
                           json={"image_name": "material:src-mat-1:1", "rect": [0, 0, 0.5, 0.5]})
    assert crop.status_code == 201, crop.text
    assert crop.json()["alt_text"] == "Pag. 1 · ritaglio 1"


def _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch):
    """Lezione vera con un'immagine collocata dall'Arricchimento nel documento."""
    from tests.api_support import mock_image_description_for_unit
    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    mock_image_description_for_unit(monkeypatch, lesson)
    lid = _lesson_id(api_client)
    from PIL import Image
    Image.new("RGB", (100, 60), (50, 100, 150)).save(tmp_path / "slide.png", format="PNG")
    with open(tmp_path / "slide.png", "rb") as f:
        api_client.post(f"/api/v1/lessons/{lid}/images", files={"files": ("slide.png", f, "image/png")})
    drain(Worker(DbJobQueue(rt_db), worker_id="w", mock=True))
    image = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"][0]
    assert f"assets/images/{image['name']}" in api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    return lesson, lid, image["name"]


def _placement_hashes(lesson):
    from rt.pipeline.image_placement import load_image_placement
    placement = load_image_placement(lesson) or {}
    return {h for group in ("macros", "units") for v in placement.get(group, {}).values() for h in v}


def test_remove_from_text_removes_from_doc_and_placement_without_touching_history_or_assets(
        api_client, ws, rt_db, tmp_path, monkeypatch):
    from rt.pipeline.add_images import load_image_descriptions
    lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    image_hash = next(h for h, d in load_image_descriptions(lesson).items() if d["filename"].endswith(name))
    assert image_hash in _placement_hashes(lesson)
    history = os.path.join(lesson, "history")
    before = sorted(os.listdir(history)) if os.path.isdir(history) else []

    res = api_client.post(f"/api/v1/lessons/{lid}/media/remove-from-text", json={"image_names": [name]})
    assert res.status_code == 200, res.text

    assert name not in api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    assert image_hash not in _placement_hashes(lesson)
    assert os.path.isfile(os.path.join(lesson, "assets", "images", name))
    listed = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    assert any(i["name"] == name and not i["in_document"] for i in listed)
    # le fotografie esistenti restano; il salvataggio ne aggiunge al più una nuova
    after = sorted(os.listdir(history)) if os.path.isdir(history) else []
    assert set(before) <= set(after)


def test_remove_from_text_respects_editor_lease(api_client, ws, rt_db, tmp_path, monkeypatch):
    lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    assert api_client.post(f"/api/v1/lessons/{lid}/document/lease").status_code == 200
    res = api_client.post(f"/api/v1/lessons/{lid}/media/remove-from-text", json={"image_names": [name]})
    assert res.status_code == 409
    assert name in api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]


def test_delete_media_removes_text_placement_description_and_file(api_client, ws, rt_db, tmp_path, monkeypatch):
    from rt.pipeline.add_images import load_image_descriptions
    lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    image_hash = next(h for h, d in load_image_descriptions(lesson).items() if d["filename"].endswith(name))
    res = api_client.post(f"/api/v1/lessons/{lid}/media/delete", json={"image_names": [name]})
    assert res.status_code == 200, res.text
    assert res.json() == {"deleted": [name]}
    assert name not in api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    assert image_hash not in _placement_hashes(lesson)
    assert image_hash not in load_image_descriptions(lesson)
    assert not os.path.exists(os.path.join(lesson, "assets", "images", name))
    assert all(i["name"] != name for i in api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"])


def test_delete_media_with_editor_open_leaves_text_to_the_editor(api_client, ws, rt_db, tmp_path, monkeypatch):
    lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    assert api_client.post(f"/api/v1/lessons/{lid}/document/lease").status_code == 200
    assert api_client.post(f"/api/v1/lessons/{lid}/media/delete", json={"image_names": [name]}).status_code == 409
    res = api_client.post(f"/api/v1/lessons/{lid}/media/delete", json={"image_names": [name], "update_document": False})
    assert res.status_code == 200, res.text
    assert not os.path.exists(os.path.join(lesson, "assets", "images", name))


def test_auto_place_selected_images_preserves_existing_placements(api_client, ws):
    import json
    from rt.storage import fs
    from rt.pipeline.image_placement import save_image_placement, load_image_placement
    from rt.pipeline.add_images import (
        run_add_images, load_image_descriptions, save_image_descriptions,
        compute_image_hash, save_raw_image,
    )
    from rt.core.sources import Source, _save

    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)

    # 1. Posizionamento pre-esistente
    save_image_placement(
        lesson,
        macros={"1": ["preexisting_macro_hash"]},
        carousel=False,
        units={"1.1": ["preexisting_unit_hash"]},
    )

    # 2. Immagine già in assets con descrizione
    from rt.pipeline.outline import load_outline
    unit_title = load_outline(lesson).macro_sections[0].units[0].title
    img_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
    h1 = compute_image_hash(img_bytes)
    rel1 = save_raw_image(lesson, img_bytes, h1)
    descriptions = load_image_descriptions(lesson)
    descriptions[h1] = {
        "filename": rel1,
        "source": "editor:test.png",
        "alt_text": "Test Image 1",
        "ocr_text": unit_title,
    }
    save_image_descriptions(lesson, descriptions)

    # 3. Pagina dei materiali non ancora in assets
    impronta = "b" * 64
    source = Source(id="src-mat-2", tipo="materiale", file="slides2.pdf", impronta=impronta, aggiunta_il="2026-10-15", ordine=1)
    _save(lesson, [source])
    mat_dir = os.path.join(lesson, "materials", impronta)
    fs.makedirs(mat_dir, exist_ok=True)
    _png(os.path.join(mat_dir, "page-1-1.png"))
    pages = [
        {"numero": 1, "testo": unit_title, "immagini": [f"materials/{impronta}/page-1-1.png"]},
    ]
    with fs.open(os.path.join(mat_dir, "pages.json"), "w", encoding="utf-8") as f:
        json.dump({"impronta": impronta, "pages": pages}, f)

    # Colloca in automatico solo le selezionate (una in assets, una da materiale)
    mat_page_name = "material:src-mat-2:1"  # il nome che la griglia manda per le pagine non in assets
    res = run_add_images(
        lesson,
        selected_images=[os.path.basename(rel1), mat_page_name],
        force_mock=True,
    )
    assert res["images_added"] >= 1

    # Verifica placement: i preesistenti DEVONO rimanere intatti
    placement = load_image_placement(lesson)
    assert "preexisting_macro_hash" in placement["macros"].get("1", [])
    assert "preexisting_unit_hash" in placement["units"].get("1.1", [])

    # Verifica che la pagina del materiale sia stata copiata in assets/images
    descriptions_after = load_image_descriptions(lesson)
    mat_entry = next((d for d in descriptions_after.values() if "material:src-mat-2:1" in d.get("source", "")), None)
    assert mat_entry is not None
    assert fs.isfile(os.path.join(lesson, mat_entry["filename"]))

    # 4. Verifica endpoint API POST /lessons/{lesson_id}/images con selected_images
    api_res = api_client.post(
        f"/api/v1/lessons/{lid}/images",
        data={"selected_images": [os.path.basename(rel1)]},
    )
    assert api_res.status_code == 202
    assert "job_id" in api_res.json()


def test_pages_only_mode_without_llm_calls(ws, monkeypatch):
    from rt.pipeline.add_images import run_add_images, load_image_descriptions
    from rt.pipeline.image_placement import load_image_placement
    import rt.llm.client as llm_client

    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)

    # Se un modello LLM venisse chiamato, solleva errore
    def fake_llm(*args, **kwargs):
        raise AssertionError("Nessun modello LLM deve essere chiamato in modalità Solo pagine!")
    monkeypatch.setattr(llm_client.LLMClient, "call_structured", fake_llm)

    # Crea un file immagine di prova
    img_dir = os.path.join(lesson, "upload_test")
    os.makedirs(img_dir, exist_ok=True)
    _png(os.path.join(img_dir, "foto1.png"))

    res = run_add_images(lesson, input_path=img_dir, pages_only=True)
    assert res["images_added"] == 1
    assert res["placement_changed"] is False

    # Verifica che l'immagine sia salvata in assets/images
    descriptions = load_image_descriptions(lesson)
    assert len(descriptions) >= 1

    # Verifica che placement.json NON sia stato modificato con nuove collocazioni
    placement = load_image_placement(lesson) or {}
    assert placement.get("macros", {}) == {}
    assert placement.get("units", {}) == {}


def test_crop_media_image_as_new_image(api_client, ws, rt_db, tmp_path, monkeypatch):
    from PIL import Image
    from rt.pipeline.add_images import load_image_descriptions
    lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    url = f"/api/v1/lessons/{lid}/media/crop"

    first = api_client.post(url, json={"image_name": name, "rect": [0.1, 0.1, 0.5, 0.5]})
    assert first.status_code == 201, first.text
    assert first.json()["alt_text"].endswith("ritaglio 1")
    with Image.open(os.path.join(lesson, first.json()["path"])) as cropped:
        assert cropped.size == (50, 30)
    # stesso riquadro: stessa immagine, il nome non cambia
    again = api_client.post(url, json={"image_name": name, "rect": [0.1, 0.1, 0.5, 0.5]})
    assert again.json()["name"] == first.json()["name"] and again.json()["alt_text"] == first.json()["alt_text"]
    # un altro riquadro e il ritaglio di un ritaglio contano sulla stessa pagina
    second = api_client.post(url, json={"image_name": name, "rect": [0.0, 0.0, 0.3, 0.3]})
    assert second.json()["alt_text"].endswith("ritaglio 2")
    third = api_client.post(url, json={"image_name": first.json()["name"], "rect": [0.0, 0.0, 0.5, 0.5]})
    assert third.json()["alt_text"].endswith("ritaglio 3")
    # l'originale resta nel testo, invariato
    assert name in api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    original = next(d for d in load_image_descriptions(lesson).values() if d["filename"].endswith(name))
    assert "crop_of" not in original


@pytest.mark.parametrize("rect", [[0.1], [1.0, 0.0, 0.5, 0.5], [0.0, 0.0, 0.0, 0.5]])
def test_crop_rejects_invalid_rect(api_client, ws, rt_db, tmp_path, monkeypatch, rect):
    _lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    res = api_client.post(f"/api/v1/lessons/{lid}/media/crop", json={"image_name": name, "rect": rect})
    assert res.status_code in (400, 422)


def test_crop_media_image_replace(api_client, ws, rt_db, tmp_path, monkeypatch):
    from rt.pipeline.add_images import load_image_descriptions
    lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    old_hash = next(h for h, d in load_image_descriptions(lesson).items() if d["filename"].endswith(name))
    res = api_client.post(f"/api/v1/lessons/{lid}/media/crop",
                          json={"image_name": name, "rect": [0.2, 0.2, 0.5, 0.5], "replace": True})
    assert res.status_code == 201, res.text
    crop = res.json()
    assert crop["alt_text"].endswith("(ritagliata)")
    document = api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    assert crop["path"] in document and f"assets/images/{name}" not in document
    hashes = _placement_hashes(lesson)
    assert old_hash not in hashes
    assert os.path.isfile(os.path.join(lesson, "assets", "images", name))


def test_crop_replace_with_editor_open_leaves_text_to_the_editor(api_client, ws, rt_db, tmp_path, monkeypatch):
    lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    token = api_client.post(f"/api/v1/lessons/{lid}/document/lease").json()["token"]
    blocked = api_client.post(f"/api/v1/lessons/{lid}/media/crop",
                              json={"image_name": name, "rect": [0.2, 0.2, 0.5, 0.5], "replace": True})
    assert blocked.status_code == 409
    res = api_client.post(f"/api/v1/lessons/{lid}/media/crop",
                          json={"image_name": name, "rect": [0.2, 0.2, 0.5, 0.5], "replace": True,
                                "update_document": False, "lease_token": token})
    assert res.status_code == 201, res.text
    assert f"assets/images/{name}" in api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]


def test_image_in_document_status_with_markdown_changes_and_hash_width(api_client, ws, rt_db, tmp_path, monkeypatch):
    lesson, lid, name = _placed_image(api_client, ws, rt_db, tmp_path, monkeypatch)
    images = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    target = next(img for img in images if img["name"] == name)
    assert target["in_document"] is True

    # Tolta dal Markdown: resta nell'elenco con in_document = False
    doc = api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    cleaned_doc = "\n".join(line for line in doc.splitlines() if name not in line)
    saved = api_client.put(f"/api/v1/lessons/{lid}/document/draft", json={"markdown": cleaned_doc})
    assert saved.status_code == 200
    images = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    target = next(img for img in images if img["name"] == name)
    assert target["in_document"] is False

    # Con #w=320 nel Markdown: risulta usata (in_document = True) e collegata all'unità
    doc_with_width = doc.replace(f"assets/images/{name}", f"assets/images/{name}#w=320")
    saved = api_client.put(f"/api/v1/lessons/{lid}/document/draft", json={"markdown": doc_with_width})
    assert saved.status_code == 200
    images = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    target = next(img for img in images if img["name"] == name)
    assert target["in_document"] is True
    assert len(target["units"]) > 0


def test_descritta_flag_true_and_false(api_client, ws, rt_db):
    from rt.pipeline.add_images import save_image_descriptions
    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)

    # 1. Immagine descritta (con summary_keywords)
    img_dir = os.path.join(lesson, "assets", "images")
    os.makedirs(img_dir, exist_ok=True)
    img1_path = os.path.join(img_dir, "img_described.png")
    _png(img1_path)
    # 2. Immagine non descritta (ad es. da editor o pages_only: niente summary_keywords, ocr_text o visual_elements)
    img2_path = os.path.join(img_dir, "img_undescribed.png")
    _png(img2_path)

    save_image_descriptions(lesson, {
        "hash1": {
            "filename": "assets/images/img_described.png",
            "source": "folder:img_described.png",
            "summary_keywords": ["cuore", "anatomia"],
            "ocr_text": "Ventricolo",
            "visual_elements": ["schema"],
            "alt_text": "Cuore",
        },
        "hash2": {
            "filename": "assets/images/img_undescribed.png",
            "source": "editor:img_undescribed.png",
            "summary_keywords": [],
            "ocr_text": "",
            "visual_elements": [],
            "alt_text": "Foto",
        },
    })

    res = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    by_name = {img["name"]: img for img in res}

    assert by_name["img_described.png"]["descritta"] is True
    assert by_name["img_undescribed.png"]["descritta"] is False


def test_media_describe_only_undescribed_and_uses_archive_cache(api_client, ws, rt_db, monkeypatch):
    from rt.pipeline.add_images import (
        compute_image_hash,
        load_image_descriptions,
        save_image_descriptions,
    )
    from rt.core.archive import entry_dir, write_json
    from rt.services.job_handlers import describe_images_job
    from rt.api.jobs import queue
    from rt.services.context import RunContext

    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)

    from PIL import Image
    img_dir = os.path.join(lesson, "assets", "images")
    os.makedirs(img_dir, exist_ok=True)
    img1_path = os.path.join(img_dir, "img_desc.png")
    Image.new("RGB", (24, 24), (200, 30, 30)).save(img1_path, format="PNG")
    with open(img1_path, "rb") as f:
        h1 = compute_image_hash(f.read())

    img2_path = os.path.join(img_dir, "img_undesc.png")
    Image.new("RGB", (25, 25), (30, 200, 30)).save(img2_path, format="PNG")
    with open(img2_path, "rb") as f:
        h2 = compute_image_hash(f.read())

    save_image_descriptions(lesson, {
        h1: {
            "filename": "assets/images/img_desc.png",
            "source": "folder:img_desc.png",
            "summary_keywords": ["gia_descritta"],
            "ocr_text": "Testo presente",
            "visual_elements": [],
            "alt_text": "Descritta",
        },
        h2: {
            "filename": "assets/images/img_undesc.png",
            "source": "folder:img_undesc.png",
            "summary_keywords": [],
            "ocr_text": "",
            "visual_elements": [],
            "alt_text": "Non descritta",
        },
    })

    # Mettiamo in cache dell'archivio la descrizione per h2
    archive_dir = entry_dir(h2)
    os.makedirs(archive_dir, exist_ok=True)
    write_json(os.path.join(archive_dir, "descrizione.json"), {
        "slide_title": "Titolo Archivio",
        "ocr_text": "Testo dall'archivio",
        "visual_elements": ["grafico archivio"],
        "summary_keywords": ["parola1", "parola2"],
        "alt_text": "Alt da archivio",
    })

    # Se un modello vision venisse chiamato, solleva AssertionError
    def fail_call_structured(*args, **kwargs):
        raise AssertionError("Vision LLM non deve essere chiamata: la descrizione è in archivio!")

    import rt.llm.client as llm_client
    monkeypatch.setattr(llm_client.LLMClient, "call_structured", fail_call_structured)

    # Chiamata API POST /lessons/{id}/media/describe con entrambi i file
    post_res = api_client.post(
        f"/api/v1/lessons/{lid}/media/describe",
        json={"names": ["img_desc.png", "img_undesc.png"]},
    )
    assert post_res.status_code == 202
    job_id = post_res.json()["job_id"]

    # Esegue il job
    job_row = queue().get(job_id)
    ctx = RunContext()
    outcome = describe_images_job(job_row, ctx)
    assert outcome.result["described"] == [h2]

    # Verifica che descriptions.json sia stato aggiornato con i dati dall'archivio
    updated_descs = load_image_descriptions(lesson)
    assert updated_descs[h2]["summary_keywords"] == ["parola1", "parola2"]
    assert updated_descs[h2]["ocr_text"] == "Testo dall'archivio"

    # Verifica che ora l'API riporti descritta = True
    images = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    by_name = {img["name"]: img for img in images}
    h2_filename = os.path.basename(updated_descs[h2]["filename"])
    assert by_name[h2_filename]["descritta"] is True


def test_delete_media_removes_entry_leaves_shared_file_and_archive(api_client, ws, rt_db):
    from rt.pipeline.add_images import (
        load_image_descriptions,
        save_image_descriptions,
    )
    from rt.core.archive import entry_dir, write_json
    from rt.pipeline.image_placement import load_image_placement, save_image_placement

    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)

    # File condiviso su disco
    img_dir = os.path.join(lesson, "assets", "images")
    os.makedirs(img_dir, exist_ok=True)
    shared_name = "shared_asset.png"
    shared_path = os.path.join(img_dir, shared_name)
    _png(shared_path)
    h1 = "a" * 64
    h2 = "b" * 64

    save_image_descriptions(lesson, {
        h1: {
            "filename": f"assets/images/{shared_name}",
            "source": "folder:source_one.png",
            "summary_keywords": ["uno"],
            "alt_text": "Primo",
        },
        h2: {
            "filename": f"assets/images/{shared_name}",
            "source": "folder:source_two.png",
            "summary_keywords": ["due"],
            "alt_text": "Secondo",
        },
    })

    # h1 nel testo e in placement
    doc = f"# Titolo\n\n### 1.1 Unita\n![Primo](assets/images/{shared_name})\n"
    api_client.put(f"/api/v1/lessons/{lid}/document/draft", json={"markdown": doc})
    save_image_placement(lesson, {"1": [h1, h2]}, False, units={"1.1": [h1]})

    # Crea file e descrizione nell'archivio
    archive_dir = entry_dir(h1)
    os.makedirs(archive_dir, exist_ok=True)
    write_json(os.path.join(archive_dir, "descrizione.json"), {"archived": True})

    # Elimina h1 passando names: [h1]
    del_res = api_client.post(f"/api/v1/lessons/{lid}/media/delete", json={"names": [h1]})
    assert del_res.status_code == 200

    # h1 eliminato da descriptions, ma h2 rimane
    descs = load_image_descriptions(lesson)
    assert h1 not in descs
    assert h2 in descs

    # Il file su disco NON è stato eliminato perché h2 lo usa ancora
    assert os.path.exists(shared_path)

    # h1 tolto dal documento e da placement
    doc_after = api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    assert shared_name not in doc_after
    placement = load_image_placement(lesson)
    assert h1 not in placement.get("units", {}).get("1.1", [])

    # L'archivio è intatto
    assert os.path.exists(os.path.join(archive_dir, "descrizione.json"))


def test_material_page_already_read_is_not_undescribed_and_describe_does_not_pay(api_client, ws, rt_db, monkeypatch):
    """Foto e pagine dei materiali: Vision le legge in preparazione, il testo sta in
    material_attachments.json. Non devono risultare «Da descrivere» né essere riconvertite."""
    import json as _json
    from rt.pipeline import add_images
    from rt.pipeline.add_images import load_image_descriptions, save_image_descriptions
    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)
    img_dir = os.path.join(lesson, "assets", "images")
    os.makedirs(img_dir, exist_ok=True)
    _png(os.path.join(img_dir, "foto.png"))
    _png(os.path.join(img_dir, "muta.png"))
    save_image_descriptions(lesson, {
        "h_foto": {"filename": "assets/images/foto.png", "source": "material:src_x:1",
                   "alt_text": "Materiale non collocato", "unplaced": True},
        "h_muta": {"filename": "assets/images/muta.png", "source": "material:src_y:1", "alt_text": "Foto"},
    })
    with open(os.path.join(lesson, "material_attachments.json"), "w", encoding="utf-8") as f:
        _json.dump({"pages_by_unit": {}, "pages_by_macro": {},
                    "unplaced": [{"source_id": "src_x", "page": 1, "text": "PTEN e PI3K-AKT"}],
                    "off_topic": []}, f)

    by_name = {img["name"]: img for img in api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]}
    assert by_name["foto.png"]["descritta"] is True
    assert by_name["muta.png"]["descritta"] is False
    # La GET non scrive su disco
    assert not load_image_descriptions(lesson)["h_foto"].get("ocr_text")

    called = []
    monkeypatch.setattr(add_images, "describe_new_images", lambda *a, **k: called.append(a[1]))
    from rt.services import job_handlers
    monkeypatch.setattr(job_handlers, "_lesson_dir", lambda job: lesson)

    class _Ctx:
        def activate(self):
            import contextlib
            return contextlib.nullcontext()

        def progress(self, *a, **k):
            pass

    job = type("J", (), {"payload": {"names": ["foto.png"], "mock": True}})()
    out = job_handlers.describe_images_job(job, _Ctx())
    assert called == []
    assert out.result == {"described": []}
    assert load_image_descriptions(lesson)["h_foto"]["ocr_text"] == "PTEN e PI3K-AKT"


def test_archive_pages_share_one_group_named_after_the_file(api_client, ws, rt_db, monkeypatch):
    """Le pagine aggiunte dall'Archivio stanno in un solo gruppo con il nome del PDF, non una per gruppo."""
    from rt.core import archive
    from rt.pipeline.add_images import save_image_descriptions
    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)
    img_dir = os.path.join(lesson, "assets", "images")
    os.makedirs(img_dir, exist_ok=True)
    entries = {}
    for n in (101, 102):
        _png(os.path.join(img_dir, f"p{n}.png"))
        entries[f"h{n}"] = {"filename": f"assets/images/p{n}.png", "source": f"archive:abc123:{n}",
                            "alt_text": f"Titolo {n} — globuli rossi 2024.pptx.pdf, pagina {n}"}
    _png(os.path.join(img_dir, "other.png"))
    entries["hx"] = {"filename": "assets/images/other.png", "source": "archive:missing:7",
                     "alt_text": "Altro — slide altrove.pdf, pagina 7"}
    save_image_descriptions(lesson, entries)
    monkeypatch.setattr(archive, "find", lambda sha: {"nome": "globuli rossi 2024.pptx.pdf"} if sha == "abc123" else None)

    res = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    by_name = {img["name"]: img for img in res}

    assert by_name["p101.png"]["source_name"] == by_name["p102.png"]["source_name"] == "globuli rossi 2024.pptx.pdf"
    assert (by_name["p101.png"]["page"], by_name["p102.png"]["page"]) == (101, 102)
    # File non presente nel mio Archivio (lezione fatta su un altro Mac): il nome viene dall'alt.
    assert by_name["other.png"]["source_name"] == "slide altrove.pdf"


def test_images_list_unplaced_flags_suggested_macro_and_text_only_excerpt(api_client, ws):
    """GET /images segna unplaced e suggested_macro da material_attachments, azzera unplaced se in_document=True,
    e per pagine senza immagini serve text_excerpt con url vuoto."""
    import json
    from rt.core.sources import Source, _save
    from rt.pipeline.add_images import compute_image_hash, save_image_descriptions, save_raw_image
    from rt.storage import fs

    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)

    impronta = "c" * 64
    source = Source(id="src_m1", tipo="materiale", file="dispensa.pdf", impronta=impronta, aggiunta_il="2026-11-30", ordine=1)
    _save(lesson, [source])

    mat_dir = os.path.join(lesson, "materials", impronta)
    fs.makedirs(mat_dir, exist_ok=True)
    _png(os.path.join(mat_dir, "page-1-1.png"))
    _png(os.path.join(mat_dir, "page-2-1.png"))
    _png(os.path.join(mat_dir, "page-3-1.png"))

    # Pagina 1 collocata, Pagina 2 non collocata (macro "2"), Pagina 3 non collocata ma già trascinata nel testo,
    # Pagina 4 solo testo (senza immagini) non collocata (macro "1")
    long_text = "Testo della quarta pagina senza immagine. " * 15
    pages = [
        {"numero": 1, "testo": "Pagina uno collocata", "immagini": [f"materials/{impronta}/page-1-1.png"]},
        {"numero": 2, "testo": "Pagina due non collocata", "immagini": [f"materials/{impronta}/page-2-1.png"]},
        {"numero": 3, "testo": "Pagina tre trascinata", "immagini": [f"materials/{impronta}/page-3-1.png"]},
        {"numero": 4, "testo": long_text, "immagini": []},
    ]
    with fs.open(os.path.join(mat_dir, "pages.json"), "w", encoding="utf-8") as f:
        json.dump({"impronta": impronta, "pages": pages}, f)

    # Salviamo pagina 1 e pagina 3 in assets/images (e pagina 3 inserita nel markdown)
    with open(os.path.join(mat_dir, "page-1-1.png"), "rb") as f:
        b1 = f.read()
    b3 = b1 + b"extra"
    h1 = compute_image_hash(b1)
    h3 = compute_image_hash(b3)
    rel1 = save_raw_image(lesson, b1, h1)
    rel3 = save_raw_image(lesson, b3, h3)
    save_image_descriptions(lesson, {
        h1: {"filename": rel1, "source": "material:src_m1:1", "alt_text": "Pag 1", "ocr_text": "Pag 1"},
        h3: {"filename": rel3, "source": "material:src_m1:3", "alt_text": "Materiale non collocato", "unplaced": True, "ocr_text": "Pag 3"},
    })

    doc = api_client.get(f"/api/v1/lessons/{lid}/document").json()["markdown"]
    api_client.put(f"/api/v1/lessons/{lid}/document/draft", json={"markdown": doc + f"\n![p3]({rel3})\n"})

    with open(os.path.join(lesson, "material_attachments.json"), "w", encoding="utf-8") as f:
        json.dump({
            "pages_by_unit": {"1.1": [{"source_id": "src_m1", "page": 1, "text": "Pagina uno collocata"}]},
            "pages_by_macro": {},
            "unplaced": [
                {"source_id": "src_m1", "page": 2, "macro_id": "2", "text": "Pagina due non collocata"},
                {"source_id": "src_m1", "page": 3, "macro_id": "2", "text": "Pagina tre trascinata"},
                {"source_id": "src_m1", "page": 4, "macro_id": "1", "text": long_text},
            ],
            "off_topic": [],
        }, f)

    listed = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    by_page = {img["page"]: img for img in listed}

    # 1: collocata -> unplaced=False, suggested_macro=None
    assert by_page[1]["unplaced"] is False
    assert by_page[1]["suggested_macro"] is None

    # 2: non collocata -> unplaced=True, suggested_macro="2"
    assert by_page[2]["unplaced"] is True
    assert by_page[2]["suggested_macro"] == "2"

    # 3: presente in unplaced e descriptions.unplaced=True, ma già nel testo (in_document=True) -> unplaced=False
    assert by_page[3]["in_document"] is True
    assert by_page[3]["unplaced"] is False
    assert by_page[3]["suggested_macro"] is None

    # 4: solo testo -> url vuoto, text_excerpt troncato a ~300 caratteri, unplaced=True, suggested_macro="1"
    assert by_page[4]["url"] == ""
    assert by_page[4]["unplaced"] is True
    assert by_page[4]["suggested_macro"] == "1"
    assert 0 < len(by_page[4]["text_excerpt"]) <= 300
    assert by_page[4]["text_excerpt"].startswith("Testo della quarta pagina senza immagine.")


def test_foreign_source_flag_thresholds(api_client, ws):
    """foreign_source è vero solo per gruppi pdf:/folder:/material: con >=5 pagine
    con covered in decisions.json e oltre il 70% con covered < 0.5."""
    import json
    from rt.pipeline.add_images import save_image_descriptions

    lesson = make_lesson(ws)
    run_mock_pipeline(lesson)
    lid = _lesson_id(api_client)
    img_dir = os.path.join(lesson, "assets", "images")
    os.makedirs(img_dir, exist_ok=True)

    descriptions = {}
    decisions = {}

    def add_group(prefix, source_template, covered_values):
        for i, cov in enumerate(covered_values, 1):
            fname = f"{prefix}_{i}.png"
            _png(os.path.join(img_dir, fname))
            h = f"{prefix}_{i:02d}"
            descriptions[h] = {
                "filename": f"assets/images/{fname}",
                "source": source_template.format(i=i),
                "alt_text": f"{prefix} {i}",
            }
            if cov is not None:
                decisions[h] = {"key": "k", "role": "contenuto", "place": "unit_0",
                                "probability": 0.8, "covered": cov}

    # 5 pagine, 4 < 0.5 (80%) -> True
    add_group("altra", "pdf:altra.pdf#{i}", [0.2, 0.3, 0.1, 0.4, 0.8])
    # 10 pagine, 7 < 0.5 (70% esatto, non > 70%) -> False
    add_group("soglia", "pdf:soglia.pdf#{i}", [0.1] * 7 + [0.5, 0.6, 0.9])
    # 4 pagine, tutte < 0.5 ma < 5 pagine -> False
    add_group("poche", "folder:poche.pdf", [0.1, 0.1, 0.1, 0.1])
    # 5 pagine material:, 4 < 0.5 + 1 == 0.5 -> True
    add_group("mat", "material:src1:{i}", [0.1, 0.2, 0.3, 0.4, 0.5])
    # Ritaglio non conta come pagina aggiuntiva per poche.pdf
    _png(os.path.join(img_dir, "poche_crop.png"))
    descriptions["poche_crop"] = {
        "filename": "assets/images/poche_crop.png",
        "source": "folder:poche.pdf",
        "crop_of": "poche_01",
        "crop_index": 1,
    }
    decisions["poche_crop"] = {"key": "k", "role": "contenuto", "place": "unit_0", "probability": 0.8, "covered": 0.1}

    save_image_descriptions(lesson, descriptions)
    with open(os.path.join(img_dir, "decisions.json"), "w", encoding="utf-8") as f:
        json.dump(decisions, f)

    listed = api_client.get(f"/api/v1/lessons/{lid}/images").json()["images"]
    by_name = {img["name"]: img for img in listed}

    assert all(by_name[f"altra_{i}.png"]["foreign_source"] is True for i in range(1, 6))
    assert all(by_name[f"soglia_{i}.png"]["foreign_source"] is False for i in range(1, 11))
    assert all(by_name[f"poche_{i}.png"]["foreign_source"] is False for i in range(1, 5))
    assert by_name["poche_crop.png"]["foreign_source"] is False
    assert all(by_name[f"mat_{i}.png"]["foreign_source"] is True for i in range(1, 6))


def test_images_index_only_image_references_in_document_order(api_client, ws, monkeypatch):
    from rt.pipeline.add_images import save_image_descriptions

    lesson = make_lesson(ws)
    lid = _lesson_id(api_client)
    save_image_descriptions(lesson, {
        name: {"filename": f"assets/images/{name}"}
        for name in ("1.png", "11.png", "prima.png", "testo.png", "remota.png")
    })
    document = """![Prima del titolo](prima.png)
## 2 Macro
![Macro](./assets/images/11.png#w=320)
### 2.3 Unità
![Ripetuta](11.png) ![Ripetuta](assets/images/11.png#w=400)
Il nome testo.png è citato. [Link](assets/images/testo.png)
![Remota](https://example.test/remota.png)
### 2.1 Altra unità
![Slide][slide]

[slide]: ./assets/images/11.png
"""
    monkeypatch.setattr("rt.services.lesson_service.load_markdown_preview", lambda _: document)

    response = api_client.get(f"/api/v1/lessons/{lid}/images")
    assert response.status_code == 200
    assert {img["name"]: (img["in_document"], img["units"]) for img in response.json()["images"]} == {
        "1.png": (False, []),
        "11.png": (True, ["2", "2.3", "2.1"]),
        "prima.png": (True, []),
        "testo.png": (False, []),
        "remota.png": (False, []),
    }


def test_images_scan_markdown_once_for_300_images(api_client, ws, monkeypatch):
    from rt.core import markdown_render
    from rt.pipeline.add_images import save_image_descriptions

    lesson = make_lesson(ws)
    lid = _lesson_id(api_client)
    names = [f"slide-{i}.png" for i in range(300)]
    save_image_descriptions(lesson, {name: {"filename": f"assets/images/{name}"} for name in names})
    scans = []

    class Document(str):
        def splitlines(self, *args, **kwargs):
            scans.append("splitlines")
            return super().splitlines(*args, **kwargs)

    document = Document("### 1.1 Unità\n" + "\n".join(f"![](assets/images/{name})" for name in names))
    monkeypatch.setattr("rt.services.lesson_service.load_markdown_preview", lambda _: document)
    markdown_parser = markdown_render.markdown_parser

    def counted_parser(*args, **kwargs):
        parser = markdown_parser(*args, **kwargs)
        parse = parser.parse

        def counted_parse(*args, **kwargs):
            scans.append("parse")
            return parse(*args, **kwargs)

        monkeypatch.setattr(parser, "parse", counted_parse)
        return parser

    monkeypatch.setattr(markdown_render, "markdown_parser", counted_parser)

    response = api_client.get(f"/api/v1/lessons/{lid}/images")
    assert response.status_code == 200
    images = response.json()["images"]
    assert len(images) == 300
    assert all(img["in_document"] and img["units"] == ["1.1"] for img in images)
    assert len(scans) == 1
