"""Image API adapter, vendored enrichment kit injection, and checked HTML rendering."""
import base64
from dataclasses import dataclass
from functools import lru_cache
import io
import json
import logging
import os
import re
import shutil
import sys
import time
from typing import List, Optional, Sequence, Tuple
import uuid

import requests
from pydantic import BaseModel, Field

from rt.core.config import KNOWN_PROVIDER_DEFAULT_BASE_URLS, load_config
from rt.llm.cancel import raise_if_cancelled
from rt.llm.credentials import GLOBAL_CREDENTIALS
from rt.storage import fs

logger = logging.getLogger(__name__)

KIT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "enrichment-kit")

FORM_LIBS: dict[str, tuple[str, ...]] = {
    "grafico": ("chartjs",),
    "funzione": ("jsxgraph", "katex"),
    "schema": (),
    "passaggi": ("katex",),
    "simulazione": ("katex",),
}

LIB_ORDER = ("chartjs", "jsxgraph", "katex")
LIB_GLOBALS = {
    "chartjs": "Chart",
    "jsxgraph": "JXG",
    "katex": "katex",
}


class Visualization(BaseModel):
    body: str = Field(min_length=1, max_length=120000)


class VisualJudgeResult(BaseModel):
    ok: bool
    problems: list[str] = Field(default_factory=list)


_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
_RESIZE_BRIDGE = """<script>(() => {
const root = document.getElementById('rt-visualization-root');
const report = () => parent.postMessage({type:'rt-enrichment-resize',
  height:Math.min(4000, Math.max(240, Math.ceil(root.getBoundingClientRect().height)+48))}, '*');
new ResizeObserver(report).observe(root); requestAnimationFrame(report);
})();</script>"""


@lru_cache(maxsize=16)
def _read_kit_file(filename: str) -> str:
    path = os.path.join(KIT_DIR, filename)
    with open(path, encoding="utf-8") as f:
        return f.read()


def _brief_has_latex(brief: Optional[dict]) -> bool:
    if not brief:
        return False
    for fact in brief.get("facts") or []:
        if isinstance(fact, dict):
            text = f"{fact.get('text', '')} {fact.get('source_quote', '')}"
        else:
            text = str(fact)
        if "$" in text or "\\" in text:
            return True
    return False


def libs_for_brief(form: Optional[str], brief: Optional[dict] = None) -> list[str]:
    """Librerie locali da incorporare inline in base alla forma e alla presenza di formule."""
    selected = set(FORM_LIBS.get(form or "", ()))
    if _brief_has_latex(brief):
        selected.add("katex")
    return [lib for lib in LIB_ORDER if lib in selected]


def _normalize_libs(libs: Optional[Sequence[str]]) -> list[str]:
    if not libs:
        return []
    requested = set()
    for item in libs:
        low = str(item).strip().lower()
        if low in ("chart.js", "chartjs"):
            requested.add("chartjs")
        elif low == "jsxgraph":
            requested.add("jsxgraph")
        elif low == "katex":
            requested.add("katex")
        else:
            raise ValueError(f"Libreria del kit non riconosciuta: {item}")
    return [lib for lib in LIB_ORDER if lib in requested]


def standalone(body: str, libs: Optional[Sequence[str]] = None) -> str:
    # The controlled head is first, so generated metadata cannot loosen the policy.
    if re.search(r"<(?:meta|base|iframe|object|embed|link|form)\b|<script[^>]+\bsrc\s*=", body, re.I):
        raise ValueError("La visualizzazione deve essere autonoma, senza frame, moduli o risorse esterne")

    norm_libs = _normalize_libs(libs)
    head_styles = [_read_kit_file("rt-kit.css")]
    head_scripts: list[str] = []

    if "chartjs" in norm_libs:
        head_scripts.append(_read_kit_file("chart.umd.min.js"))
    if "jsxgraph" in norm_libs:
        head_styles.append(_read_kit_file("jsxgraph.css"))
        head_scripts.append(_read_kit_file("jsxgraphcore.js"))
    if "katex" in norm_libs:
        head_styles.append(_read_kit_file("katex.min.css"))
        head_scripts.append(_read_kit_file("katex.min.js"))

    styles_html = "".join(f"<style>{css}</style>" for css in head_styles)
    scripts_html = "".join(f"<script>{js}</script>" for js in head_scripts)
    libs_meta = f'<meta name="rt-kit-libs" content="{",".join(norm_libs)}">' if norm_libs else ""

    return f'''<!doctype html><html lang="it"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
{libs_meta}<title>Visualizzazione didattica</title>{styles_html}{scripts_html}</head><body><main id="rt-visualization-root">{body}</main>{_RESIZE_BRIDGE}</body></html>'''


