import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap, type Schemas } from './client'
import { jobKeys } from './jobs'

/** Export multiplo con avanzamento; lo ZIP resta riscaricabile dopo la conclusione. */
export function useExportLessons() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: Schemas['LessonExportRequest']) => unwrap(api.POST('/api/v1/lesson-exports', { body })),
    onSuccess: () => { void client.invalidateQueries({ queryKey: jobKeys.all }) },
  })
}

export function lessonExportUrl(jobId: string): string {
  return `/api/v1/lesson-exports/${encodeURIComponent(jobId)}/file`
}

export type RecentExport = Schemas['RecentExport']

/** Esportazioni già pronte delle ultime 24 ore: di gruppo e, con lessonIds, anche di quelle lezioni. Si caricano con refetch. */
export function useRecentExports(lessonIds: readonly number[] = []) {
  return useQuery({
    queryKey: ['recent-exports'],
    queryFn: () => unwrap(api.GET('/api/v1/lesson-exports/recent')),
    enabled: false,
    select: (items) => items.filter((item) => item.lesson_id == null || lessonIds.includes(item.lesson_id)),
  })
}
