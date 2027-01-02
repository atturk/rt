"""Export multiplo in coda: contenuto condiviso col GET, avanzamento e cancellazione."""
import io
import json
import os
import tempfile
import zipfile
from types import SimpleNamespace

import pytest

from rt.services.api_jobs import EXPORT_LESSONS, export_lessons_job, job_export_path
from rt.services.context import CancelToken, RunCancelled, RunContext
from rt.services.jobs import DbJobQueue
from rt.services.worker import Worker
from tests.api_support import isolated_workspace, make_lesson, run_mock_pipeline


@pytest.fixture
def workspace(tmp_path, monkeypatch, rt_db):
    return isolated_workspace(tmp_path, monkeypatch)


@pytest.mark.parametrize("fmt", ["markdown", "zip"])
@pytest.mark.parametrize("study", [False, True])
def test_export_job_progress_download_and_compatibility(api_client, workspace, rt_db, fmt, study):
    first = make_lesson(workspace)
    second = make_lesson(workspace, name="seconda lezione")
    for lesson in (first, second):
        run_mock_pipeline(lesson, with_review=False)
    ids = [l["id"] for l in api_client.get("/api/v1/lessons").json()]
    from rt.services.lesson_service import resolve_lesson_dir
    from rt.services.study_progress_service import current_unit_ids, set_status
    for lid in ids:
        path = resolve_lesson_dir(lid)
        set_status(lid, path, next(iter(current_unit_ids(path))), "appreso")
    response = api_client.post("/api/v1/lesson-exports", json={"ids": ids + ids, "format": fmt, "name": "Oggi: 04/10", "study": study})
    assert response.status_code == 202, response.text
    accepted = response.json()
    assert accepted["type"] == EXPORT_LESSONS and accepted["lesson_id"] is None
    url = f"/api/v1/lesson-exports/{accepted['job_id']}/file"
    assert api_client.get(url).status_code == 404
    assert Worker(DbJobQueue(rt_db)).run_once() is not None
    job = api_client.get(f"/api/v1/jobs/{accepted['job_id']}").json()
    assert job["state"] == "succeeded", job
    assert job["payload"]["ids"] == ids
    assert job["result"]["included"] == 2
    assert job["progress"]["current"] == job["progress"]["total"] == 2
    events = api_client.get(f"/api/v1/jobs/{accepted['job_id']}/events/list").json()
    progress = [e["payload"] for e in events if e["type"] == "phase_progress"]
    assert [p["current"] for p in progress] == [0, 1, 2]
    assert "1 su 2" in progress[0]["message"] and "2 su 2" in progress[1]["message"]
    assert os.path.basename(first) in " ".join(p["message"] for p in progress)
    download = api_client.get(url)
    assert download.status_code == 200 and "Oggi%200410" in download.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(download.content)) as archive:
        assert len(archive.namelist()) == 2
        assert all(n.endswith(".md" if fmt == "markdown" else (".rt", ".zip")) for n in archive.namelist())
        if fmt == "zip":
            with zipfile.ZipFile(io.BytesIO(archive.read(archive.namelist()[0]))) as inner:
                assert any(n.endswith("/rt-export.json") for n in inner.namelist())
                description = json.loads(inner.read(next(n for n in inner.namelist() if n.endswith("/rt-export.json"))))
                assert ("study" in description) is study
                if study:
                    assert description["study"][0]["status"] == "appreso"
    assert api_client.get(url).content == download.content  # il download non consuma lo ZIP
    legacy = api_client.get("/api/v1/lesson-exports", params={"ids": ids, "format": fmt, "study": study})
    assert _contents(legacy.content) == _contents(download.content)
    os.unlink(job_export_path(accepted["job_id"], job["result"]["file"]))
    assert api_client.get(url).status_code == 404