@dataclass(frozen=True)
class SystemBrowser:
    name: str
    channel: Optional[str] = None
    executable_path: Optional[str] = None


class BrowserMissingError(RuntimeError):
    pass


class VisualizationValidationError(ValueError):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


_SHELL_NAMES = ("chrome-headless-shell.exe", "chrome-headless-shell", "headless_shell.exe", "headless_shell")


def _win_env(var: str) -> str:
    return (os.environ.get(var) or os.environ.get(var.upper()) or "").strip()


def _iter_system_browser_candidates() -> List[Tuple[SystemBrowser, str]]:
    """Restituisce i browser di sistema presenti su disco con il relativo percorso."""
    found: List[Tuple[SystemBrowser, str]] = []
    if sys.platform == "win32":
        for var in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
            base = _win_env(var)
            if not base:
                continue
            cand = os.path.join(base, "Microsoft", "Edge", "Application", "msedge.exe")
            if os.path.isfile(cand):
                found.append((SystemBrowser(name="Microsoft Edge", channel="msedge"), cand))
                break
        for var in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
            base = _win_env(var)
            if not base:
                continue
            cand = os.path.join(base, "Google", "Chrome", "Application", "chrome.exe")
            if os.path.isfile(cand):
                found.append((SystemBrowser(name="Google Chrome", channel="chrome"), cand))
                break
        return found

    if sys.platform == "darwin":
        # Su Mac si usa solo il browser minimo scaricato in Componenti.
        return found

    chromium_path = shutil.which("chromium")
    if chromium_path:
        found.append((SystemBrowser(name="Chromium", executable_path=chromium_path), chromium_path))
    chrome_path = shutil.which("google-chrome")
    if chrome_path:
        found.append((SystemBrowser(name="Google Chrome", executable_path=chrome_path), chrome_path))
    return found


def detect_system_browser() -> Optional[SystemBrowser]:
    """Rileva il primo browser di sistema disponibile solo controllando il disco."""
    candidates = _iter_system_browser_candidates()
    return candidates[0][0] if candidates else None


def find_headless_shell_in_dir(root_dir: str, preferred_revision: Optional[str] = None) -> Optional[str]:
    """Cerca l'eseguibile chrome-headless-shell dentro una directory browser di Playwright."""
    if not root_dir or not os.path.isdir(root_dir):
        return None
    try:
        entries = sorted(
            (e for e in os.listdir(root_dir) if e.startswith("chromium_headless_shell")),
            reverse=True,
        )
    except OSError:
        return None
    if preferred_revision:
        preferred_name = f"chromium_headless_shell-{preferred_revision}"
        if preferred_name in entries:
            entries = [preferred_name] + [e for e in entries if e != preferred_name]
    for entry in entries:
        entry_path = os.path.join(root_dir, entry)
        if not os.path.isdir(entry_path):
            continue
        for name in _SHELL_NAMES:
            direct = os.path.join(entry_path, name)
            if os.path.isfile(direct):
                return direct
        try:
            subs = os.listdir(entry_path)
        except OSError:
            continue
        for sub in subs:
            sub_dir = os.path.join(entry_path, sub)
            if not os.path.isdir(sub_dir):
                continue
            for name in _SHELL_NAMES:
                cand = os.path.join(sub_dir, name)
                if os.path.isfile(cand):
                    return cand
    return None


def _find_headless_shell_executable(p=None) -> Optional[str]:
    """Individua chrome-headless-shell installato con `playwright install chromium --only-shell`."""
    roots: List[str] = []
    preferred_revision: Optional[str] = None
    try:
        from rt.core.components import browsers_dir, current_playwright_headless_revision
        roots.append(browsers_dir())
        preferred_revision = current_playwright_headless_revision()
    except Exception:
        explicit = os.environ.get("PLAYWRIGHT_BROWSERS_PATH", "").strip()
        if explicit:
            roots.append(explicit)
    if p is not None:
        try:
            exec_path = p.chromium.executable_path
            if exec_path:
                cur = os.path.dirname(exec_path)
                while cur and cur != os.path.dirname(cur):
                    if os.path.basename(cur).startswith("chromium"):
                        roots.append(os.path.dirname(cur))
                        break
                    cur = os.path.dirname(cur)
        except Exception:
            pass

    seen = set()
    for root_dir in roots:
        if not root_dir or root_dir in seen:
            continue
        seen.add(root_dir)
        found = find_headless_shell_in_dir(root_dir, preferred_revision=preferred_revision)
        if found:
            return found
    return None


