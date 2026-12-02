"""Test del controllo dipendenze DLL nella build Windows (scripts/build_app.py)."""
from types import SimpleNamespace

import pytest

from scripts import build_app


def _fake_pefile(imports_by_filename: dict[str, list[bytes]]):
    class FakePE:
        def __init__(self, path, fast_load=True):
            import os
            name = os.path.basename(path)
            self.DIRECTORY_ENTRY_IMPORT = [
                SimpleNamespace(dll=dll) for dll in imports_by_filename.get(name, [])
            ]

        def parse_data_directories(self, directories=None):
            return None

        def close(self):
            return None

    return SimpleNamespace(
        PE=FakePE,
        DIRECTORY_ENTRY={"IMAGE_DIRECTORY_ENTRY_IMPORT": 1},
    )


def test_check_windows_dll_dependencies_passes_when_bundled_or_system(tmp_path):
    payload = tmp_path / "app"
    py = payload / "python"
    site = py / "Lib" / "site-packages"
    site.mkdir(parents=True)
    (py / "msvcp140.dll").write_bytes(b"mz")
    (py / "vcruntime140.dll").write_bytes(b"mz")
    (site / "onnxruntime_pybind11_state.pyd").write_bytes(b"mz")

    fake = _fake_pefile({
        "onnxruntime_pybind11_state.pyd": [
            b"KERNEL32.dll",
            b"api-ms-win-crt-runtime-l1-1-0.dll",
            b"MSVCP140.dll",
            b"VCRUNTIME140.dll",
        ],
        "msvcp140.dll": [b"KERNEL32.dll", b"ucrtbase.dll"],
        "vcruntime140.dll": [b"KERNEL32.dll"],
    })
    build_app.check_windows_dll_dependencies(str(payload), system_dlls=set(build_app.WINDOWS_ALWAYS_PRESENT_DLLS), pe_module=fake)


def test_check_windows_dll_dependencies_fails_when_vc_runtime_or_other_dll_missing(tmp_path):
    payload = tmp_path / "app"
    py = payload / "python"
    site = py / "Lib" / "site-packages"
    site.mkdir(parents=True)
    (site / "_fitz.pyd").write_bytes(b"mz")

    fake = _fake_pefile({
        "_fitz.pyd": [b"KERNEL32.dll", b"MSVCP140_1.dll", b"custom_missing.dll"],
    })
    with pytest.raises(SystemExit) as exc:
        build_app.check_windows_dll_dependencies(str(payload), system_dlls=set(build_app.WINDOWS_ALWAYS_PRESENT_DLLS), pe_module=fake)

    msg = str(exc.value)
    assert "MSVCP140_1.dll" in msg
    assert "custom_missing.dll" in msg
    assert "_fitz.pyd" in msg
