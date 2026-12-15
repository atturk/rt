import { describe, expect, it } from 'vitest'

import { clickPage, pageMarks, removeMark } from './pageMarks'

describe('pageMarks', () => {
  it('legge inizio e fine da pagine salvate (anche con trattino lungo) o da pending', () => {
    expect(pageMarks(null, null)).toEqual({ start: null, end: null })
    expect(pageMarks('3–10', null)).toEqual({ start: 3, end: 10 })
    expect(pageMarks('5-5', null)).toEqual({ start: 5, end: 5 })
    expect(pageMarks(null, { kind: 'start', page: 4 })).toEqual({ start: 4, end: null })
    expect(pageMarks(null, { kind: 'end', page: 9 })).toEqual({ start: null, end: 9 })
  })

  it('primo clic mette Inizio, secondo clic mette Fine e scambia se prima', () => {
    const first = clickPage(null, null, 7)
    expect(first).toEqual({ pagine: null, pending: { kind: 'start', page: 7 }, blocked: false })

    // Secondo clic dopo
    const after = clickPage(first.pagine, first.pending, 12)
    expect(after).toEqual({ pagine: '7-12', pending: null, blocked: false })

    // Secondo clic prima: scambia
    const before = clickPage(first.pagine, first.pending, 3)
    expect(before).toEqual({ pagine: '3-7', pending: null, blocked: false })
  })

  it('clic sulla stessa pagina di Inizio crea intervallo di una pagina (inizio = fine)', () => {
    const first = clickPage(null, null, 4)
    const same = clickPage(first.pagine, first.pending, 4)
    expect(same).toEqual({ pagine: '4-4', pending: null, blocked: false })
    expect(pageMarks(same.pagine, same.pending)).toEqual({ start: 4, end: 4 })
  })

  it('con intervallo già impostato un altro clic è bloccato', () => {
    const blocked = clickPage('2-6', null, 9)
    expect(blocked).toEqual({ pagine: '2-6', pending: null, blocked: true })
  })

  it('togliendo Inizio o Fine l’altro estremo resta in attesa', () => {
    const dropStart = removeMark('2-8', null, 'start')
    expect(dropStart).toEqual({ pagine: null, pending: { kind: 'end', page: 8 } })
    expect(pageMarks(dropStart.pagine, dropStart.pending)).toEqual({ start: null, end: 8 })

    // Cliccando prima o dopo la Fine in attesa si ricostruisce l'intervallo
    expect(clickPage(dropStart.pagine, dropStart.pending, 10)).toEqual({
      pagine: '8-10',
      pending: null,
      blocked: false,
    })

    const dropEnd = removeMark('2-8', null, 'end')
    expect(dropEnd).toEqual({ pagine: null, pending: { kind: 'start', page: 2 } })

    // Su singola pagina (4-4) toglierlo azzera tutto
    expect(removeMark('4-4', null, 'start')).toEqual({ pagine: null, pending: null })
  })
})
