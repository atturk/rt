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
    mutationFn: (questionId: string) =>
      unwrap(api.POST('/api/v1/lessons/{lesson_id}/recall/daily/{question_id}/start', {
        params: questionParams(lessonId, questionId),
      })),
  })
}
