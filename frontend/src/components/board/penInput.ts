import type { BoardBridge, PenPoint } from './types'

/** Per quanto si ignorano le dita dopo che la penna si è alzata: il palmo si stacca un attimo dopo. */
const PALM_MS = 400

type Sample = PenPoint & { timeStamp: number }

/**
 * Toglie i punti fuori posto. Safari su iPad ripete punti già dati (più vecchi, più indietro o a
 * pressione zero): il tratto torna indietro a ogni scatto e, scrivendo in fretta, si spezza in segmenti.
 * `drawn` sono i punti già accettati. Un punto che torna indietro in fondo
 * al gruppo resta in `held`: solo il prossimo dice se è la mano che ha cambiato direzione.
 */
export function cleanPenPoints(samples: Sample[], drawn: PenPoint[]): { points: PenPoint[]; held: Sample[] } {
  const batch = [...samples].sort((a, b) => a.timeStamp - b.timeStamp)
  // Una penna appoggiata non ha mai pressione zero, a meno che non la misuri affatto.
  const measured = [...drawn, ...batch].some((point) => point.pressure > 0)
  const good = measured ? batch.filter((point) => point.pressure > 0) : batch
  const kept = drawn.slice(-2)
  const start = kept.length
  for (const [i, point] of good.entries()) {
    const [before, last] = kept.slice(-2)
    if (before && last) {
      const ahead = (to: PenPoint) => (last.clientX - before.clientX) * (to.clientX - last.clientX) + (last.clientY - before.clientY) * (to.clientY - last.clientY)
      if (ahead(point) < 0) {
        const next = good[i + 1]
        if (!next) return { points: kept.slice(start), held: [point] }
        // Torna indietro per un solo punto e poi riprende nella stessa direzione: non è la mano.
        if (ahead(next) > 0) continue
      }
    }
    kept.push({ clientX: point.clientX, clientY: point.clientY, pressure: point.pressure })
  }
  return { points: kept.slice(start), held: [] }
}

/**
 * Penna: raccoglie i punti intermedi che il browser accorpa in un solo evento (il tratto resta
 * fedele anche scrivendo in fretta) e scarta il palmo, cioè ogni tocco che arriva mentre la penna
 * scrive o subito dopo. Ascolta in cattura, prima di Excalidraw.
 */
export function watchPen(board: HTMLElement, bridge: BoardBridge): () => void {
  let writing = false
  let last = -Infinity
  let drawn: PenPoint[] = []
  let held: Sample[] = []
  let newest = -Infinity
  const touches = new Set<number>()
  const palms = new Set<number>()
  // Excalidraw segue il gesto su window: dopo pointerdown il bersaglio può non essere più la lavagna.
  const onDown = (event: PointerEvent) => {
    if (!(event.target instanceof Node) || !board.contains(event.target)) return
    if (event.pointerType === 'pen') {
      writing = true
      last = performance.now()
      bridge.penPoints.length = 0
      drawn = [{ clientX: event.clientX, clientY: event.clientY, pressure: event.pressure }]
      held = []
      newest = -Infinity
      for (const id of touches) palms.add(id)
    } else if (event.pointerType === 'touch') {
      touches.add(event.pointerId)
      if (writing || performance.now() - last < PALM_MS) {
        palms.add(event.pointerId)
        event.stopImmediatePropagation()
      }
    }
  }
  const onMove = (event: PointerEvent) => {
    if (event.pointerType === 'pen' && writing) {
      last = performance.now()
      // Nelle pagine http, come quella aperta da un altro dispositivo, i punti intermedi non ci sono.
      const merged = event.getCoalescedEvents?.() ?? []
      const samples = (merged.length ? merged : [event]).map(({ clientX, clientY, pressure, timeStamp }) => ({ clientX, clientY, pressure, timeStamp }))
      const clean = cleanPenPoints([...held, ...samples.filter((point) => point.timeStamp >= newest)], drawn)
      held = clean.held
      bridge.penPoints.push(...clean.points)
      drawn = [...drawn, ...clean.points].slice(-2)
      newest = Math.max(newest, ...samples.map((point) => point.timeStamp))
    } else if (palms.has(event.pointerId)) event.stopImmediatePropagation()
  }
  const onEnd = (event: PointerEvent) => {
    if (event.pointerType === 'pen') {
      if (writing) last = performance.now()
      writing = false
      return
    }
    touches.delete(event.pointerId)
    if (palms.delete(event.pointerId)) event.stopImmediatePropagation()
  }
  const options = { capture: true }
  window.addEventListener('pointerdown', onDown, options)
  window.addEventListener('pointermove', onMove, options)
  window.addEventListener('pointerup', onEnd, options)
  window.addEventListener('pointercancel', onEnd, options)
  return () => {
    window.removeEventListener('pointerdown', onDown, options)
    window.removeEventListener('pointermove', onMove, options)
    window.removeEventListener('pointerup', onEnd, options)
    window.removeEventListener('pointercancel', onEnd, options)
  }
}
