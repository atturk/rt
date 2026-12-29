import { ArrowDown, Clock } from 'lucide-react'
import { Link, useNavigate } from 'react-router'

import { LessonConflictAction, MissingModelAction } from './LessonConflictAction'
import { hasLessonConflict, hasMissingModelError } from '@/lib/jobs'
import { errorMessage } from '@/api/client'
import { useLessons } from '@/api/hooks'
import { useState } from 'react'

import { useCancelJob, useCloseJob, useConfirmJobSpend, useDismissJob, useJob, useJobEvents, type StreamStatus } from '@/api/jobs'
import { JobStateBadge, RetryButton } from '@/components/jobs/JobParts'
import { PhaseProgress } from '@/components/jobs/PhaseProgress'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { lessonTitle } from '@/lib/format'
import { useFollowTail } from '@/lib/followTail'
import {
  canCloseJob, closedJob, collapseTranscription, decisionLabel, decisionLink, describeEvent, isActive, isTerminal, jobTypeLabel, progressLabel,
} from '@/lib/jobs'
import { cn } from '@/lib/utils'

const STREAM_LABELS: Record<StreamStatus, string> = {
  connecting: 'Collegamento agli eventi…',
  open: 'Eventi dal vivo',
  reconnecting: 'Connessione persa: riprendo dall\'ultimo evento…',
  ended: '',
  error: 'Eventi non disponibili',
}

const TONE_CLASSES = { neutral: '', success: 'text-success', warning: 'text-warning', danger: 'text-danger' }

