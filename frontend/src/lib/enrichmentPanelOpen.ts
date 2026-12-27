import { useEffect, useSyncExternalStore } from 'react'

/** Pannello Arricchimento aperto: le proposte nel testo compaiono solo allora (salvo preferenza «Sempre»). */
let open = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((fn) => fn())
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn))

export function useMarkEnrichmentPanelOpen() {
  useEffect(() => {
    open += 1
    emit()
    return () => {
      open -= 1
      emit()
    }
  }, [])
}

export const useEnrichmentPanelOpen = () => useSyncExternalStore(subscribe, () => open > 0)
