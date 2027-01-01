"""Il pacchetto toglie le parti superflue della libreria standard e conserva il bytecode."""
import importlib.util
import os
from pathlib import Path

import pytest

from scripts.build_app import _trim


@pytest.mark.parametrize('target', ['macos', 'windows'])
def test_trim_keeps_modules_and_bytecode(tmp_path, target):
    lib = tmp_path / 'python' / ('Lib' if target == 'windows' else 'lib/python3.12')
    module = lib / 'site-packages' / 'esempio' / '__init__.py'
    module.parent.mkdir(parents=True)
    module.write_text('VALUE = 1\n', encoding='utf-8')
    cache = Path(importlib.util.cache_from_source(str(module)))
    cache.parent.mkdir()
    cache.write_bytes(b'cache rigenerabile')
    orphan = cache.parent / 'solo_bytecode.cpython-312.pyc'
    orphan.write_bytes(b'modulo senza sorgente')
    other = cache.with_suffix('.bin')
    other.write_bytes(b'dati')
    empty_module = lib / 'json.py'
    empty_module.write_text('# sorgente\n', encoding='utf-8')
    empty_cache = Path(importlib.util.cache_from_source(str(empty_module)))
    empty_cache.parent.mkdir(exist_ok=True)
    empty_cache.write_bytes(b'cache')
    binary = module.parent / 'native.so'
    binary.write_bytes(b'binario necessario')
    for name in ('test', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip'):
        (lib / name).mkdir()
        (lib / name / 'file').write_bytes(b'superfluo')

    _trim(str(tmp_path), target)

    assert module.read_text(encoding='utf-8') == 'VALUE = 1\n'
    assert binary.read_bytes() == b'binario necessario'
    assert orphan.read_bytes() == b'modulo senza sorgente'
    assert other.read_bytes() == b'dati'
    # Avvio veloce anche da un'app in sola lettura.
    assert cache.read_bytes() == b'cache rigenerabile'
    assert empty_cache.read_bytes() == b'cache'
    assert all(not (lib / name).exists() for name in ('test', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip'))


def test_write_build_info(tmp_path):
    import json
    from scripts.build_app import write_build_info, read_version

    env_full = {
        "GITHUB_SHA": "1234567890abcdef",
        "GITHUB_RUN_NUMBER": "812",
    }
    info_full = write_build_info(str(tmp_path), "macos", env=env_full)
    assert info_full["version"] == read_version()
    assert info_full["target"] == "macos"
    assert info_full["commit"] == "1234567"
    assert info_full["run"] == "812"
    assert "built_at" in info_full

    saved_full = json.loads((tmp_path / "BUILD.json").read_text(encoding="utf-8"))
    assert saved_full == info_full

    # Solo campi disponibili: senza GITHUB_RUN_NUMBER
    payload_min = tmp_path / "min"
    payload_min.mkdir()
    env_min = {"GITHUB_SHA": "abcdef12345"}
    info_min = write_build_info(str(payload_min), "windows", env=env_min)
    assert info_min["target"] == "windows"
    assert info_min["commit"] == "abcdef1"
    assert "run" not in info_min


def test_launcher_disables_bytecode():
    from scripts.build_app import LAUNCHER_SOURCE
    source = Path(LAUNCHER_SOURCE).read_text(encoding="utf-8")
    assert 'setenv("PYTHONDONTWRITEBYTECODE", "1", 1)' in source
    assert '"desktop"' in source


def test_dmg_background_dimensions():
    from PIL import Image
    root = Path(__file__).resolve().parent.parent
    bg_1x = root / "packaging" / "dmg" / "background.png"
    bg_2x = root / "packaging" / "dmg" / "background@2x.png"

    assert bg_1x.is_file()
    assert bg_2x.is_file()

    with Image.open(bg_1x) as img1:
        assert img1.size == (660, 520)

    with Image.open(bg_2x) as img2:
        assert img2.size == (1320, 1040)


def test_build_macos_signs_macho_then_bundle_and_runs_dmgbuild(tmp_path, monkeypatch):
    import scripts.build_app as build_app

    work = tmp_path / "work"
    out = tmp_path / "dist"
    work.mkdir()
    out.mkdir()

    calls = []
    def fake_run(cmd, *args, **kwargs):
        calls.append(list(cmd))
        return type("CompletedProcess", (), {"returncode": 0, "stdout": "", "stderr": ""})()

    monkeypatch.setattr(build_app.subprocess, "run", fake_run)
    monkeypatch.setattr(build_app, "read_version", lambda: "4.3.2b2")

    def fake_build_payload(target, payload, archive, spa_dist):
        os.makedirs(payload, exist_ok=True)
        # un Mach-O binario (con magic Mach-O 64-bit)
        macho = Path(payload) / "native.dylib"
        macho.write_bytes(b"\xcf\xfa\xed\xfe" + b"\x00" * 20)
        # un file di testo non-Mach-O
        text = Path(payload) / "note.txt"
        text.write_text("ciao", encoding="utf-8")

    monkeypatch.setattr(build_app, "build_payload", fake_build_payload)
    monkeypatch.setattr(build_app, "compile_macos_launcher",
                        lambda output: Path(output).write_bytes(b"\xcf\xfa\xed\xfe" + b"\x00" * 20))
    checked = []
    monkeypatch.setattr(build_app, "check_macos_architectures", checked.append)

    dmg = build_app.build_macos(str(work), str(out), "fake.tar.gz", "fake_dist")
    assert dmg.endswith("RT-4.3.2b2-macos-arm64.dmg")

    assert checked == [str(work / "dmg" / "RT.app")]
    # Controlla sequenza chiamate codesign
    codesign_calls = [c for c in calls if c[0] == "codesign"]
    assert len(codesign_calls) == 3

    # 1. Firma del Mach-O interno
    assert codesign_calls[0] == ["codesign", "--force", "--sign", "-", "--timestamp=none", str(work / "dmg" / "RT.app" / "Contents" / "Resources" / "app" / "native.dylib")]
    # 2. Firma del bundle RT.app
    assert codesign_calls[1] == ["codesign", "--force", "--sign", "-", "--timestamp=none", str(work / "dmg" / "RT.app")]
    # 3. Verifica del bundle
    assert codesign_calls[2] == ["codesign", "--verify", "--strict", "--verbose=2", str(work / "dmg" / "RT.app")]

    # 4. dmgbuild
    dmgbuild_call = next(c for c in calls if "dmgbuild" in c)
    assert "-s" in dmgbuild_call
    assert f"app={work / 'dmg' / 'RT.app'}" in dmgbuild_call
    rw_dmg = str(work / "RT-rw.dmg")
    assert dmgbuild_call[-2:] == ["RT", rw_dmg]
    assert "format=UDRW" in dmgbuild_call
    # 5. file di servizio nascosti, poi compressione nel .dmg finale
    names = [c[0] for c in calls]
    assert names.index("hdiutil") > calls.index(dmgbuild_call)
    convert = next(c for c in calls if c[:2] == ["hdiutil", "convert"])
    assert convert[2:] == [rw_dmg, "-format", "ULMO", "-o", dmg]


def test_trim_macos_removes_tk_pip_and_headers_only(tmp_path):
    python = tmp_path / "python"
    site = "lib/python3.12/site-packages"
    gone = ["lib/libtcl9.0.dylib", "lib/libtcl9tk9.0.dylib", "lib/tk9.0/tk.tcl", "lib/itcl4.3.9/a", "lib/thread3.0.7/a",
            "lib/python3.12/lib-dynload/_tkinter.cpython-312-darwin.so", "bin/pip3", "include/Python.h",
            f"{site}/pip/__init__.py", f"{site}/pip-26.3.dist-info/METADATA", f"{site}/pymupdf/mupdf-devel/a.h"]
    kept = ["bin/python3.12", "lib/libpython3.12.dylib", "lib/python3.12/threading.py",
            "lib/python3.12/lib-dynload/_ssl.cpython-312-darwin.so",
            f"{site}/pymupdf/__init__.py", f"{site}/pipeline_x/__init__.py"]
    for name in gone + kept:
        path = python / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")

    _trim(str(tmp_path), "macos")

    assert [n for n in gone if (python / n).exists()] == []
    assert [n for n in kept if not (python / n).exists()] == []


def test_remove_onnx_engine_checks_remaining_dependencies(monkeypatch):
    import scripts.build_app as build_app
    calls = []
    monkeypatch.setattr(build_app.subprocess, "run", lambda cmd, **kw: calls.append((cmd, kw)))
    build_app._remove_onnx_engine("py")
    assert "onnxruntime" in calls[0][0] and "uninstall" in calls[0][0]
    assert calls[1] == (["py", "-m", "pip", "check"], {"check": True})


def _fake_app(tmp_path, main: bytes):
    macos = tmp_path / "RT.app" / "Contents" / "MacOS"
    macos.mkdir(parents=True)
    (macos / "RT").write_bytes(main)
    lib = tmp_path / "RT.app" / "Contents" / "Resources" / "app"
    lib.mkdir(parents=True)
    (lib / "uno.so").write_bytes(b"\xcf\xfa\xed\xfe" + b"\x00" * 20)
    return tmp_path / "RT.app"


def _fake_lipo(monkeypatch, archs_by_name):
    import scripts.build_app as build_app

    def fake_run(cmd, *args, **kwargs):
        archs = archs_by_name[os.path.basename(cmd[-1])]
        return type("CompletedProcess", (), {"returncode": 0, "stdout": archs + "\n", "stderr": ""})()
    monkeypatch.setattr(build_app.subprocess, "run", fake_run)


def test_check_architectures_rejects_script_launcher(tmp_path, monkeypatch):
    """Uno script come eseguibile principale fa chiedere Rosetta ai Mac Apple Silicon."""
    import scripts.build_app as build_app
    app = _fake_app(tmp_path, b"#!/bin/sh\nexec python3\n")
    _fake_lipo(monkeypatch, {"uno.so": "arm64"})
    with pytest.raises(SystemExit, match="Rosetta"):
        build_app.check_macos_architectures(str(app))


def test_check_architectures_rejects_intel_only_binary(tmp_path, monkeypatch):
    import scripts.build_app as build_app
    app = _fake_app(tmp_path, b"\xcf\xfa\xed\xfe" + b"\x00" * 20)
    _fake_lipo(monkeypatch, {"RT": "arm64", "uno.so": "x86_64"})
    with pytest.raises(SystemExit, match="uno.so"):
        build_app.check_macos_architectures(str(app))


def test_check_architectures_accepts_arm64_and_universal(tmp_path, monkeypatch):
    import scripts.build_app as build_app
    app = _fake_app(tmp_path, b"\xcf\xfa\xed\xfe" + b"\x00" * 20)
    _fake_lipo(monkeypatch, {"RT": "arm64", "uno.so": "x86_64 arm64"})
    build_app.check_macos_architectures(str(app))


def test_info_plist_contains_rt_types():
    """Info.plist generato contiene i tre tipi .rt, .rtdb, .rtcal con LSHandlerRank Owner."""
    import scripts.build_app as build_app

    plist = build_app.macos_info_plist("4.3.8")
    exported = {t["UTTypeIdentifier"]: t for t in plist.get("UTExportedTypeDeclarations", [])}

    assert "it.rt.lezioni" in exported
    assert exported["it.rt.lezioni"]["UTTypeConformsTo"] == ["public.zip-archive"]
    assert exported["it.rt.lezioni"]["UTTypeTagSpecification"]["public.filename-extension"] == ["rt"]

    assert "it.rt.collezione" in exported
    assert exported["it.rt.collezione"]["UTTypeConformsTo"] == ["public.zip-archive"]
    assert exported["it.rt.collezione"]["UTTypeTagSpecification"]["public.filename-extension"] == ["rtdb"]

    assert "it.rt.orario" in exported
    assert exported["it.rt.orario"]["UTTypeConformsTo"] == ["public.json"]
    assert exported["it.rt.orario"]["UTTypeTagSpecification"]["public.filename-extension"] == ["rtcal"]

    doc_types = plist.get("CFBundleDocumentTypes", [])
    doc_by_content = {}
    for dt in doc_types:
        for ct in dt.get("LSItemContentTypes", []):
            doc_by_content[ct] = dt

    assert doc_by_content["it.rt.lezioni"]["LSHandlerRank"] == "Owner"
    assert doc_by_content["it.rt.collezione"]["LSHandlerRank"] == "Owner"
    assert doc_by_content["it.rt.orario"]["LSHandlerRank"] == "Owner"

    # Il tipo «File supportati da RT» resta com'è
    supportati = next(dt for dt in doc_types if dt.get("CFBundleTypeName") == "File supportati da RT")
    assert supportati["LSHandlerRank"] == "Alternate"


def test_info_plist_contains_permission_usage_descriptions():
    import scripts.build_app as build_app
    plist = build_app.macos_info_plist("4.3.9")
    assert "Keynote" in plist["NSAppleEventsUsageDescription"]
    assert "Wi‑Fi" in plist["NSLocalNetworkUsageDescription"] or "Wi-Fi" in plist["NSLocalNetworkUsageDescription"]




def test_dmg_contains_unlock_help():
    root = Path(__file__).resolve().parent.parent
    help_file = root / "packaging" / "dmg" / "Se RT non si apre.txt"
    assert "xattr -dr com.apple.quarantine /Applications/RT.app" in help_file.read_text(encoding="utf-8")
    defines = {"app": "/tmp/RT.app", "dir": str(root / "packaging" / "dmg")}
    scope = {"defines": defines}
    exec((root / "packaging" / "dmg" / "settings.py").read_text(encoding="utf-8"), scope)
    assert str(help_file) in scope["files"]
    assert help_file.name in scope["icon_locations"]