def find_capture_browser_executable(p=None) -> Optional[str]:
    override = os.environ.get("RT_ENRICHMENT_CHROMIUM", "").strip()
    if override:
        return override
    shell = _find_headless_shell_executable(p)
    if shell:
        return shell
    candidates = _iter_system_browser_candidates()
    return candidates[0][1] if candidates else None


def launch_capture_browser(p, **kwargs):
    log = logging.getLogger(__name__)
    candidates = []

    override = os.environ.get("RT_ENRICHMENT_CHROMIUM", "").strip()
    if override:
        candidates.append(("RT_ENRICHMENT_CHROMIUM", lambda path=override: p.chromium.launch(headless=True, executable_path=path, **kwargs), "override"))

    shell = _find_headless_shell_executable(p)
    if shell:
        candidates.append(("browser scaricato", lambda path=shell: p.chromium.launch(headless=True, executable_path=path, **kwargs), "component"))

    for sb, _disk_path in _iter_system_browser_candidates():
        if sb.channel:
            candidates.append((sb.name, lambda ch=sb.channel: p.chromium.launch(headless=True, channel=ch, **kwargs), "system"))
        elif sb.executable_path:
            candidates.append((sb.name, lambda ep=sb.executable_path: p.chromium.launch(headless=True, executable_path=ep, **kwargs), "system"))

    had_candidate = False
    last_error: Optional[Exception] = None
    for label, launch_fn, kind in candidates:
        had_candidate = True
        try:
            browser = launch_fn()
            if kind == "component":
                log.info("PDF/catture: uso browser scaricato")
            elif kind == "system":
                log.info("PDF/catture: uso %s (sistema)", label)
            else:
                log.info("PDF/catture: uso %s", label)
            return browser
        except Exception as exc:
            last_error = exc
            log.warning("PDF/catture: %s non si avvia: %s", label, exc)

    if had_candidate:
        raise RuntimeError(
            f"{last_error}. Scarica il browser minimo da Impostazioni › Lavorazione delle lezioni › Componenti"
        ) from last_error
    raise BrowserMissingError("Browser per le catture non trovato o non ancora installato.")


_CAPTURE_HOST_URL = "https://rt-capture.invalid/"

_STATIC_CHECKS_JS = r"""(expectedLibs) => {
    const errors = [];
    const root = document.getElementById('rt-visualization-root');
    if (!root) {
        return ['elemento #rt-visualization-root mancante'];
    }

    for (const globalName of (expectedLibs || [])) {
        if (!window[globalName]) {
            errors.push(`libreria attesa mancante: window.${globalName}`);
        }
    }

    // Solo il testo visibile: textContent includerebbe <script> e <style>.
    const text = root.innerText || "";
    if (/\bundefined\b/.test(text)) errors.push('etichette "undefined"');
    if (/\bNaN\b/.test(text)) errors.push('valori "NaN"');
    if (/\bnull\b/.test(text)) errors.push('valori "null"');
    if (text.includes("[object Object]")) errors.push('valori "[object Object]"');

    const inputs = root.querySelectorAll('input, select, textarea');
    for (const inp of inputs) {
        if (/\bundefined\b/.test(inp.value)) {
            errors.push('etichette "undefined"');
            break;
        }
        if (/\bNaN\b/.test(inp.value)) {
            errors.push('valori "NaN"');
            break;
        }
    }

    const rootRect = root.getBoundingClientRect();
    const candidates = root.querySelectorAll('text, tspan, p, span, div, h1, h2, h3, h4, h5, h6, label, li, button, a, td, th');
    const visibleLeaves = [];

    for (const el of candidates) {
        if (visibleLeaves.length >= 300) break;
        if (el.closest('script, style, defs, option')) continue;
        // Evita nodi interni duplicati dentro KaTeX (hanno layer nascosto per accessibilità).
        if (el.closest('.katex-mathml')) continue;
        const txt = (el.textContent || "").trim();
        if (!txt) continue;
        const tag = el.tagName.toLowerCase();
        // Considera solo elementi foglia per evitare doppi conteggi genitore/figlio.
        if (el.children.length > 0 && tag !== 'text') continue;
        if (tag === 'tspan' && el.parentElement && el.parentElement.tagName.toLowerCase() === 'text') continue;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        if (r.left < rootRect.left - 2 || r.right > rootRect.right + 2 ||
            r.top < rootRect.top - 2 || r.bottom > rootRect.bottom + 2) {
            errors.push(`testo esce dai bordi di #rt-visualization-root: "${txt.slice(0, 30)}"`);
        }
        visibleLeaves.push({ el, r, txt: txt.slice(0, 24) });
    }

    // Controllo sovrapposizione testi: area intersezione > 30% del più piccolo.
    let overlaps = 0;
    for (let i = 0; i < visibleLeaves.length && overlaps < 5; i++) {
        const a = visibleLeaves[i];
        const areaA = a.r.width * a.r.height;
        if (areaA <= 0) continue;
        for (let j = i + 1; j < visibleLeaves.length && overlaps < 5; j++) {
            const b = visibleLeaves[j];
            if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
            // I frammenti KaTeX possono affiancare apici/pedici legittimi.
            if (a.el.closest('.katex') && b.el.closest('.katex') && a.el.closest('.katex') === b.el.closest('.katex')) continue;
            const areaB = b.r.width * b.r.height;
            if (areaB <= 0) continue;
            const iw = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
            const ih = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
            if (iw <= 0 || ih <= 0) continue;
            const inter = iw * ih;
            if (inter / Math.min(areaA, areaB) > 0.30) {
                errors.push(`testi sovrapposti: "${a.txt}" e "${b.txt}"`);
                overlaps++;
            }
        }
    }

    return Array.from(new Set(errors));
}"""

