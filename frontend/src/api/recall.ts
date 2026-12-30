import { useCallback } from 'react'
import { useParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, CSRF_COOKIE, CSRF_HEADER, readCookie, toApiError, unwrap, type Schemas } from './client'
import { formData } from './jobStatus'

export type RecallType = string
export type RecallGenerateType = RecallType | 'consigliato'
export type RecallTypeInfo = Schemas['RecallTypeInfo']
export const BASE_RECALL_TYPES: RecallTypeInfo[] = [
  { id: 'quiz', nome: 'Quiz', icona: 'ListChecks', custom: false, available: true },
  { id: 'mirata', nome: 'Mirata', icona: 'MessageSquare', custom: false, available: true },
  { id: 'vasta', nome: 'Vasta', icona: 'Brain', custom: false, available: true },
]
export function useRecallTypes(lessonId?: number | null, materia?: string) {
  const params = useParams()
  const client = useQueryClient()
  // Nello Studio di una selezione la lezione corrente è già osservata da useStudyLesson.
  const study = client.getQueryCache().findAll({ queryKey: ['recall'], type: 'active' }).find(query => query.queryKey[2] === 'study')
  const id = lessonId ?? (params.lessonId ? Number(params.lessonId) : !materia && study ? Number(study.queryKey[1]) : undefined)
  return useQuery({
    queryKey: ['recall-types', id ?? null, materia ?? null],
    enabled: Boolean(id || materia),
    placeholderData: BASE_RECALL_TYPES,
    queryFn: () => unwrap(api.GET('/api/v1/recall/types', { params: { query: { lesson_id: id, materia } } })),
  })
}
// Contratto 4.2.5b2: alla fusione si passa a schema.d.ts
export type RecallQuestion = Schemas['RecallQuestion'] & { precedente?: boolean }
export type RecallAnswerRecord = Schemas['RecallAnswerRecord']
export type RecallRoundRecord = Schemas['RecallRoundRecord']
export type Vote = 'up' | 'down' | 'lightning'

export const recallKeys = {
  overview: (id: number) => ['recall', id, 'overview'] as const,
  history: (id: number) => ['recall', id, 'history'] as const,
  units: (id: number) => ['recall', id, 'units'] as const,
  questions: (id: number, reveal: boolean) => ['recall', id, 'questions', reveal] as const,
  study: (id: number) => ['recall', id, 'study'] as const,
  all: (id: number) => ['recall', id] as const,
}

const path = (id: number) => ({ path: { lesson_id: id } })

export function useRecallOverview(id: number) {
  return useQuery({
    queryKey: recallKeys.overview(id),
    enabled: id > 0,
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/recall', { params: path(id) })),
  })
}

export function useRecallHistory(id: number, enabled = true) {
  return useQuery({
    queryKey: recallKeys.history(id),
    enabled,
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/recall/history', { params: path(id) })),
  })
}

/** Dopo ogni scrittura si rilegge pool e storico dall'API senza bloccare la mutazione. */
function useRecallMutation<TVars, TData>(id: number, fn: (vars: TVars) => Promise<TData>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: recallKeys.all(id) })
    },
  })
}

/** Prefetch in background dei dati statici utili dopo una valutazione o risposta al quiz. */
export function usePrefetchRecallStatic() {
  const client = useQueryClient()
  return useCallback(
    (lessonId: number) => {
      if (!lessonId) return
      void client.prefetchQuery({
        queryKey: recallKeys.study(lessonId),
        queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/study', { params: path(lessonId) })),
        staleTime: 60_000,
      })
    },
    [client],
  )
}

export type GenerateRecallOptions = {
  qtype?: RecallGenerateType | null
  count?: number | null
  instructions?: string | null
  unit_ids?: string[] | null
  selection?: string | null
  mock?: boolean
}

export function useGenerateRecall(id: number) {
  return useRecallMutation(id, (options: GenerateRecallOptions | RecallType | null = null) => {
    const body: Schemas['RecallGenerate'] =
      typeof options === 'string' || options === null
        ? { qtype: options ?? null, mock: false, whole_set: false }
        : { mock: false, whole_set: false, ...options }
    return unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/generate', { params: path(id), body }))
  })
}

export type RecallUnits = Schemas['RecallUnits']
export type RecallUnit = Schemas['RecallUnit']

/** Unità da cui il recaller genera le domande, con il giudizio del classificatore. */
export function useRecallUnits(id: number) {
  return useQuery({
    queryKey: recallKeys.units(id),
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/recall/units', { params: path(id) })),
  })
}

