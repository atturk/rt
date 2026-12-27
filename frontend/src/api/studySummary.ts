import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from './client'

/** Riepilogo di studio (attività, ripassi, stima) per le lezioni indicate. */
export function useStudySummary(lessonIds: readonly number[], enabled = true) {
  const ids = [...new Set(lessonIds)].sort((a, b) => a - b)
  return useQuery({
    queryKey: ['lessons', 'study-summary', ids] as const,
    enabled: enabled && ids.length > 0,
    staleTime: 30_000,
    queryFn: () => unwrap(api.POST('/api/v1/lessons/study-summary', { body: { lesson_ids: ids } })),
  })
}

/** Rimette da porre le domande sbagliate (tutte o solo le chiavi indicate) e restituisce le chiavi. */
export function useRestoreWrong() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (vars: { lessonIds: number[]; keys?: string[] }) =>
      unwrap(api.POST('/api/v1/lessons/recall-wrong/restore', { body: { lesson_ids: vars.lessonIds, keys: vars.keys } })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['recall'] })
      void client.invalidateQueries({ queryKey: ['lessons'] })
    },
  })
}