_INTERACTIVE_SWEEP_JS = r"""async (expectedControlsCount) => {
    const errors = [];
    const root = document.getElementById('rt-visualization-root');
    if (!root) return errors;

    const hashString = (str) => {
        let h = 2166136261;
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(16);
    };

    const fingerprint = () => {
        const text = root.innerText || "";
        const svgParts = [];
        for (const svg of root.querySelectorAll('svg')) {
            const els = svg.querySelectorAll('*');
            for (let i = 0; i < els.length && i < 200; i++) {
                const el = els[i];
                const attrs = [];
                for (const a of el.attributes) {
                    attrs.push(`${a.name}=${a.value}`);
                }
                svgParts.push(`${el.tagName}:${attrs.join(',')}`);
            }
        }
        const canvasParts = [];
        for (const c of root.querySelectorAll('canvas')) {
            try {
                canvasParts.push(hashString(c.toDataURL()));
            } catch {
                canvasParts.push(`${c.width}x${c.height}`);
            }
        }
        const inputVals = Array.from(root.querySelectorAll('input, select')).map(i => `${i.type}:${i.value}:${i.checked}`).join('|');
        return hashString(text + "\n" + svgParts.join(';') + "\n" + canvasParts.join('|') + "\n" + inputVals);
    };

    const fingerprintWithoutInputs = () => {
        const text = root.innerText || "";
        const svgParts = [];
        for (const svg of root.querySelectorAll('svg')) {
            const els = svg.querySelectorAll('*');
            for (let i = 0; i < els.length && i < 200; i++) {
                const el = els[i];
                const attrs = [];
                for (const a of el.attributes) {
                    attrs.push(`${a.name}=${a.value}`);
                }
                svgParts.push(`${el.tagName}:${attrs.join(',')}`);
            }
        }
        const canvasParts = [];
        for (const c of root.querySelectorAll('canvas')) {
            try {
                canvasParts.push(hashString(c.toDataURL()));
            } catch {
                canvasParts.push(`${c.width}x${c.height}`);
            }
        }
        return hashString(text + "\n" + svgParts.join(';') + "\n" + canvasParts.join('|'));
    };

    const controlLabel = (el, fallback) => {
        const aria = el.getAttribute('aria-label');
        if (aria && aria.trim()) return aria.trim().slice(0, 40);
        if (el.id) {
            const lbl = root.querySelector(`label[for="${CSS.escape(el.id)}"]`);
            if (lbl && lbl.textContent && lbl.textContent.trim()) return lbl.textContent.trim().slice(0, 40);
        }
        const parentLabel = el.closest('label');
        if (parentLabel && parentLabel.textContent && parentLabel.textContent.trim()) {
            return parentLabel.textContent.trim().slice(0, 40);
        }
        const txt = (el.textContent || '').trim();
        if (txt) return txt.slice(0, 40);
        return fallback;
    };

    const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const ranges = Array.from(root.querySelectorAll('input[type="range"]'));
    const buttons = Array.from(root.querySelectorAll('button, [role="button"]')).slice(0, 12);
    const totalControls = ranges.length + buttons.length + root.querySelectorAll('input[type="checkbox"], select').length;

    if (typeof expectedControlsCount === 'number' && expectedControlsCount > 0 && totalControls < expectedControlsCount) {
        errors.push(`comandi trovati (${totalControls}) inferiori a quelli previsti dalla scheda (${expectedControlsCount})`);
    }

    // Verifica ogni slider su min, max e metà.
    for (let i = 0; i < ranges.length; i++) {
        const slider = ranges[i];
        if (slider.disabled) continue;
        const label = controlLabel(slider, `slider ${i + 1}`);
        const min = slider.min !== '' ? Number(slider.min) : 0;
        const max = slider.max !== '' ? Number(slider.max) : 100;
        const mid = (min + max) / 2;
        const initial = slider.value;
        const baseFp = fingerprintWithoutInputs();
        let changed = false;
        for (const val of [min, max, mid]) {
            slider.value = String(val);
            slider.dispatchEvent(new Event('input', { bubbles: true }));
            slider.dispatchEvent(new Event('change', { bubbles: true }));
            await nextFrame();
            if (fingerprintWithoutInputs() !== baseFp) {
                changed = true;
            }
        }
        slider.value = initial;
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
        await nextFrame();
        if (!changed) {
            errors.push(`il comando "${label}" non cambia nulla`);
        }
    }

    // Verifica ogni pulsante (max 12).
    for (let i = 0; i < buttons.length; i++) {
        const btn = buttons[i];
        if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
        const label = controlLabel(btn, `pulsante ${i + 1}`);
        const before = fingerprint();
        btn.click();
        await nextFrame();
        const after = fingerprint();
        if (after === before) {
            errors.push(`il comando "${label}" non cambia nulla`);
        }
    }

    return Array.from(new Set(errors));
}"""


