import type { BoardBridge } from './types'

/** Per quanto si ignorano le dita dopo che la penna si è alzata: il palmo si stacca un attimo dopo. */
const PALM_MS = 400

/**
 * Penna: raccoglie i punti intermedi che il browser accorpa in un solo evento (il tratto resta
 * fedele anche scrivendo in fretta) e scarta il palmo, cioè ogni tocco che arriva mentre la penna
 * scrive o subito dopo. Ascolta in cattura, prima di Excalidraw.
 */
export function watchPen(board: HTMLElement, bridge: BoardBridge): () => void {
  let writing = false
  let last = -Infinity
  const touches = new Set<number>()
  const palms = new Set<number>()
  // Excalidraw segue il gesto su window: dopo pointerdown il bersaglio può non essere più la lavagna.
  const onDown = (event: PointerEvent) => {
    if (!(event.target instanceof Node) || !board.contains(event.target)) return
    if (event.pointerType === 'pen') {
      writing = true
      last = performance.now()
      bridge.penPoints.length = 0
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
      const merged = event.getCoalescedEvents?.() ?? []
      for (const { clientX, clientY, pressure } of merged.length ? merged : [event]) bridge.penPoints.push({ clientX, clientY, pressure })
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
