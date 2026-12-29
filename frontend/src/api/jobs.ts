import { subjectsKeys } from './subjects'
/**
 * Hook di job, importazione e outline (RT4-F4). Lo stato dei job si rilegge sempre dall'API:
 * il canale live (liveUpdates.ts) dice quando rileggere; lo stream SSE del singolo job
 * (useJobEvents) mostra i suoi eventi dal vivo.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { isPageHidden, onVisibilityChange } from '@/lib/visibility'
import { api, unwrap, type Schemas } from './client'
import { lessonKeys, queryKeys } from './hooks'
import type { paths } from './schema'
import { xhrFetch, type UploadProgress } from './upload'
import { isActive, mergeEvents, type JobEvent } from '@/lib/jobs'

export type JobFilters = { state?: string; lesson_id?: number; limit?: number; include_documents?: boolean }

export const jobKeys = {
  all: ['jobs'] as const,
  list: (filters: JobFilters) => ['jobs', 'list', filters] as const,
  job: (id: string) => ['jobs', 'job', id] as const,
  workers: ['workers'] as const,
  outline: (lessonId: number) => ['outline', lessonId] as const,
}

/** Dopo un job o una decisione cambiano lezioni, fasi, outline e job: si rilegge tutto. */
export function invalidateAfterJob(client: QueryClient, lessonId?: number | null) {
  void client.invalidateQueries({ queryKey: ['calendar'] })
  void client.invalidateQueries({ queryKey: subjectsKeys.all })
  void client.invalidateQueries({ queryKey: ['enrichment'] })
  void client.invalidateQueries({ queryKey: jobKeys.all })
  void client.invalidateQueries({ queryKey: queryKeys.allLessons })
  if (lessonId != null) {
    void client.invalidateQueries({ queryKey: queryKeys.lesson(lessonId) })
    void client.invalidateQueries({ queryKey: jobKeys.outline(lessonId) })
  }
}

/** Elenchi dei job: li aggiorna il canale live (liveUpdates.ts) a ogni evento di un job. */
export function useJobs(filters: JobFilters = {}) {
  const query = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined && v !== '')) as JobFilters
  return useQuery({
    queryKey: jobKeys.list(query),
    queryFn: () => unwrap(api.GET('/api/v1/jobs', { params: { query } })),
  })
}

export function useJob(id: string) {
  return useQuery({
    queryKey: jobKeys.job(id),
    queryFn: () => unwrap(api.GET('/api/v1/jobs/{job_id}', { params: { path: { job_id: id } } })),
    enabled: !!id,
  })
}

export function useWorkers() {
  return useQuery({
    queryKey: jobKeys.workers,
    queryFn: () => unwrap(api.GET('/api/v1/workers')),
    // Polling lento voluto: i worker vivi si vedono dai loro heartbeat, che non sono eventi.
    refetchInterval: 15_000,
  })
}

export function useCancelJob() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/api/v1/jobs/{job_id}/cancel', { params: { path: { job_id: id } } })),
    onSettled: (job) => invalidateAfterJob(client, job?.lesson_id),
  })
}

/**
 * POST /jobs/{id}/close: chiude un job fermo su una decisione senza annullarlo (la decisione si
 * prende poi dalla sua schermata, e non fa ripartire il job).
 */
export function useCloseJob() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/api/v1/jobs/{job_id}/close', { params: { path: { job_id: id } } })),
    onSettled: (job) => invalidateAfterJob(client, job?.lesson_id),
  })
}

export function useConfirmJobSpend() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/api/v1/jobs/{job_id}/confirm-spend', { params: { path: { job_id: id } } })),
    onSettled: (job) => invalidateAfterJob(client, job?.lesson_id),
  })
}

/** POST /jobs/{id}/retry: job nuovo (stesso tipo e payload) collegato a quello fallito. */
export function useRetryJob() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/api/v1/jobs/{job_id}/retry', { params: { path: { job_id: id } } })),
    onSettled: (accepted) => {
      invalidateAfterJob(client, accepted?.lesson_id)
      if (accepted?.lesson_id != null) void client.invalidateQueries({ queryKey: lessonKeys.all(accepted.lesson_id) })
    },
  })
}

/** POST /jobs/{id}/dismiss: chiude l'avviso di un job fallito senza eliminare la lezione né il job. */
export function useDismissJob() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/api/v1/jobs/{job_id}/dismiss', { params: { path: { job_id: id } } })),
    onSettled: (job) => {
      invalidateAfterJob(client, job?.lesson_id)
      if (job?.id) void client.invalidateQueries({ queryKey: jobKeys.job(job.id) })
      if (job?.lesson_id != null) void client.invalidateQueries({ queryKey: lessonKeys.all(job.lesson_id) })
    },
  })
}

