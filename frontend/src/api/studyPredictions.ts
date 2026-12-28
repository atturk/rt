import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { studyDate } from '@/components/study/studyProgress'

import { api, unwrap, type Schemas } from './client'

export type StudyPrediction = Schemas['StudyPrediction']
type PredictionList = Schemas['StudyPredictionList']

export const predictionKeys = { lesson: (lessonId: number) => ['study-predictions', lessonId] as const }

/** Previsioni delle unità di una lezione (prima pagina dello Studio). */
export function useStudyPredictions(lessonId: number | null | undefined) {
  return useQuery({
    queryKey: predictionKeys.lesson(lessonId ?? 0),
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/study/predictions', { params: { path: { lesson_id: lessonId! } } })) as Promise<PredictionList>,
    enabled: Boolean(lessonId),
  })
}

/** Salva (o rifà) la previsione di un'unità: il server la confronta con il testo e torna i punteggi. */
export function useSavePrediction(lessonId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (vars: { unitId: string; text: string; isVoice: boolean; kind?: 'previsione' | 'richiamo' }) => unwrap(api.PUT('/api/v1/lessons/{lesson_id}/study/predictions/{unit_id}', {
      params: { path: { lesson_id: lessonId, unit_id: vars.unitId } },
      body: { text: vars.text, is_voice: vars.isVoice, kind: vars.kind ?? 'previsione', mock: false },
    })) as Promise<StudyPrediction>,
    onSuccess: (saved, vars) => {
      const key = vars.kind === 'richiamo' ? 'recalls' : 'units'
      client.setQueryData<PredictionList>(predictionKeys.lesson(lessonId), (old) => ({
        units: old?.units ?? {}, recalls: old?.recalls ?? {}, [key]: { ...(old?.[key] ?? {}), [saved.unit_id]: saved },
      }))
    },
  })
}

/** «Dimentica la previsione»: l'unità torna senza previsione. */
export function useForgetPrediction(lessonId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (unitId: string) => {
      await unwrap(api.DELETE('/api/v1/lessons/{lesson_id}/study/predictions/{unit_id}', {
        params: { path: { lesson_id: lessonId, unit_id: unitId } },
      }))
      return unitId
    },
    onSuccess: (unitId) => {
      client.setQueryData<PredictionList>(predictionKeys.lesson(lessonId), (old) => {
        const units = { ...(old?.units ?? {}) }
        delete units[unitId]
        return { units, recalls: old?.recalls ?? {} }
      })
    },
  })
}

/** Media dei tre punteggi, arrotondata. */
export function predictionAverage(p: Pick<StudyPrediction, 'scores'>): number {
  const { copertura, correttezza, attinenza } = p.scores
  return Math.round((copertura + correttezza + attinenza) / 3)
}

export function predictionDate(p: Pick<StudyPrediction, 'created_at' | 'is_voice'>): string {
  return `${studyDate(p.created_at)}${p.is_voice ? ', a voce' : ''}`
}