def _contents(data: bytes) -> dict:
    """Contenuto dello ZIP di gruppo, aprendo anche gli ZIP interni: i byte degli archivi
    interni cambiano con l'orario di creazione delle voci, il loro contenuto no."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        out = {}
        for name in archive.namelist():
            payload = archive.read(name)
            if name.endswith((".rt", ".zip")):
                with zipfile.ZipFile(io.BytesIO(payload)) as inner:
                    payload = {n: inner.read(n) for n in inner.namelist()}
            out[name] = payload
        return out


def test_export_validation_failed_and_wrong_job(api_client, workspace, rt_db):
    make_lesson(workspace)
    [lesson] = api_client.get("/api/v1/lessons").json()
    assert api_client.post("/api/v1/lesson-exports", json={"ids": []}).status_code == 422
    assert api_client.post("/api/v1/lesson-exports", json={"ids": [lesson["id"]], "format": "invalid_format"}).status_code == 422
    assert api_client.post("/api/v1/lesson-exports", json={"ids": [999999]}).status_code == 404
    job_id = api_client.post("/api/v1/lesson-exports", json={"ids": [lesson["id"]]}).json()["job_id"]
    Worker(DbJobQueue(rt_db)).run_once()
    job = api_client.get(f"/api/v1/jobs/{job_id}").json()
    assert job["state"] == "failed" and job["error"] == "Nessuna lezione del gruppo ha un documento finale aggiornato."
    assert api_client.get(f"/api/v1/lesson-exports/{job_id}/file").status_code == 404
    wrong_id = DbJobQueue(rt_db).enqueue("import_lesson_zips", None, {"archives": []})
    Worker(DbJobQueue(rt_db)).run_once()
    assert api_client.get(f"/api/v1/lesson-exports/{wrong_id}/file").status_code == 404
    assert api_client.get("/api/v1/lesson-exports/assente/file").status_code == 404


def test_export_pdf_separate_files_and_endpoints(api_client, workspace, rt_db, monkeypatch):
    from rt.services import api_jobs
    monkeypatch.setattr(api_jobs, "_PDF_RENDERER", lambda lid, port: b"%PDF-1.4 dummy " + str(lid).encode())

    first = make_lesson(workspace)
    second = make_lesson(workspace, name="seconda lezione")
    third = make_lesson(workspace, name="terza senza finale")
    run_mock_pipeline(first, with_review=False)
    run_mock_pipeline(second, with_review=False)
    # third non ha build VALID, quindi verrà saltata

    all_lessons = api_client.get("/api/v1/lessons").json()
    ids = [l["id"] for l in all_lessons]
    assert len(ids) == 3

    resp = api_client.post("/api/v1/lesson-exports", json={"ids": ids, "format": "pdf", "name": "PDFs"})
    assert resp.status_code == 202
    job_id = resp.json()["job_id"]

    Worker(DbJobQueue(rt_db)).run_once()
    job = api_client.get(f"/api/v1/jobs/{job_id}").json()
    assert job["state"] == "succeeded"
    assert job["result"]["included"] == 2
    assert job["result"]["skipped"] == 1
    assert len(job["result"]["files"]) == 2

    # Elenco dei file
    files_resp = api_client.get(f"/api/v1/lesson-exports/{job_id}/files")
    assert files_resp.status_code == 200
    file_items = files_resp.json()
    assert len(file_items) == 2
    assert all(f["name"].endswith(".pdf") for f in file_items)
    assert all(f["size"] > 0 for f in file_items)

    # Download singolo file
    first_file = file_items[0]["name"]
    single_resp = api_client.get(f"/api/v1/lesson-exports/{job_id}/files/{first_file}")
    assert single_resp.status_code == 200
    assert single_resp.headers["content-type"] == "application/pdf"
    assert b"%PDF-1.4" in single_resp.content

    # Download zip dell'intero gruppo (per browser)
    archive_resp = api_client.get(f"/api/v1/lesson-exports/{job_id}/file")
    assert archive_resp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(archive_resp.content)) as zf:
        assert len(zf.namelist()) == 2
        assert all(n.endswith(".pdf") for n in zf.namelist())

    # Cancellazione
    del_resp = api_client.delete(f"/api/v1/lesson-exports/{job_id}")
    assert del_resp.status_code == 204
    assert api_client.get(f"/api/v1/lesson-exports/{job_id}/files").status_code == 404
    assert api_client.get(f"/api/v1/lesson-exports/{job_id}/file").status_code == 404


def test_cancellation_between_lessons_cleans_temporary_exports(workspace, rt_db, monkeypatch, tmp_path):
    from rt.services.lesson_service import lesson_id_for_dir
    from rt.storage import export
    # Una cartella a parte: con tempdir = tmp_path anche le lezioni (sotto tmp_path su Windows)
    # finirebbero nella cartella temporanea, che dalla 4.3.7 non si indicizza.
    exports_tmp = tmp_path / "export-tmp"
    exports_tmp.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(exports_tmp))
    first = make_lesson(workspace)
    second = make_lesson(workspace, name="seconda lezione")
    token = CancelToken()
    original = export.export_zip_to_tempfile
    processed = []

    def cancel_after_first(lesson_dir, scope, study=False):
        processed.append(lesson_dir)
        path = original(lesson_dir, scope, study=study)
        token.cancel()
        return path

    monkeypatch.setattr(export, "export_zip_to_tempfile", cancel_after_first)
    job = SimpleNamespace(id="annullato", payload={"ids": [lesson_id_for_dir(first), lesson_id_for_dir(second)], "format": "zip"})
    with pytest.raises(RunCancelled):
        export_lessons_job(job, RunContext(cancel_token=token))
    assert processed == [first]
    assert not list(exports_tmp.glob("rt-export-*.zip"))
    assert not list(exports_tmp.glob("rt-export-many-*.zip"))
    assert not os.path.exists(os.path.dirname(job_export_path(job.id, "lezioni.zip")))


def _single(api_client, lesson_id, query):
    resp = api_client.get(f"/api/v1/lessons/{lesson_id}/export?{query}")
    assert resp.status_code == 200, resp.text
    return resp


def test_single_export_can_be_recovered(api_client, workspace, rt_db, monkeypatch):
    from rt.api.routers import lessons as router
    renders = []
    monkeypatch.setattr(router, "_render_pdf", lambda lid, port: renders.append(lid) or b"%PDF-1.4 prova")
    run_mock_pipeline(make_lesson(workspace), with_review=False)
    [lesson] = api_client.get("/api/v1/lessons").json()
    assert api_client.get("/api/v1/lesson-exports/recent").json() == []

    pdf = _single(api_client, lesson["id"], "format=pdf")
    full = _single(api_client, lesson["id"], "format=zip&scope=all")
    for other in ("format=markdown", "format=zip&scope=debug"):
        assert "x-rt-export-id" not in _single(api_client, lesson["id"], other).headers
    recent = api_client.get("/api/v1/lesson-exports/recent").json()
    assert [(r["format"], r["lesson_id"], r["files"]) for r in recent] == [("zip", lesson["id"], 1), ("pdf", lesson["id"], 1)]
    assert recent[0]["size"] == len(full.content)
    for original in (pdf, full):
        again = api_client.get(f"/api/v1/lesson-exports/recent/{original.headers['x-rt-export-id']}/file")
        assert again.content == original.content
        assert again.headers["content-type"] == original.headers["content-type"]
        assert again.headers["content-disposition"] == original.headers["content-disposition"]
    assert renders == [lesson["id"]]  # il PDF non si ridisegna

    # Rifatta, prende il posto della precedente
    newer = _single(api_client, lesson["id"], "format=pdf").headers["x-rt-export-id"]
    ids = [r["id"] for r in api_client.get("/api/v1/lesson-exports/recent").json()]
    assert newer in ids and pdf.headers["x-rt-export-id"] not in ids and len(ids) == 2

    assert api_client.delete(f"/api/v1/lesson-exports/{newer}").status_code == 204
    assert api_client.get(f"/api/v1/lesson-exports/recent/{newer}/file").status_code == 404


def test_single_exports_are_limited_and_expire(workspace):
    from rt.services.api_jobs import exports_root
    from rt.services.recent_exports import MAX_SINGLE_EXPORTS, keep_export, recent_exports
    ids = [keep_export(b"x", f"{n}.pdf", lesson_id=n, fmt="pdf") for n in range(MAX_SINGLE_EXPORTS + 2)]
    assert [r["id"] for r in recent_exports()] == ids[:1:-1]
    old = os.path.join(exports_root(), ids[-1])
    os.utime(old, (0, 0))
    assert ids[-1] not in [r["id"] for r in recent_exports()]
    assert not os.path.exists(old)


def test_export_continues_when_it_cannot_be_kept(api_client, workspace, rt_db, monkeypatch):
    import shutil
    run_mock_pipeline(make_lesson(workspace), with_review=False)
    [lesson] = api_client.get("/api/v1/lessons").json()

    def full_disk(*_args):
        raise OSError("disco pieno")
    monkeypatch.setattr(shutil, "move", full_disk)
    resp = _single(api_client, lesson["id"], "format=zip&scope=all")
    assert "x-rt-export-id" not in resp.headers
    assert zipfile.is_zipfile(io.BytesIO(resp.content))
    assert api_client.get("/api/v1/lesson-exports/recent").json() == []


def test_group_export_is_listed_until_deleted(api_client, workspace, rt_db):
    run_mock_pipeline(make_lesson(workspace), with_review=False)
    [lesson] = api_client.get("/api/v1/lessons").json()
    job_id = api_client.post("/api/v1/lesson-exports", json={"ids": [lesson["id"]], "format": "zip"}).json()["job_id"]
    Worker(DbJobQueue(rt_db)).run_once()
    [item] = api_client.get("/api/v1/lesson-exports/recent").json()
    assert (item["id"], item["lesson_id"], item["format"], item["files"], item["skipped"]) == (job_id, None, "zip", 1, 0)
    assert api_client.get(f"/api/v1/lesson-exports/recent/{job_id}/file").status_code == 404  # ha i suoi percorsi
    api_client.delete(f"/api/v1/lesson-exports/{job_id}")
    assert api_client.get("/api/v1/lesson-exports/recent").json() == []


def test_delete_export_stays_inside_its_folder(api_client, workspace, rt_db):
    from rt.services.api_jobs import exports_root
    from rt.services.recent_exports import keep_export
    keep_export(b"x", "a.pdf", lesson_id=1, fmt="pdf")
    for bad in ("%2E%2E", "%2E"):
        api_client.delete(f"/api/v1/lesson-exports/{bad}")
    assert len(os.listdir(exports_root())) == 1


def _pdf(title: str, pages: int = 1) -> bytes:
    import pymupdf
    document = pymupdf.open()
    for _ in range(pages):
        document.new_page()
    document.set_metadata({"title": title})
    return document.tobytes()


def test_export_pdf_merged_with_bookmarks_or_with_defaults(api_client, workspace, rt_db, monkeypatch):
    import pymupdf

    from rt.services import api_jobs
    calls = []
    monkeypatch.setattr(api_jobs, "_PDF_RENDERER", lambda lid, port, **options: calls.append(options) or _pdf(f"Lezione {lid}", 2))
    run_mock_pipeline(make_lesson(workspace), with_review=False)
    run_mock_pipeline(make_lesson(workspace, name="seconda lezione"), with_review=False)
    ids = [lesson["id"] for lesson in api_client.get("/api/v1/lessons").json()]

    def export(**options):
        job_id = api_client.post("/api/v1/lesson-exports", json={"ids": ids, "format": "pdf", "name": "Esame", **options}).json()["job_id"]
        Worker(DbJobQueue(rt_db)).run_once()
        result = api_client.get(f"/api/v1/jobs/{job_id}").json()["result"]
        assert result["included"] == 2
        return job_id, result["files"]

    job_id, files = export(merge=True)
    assert files == ["Esame.pdf"]
    response = api_client.get(f"/api/v1/lesson-exports/{job_id}/files/Esame.pdf")
    with pymupdf.open(stream=response.content, filetype="pdf") as merged:
        assert merged.page_count == 4
        assert [(title, page) for _, title, page in merged.get_toc()] == [(f"Lezione {ids[0]}", 1), (f"Lezione {ids[1]}", 3)]
    assert calls == [{}, {}]

    calls.clear()
    _, files = export(defaults=True)
    assert len(files) == 2
    assert calls == [{"defaults": True}, {"defaults": True}]


def test_export_markdown_keeps_one_file_per_lesson(api_client, workspace, rt_db):
    run_mock_pipeline(make_lesson(workspace), with_review=False)
    run_mock_pipeline(make_lesson(workspace, name="seconda lezione"), with_review=False)
    ids = [lesson["id"] for lesson in api_client.get("/api/v1/lessons").json()]
    job_id = api_client.post("/api/v1/lesson-exports", json={"ids": ids, "format": "markdown", "name": "Esame"}).json()["job_id"]
    Worker(DbJobQueue(rt_db)).run_once()
    files = api_client.get(f"/api/v1/lesson-exports/{job_id}/files").json()
    assert len(files) == 2 and all(f["name"].endswith(".md") for f in files)
    response = api_client.get(f"/api/v1/lesson-exports/{job_id}/files/{files[0]['name']}")
    assert response.headers["content-type"].startswith("text/markdown")