/** Salva la selezione (null: solo le rilevanti). La lista si aggiorna subito, senza aspettare l'API. */
export function useSelectRecallUnits(id: number) {
  const client = useQueryClient()
  const key = recallKeys.units(id)
  return useMutation({
    mutationFn: (unitIds: string[] | null) =>
      unwrap(api.PUT('/api/v1/lessons/{lesson_id}/recall/units', { params: path(id), body: { unit_ids: unitIds } })),
    onMutate: async (unitIds) => {
      await client.cancelQueries({ queryKey: key })
      const previous = client.getQueryData<RecallUnits>(key)
      if (previous && unitIds) {
        const picked = new Set(unitIds)
        const units = previous.units.map((u) => ({ ...u, selected: picked.has(u.unit_id) }))
        client.setQueryData<RecallUnits>(key, { ...previous, units, custom: true, selected: units.filter((u) => u.selected).length })
      }
      return { previous }
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) client.setQueryData(key, context.previous)
    },
    onSuccess: (data) => client.setQueryData(key, data),
    onSettled: () => client.invalidateQueries({ queryKey: recallKeys.overview(id) }),
  })
}

export type RecallQuestionDetail = Schemas['RecallQuestionDetail'] & { precedente?: boolean }

/** Tutte le domande della lezione da rivedere; le soluzioni di quelle da porre solo con reveal. */
export function useRecallQuestions(id: number, reveal: boolean, enabled = true) {
  return useQuery<{ questions: RecallQuestionDetail[] }>({
    queryKey: recallKeys.questions(id, reveal),
    enabled: enabled && id > 0,
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/recall/questions', { params: { ...path(id), query: { reveal } } })) as Promise<{ questions: RecallQuestionDetail[] }>,
  })
}

export function useDeleteQuestions(id: number) {
  return useRecallMutation(id, (questionIds: string[]) =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/questions/delete', { params: path(id), body: { question_ids: questionIds } })),
  )
}

export function useNextQuestion(id: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (vars: { qtype: RecallType | 'mista'; excludeId?: string; unitId?: string; questionIds?: string[] }) =>
      unwrap(
        api.POST('/api/v1/lessons/{lesson_id}/recall/next', {
          params: {
            ...path(id),
            query: {
              qtype: vars.qtype,
              exclude_id: vars.excludeId,
              unit_id: vars.unitId,
              question_ids: vars.questionIds?.length ? vars.questionIds.join(',') : undefined,
            },
          },
        }),
      ),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: recallKeys.overview(id) })
    },
  })
}

export type StudyLesson = Schemas['StudyLesson']
export type StudyUnit = Schemas['StudyUnit']

/** Studio: unità della lezione con testo, tratto d'audio e domande da porre (si rilegge dopo ogni risposta). */
export function useStudyLesson(id: number | null, refetchOnMount: true | 'always' = true) {
  return useQuery({
    queryKey: recallKeys.study(id ?? 0),
    enabled: id != null,
    refetchOnMount,
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/study', { params: path(id!) })),
  })
}

/** Domande solo su alcune unità: Domande su questa parte e "genera ora" dallo Studio.
 *  Senza `qtype` genera di tutti i tipi, come prima. */
export function useGenerateForUnits(id: number) {
  return useRecallMutation(id, (vars: { unitIds: string[]; qtype?: RecallGenerateType | null; count?: number | null; instructions?: string | null; wholeSet?: boolean }) =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/generate', {
      params: path(id),
      body: {
        qtype: vars.qtype ?? null, count: vars.count ?? null,
        instructions: vars.instructions?.trim() || null, mock: false, unit_ids: vars.unitIds,
        // Sessione di studio: una sola vasta su tutte le unità, tipi personalizzati solo nell'insieme.
        whole_set: Boolean(vars.wholeSet),
      },
    })),
  )
}

/** Quiz: risultato subito. Risposta aperta: job di valutazione (202). */
export function useAnswer(id: number, dailyReview = false) {
  return useRecallMutation(id, async (vars: { questionId: string; choice?: number; answer?: string; dontKnow?: boolean; isFollowup?: boolean; skipFollowup?: boolean; round?: number; mock?: boolean }) => {
    const res = await api.POST('/api/v1/lessons/{lesson_id}/recall/answer', {
      params: { ...path(id), ...(dailyReview ? { query: { daily_review: true } } : {}) },
      body: {
        question_id: vars.questionId,
        dont_know: vars.dontKnow ?? false,
        choice: vars.choice ?? null,
        answer: vars.answer ?? null,
        mock: vars.mock ?? false,
        is_followup: vars.isFollowup ?? false,
        skip_followup: vars.skipFollowup ?? false,
        ...(vars.round !== undefined ? { round: vars.round } : {}),
      },
    })
    const data = await unwrap(Promise.resolve(res))
    return res.response.status === 202 ? { job: data as unknown as Schemas['JobAccepted'] } : { quiz: data }
  })
}

