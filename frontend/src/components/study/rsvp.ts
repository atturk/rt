/**
 * Logica della lettura veloce (4.2.2, task V1), senza DOM tranne `readUnitWords`.
 * Una parola è *normale* o *fine frase*: con "Virgola come pausa piena" anche , ; : chiudono.
 */
import type { RsvpPreference } from '@/lib/studyPrefs'

export type Formula = { html: string; tex: string; complex: boolean }
export type Word = { text: string; para: number; math?: Formula; hl?: number; lastPiece?: boolean; node?: Node; offset?: number }
/** Pezzo del Contesto: una parola letta (index) o un elemento saltato (formula, immagine, tabella). */
export type ContextPiece = { text: string; index: number | null; math?: Formula; hl?: number }

const SENTENCE_END = /[.!?…]["'»”’)\]]*$/
const SOFT_END = /[,;:]["'»”’)\]]*$/
const ORP_SHARE = { prima: 0.25, bilanciata: 0.35, dopo: 0.5 } as const
export const MIN_WPM = 100
export const MAX_WPM = 900

/** Divide un testo in parole (spazi, a capo), senza parole vuote. */
export function splitWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean)
}

export function endsSentence(word: string): boolean {
  return SENTENCE_END.test(word)
}

/** Seconda forma di parola: fine frase, o virgola/punto e virgola/due punti con l'opzione. */
export function isFullStop(word: string, comma: boolean): boolean {
  return endsSentence(word) || (comma && SOFT_END.test(word))
}

/** Lettere e cifre della parola, senza punteggiatura. */
function letters(word: string): number {
  return word.replace(/[^\p{L}\p{N}]/gu, '').length
}

/** Indice della lettera di fuoco: 25/35/50 % delle lettere, punteggiatura iniziale esclusa. */
export function focusIndex(word: string, orp: RsvpPreference['orp']): number {
  const lead = word.length - word.replace(/^[^\p{L}\p{N}]+/u, '').length
  const core = word.slice(lead)
  const count = core.replace(/[^\p{L}\p{N}].*$/su, '').length || core.length
  return Math.min(word.length - 1, lead + Math.max(0, Math.round((count - 1) * ORP_SHARE[orp])))
}

/** Durata di una parola in ms. `ramp` (5…1) rallenta le prime parole dopo play. */
export function wordDelay(word: string | Word, prefs: Pick<RsvpPreference, 'wpm' | 'pauseMs' | 'comma'> & Partial<Pick<RsvpPreference, 'formulaPause' | 'formulaMs' | 'slowHighlights'>>, ramp = 0): number {
  const entry = typeof word === 'string' ? { text: word, para: 0 } : word
  let ms = 60000 / prefs.wpm
  if (entry.math) {
    if (entry.math.complex && prefs.formulaPause !== 'standard') {
      const metrics = formulaMetrics(entry.math.tex)
      ms = prefs.formulaPause === 'personalizzata' ? prefs.formulaMs ?? 2000
        : ms * (1 + 0.25 * metrics.atoms + 1.5 * metrics.structures)
    }
  } else {
    const count = letters(entry.text)
    if (count > 8) ms *= 1 + (count - 8) * 0.06
  }
  if (entry.lastPiece !== false && isFullStop(entry.text, prefs.comma)) ms += prefs.pauseMs
  if (entry.hl !== undefined && prefs.slowHighlights) ms *= 1.3
  if (ramp > 0) ms *= 1 + ramp * 0.12
  return ms
}

/** Atomi e strutture del sorgente, indipendenti dal delimitatore in linea o a blocco. */
export function formulaMetrics(tex: string): { atoms: number; structures: number; complex: boolean } {
  const structures = new Set(['frac', 'dfrac', 'tfrac', 'sum', 'prod', 'int', 'oint', 'sqrt', 'lim', 'begin'])
  const formatting = new Set(['left', 'right', ',', ';', 'quad', 'text', 'mathrm', 'mathbf', 'operatorname', 'displaystyle', 'end'])
  let atoms = 0, count = 0
  const tokens = tex.match(/\\(?:begin|end)\s*\{[^}]*\}|\\(?:[a-zA-Z]+|.)|[^{}^_\s]/gu) ?? []
  for (const token of tokens) {
    if (!token.startsWith('\\')) { atoms++; continue }
    const command = /^\\([a-zA-Z]+|.)/u.exec(token)?.[1] ?? ''
    if (structures.has(command)) count++
    else if (!formatting.has(command)) atoms++
  }

  return { atoms, structures: count, complex: count > 0 || atoms > 6 }
}

export type FormulaDimensions = { width: number; height: number }
export type FitFormulaResult = {
  scale: number
  boxWidth: number
  boxHeight: number
  scrollable: boolean
}

