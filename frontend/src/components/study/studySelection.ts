import { nextStudyStatus } from './studyProgress'

export interface UnitSelection {
  anchor: number
  focus: number
}

export interface UnitSelectionRange {
  from: number
  to: number
  count: number
}

/** Intervallo normalizzato solo quando comprende almeno due unità. */
export function selectionRange(selection: UnitSelection | null): UnitSelectionRange | null {
  if (!selection || selection.anchor === selection.focus) return null
  const from = Math.min(selection.anchor, selection.focus)
  const to = Math.max(selection.anchor, selection.focus)
  return { from, to, count: to - from + 1 }
}

/** Estende o restringe la selezione mantenendo l'àncora iniziale; se torna all'àncora si azzera. */
export function extendSelection(
  current: UnitSelection | null,
  anchor: number,
  target: number,
  unitCount: number,
): UnitSelection | null {
  if (unitCount <= 1) return null
  const baseAnchor = current ? current.anchor : anchor
  const clamped = Math.max(0, Math.min(unitCount - 1, target))
  if (clamped === baseAnchor) return null
  return { anchor: baseAnchor, focus: clamped }
}

/** Sposta il fuoco della selezione di un passo a sinistra (-1) o a destra (+1) restando nei limiti della lezione. */
export function stepSelection(
  current: UnitSelection | null,
  anchor: number,
  direction: -1 | 1,
  unitCount: number,
): UnitSelection | null {
  const focus = current ? current.focus : anchor
  return extendSelection(current, anchor, focus + direction, unitCount)
}

/** Unità da cui parte la navigazione con freccia: estremo dell'intervallo se c'è selezione multipla. */
export function navigationOrigin(
  selection: UnitSelection | null,
  currentIndex: number,
  direction: -1 | 1,
): number {
  const range = selectionRange(selection)
  if (!range) return currentIndex
  return direction === -1 ? range.from : range.to
}

/** Stato da applicare alle unità selezionate: uniforma all'àncora se diverse, altrimenti avanza insieme. */
export function uniformStatusTarget(
  statuses: string[],
  anchorStatus: string,
  statusOrder: string[],
): string {
  const allEqual = statuses.every((s) => s === anchorStatus)
  return allEqual ? nextStudyStatus(anchorStatus, statusOrder) : anchorStatus
}

/** Unisce le keywords delle unità nell'ordine, togliendo i doppioni senza distinguere maiuscole/minuscole. */
export function mergeKeywords(units: { key_concepts?: string[] | null }[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const unit of units) {
    for (const kw of unit.key_concepts ?? []) {
      const normalized = kw.toLocaleLowerCase()
      if (seen.has(normalized)) continue
      seen.add(normalized)
      result.push(kw)
    }
  }
  return result
}
