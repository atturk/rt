import pytest

from rt.llm.errors import NetworkFailure, SchemaFailure
from rt.pipeline import outline


class FlakyClient:
    def __init__(self, failures):
        self.failures = list(failures)
        self.calls = 0

    def call_structured(self, **request):
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        return "outline"


def test_outline_waits_and_retries_once_after_network_drop(monkeypatch):
    monkeypatch.setattr(outline, "OUTLINE_TRANSIENT_PAUSE_SECONDS", 0)
    client = FlakyClient([NetworkFailure("('Connection aborted.', RemoteDisconnected('closed'))")])
    assert outline._call_with_transient_pause(client, {}) == "outline"
    assert client.calls == 2


def test_outline_does_not_retry_non_transient_errors(monkeypatch):
    monkeypatch.setattr(outline, "OUTLINE_TRANSIENT_PAUSE_SECONDS", 0)
    client = FlakyClient([SchemaFailure("fuori schema")])
    with pytest.raises(SchemaFailure):
        outline._call_with_transient_pause(client, {})
    assert client.calls == 1


def test_network_failure_message_is_readable():
    from rt.services.worker import job_error_message
    text = job_error_message(NetworkFailure("('Connection aborted.', RemoteDisconnected('closed'))", model="openai/gpt-6-luna"))
    assert "RemoteDisconnected" not in text
    assert text.startswith("Rete: la connessione con il modello openai/gpt-6-luna si è interrotta")
