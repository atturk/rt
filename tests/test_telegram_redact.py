"""Il token del bot non deve mai finire nei messaggi di errore."""
import pytest
import requests

from rt.telegram import client


def test_network_error_hides_token(monkeypatch):
    def boom(url, **kw):
        raise requests.ConnectionError(f"Max retries exceeded with url: {url}")
    monkeypatch.setattr(client.requests, "post", boom)
    url = "https://api.telegram.org/bot123456:SEGRETO-finto/sendMessage"
    with pytest.raises(client.TelegramAPIError) as exc:
        client._execute_request("sendMessage", url, {})
    assert "SEGRETO" not in str(exc.value)
    assert "/bot[token]/" in str(exc.value)
    assert exc.value.__cause__ is None
