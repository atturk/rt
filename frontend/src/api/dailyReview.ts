import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, unwrap } from './client'

export const allQuestionsKey = ['daily-review'] as const
const questionParams = (lessonId: number, questionId: string) => ({
  path: { lesson_id: lessonId, question_id: questionId },
})

/** Le domande di tutte le lezioni, o solo quelle che contengono le parole cercate. */
/** `texts`: anche alternative e risposte date, che servono solo a chi cerca. */
export function useAllQuestions(texts: boolean, enabled: boolean) {
  return useQuery({
    queryKey: [...allQuestionsKey, 'questions', texts],
    enabled,
    refetchOnMount: 'always',
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/recall/daily/questions', {
      params: { query: { visibility: 'all', schedule: 'all', outcome: 'all', texts } }, signal,
    })),
  })
}

export function usePostponeDailyReview() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ lessonId, questionId }: { lessonId: number; questionId: string }) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/daily/{question_id}/postpone', {
        params: questionParams(lessonId, questionId),
      })),
    onSettled: () => client.invalidateQueries({ queryKey: allQuestionsKey }),
  })
}

export function useStartDailyReview(lessonId: number) {
  return useMutation({
    mutationFn: ({ questionId, practice, refill }: { questionId: string; practice?: boolean; refill?: boolean }) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/daily/{question_id}/start', {
        params: {
          ...questionParams(lessonId, questionId),
          query: { ...(practice ? { practice } : {}), ...(refill ? { refill } : {}) },
        },
      })),
  })
}
