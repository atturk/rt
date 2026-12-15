import { describe, expect, it } from 'vitest'

import {
  EMPTY_SELECTION,
  clickSelection,
  reconcileSelection,
  selectAllSelection,
} from './selection'

const FILES = ['a.pdf', 'b.png', 'c.png', 'd.docx']

describe('selection', () => {
  it('clic semplice seleziona un file; un altro clic sullo stesso unico selezionato deseleziona', () => {
    const s1 = clickSelection(EMPTY_SELECTION, FILES, 'b.png')
    expect(s1).toEqual({ selected: ['b.png'], anchor: 'b.png', focus: 'b.png' })

    const s2 = clickSelection(s1, FILES, 'b.png')
    expect(s2).toEqual(EMPTY_SELECTION)

    const s3 = clickSelection(s1, FILES, 'c.png')
    expect(s3).toEqual({ selected: ['c.png'], anchor: 'c.png', focus: 'c.png' })
  })

  it('Shift+clic seleziona intervallo avanti e indietro mantenendo anchor e aggiornando focus', () => {
    const s1 = clickSelection(EMPTY_SELECTION, FILES, 'b.png')
    const forward = clickSelection(s1, FILES, 'd.docx', { shift: true })
    expect(forward).toEqual({
      selected: ['b.png', 'c.png', 'd.docx'],
      anchor: 'b.png',
      focus: 'd.docx',
    })

    // Shift+clic indietro dall'anchor b.png fino ad a.pdf
    const backward = clickSelection(forward, FILES, 'a.pdf', { shift: true })
    expect(backward).toEqual({
      selected: ['a.pdf', 'b.png'],
      anchor: 'b.png',
      focus: 'a.pdf',
    })

    // Senza anchor si comporta come clic semplice
    const noAnchor = clickSelection(EMPTY_SELECTION, FILES, 'c.png', { shift: true })
    expect(noAnchor).toEqual({ selected: ['c.png'], anchor: 'c.png', focus: 'c.png' })
  })

  it('⌘/Ctrl+clic aggiunge e toglie mantenendo l’ordine della lista', () => {
    const s1 = clickSelection(EMPTY_SELECTION, FILES, 'c.png')
    const s2 = clickSelection(s1, FILES, 'a.pdf', { meta: true })
    expect(s2).toEqual({ selected: ['a.pdf', 'c.png'], anchor: 'a.pdf', focus: 'a.pdf' })

    const s3 = clickSelection(s2, FILES, 'd.docx', { meta: true })
    expect(s3).toEqual({ selected: ['a.pdf', 'c.png', 'd.docx'], anchor: 'd.docx', focus: 'd.docx' })

    // Toglie c.png
    const s4 = clickSelection(s3, FILES, 'c.png', { meta: true })
    expect(s4.selected).toEqual(['a.pdf', 'd.docx'])
    expect(s4.focus).toBe('d.docx')

    // Toglie tutti fino a vuoto
    const s5 = clickSelection(s4, FILES, 'd.docx', { meta: true })
    const s6 = clickSelection(s5, FILES, 'a.pdf', { meta: true })
    expect(s6).toEqual(EMPTY_SELECTION)
  })

  it('selectAllSelection seleziona tutto e reconcileSelection rimuove i file eliminati', () => {
    const all = selectAllSelection(FILES, 'c.png')
    expect(all).toEqual({ selected: FILES, anchor: 'c.png', focus: 'c.png' })

    const afterRemove = reconcileSelection(all, ['a.pdf', 'd.docx'])
    expect(afterRemove).toEqual({ selected: ['a.pdf', 'd.docx'], anchor: 'a.pdf', focus: 'a.pdf' })

    const noneLeft = reconcileSelection({ selected: ['b.png'], anchor: 'b.png', focus: 'b.png' }, ['a.pdf'])
    expect(noneLeft).toEqual(EMPTY_SELECTION)
  })
})
