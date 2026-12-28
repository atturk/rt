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
from typing import List, Literal, Optional, Sequence, Tuple
import uuid

import requests
from pydantic import BaseModel, ConfigDict, Field

from rt.core.config import KNOWN_PROVIDER_DEFAULT_BASE_URLS, load_config
from rt.llm.cancel import raise_if_cancelled
from rt.llm.credentials import GLOBAL_CREDENTIALS
from rt.storage import fs

logger = logging.getLogger(__name__)

KIT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "enrichment-kit")

FORM_LIBS: dict[str, tuple[str, ...]] = {
    "grafico": ("chartjs",),
    "funzione": ("jsxgraph", "katex"),
    # Lo schema non è HTML scritto dal modello: è una specifica resa da rt-schema.js (layout dagre).
    "schema": ("dagre", "rtschema"),
    "passaggi": ("katex",),
    "simulazione": ("katex",),
}

LIB_ORDER = ("chartjs", "jsxgraph", "katex", "dagre", "rtschema")
LIB_GLOBALS = {
    "chartjs": "Chart",
    "jsxgraph": "JXG",
    "katex": "katex",
    "dagre": "dagre",
    "rtschema": "RTSchema",
}


class Visualization(BaseModel):
    body: str = Field(min_length=1, max_length=120000)


class VisualJudgeResult(BaseModel):
    ok: bool
    problems: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------- specifica degli schemi
# Il costruttore sceglie solo contenuto e struttura; layout, colori, legenda, viste e passi li fa
# rt-schema.js. Le mappe (set, etichette dei tipi) sono liste di oggetti per restare compatibili con
# gli schemi JSON rigidi dei provider; il renderer le riceve come dizionari.
SchemaNodeKind = Literal["condizione", "entita", "agente", "processo", "effetto", "esito", "protezione", "nota"]
SchemaEdgeKind = Literal["trasforma", "causa", "favorisce", "riduce", "consuma", "collega"]


class SchemaGroup(BaseModel):
    id: str = Field(min_length=1, max_length=60)
    label: str = Field(min_length=1, max_length=80)


class SchemaNode(BaseModel):
    id: str = Field(min_length=1, max_length=60)
    label: str = Field(min_length=1, max_length=80)
    sub: Optional[str] = Field(default=None, max_length=80)
    kind: SchemaNodeKind = "processo"
    group: Optional[str] = None
    detail: Optional[str] = Field(default=None, max_length=600)