// Contratto 4.2.5b2: alla fusione si passa a schema.d.ts
export type NewLesson = {
  files: File[]
  materiali?: File[]
  opzioni?: Record<string, import('./archive').SourceOptions>
  principale?: string
  allega_materiali?: boolean
  calendar_entry_id?: string
  calendar_date?: string
  date: string
  materia: string
  docente: string
  ora?: string
  run: boolean
  mock: boolean
  auto_accept: boolean
  with_review: boolean
  with_enrichment?: boolean
  unisci?: boolean
  consenti_duplicato?: boolean
  commento_ia?: string
}

/** POST /lessons multipart con avanzamento dell'upload. Gira nella coda dei caricamenti
 * (lib/uploadQueue): continua anche a finestra chiusa e si annulla con `signal`. */
export function sendLesson(input: NewLesson, onProgress: (progress: UploadProgress) => void, signal: AbortSignal) {
  const form = new FormData()
  for (const file of input.files) form.append('audio', file, file.name)
  if (input.materiali) {
    for (const file of input.materiali) form.append('materiali', file, file.name)
  }
  if (input.opzioni) form.append('opzioni', JSON.stringify(input.opzioni))
  if (input.principale) form.append('principale', input.principale)
  if (input.allega_materiali !== undefined) form.append('allega_materiali', String(input.allega_materiali))
  if (input.unisci !== undefined) form.append('unisci', String(input.unisci))
  if (input.calendar_entry_id) form.append('calendar_entry_id', input.calendar_entry_id)
  if (input.calendar_date) form.append('calendar_date', input.calendar_date)
  form.append('date', input.date)
  form.append('materia', input.materia)
  form.append('docente', input.docente)
  form.append('ora', input.ora ?? '')
  form.append('run', String(input.run))
  form.append('mock', String(input.mock))
  form.append('auto_accept', String(input.auto_accept))
  form.append('with_review', String(input.with_review))
  if (input.with_enrichment !== undefined) form.append('with_enrichment', String(input.with_enrichment))
  if (input.consenti_duplicato !== undefined) form.append('consenti_duplicato', String(input.consenti_duplicato))
  if (input.commento_ia?.trim()) form.append('commento_ia', input.commento_ia.trim())
  const body = {
    audio: input.files.map((f) => f.name),
    appunti: '',
    date: input.date,
    materia: input.materia,
    docente: input.docente,
    ora: input.ora ?? '',
    run: input.run,
    mock: input.mock,
    auto_accept: input.auto_accept,
    with_review: input.with_review,
    with_enrichment: input.with_enrichment,
  } as Schemas['Body_create_lesson_api_v1_lessons_post']
  return unwrap(api.POST('/api/v1/lessons', { body, bodySerializer: () => form, fetch: xhrFetch(form, onProgress), signal }))
}

/** Una lezione nel conflitto "già presente": quella dell'utente (existing) o quella del pacchetto (incoming). */
export type ImportedLessonInfo = { lesson_id?: number; data: string; ora: string; materia: string; titolo: string; argomenti: string; folder_name: string }
/** Esito di un archivio nel risultato del job import_lesson_zips. */
export type ZipImportItem = {
  file: string
  status: 'imported' | 'rejected' | 'conflict'
  lesson_id?: number | null
  replaced_lesson_id?: number | null
  reason?: string | null
  code?: string | null
  /** Solo per i conflitti: lo ZIP caricato e, se è un gruppo, la lezione al suo interno. */
  archive?: string
  member?: string
  existing?: ImportedLessonInfo
  incoming?: ImportedLessonInfo
  can_keep_both?: boolean
}
export type ZipImportResult = { results: ZipImportItem[]; imported: number; rejected: number; conflicts?: number }
/** Scelta per una lezione già presente, da rimandare con lo ZIP. */
export type ZipImportDecision = { file: string; member?: string; action: 'replace' | 'keep'; lesson_id?: number }

/** POST /lessons/import-zip multipart con avanzamento dell'upload: accoda il job
 * import_lesson_zips (202). I rifiuti immediati (nome, firma ZIP) tornano nel risultato del job;
 * se nessun archivio è valido l'API risponde subito 422. */
export function sendLessonZips(files: File[], onProgress: (progress: UploadProgress) => void, signal: AbortSignal,
  decisions?: ZipImportDecision[]) {
  const form = new FormData()
  for (const file of files) form.append('archives', file, file.name)
  if (decisions?.length) form.append('decisions', JSON.stringify(decisions))
  const body = { archives: files.map((f) => f.name), decisions: decisions?.length ? JSON.stringify(decisions) : undefined } satisfies Schemas['Body_import_lesson_zips_api_v1_lessons_import_zip_post']
  return unwrap(api.POST('/api/v1/lessons/import-zip', { body, bodySerializer: () => form, fetch: xhrFetch(form, onProgress), signal }))
}

// ---------------------------------------------------------------- outline

export function useOutline(lessonId: number, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: jobKeys.outline(lessonId),
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/outline', { params: { path: { lesson_id: lessonId } } })),
    enabled: Number.isFinite(lessonId) && (options?.enabled ?? true),
    retry: false,
  })
}

export function useApproveOutline(lessonId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/lessons/{lesson_id}/outline/approve', { params: { path: { lesson_id: lessonId } } })),
    onSettled: () => invalidateAfterJob(client, lessonId),
  })
}

