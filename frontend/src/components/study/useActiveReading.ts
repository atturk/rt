import { useCallback, useEffect, useRef } from 'react'

import { getSystemIdle, sendStudyTime } from '@/api/studySessions'

/** Senza mouse, rotella, tastiera o tocco da più di 90 s non si sta leggendo. */
export const IDLE_MS = 90_000
/** Lettura veloce: conta il tempo in Play (una parola mostrata da meno di 3 s). */
const WORD_MS = 3_000
const TICK_MS = 1_000
const SEND_EVERY_S = 30
/** Con un'altra app in primo piano (Anki accanto a RT) si chiede al computer ogni tanto. */
const SYSTEM_IDLE_EVERY_MS = 10_000

/**
 * Misura il tempo attivo di lettura di un'unità e lo manda al server a pezzi: con la finestra
 * visibile e un input recente (o una parola della lettura veloce). Con RT visibile ma un'altra app
 * in primo piano (per esempio Anki, per scrivere le carte) conta finché il computer riceve input,
 * da mouse o tastiera in qualunque app; dove il computer non lo dice (web da un altro dispositivo)
 * quel tempo non conta. Con RT nascosto (ridotto a icona, su un'altra scrivania) vale la stessa
 * regola, ma solo per i primi 90 s: poi non conta più finché RT non torna visibile.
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
    let activeAt = 0
    const flush = (keepalive = false) => {
      if (pending >= 1) void sendStudyTime(lessonId, unitId, pending, keepalive, (Date.now() - activeAt) / 1000)
      pending = 0
    }
    const onInput = () => { lastInput.current = Date.now() }
    const events = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'scroll', 'touchstart'] as const
    events.forEach((name) => window.addEventListener(name, onInput, { passive: true }))
    // Ultima risposta del computer: { a che ora, quanti secondi senza input }.
    let systemIdle: { at: number; seconds: number | null } | null = null
    let asking = false
    const askSystem = () => {
      asking = true
      void getSystemIdle().then((seconds) => { systemIdle = { at: Date.now(), seconds }; asking = false })
    }
    // Nascosta (ridotta a icona, su un'altra scrivania): conta solo nei primi 90 s.
    let hiddenSince: number | null = document.visibilityState === 'hidden' ? Date.now() : null
    const onVisibility = () => { hiddenSince = document.visibilityState === 'hidden' ? (hiddenSince ?? Date.now()) : null }
    document.addEventListener('visibilitychange', onVisibility)
    let lastTick = Date.now()
    const timer = window.setInterval(() => {
      const now = Date.now()
      // Con la pagina nascosta il browser può rallentare il timer: conta il tempo vero, non i tick.
      const step = Math.min(Math.max(now - lastTick, 0), SYSTEM_IDLE_EVERY_MS) / 1000
      lastTick = now
      const hidden = document.visibilityState === 'hidden'
      const focused = !hidden && (typeof document.hasFocus !== 'function' || document.hasFocus())
      let active: boolean
      if (focused) {
        systemIdle = null
        active = speed.current ? now - lastWord.current < WORD_MS : now - lastInput.current < IDLE_MS
      } else if (hidden && (hiddenSince === null || now - hiddenSince >= IDLE_MS)) {
        active = false
      } else {
        if (!asking && (!systemIdle || now - systemIdle.at >= SYSTEM_IDLE_EVERY_MS)) askSystem()
        const fresh = systemIdle && now - systemIdle.at < 2 * SYSTEM_IDLE_EVERY_MS ? systemIdle.seconds : null
        active = fresh !== null && (fresh + (now - systemIdle!.at) / 1000) * 1000 < IDLE_MS
      }
      if (active) {
        pending += focused ? TICK_MS / 1000 : step
        activeAt = now
      }
      if (pending >= SEND_EVERY_S) flush()
    }, TICK_MS)
    const onHide = () => flush(true)
    window.addEventListener('pagehide', onHide)
    return () => {
      window.clearInterval(timer)
      events.forEach((name) => window.removeEventListener(name, onInput))
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onVisibility)
      flush(true)
    }
  }, [lessonId, unitId, enabled])
  return useCallback(() => { lastWord.current = Date.now() }, [])
}
