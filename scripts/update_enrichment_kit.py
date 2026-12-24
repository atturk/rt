#!/usr/bin/env python3
"""Scarica e verifica il kit locale di librerie per gli elementi interattivi di RT.

Librerie (versioni fissate, scaricate da registry.npmjs.org):
- KaTeX 0.16.47 (MIT): katex.min.js, katex.min.css con font woff2 inline (data: URI)
- Chart.js 4.6.3 (MIT): chart.umd.min.js
- JSXGraph 1.14.4 (MIT, scelta dal dual license MIT OR LGPL-3.0-or-later): jsxgraphcore.js, jsxgraph.css
- @dagrejs/dagre 3.1.5 (MIT): dagre.min.js, layout degli schemi
File locali di RT: rt-kit.css, rt-schema.js e rt-schema.css (renderer degli schemi).

Uso:
    python scripts/update_enrichment_kit.py            # scarica e verifica sha256
    python scripts/update_enrichment_kit.py --check    # verifica solo i file locali
    python scripts/update_enrichment_kit.py --update   # scarica e riscrive LICENSES.md
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import os
import re
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KIT_DIR = ROOT / "rt" / "assets" / "enrichment-kit"
LICENSES_PATH = KIT_DIR / "LICENSES.md"

PACKAGES = {
    "katex": {
        "version": "0.16.47",
        "license": "MIT",
        "url": "https://registry.npmjs.org/katex/-/katex-0.16.47.tgz",
        "license_member": "package/LICENSE",
    },
    "chart.js": {
        "version": "4.6.3",
        "license": "MIT",
        "url": "https://registry.npmjs.org/chart.js/-/chart.js-4.6.3.tgz",
        "license_member": "package/LICENSE.md",
    },
    "jsxgraph": {
        "version": "1.14.4",
        "license": "MIT (dual license MIT OR LGPL-3.0-or-later; si usa MIT)",
        "url": "https://registry.npmjs.org/jsxgraph/-/jsxgraph-1.14.4.tgz",
        "license_member": "package/LICENSE.MIT",
    },
    "@dagrejs/dagre": {
        "version": "3.1.5",
        "license": "MIT",
        "url": "https://registry.npmjs.org/@dagrejs/dagre/-/dagre-3.1.5.tgz",
        "license_member": "package/LICENSE",
    },
}
LOCAL_FILES = ("rt-kit.css", "rt-schema.js", "rt-schema.css")

EXPECTED_SHA256: dict[str, str] = {
    "chart.umd.min.js": "aa7281a46b2bee72d57d87f710ff7d4e085b6c44681b0eb79556dd2513c96ea8",
    "dagre.min.js": "29084a30f9d1d5824566d24bdf78f7ae6ab46aa617af9be01401330ddd293809",
    "jsxgraph.css": "03899cf509a058c131b898f3ffaf01e99f26bd91c681515647c76ded470562ee",
    "jsxgraphcore.js": "b45b9040a63b888f90eefb3514f47b25be94e0f785379452ccacffcf924e26b6",
    "katex.min.css": "2b0215e1692739e243fa65a2408e0281fe7aa6214916d2d42f3e76a3039bf450",
    "katex.min.js": "a29d2961d3146de5949d78ac7c1a9d93ae54955bad22a6db4fbe836e88e8bf48",
    "rt-kit.css": "15c0f9701943794d9da66cce9ec2b306f923eca3ca598306564c26c6b065a78b",
    "rt-schema.css": "2adbd5242ce20dc9714afa31ed3dcc7506954ada10f0fc241eb6599eb5e6ab7b",
    "rt-schema.js": "5f45715ef0d0efb68157ed0c0606d6c9ed44d8414b0ff5a3fbe9a75c53917095",
}

FONT_SRC_RE = re.compile(r"src:([^;}]+)")
WOFF2_URL_RE = re.compile(r'url\(["\']?(fonts/([^"\')]+\.woff2))["\']?\)\s*format\(["\']woff2["\']\)')


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _download(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "rt-update-enrichment-kit"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return resp.read()


def _inline_katex_fonts(css: str, fonts: dict[str, bytes]) -> str:
    """Sostituisce i src dei @font-face con il solo woff2 incorporato come data: URI."""
    def replace_src(match: re.Match[str]) -> str:
        src_val = match.group(1)
        m = WOFF2_URL_RE.search(src_val)
        if not m:
            return match.group(0)
        font_name = m.group(2)
        if font_name not in fonts:
            raise RuntimeError(f"Font KaTeX mancante nel pacchetto: {font_name}")
        encoded = base64.b64encode(fonts[font_name]).decode("ascii")
        return f'src:url("data:font/woff2;base64,{encoded}") format("woff2")'

    updated = FONT_SRC_RE.sub(replace_src, css)
    # Rimuove eventuali riferimenti residui a file font esterni.
    if "url(fonts/" in updated or "url('fonts/" in updated or 'url("fonts/' in updated:
        raise RuntimeError("Rimasti riferimenti a font esterni in katex.min.css")
    return updated


def _extract_kit() -> tuple[dict[str, bytes], dict[str, str]]:
    files: dict[str, bytes] = {}
    licenses: dict[str, str] = {}

    for name, info in PACKAGES.items():
        print(f"Scarico {name} {info['version']} da {info['url']}...")
        raw = _download(info["url"])
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
            def read_member(member_path: str) -> bytes:
                f = tf.extractfile(member_path)
                if f is None:
                    raise RuntimeError(f"File {member_path} non trovato in {name}")
                return f.read()

            licenses[name] = read_member(info["license_member"]).decode("utf-8").strip()

            if name == "katex":
                files["katex.min.js"] = read_member("package/dist/katex.min.js")
                raw_css = read_member("package/dist/katex.min.css").decode("utf-8")
                fonts: dict[str, bytes] = {}
                for member in tf.getmembers():
                    if member.name.startswith("package/dist/fonts/") and member.name.endswith(".woff2"):
                        f = tf.extractfile(member)
                        if f is not None:
                            fonts[os.path.basename(member.name)] = f.read()
                files["katex.min.css"] = _inline_katex_fonts(raw_css, fonts).encode("utf-8")
            elif name == "chart.js":
                files["chart.umd.min.js"] = read_member("package/dist/chart.umd.min.js")
            elif name == "jsxgraph":
                files["jsxgraphcore.js"] = read_member("package/distrib/jsxgraphcore.js")
                files["jsxgraph.css"] = read_member("package/distrib/jsxgraph.css")
            elif name == "@dagrejs/dagre":
                files["dagre.min.js"] = read_member("package/dist/dagre.min.js")

    return files, licenses


def _render_licenses(files: dict[str, bytes], licenses: dict[str, str]) -> str:
    lines = [
        "# Licenze e integrità del kit di arricchimento",
        "",
        "Tutti i file sono scaricati da `registry.npmjs.org` con `scripts/update_enrichment_kit.py`.",
        "",
        "## Versioni e SHA-256",
        "",
        "| File | Origine | Versione | Licenza | SHA-256 |",
        "|------|---------|----------|---------|---------|",
    ]
    origins = {
        "katex.min.js": ("katex", PACKAGES["katex"]["version"], PACKAGES["katex"]["license"]),
        "katex.min.css": ("katex (font woff2 inline)", PACKAGES["katex"]["version"], PACKAGES["katex"]["license"]),
        "chart.umd.min.js": ("chart.js", PACKAGES["chart.js"]["version"], PACKAGES["chart.js"]["license"]),
        "jsxgraphcore.js": ("jsxgraph", PACKAGES["jsxgraph"]["version"], PACKAGES["jsxgraph"]["license"]),
        "jsxgraph.css": ("jsxgraph", PACKAGES["jsxgraph"]["version"], PACKAGES["jsxgraph"]["license"]),
        "dagre.min.js": ("@dagrejs/dagre", PACKAGES["@dagrejs/dagre"]["version"], PACKAGES["@dagrejs/dagre"]["license"]),
        "rt-kit.css": ("RT (locale)", "-", "GPL-3.0-or-later (repository)"),
        "rt-schema.js": ("RT (locale)", "-", "GPL-3.0-or-later (repository)"),
        "rt-schema.css": ("RT (locale)", "-", "GPL-3.0-or-later (repository)"),
    }
    for fname in ("katex.min.js", "katex.min.css", "chart.umd.min.js", "jsxgraphcore.js", "jsxgraph.css", "dagre.min.js", *LOCAL_FILES):
        if fname in files:
            origin, ver, lic = origins[fname]
            lines.append(f"| `{fname}` | {origin} | {ver} | {lic} | `{sha256_bytes(files[fname])}` |")
        elif (KIT_DIR / fname).is_file():
            origin, ver, lic = origins[fname]
            lines.append(f"| `{fname}` | {origin} | {ver} | {lic} | `{sha256_bytes((KIT_DIR / fname).read_bytes())}` |")

    lines.append("")
    for name in ("katex", "chart.js", "jsxgraph", "@dagrejs/dagre"):
        info = PACKAGES[name]
        lines.extend([
            f"## {name} {info['version']} — {info['license']}",
            "",
            "```text",
            licenses[name],
            "```",
            "",
        ])
    return "\n".join(lines)


def parse_licenses_checksums(path: Path = LICENSES_PATH) -> dict[str, str]:
    """Legge gli sha256 registrati nella tabella di LICENSES.md."""
    checksums: dict[str, str] = {}
    if not path.is_file():
        return checksums
    row_re = re.compile(r"^\|\s*`([^`]+)`\s*\|[^|]*\|[^|]*\|[^|]*\|\s*`([a-f0-9]{64})`\s*\|")
    for line in path.read_text(encoding="utf-8").splitlines():
        m = row_re.match(line.strip())
        if m:
            checksums[m.group(1)] = m.group(2)
    return checksums


def verify_local(expected: dict[str, str]) -> list[str]:
    errors: list[str] = []
    if not expected:
        return ["Nessun checksum di riferimento trovato"]
    for fname, digest in sorted(expected.items()):
        fpath = KIT_DIR / fname
        if not fpath.is_file():
            errors.append(f"File mancante: {fname}")
            continue
        actual = sha256_bytes(fpath.read_bytes())
        if actual != digest:
            errors.append(f"SHA-256 non corrispondente per {fname}: atteso {digest}, trovato {actual}")
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Aggiorna o verifica il kit librerie in rt/assets/enrichment-kit/")
    parser.add_argument("--check", action="store_true", help="Verifica solo i file locali rispetto a EXPECTED_SHA256")
    parser.add_argument("--update", action="store_true", help="Scarica le librerie e riscrive i file e LICENSES.md")
    args = parser.parse_args()

    if args.check:
        expected = EXPECTED_SHA256 or parse_licenses_checksums()
        errors = verify_local(expected)
        if errors:
            for err in errors:
                print(f"ERRORE: {err}", file=sys.stderr)
            return 1
        print("Kit verificato correttamente.")
        return 0

    files, licenses = _extract_kit()

    if not args.update and EXPECTED_SHA256:
        for fname, data in files.items():
            actual = sha256_bytes(data)
            expected = EXPECTED_SHA256.get(fname)
            if expected and actual != expected:
                print(f"ERRORE: SHA-256 non corrispondente per {fname}: atteso {expected}, trovato {actual}", file=sys.stderr)
                return 1

    KIT_DIR.mkdir(parents=True, exist_ok=True)
    for fname, data in files.items():
        (KIT_DIR / fname).write_bytes(data)

    if args.update or not LICENSES_PATH.is_file():
        LICENSES_PATH.write_text(_render_licenses(files, licenses), encoding="utf-8")

    print("File scritti in", KIT_DIR)
    for fname, data in sorted(files.items()):
        print(f"  {fname}: {len(data)} bytes  sha256={sha256_bytes(data)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