export const recallApi = {
  transcribe: async (lessonId: number, audio: File): Promise<{ text: string }> => {
    const form = new FormData()
    form.append('audio', audio)
    const csrf = readCookie(CSRF_COOKIE)
    let response: Response
    try {
      response = await fetch(`/api/v1/lessons/${lessonId}/recall/transcribe`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: csrf ? { [CSRF_HEADER]: csrf } : {},
        body: form,
      })
    } catch {
      throw toApiError(0, undefined)
    }
    let body: unknown = undefined
    try {
      body = await response.json()
    } catch {
      // ignore non-json
    }
    if (!response.ok) throw toApiError(response.status, body)
    return body as { text: string }
  },
}

export function useTranscribeRecallAudio(lessonId: number) {
  return useMutation({
    mutationFn: (audio: File) => recallApi.transcribe(lessonId, audio),
  })
}

export function useAnswerVoice(id: number) {
  return useRecallMutation(id, (vars: { questionId: string; audio: Blob; isFollowup?: boolean; round?: number; mock?: boolean }) =>
    unwrap(
      api.POST('/api/v1/lessons/{lesson_id}/recall/answer-voice', {
        params: path(id),
        body: { question_id: vars.questionId, audio: '', mock: vars.mock ?? false, is_followup: vars.isFollowup ?? false, round: vars.round ?? null },
        bodySerializer: () => formData({ question_id: vars.questionId, audio: vars.audio, is_followup: String(vars.isFollowup ?? false), round: vars.round, mock: String(vars.mock ?? false) }),
      }),
    ),
  )
}

export function usePointsOpened(id: number) {
  return useMutation({
    mutationFn: (questionId: string) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/questions/{question_id}/points-opened', {
        params: { path: { lesson_id: id, question_id: questionId } },
      })),
  })
}

export function useVote(id: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (vars: { questionId: string; vote: Vote; reasons?: Schemas['RecallVote']['reasons']; comment?: string }) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/vote', { params: path(id), body: { question_id: vars.questionId, vote: vars.vote, reasons: vars.reasons ?? [], comment: vars.comment ?? null } })),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: recallKeys.history(id) })
      void client.invalidateQueries({ queryKey: ['recall', id, 'questions'] })
    },
  })
}

export function useRegenerateQuestion(id: number) {
  return useRecallMutation(id, (vars: { questionId: string; comment: string }) =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/regenerate', { params: path(id), body: { question_id: vars.questionId, comment: vars.comment, mock: false } })),
  )
}

/** Modifica a mano di una domanda: torna fra quelle da porre (4.2.2b3). */
export function useEditQuestion(id: number) {
  return useRecallMutation(id, (vars: { questionId: string; body: Schemas['RecallQuestionEdit'] }) =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/questions/{question_id}/edit', {
      params: { path: { lesson_id: id, question_id: vars.questionId } }, body: vars.body,
    })),
  )
}

/** Segna una domanda come posta o da porre. */
export function useQuestionStatus(id: number) {
  return useRecallMutation(id, (vars: { questionId: string; status: 'pending' | 'asked' }) =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/questions/{question_id}/status', {
      params: { path: { lesson_id: id, question_id: vars.questionId } }, body: { status: vars.status },
    })),
  )
}

/** Segna più domande come poste o da porre in un solo passaggio. */
export function useBatchQuestionStatus(id: number) {
  return useRecallMutation(id, (vars: { questionIds: string[]; status: 'pending' | 'asked' }) =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/questions/status', {
      params: path(id),
      body: { question_ids: vars.questionIds, status: vars.status },
    })),
  )
}

/** Riscrive con l'IA il solo commento della domanda (job). */
export function useRegenerateComment(id: number) {
  return useRecallMutation(id, (questionId: string) =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/questions/{question_id}/comment', {
      params: { path: { lesson_id: id, question_id: questionId }, query: { mock: false } },
    })),
  )
}

/** Quante domande poste (e quante sbagliate) si possono riproporre. */
export function useRestorable(id: number, enabled = true) {
  return useQuery({
    queryKey: [...recallKeys.all(id), 'restorable'] as const,
    enabled,
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/recall/questions/restorable', { params: path(id) })),
  })
}

