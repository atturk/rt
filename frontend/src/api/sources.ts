// Contratto 4.2.5b2: alla fusione si passa a schema.d.ts
import type { SourceOptions } from './archive'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage, unwrap, type Schemas } from './client'
import { invalidateAfterJob } from './jobs'
import { jobFinished, useJobStatus } from './jobStatus'

export type SourceKind = 'audio' | 'appunti' | 'materiale'

export type SourcePartItem = {
  nome: string
  durata?: string | null
  durata_s?: number | null
}

export type SourceItem = {
  id: string
  tipo: SourceKind
  file: string
  impronta: string
  aggiunta_il: string
  ordine: number
  nome: string
  durata_s?: number | null
  pagine?: number[] | null
  pagine_totali?: number | null
  estrai?: 'testo' | 'immagini' | null
  uso?: 'contesto' | 'integra' | null
  affidabilita?: 'alta' | 'normale' | 'bassa' | null
  nota?: string | null
  parole?: number | null
  usata: boolean
  parti?: SourcePartItem[] | null
}

export type LastUpdateInfo = {
  modo: 'extend' | 'rebuild'
  unita_nuove: number
  unita_cambiate: number
  il: string
}

export type UnplacedMaterial = {
  source_id: string
  source_file: string
  page: number
  text?: string
  macro_id?: string | null
  immagini?: string[]
}

export type SourcesView = {
  sources: SourceItem[]
  has_unused_sources: boolean
  can_undo: boolean
  reingest_available?: boolean
  reingest_reason?: string | null
  ultimo_aggiornamento?: LastUpdateInfo | null
  principale: string
  ordine_usato: string[]
  principale_usato: string | null
  solo_ricostruzione: boolean
  fonti_tolte_usate?: string[]
  unplaced?: UnplacedMaterial[]
  ripresa?: UpdateResume | null
}

/** Aggiornamento fallito a metà: il lavoro fatto è da parte e «Riprendi» lo completa. */
export type UpdateResume = {
  modo: 'extend' | 'rebuild'
  unita_fatte: number
  unita_totali: number
  il?: string | null
}

export type LessonVersion = {
  id: string
  il: string
  modo: 'import' | 'extend' | 'rebuild' | 'restore'
  fonti_aggiunte: string[]
  unita_nuove: number
  unita_cambiate: number
  attuale: boolean
}

export const sourcesKeys = {
  all: (lessonId: number) => ['lessons', lessonId, 'sources'] as const,
  versions: (lessonId: number) => ['lessons', lessonId, 'versions'] as const,
  unitMedia: (lessonId: number) => ['lessons', lessonId, 'unit-media'] as const,
}

export type UnitMedia = Schemas['UnitMedia']
export type MediaSource = Schemas['MediaSource']
export type UpdateOptions = { reingest?: boolean; with_review?: boolean; resume?: boolean; unit_media?: boolean; media_sources?: MediaSource[] }