function formatTime(iso?: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** Dettaglio di un job con eventi live (SSE), avanzamento, decisione attesa e annullamento. */
export function JobLive({ jobId, compact = false }: { jobId: string; compact?: boolean }) {
  const job = useJob(jobId)
  const { events, status } = useJobEvents(jobId, job.data, job.dataUpdatedAt)
  const cancel = useCancelJob()
  const close = useCloseJob()
  const dismiss = useDismissJob()
  const [confirmClose, setConfirmClose] = useState(false)
  const lessons = useLessons()
  const navigate = useNavigate()
  const { ref: logRef, onScroll: onLogScroll, following, jumpToLatest } = useFollowTail<HTMLOListElement>(events.length)

  if (job.isPending) return <p className="text-sm text-muted-foreground">Carico il job…</p>
  if (job.isError) return <Alert tone="danger">{errorMessage(job.error)}</Alert>
  const j = job.data
  const conflict = hasLessonConflict(j)
  const lesson = lessons.data?.find((l) => l.id === j.lesson_id)
  const progress = progressLabel(j.progress)
  const link = j.state === 'waiting_for_decision' ? decisionLink(j) : null
  const canCancel = !isTerminal(j.state) && !j.cancel_requested
  const closed = closedJob(j)

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="job-live" data-job-id={j.id} data-state={j.state}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className={cn('mr-auto font-bold tracking-tight', compact ? 'text-base' : 'text-lg')}>{jobTypeLabel(j)}</h2>
        <JobStateBadge state={j.state} />
        {j.state === 'failed' && !j.retried_by && !hasMissingModelError(j) && (
          <RetryButton title={conflict ? 'Esiste già una lezione con questi dati' : undefined} jobId={j.id} onRetried={compact ? undefined : (id) => navigate(`/job/${id}`)} />
        )}
        <LessonConflictAction job={j} />
        <MissingModelAction job={j} />
        {j.state === 'failed' && !j.dismissed && (
          <Button variant="ghost" size="sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate(j.id)} data-testid="dismiss-job">
            Chiudi
          </Button>
        )}
        {canCloseJob(j) && (
          <Button size="sm" disabled={close.isPending} onClick={() => { close.reset(); setConfirmClose(true) }}>
            Chiudi e decidi dopo
          </Button>
        )}
        {canCancel && (
          <Button variant="outline" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate(j.id)}>
            Annulla job
          </Button>
        )}
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">
        {lesson ? (
          <Link to={`/lezioni/${lesson.id}`} className="underline">
            {lessonTitle(lesson)}
          </Link>
        ) : (
          j.lesson_id == null && j.type !== 'archive_backfill' && 'Lezione non ancora creata'
        )}
        {j.created_at && ` · creato alle ${formatTime(j.created_at)}`}
        {j.cancel_requested && !isTerminal(j.state) && ' · annullamento richiesto'}
        {j.retry_of && (
          <>
            {' · '}
            <Link to={`/job/${j.retry_of}`} className="underline" data-testid="retry-of">
              Tentativo precedente
            </Link>
          </>
        )}
      </p>

      {isActive(j.state) && (
        <div className="flex flex-col gap-1">
          {/* Le due barre del design 4.2; gli eventi sono già sotto, nel registro del job. */}
          <PhaseProgress jobId={j.id} events={false} cancel={false} />
          {j.state === 'running' && progress.detail && <span className="text-xs text-muted-foreground">{progress.detail}</span>}
        </div>
      )}

      {j.state === 'waiting_for_decision' && j.decision?.kind === 'lesson_spend_limit' && (
        <SpendDecision jobId={j.id} estimate={(j.decision.payload ?? {}) as Record<string, number>} />
      )}
      {j.state === 'waiting_for_decision' && j.decision?.kind !== 'lesson_spend_limit' && (
        <Alert tone="warning" data-testid="job-decision">
          Serve la tua approvazione: devi {decisionLabel(j.decision)}.{' '}
          {link && (
            <Link to={link} className="font-semibold underline">
              {j.decision?.kind === 'outline_approval' ? 'Rivedi la scaletta' : j.decision?.kind === 'science_issue' ? 'Apri la Verifica' : 'Apri la lezione'}
            </Link>
          )}
        </Alert>
      )}
      {j.state === 'waiting_for_provider' && (
        <Alert data-testid="job-waiting-provider" className="flex items-start gap-2">
          <Clock className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Le risposte arrivano entro 24 ore, a costo ridotto. RT le riceve anche con la finestra chiusa.</span>
        </Alert>
      )}
      {j.state === 'failed' && (j.error_message || j.error) && (
        <Alert tone="danger" className="flex flex-col gap-2" data-testid="job-error">
          <p>{j.error_message || j.error}</p>
          {j.error && j.error_message && j.error !== j.error_message && (
            <details className="text-xs text-muted-foreground" data-testid="job-error-details">
              <summary className="cursor-pointer select-none">Dettagli</summary>
              <pre className="mt-1 whitespace-pre-wrap break-words font-mono">{j.error}</pre>
            </details>
          )}
        </Alert>
      )}
      {j.retried_by && (
        <Alert data-testid="retried-by">
          Hai già riprovato questo job.{' '}
          <Link to={`/job/${j.retried_by}`} className="font-semibold underline">
            Segui il nuovo tentativo
          </Link>
        </Alert>
      )}
      {closed && (
        <Alert data-testid="job-closed">
          {closed.message}.{' '}
          {closed.link && (
            <Link to={closed.link} className="font-semibold underline">
              {closed.kind === 'outline_approval' ? 'Apri la scaletta' : closed.kind === 'science_issue' ? 'Apri la Verifica' : 'Apri la lezione'}
            </Link>
          )}
        </Alert>
      )}
      {j.state === 'succeeded' && !closed && j.lesson_id != null && !compact && (
        <Alert>
          Job completato.{' '}
          <Link to={`/lezioni/${j.lesson_id}`} className="font-semibold underline">
            Apri la lezione
          </Link>
        </Alert>
      )}
      {cancel.isError && <Alert tone="danger">{errorMessage(cancel.error)}</Alert>}
      {close.isError && !confirmClose && <Alert tone="danger">{errorMessage(close.error)}</Alert>}
      <ConfirmDialog
        open={confirmClose}
        title="Chiudere il job e decidere dopo?"
        confirmLabel="Chiudi il job"
        confirmDisabled={close.isPending}
        onCancel={() => setConfirmClose(false)}
        onConfirm={() => close.mutate(j.id, { onSuccess: () => setConfirmClose(false) })}
      >
        <p>
          Il job finisce qui e il lavoro fatto resta.{' '}
          {j.decision?.kind === 'outline_approval'
            ? 'La scaletta resta da approvare nella schermata Scaletta.'
            : 'Le segnalazioni restano da valutare nel pannello Verifica.'}
        </p>
        <p className="mt-2 text-muted-foreground">
          Quando avrai deciso la lavorazione non riparte da sola: avvia tu le fasi successive dalla lezione. Annullare il job,
          invece, lo segna come annullato.
        </p>
        {close.isError && <Alert tone="danger" className="mt-3">{errorMessage(close.error)}</Alert>}
      </ConfirmDialog>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>Eventi</span>
          <span data-testid="stream-status" data-status={status} aria-live="polite">
            {STREAM_LABELS[status]}
          </span>
        </div>
        <div className="relative">
          <ol
            ref={logRef}
            onScroll={onLogScroll}
            role="log"
            aria-label="Eventi del job"
            data-following={following}
            className={cn('flex flex-col gap-1 overflow-y-auto rounded-lg bg-muted/60 p-3 font-mono text-xs', compact ? 'max-h-40' : 'max-h-96')}
          >
            {events.length === 0 && <li className="text-muted-foreground">Nessun evento per ora.</li>}
            {collapseTranscription(events).map((event) => {
              const { text, tone } = describeEvent(event)
              return (
                <li key={event.id} data-event-type={event.type} className={cn('flex gap-3', TONE_CLASSES[tone])}>
                  <span className="shrink-0 text-muted-foreground">{formatTime(event.created_at)}</span>
                  <span>{text}</span>
                </li>
              )
            })}
          </ol>
          {!following && events.length > 0 && (
            <Button size="sm" variant="outline" className="absolute bottom-2 right-4 h-7 shadow-sm" onClick={jumpToLatest}>
              <ArrowDown aria-hidden />
              Vai agli ultimi
            </Button>
          )}
        </div>
      </div>
    </Card>
  )
}

