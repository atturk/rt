import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from './client'

const dailyKey = ['daily-review'] as const
const questionParams = (lessonId: number, questionId: string) => ({
  path: { lesson_id: lessonId, question_id: questionId },
})

export function useDailyReview(materia: string) {
  return useQuery({
    queryKey: [...dailyKey, materia],
    refetchOnMount: 'always',
    queryFn: () => unwrap(api.GET('/api/v1/recall/daily', { params: { query: { materia: materia || undefined } } })),
  })
}

export type DailyQuestionFilters = {
  visibility: 'seen' | 'unseen' | 'all'
  schedule: 'due' | 'all'
  outcome: 'sbagliata' | 'corretta' | 'all'
  q: string
}

/** Domande di tutte le lezioni che corrispondono ai filtri, in una sola richiesta. */
export function useDailyQuestions(filters: DailyQuestionFilters, enabled: boolean) {
  return useQuery({
    queryKey: [...dailyKey, 'questions', filters],
    enabled,
    refetchOnMount: 'always',
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/recall/daily/questions', { params: { query: filters }, signal })),
  })
}

export function usePostponeDailyReview() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ lessonId, questionId }: { lessonId: number; questionId: string }) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/daily/{question_id}/postpone', {
        params: questionParams(lessonId, questionId),
      })),
    onSettled: () => client.invalidateQueries({ queryKey: dailyKey }),
  })
}

export function useStartDailyReview(lessonId: number) {
  return useMutation({
    mutationFn: ({ questionId, practice }: { questionId: string; practice?: boolean }) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/daily/{question_id}/start', {
        params: { ...questionParams(lessonId, questionId), ...(practice ? { query: { practice } } : {}) },
      })),
  })
}
