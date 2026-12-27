import { useJobs, useWorkers } from '@/api/jobs'
import { isActive } from '@/lib/jobs'
import { isUploadActive, useUploads } from '@/lib/uploadQueue'
import { cn } from '@/lib/utils'
import { computeJobsBadgeCount } from './useDesktopJobSignals'

/**
 * Badge sulla voce "Job" del menu: numero di job attivi e decisioni in attesa, da ogni pagina.
 * Il testo per i lettori di schermo completa il nome del link ("Job: 2 job attivi, ...").
 */
export function JobsNavBadge() {
  const jobs = useJobs({ limit: 50 })
  const workers = useWorkers()
  const uploads = useUploads()
  const relevantJobs = (jobs.data ?? []).filter((j) => j.type !== 'documents' || j.state === 'failed')
  const active = relevantJobs.filter((j) => isActive(j.state)).length
  const waiting = relevantJobs.filter((j) => j.state === 'waiting_for_decision').length
  const uploading = uploads.filter(isUploadActive).length
  const noWorker = workers.data?.length === 0 && active > 0
  const label = [
    active ? `${active} job attivi` : 'Nessun job attivo',
    uploading ? `${uploading} caricamenti in corso` : '',
    waiting ? `${waiting} in attesa di una tua decisione` : '',
    noWorker ? 'nessun worker attivo' : '',
  ]
    .filter(Boolean)
    .join(', ')
  const count = computeJobsBadgeCount(relevantJobs, uploads)
  return (
    <span data-testid="jobs-indicator" data-active={active} data-waiting={waiting} data-uploading={uploading} className="inline-flex">
      <span className="sr-only">: {label}</span>
      {(count > 0 || noWorker) && (
        <span
          aria-hidden
          className={cn(
            'min-w-4 rounded-full px-1 text-center text-[10px] font-bold leading-4',
            waiting > 0 || noWorker ? 'bg-warning text-background' : 'bg-primary text-primary-foreground',
          )}
        >
          {noWorker && count === 0 ? '!' : count}
        </span>
      )}
    </span>
  )
}
