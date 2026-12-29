import { AlertCircle, Check, ChevronDown, Clock, LoaderCircle } from 'lucide-react'
import { useId, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { useCancelJob, useJob, useJobEvents } from '@/api/jobs'
import { LessonConflictAction, MissingModelAction } from './LessonConflictAction'
import { hasLessonConflict, hasMissingModelError, isTerminal } from '@/lib/jobs'
import { Button } from '@/components/ui/button'
import { RetryButton } from '@/components/jobs/JobParts'
import { IconButton } from '@/components/ui/icon-button'
import { useFollowTail } from '@/lib/followTail'
import { collapseTranscription, decisionLabel, describeEvent, type Job } from '@/lib/jobs'
import { phaseProgress, progressSummary, trackProgress, type ProgressTrack } from '@/lib/progress'
import { cn } from '@/lib/utils'

const EVENTS_OPEN_KEY = 'rt-device:phase-progress-events-open'

/** Eventi dal vivo: chiusi di default, stato ricordato in localStorage. */
function useShowEvents(): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState<boolean>(() => {
    try {
      return localStorage.getItem(EVENTS_OPEN_KEY) === 'true'
    } catch {
      return false
    }
  })
  const update = (next: boolean) => {
    setShow(next)
    try {
      if (next) localStorage.setItem(EVENTS_OPEN_KEY, 'true')
      else localStorage.removeItem(EVENTS_OPEN_KEY)
    } catch {
      /* localStorage facoltativo */
    }
  }
  return [show, update]
}

