/* rt-schema.js — renderer fisso per gli schemi di RT (prototipo).
 * Il modello scrive solo la specifica (nodi, archi, gruppi, viste, passi, dettagli);
 * layout (dagre), stile chiaro/scuro, evidenziazioni, passi e pannello dettagli sono qui.
 * Richiede window.dagre. Espone window.RTSchema.mount(container, spec) -> api.
 */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const KINDS = ["condizione", "entita", "agente", "processo", "effetto", "esito", "protezione", "nota"];
  const KIND_LABEL = {
    condizione: "Condizione", entita: "Sostanza / grandezza", agente: "Enzima / agente",
    processo: "Processo", effetto: "Effetto", esito: "Esito", protezione: "Difesa / compenso", nota: "Nota",
  };
  const EDGE_KINDS = ["trasforma", "causa", "favorisce", "riduce", "consuma", "collega"];
  const EDGE_LABEL = {
    trasforma: "si trasforma in", causa: "porta a", favorisce: "favorisce", riduce: "riduce / inibisce",
    consuma: "consuma", collega: "collegato a",
  };

  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function h(tag, attrs, parent, text) {
    const e = document.createElement(tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }

  // Misure: testo reale in un SVG nascosto con le stesse classi del disegno (font, corpo, peso,
  // maiuscolo, spaziatura arrivano dal CSS), così misura e resa non possono divergere.
  function measurer(container) {
    const svg = el("svg", { "aria-hidden": "true", width: 1, height: 1, class: "rts-measure" });
    svg.style.cssText = "position:absolute;left:-10000px;top:0;visibility:hidden;overflow:visible";
    container.appendChild(svg);
    const cache = new Map();
    function box(text, cls, wrapCls) {
      const key = wrapCls + "|" + cls + "|" + text;
      let r = cache.get(key);
      if (r) return r;
      const g = el("g", { class: wrapCls }, svg);
      const t = el("text", { x: 0, y: 0, class: cls }, g);
      t.textContent = text || "Hg";
      const bb = t.getBBox();
      r = { w: text ? bb.width : 0, h: bb.height, asc: -bb.y };
      g.remove();
      cache.set(key, r);
      return r;
    }
    return { box, reset() { cache.clear(); } };
  }
  function wrapText(M, text, cls, wrapCls, maxW) {
    const words = String(text || "").split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = "";
    for (const w of words) {
      const t = cur ? cur + " " + w : w;
      if (!cur || M.box(t, cls, wrapCls).w <= maxW) cur = t;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return { lines, w: Math.max(0, ...lines.map((l) => M.box(l, cls, wrapCls).w)) };
  }

  // Spaziature fisse (px nello spazio del disegno): aderenti al testo, nessun margine «di sicurezza».
  const PAD_X = 12, PAD_Y = 7, SUB_GAP = 2, NODE_MAX = 170, NOTE_MAX = 200, NODE_MIN_W = 64;
  const EL_PAD_X = 6, EL_PAD_Y = 3, EL_MAX = 180;
  const GL_PAD_X = 10, GL_PAD_T = 6, GL_PAD_B = 6;
  const TOL = 2; // distanza minima testo-bordo verificata dopo il disegno

  // Catmull-Rom -> Bézier attraverso i punti di dagre.
  function smoothPath(pts) {
    if (pts.length < 2) return "";
    let d = `M${pts[0].x},${pts[0].y}`;
    if (pts.length === 2) return d + `L${pts[1].x},${pts[1].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
      d += `C${c1x},${c1y} ${c2x},${c2y} ${p2.x},${p2.y}`;
    }
    return d;
  }

  function validate(spec) {
    const errors = [];
    const ids = new Set();
    (spec.nodes || []).forEach((n) => {
      if (!n.id) errors.push("nodo senza id");
      if (ids.has(n.id)) errors.push(`id ripetuto: ${n.id}`);
      ids.add(n.id);
      if (n.kind && !KINDS.includes(n.kind)) errors.push(`tipo di nodo sconosciuto: ${n.kind}`);
    });
    const gids = new Set((spec.groups || []).map((g) => g.id));
    (spec.nodes || []).forEach((n) => { if (n.group && !gids.has(n.group)) errors.push(`gruppo sconosciuto: ${n.group}`); });
    const eids = new Set();
    (spec.edges || []).forEach((e, i) => {
      if (!e.id) e.id = `e${i + 1}`;
      if (eids.has(e.id)) errors.push(`id arco ripetuto: ${e.id}`);
      eids.add(e.id);
      if (!ids.has(e.from)) errors.push(`arco ${e.id}: nodo di partenza sconosciuto ${e.from}`);
      if (!ids.has(e.to)) errors.push(`arco ${e.id}: nodo di arrivo sconosciuto ${e.to}`);
      if (e.kind && !EDGE_KINDS.includes(e.kind)) errors.push(`tipo di arco sconosciuto: ${e.kind}`);
    });
    [...(spec.views || []), ...(spec.steps || [])].forEach((v) => {
      (v.nodes || []).forEach((x) => { if (!ids.has(x)) errors.push(`«${v.label}»: nodo sconosciuto ${x}`); });
      (v.edges || []).forEach((x) => { if (!eids.has(x)) errors.push(`«${v.label}»: arco sconosciuto ${x}`); });
    });
    return errors;
  }

  function cubicSamples(pts) {
    // stessi punti di controllo di smoothPath, campionati per i controlli di collisione
    const out = [];
    if (pts.length < 2) return out;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1 = pts.length === 2 ? p1 : { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
      const c2 = pts.length === 2 ? p2 : { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
      const n = Math.max(8, Math.ceil((Math.hypot(c1.x - p1.x, c1.y - p1.y) + Math.hypot(c2.x - c1.x, c2.y - c1.y) + Math.hypot(p2.x - c2.x, p2.y - c2.y)) / 2));
      for (let k = 0; k <= n; k++) {
        const t = k / n, u = 1 - t;
        out.push({
          x: u * u * u * p1.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p2.x,
          y: u * u * u * p1.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p2.y,
        });
      }
    }
    return out;
  }
  const hits = (a, b, m) => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
  const inside = (p, r, m) => p.x > r.x - m && p.x < r.x + r.w + m && p.y > r.y - m && p.y < r.y + r.h + m;

  function mount(container, spec) {
    const errors = validate(spec);
    container.classList.add("rts");
    if (errors.length) {
      // Errore visibile e anche in console: il controllo automatico lo raccoglie.
      console.error("RTSchema: " + errors.join("; "));
    }
    const nodes = spec.nodes || [], edges = spec.edges || [], groups = spec.groups || [];
    const views = spec.views || [];
    const steps = spec.steps || [];

    // --- comandi
    const bar = h("div", { class: "rts-bar" }, container);
    const caption = h("div", { class: "rts-caption", role: "status", "aria-live": "polite" });
    const wrapEl = h("div", { class: "rts-canvas" }, container);
    const M = measurer(container);

    // Varianti di sottotitolo per nodo: base + ogni set di viste/passi (con lo stato, che può cambiare il peso).
    const subVariants = {};
    nodes.forEach((n) => { subVariants[n.id] = [{ sub: n.sub || "", state: "" }]; });
    [...views, ...steps].forEach((v) => {
      for (const id in v.set || {}) {
        if (!subVariants[id]) continue;
        const st = v.set[id] || {};
        subVariants[id].push({ sub: st.sub != null ? st.sub : nodes.find((x) => x.id === id).sub || "", state: st.state || "" });
      }
    });

    let nodeBox = {}, edgeBox = {}, metrics = null, extra = {};
    function measureAll() {
      const t = M.box("", "rts-node-label", "rts-node"), s = M.box("", "rts-node-sub", "rts-node");
      const em = M.box("", "rts-elabel-main", "rts-elabel"), es = M.box("", "rts-elabel-sub", "rts-elabel");
      const gl = M.box("", "rts-group-label", "rts-glabel");
      metrics = { t, s, em, es, gl };
      nodeBox = {};
      nodes.forEach((n) => {
        const kind = n.kind || "processo";
        const wc = `rts-node rts-k-${kind}`;
        const maxW = kind === "nota" ? NOTE_MAX : NODE_MAX;
        const title = wrapText(M, n.label, "rts-node-label", wc, maxW);
        let subW = 0, subLines = 0;
        const subs = {};
        subVariants[n.id].forEach((v) => {
          if (!v.sub) return;
          const r = wrapText(M, v.sub, "rts-node-sub", `${wc} st-${v.state || "normale"}`, maxW);
          subs[v.sub + "|" + v.state] = r.lines;
          subW = Math.max(subW, r.w);
          subLines = Math.max(subLines, r.lines.length);
        });
        const ex = extra[n.id] || { w: 0, h: 0 };
        const w = Math.max(NODE_MIN_W, Math.ceil(Math.max(title.w, subW)) + 2 * PAD_X) + ex.w;
        const hh = Math.ceil(2 * PAD_Y + title.lines.length * t.h + (subLines ? SUB_GAP + subLines * s.h : 0)) + ex.h;
        nodeBox[n.id] = { title: title.lines, subs, w, h: hh, maxW, wc };
      });
      edgeBox = {};
      edges.forEach((e) => {
        const parts = [];
        if (e.label) wrapText(M, e.label, "rts-elabel-main", "rts-elabel", EL_MAX).lines.forEach((l) => parts.push({ l, cls: "rts-elabel-main", m: em }));
        if (e.sub) wrapText(M, e.sub, "rts-elabel-sub", "rts-elabel", EL_MAX).lines.forEach((l) => parts.push({ l, cls: "rts-elabel-sub", m: es }));
        if (!parts.length) return;
        const w = Math.ceil(Math.max(...parts.map((p) => M.box(p.l, p.cls, "rts-elabel").w))) + 2 * EL_PAD_X;
        const hh = Math.ceil(parts.reduce((a, p) => a + p.m.h, 0)) + 2 * EL_PAD_Y;
        edgeBox[e.id] = { parts, w, h: hh };
      });
    }

    // labelNodes: gruppi il cui titolo non trova posto libero nella fascia in alto; il titolo diventa un
    // nodo invisibile del layout, così dagre instrada le frecce attorno a lui.
    function layoutFor(dir, labelNodes) {
      const g = new dagre.graphlib.Graph({ compound: true, multigraph: true });
      g.setGraph({ rankdir: dir, nodesep: dir === "LR" ? 26 : 34, ranksep: dir === "LR" ? 64 : 54, edgesep: 14, marginx: 12, marginy: 12 });
      g.setDefaultEdgeLabel(() => ({}));
      groups.forEach((gr) => g.setNode("grp:" + gr.id, { isGroup: true }));
      nodes.forEach((n) => {
        g.setNode(n.id, { width: nodeBox[n.id].w, height: nodeBox[n.id].h });
        if (n.group) g.setParent(n.id, "grp:" + n.group);
      });
      edges.forEach((e) => {
        if (!g.hasNode(e.from) || !g.hasNode(e.to)) return;
        const b = edgeBox[e.id];
        g.setEdge(e.from, e.to, { width: b ? b.w : 0, height: b ? b.h : 0, labelpos: "c", id: e.id }, e.id);
      });
      (labelNodes || []).forEach((gid) => {
        const gr = groups.find((x) => x.id === gid);
        const wr = wrapText(M, gr.label, "rts-group-label", "rts-glabel", NODE_MAX);
        const lid = "gl:" + gid;
        g.setNode(lid, { width: Math.ceil(wr.w), height: Math.ceil(wr.lines.length * metrics.gl.h) });
        g.setParent(lid, "grp:" + gid);
        const kids = nodes.filter((n) => n.group === gid).map((n) => n.id);
        const inner = new Set(edges.filter((e) => kids.includes(e.from) && kids.includes(e.to)).map((e) => e.to));
        kids.filter((k) => !inner.has(k)).forEach((k, i) => g.setEdge(lid, k, { width: 0, height: 0, minlen: 1, weight: 1 }, `gl:${gid}:${i}`));
      });
      dagre.layout(g);
      const G = toGeometry(g);
      (labelNodes || []).forEach((gid) => { const d = g.node("gl:" + gid); G.labelNodes[gid] = { x: d.x - d.width / 2, y: d.y - d.height / 2, w: d.width, h: d.height }; });
      return G;
    }

    // Geometria piana (rettangoli in coordinate d'angolo) su cui lavorano riserva etichette e controlli.
    function toGeometry(g) {
      const G = { W: g.graph().width, H: g.graph().height, nodes: {}, edges: {}, groups: {}, labelNodes: {}, glabels: {} };
      nodes.forEach((n) => { const d = g.node(n.id); G.nodes[n.id] = { x: d.x - d.width / 2, y: d.y - d.height / 2, w: d.width, h: d.height }; });
      edges.forEach((e) => {
        const d = g.edge({ v: e.from, w: e.to, name: e.id });
        if (!d) return;
        G.edges[e.id] = { points: d.points.map((p) => ({ x: p.x, y: p.y })), label: edgeBox[e.id] ? { x: d.x - d.width / 2, y: d.y - d.height / 2, w: d.width, h: d.height } : null };
      });
      groups.forEach((gr) => { const d = g.node("grp:" + gr.id); if (d) G.groups[gr.id] = { x: d.x - d.width / 2, y: d.y - d.height / 2, w: d.width, h: d.height }; });
      return G;
    }

    // Inserisce d px di spazio sotto la retta y=line (o a destra di x=line): tutto ciò che ha il centro oltre
    // la retta trasla, i gruppi che la attraversano si allungano. Una traslazione uniforme di un semipiano
    // non crea sovrapposizioni nuove.
    function insertSpace(G, axis, line, d) {
      const P = axis === "y" ? "y" : "x", S = axis === "y" ? "h" : "w";
      const mv = (r) => { if (r[P] + r[S] / 2 > line) r[P] += d; };
      Object.values(G.nodes).forEach(mv);
      Object.values(G.edges).forEach((e) => { e.points.forEach((p) => { if (p[P] > line) p[P] += d; }); if (e.label) mv(e.label); });
      Object.values(G.labelNodes).forEach(mv);
      const fixedLabels = new Set(Object.values(G.labelNodes));
      Object.values(G.glabels).forEach((l) => { if (l.box && !fixedLabels.has(l.box)) mv(l.box); });
      Object.values(G.groups).forEach((r) => { if (r[P] > line) r[P] += d; else if (r[P] + r[S] > line) r[S] += d; });
      if (axis === "y") G.H += d; else G.W += d;
    }

    // Titolo del gruppo: fascia riservata in alto nel riquadro e prima posizione libera (da sinistra) da
    // frecce, etichette e nodi; se la fascia alta è attraversata, fascia in basso. I gruppi già risolti
    // come nodo del layout usano quella posizione.
    function placeGroupLabels(G) {
      const order = groups.filter((gr) => G.groups[gr.id]).sort((a, b) => G.groups[a.id].y - G.groups[b.id].y);
      const labels = G.glabels;
      const kidsOf = (gid) => nodes.filter((n) => n.group === gid).map((n) => G.nodes[n.id]);
      order.forEach((gr) => {
        const r = G.groups[gr.id];
        const ln = G.labelNodes[gr.id];
        if (ln) {
          const wr = wrapText(M, gr.label, "rts-group-label", "rts-glabel", NODE_MAX);
          labels[gr.id] = { lines: wr.lines, w: ln.w, h: ln.h, box: ln };
          return;
        }
        const longest = Math.max(...String(gr.label || "").split(/\s+/).map((w) => M.box(w, "rts-group-label", "rts-glabel").w), 0);
        if (longest + 2 * GL_PAD_X > r.w) insertSpace(G, "x", r.x + r.w - 0.5, Math.ceil(longest + 2 * GL_PAD_X - r.w));
        const wr = wrapText(M, gr.label, "rts-group-label", "rts-glabel", r.w - 2 * GL_PAD_X);
        const band = Math.ceil(GL_PAD_T + wr.lines.length * metrics.gl.h + GL_PAD_B);
        const top = Math.min(...kidsOf(gr.id).map((k) => k.y), r.y + r.h);
        if (top - r.y < band) insertSpace(G, "y", r.y + 0.5, Math.ceil(band - (top - r.y)));
        labels[gr.id] = { lines: wr.lines, w: Math.ceil(wr.w), h: Math.ceil(wr.lines.length * metrics.gl.h), band };
      });
      const free = (box) => !Object.values(G.edges).some((e) => cubicSamples(e.points).some((p) => inside(p, box, 3)))
        && !Object.values(G.edges).some((e) => e.label && hits(e.label, box, 2))
        && !Object.values(G.nodes).some((n) => hits(n, box, 2))
        && !Object.values(labels).some((o) => o.box && o.box !== box && hits(o.box, box, 2));
      const slide = (r, L, y) => {
        for (let x = r.x + GL_PAD_X; x <= r.x + r.w - GL_PAD_X - L.w + 0.01; x += 2) { const b = { x, y, w: L.w, h: L.h }; if (free(b)) return b; }
        return null;
      };
      order.forEach((gr) => {
        const r = G.groups[gr.id], L = labels[gr.id];
        if (G.labelNodes[gr.id]) { L.clear = free(L.box); return; }
        let pick = slide(r, L, r.y + GL_PAD_T);
        if (!pick) {
          const bottom = Math.max(...kidsOf(gr.id).map((k) => k.y + k.h), r.y);
          const gap = r.y + r.h - bottom;
          const d = gap < L.band ? Math.ceil(L.band - gap) : 0;
          if (d) insertSpace(G, "y", bottom + 0.5, d);
          pick = slide(r, L, r.y + r.h - GL_PAD_B - L.h);
          if (!pick && d) insertSpace(G, "y", bottom + 0.5, -d); // nessun vantaggio: inversa esatta
        }
        L.clear = !!pick;
        L.box = pick || { x: G.groups[gr.id].x + GL_PAD_X, y: G.groups[gr.id].y + GL_PAD_T, w: L.w, h: L.h };
      });
      return labels;
    }

    const avail = () => Math.max(320, container.clientWidth || 1000);
    let dir = spec.direction === "TB" || spec.direction === "LR" ? spec.direction : null;
    let G = null, groupLabels = {}, svg = null;
    const nodeEls = {}, edgeEls = {};

    function layout() {
      let A = layoutFor(dir || "LR");
      if (!dir) {
        const B = layoutFor("TB");
        const sc = (x) => Math.min(1, avail() / x.W);
        if (sc(B) > sc(A) + 0.05) { A = B; dir = "TB"; } else dir = "LR";
      }
      G = A;
      groupLabels = placeGroupLabels(G);
      const blocked = Object.keys(groupLabels).filter((k) => !groupLabels[k].clear);
      if (blocked.length) {
        // ultima risorsa senza LLM: titolo come nodo del layout; si tiene solo se non gonfia il disegno
        const B = layoutFor(dir, blocked);
        const LB = placeGroupLabels(B);
        const still = Object.keys(LB).filter((k) => !LB[k].clear).length;
        if (still < blocked.length && B.W * B.H <= 1.3 * G.W * G.H) { G = B; groupLabels = LB; }
      }
    }

    function drawNodeText(id, sub, state) {
      const nEl = nodeEls[id], r = G.nodes[id], b = nodeBox[id], m = metrics;
      nEl.querySelectorAll("text").forEach((t) => t.remove());
      const subLines = sub ? b.subs[sub + "|" + (state || "")] || b.subs[sub + "|"] || wrapText(M, sub, "rts-node-sub", `${b.wc} st-${state || "normale"}`, b.maxW).lines : [];
      const block = b.title.length * m.t.h + (subLines.length ? SUB_GAP + subLines.length * m.s.h : 0);
      let y = r.y + (r.h - block) / 2;
      const cx = r.x + r.w / 2;
      b.title.forEach((l) => { const t = el("text", { x: cx, y: y + m.t.asc, class: "rts-node-label" }, nEl); t.textContent = l; y += m.t.h; });
      if (subLines.length) y += SUB_GAP;
      subLines.forEach((l) => { const t = el("text", { x: cx, y: y + m.s.asc, class: "rts-node-sub" }, nEl); t.textContent = l; y += m.s.h; });
    }

    function draw() {
      wrapEl.innerHTML = "";
      for (const k in nodeEls) delete nodeEls[k];
      for (const k in edgeEls) delete edgeEls[k];
      const gw = G.W, gh = G.H;
      svg = el("svg", { viewBox: `0 0 ${gw} ${gh}`, role: "img", "aria-label": spec.title || "Schema", class: "rts-svg" }, wrapEl);
      svg.style.maxWidth = Math.max(gw, 320) + "px";
      if (gw * 0.75 > avail()) { svg.style.width = Math.round(gw * 0.75) + "px"; svg.style.maxWidth = "none"; }
      const defs = el("defs", {}, svg);
      ["base", "hot"].forEach((v) => {
        const mk = el("marker", { id: `rts-arrow-${v}`, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 11, markerHeight: 11, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" }, defs);
        el("path", { d: "M0,0 L10,5 L0,10 z", class: `rts-arrowhead rts-arrowhead-${v}` }, mk);
        const t = el("marker", { id: `rts-bar-${v}`, viewBox: "0 0 10 10", refX: 8, refY: 5, markerWidth: 13, markerHeight: 13, markerUnits: "userSpaceOnUse", orient: "auto" }, defs);
        el("path", { d: "M8,0 L8,10", class: `rts-barhead rts-barhead-${v}`, "stroke-width": 2.4 }, t);
      });
      const layerGroups = el("g", { class: "rts-groups" }, svg);
      const layerEdges = el("g", { class: "rts-edges" }, svg);
      const layerNodes = el("g", { class: "rts-nodes" }, svg);
      const layerLabels = el("g", { class: "rts-elabels" }, svg);
      // i titoli dei gruppi stanno sopra le frecce: se una freccia passa comunque, scorre sotto l'alone
      const layerGLabels = el("g", { class: "rts-glabels" }, svg);

      groups.forEach((gr) => {
        const r = G.groups[gr.id];
        if (!r) return;
        const gg = el("g", { class: "rts-group", "data-id": gr.id }, layerGroups);
        el("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 10 }, gg);
        const L = groupLabels[gr.id];
        const lg = el("g", { class: "rts-glabel", "data-id": gr.id }, layerGLabels);
        L.lines.forEach((l, i) => {
          const t = el("text", { x: L.box.x, y: L.box.y + metrics.gl.asc + i * metrics.gl.h, class: "rts-group-label" }, lg);
          t.textContent = l;
        });
      });

      edges.forEach((e) => {
        const ge = G.edges[e.id];
        if (!ge) return;
        const kind = e.kind || "causa";
        const gEl = el("g", { class: `rts-edge rts-edge-${kind}`, "data-id": e.id }, layerEdges);
        const d = smoothPath(ge.points);
        el("path", { d, class: "rts-edge-hit" }, gEl);
        el("path", { d, class: "rts-edge-line", "marker-end": `url(#rts-${kind === "riduce" ? "bar" : "arrow"}-base)` }, gEl);
        edgeEls[e.id] = gEl;
        const b = edgeBox[e.id];
        if (b && ge.label) {
          const r = ge.label;
          const lg = el("g", { class: "rts-elabel", "data-id": e.id }, layerLabels);
          el("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 5 }, lg);
          let y = r.y + EL_PAD_Y;
          b.parts.forEach((p) => {
            const t = el("text", { x: r.x + r.w / 2, y: y + p.m.asc, class: p.cls }, lg);
            t.textContent = p.l;
            y += p.m.h;
          });
          gEl._label = lg;
        }
        if (e.detail) {
          gEl.setAttribute("tabindex", "0");
          gEl.setAttribute("role", "button");
          gEl.setAttribute("aria-label", `${e.label || EDGE_LABEL[kind]}: dettagli`);
          const sel = () => select({ type: "edge", item: e });
          gEl.addEventListener("click", sel);
          gEl.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); sel(); } });
          if (gEl._label) gEl._label.addEventListener("click", sel);
        }
      });

      nodes.forEach((n) => {
        const r = G.nodes[n.id];
        const kind = n.kind || "processo";
        const nEl = el("g", { class: `rts-node rts-k-${kind}`, "data-id": n.id }, layerNodes);
        el("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: kind === "entita" ? Math.min(14, r.h / 2) : 8 }, nEl);
        nodeEls[n.id] = nEl;
        drawNodeText(n.id, n.sub || "", "");
        if (n.detail) {
          nEl.setAttribute("tabindex", "0");
          nEl.setAttribute("role", "button");
          nEl.setAttribute("aria-label", `${n.label}: dettagli`);
          el("circle", { cx: r.x + r.w - 5, cy: r.y + 5, r: 2.5, class: "rts-has-detail" }, nEl);
          const sel = () => select({ type: "node", item: n });
          nEl.addEventListener("click", sel);
          nEl.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); sel(); } });
        }
      });
    }

    // Dopo il disegno: ogni testo deve stare nel suo riquadro con TOL px. Se un motore allarga il testo
    // (WebKit con SVG scalato) il nodo cresce dello scarto misurato e si rifà il layout, senza margini fissi.
    function overflow() {
      const need = {};
      for (const id in nodeEls) {
        const r = G.nodes[id];
        const variants = subVariants[id];
        variants.forEach((v) => {
          drawNodeText(id, v.sub, v.state);
          nodeEls[id].classList.toggle("st-alto", v.state === "alto");
          nodeEls[id].querySelectorAll("text").forEach((t) => {
            const bb = t.getBBox();
            const dw = Math.max(0, r.x + TOL - bb.x, bb.x + bb.width - (r.x + r.w - TOL));
            const dh = Math.max(0, r.y + TOL - bb.y, bb.y + bb.height - (r.y + r.h - TOL));
            if (dw || dh) need[id] = { w: Math.max((need[id] || {}).w || 0, Math.ceil(2 * dw)), h: Math.max((need[id] || {}).h || 0, Math.ceil(2 * dh)) };
          });
          nodeEls[id].classList.remove("st-alto");
        });
      }
      return need;
    }
    function build() {
      for (let pass = 0; pass < 3; pass++) {
        measureAll();
        layout();
        draw();
        const need = overflow();
        if (!Object.keys(need).length) break;
        for (const id in need) {
          const ex = extra[id] || { w: 0, h: 0 };
          extra[id] = { w: ex.w + need[id].w, h: ex.h + need[id].h };
        }
      }
      render();
      if (state.selected) select(state.selected);
    }

    // --- legenda (solo tipi usati)
    const legendHost = h("div", {}, container);
    const usedKinds = [...new Set(nodes.map((n) => n.kind || "processo"))].filter((k) => k !== "nota");
    const usedEdges = [...new Set(edges.map((e) => e.kind || "causa"))];
    if (spec.legend !== false && (usedKinds.length > 1 || usedEdges.length > 1)) {
      const lg = h("div", { class: "rts-legend" }, legendHost);
      usedKinds.forEach((k) => { const s = h("span", { class: `rts-leg rts-k-${k}` }, lg); h("i", {}, s); s.appendChild(document.createTextNode((spec.kind_labels || {})[k] || KIND_LABEL[k])); });
      if (usedEdges.length > 1) usedEdges.forEach((k) => {
        const s = h("span", { class: `rts-leg-e rts-edge-${k}` }, lg);
        const sv = el("svg", { width: 30, height: 10, viewBox: "0 0 30 10" }, s);
        el("path", { d: "M1,5 L27,5", class: "rts-edge-line", "marker-end": `url(#rts-${k === "riduce" ? "bar" : "arrow"}-base)` }, sv);
        s.appendChild(document.createTextNode((spec.edge_labels || {})[k] || EDGE_LABEL[k]));
      });
    }

    const detail = h("div", { class: "rts-detail", hidden: "" }, container);
    container.appendChild(caption);

    // --- stato
    let state = { view: null, step: -1, selected: null };
    function applySet(set) {
      set = set || {};
      for (const id in nodeEls) {
        const st = set[id] || {};
        const n = nodeEls[id];
        n.classList.remove("st-alto", "st-basso", "st-spento", "st-normale");
        if (st.state) n.classList.add("st-" + st.state);
        const base = (nodes.find((x) => x.id === id) || {}).sub || "";
        drawNodeText(id, st.sub != null ? st.sub : base, st.state || "");
      }
      for (const id in edgeEls) {
        const st = set[id] || {};
        edgeEls[id].classList.remove("st-forte", "st-debole", "st-spento");
        if (st.state) edgeEls[id].classList.add("st-" + st.state);
      }
    }
    function setActive(N0, E0, fresh) {
      const N = new Set(N0 || []), E = new Set(E0 || []), F = new Set(fresh || []);
      const on = N.size + E.size > 0 && N.size + E.size < Object.keys(nodeEls).length + Object.keys(edgeEls).length;
      svg.classList.toggle("rts-focus", on);
      for (const id in nodeEls) {
        nodeEls[id].classList.toggle("is-on", N.has(id));
        nodeEls[id].classList.toggle("is-new", F.has(id));
      }
      for (const id in edgeEls) {
        const a = E.has(id);
        edgeEls[id].classList.toggle("is-on", a);
        edgeEls[id].classList.toggle("is-new", F.has(id));
        const line = edgeEls[id].querySelector(".rts-edge-line");
        const kind = (edges.find((x) => x.id === id) || {}).kind;
        line.setAttribute("marker-end", `url(#rts-${kind === "riduce" ? "bar" : "arrow"}-${a ? "hot" : "base"})`);
        if (edgeEls[id]._label) edgeEls[id]._label.classList.toggle("is-on", a);
      }
    }
    function render() {
      viewBtns.forEach((b, i) => b.setAttribute("aria-pressed", String(state.view === i)));
      if (allBtn) allBtn.setAttribute("aria-pressed", String(state.view == null && state.step < 0));
      if (state.view != null && state.view >= 0) {
        const v = views[state.view];
        applySet(v.set);
        setActive(v.nodes, v.edges, []);
        caption.textContent = v.caption || "";
      } else if (state.step >= 0) {
        const N = [], E = [];
        for (let i = 0; i <= state.step; i++) { N.push(...(steps[i].nodes || [])); E.push(...(steps[i].edges || [])); }
        const cur = steps[state.step];
        const S = {};
        for (let i = 0; i <= state.step; i++) Object.assign(S, steps[i].set || {});
        applySet(S);
        setActive(N, E, [...(cur.nodes || []), ...(cur.edges || [])]);
        caption.textContent = cur.caption || "";
      } else {
        applySet(null);
        setActive([], [], []);
        caption.textContent = spec.caption || "";
      }
      if (stepUI) {
        stepUI.count.textContent = state.step >= 0 ? `Passo ${state.step + 1} di ${steps.length}${steps[state.step].label ? " · " + steps[state.step].label : ""}` : `${steps.length} passi`;
        stepUI.prev.disabled = state.step < 0;
        stepUI.next.disabled = state.step >= steps.length - 1;
      }
    }
    function select(sel) {
      state.selected = sel;
      for (const id in nodeEls) nodeEls[id].classList.toggle("is-sel", !!sel && sel.type === "node" && sel.item.id === id);
      for (const id in edgeEls) edgeEls[id].classList.toggle("is-sel", !!sel && sel.type === "edge" && sel.item.id === id);
      if (!sel) { detail.hidden = true; return; }
      detail.hidden = false;
      detail.innerHTML = "";
      const it = sel.item;
      h("strong", {}, detail, it.label || EDGE_LABEL[it.kind || "causa"]);
      h("p", {}, detail, it.detail);
      const close = h("button", { type: "button", class: "rts-close", "aria-label": "Chiudi dettagli" }, detail, "×");
      close.addEventListener("click", () => select(null));
    }

    const viewBtns = [];
    let allBtn = null;
    if (views.length) {
      const seg = h("div", { class: "rts-seg", role: "group", "aria-label": spec.views_label || "Viste" }, bar);
      const all = h("button", { type: "button", class: "rts-btn", "aria-pressed": "true" }, seg, spec.all_label || "Tutto");
      allBtn = all;
      all.addEventListener("click", () => { state = { ...state, view: null, step: -1 }; render(); });
      views.forEach((v, i) => {
        const b = h("button", { type: "button", class: "rts-btn", "aria-pressed": "false" }, seg, v.label);
        b.addEventListener("click", () => { state = { ...state, view: state.view === i ? null : i, step: -1 }; render(); });
        viewBtns.push(b);
      });
    }
    let stepUI = null;
    if (steps.length) {
      const sg = h("div", { class: "rts-steps", role: "group", "aria-label": spec.steps_label || "Passi" }, bar);
      const prev = h("button", { type: "button", class: "rts-btn", "aria-label": "Passo precedente" }, sg, "‹ Indietro");
      const count = h("span", { class: "rts-count" }, sg);
      const next = h("button", { type: "button", class: "rts-btn rts-primary", "aria-label": "Passo successivo" }, sg, "Avanti ›");
      prev.addEventListener("click", () => { state = { ...state, view: null, step: Math.max(-1, state.step - 1) }; render(); });
      next.addEventListener("click", () => { state = { ...state, view: null, step: Math.min(steps.length - 1, state.step + 1) }; render(); });
      stepUI = { prev, next, count };
    }
    if (!views.length && !steps.length) bar.remove();
    build();

    // Font pronti o larghezza cambiata (la scala del SVG cambia la resa del testo in WebKit): rimisura e,
    // solo se un testo non sta più nel suo riquadro, rifà il layout.
    const recheck = () => { M.reset(); const before = JSON.stringify(nodeBox); measureAll(); if (JSON.stringify(nodeBox) !== before || Object.keys(overflow()).length) build(); else render(); };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(recheck);
    if (window.ResizeObserver) {
      let lastW = container.clientWidth, timer = null;
      new ResizeObserver(() => {
        if (Math.abs(container.clientWidth - lastW) < 8) return;
        lastW = container.clientWidth;
        clearTimeout(timer);
        timer = setTimeout(recheck, 120);
      }).observe(container);
    }

    return {
      errors,
      get groupLabelsClear() { return Object.fromEntries(Object.entries(groupLabels).map(([k, v]) => [k, v.clear])); },
      highlight(n, e) { state = { view: null, step: -1, selected: state.selected }; setActive(n, e, []); },
      reset() { state = { view: null, step: -1, selected: null }; select(null); render(); },
      select(id) { const n = nodes.find((x) => x.id === id); if (n) select({ type: "node", item: n }); },
    };
  }

  window.RTSchema = { mount, validate, KINDS, EDGE_KINDS };
})();
