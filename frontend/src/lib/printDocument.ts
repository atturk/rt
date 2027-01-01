/**
 * Impaginazione e trasformazioni per la pagina di stampa PDF della lezione.
 */
import { parseImageAlt } from '@/components/images/imageUtils'
import { PDF_FONTS, type PdfImages, type PdfOptions } from '@/lib/pdfOptions'
import { fontAvailable } from '@/lib/studyText'

/**
 * Riduce il nome del documento per il riferimento discreto sotto le immagini:
 * senza estensione, '_' e '-' diventano spazi, spazi compattati, max 40 caratteri con '…'.
 */
export function shortDocName(docName: string): string {
  const withoutExt = docName.trim().replace(/\.[^.\s]+$/, '')
  const normalized = withoutExt.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || docName.trim()
  if (normalized.length > 40) {
    return `${normalized.slice(0, 39).trimEnd()}…`
  }
  return normalized
}

/**
 * Calcola le due righe della didascalia di stampa per una figura:
 * - riga 1 (title): titolo della slide oppure "Figura N" se manca il titolo;
 * - riga 2 (ref): "p. N" se presente, preceduto dal nome breve se la griglia mescola documenti diversi.
 */
export function buildPrintCaption(
  alt: string,
  nextFigureNumber: number,
  showDocName: boolean,
): { title: string; ref: string | null; usedUntitled: boolean } {
  const parsed = parseImageAlt(alt)
  const usedUntitled = !parsed.caption
  const title = parsed.caption || `Figura ${nextFigureNumber}`
  const parts: string[] = []
  if (showDocName && parsed.docName && parsed.pageNumber !== undefined) {
    parts.push(shortDocName(parsed.docName))
  }
  if (parsed.pageNumber !== undefined) {
    parts.push(`p. ${parsed.pageNumber}`)
  }
  return {
    title,
    ref: parts.length > 0 ? parts.join(' · ') : null,
    usedUntitled,
  }
}

/** Immagine con la sua didascalia. */
function imageCard(img: HTMLImageElement, title: string | null, ref: string | null): HTMLElement {
  const card = document.createElement('figure')
  card.className = 'pdf-image-card'
  const imgClone = img.cloneNode(true) as HTMLImageElement
  imgClone.className = 'pdf-img'
  card.appendChild(imgClone)
  if (!title) return card
  const figcap = document.createElement('figcaption')
  figcap.className = 'pdf-image-caption'
  const titleEl = document.createElement('span')
  titleEl.className = 'pdf-image-title'
  titleEl.textContent = title
  figcap.appendChild(titleEl)
  if (ref) {
    const refEl = document.createElement('span')
    refEl.className = 'pdf-image-ref'
    refEl.textContent = ref
    figcap.appendChild(refEl)
  }
  card.appendChild(figcap)
  return card
}

/** Classi della griglia secondo quante immagini contiene; vuota, sparisce. */
function arrangeGrid(grid: HTMLElement) {
  const cards = Array.from(grid.children)
  if (cards.length === 0) {
    grid.remove()
    return
  }
  const odd = cards.length > 1 && cards.length % 2 === 1
  grid.className = `pdf-image-grid ${cards.length === 1 ? 'pdf-grid-single' : 'pdf-grid-multi'}${odd ? ' pdf-grid-odd' : ''}`
  grid.dataset.count = String(cards.length)
  cards.forEach((card, i) => card.classList.toggle('pdf-card-last-odd', odd && i === cards.length - 1))
}

/**
 * Raggruppa le immagini sotto il titolo di un'unità (paragrafi dedicati subito dopo
 * h2/h3) in una griglia a 2 colonne:
 * - 1 immagine: centrata, larga mezza colonna (~85mm);
 * - 2 immagini: una riga a 2 colonne;
 * - 3 o dispari > 1: righe a 2 colonne con l'ultima centrata a mezza colonna.
 * Le immagini nel testo, o con una larghezza scelta dall'utente (#w=), restano dove
 * sono e con la loro larghezza.
 */