class SchemaEdge(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: str = Field(min_length=1, max_length=60)
    source: str = Field(alias="from", min_length=1)
    to: str = Field(min_length=1)
    kind: SchemaEdgeKind = "causa"
    label: Optional[str] = Field(default=None, max_length=80)
    sub: Optional[str] = Field(default=None, max_length=80)
    detail: Optional[str] = Field(default=None, max_length=600)


class SchemaSetItem(BaseModel):
    id: str = Field(min_length=1)
    sub: Optional[str] = Field(default=None, max_length=80)
    state: Optional[Literal["alto", "basso", "spento", "normale", "forte", "debole"]] = None


class SchemaView(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    nodes: list[str] = Field(default_factory=list)
    edges: list[str] = Field(default_factory=list)
    set: list[SchemaSetItem] = Field(default_factory=list)
    caption: str = Field(default="", max_length=400)


class SchemaKindLabel(BaseModel):
    kind: str
    label: str = Field(min_length=1, max_length=40)


class SchemaSpec(BaseModel):
    title: str = Field(default="", max_length=120)
    direction: Literal["auto", "LR", "TB"] = "auto"
    groups: list[SchemaGroup] = Field(default_factory=list, max_length=8)
    nodes: list[SchemaNode] = Field(min_length=2, max_length=24)
    edges: list[SchemaEdge] = Field(default_factory=list, max_length=40)
    views: list[SchemaView] = Field(default_factory=list, max_length=6)
    steps: list[SchemaView] = Field(default_factory=list, max_length=12)
    caption: str = Field(default="", max_length=400)
    kind_labels: list[SchemaKindLabel] = Field(default_factory=list)
    edge_labels: list[SchemaKindLabel] = Field(default_factory=list)

    def problems(self) -> list[str]:
        """Riferimenti incoerenti, da restituire al costruttore come correzioni (il renderer li segnala anche in console)."""
        out: list[str] = []
        node_ids = [n.id for n in self.nodes]
        edge_ids = [e.id for e in self.edges]
        group_ids = {g.id for g in self.groups}
        for label, ids in (("nodo", node_ids), ("arco", edge_ids)):
            dup = sorted({i for i in ids if ids.count(i) > 1})
            if dup:
                out.append(f"id di {label} ripetuti: {', '.join(dup)}")
        known_nodes, known_edges = set(node_ids), set(edge_ids)
        for n in self.nodes:
            if n.group and n.group not in group_ids:
                out.append(f"nodo {n.id}: gruppo sconosciuto {n.group}")
        for e in self.edges:
            for end in (e.source, e.to):
                if end not in known_nodes:
                    out.append(f"arco {e.id}: nodo sconosciuto {end}")
        for v in [*self.views, *self.steps]:
            for x in v.nodes:
                if x not in known_nodes:
                    out.append(f"«{v.label}»: nodo sconosciuto {x}")
            for x in v.edges:
                if x not in known_edges:
                    out.append(f"«{v.label}»: arco sconosciuto {x}")
            for item in v.set:
                if item.id not in known_nodes and item.id not in known_edges:
                    out.append(f"«{v.label}»: set su id sconosciuto {item.id}")
        return list(dict.fromkeys(out))

    def for_renderer(self) -> dict:
        def view(v: SchemaView) -> dict:
            out = {"label": v.label, "nodes": v.nodes, "edges": v.edges, "caption": v.caption}
            if v.set:
                out["set"] = {i.id: {k: val for k, val in (("sub", i.sub), ("state", i.state)) if val is not None} for i in v.set}
            return out
        data = {
            "title": self.title,
            "groups": [g.model_dump() for g in self.groups],
            "nodes": [n.model_dump(exclude_none=True) for n in self.nodes],
            "edges": [e.model_dump(by_alias=True, exclude_none=True) for e in self.edges],
            "views": [view(v) for v in self.views],
            "steps": [view(v) for v in self.steps],
            "caption": self.caption,
        }
        if self.direction != "auto":
            data["direction"] = self.direction
        if self.kind_labels:
            data["kind_labels"] = {k.kind: k.label for k in self.kind_labels}
        if self.edge_labels:
            data["edge_labels"] = {k.kind: k.label for k in self.edge_labels}
        return data


def schema_body(spec: SchemaSpec) -> str:
    """Frammento per standalone(): contenitore e chiamata al renderer, la specifica come dato JSON."""
    data = json.dumps(spec.for_renderer(), ensure_ascii=False).replace("</", "<\\/").replace("<!--", "<\\!--")
    return ('<div id="visualization"></div>'
            f'<script>RTSchema.mount(document.getElementById("visualization"), {data});</script>')


_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
_RESIZE_BRIDGE = """<script>(() => {
const root = document.getElementById('rt-visualization-root');
const report = () => {
  if (!root) return;
  const scale = window.__rtViewScale || 1;
  const natural = Math.max(root.scrollHeight || 0, root.offsetHeight || 0);
  const scaled = Math.ceil(natural * scale);
  parent.postMessage({type:'rt-enrichment-resize',
    height:Math.min(4000, Math.max(240, scaled + 48))}, '*');
};
window.__rtReportResize = report;
if (root) {
  new ResizeObserver(report).observe(root);
  requestAnimationFrame(report);
}
})();</script>"""
VIEW_BRIDGE_MARKER = "data-rt-view-bridge"
_VIEW_BRIDGE = """<script data-rt-view-bridge>(() => {
const root = document.getElementById('rt-visualization-root');
if (!root) return;
const MIN_SCALE = 0.25, MAX_SCALE = 4;
const FORWARD_KEYS = new Set(['Escape', '+', '-', '0', '1', 'ArrowLeft', 'ArrowRight']);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const state = { scale: 1, fitScale: 1, x: 0, y: 0, mode: 'width', fullscreen: false, active: false };
let spaceDown = false;
let drag = null;

const isEditable = (el) => {
  if (!el || el.nodeType !== 1) return false;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
};

const isEmptyTarget = (el) => {
  if (!el || el.nodeType !== 1) return false;
  return el === root || el === document.body || el === document.documentElement || el.tagName.toLowerCase() === 'svg';
};

const naturalSize = () => ({
  w: Math.max(root.scrollWidth || 0, root.offsetWidth || 0, 1),
  h: Math.max(root.scrollHeight || 0, root.offsetHeight || 0, 1),
});

const viewportSize = () => ({
  w: Math.max(1, document.documentElement.clientWidth || window.innerWidth || 1),
  h: Math.max(1, document.documentElement.clientHeight || window.innerHeight || 1),
});

const activate = () => {
  if (state.active) return;
  state.active = true;
  document.documentElement.style.overflow = 'hidden';
  // Solo <html> taglia (al viewport): con overflow sul body la parte scalata oltre l'altezza originale sparirebbe.
  document.body.style.margin = '0';
  document.body.style.padding = '0';
  root.style.margin = '0';
  root.style.transformOrigin = '0 0';
  // Il contenuto largo (es. schemi) scorre dentro il root: senza allargarlo, la scala lo taglierebbe.
  const overflowW = root.scrollWidth > root.clientWidth + 1;
  root.style.overflow = 'visible';
  root.style.maxWidth = 'none';
  if (overflowW) root.style.width = `${root.scrollWidth}px`;
};

const computeFitScale = (mode, nat, vp) => {
  if (mode === 'contain') {
    const pad = 16;
    return clamp(Math.min(Math.max(1, vp.w - pad * 2) / nat.w, Math.max(1, vp.h - pad * 2) / nat.h), MIN_SCALE, MAX_SCALE);
  }
  return clamp(Math.min(1, vp.w / nat.w), MIN_SCALE, MAX_SCALE);
};

const clampPosition = (nat, vp) => {
  const sw = nat.w * state.scale;
  const sh = nat.h * state.scale;
  if (sw <= vp.w) state.x = (vp.w - sw) / 2;
  else state.x = clamp(state.x, vp.w - sw, 0);
  if (state.fullscreen || state.mode === 'contain') {
    if (sh <= vp.h) state.y = (vp.h - sh) / 2;
    else state.y = clamp(state.y, vp.h - sh, 0);
  } else {
    state.y = 0;
  }
};

const canPanNow = (nat, vp) => {
  if (state.scale > state.fitScale + 0.001) return true;
  if (state.fullscreen && (nat.w * state.scale > vp.w + 1 || nat.h * state.scale > vp.h + 1)) return true;
  return false;
};

const emitState = (nat, vp) => {
  parent.postMessage({
    type: 'rt-enrichment-view-state',
    scale: state.scale,
    fitScale: state.fitScale,
    canPan: canPanNow(nat, vp),
    viewport: {
      x: -state.x / state.scale,
      y: -state.y / state.scale,
      w: vp.w / state.scale,
      h: vp.h / state.scale,
    },
    content: { w: nat.w, h: nat.h },
  }, '*');
};

const reportResize = (nat) => {
  window.__rtViewScale = state.scale;
  if (typeof window.__rtReportResize === 'function') {
    window.__rtReportResize();
  } else {
    parent.postMessage({
      type: 'rt-enrichment-resize',
      height: Math.min(4000, Math.max(240, Math.ceil(nat.h * state.scale) + 48)),
    }, '*');
  }
};

const updateCursor = () => {
  const nat = naturalSize();
  const vp = viewportSize();
  const movable = canPanNow(nat, vp) || state.fullscreen;
  if (drag) document.body.style.cursor = 'grabbing';
  else if (spaceDown && movable) document.body.style.cursor = 'grab';
  else document.body.style.cursor = '';
};

const apply = (notifyResize = true) => {
  const nat = naturalSize();
  const vp = viewportSize();
  state.fitScale = computeFitScale(state.mode, nat, vp);
  if (state.active) {
    clampPosition(nat, vp);
    root.style.transform = `translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
  }
  window.__rtViewScale = state.scale;
  if (notifyResize) reportResize(nat);
  emitState(nat, vp);
  updateCursor();
};

const fit = (mode) => {
  activate();
  state.mode = mode === 'contain' ? 'contain' : 'width';
  state.fullscreen = state.mode === 'contain';
  const nat = naturalSize();
  const vp = viewportSize();
  state.fitScale = computeFitScale(state.mode, nat, vp);
  state.scale = state.fitScale;
  state.x = (vp.w - nat.w * state.scale) / 2;
  state.y = state.mode === 'contain' ? (vp.h - nat.h * state.scale) / 2 : 0;
  apply(true);
};

const zoomAt = (nextScale, cx, cy) => {
  activate();
  const nat = naturalSize();
  const vp = viewportSize();
  const px = typeof cx === 'number' && Number.isFinite(cx) ? cx : vp.w / 2;
  const py = typeof cy === 'number' && Number.isFinite(cy) ? cy : vp.h / 2;
  const clamped = clamp(nextScale, MIN_SCALE, MAX_SCALE);
  const contentX = (px - state.x) / state.scale;
  const contentY = (py - state.y) / state.scale;
  state.scale = clamped;
  state.x = px - contentX * state.scale;
  state.y = py - contentY * state.scale;
  clampPosition(nat, vp);
  apply(true);
};

window.addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const data = event.data;
  if (!data || typeof data !== 'object' || data.type !== 'rt-enrichment-view') return;
  if (typeof data.fullscreen === 'boolean') state.fullscreen = data.fullscreen;
  switch (data.action) {
    case 'zoom': {
      const factor = typeof data.factor === 'number' && Number.isFinite(data.factor) && data.factor > 0 ? data.factor : 1;
      zoomAt(state.scale * factor, data.cx, data.cy);
      break;
    }
    case 'set': {
      activate();
      const hasScale = typeof data.scale === 'number' && Number.isFinite(data.scale);
      const hasX = typeof data.x === 'number' && Number.isFinite(data.x);
      const hasY = typeof data.y === 'number' && Number.isFinite(data.y);
      if (hasScale && !hasX && !hasY) {
        zoomAt(data.scale);
      } else {
        if (hasScale) state.scale = clamp(data.scale, MIN_SCALE, MAX_SCALE);
        if (hasX) state.x = data.x;
        if (hasY) state.y = data.y;
        apply(hasScale);
      }
      break;
    }
    case 'fit':
      fit(data.mode === 'contain' ? 'contain' : 'width');
      break;
    case 'real': {
      activate();
      const nat = naturalSize();
      const vp = viewportSize();
      state.scale = 1;
      state.x = vp.w >= nat.w ? (vp.w - nat.w) / 2 : 0;
      state.y = state.fullscreen || state.mode === 'contain' ? (vp.h - nat.h) / 2 : 0;
      apply(true);
      break;
    }
    case 'reset':
      location.reload();
      break;
    default:
      break;
  }
});

window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  const factor = Math.exp(-e.deltaY * 0.01);
  zoomAt(state.scale * clamp(factor, 0.75, 1.35), e.clientX, e.clientY);
}, { passive: false });

window.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const nat = naturalSize();
  const vp = viewportSize();
  const allowMode = state.scale > state.fitScale + 0.001 || state.fullscreen;
  if (!allowMode) return;
  const onEmpty = isEmptyTarget(e.target);
  if (!spaceDown && !onEmpty) return;
  if (!spaceDown && e.target && e.target.closest && e.target.closest('button, input, select, textarea, a')) return;
  activate();
  drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origX: state.x, origY: state.y };
  try { e.target.setPointerCapture?.(e.pointerId); } catch {}
  updateCursor();
  e.preventDefault();
});

window.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  state.x = drag.origX + (e.clientX - drag.startX);
  state.y = drag.origY + (e.clientY - drag.startY);
  apply(false);
});

const endDrag = (e) => {
  if (!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
  drag = null;
  updateCursor();
};
window.addEventListener('pointerup', endDrag);
window.addEventListener('pointercancel', endDrag);

root.addEventListener('dblclick', (e) => {
  if (!isEmptyTarget(e.target)) return;
  parent.postMessage({ type: 'rt-enrichment-view-event', event: 'dblclick' }, '*');
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !isEditable(e.target)) {
    spaceDown = true;
    updateCursor();
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (isEditable(e.target)) return;
  if (FORWARD_KEYS.has(e.key)) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.preventDefault();
    parent.postMessage({ type: 'rt-enrichment-view-event', event: 'key', key: e.key }, '*');
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    spaceDown = false;
    updateCursor();
  }
});

window.addEventListener('blur', () => {
  spaceDown = false;
  drag = null;
  updateCursor();
});

window.addEventListener('resize', () => {
  if (state.active) {
    const nat = naturalSize();
    const vp = viewportSize();
    state.fitScale = computeFitScale(state.mode, nat, vp);
    emitState(nat, vp);
  }
});

requestAnimationFrame(() => apply(false));
})();</script>"""


def ensure_view_bridge(html: bytes) -> bytes:
    """Inserisce _VIEW_BRIDGE prima di </body> se il file HTML ne è ancora privo."""
    marker = VIEW_BRIDGE_MARKER.encode("utf-8")
    if marker in html:
        return html
    bridge = _VIEW_BRIDGE.encode("utf-8")
    match = None
    for m in re.finditer(rb"</body\s*>", html, re.I):
        match = m
    if match:
        return html[:match.start()] + bridge + html[match.start():]
    return html + bridge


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
        elif low == "dagre":
            requested.add("dagre")
        elif low in ("rtschema", "rt-schema"):
            requested.update(("dagre", "rtschema"))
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
    if "dagre" in norm_libs:
        head_scripts.append(_read_kit_file("dagre.min.js"))
    if "rtschema" in norm_libs:
        head_styles.append(_read_kit_file("rt-schema.css"))
        head_scripts.append(_read_kit_file("rt-schema.js"))

    styles_html = "".join(f"<style>{css}</style>" for css in head_styles)
    scripts_html = "".join(f"<script>{js}</script>" for js in head_scripts)
    libs_meta = f'<meta name="rt-kit-libs" content="{",".join(norm_libs)}">' if norm_libs else ""

    return f'''<!doctype html><html lang="it"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
{libs_meta}<title>Visualizzazione didattica</title>{styles_html}{scripts_html}</head><body><main id="rt-visualization-root">{body}</main>{_RESIZE_BRIDGE}{_VIEW_BRIDGE}</body></html>'''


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

_SCHEMA_GEOMETRY_JS = r"""async () => {
    // Controllo geometrico deterministico degli schemi RTSchema, in ogni stato raggiungibile
    // (iniziale, ogni vista, ogni passo). Coordinate dello spazio del disegno (getBBox).
    if (!window.RTSchema || !document.querySelector('svg.rts-svg')) return [];
    const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    function geometry() {
      const TOL = 2, out = [];
      const svg = document.querySelector("svg.rts-svg");
      if (!svg) return out;
      const R = (b) => ({ x: b.x, y: b.y, w: b.width, h: b.height });
      const hit = (a, b, m) => a.x < b.x + b.w - m && b.x < a.x + a.w - m && a.y < b.y + b.h - m && b.y < a.y + a.h - m;
      const within = (t, r, m) => t.x >= r.x + m - 0.01 && t.y >= r.y + m - 0.01 && t.x + t.w <= r.x + r.w - m + 0.01 && t.y + t.h <= r.y + r.h - m + 0.01;
      const short = (s) => String(s).slice(0, 40);
      const nodes = [...svg.querySelectorAll(".rts-node")].filter((n) => getComputedStyle(n).display !== "none").map((n) => ({ id: n.dataset.id, r: R(n.querySelector("rect").getBBox()), texts: [...n.querySelectorAll("text")].filter((t) => t.textContent.trim()) }));
      const elabels = [...svg.querySelectorAll(".rts-elabel")].map((g) => ({ id: g.dataset.id, r: R(g.querySelector("rect").getBBox()), texts: [...g.querySelectorAll("text")] }));
      const groups = [...svg.querySelectorAll(".rts-group")].map((g) => ({ id: g.dataset.id, r: R(g.querySelector("rect").getBBox()) }));
      const glabels = [...svg.querySelectorAll(".rts-group-label")].map((t) => ({ id: t.closest("[data-id]").dataset.id, t, r: R(t.getBBox()) }));
      const vb = svg.viewBox.baseVal, view = { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
      // campioni delle linee delle frecce
      const paths = [...svg.querySelectorAll(".rts-edge-line")].map((p) => {
        const L = p.getTotalLength(), pts = [];
        for (let s = 0; s <= L; s += 3) pts.push(p.getPointAtLength(s));
        return { id: p.closest("[data-id]").dataset.id, pts };
      });
      nodes.forEach((n) => n.texts.forEach((t) => {
        const b = R(t.getBBox());
        if (!within(b, n.r, TOL)) out.push(`testo fuori dal riquadro o a meno di ${TOL}px dal bordo: nodo ${n.id} «${short(t.textContent)}»`);
      }));
      elabels.forEach((e) => e.texts.forEach((t) => {
        if (!within(R(t.getBBox()), e.r, 1)) out.push(`testo fuori dall'etichetta della freccia ${e.id} «${short(t.textContent)}»`);
      }));
      glabels.forEach((g) => {
        const grp = groups.find((x) => x.id === g.id);
        if (grp && !within(g.r, grp.r, TOL)) out.push(`titolo del gruppo ${g.id} esce dal riquadro del gruppo`);
        nodes.forEach((n) => { if (hit(g.r, n.r, 0)) out.push(`titolo del gruppo ${g.id} sovrapposto al nodo ${n.id}`); });
        elabels.forEach((e) => { if (hit(g.r, e.r, 0)) out.push(`titolo del gruppo ${g.id} sovrapposto all'etichetta della freccia ${e.id}`); });
        paths.forEach((p) => { if (p.pts.some((q) => q.x > g.r.x && q.x < g.r.x + g.r.w && q.y > g.r.y && q.y < g.r.y + g.r.h)) out.push(`titolo del gruppo ${g.id} attraversato dalla freccia ${p.id}`); });
      });
      elabels.forEach((e) => nodes.forEach((n) => { if (hit(e.r, n.r, 0)) out.push(`etichetta della freccia ${e.id} sovrapposta al nodo ${n.id}`); }));
      elabels.forEach((a, i) => elabels.slice(i + 1).forEach((b) => { if (hit(a.r, b.r, 0)) out.push(`etichette delle frecce ${a.id} e ${b.id} sovrapposte`); }));
      nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => { if (hit(a.r, b.r, 0)) out.push(`nodi ${a.id} e ${b.id} sovrapposti`); }));
      [...nodes.map((n) => n.r), ...elabels.map((e) => e.r), ...glabels.map((g) => g.r)].forEach((r) => { if (!within(r, view, 0)) out.push("elemento tagliato dal bordo del disegno"); });
      return [...new Set(out)];
    }
    const found = [];
    const add = (state, issues) => issues.forEach((i) => found.push(`${i} (${state})`));
    add('stato iniziale', geometry());
    const views = Array.from(document.querySelectorAll('.rts-seg .rts-btn'));
    for (const b of views) { b.click(); await nextFrame(); add(`vista «${b.textContent.trim()}»`, geometry()); }
    const next = document.querySelector('.rts-steps .rts-primary');
    for (let k = 1; next && !next.disabled && k <= 30; k++) { next.click(); await nextFrame(); add(`passo ${k}`, geometry()); }
    const prev = document.querySelector('.rts-steps .rts-btn:not(.rts-primary)');
    for (let k = 0; prev && !prev.disabled && k <= 30; k++) { prev.click(); await nextFrame(); }
    if (views[0]) { views[0].click(); await nextFrame(); }
    // un problema identico in più stati si segnala una volta, con gli stati elencati
    const byIssue = new Map();
    for (const f of found) { const m = f.match(/^(.*) \((.*)\)$/); const k = m ? m[1] : f; byIssue.set(k, [...(byIssue.get(k) || []), m ? m[2] : '']); }
    return Array.from(byIssue, ([k, st]) => `resa: ${k}${st.length > 1 ? ` (in ${st.length} stati)` : st[0] ? ` (${st[0]})` : ''}`);
}"""


_CALLOUT_GEOMETRY_JS = r"""() => {
    // Etichette con linea di richiamo nei disegni scritti dal modello: la linea di
    // <g data-rt-etichetta="id"> deve finire dentro la parte data-rt-parte="id" (la più in alto,
    // se più parti si sovrappongono) e le linee non devono incrociarsi. Coordinate dell'<svg>.
    const out = [];
    const root = document.getElementById('rt-visualization-root');
    if (!root) return out;
    const short = (s) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const toSvg = (el, x, y) => { const m = el.getCTM(); return m ? new DOMPoint(x, y).matrixTransform(m) : new DOMPoint(x, y); };
    const linePoints = (el) => {
        const tag = el.tagName.toLowerCase();
        let pts = [];
        if (tag === 'line') pts = [[el.x1.baseVal.value, el.y1.baseVal.value], [el.x2.baseVal.value, el.y2.baseVal.value]];
        else if (tag === 'polyline') pts = Array.from(el.points, (p) => [p.x, p.y]);
        else if (tag === 'path') {
            const L = el.getTotalLength();
            for (let s = 0; s < L; s += Math.max(2, L / 40)) { const p = el.getPointAtLength(s); pts.push([p.x, p.y]); }
            const e = el.getPointAtLength(L); pts.push([e.x, e.y]);
        }
        return pts.map(([x, y]) => toSvg(el, x, y));
    };
    const shapesOf = (part) => (part instanceof SVGGeometryElement ? [part] : Array.from(part.querySelectorAll('path, rect, circle, ellipse, polygon, polyline')));
    const contains = (part, pt) => shapesOf(part).some((s) => {
        const m = s.getCTM();
        if (!m) return false;
        const lp = new DOMPoint(pt.x, pt.y).matrixTransform(m.inverse());
        try { return s.isPointInFill(lp) || s.isPointInStroke(lp); } catch { return false; }
    });
    const lines = [];
    for (const g of root.querySelectorAll('[data-rt-etichetta]')) {
        const id = g.getAttribute('data-rt-etichetta');
        const name = short(g.textContent) || id;
        const svg = g.ownerSVGElement || g.closest('svg');
        const line = g.querySelector('line, polyline, path');
        if (!svg || !line) { out.push(`etichetta «${name}» senza linea di richiamo`); continue; }
        const pts = linePoints(line);
        if (pts.length < 2) continue;
        lines.push({ name, svg, pts });
        const end = pts[pts.length - 1];
        const parts = Array.from(svg.querySelectorAll('[data-rt-parte]'));
        if (!parts.some((p) => p.getAttribute('data-rt-parte') === id)) { out.push(`etichetta «${name}»: nessuna parte con data-rt-parte="${id}"`); continue; }
        const hits = parts.filter((p) => contains(p, end));
        // la parte disegnata per ultima è quella che si vede in quel punto
        const top = hits.reduce((a, b) => (!a || (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? b : a), null);
        if (!top) out.push(`la linea dell'etichetta «${name}» finisce fuori da ogni parte del disegno`);
        else if (top.getAttribute('data-rt-parte') !== id) out.push(`la linea dell'etichetta «${name}» punta alla parte «${top.getAttribute('data-rt-parte')}» invece che alla sua`);
    }
    const cross = (p1, p2, p3, p4) => {
        const d = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
        return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
    };
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
        const a = lines[i], b = lines[j];
        if (a.svg !== b.svg) continue;
        let hit = false;
        for (let k = 0; k + 1 < a.pts.length && !hit; k++) for (let h = 0; h + 1 < b.pts.length && !hit; h++) hit = cross(a.pts[k], a.pts[k + 1], b.pts[h], b.pts[h + 1]);
        if (hit) out.push(`le linee delle etichette «${a.name}» e «${b.name}» si incrociano`);
    }
    return [...new Set(out)].map((e) => `resa: ${e}`);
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
        // un'opzione già selezionata (aria-pressed) non deve cambiare nulla se la si riclicca
        if (btn.getAttribute('aria-pressed') === 'true') continue;
        const label = controlLabel(btn, `pulsante ${i + 1}`);
        const before = fingerprint();
        // i nodi SVG con role="button" non hanno click(): un evento vale per entrambi
        if (typeof btn.click === 'function') btn.click();
        else btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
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

            # Schemi resi da rt-schema.js: testi dentro i riquadri, titoli dei gruppi liberi, in ogni stato.
            # Il renderer ha già rifatto il layout da solo; qui resta solo ciò che non ha potuto risolvere.
            errors = list(dict.fromkeys([*errors, *(frame.evaluate(_SCHEMA_GEOMETRY_JS) or [])]))
            # Disegni con etichette e linee di richiamo: ogni linea finisce sulla sua parte, senza incroci.
            errors = list(dict.fromkeys([*errors, *(frame.evaluate(_CALLOUT_GEOMETRY_JS) or [])]))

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
        # forma sconosciuta: lo schema vero passa da _build_schema, qui resta solo il modulo HTML generico
        from rt.llm.prompts import ENRICHMENT_BUILDER_MODULES
        module = ENRICHMENT_BUILDER_MODULES["schema"]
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


def visual_judge_enabled(cfg) -> bool:
    """Il controllo visivo è facoltativo e spento finché non gli si assegna un modello in Impostazioni → Modelli."""
    job = cfg.jobs.get("enrichment_judge")
    route = job.primary if job else None
    return bool(route and route.is_configured)


def _build_schema(llm, base_prompt: str, *, lesson_dir: str, unit_id: str, on_check=None,
                  use_visual_judge: bool = False, source: str = "", brief_dict: Optional[dict] = None):
    """Costruttore degli schemi: il modello restituisce una SchemaSpec, RT la rende con rt-schema.js e la controlla.
    Fino a 3 tentativi; a ogni nuovo tentativo il costruttore riceve la specifica precedente e i problemi."""
    from rt.llm.prompts import ENRICHMENT_SCHEMA_SPEC_RULES
    from rt.services.prompt_settings import effective_system

    sys_prompt = effective_system("enrichment_builder_schema_spec") + "\n\n" + ENRICHMENT_SCHEMA_SPEC_RULES
    libs = list(FORM_LIBS["schema"])
    prompt = base_prompt
    best: Optional[tuple[bytes, str, list[str], int]] = None
    attempts_done = 0
    for attempt in (1, 2, 3):
        raise_if_cancelled()
        attempts_done = attempt
        spec = llm.call_structured(
            prompt=prompt,
            system_prompt=sys_prompt,
            response_model=SchemaSpec,
            job_name="enrichment_visualizer",
            unit_id=unit_id,
            lesson_dir=lesson_dir,
        )
        errors = spec.problems()
        candidate_html = standalone(schema_body(spec), libs=libs)
        if on_check:
            on_check()
        candidate_png, check_errors = check_and_snapshot(candidate_html, brief_dict, libs=libs)
        errors = list(dict.fromkeys([*errors, *check_errors]))
        if use_visual_judge and not errors:
            # il controllo visivo serve solo a ciò che i controlli automatici non vedono
            verdict = _run_visual_judge(candidate_png, source, brief_dict, lesson_dir=lesson_dir, unit_id=unit_id)
            if not verdict.ok:
                errors = list(verdict.problems)
        if best is None or len(errors) < len(best[2]):
            best = (candidate_png, candidate_html, errors, attempt)
        if not errors:
            break
        prompt = (
            f"{base_prompt}\n\nSpecifica precedente:\n{json.dumps(spec.model_dump(by_alias=True, exclude_none=True), ensure_ascii=False)}\n\n"
            f"Problemi da correggere:\n" + "\n".join(f"- {e}" for e in errors)
            + "\nRestituisci la specifica completa corretta (etichette più brevi se un testo non trova posto)."
        )
    assert best is not None
    png, html, best_errors, best_attempt = best
    return png, html, {"errors": best_errors, "attempts": attempts_done, "best_attempt": best_attempt}


def generate_media(lesson_dir, element, unit, *, mock=False, on_check=None) -> tuple[str, Optional[str], dict]:
    from rt.llm.client import LLMClient
    from rt.llm.prompts import build_image_prompt

    cfg = load_config()
    use_visual_judge = visual_judge_enabled(cfg)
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
    elif ((brief_dict or {}).get("form") or element.form or "schema") == "schema":
        base_prompt = (
            f"Scheda (brief JSON):\n{json.dumps(brief_dict or {}, ensure_ascii=False, indent=2)}\n\n"
            f"Fonte:\n{source}"
        )
        png, html, check = _build_schema(LLMClient(), base_prompt, lesson_dir=lesson_dir, unit_id=unit["id"],
                                         on_check=on_check, use_visual_judge=use_visual_judge,
                                         source=source, brief_dict=brief_dict)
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
            if use_visual_judge and not errors:
                # un giro del controllo visivo costa: si spende solo se i controlli automatici sono puliti
                verdict = _run_visual_judge(candidate_png, source, brief_dict, lesson_dir=lesson_dir, unit_id=unit["id"])
                if not verdict.ok:
                    errors = list(verdict.problems)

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