export const sourcesApi = {
  getSources: (lessonId: number): Promise<SourcesView> =>
    unwrap((api as any).GET(`/api/v1/lessons/${lessonId}/sources`)),

  addAudio: (
    lessonId: number,
    file: File | File[],
    ordine?: number,
    unisci: boolean = true,
  ): Promise<SourceItem | SourceItem[]> => {
    const form = new FormData()
    form.append('tipo', 'audio')
    const files = Array.isArray(file) ? file : [file]
    for (const f of files) form.append('file', f, f.name)
    form.append('unisci', String(unisci))
    if (ordine !== undefined) form.append('ordine', String(ordine))
    return unwrap((api as any).POST(`/api/v1/lessons/${lessonId}/sources`, { bodySerializer: () => form, body: form }))
  },

  addNotes: (lessonId: number, testo: string, ordine?: number): Promise<SourceItem> => {
    const form = new FormData()
    form.append('tipo', 'appunti')
    form.append('testo', testo)
    if (ordine !== undefined) form.append('ordine', String(ordine))
    return unwrap((api as any).POST(`/api/v1/lessons/${lessonId}/sources`, { bodySerializer: () => form, body: form }))
  },

  addMaterials: (lessonId: number, files: File[], options: SourceOptions = {}): Promise<SourceItem[]> => {
    const form = new FormData()
    form.append('tipo', 'materiale')
    for (const [key, value] of Object.entries(options)) if (value != null) form.append(key, Array.isArray(value) ? value.join(',') : value)
    for (const f of files) form.append('file', f, f.name)
    return unwrap((api as any).POST(`/api/v1/lessons/${lessonId}/sources`, { bodySerializer: () => form, body: form }))
  },

  patchSource: (lessonId: number, sid: string, options: SourceOptions): Promise<Schemas['Source']> =>
    unwrap(api.PATCH('/api/v1/lessons/{lesson_id}/sources/{sid}', { params: { path: { lesson_id: lessonId, sid } }, body: options })),

  deleteSource: (lessonId: number, sid: string): Promise<void> =>
    unwrap((api as any).DELETE(`/api/v1/lessons/${lessonId}/sources/${encodeURIComponent(sid)}`)),

  restoreRemoved: (lessonId: number): Promise<SourcesView> =>
    unwrap((api as any).POST(`/api/v1/lessons/${lessonId}/sources/restore-removed`)),

  reorder: (lessonId: number, ids: string[]): Promise<SourcesView> =>
    unwrap((api as any).PUT(`/api/v1/lessons/${lessonId}/sources/order`, { body: { ids } })),

  setPrimary: (lessonId: number, id: string): Promise<SourcesView> =>
    unwrap((api as any).PUT(`/api/v1/lessons/${lessonId}/sources/primary`, { body: { id } })),

  getUnitMedia: (lessonId: number): Promise<UnitMedia> =>
    unwrap(api.GET('/api/v1/lessons/{lesson_id}/unit-media', { params: { path: { lesson_id: lessonId } } })),

  updateLesson: (lessonId: number, mode: 'extend' | 'rebuild', options: UpdateOptions = {}): Promise<{ job_id: string }> =>
    unwrap((api as any).POST(`/api/v1/lessons/${lessonId}/update`, { body: { mode, ...options } })),

  undoUpdate: (lessonId: number): Promise<{ status: string }> =>
    unwrap((api as any).POST(`/api/v1/lessons/${lessonId}/update/undo`)),

  getVersions: (lessonId: number): Promise<LessonVersion[]> =>
    unwrap((api as any).GET(`/api/v1/lessons/${lessonId}/versions`)),

  restoreVersion: (lessonId: number, vid: string): Promise<{ job_id: string }> =>
    unwrap((api as any).POST(`/api/v1/lessons/${lessonId}/versions/${encodeURIComponent(vid)}/restore`)),
}

export function useSources(lessonId: number) {
  return useQuery({
    queryKey: sourcesKeys.all(lessonId),
    queryFn: () => sourcesApi.getSources(lessonId),
    enabled: Number.isFinite(lessonId),
  })
}

/** Immagini messe dall'utente nelle unità (contesto della rielaborazione, possibili fonti). */
export function useUnitMedia(lessonId: number, enabled = true) {
  return useQuery({
    queryKey: sourcesKeys.unitMedia(lessonId),
    queryFn: () => sourcesApi.getUnitMedia(lessonId),
    enabled: Number.isFinite(lessonId) && enabled,
    staleTime: 0,
  })
}

export function useVersions(lessonId: number, enabled = true) {
  return useQuery({
    queryKey: sourcesKeys.versions(lessonId),
    queryFn: () => sourcesApi.getVersions(lessonId),
    enabled: Number.isFinite(lessonId) && enabled,
  })
}

export function useReorderSources(lessonId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => sourcesApi.reorder(lessonId, ids),
    onSuccess: (data) => {
      queryClient.setQueryData(sourcesKeys.all(lessonId), data)
    },
  })
}

export function useSetPrimarySource(lessonId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => sourcesApi.setPrimary(lessonId, id),
    onSuccess: (data) => {
      queryClient.setQueryData(sourcesKeys.all(lessonId), data)
    },
  })
}

export function useDeleteSource(lessonId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (sid: string) => sourcesApi.deleteSource(lessonId, sid),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: sourcesKeys.all(lessonId) })
    },
  })
}

export function useUpdateLesson(lessonId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: 'extend' | 'rebuild' | 'resume' | ({ mode: 'extend' | 'rebuild'; with_review: boolean } & Omit<UpdateOptions, 'resume' | 'with_review'>)) =>
      input === 'resume' ? sourcesApi.updateLesson(lessonId, 'extend', { resume: true })
      : typeof input === 'string' ? sourcesApi.updateLesson(lessonId, input) : (() => {
        const { mode, ...options } = input
        return sourcesApi.updateLesson(lessonId, mode, {
          ...options,
          ...(options.unit_media === false ? {} : { unit_media: undefined }),
          ...(options.media_sources?.length ? {} : { media_sources: undefined }),
        })
      })(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: sourcesKeys.all(lessonId) })
      queryClient.invalidateQueries({ queryKey: sourcesKeys.versions(lessonId) })
      queryClient.invalidateQueries({ queryKey: sourcesKeys.unitMedia(lessonId) })
    },
  })
}