const spendAmount = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 6 })

function SpendDecision({ jobId, estimate }: { jobId: string; estimate: Record<string, number> }) {
  const confirm = useConfirmJobSpend()
  const amount = (key: string) => `${spendAmount.format(estimate[key] ?? 0)} $`
  const unknown = (key: string) => (estimate[key] ?? 0) > 0 ? ` · Senza stima (${estimate[key]})` : ''
  return (
    <Alert tone="warning" className="flex flex-col items-start gap-2" data-testid="job-decision">
      <p className="font-semibold">Conferma la spesa stimata per continuare</p>
      <ul className="text-sm">
        <li>Soglia {amount('limit_usd')}</li>
        <li>Già registrati {amount('estimated_spent_usd')}{unknown('unknown_spent_calls')}</li>
        <li>Prossimo invio {amount('next_estimated_usd')}{unknown('next_unknown_calls')}</li>
        {estimate.submitted_batches > 0 && (
          <li>Lotti già inviati ({estimate.submitted_batches}) · Richieste ({estimate.submitted_requests}) · {amount('submitted_estimated_usd')}{unknown('submitted_unknown_calls')}</li>
        )}
      </ul>
      <p className="text-sm">Conferma per autorizzare gli invii rimanenti di questa lavorazione.</p>
      <Button size="sm" disabled={confirm.isPending} onClick={() => confirm.mutate(jobId)}>
        Conferma e riprendi
      </Button>
      {confirm.isError && <p role="alert">{errorMessage(confirm.error)}</p>}
    </Alert>
  )
}
