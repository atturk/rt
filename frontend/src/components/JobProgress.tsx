import { useEffect, useRef } from 'react'

import { errorMessage } from '@/api/client'
import { useWorkers } from '@/api/hooks'
import { jobFinished, useJobStatus } from '@/api/jobStatus'
import { MissingModelAction } from '@/components/jobs/LessonConflictAction'
import { Alert } from '@/components/ui/alert'

const STATE_TEXT: Record<string, string> = {
  queued: 'In coda',
  running: 'In corso',
  waiting_for_decision: 'In attesa di una decisione',
  waiting_for_provider: 'In attesa del fornitore',
  succeeded: 'Completato',
  failed: 'Fallito',
  cancelled: 'Annullato',
}

/** Avanzamento di un job letto dall'API (GET /jobs/{id}); avvisa se nessun worker è attivo. */
export function JobProgress({
  jobId,
  label,
  onFinished,
  compact = false,
}: {
  jobId: string
  label: string
  /** Chiamata una volta quando il job finisce: di solito invalida le query toccate dal job. */
  onFinished?: (state: string) => void
  /** Versione compatta per spazi fissi (es. segnaposto di un'idea in generazione). */
  compact?: boolean
}) {
  const job = useJobStatus(jobId)
  const workers = useWorkers()
  const notified = useRef<string | null>(null)
  const finalState = jobFinished(job.data) ? job.data!.state : null
  useEffect(() => {
    if (finalState && notified.current !== jobId) {
      notified.current = jobId
      onFinished?.(finalState)
    }
  }, [finalState, jobId, onFinished])
  if (job.isError) return <Alert tone="danger">{errorMessage(job.error)}</Alert>
  const data = job.data
  const state = data?.state ?? 'queued'
  const progress = data?.progress as { phase?: string; message?: string; current?: number; total?: number } | null | undefined
  const percent = progress?.total ? Math.round(((progress.current ?? 0) / progress.total) * 100) : null
  const tone = state === 'failed' ? 'danger' : state === 'succeeded' ? 'neutral' : 'warning'
  if (compact) {
    return (
      <div className="flex w-full max-w-64 flex-col items-center gap-1.5" data-testid="job-progress" data-state={state}>
        <p
          role="status"
          aria-live="polite"
          className="max-w-full truncate text-meta font-medium text-muted-foreground"
        >
          {STATE_TEXT[state] ?? state}
          {percent !== null && !jobFinished(data) ? ` · ${percent}%` : ''}
          {progress?.message && !jobFinished(data) ? ` · ${progress.message}` : ''}
        </p>
        {!jobFinished(data) && (
          <div
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className={percent === null ? 'rt-track-indeterminate h-full w-1/3 rounded-full bg-success/75' : 'h-full rounded-full bg-success transition-[width] duration-300'}
              style={percent === null ? undefined : { width: `${percent}%` }}
            />
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="job-progress" data-state={state}>
      <Alert tone={tone} className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-medium">{label}:</span> {STATE_TEXT[state] ?? state}
        {progress?.message && !jobFinished(data) ? ` · ${progress.message}` : ''}
        {(data?.error_message || data?.error) ? ` · ${data.error_message || data.error}` : ''}
        {data && (
          <div className="mt-2 empty:hidden">
            <MissingModelAction job={data} />
          </div>
        )}
      </Alert>
      {!jobFinished(data) && (
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div className={percent === null ? 'h-full w-1/3 bg-success/75' : 'h-full bg-success transition-[width] duration-300'} style={percent === null ? undefined : { width: `${percent}%` }} />
        </div>
      )}
      {state === 'queued' && workers.data?.length === 0 && (
        <Alert tone="warning">Nessun worker attivo: esci da RT e riaprilo per farli ripartire.</Alert>
      )}
    </div>
  )
}
