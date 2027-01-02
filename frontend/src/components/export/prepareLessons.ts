import { useMutation, useQueryClient } from '@tanstack/react-query'

import { api, errorMessage, unwrap } from '@/api/client'
import { isActiveJob } from '@/api/hooks'
import { invalidateAfterJob, useJobs } from '@/api/jobs'
import type { Lesson } from '@/lib/format'

/** PDF e Markdown escono dal documento finale. */
export const hasFinal = (lesson: Lesson) => lesson.phases.build === 'VALID'
/** Con la rielaborazione pronta il documento si crea da solo, senza modelli. */
export const onlyBuild = (lesson: Lesson) => lesson.phases.rewrite === 'VALID'

export const COST_HINT = 'Fa le fasi che mancano con i tuoi modelli: può avere un costo.'
export const actionLabel = (lesson: Lesson) => (onlyBuild(lesson) ? 'Crea il documento finale' : 'Completa la lezione')

/** Ferma finché non si decide (scaletta, limite di spesa): si risponde dalla pagina della lezione. */
export const needsDecision = (job?: { state: string }) => job?.state === 'waiting_for_decision'

/** Porta le lezioni al documento finale: solo la fase Documento dove basta, altrimenti quelle che mancano. */
export function usePrepareLessons() {
  const client = useQueryClient()
  const running = useJobs({ state: 'running', limit: 500 })
  const queued = useJobs({ state: 'queued', limit: 500 })
  const waiting = useJobs({ state: 'waiting_for_decision', limit: 500 })
  const failed = useJobs({ state: 'failed', limit: 100 })
  const active = [...running.data ?? [], ...queued.data ?? [], ...waiting.data ?? []].filter((job) => job.type !== 'documents' && (isActiveJob(job.state) || needsDecision(job)))
  const mutation = useMutation({
    mutationFn: async (lessons: Lesson[]) => {
      for (const lesson of lessons.filter(onlyBuild)) {
        await unwrap(api.POST('/api/v1/lessons/{lesson_id}/jobs', { params: { path: { lesson_id: lesson.id } }, body: { type: 'run_phase', phase: 'build' } as never }))
      }
      const rest = lessons.filter((lesson) => !onlyBuild(lesson))
      if (!rest.length) return
      const result = await unwrap(api.POST('/api/v1/lessons/batch/pipeline', { body: { lesson_ids: rest.map((lesson) => lesson.id), mode: 'run', with_review: false } }))
      if (result.skipped.length) throw new Error(result.skipped.map((item) => item.motivo).join(' · '))
    },
    onSettled: () => invalidateAfterJob(client),
  })
  return {
    prepare: mutation.mutate,
    starting: mutation.isPending,
    error: mutation.isError ? errorMessage(mutation.error) : null,
    jobOf: (id: number) => active.find((job) => job.lesson_id === id),
    failureOf: (id: number) => failed.data?.find((job) => job.lesson_id === id && !job.dismissed)?.error ?? null,
  }
}

export type Preparation = ReturnType<typeof usePrepareLessons>