def _expected_globals_from_html(html: str, libs: Optional[Sequence[str]]) -> list[str]:
    selected: list[str] = []
    if libs is not None:
        selected = _normalize_libs(libs)
    else:
        m = re.search(r'<meta\s+name="rt-kit-libs"\s+content="([^"]*)"', html, re.I)
        if m and m.group(1).strip():
            selected = _normalize_libs(m.group(1).split(","))
    return [LIB_GLOBALS[lib] for lib in selected if lib in LIB_GLOBALS]


def check_and_snapshot(
    html: str,
    brief: Optional[dict] = None,
    libs: Optional[Sequence[str]] = None,
) -> tuple[bytes, list[str]]:
    """Cattura lo screenshot in tema chiaro dentro lo stesso iframe sandbox e restituisce (png, errors)."""
    from playwright.sync_api import sync_playwright
    from rt.core.components import browsers_dir, ensure_browser_fallback_download

    if not os.environ.get("PLAYWRIGHT_BROWSERS_PATH", "").strip():
        os.environ["PLAYWRIGHT_BROWSERS_PATH"] = browsers_dir()

    expected_globals = _expected_globals_from_html(html, libs)
    runtime_errors: list[str] = []

    with sync_playwright() as p:
        try:
            browser = launch_capture_browser(p)
        except BrowserMissingError:
            ensure_browser_fallback_download()
            raise
        try:
            context = browser.new_context(
                viewport={"width": 1200, "height": 900},
                device_scale_factor=1,
                color_scheme="light",
            )
            host_html = '<!doctype html><iframe sandbox="allow-scripts" style="border:0;width:1160px;height:800px"></iframe>'

            def _route(route):
                if route.request.url == _CAPTURE_HOST_URL:
                    route.fulfill(status=200, content_type="text/html; charset=utf-8", body=host_html)
                else:
                    route.abort()

            context.route("**/*", _route)
            page = context.new_page()
            page.on("pageerror", lambda err: runtime_errors.append(f"errore JS: {str(err)[:200]}"))
            page.on(
                "console",
                lambda msg: runtime_errors.append(f"console.error: {msg.text[:200]}")
                if msg.type == "error"
                else None,
            )

            page.goto(_CAPTURE_HOST_URL)
            # srcdoc is set from Python, never interpolated into HTML.
            page.locator("iframe").evaluate("(el, html) => el.srcdoc = html", html)
            frame = page.frames[-1]
            frame.wait_for_selector("#rt-visualization-root", timeout=10000)
            frame.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")

            static_errors = frame.evaluate(_STATIC_CHECKS_JS, expected_globals) or []
            errors: list[str] = list(dict.fromkeys([*runtime_errors, *static_errors]))

            # Screenshot dello stato iniziale (tema chiaro, prima del giro sui comandi).
            height = min(4000, max(300, frame.locator("body").evaluate("el => el.scrollHeight")))
            page.locator("iframe").evaluate("(el, height) => el.style.height = height + 'px'", height)
            png = page.locator("iframe").screenshot(type="png", animations="disabled", timeout=15000)

            # Giro sui comandi se la modalità è interattiva.
            if brief and brief.get("mode") == "interactive":
                expected_count = len(brief.get("controls") or [])
                prev_len = len(runtime_errors)
                sweep_errors = frame.evaluate(_INTERACTIVE_SWEEP_JS, expected_count) or []
                new_runtime = runtime_errors[prev_len:]
                errors = list(dict.fromkeys([*errors, *sweep_errors, *new_runtime]))

            return png, errors
        finally:
            browser.close()


