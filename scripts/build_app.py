#!/usr/bin/env python3
"""
scripts/build_app.py
Costruisce l'app installabile di RT con dentro tutto quello che serve (niente Homebrew,
Python o Node sul computer dell'utente):

    macOS    dist/RT-<versione>-macos-arm64.dmg        (RT.app da trascinare in Applicazioni)
    Windows  dist/RT-<versione>-windows-x64-setup.exe  (installazione per l'utente, senza admin)

Contenuto: un Python autonomo (python-build-standalone), le dipendenze di requirements.txt,
il codice di RT, la web app già compilata (frontend/dist, da costruire prima con
'npm run build') e il file BUNDLE che segnala l'app (vedi rt/core/bundle.py).

Gira sul sistema di destinazione (macOS per il .dmg, Windows per il setup): le dipendenze
binarie vanno installate per quella piattaforma. Su Windows serve Inno Setup (iscc), che i
runner di GitHub hanno già.

    python scripts/build_app.py [--out dist] [--python 3.12]
"""
import argparse
import glob
import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PBS_API = "https://api.github.com/repos/astral-sh/python-build-standalone/releases/{release}"
TRIPLES = {"macos": "aarch64-apple-darwin", "windows": "x86_64-pc-windows-msvc"}
ASSET_NAMES = {"macos": "RT-{version}-macos-arm64.dmg", "windows": "RT-{version}-windows-x64-setup.exe"}
CODE = ("rt", "bin", "config.example", "VERSION", "CHANGELOG.md", "requirements.txt", "constraints.txt", os.path.join("docs", "guida"))
BUNDLE_ID = "com.atturk.rt"


def say(message: str) -> None:
    print(message, flush=True)


def _request(url: str, accept: str = "application/octet-stream"):
    headers = {"User-Agent": "rt-build-app", "Accept": accept}
    token = os.environ.get("GITHUB_TOKEN")
    if token and urllib.parse.urlsplit(url).hostname == "api.github.com":
        headers["Authorization"] = f"Bearer {token}"
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=120)


def find_python(target: str, minor: str, release: str) -> dict:
    """L'archivio install_only di python-build-standalone per il sistema e la versione."""
    with _request(PBS_API.format(release="latest" if release == "latest" else f"tags/{release}"),
                  "application/vnd.github+json") as resp:
        data = json.load(resp)
    pattern = re.compile(rf"^cpython-{re.escape(minor)}\.(\d+)\+\d+-{TRIPLES[target]}-install_only\.tar\.gz$")
    matches = [(int(m.group(1)), a) for a in data["assets"] if (m := pattern.match(a["name"]))]
    if not matches:
        raise SystemExit(f"Nessun Python {minor} per {TRIPLES[target]} nella release {data.get('tag_name')}.")
    asset = max(matches, key=lambda item: item[0])[1]
    sums = next((a for a in data["assets"] if a["name"] == "SHA256SUMS"), None)
    return {"asset": asset, "sums": sums, "release": data.get("tag_name")}


def download_python(found: dict, cache: str) -> str:
    asset = found["asset"]
    os.makedirs(cache, exist_ok=True)
    path = os.path.join(cache, asset["name"])
    if not os.path.isfile(path):
        say(f"⬇️  {asset['name']} ({found['release']})")
        with _request(asset["browser_download_url"]) as resp, open(path + ".part", "wb") as out:
            shutil.copyfileobj(resp, out, 1 << 20)
        os.replace(path + ".part", path)
    if found["sums"]:
        with _request(found["sums"]["browser_download_url"]) as resp:
            sums = resp.read().decode()
        expected = next((line.split()[0] for line in sums.splitlines()
                         if line.split()[-1:] == [asset["name"]]), None)
        digest = hashlib.sha256(open(path, "rb").read()).hexdigest()
        if expected and digest != expected:
            os.remove(path)
            raise SystemExit(f"sha256 di {asset['name']} non corrisponde.")
    return path


def python_exe(payload: str, target: str) -> str:
    if target == "windows":
        return os.path.join(payload, "python", "python.exe")
    return os.path.join(payload, "python", "bin", "python3")


# Librerie Visual C++ (ridistribuibili) che onnxruntime e pymupdf caricano: un Windows appena installato non le ha,
# e python-build-standalone porta solo vcruntime140*.dll. Copiate accanto a python.exe.
VC_RUNTIME_DLLS = ("msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll", "vcruntime140.dll", "vcruntime140_1.dll")


