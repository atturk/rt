/**
 * @atomic-editor/editor: nelle tabelle il `|` dentro una formula (`$|x|$`) non divide la cella.
 * Senza, l'ultima colonna sparisce e, modificando una cella qualsiasi, si perde anche dal testo salvato.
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
]

export function tableMath(): Plugin {
  return {
    name: 'rt-table-math',
    enforce: 'pre',
    transform(code, id) {
      if (!/@atomic-editor\/editor\/dist\/table-widget\.js$/.test(id.split('?')[0].replaceAll('\\', '/'))) return null
      for (const { from, to } of FIXES) {
        if (code.split(from).length !== 2) throw new Error('Tabelle: correzione delle formule non applicabile')
        code = code.replace(from, () => to)
      }
      return { code, map: null }
    },
  }
}