def snapshot(html: str) -> bytes:
    """Compatibilità: restituisce PNG o solleva VisualizationValidationError."""
    png, errors = check_and_snapshot(html)
    if errors:
        raise VisualizationValidationError("; ".join(errors))
    return png


def _run_visual_judge(
    png: bytes,
    source: str,
    brief_dict: Optional[dict],
    *,
    lesson_dir: str,
    unit_id: str,
) -> VisualJudgeResult:
    from rt.llm.client import LLMClient
    from rt.llm.prompts import ENRICHMENT_VISUAL_JUDGE_RULES
    from rt.services.prompt_settings import effective_system

    data_url = "data:image/png;base64," + base64.b64encode(png).decode("ascii")
    prompt = (
        f"Scheda:\n{json.dumps(brief_dict or {}, ensure_ascii=False, indent=2)}\n\n"
        f"Fonte:\n{source}"
    )
    sys_prompt = effective_system("enrichment_visual_judge") + "\n\n" + ENRICHMENT_VISUAL_JUDGE_RULES
    return LLMClient().call_structured(
        prompt=prompt,
        system_prompt=sys_prompt,
        response_model=VisualJudgeResult,
        job_name="enrichment_judge",
        unit_id=unit_id,
        lesson_dir=lesson_dir,
        image_data_url=data_url,
    )


def _is_unknown_param_error(response) -> bool:
    text = (getattr(response, "text", "") or "").lower()
    if "aspect_ratio" in text:
        return True
    return any(tok in text for tok in ("unknown", "unrecognized", "unexpected", "unsupported", "invalid parameter"))


