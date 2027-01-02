/** Dove finisce un'immagine trascinata sul foglio. Misure in punti dall'angolo in alto a sinistra. */
import type { PdfPreview } from '@/api/pdfPreview'
import { PDF_IMAGE_WIDTH_MIN, type PdfImagePlace, type PdfOptions } from './pdfOptions'

const MM = 72 / 25.4

type Block = PdfPreview['blocks'][number]
export type PdfSide = PdfImagePlace['side']
export type Drop = { before: NonNullable<PdfImagePlace['before']>; side: PdfSide; /** Riga che mostra dove va. */ line: { page: number; y: number } | null }

export const pointsOf = (mm: number) => mm * MM

export function textBox(page: { width: number; height: number }, options: PdfOptions) {
  return {
    left: options.margin_left * MM, right: page.width - options.margin_right * MM,
    top: options.margin_top * MM, bottom: page.height - options.margin_bottom * MM,
  }
}

const inOrder = (blocks: readonly Block[]) => [...blocks].sort((a, b) => a.page - b.page || a.y - b.y)

/** Il blocco davanti a cui va un'immagine lasciata in (x, y): a sinistra, al centro o a destra secondo il terzo. */
export function dropAt(preview: PdfPreview, options: PdfOptions, page: number, x: number, y: number): Drop {
  const blocks = inOrder(preview.blocks)
  const box = textBox(preview.pages[page - 1], options)
  const third = (x - box.left) / Math.max(1, box.right - box.left)
  const side = third < 1 / 3 ? 'left' : third > 2 / 3 ? 'right' : 'center'
  const next = blocks.find((b) => b.page > page || (b.page === page && y < b.y + b.height / 2))
  const last = [...blocks].reverse().find((b) => b.page === page && b !== next && y >= b.y + b.height / 2)
  const line = next?.page === page ? { page, y: next.y - 3 } : { page, y: last ? last.y + last.height + 3 : box.top }
  return { side, line, before: next ? { i: next.i, t: next.t } : { i: preview.block_count, t: '' } }
}

/** Posto attuale di un'immagine, anche se non l'ha ancora spostata nessuno. */
export function currentPlace(preview: PdfPreview, options: PdfOptions, key: string, place: PdfImagePlace | undefined): PdfImagePlace {
  if (place) return { ...place, off: false }
  const rect = preview.images.find((image) => image.key === key)?.rect
  const page = rect && preview.pages[rect.page - 1]
  if (!rect || !page) return { side: 'center', width: 50, off: false }
  const box = textBox(page, options)
  return { side: 'center', width: clampWidth((rect.width / Math.max(1, box.right - box.left)) * 100), off: false }
}

export const clampWidth = (width: number) => Math.round(Math.min(100, Math.max(PDF_IMAGE_WIDTH_MIN, width)))

/** Il blocco prima o dopo quello davanti a cui sta l'immagine; null se non si può andare oltre. */
export function stepBlock(preview: PdfPreview, key: string, place: PdfImagePlace | undefined, step: -1 | 1): PdfImagePlace['before'] | null {
  const blocks = [...preview.blocks].sort((a, b) => a.i - b.i)
  let at: number
  if (place?.before) {
    const { i } = place.before
    at = blocks.findIndex((b) => b.i >= i)
  } else {
    const rect = preview.images.find((image) => image.key === key)?.rect
    if (!rect) return null
    // Anche i blocchi accanto a un'immagine messa di lato vengono dopo di lei.
    at = blocks.findIndex((b) => b.page > rect.page || (b.page === rect.page && b.y + b.height > rect.y + 2))
  }
  if (at < 0) at = blocks.length
  const next = at + step
  if (next < 0 || next > blocks.length) return null
  return next === blocks.length ? { i: preview.block_count, t: '' } : { i: blocks[next].i, t: blocks[next].t }
}
