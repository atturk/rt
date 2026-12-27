import { useSyncExternalStore } from 'react'

/**
 * Pezzi di pagina (chunk) in arrivo. Cambiando pagina React tiene quella vecchia finché la
 * nuova non è pronta: con la rete lenta il clic sembrerebbe non funzionare. Layout mostra
 * «Carico…» se un pezzo tarda più di SLOW_CHUNK_MS.
 */
export const SLOW_CHUNK_MS = 400
let pending = 0
let slow = false
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function setSlow(value: boolean) {
  if (slow === value) return
  slow = value
  for (const listener of listeners) listener()
}

export function trackChunk<T>(load: Promise<T>): Promise<T> {
  pending += 1
  if (pending === 1) timer = setTimeout(() => setSlow(true), SLOW_CHUNK_MS)
  return load.finally(() => {
    pending -= 1
    if (pending === 0) {
      clearTimeout(timer)
      setSlow(false)
    }
  })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** true quando un pezzo di pagina è in arrivo da più di SLOW_CHUNK_MS. */
export function useSlowChunk(): boolean {
  return useSyncExternalStore(subscribe, () => slow)
}