def generate_image(prompt: str, lesson_dir: str, aspect_ratio: Optional[str] = None) -> bytes:
    from rt.llm.telemetry import LLMTelemetryRecord, current_telemetry
    from rt.llm.client import _append_debug_log
    from rt.llm.pricing import calculate_cost

    cfg = load_config()
    job = cfg.jobs.get("enrichment_image")
    route = job.primary if job else None
    if not route or not route.is_configured:
        from rt.services.errors import MissingPhaseModel
        raise MissingPhaseModel("enrichment_image")
    if route.provider not in ("openrouter", "openai_compatible"):
        raise ValueError("La generazione di immagini IA richiede una connessione OpenRouter oppure OpenAI-compatible (Images API)")
    key = GLOBAL_CREDENTIALS.get_api_key(route.credential or route.provider)
    if not key:
        raise ValueError("Credenziale del generatore immagini non configurata")
    base = (route.base_url or KNOWN_PROVIDER_DEFAULT_BASE_URLS.get(route.provider, "")).rstrip("/")
    endpoint = base + ("/images" if route.provider == "openrouter" else "/images/generations")
    payload: dict = {"model": route.model, "prompt": prompt, "n": 1}
    if route.provider == "openrouter":
        payload["output_format"] = "png"
        if aspect_ratio:
            payload["aspect_ratio"] = aspect_ratio
        if route.provider_routing:
            payload["provider"] = route.provider_routing
    started, usage, error, status = time.time(), {}, None, None
    try:
        raise_if_cancelled()
        response = requests.post(
            endpoint,
            headers={"Authorization": f"Bearer {key}"},
            json=payload,
            timeout=route.timeout_seconds,
        )
        status = response.status_code
        if (
            status == 400
            and route.provider == "openrouter"
            and "aspect_ratio" in payload
            and _is_unknown_param_error(response)
        ):
            # Riprova una sola volta senza aspect_ratio se il modello non accetta il parametro.
            retry_payload = {k: v for k, v in payload.items() if k != "aspect_ratio"}
            raise_if_cancelled()
            response = requests.post(
                endpoint,
                headers={"Authorization": f"Bearer {key}"},
                json=retry_payload,
                timeout=route.timeout_seconds,
            )
            status = response.status_code
        response.raise_for_status()
        data = response.json()
        usage = data.get("usage") or {}
        item = data["data"][0]
        # Ask for base64-capable image models; never fetch a model-produced URL.
        if not item.get("b64_json"):
            raise ValueError("Il modello deve restituire b64_json dalla Images API")
        raw = base64.b64decode(item["b64_json"], validate=True)
        if len(raw) > 32 * 1024 * 1024:
            raise ValueError("Immagine troppo grande")
        from PIL import Image
        with Image.open(io.BytesIO(raw)) as image:
            image.load()
            if image.width * image.height > 25000000:
                raise ValueError("Dimensioni immagine eccessive")
            output = io.BytesIO()
            image.save(output, format="PNG")
            return output.getvalue()
    except Exception as exc:
        error = GLOBAL_CREDENTIALS.sanitize_secrets(str(exc))
        raise RuntimeError(error) from exc
    finally:
        elapsed = time.time() - started
        cost = usage.get("cost", calculate_cost(provider=route.provider, model=route.model,
                    input_tokens=usage.get("prompt_tokens"), output_tokens=usage.get("completion_tokens")))
        record = LLMTelemetryRecord(request_id=uuid.uuid4().hex, job="enrichment_image", provider=route.provider,
                    model=route.model, elapsed_seconds=elapsed, latency_ms=elapsed * 1000,
                    input_tokens=usage.get("prompt_tokens"), output_tokens=usage.get("completion_tokens"),
                    estimated_cost=cost, status="error" if error else "success", http_status=status,
                    error_message=error, streaming=False)
        current_telemetry().add(record)
        _append_debug_log(lesson_dir, record.model_dump())


def _builder_system_prompt(form: str) -> str:
    from rt.llm.prompts import ENRICHMENT_BUILDER_SAFETY
    from rt.services.prompt_settings import effective_system

    core = effective_system("enrichment_builder_core")
    if form == "grafico":
        module = effective_system("enrichment_builder_grafico")
    elif form == "funzione":
        module = effective_system("enrichment_builder_funzione")
    elif form == "passaggi":
        module = effective_system("enrichment_builder_passaggi")
    elif form == "simulazione":
        module = effective_system("enrichment_builder_simulazione")
    else:
        module = effective_system("enrichment_builder_schema")
    return f"{core}\n\n{module}\n\n{ENRICHMENT_BUILDER_SAFETY}"


def _mock_body(element, form: str) -> str:
    title = (element.title or "Elemento di prova").replace("<", "&lt;").replace(">", "&gt;")
    if element.mode == "static":
        return f'<div id="visualization"><h2>{title}</h2><p>Contenuto statico di prova</p></div>'
    return (
        f'<div id="visualization"><h2>{title}</h2>'
        '<label for="rt-mock-p">Parametro <input id="rt-mock-p" type="range" min="0" max="10" value="5" aria-label="Parametro"></label>'
        '<output id="rt-mock-out">5</output>'
        '<script>document.getElementById("rt-mock-p").addEventListener("input",e=>document.getElementById("rt-mock-out").textContent=e.target.value);</script>'
        '</div>'
    )