export function useReviseOutline(lessonId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: Schemas['OutlineRevision']) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/outline/revise', { params: { path: { lesson_id: lessonId } }, body })),
    onSettled: () => invalidateAfterJob(client, lessonId),
  })
}

export function useSuspendOutline(lessonId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/outline/suspend', { params: { path: { lesson_id: lessonId } } })),
    onSettled: () => invalidateAfterJob(client, lessonId),
  })
}

// ---------------------------------------------------------------- eventi live (SSE)

const EVENTS_PATH = '/api/v1/jobs/{job_id}/events' satisfies keyof paths

export type StreamStatus = 'connecting' | 'open' | 'reconnecting' | 'ended' | 'error'

/**
 * Eventi del job da GET /jobs/{id}/events (EventSource). Il browser si riconnette da solo
 * dopo una disconnessione mandando Last-Event-ID, così lo stream riprende dall'ultimo evento
 * ricevuto. Il server chiude lo stream ('end') quando il job finisce o aspetta una decisione;
 * se poi il job riparte (decisione presa) lo stream si riapre dall'ultimo id.
 * Ogni evento fa rileggere il job dall'API, la fine anche lezioni e outline.
 */
export function useJobEvents(
  jobId: string,
  job?: Pick<Schemas['Job'], 'state' | 'lesson_id'>,
  dataUpdatedAt = 0,
  onEvent?: (event: JobEvent) => void,
) {
  const client = useQueryClient()
  const [events, setEvents] = useState<JobEvent[]>([])
  const [status, setStatus] = useState<StreamStatus>('connecting')
  const [endedAt, setEndedAt] = useState(0)
  const lastId = useRef(0)
  const lessonId = useRef(job?.lesson_id)
  const onEventRef = useRef(onEvent)
  useEffect(() => {
    lessonId.current = job?.lesson_id
    onEventRef.current = onEvent
  }, [job?.lesson_id, onEvent])

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setEvents([])
    lastId.current = 0
    setEndedAt(0)
    setStatus('connecting')
  }, [jobId])

  // riaperto solo se, dopo la fine, l'API dice che il job è di nuovo attivo
  const shouldStream = !!jobId && (endedAt === 0 || (dataUpdatedAt > endedAt && isActive(job?.state)))

  useEffect(() => {
    if (!shouldStream) return
    let refresh: ReturnType<typeof setTimeout> | undefined
    let source: EventSource | null = null
    let lastProgressText: string | null = null

    const refetchJob = (delayMs = 300) => {
      clearTimeout(refresh)
      refresh = setTimeout(() => void client.invalidateQueries({ queryKey: jobKeys.job(jobId) }), delayMs)
    }

    const types = [
      'job_queued', 'job_started', 'job_requeued', 'job_resumed', 'job_cancel_requested', 'job_waiting', 'job_finished', 'job_dismissed',
      'review_units_queued', 'review_unit_started', 'review_unit_done', 'phase_started', 'phase_progress', 'phase_completed', 'phase_failed', 'cost_updated', 'decision_required', 'notice',
    ]

    const onEvent = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as JobEvent
      lastId.current = Math.max(lastId.current, event.id)
      if (event.type === 'phase_progress') {
        const text = `${(event.payload as { phase?: string } | null)?.phase ?? ''}:${(event.payload as { current?: unknown } | null)?.current ?? ''}:${(event.payload as { message?: string } | null)?.message ?? ''}`
        if (text === lastProgressText) {
          onEventRef.current?.(event)
          return
        }
        lastProgressText = text
      } else {
        lastProgressText = null
      }
      setEvents((current) => mergeEvents(current, [event]))
      setStatus('open')
      refetchJob(event.type === 'phase_progress' ? 2000 : 300)
      onEventRef.current?.(event)
    }

    const disconnect = () => {
      clearTimeout(refresh)
      refresh = undefined
      source?.close()
      source = null
    }

    const connect = () => {
      if (isPageHidden() || source) return
      const url = `${EVENTS_PATH.replace('{job_id}', encodeURIComponent(jobId))}?after=${lastId.current}`
      const es = new EventSource(url, { withCredentials: true })
      source = es
      es.onopen = () => {
        setEndedAt(0)
        setStatus('open')
      }
      es.onerror = () => setStatus(es.readyState === EventSource.CLOSED ? 'error' : 'reconnecting')
      es.onmessage = () => undefined
      for (const type of types) es.addEventListener(type, onEvent)
      es.addEventListener('end', () => {
        es.close()
        source = null
        setStatus('ended')
        setEndedAt(Date.now())
        clearTimeout(refresh)
        void client.invalidateQueries({ queryKey: jobKeys.job(jobId) })
        invalidateAfterJob(client, lessonId.current)
      })
    }

    const stopVisibility = onVisibilityChange((hidden) => {
      if (hidden) disconnect()
      else connect()
    })
    connect()
    return () => {
      stopVisibility()
      disconnect()
    }
  }, [client, jobId, shouldStream])

  return { events, status }
}
