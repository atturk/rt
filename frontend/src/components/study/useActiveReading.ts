import { useCallback, useEffect, useRef } from 'react'

import { sendStudyTime } from '@/api/studySessions'

/** Senza mouse, rotella, tastiera o tocco da più di 90 s non si sta leggendo. */
export const IDLE_MS = 90_000
/** Lettura veloce: conta il tempo in Play (una parola mostrata da meno di 3 s). */
const WORD_MS = 3_000
const TICK_MS = 1_000
const SEND_EVERY_S = 30

/**
 * Misura il tempo attivo di lettura di un'unità e lo manda al server a pezzi: solo con la
 * finestra in primo piano e visibile, e con un input recente (o una parola della lettura veloce).
 * Restituisce la funzione da chiamare a ogni parola della lettura veloce.
 */
export function useActiveReading(lessonId: number | undefined, unitId: string | undefined, enabled: boolean, speedReading: boolean) {
  const lastInput = useRef(0)
  const lastWord = useRef(0)
  const speed = useRef(speedReading)
  useEffect(() => { speed.current = speedReading }, [speedReading])
  useEffect(() => {
    if (!enabled || !lessonId || !unitId) return
    lastInput.current = Date.now()
    let pending = 0
    const flush = (keepalive = false) => {
      if (pending >= 1) void sendStudyTime(lessonId, unitId, pending, keepalive)
      pending = 0
    }
    const onInput = () => { lastInput.current = Date.now() }
    const events = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'scroll', 'touchstart'] as const
    events.forEach((name) => window.addEventListener(name, onInput, { passive: true }))
    const timer = window.setInterval(() => {
      const now = Date.now()
      const visible = document.visibilityState !== 'hidden' && (typeof document.hasFocus !== 'function' || document.hasFocus())
      const active = speed.current ? now - lastWord.current < WORD_MS : now - lastInput.current < IDLE_MS
      if (visible && active) pending += TICK_MS / 1000
      if (pending >= SEND_EVERY_S) flush()
    }, TICK_MS)
    const onHide = () => flush(true)
    window.addEventListener('pagehide', onHide)
    return () => {
      window.clearInterval(timer)
      events.forEach((name) => window.removeEventListener(name, onInput))
      window.removeEventListener('pagehide', onHide)
      flush(true)
    }
  }, [lessonId, unitId, enabled])
  return useCallback(() => { lastWord.current = Date.now() }, [])
}
