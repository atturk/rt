"""Su Windows i programmi lanciati da RT (pythonw) non devono aprire finestre di console."""
import subprocess

from rt.core import win_console


def test_console_flags_adds_no_window_and_keeps_new_console():
    assert win_console.console_flags(0) == win_console.CREATE_NO_WINDOW
    assert win_console.console_flags(0x8 | 0x200) == 0x8 | 0x200 | win_console.CREATE_NO_WINDOW
    assert win_console.console_flags(win_console.CREATE_NEW_CONSOLE) == win_console.CREATE_NEW_CONSOLE


def test_hide_child_consoles_only_on_windows_without_console(monkeypatch):
    monkeypatch.setattr(subprocess.Popen, "__init__", subprocess.Popen.__init__)
    original = subprocess.Popen.__init__
    assert win_console.hide_child_consoles("darwin", has_console=lambda: False) is False
    assert win_console.hide_child_consoles("win32", has_console=lambda: True) is False
    assert subprocess.Popen.__init__ is original


def test_hide_child_consoles_adds_flag_to_every_popen(monkeypatch):
    seen = []

    def fake_init(self, *args, **kwargs):
        seen.append(kwargs.get("creationflags"))
    monkeypatch.setattr(subprocess.Popen, "__init__", fake_init)
    assert win_console.hide_child_consoles("win32", has_console=lambda: False) is True
    assert win_console.hide_child_consoles("win32", has_console=lambda: False) is True  # una volta sola
    subprocess.Popen.__init__(object(), ["ffmpeg", "-i", "x"])
    subprocess.Popen.__init__(object(), ["soffice"], creationflags=0x8)
    subprocess.Popen.__init__(object(), ["cmd"], creationflags=win_console.CREATE_NEW_CONSOLE)
    assert seen == [win_console.CREATE_NO_WINDOW, 0x8 | win_console.CREATE_NO_WINDOW,
                    win_console.CREATE_NEW_CONSOLE]
