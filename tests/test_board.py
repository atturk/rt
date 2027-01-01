"""Lavagna della lezione: unione per elemento, salvataggio, immagini, canale live, export e import."""
import asyncio
import io
import json
import os
import time
import zipfile

import pytest

from rt.api.routers.board import board_stream
from rt.core.lesson_paths import lesson_path
from rt.services import board_service
from rt.services.jobs import DbJobQueue
from rt.services.worker import Worker
from rt.storage import fs
from rt.storage.export import export_zip
from tests.api_support import isolated_workspace, make_lesson, mock_png, run_mock_pipeline
from tests.golden_support import INFO_YAML, LESSON_NAME


@pytest.fixture(autouse=True)
def fresh_boards():
    board_service._boards.clear()
    yield
    for board in board_service._boards.values():
        if board.timer:
            board.timer.cancel()
    board_service._boards.clear()


@pytest.fixture(params=["cartella", "db"])
def lesson(request, tmp_path, monkeypatch, rt_db, api_client):
    root = isolated_workspace(tmp_path, monkeypatch)
    if request.param == "db":
        path = fs.create_db_lesson(os.path.join(root, LESSON_NAME))
        with fs.open(lesson_path(path, "info.yaml"), "w", encoding="utf-8") as f:
            f.write(INFO_YAML)
    else:
        path = make_lesson(root)
    return path, api_client.get("/api/v1/lessons").json()[0]["id"]


def el(id, version=1, nonce=5, **extra):
    return {"id": id, "type": "rectangle", "version": version, "versionNonce": nonce, "isDeleted": False,
            "updated": int(time.time() * 1000), **extra}


def restart():
    """Come un riavvio di RT: si scrive su disco e si riparte da lì."""
    board_service.flush_all()
    board_service._boards.clear()


def test_merge_keeps_newest_and_survives_restart(api_client, lesson):
    path, lid = lesson
    url = f"/api/v1/lessons/{lid}/board"
    assert api_client.get(url).json() == {"elements": [], "background": None}
    assert not fs.isfile(lesson_path(path, "lavagna.json"))
    assert api_client.post(url, json={"elements": [el("a", 3), el("b")], "background": "#fff"}).json() == {"accepted": 2}
    # Più vecchio, stesso numero con nonce più alto: scartati. Stesso numero con nonce più basso: vince.
    assert api_client.post(url, json={"elements": [el("a", 2), el("b", 1, 9)]}).json() == {"accepted": 0}
    assert api_client.post(url, json={"elements": [el("b", 1, 2, x=7)]}).json() == {"accepted": 1}
    restart()
    scene = api_client.get(url).json()
    assert {e["id"]: (e["version"], e["versionNonce"]) for e in scene["elements"]} == {"a": (3, 5), "b": (1, 2)}
    assert scene["background"] == "#fff"
    assert api_client.post(url, json={"elements": [{"id": "x"}]}).status_code == 422
    assert api_client.post(url, json={"background": "url(http://x)"}).status_code == 422


def test_files_roundtrip_and_checks(api_client, lesson):
    path, lid = lesson
    url = f"/api/v1/lessons/{lid}/board/files/"
    png = mock_png("x")
    assert api_client.put(url + "abc_-1", files={"file": ("a", png)}).status_code == 204
    got = api_client.get(url + "abc_-1")
    assert got.content == png and got.headers["content-type"] == "image/png"
    svg = b"<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>"
    assert api_client.put(url + "svg1", files={"file": ("a", svg)}).status_code == 204
    assert "sandbox" in api_client.get(url + "svg1").headers["content-security-policy"]
    from PIL import Image
    bmp = io.BytesIO()
    Image.new("RGB", (4, 4), "red").save(bmp, "BMP")
    assert api_client.put(url + "bmp1", files={"file": ("a", bmp.getvalue())}).status_code == 204
    assert api_client.get(url + "bmp1").headers["content-type"] == "image/png"
    assert api_client.put(url + "bad", files={"file": ("a", b"<html>")}).status_code == 422
    assert api_client.put(url + "a.b", files={"file": ("a", png)}).status_code == 422
    assert api_client.get(url + "none").status_code == 404


def test_unused_files_and_old_tombstones_are_dropped(api_client, lesson, monkeypatch):
    path, lid = lesson
    url = f"/api/v1/lessons/{lid}/board"
    for name in ("used", "unused"):
        api_client.put(f"{url}/files/{name}", files={"file": ("a", mock_png(name))})
    api_client.post(url, json={"elements": [el("i", fileId="used"), el("old", isDeleted=True, updated=1),
                                            el("new", isDeleted=True)]})
    monkeypatch.setattr(board_service, "UNUSED_FILE_SECONDS", -5)
    restart()
    assert {e["id"] for e in api_client.get(url).json()["elements"]} == {"i", "new"}
    assert api_client.get(f"{url}/files/used").status_code == 200
    assert api_client.get(f"{url}/files/unused").status_code == 404


