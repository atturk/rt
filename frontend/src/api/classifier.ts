import { useQuery } from '@tanstack/react-query'
import { api, unwrap } from './client'
import { isActiveJob, useLessonJobs } from './hooks'

/** Classificatore della lezione: si aggiorna con gli eventi live; rilegge ogni 5 s solo mentre gira un suo job. */
export function useClassifier(id: number) {
  const jobs = useLessonJobs(id)
  const running = (Array.isArray(jobs.data) ? jobs.data : []).some((j) => j.type === 'classifier' && isActiveJob(j.state))
  return useQuery({
    queryKey: ['classifier', id],
    enabled: Number.isFinite(id),
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/classifier', { params: { path: { lesson_id: id } } })),
    refetchInterval: running ? 5000 : false,
  })
}
