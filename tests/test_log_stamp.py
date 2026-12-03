import io
import re
import sys

from rt.core import log_stamp
from rt.core.log_stamp import StampedStream, stamp_std_streams

STAMP = r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} "


def test_every_line_starts_with_date_and_time():
    out = io.StringIO()
    stream = StampedStream(out)
    print("▶ job 1", file=stream)
    stream.write("parte ")
    stream.write("della stessa riga\nseconda\nterza")
    stream.write(" fine\n")
    lines = out.getvalue().splitlines()
    assert len(lines) == 4
    assert all(re.match(STAMP, line) for line in lines)
    assert lines[1].endswith("parte della stessa riga")
    assert lines[3].endswith("terza fine")
    assert len(re.findall(STAMP, out.getvalue())) == 4


def test_terminal_stays_as_it_is(monkeypatch):
    class Tty(io.StringIO):
        def isatty(self):
            return True
    tty, log = Tty(), io.StringIO()
    monkeypatch.setattr(sys, "stdout", tty)
    monkeypatch.setattr(sys, "stderr", log)
    stamp_std_streams()
    stamp_std_streams()
    assert sys.stdout is tty
    assert isinstance(sys.stderr, StampedStream)
    assert not isinstance(sys.stderr._stream, StampedStream)


def test_stamp_format(monkeypatch):
    monkeypatch.setattr(log_stamp.time, "time", lambda: 0.25)
    assert re.fullmatch(STAMP, log_stamp.stamp())
    assert log_stamp.stamp().endswith(".250 ")


def test_rotate_logs(tmp_path):
    logs_dir = tmp_path / "logs"
    logs_dir.mkdir()

    big = logs_dir / "api.log"
    big.write_bytes(b"A" * 200)
    old_backup = logs_dir / "api.log.1"
    old_backup.write_bytes(b"OLD")

    small = logs_dir / "worker.log"
    small.write_bytes(b"B" * 50)

    other = logs_dir / "note.txt"
    other.write_bytes(b"C" * 500)

    rotated = log_stamp.rotate_logs(str(logs_dir), max_bytes=100, keep=1)
    assert rotated == ["api.log"]
    assert not big.exists()
    assert old_backup.read_bytes() == b"A" * 200
    assert small.read_bytes() == b"B" * 50
    assert other.read_bytes() == b"C" * 500


def test_rotate_logs_skips_permission_error(tmp_path, monkeypatch):
    logs_dir = tmp_path / "logs"
    logs_dir.mkdir()
    locked = logs_dir / "desktop.log"
    locked.write_bytes(b"X" * 200)

    real_replace = log_stamp.os.replace

    def fake_replace(src, dst):
        if str(src).endswith("desktop.log"):
            raise PermissionError("file in uso")
        return real_replace(src, dst)

    monkeypatch.setattr(log_stamp.os, "replace", fake_replace)
    assert log_stamp.rotate_logs(str(logs_dir), max_bytes=100, keep=1) == []
    assert locked.exists()