/** Rimette fra quelle da porre le domande già poste (tutte o solo quelle sbagliate). */
export function useRestoreQuestions(id: number) {
  return useRecallMutation(id, (scope: 'asked' | 'wrong') =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/questions/restore', { params: path(id), body: { scope } })),
  )
}

export function useSkip(id: number) {
  return useRecallMutation(id, (questionId: string) =>
    unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/skip', { params: path(id), body: { question_id: questionId } })),
  )
}

export type RecallSessionInfo = Schemas['RecallSessionInfo']
export type RecallSessionState = Schemas['RecallSessionState']
export const sessionKeys = {
  lesson: (id: number) => ['recall', id, 'session'] as const,
}

/** Sessione in corso sulla lezione e ultima chiusa. */
export function useRecallSession(id: number) {
  return useQuery({
    queryKey: sessionKeys.lesson(id),
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/recall/session', { params: path(id) })),
  })
}

export function useEndSession(id: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/session/end', { params: path(id) })),
    onSettled: () => client.invalidateQueries({ queryKey: ['recall'] }),
  })
}

// ---------------------------------------------------------------- recall per materia

export type SubjectRecall = Schemas['SubjectRecall']
export type LessonRecallStats = Schemas['LessonRecallStats']
export type SubjectQuestion = Schemas['SubjectQuestion']

export const subjectKeys = {
  all: ['recall-subject'] as const,
  list: ['recall-subject', 'list'] as const,
  one: (materia: string) => ['recall-subject', 'one', materia] as const,
}

/** Pool di ogni lezione, per materia, e sessioni per materia in corso. */
export function useSubjectsRecall() {
  return useQuery({
    queryKey: subjectKeys.list,
    queryFn: () => unwrap(api.GET('/api/v1/recall/subjects')),
    // La classificazione (job unit_relevance) la aggiorna il canale live (liveUpdates.ts).
  })
}

/**
 * Accoda per più lezioni il classificatore (solo unità nuove o modificate, come "Classifica")
 * o la rigenerazione del pool (come "Rigenera pool"). Il worker esegue i job di una lezione in
 * ordine: classificando e poi rigenerando, il pool usa le etichette nuove.
 */
export function useQueueForLessons(kind: 'classify' | 'pool') {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (ids: number[]) => {
      const results = await Promise.allSettled(ids.map((id) => unwrap(kind === 'classify'
        ? api.POST('/api/v1/lessons/{lesson_id}/relevance/run', { params: path(id), body: { force: false, mock: false } })
        : api.POST('/api/v1/lessons/{lesson_id}/recall/generate', { params: path(id), body: { mock: false, whole_set: false } }))))
      const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      if (failed.length === ids.length && failed.length > 0) throw failed[0].reason
      return { queued: ids.length - failed.length, failed: failed.length }
    },
    onSettled: () => void client.invalidateQueries({ queryKey: subjectKeys.all }),
  })
}

export function useSubjectRecall(materia: string) {
  return useQuery({
    queryKey: subjectKeys.one(materia),
    queryFn: () => unwrap(api.GET('/api/v1/recall/subject', { params: { query: { materia } } })),
    enabled: !!materia,
  })
}

/** Dopo ogni scrittura si rileggono pool e sessioni della materia (e quelle delle lezioni). */
function useSubjectMutation<TVars, TData>(fn: (vars: TVars) => Promise<TData>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: subjectKeys.all })
      void client.invalidateQueries({ queryKey: ['recall'] })
    },
  })
}

export function useSubjectNext(materia: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (vars: { qtype: RecallType | 'mista'; exclude?: string; questions?: string }) =>
      unwrap(api.POST('/api/v1/recall/subject/next', { params: { query: { materia, qtype: vars.qtype, exclude: vars.exclude, questions: vars.questions || undefined } } })),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: subjectKeys.all })
    },
  })
}

export function useSubjectEnd(materia: string) {
  return useSubjectMutation(() => unwrap(api.POST('/api/v1/recall/subject/end', { params: { query: { materia } } })))
}

export function useSubjectGenerate(materia: string) {
  return useSubjectMutation(() => unwrap(api.POST('/api/v1/recall/subject/generate', { params: { query: { materia } } })))
}

export function useAnswerSeen(id: number, dailyReview = false) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (questionId: string) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/seen', {
        params: { ...path(id), ...(dailyReview ? { query: { daily_review: true } } : {}) },
        body: { question_id: questionId },
      })),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: recallKeys.history(id) })
    },
  })
}
