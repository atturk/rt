"""Studio aperto su due dispositivi: tempo contato una volta, stati annunciati."""
import asyncio

import pytest

from rt.api.routers.jobs import app_sse_stream
from rt.services import study_changes, study_clock
from tests.test_study_sessions import _status, ready  # noqa: F401


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(study_clock, "_now", lambda: now[0])
    study_clock._spans.clear()
    yield now
    study_clock._spans.clear()


def test_the_same_time_counts_once(clock):
    total = 0.0
    for _ in range(4):
        clock[0] += 29
        total += study_clock.new_seconds("pc", 30)
        clock[0] += 1
        total += study_clock.new_seconds("tablet", 30)
    assert total == pytest.approx(121, abs=1)


def test_taking_turns_and_one_page_count_in_full(clock):
    assert study_clock.new_seconds("pc", 30) == 30
    assert study_clock.new_seconds("pc", 30) == 30  # la stessa pagina non si toglie niente
    clock[0] += 40
    assert study_clock.new_seconds("tablet", 30) == 30
    # Mandato adesso, ma finito 45 secondi fa: il computer lo aveva già contato.
    assert study_clock.new_seconds("telefono", 10, ago=45) == 0
    clock[0] += study_clock.KEEP
    study_clock.new_seconds("pc", 1)
    assert len(study_clock._spans) == 1


def test_three_devices_do_not_subtract_twice():
    study_clock.new_seconds("a", 20)
    study_clock.new_seconds("b", 20)
    assert study_clock.new_seconds("c", 30) == 10


def test_api_counts_once_and_announces(api_client, ready):  # noqa: F811
    _lid, units, base, _sent = ready
    for client in ("pc", "tablet"):
        assert api_client.post(f"{base}/time", json={"unit_id": units[0], "seconds": 60, "client": client}).status_code == 204
    assert api_client.get("/api/v1/study/times").json()["seconds"] == 60
    before = study_changes.version()
    _status(api_client, base, units[0], "appreso")
    assert study_changes.version() == before + 1
    api_client.put(f"{base}/session", json={"first": units[1], "last": units[1]})
    assert study_changes.version() == before + 2
    api_client.get(f"{base}/session")
    assert study_changes.version() == before + 2


def test_live_channel_announces_the_status(rt_db):
    async def collect():
        stream = app_sse_stream(10**12, keepalive=60, poll=0.01, lifetime=30)
        assert (await anext(stream)).startswith("retry:")
        study_changes.announce()
        return await anext(stream)

    assert asyncio.run(asyncio.wait_for(collect(), timeout=5)) == "event: study\ndata: {}\n\n"