/**
 * Adatta la scala e il box di una formula alla dimensione disponibile del lettore.
 * Se eccede lo spazio disponibile scala fino al minimo leggibile (predefinito 0.35);
 * sotto il minimo mantiene minScale e attiva lo scorrimento orizzontale.
 */
export function fitFormula(
  natural: FormulaDimensions,
  available: FormulaDimensions,
  minScale = 0.35,
): FitFormulaResult {
  if (natural.width <= 0 || natural.height <= 0 || available.width <= 0 || available.height <= 0) {
    return { scale: 1, boxWidth: natural.width, boxHeight: natural.height, scrollable: false }
  }
  const scaleW = available.width / natural.width
  const scaleH = available.height / natural.height
  const idealScale = Math.min(1, scaleW, scaleH)

  if (idealScale < minScale) {
    return {
      scale: minScale,
      boxWidth: natural.width * minScale,
      boxHeight: natural.height * minScale,
      scrollable: true,
    }
  }

  return {
    scale: idealScale,
    boxWidth: natural.width * idealScale,
    boxHeight: natural.height * idealScale,
    scrollable: false,
  }
}

/** Clic grave per fine frase o formule complesse con pausa dedicata. */
export function graveWord(word: Word, prefs: Pick<RsvpPreference, 'comma' | 'formulaPause'>): boolean {
  return word.lastPiece !== false && (isFullStop(word.text, prefs.comma) || !!(word.math?.complex && prefs.formulaPause !== 'standard'))
}

/** Inizio della frase precedente; se si è già all'inizio di una frase, quella prima ancora. */
export function previousSentence(words: Word[], i: number): number {
  const startOf = (k: number) => {
    while (k > 0 && !endsSentence(words[k - 1].text)) k--
    return k
  }
  const here = startOf(i)
  return here < i ? here : Math.max(0, startOf(Math.max(0, here - 1)))
}

/** Inizio della frase successiva (o l'ultima parola). */
export function nextSentence(words: Word[], i: number): number {
  let k = i
  while (k < words.length - 1 && !endsSentence(words[k].text)) k++
  return Math.min(k + 1, words.length - 1)
}

/** Testo intorno, solo in pausa: la frase fino alla parola sopra, il resto sotto (max 12 per lato). */
export function surroundingEntries(words: Word[], i: number, max = 12): { before: Word[]; after: Word[] } {
  const before: Word[] = []
  for (let k = i - 1; k >= 0 && !endsSentence(words[k].text) && before.length < max; k--) before.unshift(words[k])
  const after: Word[] = []
  if (words[i] && !endsSentence(words[i].text)) {
    for (let k = i + 1; k < words.length && after.length < max; k++) {
      after.push(words[k])
      if (endsSentence(words[k].text)) break
    }
  }
  return { before, after }
}

/** Testo in pausa: le parole prima e dopo, oltre le frasi (le righe si tagliano a vista). */
export function pauseFlow(words: Word[], i: number, max = 70): { before: Word[]; after: Word[] } {
  return { before: words.slice(Math.max(0, i - max), Math.max(0, i)), after: words.slice(i + 1, i + 1 + max) }
}

/**
 * Righe del «muro di testo» della pausa: tutte piene e della stessa larghezza.
 * `widths` sono le larghezze delle parole nell'ordine del testo, `space` lo spazio minimo fra due parole.
 * `forward` riempie dalla prima parola in giù (testo dopo la parola ferma); altrimenti riempie
 * dall'ultima all'indietro (testo prima), così la riga più vicina alla parola ferma è sempre piena.
 * Torna gli indici delle parole di ogni riga, la più vicina alla parola ferma per prima.
 */
export function wallLines(widths: number[], space: number, width: number, forward: boolean, maxLines = Infinity): number[][] {
  const lines: number[][] = []
  const order = forward ? widths.map((_, i) => i) : widths.map((_, i) => widths.length - 1 - i)
  let line: number[] = []
  let used = 0
  for (const i of order) {
    if (lines.length >= maxLines) break
    const add = line.length ? space + widths[i] : widths[i]
    if (line.length && used + add > width) {
      lines.push(forward ? line : line.reverse())
      line = [i]
      used = widths[i]
    } else {
      line.push(i)
      used += add
    }
  }
  if (line.length && lines.length < maxLines) lines.push(forward ? line : line.reverse())
  return lines
}

export function surrounding(words: Word[], i: number, max = 12): { before: string; after: string } {
  const entries = surroundingEntries(words, i, max)
  return { before: entries.before.map(w => w.text).join(' '), after: entries.after.map(w => w.text).join(' ') }
}