export function transformPrintDom(root: HTMLElement) {
  const children = Array.from(root.children)
  let currentGroup: HTMLElement[] = []
  let afterHeading = false
  let untitledCount = 0

  const isImageContainer = (el: Element): boolean => {
    if (el.tagName === 'IMG') return !el.hasAttribute('width')
    if (el.tagName === 'P') {
      const imgs = el.querySelectorAll('img')
      if (imgs.length > 0 && el.textContent?.trim() === '' && !el.querySelector('img[width]')) {
        return true
      }
    }
    return false
  }

  const flushGroup = () => {
    if (currentGroup.length === 0) return
    const imgs: HTMLImageElement[] = []
    for (const container of currentGroup) {
      if (container.tagName === 'IMG') {
        imgs.push(container as HTMLImageElement)
      } else {
        container.querySelectorAll<HTMLImageElement>('img').forEach((img) => imgs.push(img))
      }
    }
    if (imgs.length === 0) {
      currentGroup = []
      return
    }

    // Solo le pagine di documenti contano: le foto singole non mostrano mai il nome del file.
    const docNames = new Set(
      imgs.map((img) => parseImageAlt(img.alt || '')).filter((p) => p.pageNumber !== undefined).map((p) => p.docName),
    )
    const showDocName = docNames.size > 1

    const grid = document.createElement('div')
    for (const img of imgs) {
      const { title, ref, usedUntitled } = buildPrintCaption(img.alt || '', untitledCount + 1, showDocName)
      if (usedUntitled) untitledCount += 1
      grid.appendChild(imageCard(img, title, ref))
    }
    arrangeGrid(grid)

    const first = currentGroup[0]
    first.replaceWith(grid)
    for (let i = 1; i < currentGroup.length; i++) {
      currentGroup[i].remove()
    }
    currentGroup = []
  }

  for (const child of children) {
    // Il timecode è già accanto al titolo; il paragrafo nascosto non interrompe la sezione.
    if (afterHeading && child.hasAttribute('data-unit-timecode')) continue
    if (afterHeading && isImageContainer(child)) {
      currentGroup.push(child as HTMLElement)
    } else {
      flushGroup()
      afterHeading = child.tagName === 'H2' || child.tagName === 'H3'
    }
  }
  flushGroup()
}

/**
 * Attende che tutte le immagini dentro root siano caricate.
 */
export function waitForImagesLoaded(root: HTMLElement): Promise<void> {
  const imgs = Array.from(root.querySelectorAll('img'))
  if (imgs.length === 0) return Promise.resolve()

  return new Promise((resolve) => {
    let remaining = imgs.length
    const checkOne = () => {
      remaining--
      if (remaining <= 0) resolve()
    }

    for (const img of imgs) {
      if (img.complete && img.naturalWidth !== 0) {
        checkOne()
      } else {
        img.addEventListener('load', () => checkOne(), { once: true })
        img.addEventListener('error', () => checkOne(), { once: true })
      }
    }
  })
}

/** Indirizzi finti: Chromium li riporta nel PDF e l'anteprima ritrova lì immagini e blocchi (rt/api/pdf_preview.py). */
const MARK_URL = 'https://rt.invalid/'
const ANCHOR_TEXT = 60

const blockText = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, ANCHOR_TEXT)

function imageLabel(alt: string): string {
  const { caption, docName, pageNumber } = parseImageAlt(alt)
  if (caption) return caption
  return pageNumber === undefined || !docName ? 'Immagine' : `${shortDocName(docName)} · p. ${pageNumber}`
}

/** Blocco scelto: lo stesso testo più vicino a dove stava; se il testo non c'è più, nessuno. */
export function findBlock(texts: string[], before: { i: number; t?: string }): number | null {
  if (!before.t) return before.i >= texts.length ? texts.length : texts[before.i] === '' ? before.i : null
  let best: number | null = null
  texts.forEach((text, i) => {
    if (text === before.t && (best === null || Math.abs(i - before.i) < Math.abs(best - before.i))) best = i
  })
  return best
}

export type PrintLayout = {
  /** Blocchi del documento davanti a cui si può mettere un'immagine, e quanti sono in tutto. */
  blocks: { i: number; t: string }[]
  count: number
  images: { key: string; label: string }[]
  fonts: string[]
}

/**
 * Impagina `base` (documento con formule già pronte) dentro `root` secondo le scelte dell'anteprima.
 * Senza scelte il risultato è quello di transformPrintDom. Con `mark` immagini e blocchi diventano
 * link finti, che non cambiano l'impaginazione.
 */
