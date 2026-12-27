import { useRef, useState, type ReactNode } from 'react'
import { Check, Info, Play, Plus, RotateCw, Star, Undo2, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { useLesson } from '@/api/hooks'
import {
  useResetSelection,
  useSources,
  useSourcesJob,
  useUpdateLesson,
  useUndoUpdate,
  useSetPrimarySource,
} from '@/api/sources'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useClickExpand } from '@/lib/useClickExpand'
import { useUnusedSourcesDismissed } from '@/lib/unusedSourcesDismiss'

export interface LessonUpdateBarProps {
  lessonId: number
  className?: string
  inPanel?: boolean
}

const dismissedKey = (lessonId: number) => `rt.updateBarDismissed.${lessonId}`

function readDismissed(lessonId: number): string | null {
  try {
    return localStorage.getItem(dismissedKey(lessonId))
  } catch {
    return null
  }
}

function saveDismissed(lessonId: number, il: string) {
  try {
    localStorage.setItem(dismissedKey(lessonId), il)
  } catch {
    /* Senza storage la × vale finché la pagina resta aperta. */
  }
}

export function LessonUpdateBar({ lessonId, className, inPanel = false }: LessonUpdateBarProps) {
  const lessonQuery = useLesson(lessonId)
  const sourcesQuery = useSources(lessonId)
  const updateMutation = useUpdateLesson(lessonId)
  const undoMutation = useUndoUpdate(lessonId)
  const resetMutation = useResetSelection(lessonId)
  const primaryMutation = useSetPrimarySource(lessonId)
  const job = useSourcesJob(lessonId, 'update')
  const { dismissed: unusedDismissed, dismiss: dismissUnused } = useUnusedSourcesDismissed(
    lessonId,
    sourcesQuery.data,
  )

  const isTranscriptionOnly =
    lessonQuery.data?.phases?.prepare === 'VALID' &&
    lessonQuery.data?.phases?.outline === 'MISSING'
  const hasUnits = Boolean(lessonQuery.data?.unit_count && lessonQuery.data.unit_count > 0)

  // La × vale per un solo aggiornamento: uno nuovo (altro `il`) fa tornare la riga. Resta chiusa
  // anche uscendo e rientrando nella lezione (prima tornava a ogni apertura della pagina).
  const [dismissedAt, setDismissedAt] = useState<string | null>(() => readDismissed(lessonId))
  // Aperto col clic (o da tastiera): mostra Estendi, Ricostruisci e Fatto.
  const { open: splitOpen, setOpen: setSplitOpen, ref: expandRef } = useClickExpand<HTMLDivElement>()
  const splitRef = useRef<HTMLDivElement>(null)
  const [confirmRebuildOpen, setConfirmRebuildOpen] = useState(false)
  const [confirmPrimary, setConfirmPrimary] = useState<{ open: boolean; audioId: string | null }>({
    open: false,
    audioId: null,
  })
  const [lastMode, setLastMode] = useState<'extend' | 'rebuild'>('extend')

  const data = sourcesQuery.data
  if (!data) return null
  const spacingClass = inPanel ? 'mb-0' : 'mb-4'

  const isRunning = updateMutation.isPending || undoMutation.isPending || job.running
  const runUpdate = (mode: 'extend' | 'rebuild') => {
    setLastMode(mode)
    setSplitOpen(false)
    updateMutation.mutate(mode, { onSuccess: (accepted) => job.start(accepted.job_id) })
  }
  const resumeUpdate = (mode: 'extend' | 'rebuild') => {
    setLastMode(mode)
    updateMutation.mutate('resume', { onSuccess: (accepted) => job.start(accepted.job_id) })
  }

  const failure = [updateMutation, undoMutation, resetMutation, primaryMutation]
    .map((m) => (m.error ? errorMessage(m.error) : null))
    .find(Boolean)
  // L'errore del job lo mostra già l'avviso in cima alla pagina della lezione: qui solo quelli dei comandi.
  const withError = (bar: ReactNode) => (
    <>
      {failure && (
        <Alert tone="danger" className={cn('mb-2', className)}>
          {failure}
        </Alert>
      )}
      {bar}
    </>
  )

  // 1. Stato durante l'aggiornamento
  if (isRunning) {
    return (
      <div
        className={cn(
          spacingClass,
          'flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-body',
          className,
        )}
        data-testid="lesson-update-bar"
        data-state="run"
      >
        <div className="flex items-center gap-2 text-meta text-foreground">
          <RotateCw className="size-4 animate-spin text-muted-foreground" aria-hidden />
          <span>
            Aggiornamento in corso · {(job.mode ?? lastMode) === 'rebuild' ? 'Ricostruisci' : 'Estendi'}
            {job.message ? ` · ${job.message}` : ''}
          </span>
        </div>
        <div
          className="h-1.5 w-36 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label="Avanzamento dell'aggiornamento"
          aria-valuenow={job.percent ?? undefined}
          data-testid="bar-progress"
        >
          {job.percent != null ? (
            <div className="h-full rounded-full bg-primary" style={{ width: `${job.percent}%` }} />
          ) : (
            <div className="h-full w-2/3 rounded-full bg-primary/75" />
          )}
        </div>
      </div>
    )
  }

  // 1b. Stato solo trascrizione: prepare VALID, outline MISSING
  if (isTranscriptionOnly) {
    if (inPanel) return null
    return withError(
      <div
        className={cn(
          'mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-body',
          className,
        )}
        data-testid="lesson-update-bar"
        data-state="continue"
      >
        <div className="flex items-center gap-2 text-meta text-foreground">
          <Info className="size-4 shrink-0 text-amber-500" aria-hidden />
          <span>Trascrizione pronta</span>
        </div>
        <div className="flex items-center gap-1">
          <Tooltip content="Scaletta e rielaborazione">
            {(trigger) => (
              <Button
                {...trigger}
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-meta"
                disabled={isRunning}
                onClick={() => runUpdate('rebuild')}
                data-testid="bar-continue-btn"
              >
                <Play className="size-3.5 fill-current" aria-hidden />
                Continua
              </Button>
            )}
          </Tooltip>
        </div>
      </div>,
    )
  }

  // 1c. Aggiornamento fallito a metà (rete, errori del servizio): il lavoro fatto è da parte.
  const ripresa = data.ripresa
  if (ripresa) {
    const restartLabel = ripresa.modo === 'rebuild' ? 'Ricostruisci' : 'Estendi'
    return withError(
      <>
        <div
          className={cn(
            spacingClass,
            'flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-body',
            className,
          )}
          data-testid="lesson-update-bar"
          data-state="resume"
        >
          <div className="flex items-center gap-2 text-meta text-foreground min-w-0">
            <Info className="size-4 shrink-0 text-amber-500" aria-hidden />
            <span className="truncate">
              Aggiornamento interrotto · {ripresa.unita_fatte} di {ripresa.unita_totali} unità già fatte
            </span>
          </div>
          <div className="flex items-center gap-1">
            <IconButton
              icon={RotateCw}
              label={`Ricomincia da capo (${restartLabel})`}
              className="size-7"
              disabled={isRunning}
              onClick={() => setConfirmRebuildOpen(true)}
              data-testid="bar-restart-btn"
            />
            <Tooltip content="Rifà solo le unità mancanti, senza rifare scaletta e lettura delle fonti">
              {(trigger) => (
                <Button
                  {...trigger}
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-meta"
                  disabled={isRunning}
                  onClick={() => resumeUpdate(ripresa.modo)}
                  data-testid="bar-resume-btn"
                >
                  <Play className="size-3.5 fill-current" aria-hidden />
                  Riprendi
                </Button>
              )}
            </Tooltip>
          </div>
        </div>

        <ConfirmDialog
          open={confirmRebuildOpen}
          title="Ricominciare da capo?"
          confirmLabel={restartLabel}
          onCancel={() => setConfirmRebuildOpen(false)}
          onConfirm={() => {
            setConfirmRebuildOpen(false)
            runUpdate(ripresa.modo)
          }}
        >
          <p>Le unità già fatte si buttano e si rifà tutto l'aggiornamento.</p>
        </ConfirmDialog>
      </>,
    )
  }

  // 2. Stato solo ricostruzione (ordine o principale cambiati)
  if (data.solo_ricostruzione) {
    if (inPanel) return null
    return withError(
      <>
        <div
          className={cn(
            'mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-body',
            className,
          )}
          data-testid="lesson-update-bar"
          data-state="rebuild"
        >
          <div className="flex items-center gap-2 text-meta text-foreground">
            <Info className="size-4 shrink-0 text-amber-500" aria-hidden />
            <span>{data.fonti_tolte_usate?.length
              ? (data.fonti_tolte_usate.length === 1 ? 'Hai tolto una fonte già usata' : `Hai tolto ${data.fonti_tolte_usate.length} fonti già usate`)
              : 'Ordine delle registrazioni cambiato: la lezione va ricostruita'}</span>
          </div>
          <div className="flex items-center gap-1">
            <IconButton
              icon={Undo2}
              label="Rimetti com'era"
              disabled={resetMutation.isPending}
              onClick={() => resetMutation.mutate(data)}
              data-testid="bar-reset-btn"
            />
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-meta"
              onClick={() => setConfirmRebuildOpen(true)}
              data-testid="bar-solo-rebuild-btn"
            >
              <RotateCw className="size-3.5" />
              Ricostruisci
            </Button>
          </div>
        </div>

        <ConfirmDialog
          open={confirmRebuildOpen}
          title="Ricostruire la lezione?"
          confirmLabel="Ricostruisci"
          onCancel={() => setConfirmRebuildOpen(false)}
          onConfirm={() => {
            setConfirmRebuildOpen(false)
            runUpdate('rebuild')
          }}
        >
          <p>
            {hasUnits
              ? "La lezione dovrà essere ricostruita: la scaletta si rifà da zero. Finché non premi Ricostruisci puoi tornare indietro, e se rimetti tutto com'era la riga sparisce. Lo studio resta, segnato come precedente dove l'unità cambia."
              : "La lezione dovrà essere ricostruita: la scaletta si rifà da zero. Finché non premi Ricostruisci puoi tornare indietro, e se rimetti tutto com'era la riga sparisce."}
          </p>
        </ConfirmDialog>
      </>,
    )
  }

  // 3. Stato fonti nuove non ancora usate
  if (data.has_unused_sources) {
    if (!inPanel && unusedDismissed) return withError(null)
    const unusedList = data.sources.filter((s) => !s.usata)
    const unusedNames = unusedList.map((s) => s.nome).join(', ')

    const hasAudio = data.sources.some((s) => s.tipo === 'audio')
    const primarySource = data.sources.find((s) => s.id === data.principale)
    const audioNotPrimary = hasAudio && primarySource && primarySource.tipo !== 'audio'
    const firstAudio = data.sources.find((s) => s.tipo === 'audio')

    return withError(
      <>
        <div
          className={cn(
            spacingClass,
            'flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-body',
            className,
          )}
          data-testid="lesson-update-bar"
          data-state="new"
        >
          <div className="flex flex-wrap items-center gap-2 text-meta text-foreground min-w-0">
            <Info className="size-4 shrink-0 text-amber-500" aria-hidden />
            <span className="truncate">
              Fonti nuove non ancora usate{unusedNames ? `: ${unusedNames}` : ''}
            </span>
            {audioNotPrimary && firstAudio && (
              <button
                type="button"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline ml-1"
                onClick={() => setConfirmPrimary({ open: true, audioId: firstAudio.id })}
                data-testid="bar-set-audio-primary-btn"
              >
                <Star className="size-3" />
                Rendi principale l'audio
              </button>
            )}
          </div>

          {/* Col clic su Aggiorna il gruppo si apre (nessun hover): mostra Estendi, Ricostruisci e Fatto. */}
          <div className="flex items-center gap-1">
            <div ref={expandRef} className="relative flex items-center gap-0.5">
              <div className={cn('flex', splitOpen && 'hidden')}>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-meta"
                  aria-expanded={splitOpen}
                  disabled={isRunning}
                  onClick={() => {
                    setSplitOpen(true)
                    requestAnimationFrame(() => splitRef.current?.querySelector('button')?.focus())
                  }}
                  data-testid="bar-update-main-btn"
                >
                  <RotateCw className="size-3.5" />
                  Aggiorna
                </Button>
              </div>
              <div
                ref={splitRef}
                className={cn('hidden items-center gap-0.5', splitOpen && 'flex')}
                data-testid="bar-split"
              >
                <IconButton
                  icon={Plus}
                  label="Estendi: aggiunge unità, non tocca quelle esistenti"
                  className="size-7"
                  disabled={isRunning}
                  onClick={() => runUpdate('extend')}
                  data-testid="bar-extend-btn"
                />
                <IconButton
                  icon={RotateCw}
                  label="Ricostruisci: rifà la scaletta da zero"
                  className="size-7"
                  disabled={isRunning}
                  onClick={() => setConfirmRebuildOpen(true)}
                  data-testid="bar-rebuild-btn"
                />
                <IconButton
                  icon={Check}
                  label="Fatto"
                  className="size-7"
                  onClick={() => setSplitOpen(false)}
                  data-testid="bar-split-done-btn"
                />
              </div>
            </div>
            {!inPanel && (
              <IconButton
                icon={X}
                label="Chiudi"
                onClick={dismissUnused}
                data-testid="bar-dismiss-unused-btn"
              />
            )}
          </div>
        </div>

        <ConfirmDialog
          open={confirmRebuildOpen}
          title="Ricostruire la lezione?"
          confirmLabel="Ricostruisci"
          onCancel={() => setConfirmRebuildOpen(false)}
          onConfirm={() => {
            setConfirmRebuildOpen(false)
            runUpdate('rebuild')
          }}
        >
          <p>
            {hasUnits
              ? "La scaletta si rifà da zero. Le unità cambiate perdono decisioni e stato di studio. Lo studio resta, segnato come precedente dove l'unità cambia."
              : "La scaletta si rifà da zero."}
          </p>
        </ConfirmDialog>

        <ConfirmDialog
          open={confirmPrimary.open}
          title="Usare la registrazione come fonte principale?"
          confirmLabel="Usa come principale"
          onCancel={() => setConfirmPrimary({ open: false, audioId: null })}
          onConfirm={() => {
            if (confirmPrimary.audioId) {
              primaryMutation.mutate(confirmPrimary.audioId)
            }
            setConfirmPrimary({ open: false, audioId: null })
          }}
        >
          <p>
            {hasUnits
              ? "La lezione dovrà essere ricostruita: la scaletta si rifà da zero. Finché non premi Ricostruisci puoi tornare indietro, e se rimetti tutto com'era la riga sparisce. Lo studio resta, segnato come precedente dove l'unità cambia."
              : "La lezione dovrà essere ricostruita: la scaletta si rifà da zero. Finché non premi Ricostruisci puoi tornare indietro, e se rimetti tutto com'era la riga sparisce."}
          </p>
        </ConfirmDialog>
      </>,
    )
  }

  // 4. Stato lezione appena aggiornata (con possibilità di annullamento)
  const u = data.ultimo_aggiornamento
  if (u && data.can_undo && dismissedAt !== u.il) {
    if (inPanel) return null
    const nuoveStr = `${u.unita_nuove} ${u.unita_nuove === 1 ? 'unità nuova' : 'unità nuove'}`
    const cambiateStr = `${u.unita_cambiate} ${u.unita_cambiate === 1 ? 'cambiata' : 'cambiate'}`

    return withError(
      <div
        className={cn(
          'mb-4 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-body',
          className,
        )}
        data-testid="lesson-update-bar"
        data-state="done"
      >
        <div className="flex items-center gap-2 text-meta text-foreground">
          <Check className="size-4 text-primary" aria-hidden />
          <span>
            Lezione aggiornata · {nuoveStr}, {cambiateStr}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <IconButton
            icon={Undo2}
            label="Annulla aggiornamento"
            disabled={undoMutation.isPending}
            onClick={() => undoMutation.mutate()}
            data-testid="bar-undo-btn"
          />
          <IconButton
            icon={X}
            label="Chiudi"
            onClick={() => {
              setDismissedAt(u.il)
              saveDismissed(lessonId, u.il)
            }}
            data-testid="bar-close-btn"
          />
        </div>
      </div>,
    )
  }

  return withError(null)
}
