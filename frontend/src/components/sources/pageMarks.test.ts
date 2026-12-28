import { describe, expect, it } from 'vitest'

import { clickPage, formatRanges, hoverRange, pageMarks, parseRanges, rangesProblem, removeMark } from './pageMarks'

describe('pageMarks', () => {
  it('legge uno o più intervalli (anche con trattino lungo, spazi o numeri singoli) e li unisce', () => {
    expect(parseRanges(null)).toEqual([])
    expect(parseRanges('3–10')).toEqual([[3, 10]])
    expect(parseRanges('7-9, 1-3')).toEqual([[1, 3], [7, 9]])
    expect(parseRanges('1-3 4-6 12')).toEqual([[1, 6], [12, 12]])
    expect(parseRanges([1, 2, 3, 7, 8])).toEqual([[1, 3], [7, 8]])
    expect(formatRanges([[7, 9], [1, 3], [12, 12]])).toBe('1-3,7-9,12')
    expect(pageMarks('2-6,9-10', null)).toEqual({ ranges: [[2, 6], [9, 10]], pending: null, start: 2 })
    expect(pageMarks(null, { kind: 'start', page: 4 }).start).toBe(4)
  })

  it('primo clic mette Inizio, secondo clic mette Fine e scambia se prima', () => {
    const first = clickPage(null, null, 7)
    expect(first).toEqual({ pagine: null, pending: { kind: 'start', page: 7 }, blocked: false })
    expect(clickPage(first.pagine, first.pending, 12)).toEqual({ pagine: '7-12', pending: null, blocked: false })
    expect(clickPage(first.pagine, first.pending, 3)).toEqual({ pagine: '3-7', pending: null, blocked: false })
    expect(clickPage(first.pagine, first.pending, 7)).toEqual({ pagine: '7', pending: null, blocked: false })
  })

  it('con un intervallo chiuso il clic semplice è bloccato, ⌘/Ctrl apre un altro intervallo', () => {
    expect(clickPage('2-6', null, 9)).toEqual({ pagine: '2-6', pending: null, blocked: true })
    const opened = clickPage('2-6', null, 9, { multi: true })
    expect(opened).toEqual({ pagine: '2-6', pending: { kind: 'start', page: 9 }, blocked: false })
    expect(clickPage(opened.pagine, opened.pending, 11)).toEqual({ pagine: '2-6,9-11', pending: null, blocked: false })
    // Un intervallo che tocca o copre un altro si unisce.
    expect(clickPage('2-6,9-11', { kind: 'start', page: 7 }, 8).pagine).toBe('2-11')
  })

  it('togliendo Inizio o Fine di un intervallo l’altro estremo resta in attesa', () => {
    expect(removeMark('2-8', null, 'start')).toEqual({ pagine: null, pending: { kind: 'end', page: 8 } })
    expect(clickPage(null, { kind: 'end', page: 8 }, 10)).toEqual({ pagine: '8-10', pending: null, blocked: false })
    expect(removeMark('2-8', null, 'end')).toEqual({ pagine: null, pending: { kind: 'start', page: 2 } })
    expect(removeMark('4', null, 'start')).toEqual({ pagine: null, pending: null })
    // Con più intervalli tocca solo quello scelto.
    expect(removeMark('1-3,7-9', null, 'end', 1)).toEqual({ pagine: '1-3', pending: { kind: 'start', page: 7 } })
    expect(removeMark('1-3,7-9', null, 'both', 0)).toEqual({ pagine: '7-9', pending: null })
  })

  it('l’anteprima on hover va dall’estremo in attesa alla pagina sotto il mouse', () => {
    expect(hoverRange(null, 5)).toBeNull()
    expect(hoverRange({ kind: 'start', page: 2 }, 6)).toEqual([2, 6])
    expect(hoverRange({ kind: 'start', page: 6 }, 2)).toEqual([2, 6])
  })

  it('segnala le pagine oltre la fine del file', () => {
    expect(rangesProblem([[1, 3]], 18)).toBeNull()
    expect(rangesProblem([[20, 22]], 18)).toBe('Il file ha 18 pagine')
    expect(rangesProblem([[20, 22]], null)).toBeNull()
  })
})
