import { useCallback, useEffect, useRef, useState } from 'react'

import { usePreference } from '@/lib/preferences'

export type StudyTimerRun = {
  lessonId: number
  unitId: string
  totalMs: number
  remainingMs: number
  endsAt: number | null
}

/** Quanto aggiungono o tolgono «+» e «−». */
export const TIMER_STEP = 15

type StudyTimerOptions = { estimated: boolean; customSeconds: number; keep: boolean; restart: boolean }
const DEFAULT_OPTIONS: StudyTimerOptions = { estimated: true, customSeconds: 5 * 60, keep: false, restart: true }

const RUN_KEY = 'rt-study-timer'

/** Il timer di questa finestra sopravvive al ricaricamento della pagina; se intanto è scaduto non torna. */
function savedRun(lessonId: number): StudyTimerRun | null {
  try {
    const run = JSON.parse(sessionStorage.getItem(RUN_KEY) ?? 'null') as StudyTimerRun | null
    return run?.lessonId === lessonId && remainingAt(run, Date.now()) > 0 ? run : null
  } catch { return null }
}

function saveRun(run: StudyTimerRun | null) {
  try {
    if (run) sessionStorage.setItem(RUN_KEY, JSON.stringify(run))
    else sessionStorage.removeItem(RUN_KEY)
  } catch { /* Senza archivio il timer vale solo per questa pagina. */ }
}

function remainingAt(run: StudyTimerRun, now: number) {
  return run.endsAt === null ? run.remainingMs : Math.max(0, run.endsAt - now)
}

export function useStudyTimer(lessonId: number | undefined, unitId: string | undefined, estimateSeconds: number | null) {
  const [storedOptions, storeOptions] = usePreference<Partial<StudyTimerOptions>>('study.timer', {})
  // Trascinando i cursori si salva solo la scelta finale.
  const [draft, setDraft] = useState<Partial<StudyTimerOptions> | null>(null)
  const { estimated, customSeconds, keep, restart } = { ...DEFAULT_OPTIONS, ...storedOptions, ...draft }
  useEffect(() => {
    if (!draft) return
    const timeout = window.setTimeout(() => {
      storeOptions({ estimated, customSeconds, keep, restart })
      setDraft(null)
    }, 400)
    return () => window.clearTimeout(timeout)
  }, [draft, storeOptions, estimated, customSeconds, keep, restart])
  const change = (options: Partial<StudyTimerOptions>) => setDraft(previous => ({ ...previous, ...options }))
  const restored = useRef(false)
  const [run, setRun] = useState<StudyTimerRun | null>(null)
  // I ritocchi alla stima valgono solo per l'unità aperta: cambiandola si riparte dalla stima.
  const [adjustment, setAdjustment] = useState<{ unit: string; seconds: number } | null>(null)
  const unitKey = `${lessonId}/${unitId}`
  if (adjustment && adjustment.unit !== unitKey) setAdjustment(null)
  const adjusted = adjustment?.unit === unitKey ? adjustment.seconds : 0
  const duration = !estimated ? customSeconds : estimateSeconds && Math.max(1, estimateSeconds + adjusted)
  const canAdjust = (seconds: number) => duration != null && duration + seconds >= TIMER_STEP && (estimated || duration + seconds < 3600)
  const adjust = (seconds: number) => {
    if (!canAdjust(seconds)) return
    if (estimated) setAdjustment({ unit: unitKey, seconds: adjusted + seconds })
    else change({ customSeconds: customSeconds + seconds })
  }

  useEffect(() => {
    const saved = !restored.current && lessonId != null && unitId ? savedRun(lessonId) : null
    if (lessonId != null && unitId) restored.current = true
    // oxlint-disable-next-line react/set-state-in-effect
    setRun(current => {
      const previous = current ?? saved
      if (!previous || previous.lessonId !== lessonId) return null
      if (!unitId || unitId === previous.unitId) return previous
      if (keep) return { ...previous, unitId }
      if (!restart || !duration) return null
      const totalMs = duration * 1000
      return { lessonId, unitId, totalMs, remainingMs: totalMs, endsAt: previous.endsAt === null ? null : Date.now() + totalMs }
    })
  }, [lessonId, unitId, keep, restart, duration])

  useEffect(() => {
    if (restored.current) saveRun(run)
  }, [run])

  const start = () => {
    if (lessonId == null || !unitId || !duration) return
    const totalMs = duration * 1000
    setRun({ lessonId, unitId, totalMs, remainingMs: totalMs, endsAt: Date.now() + totalMs })
  }
  const pause = () => setRun(previous => previous?.endsAt != null
    ? { ...previous, remainingMs: remainingAt(previous, Date.now()), endsAt: null }
    : previous)
  const resume = useCallback(() => setRun(previous => previous?.endsAt === null && previous.remainingMs > 0
    ? { ...previous, endsAt: Date.now() + previous.remainingMs }
    : previous), [])
  const stop = () => setRun(null)
  const add = () => setRun(previous => {
    if (!previous) return previous
    const now = Date.now()
    const extra = TIMER_STEP * 1000
    const remainingMs = remainingAt(previous, now) + extra
    return {
      ...previous,
      totalMs: previous.totalMs + extra,
      remainingMs,
      endsAt: previous.endsAt === null ? null : now + remainingMs,
    }
  })

  return {
    run: run?.lessonId === lessonId ? run : null,
    duration, estimated, customSeconds, keep, restart, canAdjust, adjust,
    setEstimated: (value: boolean) => change({ estimated: value }),
    setCustomSeconds: (value: number) => change({ customSeconds: value }),
    setKeep: (value: boolean) => change({ keep: value }),
    setRestart: (value: boolean) => change({ restart: value }),
    start, pause, resume, stop, add,
  }
}

export function useStudyTimerReading(run: StudyTimerRun | null) {
  const [now, setNow] = useState(Date.now)
  const endsAt = run?.endsAt
  useEffect(() => {
    if (endsAt == null) return
    const interval = window.setInterval(() => {
      const time = Date.now()
      setNow(time)
      if (time >= endsAt) window.clearInterval(interval)
    }, 250)
    return () => window.clearInterval(interval)
  }, [endsAt])

  const remainingMs = run ? Math.min(run.remainingMs, remainingAt(run, now)) : 0
  const fraction = run ? remainingMs / run.totalMs : 0
  return { seconds: Math.ceil(remainingMs / 1000), fraction }
}
