export type PendingMark = { kind: 'start' | 'end'; page: number }
export type PageRange = [number, number]
/** Intervalli chiusi (ordinati, senza sovrapposizioni) più l'eventuale estremo in attesa. */
export type PageMarks = {
  ranges: PageRange[]
  pending: PendingMark | null
  /** Primo estremo visibile: serve per scorrere la griglia e aprire la pagina singola. */
  start: number | null
}

/** Intervalli ordinati e uniti (anche quelli che si toccano: 1-3 e 4-6 diventano 1-6). */
export function mergeRanges(ranges: readonly PageRange[]): PageRange[] {
  const sorted = ranges
    .map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as PageRange)
    .sort((x, y) => x[0] - y[0])
  const out: PageRange[] = []
  for (const range of sorted) {
    const last = out[out.length - 1]
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1])
    else out.push([range[0], range[1]])
  }
  return out
}

/** «1-3, 7-9», «1–3,7» o [1,2,3,7] → [[1,3],[7,9]]. Le parti non valide si saltano. */
export function parseRanges(value: string | number[] | null | undefined): PageRange[] {
  if (value == null || value === '') return []
  if (Array.isArray(value)) return mergeRanges(value.filter((n) => Number.isInteger(n) && n > 0).map((n) => [n, n]))
  const ranges: PageRange[] = []
  for (const part of value.split(/[,;\s]+/)) {
    const match = /^(\d+)(?:[-–](\d+))?$/.exec(part.trim())
    if (!match) continue
    const a = Number(match[1])
    const b = Number(match[2] ?? match[1])
    if (a > 0 && b > 0) ranges.push([a, b])
  }
  return mergeRanges(ranges)
}

/** Forma salvata e mandata al server (che la legge con parse_pages). */
export function formatRanges(ranges: readonly PageRange[]): string | null {
  const merged = mergeRanges(ranges)
  if (merged.length === 0) return null
  return merged.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(',')
}

export function rangeLabel([a, b]: PageRange): string {
  return a === b ? String(a) : `${a}–${b}`
}

export function pageCount(ranges: readonly PageRange[]): number {
  return ranges.reduce((sum, [a, b]) => sum + b - a + 1, 0)
}

/** Ricava gli intervalli dal valore salvato e l'estremo in attesa. */
export function pageMarks(
  pagine: string | number[] | null | undefined,
  pending: PendingMark | null,
): PageMarks {
  const ranges = parseRanges(pagine)
  return { ranges, pending, start: ranges[0]?.[0] ?? pending?.page ?? null }
}

/**
 * Clic su una pagina: il primo clic apre l'intervallo (Inizio), il secondo lo chiude (Fine,
 * con scambio se prima). Con intervalli già chiusi serve ⌘/Ctrl per aprirne un altro; un
 * intervallo che ne tocca un altro si unisce.
 */
export function clickPage(
  pagine: string | number[] | null | undefined,
  pending: PendingMark | null,
  page: number,
  options: { multi?: boolean } = {},
): { pagine: string | null; pending: PendingMark | null; blocked: boolean } {
  const ranges = parseRanges(pagine)
  if (pending) {
    return { pagine: formatRanges([...ranges, [pending.page, page]]), pending: null, blocked: false }
  }
  if (ranges.length > 0 && !options.multi) {
    return { pagine: formatRanges(ranges), pending: null, blocked: true }
  }
  return { pagine: formatRanges(ranges), pending: { kind: 'start', page }, blocked: false }
}

/**
 * Toglie l'Inizio o la Fine di un intervallo (o tutto, «both»): l'intervallo sparisce e
 * l'altro estremo resta in attesa, così si può rimettere quello tolto. Senza intervallo
 * toglie l'estremo in attesa.
 */
export function removeMark(
  pagine: string | number[] | null | undefined,
  pending: PendingMark | null,
  which: 'start' | 'end' | 'both',
  rangeIndex = 0,
): { pagine: string | null; pending: PendingMark | null } {
  const ranges = parseRanges(pagine)
  const target = ranges[rangeIndex]
  if (!target) return { pagine: formatRanges(ranges), pending: null }
  const rest = ranges.filter((_, i) => i !== rangeIndex)
  if (which === 'both' || target[0] === target[1]) return { pagine: formatRanges(rest), pending }
  const nextPending: PendingMark =
    which === 'start' ? { kind: 'end', page: target[1] } : { kind: 'start', page: target[0] }
  return { pagine: formatRanges(rest), pending: nextPending }
}

/** Intervallo che si vede mentre il mouse passa su una pagina con un estremo in attesa. */
export function hoverRange(pending: PendingMark | null, hover: number | null): PageRange | null {
  if (!pending || hover == null) return null
  return [Math.min(pending.page, hover), Math.max(pending.page, hover)]
}

/** Errore da mostrare per un valore scritto a mano, o null se è valido. */
export function rangesProblem(ranges: readonly PageRange[], total: number | null): string | null {
  if (total != null && ranges.some(([, b]) => b > total)) {
    return total === 1 ? 'Il file ha 1 pagina' : `Il file ha ${total} pagine`
  }
  return null
}
