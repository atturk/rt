"""Su Windows i programmi lanciati da RT (pythonw) non devono aprire finestre di console."""
import ast
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

from rt.core import win_console


def test_console_flags_adds_no_window_and_keeps_new_console():
    assert win_console.console_flags(0) == win_console.CREATE_NO_WINDOW
    assert win_console.console_flags(0x8 | 0x200) == 0x8 | 0x200 | win_console.CREATE_NO_WINDOW
    assert win_console.console_flags(win_console.CREATE_NEW_CONSOLE) == win_console.CREATE_NEW_CONSOLE


def test_win_subprocess_kwargs_per_platform(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    assert win_console.win_subprocess_kwargs() == {
        "creationflags": win_console.CREATE_NO_WINDOW,
        "stdin": subprocess.DEVNULL,
    }
    assert win_console.win_subprocess_kwargs(include_stdin=False) == {
        "creationflags": win_console.CREATE_NO_WINDOW,
    }
    monkeypatch.setattr(sys, "platform", "darwin")
    assert win_console.win_subprocess_kwargs() == {"stdin": subprocess.DEVNULL}
    assert win_console.win_subprocess_kwargs(include_stdin=False) == {}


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


def test_windows_subprocess_calls_pass_create_no_window_and_devnull(monkeypatch, tmp_path):
    from rt.core import app_update, components, lan, materials, media_tools, tailscale
    from rt.services import audio_service

    monkeypatch.setattr(sys, "platform", "win32")
    seen_runs = []

    def fake_run(cmd, **kwargs):
        seen_runs.append((cmd, kwargs))
        out = "12.5\n" if kwargs.get("text") else b""
        return SimpleNamespace(returncode=0, stdout=out, stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setattr("shutil.which", lambda name: f"C:/tools/{name}.exe")

    # 1. media_tools (ffprobe)
    assert media_tools.audio_duration(str(tmp_path / "a.m4a")) == 12.5
    # 2. audio_service (ffmpeg)
    audio_service.compute_waveform(str(tmp_path / "a.m4a"))
    # 3. lan (route)
    lan._run("route", "print")
    # 4. tailscale
    tailscale._run_json("tailscale.exe", "status")
    # 5. app_update._detached
    assert app_update._detached()["creationflags"] & win_console.CREATE_NO_WINDOW

    for cmd, kw in seen_runs:
        assert kw.get("creationflags") == win_console.CREATE_NO_WINDOW, cmd
        assert kw.get("stdin") == subprocess.DEVNULL, cmd

    # 6. materials._quicklook_slides e flags soffice
    pptx = tmp_path / "slides.pptx"
    pptx.write_bytes(b"fake")
    monkeypatch.setattr(materials, "_has_powerpoint", lambda: False)
    monkeypatch.setattr(materials, "_component_soffice", lambda: None)
    monkeypatch.setattr(materials, "_soffice", lambda: r"C:\Program Files\LibreOffice\program\soffice.exe")
    seen_runs.clear()
    with materials._quicklook_slides(str(pptx), 1):
        pass
    assert len(seen_runs) == 1
    cmd, kw = seen_runs[0]
    assert "--headless" in cmd and "--norestore" in cmd and "--nologo" in cmd
    assert kw.get("creationflags") == win_console.CREATE_NO_WINDOW
    assert kw.get("stdin") == subprocess.DEVNULL

    comp_cmd = components._libreoffice_platform_spec()
    assert comp_cmd is not None


def test_all_rt_win32_subprocesses_use_no_console_helper_or_flag():
    """Controllo statico sui moduli rt/ (esclusi i file gestiti dall'altro piano): ogni
    subprocess.run/Popen raggiungibile su Windows usa win_subprocess_kwargs / CREATE_NO_WINDOW / _detached."""
    root = Path(__file__).resolve().parent.parent / "rt"
    excluded = {
        Path("window.py"),
        Path("desktop.py"),
        Path("tray_windows.py"),
    }
    # Moduli o funzioni solo macOS/Linux (mai eseguiti su Windows)
    unix_only_files = {
        Path("menubar.py"),
        Path("window_signals.py"),
        Path("services/service_manager.py"),
        Path("core/app_switch.py"),
        Path("core/config.py"),
        Path("services/folder_picker.py"),
    }
    unix_only_funcs = {
        "_extract_libreoffice_macos",
        "_verify_libreoffice_signature_macos",
        "copy_app_from_dmg",
        "install_macos",
        "_reveal_mac",
        "_mac_get",
        "_mac_set",
    }

    missing = []
    for path in sorted(root.rglob("*.py")):
        rel = path.relative_to(root)
        if rel in excluded or rel in unix_only_files:
            continue
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source)
        # Mappa nodo -> funzione contenitrice
        parents = {}
        for parent in ast.walk(tree):
            for child in ast.iter_child_nodes(parent):
                parents[child] = parent

        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            if not (isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name)
                    and func.value.id == "subprocess" and func.attr in ("run", "Popen")):
                continue
            # Esclude le chiamate dentro funzioni unix-only
            cur = node
            in_unix_only = False
            while cur in parents:
                cur = parents[cur]
                if isinstance(cur, ast.FunctionDef) and cur.name in unix_only_funcs:
                    in_unix_only = True
                    break
            if in_unix_only:
                continue
            # Esclude i rami espliciti non-win32 (es. xdg-open)
            call_src = ast.get_source_segment(source, node) or ""
            if any(cmd in call_src for cmd in ('"xdg-open"', '"open"', '"hdiutil"', '"ditto"')):
                continue
            has_kw = any(
                (kw.arg == "creationflags") or
                (kw.arg is None and isinstance(kw.value, ast.Call)
                 and getattr(kw.value.func, "id", None) in ("win_subprocess_kwargs", "_detached")) or
                (kw.arg is None and isinstance(kw.value, ast.Name) and kw.value.id in ("kwargs", "run_kwargs"))
                for kw in node.keywords
            )
            if not has_kw:
                missing.append(f"{rel}:{node.lineno}")
    assert missing == [], f"Chiamate subprocess senza protezione console su Windows: {missing}"
