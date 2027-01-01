import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap, type Schemas } from './client'
import { pageClient } from './pageClient'

type Raw = Schemas['StudyPlan']
export type StudySessionDone = Required<Pick<Schemas['StudySessionDone'], 'unit_ids' | 'active_seconds' | 'pause_done'>> & Schemas['StudySessionDone']
export type StudySessionView = Schemas['StudySessionView'] & Required<Pick<Schemas['StudySessionView'], 'unit_ids' | 'done_unit_ids' | 'excluded_unit_ids' | 'active_seconds' | 'estimate_minutes'>>
export type StudyPlan = Omit<Raw, 'history' | 'session' | 'estimates' | 'studied'> & { history: StudySessionDone[]; session: StudySessionView | null; estimates: Record<string, number>; studied: Record<string, number> }

/** Le liste vuote arrivano sempre come liste: il resto dello Studio non deve controllarle. */
function normalizePlan(raw: Raw): StudyPlan {
  const session = raw.session ? {
    ...raw.session, unit_ids: raw.session.unit_ids ?? [], done_unit_ids: raw.session.done_unit_ids ?? [],
    excluded_unit_ids: raw.session.excluded_unit_ids ?? [], active_seconds: raw.session.active_seconds ?? 0,
    estimate_minutes: raw.session.estimate_minutes ?? 0,
  } : null
  return {
    ...raw, session, estimates: raw.estimates ?? {}, studied: raw.studied ?? {},
    history: (raw.history ?? []).map((h) => ({ ...h, unit_ids: h.unit_ids ?? [], active_seconds: h.active_seconds ?? 0, pause_done: h.pause_done ?? false })),
  }
}

export const planKeys = { lesson: (lessonId: number) => ['study-plan', lessonId] as const }

const path = (lessonId: number) => ({ params: { path: { lesson_id: lessonId } } })

/** Bussola: sessione aperta, pausa, sessioni fatte, stime dei tempi e riepilogo della lezione. */
export function useStudyPlan(lessonId: number | null | undefined) {
  return useQuery({
    queryKey: planKeys.lesson(lessonId ?? 0),
    queryFn: async () => normalizePlan(await unwrap(api.GET('/api/v1/lessons/{lesson_id}/study/session', path(lessonId!)))),
    enabled: Boolean(lessonId),
  })
}

function usePlanMutation<V>(lessonId: number, fn: (vars: V) => Promise<unknown>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (vars: V) => normalizePlan(await fn(vars) as Schemas['StudyPlan']),
    onSuccess: (plan) => { client.setQueryData(planKeys.lesson(lessonId), plan) },
  })
}

/** Fissa la sessione da un'unità a un'altra (o ne sposta gli estremi). */
export function useSetSession(lessonId: number) {
  return usePlanMutation(lessonId, (vars: { first: string; last: string; pauseMinutes?: number | null }) =>
    unwrap(api.PUT('/api/v1/lessons/{lesson_id}/study/session', { ...path(lessonId), body: { first: vars.first, last: vars.last, pause_minutes: vars.pauseMinutes ?? null } })))
}

export function useClearSession(lessonId: number) {
  return usePlanMutation(lessonId, () => unwrap(api.DELETE('/api/v1/lessons/{lesson_id}/study/session', path(lessonId))))
}

/** Secondi della pausa in fondo alla sessione: 0 la toglie. */
export function useSetPause(lessonId: number) {
  return usePlanMutation(lessonId, (seconds: number) =>
    unwrap(api.PUT('/api/v1/lessons/{lesson_id}/study/session/pause', { ...path(lessonId), body: { seconds } })))
}

export function useStartPause(lessonId: number) {
  return usePlanMutation(lessonId, () => unwrap(api.POST('/api/v1/lessons/{lesson_id}/study/session/pause/start', path(lessonId))))
}