def test_damaged_file_is_never_overwritten(api_client, lesson):
    path, lid = lesson
    target = lesson_path(path, "lavagna.json")
    with fs.open(target, "w", encoding="utf-8") as f:
        f.write("{rotto")
    assert api_client.post(f"/api/v1/lessons/{lid}/board", json={"elements": [el("a")]}).status_code == 422
    with fs.open(target, encoding="utf-8") as f:
        assert f.read() == "{rotto"


def test_live_channel_skips_sender_and_restarts_from_scene(api_client, lesson):
    path, lid = lesson
    url = f"/api/v1/lessons/{lid}/board"
    api_client.post(url, json={"elements": [el("a")]})

    async def run():
        def parse(block):
            head, data = block.strip().split("\n")
            return head.removeprefix("event: "), json.loads(data.removeprefix("data: "))
        mac, ipad = (board_stream(lid, path, name, keepalive=60) for name in ("mac", "ipad"))
        assert (await anext(mac)).startswith("retry")
        assert (await anext(ipad)).startswith("retry")
        assert parse(await anext(mac))[1]["elements"][0]["id"] == "a"
        assert [parse(await anext(mac))[1] for _ in range(2)] == [{"count": 1}, {"count": 2}]
        assert parse(await anext(ipad))[0] == "scene"
        assert parse(await anext(ipad)) == ("devices", {"count": 2})
        started = time.monotonic()
        await asyncio.to_thread(board_service.apply_changes, lid, path, [el("b")], None, "ipad")
        event, data = parse(await anext(mac))
        assert event == "changes" and [e["id"] for e in data["elements"]] == ["b"]
        assert time.monotonic() - started < 0.4
        await mac.aclose()
        # L'iPad non ha ricevuto indietro la sua modifica: il messaggio dopo è l'uscita del Mac.
        assert parse(await anext(ipad)) == ("devices", {"count": 1})
        await ipad.aclose()
    asyncio.run(asyncio.wait_for(run(), 10))
    assert board_service._boards[lid].clients == {}


def test_board_survives_redo_and_full_export_import(tmp_path, monkeypatch, rt_db, api_client):
    root = isolated_workspace(tmp_path, monkeypatch)
    path = make_lesson(root)
    assert not run_mock_pipeline(path).error
    lid = api_client.get("/api/v1/lessons").json()[0]["id"]
    url = f"/api/v1/lessons/{lid}/board"
    api_client.put(f"{url}/files/img1", files={"file": ("a", mock_png("k"))})
    api_client.post(url, json={"elements": [el("i", fileId="img1")]})
    from rt.pipeline.outline import load_outline, save_outline
    outline = load_outline(path)
    outline.macro_sections[0].units[0].title = "Un'altra unità"
    save_outline(outline, path)
    assert not run_mock_pipeline(path).error
    # L'export parte subito: contiene anche le modifiche non ancora scritte.
    archive = tmp_path / "lezione.zip"
    archive.write_bytes(export_zip(path, "all"))
    names = zipfile.ZipFile(archive).namelist()
    assert {f"{LESSON_NAME}/lavagna.json", f"{LESSON_NAME}/lavagna/img1.png"} <= set(names)
    assert api_client.delete(f"/api/v1/lessons/{lid}").status_code < 300
    r = api_client.post("/api/v1/lessons/import-zip",
                        files=[("archives", ("a.zip", archive.read_bytes(), "application/zip"))])
    assert r.status_code == 202, r.text
    worker = Worker(DbJobQueue(rt_db), worker_id="w")
    while worker.run_once() is not None:
        pass
    new = api_client.get("/api/v1/lessons").json()[0]["id"]
    url = f"/api/v1/lessons/{new}/board"
    assert [e["id"] for e in api_client.get(url).json()["elements"]] == ["i"]
    assert api_client.get(f"{url}/files/img1").content == mock_png("k")


def test_list_only_boards_with_content(api_client, lesson):
    path, lid = lesson
    url = f"/api/v1/lessons/{lid}/board"
    assert api_client.get("/api/v1/boards").json() == []
    api_client.post(url, json={"elements": [el("a"), el("i", type="image")]})
    [board] = api_client.get("/api/v1/boards").json()  # anche prima che arrivi su disco
    assert (board["lesson_id"], board["element_count"], board["image_count"]) == (lid, 2, 1)
    restart()
    assert api_client.get("/api/v1/boards").json()[0]["element_count"] == 2
    api_client.post(url, json={"elements": [el("a", 2, isDeleted=True), el("i", 2, type="image", isDeleted=True)]})
    restart()
    assert api_client.get("/api/v1/boards").json() == []  # svuotata