def _bundle_vc_runtime(payload: str) -> None:
    system32 = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32")
    dest = os.path.join(payload, "python")
    for name in VC_RUNTIME_DLLS:
        if os.path.isfile(os.path.join(dest, name)):
            continue
        source = os.path.join(system32, name)
        if not os.path.isfile(source):
            raise SystemExit(f"Manca {name} in {system32}: serve per onnxruntime sui Windows senza VC++.")
        shutil.copy2(source, dest)


# DLL di sistema sempre presenti su Windows 10/11 pulito (KnownDLLs e libreria Win32/UCRT base).
# Non include msvcp140*.dll o vcruntime140*.dll: quelle vanno incluse nel pacchetto.
WINDOWS_ALWAYS_PRESENT_DLLS = frozenset({
    "advapi32.dll", "avrt.dll", "bcrypt.dll", "bcryptprimitives.dll", "mscoree.dll", "cabinet.dll", "cfgmgr32.dll", "clbcatq.dll",
    "comctl32.dll", "comdlg32.dll", "credui.dll", "crtdll.dll", "crypt32.dll", "cryptui.dll",
    "d2d1.dll", "d3d11.dll", "d3d12.dll", "dbghelp.dll", "dnsapi.dll", "dwmapi.dll",
    "dwrite.dll", "dxgi.dll", "faultrep.dll", "gdi32.dll", "gdiplus.dll", "hid.dll",
    "iertutil.dll", "imagehlp.dll", "imm32.dll", "iphlpapi.dll", "kernel32.dll",
    "kernelbase.dll", "lpk.dll", "mf.dll", "mfplat.dll", "mfreadwrite.dll", "mmdevapi.dll",
    "mpr.dll", "msctf.dll", "msi.dll", "msimg32.dll", "msvcrt.dll", "ncrypt.dll",
    "netapi32.dll", "normaliz.dll", "ntdll.dll", "ole32.dll", "oleacc.dll", "oleaut32.dll",
    "oledlg.dll", "pdh.dll", "powrprof.dll", "profapi.dll", "propsys.dll", "psapi.dll",
    "rpcrt4.dll", "sechost.dll", "secur32.dll", "setupapi.dll", "shcore.dll", "shell32.dll",
    "shlwapi.dll", "sspicli.dll", "ucrtbase.dll", "uiautomationcore.dll", "urlmon.dll",
    "user32.dll", "userenv.dll", "usp10.dll", "uxtheme.dll", "version.dll", "wer.dll",
    "wevtapi.dll", "windowscodecs.dll", "winhttp.dll", "wininet.dll", "winmm.dll",
    "winspool.drv", "wldap32.dll", "ws2_32.dll", "wsock32.dll", "wtsapi32.dll",
})


def _windows_known_dlls() -> set[str]:
    known = set(WINDOWS_ALWAYS_PRESENT_DLLS)
    if sys.platform != "win32":
        return known
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\KnownDLLs") as key:
            idx = 0
            while True:
                try:
                    _name, val, _kind = winreg.EnumValue(key, idx)
                    if isinstance(val, str) and val.lower().endswith((".dll", ".drv")):
                        known.add(val.lower())
                    idx += 1
                except OSError:
                    break
    except OSError:
        pass
    return known


def _is_always_present_windows_dll(name: str, system_dlls: set[str]) -> bool:
    low = name.lower()
    return low in system_dlls or low.startswith(("api-ms-win-", "ext-ms-win-"))