export function useUndoUpdate(lessonId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => sourcesApi.undoUpdate(lessonId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: sourcesKeys.all(lessonId) })
      queryClient.invalidateQueries({ queryKey: sourcesKeys.versions(lessonId) })
    },
  })
}

export function useRestoreVersion(lessonId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (vid: string) => sourcesApi.restoreVersion(lessonId, vid),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: sourcesKeys.all(lessonId) })
      queryClient.invalidateQueries({ queryKey: sourcesKeys.versions(lessonId) })
    },
  })
}

/**
 * Ordine completo per "Rimetti com'era": PUT order vuole ogni fonte attuale una volta sola,
 * quindi le parti audio già usate tornano nell'ordine di ordine_usato dentro i posti che occupano
 * ora, e tutte le altre fonti (anche le nuove) restano dove sono.
 */
export function usedOrderIds(sources: SourceItem[], ordineUsato: string[]): string[] {
  const audio = new Set(sources.filter((s) => s.tipo === 'audio').map((s) => s.id))
  const used = ordineUsato.filter((id) => audio.has(id))
  const usedSet = new Set(used)
  let next = 0
  return sources.map((s) => (usedSet.has(s.id) ? used[next++] : s.id))
}

/**
 * Rimette ordine e principale dell'ultimo aggiornamento. Le due PUT vanno in sequenza: il lucchetto
 * della lezione non aspetta e due richieste insieme darebbero 409 lesson_busy.
 */
export function useResetSelection(lessonId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (view: SourcesView) => {
      let current = view.fonti_tolte_usate?.length ? await sourcesApi.restoreRemoved(lessonId) : view
      const ids = usedOrderIds(current.sources, current.ordine_usato ?? [])
      if (ids.length > 0 && ids.some((id, i) => id !== current.sources[i].id)) {
        current = await sourcesApi.reorder(lessonId, ids)
      }
      const primary = view.principale_usato
      if (primary && current.principale !== primary && current.sources.some((s) => s.id === primary)) {
        current = await sourcesApi.setPrimary(lessonId, primary)
      }
      return current
    },
    onSuccess: (data) => {
      queryClient.setQueryData(sourcesKeys.all(lessonId), data)
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: sourcesKeys.all(lessonId) })
    },
  })
}

/**
 * Segue il job di un aggiornamento o di un ripristino: avanzamento per la riga sopra il testo e,
 * a job finito, rilettura di fonti, versioni e lezione.
 */
export function useSourcesJob(lessonId: number, shared?: 'update') {
  const queryClient = useQueryClient()
  const [localJobId, setLocalJobId] = useState<string | null>(null)
  // Condiviso: la riga in pagina e quella nel pannello Dettagli seguono lo stesso aggiornamento.
  const sharedKey = ['sources-job', lessonId, shared ?? ''] as const
  const sharedJob = useQuery({ queryKey: sharedKey, queryFn: () => null as string | null, enabled: false, initialData: null, staleTime: Infinity, gcTime: Infinity })
  const jobId = shared ? (sharedJob.data ?? null) : localJobId
  const setJobId = shared ? (id: string | null) => queryClient.setQueryData(sharedKey, id) : setLocalJobId
  const job = useJobStatus(jobId)
  const finished = jobFinished(job.data)
  const notified = useRef<string | null>(null)
  useEffect(() => {
    if (!jobId || !finished || notified.current === jobId) return
    notified.current = jobId
    invalidateAfterJob(queryClient, lessonId)
    void queryClient.invalidateQueries({ queryKey: ['lesson', lessonId] })
  }, [jobId, finished, lessonId, queryClient])
  const progress = job.data?.progress as { message?: string; current?: number; total?: number } | null | undefined
  const failed = job.data?.state === 'failed'
  return {
    jobId,
    start: setJobId,
    running: !!jobId && !finished && !job.isError,
    percent: progress?.total ? Math.round(((progress.current ?? 0) / progress.total) * 100) : null,
    message: progress?.message ?? null,
    // Modalità vera del job (Estendi/Ricostruisci), uguale per tutte le righe che lo seguono.
    mode: (job.data?.payload as { mode?: string } | undefined)?.mode ?? null,
    error: job.isError
      ? errorMessage(job.error)
      : failed
        ? (job.data?.error_message || job.data?.error || 'Aggiornamento non riuscito.')
        : null,
  }
}
