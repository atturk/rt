"""pythonw.exe su Windows: stdout/stderr None non devono far fallire i flush (lezioni ferme con
«'NoneType' object has no attribute 'flush'»)."""
import sys

from rt.core import bundle


def test_utf8_console_replaces_missing_streams_on_windows(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)
    bundle.utf8_console()
    assert sys.stdout is not None and sys.stderr is not None
    sys.stdout.write("ok")
    sys.stdout.flush()
    sys.stderr.flush()
