import { useCallback, useEffect, useState } from 'react'

export type StudyTimerRun = {
  lessonId: number
  unitId: string
  totalMs: number
  remainingMs: number
  endsAt: number | null
}

function remainingAt(run: StudyTimerRun, now: number) {
  return run.endsAt === null ? run.remainingMs : Math.max(0, run.endsAt - now)
}

export function useStudyTimer(lessonId: number | undefined, unitId: string | undefined, estimateSeconds: number | null) {
  const [estimated, setEstimated] = useState(true)
  const [customSeconds, setCustomSeconds] = useState(5 * 60)
  const [keep, setKeep] = useState(false)
  const [restart, setRestart] = useState(true)
  const [run, setRun] = useState<StudyTimerRun | null>(null)
  const duration = estimated ? estimateSeconds : customSeconds

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setRun(previous => {
      if (!previous || previous.lessonId !== lessonId) return null
      if (!unitId || unitId === previous.unitId) return previous
      if (keep) return { ...previous, unitId }
      if (!restart || !duration) return null
      const totalMs = duration * 1000
      return { lessonId, unitId, totalMs, remainingMs: totalMs, endsAt: previous.endsAt === null ? null : Date.now() + totalMs }
    })
  }, [lessonId, unitId, keep, restart, duration])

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
    const extra = 15_000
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
    duration, estimated, setEstimated, customSeconds, setCustomSeconds, keep, setKeep, restart, setRestart,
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
