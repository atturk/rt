import { expect, it } from 'vitest'

import type { PdfPreview } from '@/api/pdfPreview'
import { PDF_DEFAULTS } from './pdfOptions'
import { currentPlace, dropAt, stepBlock } from './pdfPlacement'

const block = (i: number, page: number, y: number) => ({ i, t: `blocco ${i}`, page, x: 51, y, width: 490, height: 40 })
const preview: PdfPreview = {
  id: 'p', block_count: 9, fonts: [],
  pages: [{ width: 595, height: 842 }, { width: 595, height: 842 }],
  blocks: [block(0, 1, 100), block(2, 1, 200), block(5, 2, 100)],
  images: [{ key: 'a.png', label: 'A', rect: { page: 1, x: 175, y: 145, width: 245, height: 40 } }],
}

it('il punto in cui si lascia decide blocco e lato', () => {
  expect(dropAt(preview, PDF_DEFAULTS, 1, 80, 90)).toMatchObject({ side: 'left', before: { i: 0, t: 'blocco 0' } })
  expect(dropAt(preview, PDF_DEFAULTS, 1, 300, 150)).toMatchObject({ side: 'center', before: { i: 2 }, line: { page: 1, y: 197 } })
  // In fondo alla pagina va davanti al primo blocco della dopo, ma la riga resta dove si guarda.
  expect(dropAt(preview, PDF_DEFAULTS, 1, 520, 800)).toMatchObject({ side: 'right', before: { i: 5 }, line: { page: 1, y: 243 } })
  expect(dropAt(preview, PDF_DEFAULTS, 2, 300, 700)).toMatchObject({ before: { i: 9, t: '' } })
})

it('su e giù partono da dove si trova, fino ai bordi', () => {
  expect(stepBlock(preview, 'a.png', undefined, -1)).toEqual({ i: 0, t: 'blocco 0' })
  expect(stepBlock(preview, 'a.png', undefined, 1)).toEqual({ i: 5, t: 'blocco 5' })
  expect(stepBlock(preview, 'a.png', { side: 'left', width: 30, off: false, before: { i: 0, t: '' } }, -1)).toBeNull()
  expect(stepBlock(preview, 'a.png', { side: 'left', width: 30, off: false, before: { i: 5, t: '' } }, 1)).toEqual({ i: 9, t: '' })
  expect(stepBlock(preview, 'a.png', { side: 'left', width: 30, off: false, before: { i: 9, t: '' } }, 1)).toBeNull()
})

it('con il testo accanto il primo passo in su va davvero in su', () => {
  const beside = { ...preview, images: [{ ...preview.images[0], rect: { page: 1, x: 51, y: 203, width: 245, height: 200 } }] }
  const left = { side: 'left', width: 50, off: false } as const
  expect(stepBlock(beside, 'a.png', left, -1)).toEqual({ i: 0, t: 'blocco 0' })
  expect(stepBlock(beside, 'a.png', left, 1)).toEqual({ i: 5, t: 'blocco 5' })
})

it('un\'immagine mai toccata parte dalla larghezza che ha sul foglio', () => {
  expect(currentPlace(preview, PDF_DEFAULTS, 'a.png', undefined)).toEqual({ side: 'center', width: 50, off: false })
})