/** Salta la pausa della sessione aperta o, con sessionId, quella ancora in corso di una sessione chiusa. */
export function useSkipPause(lessonId: number) {
  return usePlanMutation(lessonId, (sessionId?: string) => unwrap(api.POST('/api/v1/lessons/{lesson_id}/study/session/pause/skip', {
    params: { path: { lesson_id: lessonId }, query: sessionId ? { session_id: sessionId } : {} },
  })))
}

export function useSummarySeen(lessonId: number) {
  return usePlanMutation(lessonId, () => unwrap(api.POST('/api/v1/lessons/{lesson_id}/study/summary/seen', path(lessonId))))
}

/** Tempo attivo di lettura (secondi, al massimo 120 per invio), finito `ago` secondi fa. */
export function sendStudyTime(lessonId: number, unitId: string, seconds: number, keepalive = false, ago = 0) {
  return unwrap(api.POST('/api/v1/lessons/{lesson_id}/study/time', {
    ...path(lessonId), body: { unit_id: unitId, seconds: Math.min(120, Math.round(seconds * 10) / 10), ago: Math.round(ago), client: pageClient() }, keepalive,
  })).catch(() => undefined)
}

/** Secondi senza mouse e tastiera sul computer di RT (in qualunque app); null dove non si sa. */
export function getSystemIdle(): Promise<number | null> {
  return unwrap(api.GET('/api/v1/study/system-idle', {})).then((r) => r.seconds ?? null).catch(() => null)
}

/** Tempo misurato su tutte le lezioni e il tuo ritmo (pannello dello Studio). */
export function useStudyTimes() {
  return useQuery({
    queryKey: ['study-times'],
    queryFn: async () => unwrap(api.GET('/api/v1/study/times', {})),
  })
}

/** «2 h 10 min», con le medie per lezione e per unità. */
export function timeAverages(t: { seconds?: number; lessons?: number; units?: number }) {
  const seconds = t.seconds ?? 0
  return {
    total: formatDuration(seconds),
    perLesson: t.lessons ? formatDuration(seconds / t.lessons) : null,
    perUnit: t.units ? formatDuration(seconds / t.units) : null,
  }
}

/** «~8 min», «<1 min». */
export function formatMinutes(minutes: number): string {
  if (minutes < 1) return '<1 min'
  if (minutes < 60) return `${Math.round(minutes)} min`
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes - h * 60)
  return m ? `${h} h ${m} min` : `${h} h`
}

/** Stima: «~12 min», sotto il minuto «<1 min» (senza la tilde, che ripeterebbe l'approssimazione). */
export function formatEstimate(minutes: number): string {
  return minutes < 1 ? '<1 min' : `~${formatMinutes(minutes)}`
}

/** Durata di una pausa: «10 min» o, con i secondi, «4:30 min». */
export function formatPause(seconds: number, unit = 'min'): string {
  const rest = seconds % 60
  return rest ? `${Math.floor(seconds / 60)}:${String(rest).padStart(2, '0')} ${unit}` : `${seconds / 60} ${unit}`
}

/** Tempo vero: sotto il minuto in secondi. */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} s`
  return formatMinutes(seconds / 60)
}

export const RATE_SOURCE: Record<StudyPlan['rate']['source'], string> = {
  impostata: 'velocità di studio impostata',
  'tuo-ritmo': 'il tuo ritmo',
  lezione: 'il tuo ritmo in questa lezione',
}

/**
 * Unità di una sessione veloce: dalla prima da fare (non saltata in Studio) finché la stima
 * arriva vicina ai minuti chiesti; se ne restano meno, tutte le rimaste.
 */
export function quickSession(units: { id: string; skipped: boolean }[], estimates: Record<string, number>, minutes: number): { first: string; last: string } | null {
  const start = units.findIndex((u) => !u.skipped)
  if (start < 0) return null
  let total = 0
  let last = start
  for (let i = start; i < units.length; i++) {
    if (units[i].skipped) continue
    const add = estimates[units[i].id] ?? 0
    if (i > start && total + add > minutes + 5) break
    total += add
    last = i
  }
  return { first: units[start].id, last: units[last].id }
}