function formatTime(iso?: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** Riga sopra le barre: fase e dettaglio, o lo stato del job quando non sta lavorando. */
function headline(job: Job, phase: string | null, detail: string | null): string {
  switch (job.state) {
    case 'queued':
      return 'In coda · in attesa del worker'
    case 'waiting_for_decision':
      return `In attesa · devi ${decisionLabel(job.decision)}`
    case 'waiting_for_provider':
      return 'In attesa del fornitore'
    case 'failed':
      return `Errore${job.error_message || job.error ? ` · ${job.error_message || job.error}` : ''}`
    case 'cancelled':
      return 'Annullato'
    case 'succeeded':
      return 'Completato'
    default:
      return [phase ?? 'In lavorazione', detail].filter(Boolean).join(' · ')
  }
}

function TrackRow({ track }: { track: ProgressTrack }) {
  const percent = track.fraction !== null ? Math.round(track.fraction * 100) : null
  const indeterminate = track.state === 'running' && track.fraction === null
  const Icon = track.state === 'done' ? Check : track.state === 'failed' ? AlertCircle : LoaderCircle
  const statusLabel = track.state === 'done' ? 'completato' : track.state === 'failed' ? 'errore' : 'in corso'
  const barWidth = percent ?? (track.state === 'done' ? 100 : 0)
  return (
    <li
      data-testid={`phase-track-${track.id}`}
      data-track-state={track.state}
      className="flex flex-col gap-1"
    >
      <div className="flex items-center gap-2 text-meta">
        <Icon
          size={14}
          aria-hidden
          className={cn(
            'shrink-0',
            track.state === 'done'
              ? 'text-success'
              : track.state === 'failed'
                ? 'text-danger'
                : 'animate-spin text-muted-foreground',
          )}
        />
        <span className="sr-only">{statusLabel}</span>
        <span className="font-medium text-foreground">{track.label}</span>
        {track.detail && (
          <span className="min-w-0 truncate text-muted-foreground" data-testid={`phase-track-detail-${track.id}`}>
            {track.detail}
          </span>
        )}
        {percent !== null && (
          <span className="ml-auto shrink-0 tabular-nums text-muted-foreground" data-testid={`phase-track-percent-${track.id}`}>
            {percent}%
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={track.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={track.detail ?? statusLabel}
        className="relative h-1 overflow-hidden rounded-full bg-muted"
      >
        {indeterminate ? (
          <i
            className="rt-track-indeterminate absolute inset-y-0 left-0 w-2/5 rounded-full bg-foreground/60"
            data-testid={`phase-track-indeterminate-${track.id}`}
          />
        ) : (
          <i
            className={cn(
              'absolute inset-y-0 left-0 rounded-full transition-[width]',
              track.state === 'done' ? 'bg-success' : track.state === 'failed' ? 'bg-danger' : 'bg-foreground/75',
            )}
            style={{ width: `${barWidth}%` }}
            data-testid={`phase-track-bar-${track.id}`}
          />
        )}
      </div>
    </li>
  )
}

/**
 * Avanzamento del design 4.2 (schermata 03): sopra la barra totale, sotto una riga per
 * processo (quando `progress.tracks` è presente) oppure le due barre sovrapposte storiche.
 * Con `events={false}` niente eventi (la pagina del job li mostra già).
 */
export function PhaseProgress({ jobId, events: withEvents = true, cancel: withCancel = true, className, onRetried }: {
  jobId: string
  events?: boolean
  /** Falso dove il pulsante Annulla c'è già (dettaglio del job). */
  cancel?: boolean
  className?: string
  onRetried?: (jobId: string) => void
}) {
  const job = useJob(jobId)
  const cancel = useCancelJob()
  const [show, setShow] = useShowEvents()
  const open = withEvents && show
  const { events } = useJobEvents(open ? jobId : '', job.data, job.dataUpdatedAt)
  const logId = useId()
  const shown = collapseTranscription(events)
  const { ref, onScroll } = useFollowTail<HTMLOListElement>(shown.length)
  const navigate = useNavigate()
  if (!job.data) return <div className={cn('h-[74px] rounded-lg bg-muted', className)} aria-hidden />
  const j = job.data
  const p = phaseProgress(j)
  const tracks = trackProgress(j)
  const summary = progressSummary(p)
  const overall = Math.round(p.overall * 100)
  const phasePercent = Math.round(p.phaseFraction * 100)
  return (
    <section
      aria-label="Avanzamento"
      data-testid="phase-progress"
      data-job-id={j.id}
      data-state={j.state}
      className={cn('rounded-lg border bg-card p-4 text-body', className)}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2.5">
        <b className={cn('min-w-0 flex-1 text-meta font-semibold', j.state === 'failed' && 'text-danger')} data-testid="phase-progress-title">
          {headline(j, p.phase, p.detail)}
        </b>
        <span className="text-meta tabular-nums text-muted-foreground" data-testid="phase-progress-summary">
          {summary}
        </span>
        {j.state === 'failed' && !j.retried_by && !hasMissingModelError(j) && (
          <RetryButton title={hasLessonConflict(j) ? 'Esiste già una lezione con questi dati' : undefined} jobId={j.id} onRetried={onRetried ?? ((id) => navigate(`/job/${id}`))} />
        )}
        <LessonConflictAction job={j} />
        <MissingModelAction job={j} />
        {j.state === 'waiting_for_decision' && j.decision?.kind === 'lesson_spend_limit' && (
          <Link className="text-sm font-semibold underline" to={`/job/${j.id}`}>Rivedi la spesa</Link>
        )}
        {withCancel && !isTerminal(j.state) && !j.cancel_requested && (
          <Button variant="outline" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate(j.id)}>
            Annulla
          </Button>
        )}
        {withEvents && (
          <IconButton
            label={show ? 'Nascondi eventi' : 'Mostra eventi'}
            icon={ChevronDown}
            aria-expanded={show}
            aria-controls={logId}
            className={cn('-my-2 [&_svg]:transition-transform', !show && '[&_svg]:-rotate-90')}
            onClick={() => setShow(!show)}
          />
        )}
      </div>
      <div
        role="progressbar"
        aria-label="Avanzamento totale"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={overall}
        aria-valuetext={`${summary}${p.steps > 1 ? ` · fase al ${phasePercent}%` : ''}`}
        title={`Totale ${overall}% · fase ${phasePercent}%`}
        className="relative mt-1 h-1.5 overflow-hidden rounded-[9px] bg-muted"
      >
        {tracks.length === 0 && (
          <i className="absolute inset-y-0 left-0 bg-foreground opacity-25 transition-[width]" style={{ width: `${phasePercent}%` }} data-testid="phase-bar" />
        )}
        <i className="absolute inset-y-0 left-0 bg-foreground transition-[width]" style={{ width: `${overall}%` }} data-testid="overall-bar" />
      </div>
      {tracks.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2" data-testid="phase-tracks" aria-label="Avanzamento processi">
          {tracks.map((track) => (
            <TrackRow key={track.id} track={track} />
          ))}
        </ul>
      )}
      {j.state === 'waiting_for_provider' && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="phase-waiting-provider">
          <Clock className="size-3.5 shrink-0" aria-hidden />
          <span>Le risposte arrivano entro 24 ore, a costo ridotto. RT le riceve anche con la finestra chiusa.</span>
        </p>
      )}
      {withEvents && (
        <ol
          id={logId}
          ref={ref}
          onScroll={onScroll}
          hidden={!show}
          role="log"
          aria-label="Eventi dal vivo"
          className="mt-3 max-h-40 overflow-y-auto border-t pt-3 font-mono text-meta leading-[1.7] text-muted-foreground"
        >
          {shown.length === 0 && <li>Nessun evento per ora.</li>}
          {shown.map((event) => (
            <li key={event.id} data-event-type={event.type}>
              {formatTime(event.created_at)} {describeEvent(event).text}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
