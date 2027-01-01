import { useQuery } from '@tanstack/react-query'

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
