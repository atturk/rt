import { Link } from 'react-router'
import type { ReactNode } from 'react'

import { useJobs } from '@/api/jobs'
import { ClassificationNotice } from '@/components/ClassificationNotice'
import { Alert } from '@/components/ui/alert'
import { decisionLabel, decisionLink } from '@/lib/jobs'

export { JobsNavBadge } from './JobsNavBadge'

/** Pipeline ferma su una tua decisione ("serve la tua approvazione"), con il link per prenderla. */
export function LessonWaiting({ lessonId, className }: { lessonId: number; className?: string }) {
  const jobs = useJobs({ lesson_id: lessonId, limit: 20 })
  const waiting = (jobs.data ?? []).find((j) => j.state === 'waiting_for_decision')
  if (!waiting) return null
  return (
    <Alert tone="warning" data-testid="lesson-waiting" className={className}>
      <strong>Serve la tua approvazione:</strong> la lavorazione è ferma finché non decidi (devi {decisionLabel(waiting.decision)}).{' '}
      <Link to={decisionLink(waiting) ?? `/job/${waiting.id}`} className="font-semibold underline">
        {waiting.decision?.kind === 'outline_approval' ? 'Rivedi la scaletta' : 'Vai alla decisione'}
      </Link>
    </Alert>
  )
}

/** Nella pagina lezione: pipeline in attesa (se `waiting`) e i link alle pagine della lezione.
 * Il job in corso lo mostra l'avanzamento (PhaseProgress). */
export function LessonJobBanner({ lessonId, review = false, waiting = true, extra }: { lessonId: number; review?: boolean; waiting?: boolean; extra?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2" data-testid="lesson-jobs">
      {waiting && <LessonWaiting lessonId={lessonId} />}
      <ClassificationNotice lessonId={lessonId} />
      <p className="flex flex-wrap gap-4 text-xs">
        <Link to={`/lezioni/${lessonId}`} className="underline">
          Scaletta e approvazione
        </Link>
        <Link to={`/job?lezione=${lessonId}`} className="underline">
          Job della lezione
        </Link>
        <Link to={`/lezioni/${lessonId}/rilevanza`} className="underline">
          Classificatore
        </Link>
        {/* Anche a revisione finita si torna alle issue per cambiare una decisione. */}
        {review && (
          <Link to={`/lezioni/${lessonId}/revisione`} className="underline">
            Revisione
          </Link>
        )}
        {extra}
      </p>
    </div>
  )
}
