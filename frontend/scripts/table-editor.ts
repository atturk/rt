/**
 * Correzioni alle tabelle di @atomic-editor/editor, che modificando una cella perdeva testo:
 * - il `|` dentro una formula (`$|x|$`) divideva la cella e l'ultima colonna spariva;
 * - dalle formule della cella modificata spariva la barra di `\{`, `\,`, `\|`, `\(`;
 * - lo spazio appena scritto veniva tolto («uno due» diventava «unodue»);
 * - scorrendo lontano dalla cella attiva, il testo scritto finiva sotto la tabella o si perdeva;
 * - l'allineamento delle colonne (`:---:`) tornava a sinistra.
 * Le formule si riconoscono come in rt/core/markdown_render.py. Come per Excalidraw, se una versione
 * nuova cambia quel codice la build si ferma.
 */
import type { Plugin } from 'vite'

const MATH_END = `
function rtMathEnd(src, pos) {
    for (const [opening, closing] of [['$$', '$$'], ['\\\\[', '\\\\]'], ['\\\\(', '\\\\)']]) {
        if (!src.startsWith(opening, pos)) continue;
        const found = src.indexOf(closing, pos + opening.length);
        return found > pos + opening.length ? found + closing.length : -1;
    }
    if (src[pos] !== '$' || !src[pos + 1] || /\\s/.test(src[pos + 1])) return -1;
    for (let end = src.indexOf('$', pos + 1); end > 0; end = src.indexOf('$', end + 1)) {
        if (!/[\\s\\\\]/.test(src[end - 1]) && !/\\d/.test(src[end + 1] ?? '')) return end + 1;
    }
    return -1;
}
`

const FIXES = [
  { from: 'export function splitRowCells(line) {', to: `${MATH_END}export function splitRowCells(line) {` },
  { from: `        const ch = s[i];
`, to: `        const ch = s[i];
        const mathEnd = rtMathEnd(s, i);
        if (mathEnd > 0) {
            buf += s.slice(i, mathEnd);
            i = mathEnd - 1;
            continue;
        }
` },
  { from: `    return text.replace(/\\r?\\n/g, ' ').replace(/(?<!\\\\)\\|/g, '\\\\|');`,
    to: `    const s = text.replace(/\\r?\\n/g, ' ');
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const mathEnd = rtMathEnd(s, i);
        const end = mathEnd > 0 ? mathEnd : s[i] === '\\\\' ? i + 2 : i + 1;
        out += s[i] === '|' ? '\\\\|' : s.slice(i, end);
        i = end - 1;
    }
    return out;` },
  { from: `        // CommonMark backslash escape`, to: `        const mathEnd = rtMathEnd(raw, i);
        if (mathEnd > 0) {
            textBuf += raw.slice(i, mathEnd);
            i = mathEnd;
            continue;
        }
        // CommonMark backslash escape` },
  // Mentre si scrive gli spazi restano tutti, e visibili; nel testo salvato si uniscono.
  { from: `        const raw = (source.textContent ?? '').replace(/\\s+/g, ' ').trim();
        cell.dataset.raw = raw;`,
    to: `        const raw = (source.textContent ?? '').replace(/\\s/g, ' ').replace(/^ | $| (?= )/g, '\\u00a0');
        cell.dataset.raw = raw;` },
  { from: `        refreshCellPreview(cell);
        dispatchModelFromDom(view, cell);`, to: `        refreshCellPreview(cell);
        cell.dataset.raw = raw.replace(/\\s+/g, ' ').trim();
        dispatchModelFromDom(view, cell);` },
  // CodeMirror toglie dalla pagina ciò che esce di vista, ma non il punto in cui sta il suo cursore:
  // con il cursore sulla tabella la cella attiva resta, anche scorrendo lontano.
  { from: `    source.addEventListener('focus', () => updateActiveMarkForSource(source));`,
    to: `    source.addEventListener('focus', () => {
        updateActiveMarkForSource(source);
        const anchor = view.posAtDOM(cell.closest('.cm-atomic-table'));
        const { main } = view.state.selection;
        if (!main.empty || main.head !== anchor) view.dispatch({ selection: { anchor } });
    });` },
  // Inizio e Fine si muovono nella cella invece di scorrere la pagina.
  { from: `        if (event.key === 'Tab' || event.key === 'Enter') {`,
    to: `        if ((event.key === 'Home' || event.key === 'End') && !event.metaKey && !event.ctrlKey && !event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            source.ownerDocument.getSelection()?.modify(event.shiftKey ? 'extend' : 'move', event.key === 'Home' ? 'backward' : 'forward', 'lineboundary');
            updateActiveMarkForSource(source);
            return;
        }
        if (event.key === 'Tab' || event.key === 'Enter') {` },
  { from: `        else if (cursor.name === 'TableRow') {`,
    to: `        else if (cursor.name === 'TableDelimiter') {
            aligns = splitRowCells(state.sliceDoc(cursor.from, cursor.to));
        }
        else if (cursor.name === 'TableRow') {` },
  { from: `    const header = [];
`, to: `    const header = [];
    let aligns = [];
` },
  { from: `        return null;
    return { header, rows };`, to: `        return null;
    return { header, rows, aligns };` },
  { from: `            headerRow.appendChild(makeCell('th', text, view));`,
    to: `            const th = makeCell('th', text, view);
            th.dataset.align = this.model.aligns[headerRow.childElementCount] ?? '---';
            headerRow.appendChild(th);` },
  { from: `.map(readCellSource));
    return { header, rows };`, to: `.map(readCellSource));
    const aligns = Array.from(wrap.querySelectorAll('thead th')).map((th) => th.dataset.align);
    return { header, rows, aligns };` },
  { from: `model.header.map(() => '---').join`, to: `model.header.map((_, c) => model.aligns?.[c] || '---').join` },
  { from: `m.header.splice(col, 0, '');`, to: `m.header.splice(col, 0, '');
            m.aligns.splice(col, 0, '---');` },
  { from: `m.header.splice(col + 1, 0, '');`, to: `m.header.splice(col + 1, 0, '');
            m.aligns.splice(col + 1, 0, '---');` },
  { from: `m.header.splice(col, 1);`, to: `m.header.splice(col, 1);
            m.aligns.splice(col, 1);` },
]

export function tableEditor(): Plugin {
  return {
    name: 'rt-table-editor',
    enforce: 'pre',
    transform(code, id) {
      if (!/@atomic-editor\/editor\/dist\/table-widget\.js$/.test(id.split('?')[0].replaceAll('\\', '/'))) return null
      for (const { from, to } of FIXES) {
        if (code.split(from).length !== 2) throw new Error(`Tabelle: correzione non applicabile: ${from}`)
        code = code.replace(from, () => to)
      }
      return { code, map: null }
    },
  }
}