/** Secondi che mancano alla fine, alla velocità attuale. */
export function remainingSeconds(total: number, i: number, wpm: number): number {
  return Math.max(0, Math.round(((total - i - 1) / wpm) * 60))
}

export function formatRemaining(seconds: number): string {
  const m = Math.floor(seconds / 60)
  return m ? `${m} min ${seconds % 60} s` : `${seconds} s`
}

const SKIP = '.rt-math-src, .katex, .katex-display, math, img, picture, figure, table, svg, video, audio, pre, .rt-image-strip-slot, .rt-stamp, .rt-board-slot'
const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, td, th, figcaption, div'

function skipLabel(el: Element): string {
  if (el.matches('.katex, .katex-display, math')) return '[formula]'
  if (el.matches('table')) return '[tabella]'
  if (el.matches('pre')) return '[codice]'
  return '[immagine]'
}

/**
 * Parole e formule dell'HTML già sanificato di UnitText; immagini e tabelle
 * restano nel Contesto come segnaposto. `para` raggruppa le parole per blocco.
 */
export function readUnitWords(root: Element): { words: Word[]; paragraphs: ContextPiece[][] } {
  const words: Word[] = []
  const paragraphs: ContextPiece[][] = []
  const blocks = new Map<Element | null, number>()
  const paraOf = (node: Node) => {
    const block = (node.parentElement?.closest(BLOCK) ?? null) as Element | null
    const key = block && root.contains(block) && block !== root ? block : null
    let index = blocks.get(key)
    if (index === undefined) {
      index = paragraphs.length
      blocks.set(key, index)
      paragraphs.push([])
    }
    return index
  }
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.nodeType === Node.ELEMENT_NODE && (node as Element).matches(SKIP)
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  const highlightColorOf = (el: Element | null): number | undefined => {
    if (!el) return undefined
    const target = el.closest('.rt-hl, .rt-hl-math')
    if (!target) return undefined
    for (const cls of Array.from(target.classList)) {
      const match = /^rt-hl-(\d+)$/.exec(cls)
      if (match) return Number(match[1])
    }
    return undefined
  }
  // Gli elementi saltati non si visitano: restano nel Contesto come segnaposto, al loro posto.
  const marks: { node: Node; label: string }[] = []
  root.querySelectorAll(SKIP).forEach((el) => { if (!el.matches('.rt-math-src, .rt-stamp, .rt-board-slot') && !el.parentElement?.closest(SKIP)) marks.push({ node: el, label: skipLabel(el) }) })
  const emitMark = (mark: { node: Node; label: string }) => {
    const para = paraOf(mark.node)
    const el = mark.node as Element
    const hl = highlightColorOf(el)
    if (el.matches('.katex, .katex-display, math')) {
      const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? el.getAttribute('aria-label') ?? el.textContent ?? ''
      const rendered = el.cloneNode(true) as Element
      rendered.classList.remove('rt-math-raw')
      const math = { html: rendered.outerHTML, tex, complex: formulaMetrics(tex).complex }
      paragraphs[para].push({ text: tex, index: words.length, math, ...(hl !== undefined ? { hl } : {}) })
      words.push({ text: tex, para, math, node: mark.node, offset: 0, ...(hl !== undefined ? { hl } : {}) })
    } else paragraphs[para].push({ text: mark.label, index: null })
  }
  let next = 0
  const flushMarksBefore = (node: Node) => {
    while (next < marks.length && (marks[next].node.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      emitMark(marks[next])
      next++
    }
  }
  let glue = false // il nodo di testo precedente finiva a metà parola (es. <b>pa</b>rola)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType !== Node.TEXT_NODE) continue
    const before = next
    flushMarksBefore(node)
    const hl = highlightColorOf(node.parentElement)
    const text = node.textContent ?? ''
    const para = paraOf(node)
    const partsWithOffsets: { word: string; offset: number }[] = []
    const wordRegex = /\S+/g
    let m: RegExpExecArray | null
    while ((m = wordRegex.exec(text)) !== null) {
      partsWithOffsets.push({ word: m[0], offset: m.index })
    }
    const last = words[words.length - 1]
    if (last?.math && last.para === para && !/^\s/.test(text) && partsWithOffsets.length && /^[.,;:!?…]+$/.test(partsWithOffsets[0].word)) {
      last.text += partsWithOffsets.shift()!.word
      const piece = paragraphs[para].findLast(p => p.index === words.length - 1)
      if (piece) piece.text = last.text
    }
    if (!last?.math && glue && before === next && last?.para === para && partsWithOffsets.length && !/^\s/.test(text)) {
      last.text += partsWithOffsets.shift()!.word
      const piece = paragraphs[para].findLast((p) => p.index === words.length - 1)
      if (hl !== undefined) last.hl = hl
      if (piece) { piece.text = last.text; if (last.hl !== undefined) piece.hl = last.hl }
    }
    for (const item of partsWithOffsets) {
      paragraphs[para].push({ text: item.word, index: words.length, ...(hl !== undefined ? { hl } : {}) })
      words.push({ text: item.word, para, node, offset: item.offset, ...(hl !== undefined ? { hl } : {}) })
    }
    if (text) glue = !!text.trim() && !/\s$/.test(text)
  }
  while (next < marks.length) {
    emitMark(marks[next])
    next++
  }
  return { words, paragraphs }
}