def generate_media(lesson_dir, element, unit, *, mock=False, on_check=None) -> tuple[str, Optional[str], dict]:
    from rt.llm.client import LLMClient
    from rt.llm.prompts import build_image_prompt

    cfg = load_config()
    use_visual_judge = bool(cfg.enrichment.visual_judge)
    source = f"Subunità {unit['id']} — {unit['title']}\n\n{unit['content']}"
    brief_dict = element.brief if isinstance(element.brief, dict) else None
    html: Optional[str] = None
    png: Optional[bytes] = None
    check: dict = {"errors": [], "attempts": 1, "best_attempt": 1}

    if mock:
        from PIL import Image, ImageDraw
        image = Image.new("RGB", (800, 400), "#f0f4ff")
        ImageDraw.Draw(image).text((24, 24), f"{unit['id']} - {element.kind}", fill="#172033")
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        png = buf.getvalue()
        if element.kind == "interactive":
            form = (brief_dict or {}).get("form") or element.form or "schema"
            libs = libs_for_brief(form, brief_dict)
            html = standalone(_mock_body(element, form), libs=libs)
        if on_check:
            on_check()
    elif element.kind == "image":
        effective_brief = brief_dict or {
            "subject": element.concept or element.title,
            "style": "illustrazione didattica piatta",
            "composition": "Inquadratura centrale chiara.",
            "labels": [],
            "aspect_ratio": "4:3",
            "facts": [element.concept] if element.concept else [],
        }
        base_prompt = build_image_prompt(effective_brief)
        aspect_ratio = effective_brief.get("aspect_ratio")
        png = generate_image(base_prompt, lesson_dir, aspect_ratio=aspect_ratio)
        if on_check:
            on_check()
        if use_visual_judge:
            verdict = _run_visual_judge(png, source, effective_brief, lesson_dir=lesson_dir, unit_id=unit["id"])
            if not verdict.ok:
                problems_text = "; ".join(verdict.problems)
                retry_prompt = f"{base_prompt} Correggi rispetto alla prova precedente: {problems_text}."
                png = generate_image(retry_prompt, lesson_dir, aspect_ratio=aspect_ratio)
                verdict2 = _run_visual_judge(png, source, effective_brief, lesson_dir=lesson_dir, unit_id=unit["id"])
                check = {
                    "errors": [] if verdict2.ok else list(verdict2.problems),
                    "attempts": 2,
                    "best_attempt": 2,
                }
            else:
                check = {"errors": [], "attempts": 1, "best_attempt": 1}
    else:
        form = (brief_dict or {}).get("form") or element.form or "schema"
        libs = libs_for_brief(form, brief_dict)
        sys_prompt = _builder_system_prompt(form)
        libs_info = ", ".join(libs) if libs else "nessuna (solo rt-kit.css)"
        base_prompt = (
            f"Librerie caricate: {libs_info}\n"
            f"Scheda (brief JSON):\n{json.dumps(brief_dict or {}, ensure_ascii=False, indent=2)}\n\n"
            f"Fonte:\n{source}"
        )

        llm = LLMClient()
        attempt_prompt = base_prompt
        best: Optional[tuple[bytes, str, list[str], int]] = None  # (png, html, errors, attempt_idx)
        last_standalone_error: Optional[Exception] = None
        attempts_done = 0

        for attempt in (1, 2, 3):
            raise_if_cancelled()
            attempts_done = attempt
            visual = llm.call_structured(
                prompt=attempt_prompt,
                system_prompt=sys_prompt,
                response_model=Visualization,
                job_name="enrichment_visualizer",
                unit_id=unit["id"],
                lesson_dir=lesson_dir,
            )
            try:
                candidate_html = standalone(visual.body, libs=libs)
            except ValueError as exc:
                last_standalone_error = exc
                attempt_prompt = (
                    f"{base_prompt}\n\n"
                    f"Il tentativo precedente aveva questi problemi: {exc}; riscrivi tutto il frammento."
                )
                continue

            if on_check:
                on_check()

            candidate_png, errors = check_and_snapshot(candidate_html, brief_dict, libs=libs)
            if use_visual_judge:
                verdict = _run_visual_judge(candidate_png, source, brief_dict, lesson_dir=lesson_dir, unit_id=unit["id"])
                if not verdict.ok:
                    errors = list(dict.fromkeys([*errors, *verdict.problems]))

            if best is None or len(errors) < len(best[2]):
                best = (candidate_png, candidate_html, errors, attempt)
            if not errors:
                break

            attempt_prompt = (
                f"{base_prompt}\n\n"
                f"Il tentativo precedente aveva questi problemi: {'; '.join(errors)}; riscrivi tutto il frammento."
            )

        if best is None:
            raise last_standalone_error or ValueError("Nessun tentativo ha prodotto HTML valido")

        png, html, best_errors, best_attempt = best
        check = {
            "errors": best_errors,
            "attempts": attempts_done,
            "best_attempt": best_attempt,
        }

    raise_if_cancelled()
    version = uuid.uuid4().hex
    prefix = f"assets/enrichment/{element.id}-{version}"
    fs.makedirs(os.path.join(lesson_dir, "assets/enrichment"), exist_ok=True)
    with fs.open(os.path.join(lesson_dir, prefix + ".png"), "wb") as f:
        f.write(png)
    if html:
        with fs.open(os.path.join(lesson_dir, prefix + ".html"), "w", encoding="utf-8") as f:
            f.write(html)
    return prefix + ".png", prefix + ".html" if html else None, check
