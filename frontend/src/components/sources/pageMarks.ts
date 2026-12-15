import { pageRange } from '@/lib/sourceDefaults'

export type PendingMark = { kind: 'start' | 'end'; page: number }
export type PageMarks = { start: number | null; end: number | null }

/** Ricava inizio e fine pagina dall'intervallo salvato o dal marcatore singolo in attesa. */
export function pageMarks(
  pagine: string | number[] | null | undefined,
  pending: PendingMark | null,
): PageMarks {
  const range = pageRange(pagine)
  if (range) return { start: range[0], end: range[1] }
  if (!pending) return { start: null, end: null }
  return pending.kind === 'start'
    ? { start: pending.page, end: null }
    : { start: null, end: pending.page }
}

/** Gestisce il clic su una miniatura di pagina: primo clic = Inizio, secondo = Fine (con scambio se prima). */
export function clickPage(
  pagine: string | number[] | null | undefined,
  pending: PendingMark | null,
  page: number,
): { pagine: string | null; pending: PendingMark | null; blocked: boolean } {
  const range = pageRange(pagine)
  if (range) {
    return { pagine: `${range[0]}-${range[1]}`, pending: null, blocked: true }
  }
  if (!pending) {
    return { pagine: null, pending: { kind: 'start', page }, blocked: false }
  }
  const start = Math.min(pending.page, page)
  const end = Math.max(pending.page, page)
  return { pagine: `${start}-${end}`, pending: null, blocked: false }
}

/** Rimuove Inizio, Fine o entrambi; se rimane l'altro estremo lo lascia in attesa. */
export function removeMark(
  pagine: string | number[] | null | undefined,
  pending: PendingMark | null,
  which: 'start' | 'end' | 'both',
): { pagine: string | null; pending: PendingMark | null } {
  if (which === 'both') return { pagine: null, pending: null }
  const marks = pageMarks(pagine, pending)
  if (marks.start !== null && marks.end !== null && marks.start === marks.end) {
    return { pagine: null, pending: null }
  }
  if (which === 'start') {
    return { pagine: null, pending: marks.end !== null ? { kind: 'end', page: marks.end } : null }
  }
  return { pagine: null, pending: marks.start !== null ? { kind: 'start', page: marks.start } : null }
}