/** Trova la prima parola che contiene il punto di partenza o che viene subito dopo. */
export function findWordIndexAt(words: Word[], startAt?: { node: Node; offset: number }): number {
  if (!startAt || !words.length) return 0
  let targetNode = startAt.node
  let targetOffset = startAt.offset
  if (targetNode.nodeType === Node.ELEMENT_NODE && targetNode.childNodes[targetOffset]) {
    targetNode = targetNode.childNodes[targetOffset]
    targetOffset = 0
  }
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (!w.node) continue
    if (w.node === targetNode) {
      const offset = w.offset ?? 0
      if (targetOffset < offset + w.text.length) {
        return i
      }
    } else if (targetNode.compareDocumentPosition(w.node) & Node.DOCUMENT_POSITION_FOLLOWING) {
      return i
    }
  }
  return 0
}

export type DisplayWord = Word & { sourceIndex: number; scale: number; lastPiece: boolean }
export type WordMeasure = (text: string) => number

/** Misura sui due lati della lettera di fuoco, nel font alla dimensione originale. */
export function wordScale(text: string, width: number, measure: WordMeasure, orp: RsvpPreference['orp']): number {
  const focus = focusIndex(text, orp)
  const space = Math.max(0, width / 2 - measure(text.charAt(focus)) / 2 - 16)
  return Math.min(1, space / Math.max(measure(text.slice(0, focus)), measure(text.slice(focus + 1)), 1))
}

function wordCuts(word: string): number[] {
  const cuts: number[] = []
  for (let i = 3; i <= word.length - 3; i++) {
    const a = word[i - 1], b = word[i], c = word[i + 1] ?? ''
    const vowel = /[aeiouàèéìòù]/i, consonant = /[bcdfghlmnpqrstvz]/i
    if (/[’'-]/.test(a) || vowel.test(a) && consonant.test(b) && vowel.test(c) ||
      a.toLowerCase() === b.toLowerCase() && consonant.test(a)) cuts.push(i)
  }
  return cuts
}

/** Divide solo ai punti ammessi; tutti i pezzi mantengono l’indice della parola originale. */
export function adaptWord(word: Word, sourceIndex: number, width: number, measure: WordMeasure, orp: RsvpPreference['orp']): DisplayWord[] {
  const fit = (text: string) => wordScale(text, width, measure, orp)
  const split = (text: string): string[] => {
    if (fit(text) >= .7) return [text]
    const cuts = wordCuts(text)
    if (!cuts.length) return [text]
    const head = (at: number) => text.slice(0, at) + (/[’'-]$/.test(text.slice(0, at)) ? '' : '-')
    const good = cuts.filter(at => fit(head(at)) >= .7 && fit(text.slice(at)) >= .7)
    const heads = cuts.filter(at => fit(head(at)) >= .7)
    const pool = good.length ? good : heads.length ? heads : cuts
    const middle = text.length / 2
    const at = pool.reduce((a, b) => Math.abs(b - middle) < Math.abs(a - middle) ? b : a)
    // Se servono più di due pezzi, anche la coda si divide con le stesse regole.
    return [...split(head(at)), ...split(text.slice(at))]
  }
  const pieces = word.math ? [word.text] : split(word.text)
  return pieces.map((text, i) => ({ ...word, text, sourceIndex, lastPiece: i === pieces.length - 1, scale: word.math ? 1 : fit(text) }))
}

/** Range sulla parola della lettura veloce nel testo dello Studio (formula: tutto l'elemento). */
export function wordRange(word: Word | undefined): Range | null {
  const node = word?.node
  if (!word || !node?.isConnected) return null
  const range = document.createRange()
  if (node.nodeType === Node.TEXT_NODE) {
    const length = node.textContent?.length ?? 0
    const start = Math.min(word.offset ?? 0, length)
    range.setStart(node, start)
    range.setEnd(node, Math.min(start + word.text.length, length))
  } else {
    range.selectNode(node)
  }
  return range
}
