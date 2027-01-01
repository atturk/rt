"""Ripasso aperto, condiviso fra i dispositivi."""
import asyncio

import pytest

from rt.api.routers.jobs import app_sse_stream
from rt.services import shared_review

URL = "/api/v1/recall/review"


@pytest.fixture(autouse=True)
def fresh():
    shared_review._entries.clear()
    yield
    shared_review._entries.clear()


def put(client, page, base, review, scope="pagina"):
    response = client.put(URL, params={"scope": scope}, json={"client": page, "base": base, "review": review})
    assert response.status_code == 200, response.text
    return response.json()


def test_another_device_resumes_and_an_old_page_does_not_overwrite(api_client):
    assert api_client.get(URL, params={"scope": "pagina"}).json()["review"] is None
    first = put(api_client, "pc", 0, {"passo": 1})
    second = put(api_client, "pc", 0, {"passo": 2})  # la stessa pagina non si blocca da sola
    assert second["rev"] > first["rev"]
    saved = api_client.get(URL, params={"scope": "pagina"}).json()
    assert (saved["review"], saved["client"]) == ({"passo": 2}, "pc")
    assert api_client.get(URL, params={"scope": "1:1.1"}).json()["review"] is None

    late = put(api_client, "tablet", first["rev"], {"passo": 1})
    assert (late["accepted"], late["review"], late["rev"]) == (False, {"passo": 2}, second["rev"])
    assert put(api_client, "tablet", second["rev"], {"passo": 3})["accepted"]
    assert not put(api_client, "pc", second["rev"], None)["accepted"]
    assert put(api_client, "tablet", 0, None)["accepted"]
    assert put(api_client, "pc", second["rev"], {"passo": 4})["accepted"]  # chiuso altrove, qui continua


def test_old_reviews_and_extra_scopes_are_dropped(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(shared_review.time, "monotonic", lambda: clock[0])
    for number in range(shared_review.MAX_SCOPES + 1):
        shared_review.save(str(number), "pc", 0, {})
    assert shared_review.read("0")["review"] is None
    assert shared_review.read("1")["review"] == {}
    clock[0] += shared_review.MAX_AGE + 1
    assert shared_review.read("1")["review"] is None


def test_requires_login(api_client):
    del api_client.headers["Authorization"]
    assert api_client.get(URL, params={"scope": "pagina"}).status_code == 401


def test_live_channel_announces_the_step(rt_db):
    async def collect():
        stream = app_sse_stream(10**12, keepalive=60, poll=0.01, lifetime=30)
        assert (await anext(stream)).startswith("retry:")
        shared_review.save("pagina", "pc", 0, {})
        return await anext(stream)

    assert asyncio.run(asyncio.wait_for(collect(), timeout=5)) == "event: review\ndata: {}\n\n"