export function layoutPrintDocument(base: HTMLElement, root: HTMLElement, options: PdfOptions, images: PdfImages, mark = false): PrintLayout {
  root.replaceChildren(...Array.from(base.cloneNode(true).childNodes))

  const seen = new Map<string, number>()
  const listed: PrintLayout['images'] = []
  root.querySelectorAll('img').forEach((img) => {
    const name = decodeURIComponent((img.getAttribute('src') ?? '').split('?')[0].split('/').pop() ?? '')
    const nth = (seen.get(name) ?? 0) + 1
    seen.set(name, nth)
    img.dataset.pdfImage = String(listed.length)
    listed.push({ key: nth === 1 ? name : `${name}#${nth}`, label: imageLabel(img.alt || '') })
  })
  const blocks = Array.from(root.children)
  const texts = blocks.map(blockText)

  transformPrintDom(root)

  const imageAt = (n: number) => root.querySelector<HTMLImageElement>(`img[data-pdf-image="${n}"]`)
  /** Blocco di primo livello che contiene l'elemento. */
  const topLevel = (el: Element) => {
    let node = el
    while (node.parentElement && node.parentElement !== root) node = node.parentElement
    return node
  }
  const dropEmpty = (el: Element | null) => {
    if (el && el.tagName === 'P' && !el.textContent?.trim() && !el.querySelector('img')) el.remove()
  }

  // Prima si staccano tutte, poi si mettono: due immagini spostate nello stesso punto restano in ordine.
  const placed: { figure: HTMLElement; home: Comment; before: { i: number; t?: string } | null }[] = []
  listed.forEach(({ key }, n) => {
    const img = imageAt(n)
    const place = images[key]
    if (!img || (options.images && !place)) return
    const card = img.closest<HTMLElement>('.pdf-image-card')
    const grid = card?.parentElement ?? null
    if (!options.images || place.off) {
      const parent = img.parentElement
      ;(card ?? img).remove()
      if (grid) arrangeGrid(grid)
      else dropEmpty(parent)
      return
    }
    const top = topLevel(img)
    const home = document.createComment('')
    let figure: HTMLElement
    if (card && grid) {
      figure = card
      let after: ChildNode = top
      while (after.nextSibling?.nodeType === Node.COMMENT_NODE) after = after.nextSibling
      after.after(home)
      card.remove()
      card.classList.remove('pdf-card-last-odd')
      arrangeGrid(grid)
    } else {
      const caption = buildPrintCaption(img.alt || '', 0, false)
      figure = imageCard(img, caption.usedUntitled ? null : caption.title, caption.ref)
      top.before(home)
      const parent = img.parentElement
      img.remove()
      if (parent !== root) dropEmpty(parent)
    }
    figure.querySelector('img')?.removeAttribute('width')
    figure.querySelector('img')?.removeAttribute('style')
    figure.classList.add('pdf-placed')
    figure.dataset.side = place.side
    figure.style.width = `${place.width}%`
    placed.push({ figure, home, before: place.before ?? null })
  })
  for (const { figure, home, before } of placed) {
    const at = before ? findBlock(texts, before) : null
    if (at === null) {
      home.before(figure)
      continue
    }
    // Il blocco può essere sparito (immagini raccolte nella griglia): vale il primo rimasto dopo.
    const target = blocks.slice(at).find((block) => block.parentElement === root)
    if (target) target.before(figure)
    else root.append(figure)
  }
  placed.forEach(({ home }) => home.remove())

  if (options.section_break) {
    Array.from(root.querySelectorAll(':scope > h2')).slice(1).forEach((h2) => h2.classList.add('print-section-break'))
  }
  if (mark) markForPreview(root, blocks)
  return {
    blocks: texts.map((t, i) => ({ i, t })),
    count: blocks.length,
    images: listed,
    fonts: PDF_FONTS.filter((font) => !font.needs || fontAvailable(font.needs)).map((font) => font.id),
  }
}

function markForPreview(root: HTMLElement, blocks: Element[]) {
  root.querySelectorAll<HTMLImageElement>('img[data-pdf-image]').forEach((img) => {
    const link = document.createElement('a')
    link.href = `${MARK_URL}img/${img.dataset.pdfImage}`
    link.className = img.classList.contains('pdf-img') ? 'pdf-mark pdf-mark-image' : 'pdf-mark'
    img.replaceWith(link)
    link.append(img)
  })
  blocks.forEach((block, i) => {
    if (block.parentElement !== root) return
    const parts = block.matches('p, h2, h3, h4') ? [block] : Array.from(block.querySelectorAll('li, td, th, p'))
    for (const part of parts) {
      if (part.querySelector('a, img, li, p')) continue
      const link = document.createElement('a')
      link.href = `${MARK_URL}b/${i}`
      link.className = 'pdf-mark'
      link.append(...Array.from(part.childNodes))
      part.append(link)
    }
  })
}
