"""Lezione aperta sul computer, proposta agli altri dispositivi."""
import asyncio

import pytest
from fastapi.testclient import TestClient

from rt.api.routers.jobs import app_sse_stream
from rt.services import computer_lesson
from tests.api_support import isolated_workspace, make_lesson

URL = "/api/v1/computer/lesson"


@pytest.fixture(autouse=True)
def fresh():
    computer_lesson._pages.clear()
    yield
    computer_lesson._pages.clear()


@pytest.fixture
def devices(api_client):
    """Lo stesso RT visto dal computer, dal tablet in rete locale e dal tablet via Tailscale."""
    def client(host, **headers):
        device = TestClient(api_client.app, client=(host, 5000))
        device.headers.update({"Authorization": api_client.headers["Authorization"], **headers})
        return device
    return client("127.0.0.1"), client("192.168.1.20"), client("127.0.0.1", **{"X-Forwarded-For": "100.64.0.3"})


def test_other_devices_see_the_lesson_open_on_the_computer(devices, tmp_path, monkeypatch, rt_db):
    make_lesson(isolated_workspace(tmp_path, monkeypatch))
    computer, tablet, remote = devices
    lesson = computer.get("/api/v1/lessons").json()[0]
    assert tablet.get(URL).json() == {"here": False, "lesson": None}

    assert computer.put(URL, json={"client": "a", "lesson_id": lesson["id"], "seq": 1}).status_code == 204
    expected = {"here": False, "lesson": {"id": lesson["id"], "title": lesson["titolo"] or lesson["argomenti"]}}
    assert tablet.get(URL).json() == expected
    assert remote.get(URL).json() == expected
    assert computer.get(URL).json() == {"here": True, "lesson": None}

    # Un altro dispositivo non parla per il computer.
    assert tablet.put(URL, json={"client": "a", "lesson_id": None, "seq": 9}).status_code == 204
    assert tablet.get(URL).json() == expected
    computer.put(URL, json={"client": "a", "lesson_id": None, "seq": 2})
    assert tablet.get(URL).json()["lesson"] is None


def test_deleted_lesson_and_missing_login(devices, rt_db):
    computer, tablet, _ = devices
    computer.put(URL, json={"client": "a", "lesson_id": 999, "seq": 1})
    assert tablet.get(URL).json() == {"here": False, "lesson": None}
    del tablet.headers["Authorization"]
    assert tablet.get(URL).status_code == 401


def test_last_used_page_wins_and_repeating_changes_nothing(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(computer_lesson.time, "monotonic", lambda: clock[0])

    def report(client, lesson_id, **kwargs):
        clock[0] += 1
        computer_lesson.report(client, lesson_id, int(clock[0]), **kwargs)

    report("a", 1)
    report("b", 2)
    version = computer_lesson.version()
    report("a", 1)  # lo ripete dopo un ricollegamento
    assert (computer_lesson.current(), computer_lesson.version()) == (2, version)
    report("a", 1, active=True)
    assert (computer_lesson.current(), computer_lesson.version()) == (1, version + 1)
    report("a", None)  # torna all'elenco: conta la pagina usata per ultima
    assert computer_lesson.current() is None
    report("a", None, open=False)
    assert computer_lesson.current() == 2
    report("c", None)  # "b" può essere morta senza salutare
    assert computer_lesson.current() is None
    report("b", 2, active=True)
    clock[0] += computer_lesson.MAX_AGE + 1
    assert computer_lesson.current() is None


def test_late_report_of_a_closed_page_is_ignored():
    computer_lesson.report("a", 1, 1)
    computer_lesson.report("a", None, 3, open=False)
    computer_lesson.report("a", 1, 2)
    assert computer_lesson.current() is None
    computer_lesson.report("a", 1, 4)  # pagina ripresa dalla cronologia
    assert computer_lesson.current() == 1


def test_live_channel_announces_the_change(rt_db):
    async def collect():
        stream = app_sse_stream(10**12, keepalive=60, poll=0.01, lifetime=30)
        assert (await anext(stream)).startswith("retry:")
        computer_lesson.report("a", 7, 1)
        return await anext(stream)

    assert asyncio.run(asyncio.wait_for(collect(), timeout=5)) == "event: computer\ndata: {}\n\n"
