import { sourceParts, sourceTextOf } from '@/lib/sourceText'

/**
 * Riquadri accanto al testo dell'unità: un segnaposto vuoto con `float` entra nel testo all'inizio di
 * una riga e il browser fa girare il resto. Il punto si conserva in caratteri del testo sorgente, così
 * vale con qualsiasi carattere, margine o larghezza.
 */
export const MARKERS = '.rt-stamp, .rt-board-slot'
/** Distanza tra testo e riquadro; sotto MIN_TEXT di righe il testo passa sotto. */
export const GAP = 22
export const MIN_TEXT = 210
/** Con il riquadro a sinistra i puntini degli elenchi stanno fuori dalla riga. */
const BULLET = 14
const CONTEXT = 120
/** Blocchi da non spezzare: il segnaposto va prima. */
const SOLID = 'math, table, pre, figure, .rt-image-strip-slot, .rt-unit-images-section, .rt-unit-meta'

export type Side = 'left' | 'right'
export type Anchor = { offset: number; before: string; after: string }
type Insets = { left: number; right: number }

/** Posizione nel testo sorgente di un punto del DOM. */
export function offsetOf(root: HTMLElement, node: Node, at: number): number {
  const point = document.createRange()
  point.setStart(node, at)
  let offset = 0
  for (const part of sourceParts(root)) {
    if (part.node === node) return part.start + at
    const range = document.createRange()
    range.selectNode(part.node)
    if (range.compareBoundaryPoints(Range.START_TO_START, point) >= 0) return part.start
    offset = part.end
  }
  return offset
}

/** Punto del testo in cui si trova un segnaposto, con le parole intorno per ritrovarlo se il testo cambia. */
export function anchorOf(root: HTMLElement, marker: Node): Anchor {
  const parent = marker.parentNode!
  const offset = offsetOf(root, parent, Array.prototype.indexOf.call(parent.childNodes, marker))
  const text = sourceTextOf(root)
  return { offset, before: text.slice(Math.max(0, offset - CONTEXT), offset), after: text.slice(offset, offset + CONTEXT) }
}

/** Dov'è ora quel punto: stesso posto, altrimenti le stesse parole più vicine; null se non ci sono più. */
export function findAnchor(text: string, { offset, before, after }: Anchor): number | null {
  const fits = (at: number, b: string, a: string) => at >= b.length && text.startsWith(a, at) && text.slice(at - b.length, at) === b
  if (fits(offset, before, after)) return offset
  const nearest = (needle: string, shift: number): number | null => {
    if (!needle.trim()) return null
    let best: number | null = null
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
      if (best === null || Math.abs(at + shift - offset) < Math.abs(best - offset)) best = at + shift
    }
    return best
  }
  for (const size of [CONTEXT, 60, 30, 15]) {
    const b = before.slice(-size), a = after.slice(0, size)
    const found = nearest(b + a, b.length) ?? (b.length >= 15 ? nearest(b, b.length) : null) ?? (a.length >= 15 ? nearest(a, 0) : null)
    if (found !== null) return found
  }
  return null
}

/** Toglie un segnaposto e ricuce il testo che aveva diviso. */
export function takeOut(marker: HTMLElement): void {
  const { previousSibling: before, nextSibling: after } = marker
  marker.remove()
  if (before instanceof Text && after instanceof Text) {
    before.appendData(after.data)
    after.remove()
  }
}

function putAt(root: HTMLElement, marker: HTMLElement, node: Node, at: number): void {
  const element = node instanceof Element ? node : node.parentElement
  if (!element || !root.contains(element)) { root.append(marker); return }
  const other = element.closest(MARKERS)
  if (other && other !== marker) { other.after(marker); return }
  const solid = element.closest(SOLID)
  if (solid && solid !== root && root.contains(solid)) { solid.before(marker); return }
  if (!(node instanceof Text)) { node.insertBefore(marker, node.childNodes[at] ?? null); return }
  // Mai dentro una parola.
  const start = at - (/\S+$/.exec(node.data.slice(0, at))?.[0].length ?? 0)
  if (start <= 0) node.before(marker)
  else if (start >= node.data.length) node.after(marker)
  else node.splitText(start).before(marker)
}

/** Mette il segnaposto in un punto del testo sorgente; null: in fondo all'unità. */
export function putAtOffset(root: HTMLElement, marker: HTMLElement, offset: number | null): void {
  const part = offset === null ? undefined : sourceParts(root).find((p) => p.text && p.start <= offset && offset < p.end)
  if (!part) { root.append(marker); return }
  if (part.node instanceof Text) putAt(root, marker, part.node, offset! - part.start)
  else putAt(root, marker, part.node, 0)
}

function caret(x: number, y: number): { node: Node; at: number } | null {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
  const position = doc.caretPositionFromPoint?.(x, y)
  if (position) return { node: position.offsetNode, at: position.offset }
  const range = document.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, at: range.startOffset } : null
}

