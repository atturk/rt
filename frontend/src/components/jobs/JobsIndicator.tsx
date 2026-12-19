import { Link } from 'react-router'

import { useJobs } from '@/api/jobs'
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
