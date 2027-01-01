import { useCallback, useState } from 'react'

export type BoardScope = 'unit' | 'lesson' | 'board'

const KEY = 'rt-device:studio-riquadro'

/** Cosa mostra il riquadro dello Studio: resta l'ultima scelta anche riaprendo RT. */
export function useBoardScope() {
  const [scope, setScope] = useState<BoardScope>(() => {
    try {
      const saved = localStorage.getItem(KEY)
      return saved === 'board' || saved === 'lesson' ? saved : 'unit'
    } catch {
      return 'unit'
    }
  })
  const change = useCallback((next: BoardScope | ((current: BoardScope) => BoardScope)) => setScope((current) => {
    const value = typeof next === 'function' ? next(current) : next
    try {
      localStorage.setItem(KEY, value)
    } catch {
      // Senza localStorage si riparte dai media dell'unità.
    }
    return value
  }), [])
  return [scope, change] as const
}