/** Mette il segnaposto all'inizio della riga che sta all'altezza `y` dello schermo. */
export function putAtLine(root: HTMLElement, marker: HTMLElement, y: number): void {
  takeOut(marker)
  const box = root.getBoundingClientRect()
  const line = Math.max(box.top + 3, Math.min(box.bottom - 3, y))
  const found = caret(box.left + 1, line)
  if (found && root.contains(found.node) && found.node !== root) { putAt(root, marker, found.node, found.at); return }
  // Riga fuori dallo schermo o spazio vuoto: il primo blocco che arriva a quell'altezza.
  const block = Array.from(root.querySelectorAll<HTMLElement>('p, li, h2, h3, blockquote, table, pre')).find((e) => e.getBoundingClientRect().bottom > line)
  if (!block) root.append(marker)
  else if (block.matches(SOLID)) block.before(marker)
  else block.prepend(marker)
}

/** Spazio tolto al testo da un riquadro largo `width` con il bordo sinistro in `x` (dalla colonna). */
export function room(x: number, width: number, column: number): { side: Side; size: number; below: boolean } {
  const side: Side = x + width / 2 >= column / 2 ? 'right' : 'left'
  const inside = side === 'right' ? column - x : x + width
  if (inside <= 0) return { side, size: 0, below: false }
  const size = inside + GAP + (side === 'left' ? BULLET : 0)
  return column - size < MIN_TEXT ? { side, size: column, below: true } : { side, size, below: false }
}

/** Quanto il blocco che contiene il segnaposto è più stretto della colonna (elenchi, citazioni). */
function insets(root: HTMLElement, marker: HTMLElement): Insets {
  let block = marker.parentElement
  while (block && block !== root && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement
  if (!block || block === root) return { left: 0, right: 0 }
  const outer = root.getBoundingClientRect(), inner = block.getBoundingClientRect(), style = getComputedStyle(block)
  return {
    left: Math.max(0, inner.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth) - outer.left),
    right: Math.max(0, outer.right - inner.right + parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth)),
  }
}

/** Riquadri sui due lati alla stessa altezza: se in mezzo non resta posto per le righe, il secondo scende sotto il primo. */
function clearCrowded(root: HTMLElement, marker: HTMLElement): void {
  const box = marker.getBoundingClientRect()
  if (!box.width || !box.height) return
  for (const other of Array.from(root.querySelectorAll<HTMLElement>(MARKERS))) {
    if (other === marker) return // solo quelli che vengono prima
    const rect = other.getBoundingClientRect()
    if (!rect.height || rect.bottom <= box.top || rect.top >= box.bottom) continue
    if (Math.max(box.left - rect.right, rect.left - box.right) < MIN_TEXT) { marker.style.clear = 'both'; return }
  }
}

export function sizeSlot(root: HTMLElement, slot: HTMLElement, x: number, width: number, height: number): void {
  const { side, size, below } = room(x, width, root.clientWidth)
  const inset = insets(root, slot)
  Object.assign(slot.style, size
    ? { float: side, clear: below ? 'both' : side, width: below ? '100%' : `${Math.max(0, size - inset[side])}px`, height: `${height}px` }
    : { float: 'none', clear: 'none', width: '0', height: '0' })
  clearCrowded(root, slot)
}

/** Una stampa: larga com'era ma mai più della colonna; sporge solo nel margine che c'è. */
export function stampBox(stamp: { side: Side; width: number; out: number }, column: number, free: Insets) {
  const width = Math.min(stamp.width, column)
  const out = Math.max(0, Math.min(stamp.out, free[stamp.side], width))
  return { width, out, below: column - (width - out) - GAP - (stamp.side === 'left' ? BULLET : 0) < MIN_TEXT }
}

export function sizeStamp(root: HTMLElement, host: HTMLElement, stamp: { side: Side; width: number; out: number }, free: Insets): void {
  const { width, out, below } = stampBox(stamp, root.clientWidth, free)
  const inset = insets(root, host)
  const left = stamp.side === 'left'
  const other = `${GAP + (left ? BULLET : 0)}px`
  const near = `${-(out + inset[stamp.side])}px`
  Object.assign(host.style, below
    ? { float: 'left', clear: 'both', width: '100%', marginLeft: '0', marginRight: '0' }
    : { float: stamp.side, clear: stamp.side, width: `${width}px`, marginLeft: left ? near : other, marginRight: left ? other : near })
  host.style.setProperty('--stamp-width', `${width}px`)
  clearCrowded(root, host)
}

/** Margine libero ai lati del testo. */
export function freeMargins(root: HTMLElement): Insets {
  const pane = root.closest('.rt-study-text') ?? document.documentElement
  const outer = pane.getBoundingClientRect(), inner = root.getBoundingClientRect()
  return { left: Math.max(0, inner.left - outer.left - 14), right: Math.max(0, outer.left + pane.clientWidth - inner.right - 14) }
}

/**
 * Formule e codice scorrono di lato se non ci stanno: accanto a un riquadro si ridurrebbero a niente.
 * Con la larghezza minima del contenuto passano sotto, intere.
 */
export function keepWhole(root: HTMLElement): void {
  const floats = root.querySelector(MARKERS) !== null
  const column = root.clientWidth
  for (const block of Array.from(root.querySelectorAll<HTMLElement>('math[display="block"], pre'))) {
    block.style.minWidth = ''
    if (!floats) continue
    block.style.width = 'max-content'
    const natural = block.getBoundingClientRect().width
    block.style.width = ''
    block.style.minWidth = `min(100%, ${Math.ceil(Math.min(natural, column))}px)`
  }
}