def _pe_imported_dlls(pe_module, path: str) -> list[str]:
    pe = pe_module.PE(path, fast_load=True)
    try:
        pe.parse_data_directories(directories=[pe_module.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"]])
        imports = getattr(pe, "DIRECTORY_ENTRY_IMPORT", None) or []
        out: list[str] = []
        for entry in imports:
            raw = getattr(entry, "dll", None)
            if not raw:
                continue
            out.append(raw.decode("ascii", errors="replace") if isinstance(raw, (bytes, bytearray)) else str(raw))
        return out
    finally:
        pe.close()


def check_windows_dll_dependencies(payload: str, *, system_dlls: set[str] | None = None, pe_module=None) -> None:
    """Verifica che tutti i .pyd e .dll nel payload abbiano le DLL importate nel pacchetto o di sistema."""
    if pe_module is None:
        try:
            import pefile as pe_module  # type: ignore[no-redef]
        except ImportError as exc:
            raise SystemExit("Modulo 'pefile' mancante: installalo in build per verificare le DLL Windows.") from exc

    allowed = system_dlls if system_dlls is not None else _windows_known_dlls()
    bundled_dlls: set[str] = set()
    pe_files: list[str] = []
    for root, _dirs, files in os.walk(payload):
        for name in files:
            low = name.lower()
            full = os.path.join(root, name)
            if low.endswith(".dll"):
                bundled_dlls.add(low)
                pe_files.append(full)
            elif low.endswith(".pyd"):
                pe_files.append(full)

    missing: list[tuple[str, str]] = []
    for pe_path in sorted(pe_files):
        rel = os.path.relpath(pe_path, payload)
        for dll_name in _pe_imported_dlls(pe_module, pe_path):
            low = dll_name.lower()
            if low not in bundled_dlls and not _is_always_present_windows_dll(low, allowed):
                missing.append((rel, dll_name))

    if missing:
        lines = "\n  ".join(f"{src} -> {dll}" for src, dll in missing)
        raise SystemExit(f"Dipendenze DLL mancanti nel pacchetto Windows:\n  {lines}")


def build_payload(target: str, payload: str, archive: str, spa_dist: str) -> str:
    """La cartella dell'app: python/, codice di RT, web app e marcatore BUNDLE."""
    shutil.rmtree(payload, ignore_errors=True)
    os.makedirs(payload)
    with tarfile.open(archive, "r:gz") as tar:
        tar.extractall(payload, filter="tar")
    python = python_exe(payload, target)
    say("📦 Dipendenze Python...")
    subprocess.run([python, "-m", "pip", "install", "--no-warn-script-location", "--disable-pip-version-check",
                    "-q", "-r", os.path.join(ROOT, "requirements.txt")], check=True, cwd=ROOT)
    subprocess.run([python, "-m", "pip", "install", "--no-warn-script-location", "--disable-pip-version-check",
                    "-q", "-r", os.path.join(ROOT, "packaging", "requirements-app.txt")], check=True, cwd=ROOT)
    subprocess.run([python, "-m", "pip", "check"], check=True)
    if target == "windows" and not os.path.isfile(os.path.join(payload, "python", "pythonw.exe")):
        raise SystemExit("Il Python dell'app non contiene pythonw.exe.")
    if target == "macos":
        _remove_onnx_engine(python)
        _prepare_macos_dependencies(payload)
    subprocess.run([python, "-c", "import webview"], check=True)
    if target == "windows":
        _bundle_vc_runtime(payload)
        subprocess.run([python, "-c", "import pystray._win32, PIL.Image"], check=True)
        subprocess.run([python, "-c", "import onnx_asr, onnxruntime, fitz"], check=True)
    ignore = shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store")
    for name in CODE:
        source = os.path.join(ROOT, name)
        if os.path.isdir(source):
            shutil.copytree(source, os.path.join(payload, name), ignore=ignore)
        else:
            shutil.copy2(source, payload)
    spa = os.path.join(payload, "rt", "spa")
    shutil.rmtree(spa, ignore_errors=True)
    if not os.path.isfile(os.path.join(spa_dist, "index.html")):
        raise SystemExit(f"Web app non compilata in {spa_dist}: esegui 'npm run build' in frontend/.")
    shutil.copytree(spa_dist, spa)
    version = read_version()
    with open(os.path.join(spa, "VERSION"), "w", encoding="utf-8") as f:
        f.write(version + "\n")
    with open(os.path.join(payload, "BUNDLE"), "w", encoding="utf-8") as f:
        f.write(target + "\n")
    write_build_info(payload, target)
    _trim(payload, target)
    if target == "windows":
        check_windows_dll_dependencies(payload)
    # prova: il Python dell'app importa RT e risponde alla versione
    subprocess.run([python, os.path.join(payload, "bin", "rt"), "desktop", "--help"], check=True,
                   stdout=subprocess.DEVNULL, env={**os.environ, "RT_UPDATE_OFFLINE": "1", "PYTHONDONTWRITEBYTECODE": "1"})
    return python


def write_build_info(payload: str, target: str, env: dict | None = None) -> dict:
    """Scrive BUILD.json nel payload dell'app con i soli dati reali di build disponibili."""
    from datetime import datetime, timezone
    environ = os.environ if env is None else env
    info: dict[str, str] = {"version": read_version(), "target": target}
    commit = (environ.get("GITHUB_SHA") or "")[:7]
    if not commit:
        try:
            res = subprocess.run(["git", "rev-parse", "--short", "HEAD"],
                                 capture_output=True, text=True, cwd=ROOT)
            if res.returncode == 0 and res.stdout.strip():
                commit = res.stdout.strip()
        except Exception:
            pass
    if commit:
        info["commit"] = commit
    info["built_at"] = datetime.now(timezone.utc).isoformat()
    run = environ.get("GITHUB_RUN_NUMBER")
    if run:
        info["run"] = str(run)
    path = os.path.join(payload, "BUILD.json")
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(info, f, indent=2, ensure_ascii=False)
        f.write("\n")
    return info


# Il motore ONNX e quello che porta solo lui. L'app Mac è solo Apple Silicon e lì RT trascrive sempre
# con macparakeet (rt.core.config.effective_engine): nel .dmg sarebbero circa 32 MB mai usati.
ONNX_PACKAGES = ("onnx-asr", "onnxruntime", "numpy", "flatbuffers", "protobuf",
                 "huggingface_hub", "hf-xet", "fsspec", "filelock", "tqdm")


def _remove_onnx_engine(python: str) -> None:
    subprocess.run([python, "-m", "pip", "uninstall", "-y", "-q", "--disable-pip-version-check", *ONNX_PACKAGES], check=True)
    # Se un aggiornamento fa usare uno di questi pacchetti a un'altra dipendenza, la build si ferma qui.
    subprocess.run([python, "-m", "pip", "check"], check=True)


def _prepare_macos_dependencies(payload: str) -> None:
    """L'app è solo arm64: toglie test, simboli e copie Intel dalle dipendenze native."""
    for directory, folders, files in os.walk(os.path.join(payload, "python", "lib")):
        for name in list(folders):
            # Le wheel di pyobjc-core includono i test compilati e i simboli di debug.
            if name == "PyObjCTest" or name.endswith(".dSYM"):
                shutil.rmtree(os.path.join(directory, name))
                folders.remove(name)
        for name in files:
            if not name.endswith((".so", ".dylib")):
                continue
            path = os.path.join(directory, name)
            archs = subprocess.run(["lipo", "-archs", path], check=True, capture_output=True, text=True).stdout.split()
            if "arm64" in archs and len(archs) > 1:
                temporary = path + ".arm64"
                subprocess.run(["lipo", path, "-thin", "arm64", "-output", temporary], check=True)
                os.chmod(temporary, os.stat(path).st_mode)
                os.replace(temporary, path)


def _trim(payload: str, target: str) -> None:
    """Toglie quello che all'app non serve: test e IDE; sul Mac anche Tcl/Tk, pip e file per compilare estensioni."""
    python = os.path.join(payload, "python")
    lib = os.path.join(payload, "python", "Lib") if target == "windows" else None
    if lib is None:
        base = os.path.join(payload, "python", "lib")
        lib = next((os.path.join(base, d) for d in os.listdir(base) if d.startswith("python3")), base)
    for name in ("test", "idlelib", "tkinter", "turtledemo", "ensurepip"):
        shutil.rmtree(os.path.join(lib, name), ignore_errors=True)
    if target == "macos":
        unused = [
            "include", "lib/pkgconfig",  # per compilare estensioni C
            "lib/libtcl*", "lib/libtk*", "lib/tcl*", "lib/tk*", "lib/itcl*", "lib/thread*",  # solo per tkinter
            "lib/python3*/lib-dynload/_tkinter*",
            "bin/pip*", "lib/python3*/site-packages/pip", "lib/python3*/site-packages/pip-*.dist-info",  # l'app si aggiorna intera
            "lib/python3*/site-packages/pymupdf/mupdf-devel",
        ]
        for path in [p for pattern in unused for p in glob.glob(os.path.join(python, *pattern.split("/")))]:
            if os.path.isdir(path) and not os.path.islink(path):
                shutil.rmtree(path)
            else:
                os.remove(path)
    # Il bytecode compilato resta: senza, ogni processo dell'app ricompila all'avvio.


def read_version() -> str:
    with open(os.path.join(ROOT, "VERSION"), encoding="utf-8") as f:
        return f.read().strip()


# ------------------------------------------------------------------ macOS

# Eseguibile principale di RT.app: un binario arm64 vero, non uno script (vedi il sorgente).
LAUNCHER_SOURCE = os.path.join(ROOT, "packaging", "macos", "launcher.c")


def compile_macos_launcher(output: str) -> None:
    """Compila Contents/MacOS/RT per arm64: con uno script macOS chiederebbe Rosetta."""
    subprocess.run(["clang", "-arch", "arm64", "-mmacosx-version-min=14.0", "-O2", "-Wall", "-Werror",
                    "-o", output, LAUNCHER_SOURCE], check=True)
    os.chmod(output, 0o755)


def check_macos_architectures(app: str) -> None:
    """Ferma la build se in RT.app c'è un binario che non gira nativo su Apple Silicon."""
    main = os.path.join(app, "Contents", "MacOS", "RT")
    if not _is_macho(main):
        raise SystemExit("Contents/MacOS/RT non è un binario Mach-O: macOS chiederebbe Rosetta.")
    intel_only = []
    for root, _dirs, files in os.walk(app):
        for name in files:
            path = os.path.join(root, name)
            if not _is_macho(path):
                continue
            archs = subprocess.run(["lipo", "-archs", path], check=True, capture_output=True,
                                   text=True).stdout.split()
            if "arm64" not in archs:
                intel_only.append(f"{os.path.relpath(path, app)} ({' '.join(archs)})")
    if intel_only:
        raise SystemExit("Binari senza arm64 in RT.app (chiederebbero Rosetta):\n  " + "\n  ".join(intel_only))


MACHO_MAGICS = {
    b"\xfe\xed\xfa\xce",
    b"\xce\xfa\xed\xfe",
    b"\xfe\xed\xfa\xcf",
    b"\xcf\xfa\xed\xfe",
    b"\xca\xfe\xba\xbe",
    b"\xbe\xba\xfe\xca",
    b"\xca\xfe\xba\xbf",
    b"\xbf\xba\xfe\xca",
}


def _is_macho(path: str) -> bool:
    if os.path.islink(path) or not os.path.isfile(path):
        return False
    try:
        with open(path, "rb") as f:
            return f.read(4) in MACHO_MAGICS
    except OSError:
        return False


def sign_macos_app(app: str) -> None:
    say("✍️  Firma ad-hoc dei binari Mach-O interni...")
    payload = os.path.join(app, "Contents", "Resources", "app")
    macho_files = []
    for root, _dirs, files in os.walk(payload):
        for name in files:
            path = os.path.join(root, name)
            if _is_macho(path):
                macho_files.append(path)

    for path in sorted(macho_files):
        subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", path], check=True)

    say("✍️  Firma ad-hoc del bundle RT.app...")
    subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", app], check=True)

    say("🔍 Verifica firma di RT.app...")
    subprocess.run(["codesign", "--verify", "--strict", "--verbose=2", app], check=True)


def macos_info_plist(version: str) -> dict:
    short = re.match(r"^\d+(\.\d+){0,2}", version).group(0)
    return {
        "CFBundleName": "RT", "CFBundleDisplayName": "RT", "CFBundleIdentifier": BUNDLE_ID,
        "CFBundleExecutable": "RT", "CFBundleIconFile": "rt", "CFBundlePackageType": "APPL",
        "CFBundleShortVersionString": short, "CFBundleVersion": version,
        "LSMinimumSystemVersion": "14.0", "NSHighResolutionCapable": True,
        "LSApplicationCategoryType": "public.app-category.education",
        "NSMicrophoneUsageDescription": "RT usa il microfono per registrare note vocali.",
        "NSAppleEventsUsageDescription": "RT usa Keynote per convertire le presentazioni in PDF quando LibreOffice non è installato.",
        "NSLocalNetworkUsageDescription": "RT permette di aprire le lezioni dagli altri dispositivi sulla stessa rete Wi‑Fi.",
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        "UTExportedTypeDeclarations": [
            {
                "UTTypeIdentifier": "it.rt.lezioni",
                "UTTypeDescription": "Lezione RT",
                "UTTypeConformsTo": ["public.zip-archive"],
                "UTTypeTagSpecification": {
                    "public.filename-extension": ["rt"],
                },
                "UTTypeIconFile": "rt-lezioni",
            },
            {
                "UTTypeIdentifier": "it.rt.collezione",
                "UTTypeDescription": "Collezione RT",
                "UTTypeConformsTo": ["public.zip-archive"],
                "UTTypeTagSpecification": {
                    "public.filename-extension": ["rtdb"],
                },
                "UTTypeIconFile": "rt-collezione",
            },
            {
                "UTTypeIdentifier": "it.rt.orario",
                "UTTypeDescription": "Orario RT",
                "UTTypeConformsTo": ["public.json"],
                "UTTypeTagSpecification": {
                    "public.filename-extension": ["rtcal"],
                },
                "UTTypeIconFile": "rt-orario",
            },
        ],
        "CFBundleDocumentTypes": [
            {
                "CFBundleTypeName": "Lezione RT",
                "CFBundleTypeRole": "Editor",
                "LSHandlerRank": "Owner",
                "CFBundleTypeIconFile": "rt-lezioni",
                "LSItemContentTypes": ["it.rt.lezioni"],
            },
            {
                "CFBundleTypeName": "Collezione RT",
                "CFBundleTypeRole": "Editor",
                "LSHandlerRank": "Owner",
                "CFBundleTypeIconFile": "rt-collezione",
                "LSItemContentTypes": ["it.rt.collezione"],
            },
            {
                "CFBundleTypeName": "Orario RT",
                "CFBundleTypeRole": "Editor",
                "LSHandlerRank": "Owner",
                "CFBundleTypeIconFile": "rt-orario",
                "LSItemContentTypes": ["it.rt.orario"],
            },
            {
                "CFBundleTypeName": "File supportati da RT",
                "CFBundleTypeRole": "Viewer",
                "LSHandlerRank": "Alternate",
                "LSItemContentTypes": [
                    "public.audio",
                    "com.adobe.pdf",
                    "public.image",
                    "public.plain-text",
                    "org.openxmlformats.wordprocessingml.document",
                    "org.openxmlformats.presentationml.presentation",
                    "public.zip-archive",
                ],
            },
        ],
    }


def build_macos(work: str, out: str, archive: str, spa_dist: str) -> str:
    version = read_version()
    app = os.path.join(work, "dmg", "RT.app")
    shutil.rmtree(os.path.join(work, "dmg"), ignore_errors=True)
    contents = os.path.join(app, "Contents")
    for sub in ("MacOS", "Resources"):
        os.makedirs(os.path.join(contents, sub))
    build_payload("macos", os.path.join(contents, "Resources", "app"), archive, spa_dist)
    compile_macos_launcher(os.path.join(contents, "MacOS", "RT"))
    for icon_name in ("rt.icns", "rt-lezioni.icns", "rt-collezione.icns", "rt-orario.icns"):
        src = os.path.join(ROOT, "packaging", "icons", icon_name)
        if os.path.isfile(src):
            shutil.copy2(src, os.path.join(contents, "Resources", icon_name))
    with open(os.path.join(contents, "Info.plist"), "wb") as f:
        plistlib.dump(macos_info_plist(version), f)
    check_macos_architectures(app)
    sign_macos_app(app)
    os.makedirs(out, exist_ok=True)
    dmg = os.path.join(out, ASSET_NAMES["macos"].format(version=version))
    if os.path.exists(dmg):
        os.remove(dmg)
    settings_path = os.path.join(ROOT, "packaging", "dmg", "settings.py")
    say("💿 Creo il .dmg con dmgbuild...")
    rw_dmg = os.path.join(work, "RT-rw.dmg")
    if os.path.exists(rw_dmg):
        os.remove(rw_dmg)
    subprocess.run([
        sys.executable, "-m", "dmgbuild",
        "-s", settings_path,
        "-D", f"app={app}",
        "-D", f"dir={os.path.dirname(settings_path)}",
        "-D", "format=UDRW",
        "RT", rw_dmg,
    ], check=True)
    hide_dmg_service_files(rw_dmg, work)
    # ULMO (LZMA) pesa circa un quarto meno di UDZO e si apre da macOS 10.15; RT chiede macOS 14.
    # Sui runner macOS hdiutil a volte risponde «Resource temporarily unavailable» (immagine ancora
    # occupata dopo il detach): riprova qualche volta prima di arrendersi.
    for attempt in range(4):
        if os.path.exists(dmg):
            os.remove(dmg)
        result = subprocess.run(["hdiutil", "convert", rw_dmg, "-format", "ULMO", "-o", dmg])
        if result.returncode == 0:
            break
        if attempt == 3:
            raise subprocess.CalledProcessError(result.returncode, "hdiutil convert")
        import time
        time.sleep(10 * (attempt + 1))
    if os.path.exists(rw_dmg):
        os.remove(rw_dmg)
    return dmg


DMG_SERVICE_FILES = (".background.tiff", ".background.png", ".VolumeIcon.icns", ".DS_Store", ".fseventsd")


def hide_dmg_service_files(rw_dmg: str, work: str) -> None:
    """Chi ha «Mostra file nascosti» attivo nel Finder vedeva sfondo, icona e .DS_Store nel .dmg:
    il flag hidden li nasconde anche lì. Se qualcosa va storto il .dmg resta valido com'è."""
    mount = os.path.join(work, "dmg-mnt")
    os.makedirs(mount, exist_ok=True)
    try:
        subprocess.run(["hdiutil", "attach", "-nobrowse", "-noautoopen", "-mountpoint", mount, rw_dmg],
                       check=True, capture_output=True)
    except (OSError, subprocess.CalledProcessError) as exc:
        say(f"⚠️  Non riesco a montare il .dmg per nascondere i file di servizio: {exc}")
        return
    try:
        targets = [os.path.join(mount, n) for n in DMG_SERVICE_FILES if os.path.lexists(os.path.join(mount, n))]
        if targets:
            subprocess.run(["chflags", "-h", "hidden", *targets], check=False)
    finally:
        subprocess.run(["hdiutil", "detach", mount, "-force"], check=False, capture_output=True)


# ------------------------------------------------------------------ Windows

def _iscc() -> str:
    found = shutil.which("iscc")
    if found:
        return found
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles")):
        candidate = os.path.join(base or "", "Inno Setup 6", "ISCC.exe")
        if os.path.isfile(candidate):
            return candidate
    raise SystemExit("Inno Setup (iscc) non trovato: installalo con 'choco install innosetup'.")


def build_windows(work: str, out: str, archive: str, spa_dist: str) -> str:
    version = read_version()
    payload = os.path.join(work, "app")
    build_payload("windows", payload, archive, spa_dist)
    os.makedirs(out, exist_ok=True)
    name = ASSET_NAMES["windows"].format(version=version)
    numeric = re.match(r"^\d+(\.\d+){0,3}", version).group(0)
    say("🪟 Creo il setup...")
    subprocess.run([_iscc(), f"/DAppVersion={version}", f"/DAppNumericVersion={numeric}",
                    f"/DSourceDir={payload}", f"/DOutputDir={os.path.abspath(out)}",
                    f"/DOutputName={name[:-len('.exe')]}",
                    f"/DIconFile={os.path.join(ROOT, 'packaging', 'icons', 'rt.ico')}",
                    os.path.join(ROOT, "packaging", "windows", "rt.iss")], check=True)
    return os.path.join(out, name)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--target", choices=sorted(TRIPLES),
                        default="windows" if sys.platform == "win32" else "macos")
    parser.add_argument("--out", default=os.path.join(ROOT, "dist"))
    parser.add_argument("--work", default=os.path.join(ROOT, "build", "app"))
    parser.add_argument("--spa-dist", default=os.path.join(ROOT, "frontend", "dist"))
    parser.add_argument("--python", default="3.12", help="Versione minore di Python da includere")
    parser.add_argument("--pbs-release", default=os.environ.get("RT_PBS_RELEASE", "latest"),
                        help="Release di python-build-standalone (default: la più recente)")
    args = parser.parse_args(argv)
    found = find_python(args.target, args.python, args.pbs_release)
    archive = download_python(found, os.path.join(args.work, "cache"))
    builder = build_macos if args.target == "macos" else build_windows
    result = builder(args.work, args.out, archive, args.spa_dist)
    size = os.path.getsize(result) / (1 << 20)
    say(f"✅ {result} ({size:.0f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
