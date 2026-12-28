import { Ban, Image as ImageIcon, Images, Info, Pencil, Play, RefreshCw, ShieldCheck } from 'lucide-react'
import { useState } from 'react'

import type { Schemas } from '@/api/client'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Modal } from '@/components/ui/modal'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { PHASE_LABELS, formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'

type UnitState = Schemas['UnitState']
export type RerunRequest = { units?: string[]; force: boolean; extra_prompt?: string; unit_media?: boolean }
type Mode = 'stale' | 'all' | 'chosen'

const STATE_TIPS: Record<UnitState['state'], string> = {
  valid: 'Valida e aggiornata',
  stale: 'Da aggiornare: è cambiato qualcosa dopo l’ultima volta',
  missing: 'Da fare: manca o non è riuscita',
  excluded: 'Esclusa dal classificatore: si verifica dal pannello Verifica',
}

const HELP = {
  outline: 'Rifà la scaletta. Le istruzioni aggiuntive valgono solo per questa volta.',
  units:
    'Da aggiornare: solo le unità cambiate o mancanti. Tutte: rifà ogni unità. Scelte: rifà sempre le unità spuntate, anche se valide. Le istruzioni aggiuntive valgono per le unità rifatte.',
}

function StateIcon({ state, editedAt }: { state?: UnitState['state']; editedAt?: string | null }) {
  const icon = !state ? null
    : state === 'valid' ? <ShieldCheck className="size-3.5 text-success" aria-hidden />
    : state === 'excluded' ? <Ban className="size-3.5 text-muted-foreground" aria-hidden />
    : <RefreshCw className="size-3.5 text-warning" aria-hidden />
  return (
    <>
      {editedAt && (
        <Tooltip content={`Modificata a mano ${formatDateTime(editedAt) || ''}`.trim()}>
          {(trigger) => (
            <span {...trigger} tabIndex={0} data-testid="unit-edited" className="inline-flex shrink-0 text-muted-foreground group-data-[on=true]:text-warning">
              <Pencil className="size-3.5" aria-label="Modificata a mano" />
            </span>
          )}
        </Tooltip>
      )}
      {icon && (
        <Tooltip content={STATE_TIPS[state!]}>
          {(trigger) => (
            <span {...trigger} tabIndex={0} data-testid={`unit-state-${state}`} className="inline-flex shrink-0">
              {icon}
            </span>
          )}
        </Tooltip>
      )}
    </>
  )
}

/**
 * «Riesegui con opzioni…» di Scaletta, Rielaborazione e Verifica. Per le fasi a unità la scelta è
 * esplicita (da aggiornare / tutte / scelte) e il pulsante dice quante unità rifà: le unità scelte
 * si rifanno sempre, anche se valide, così il job non finisce senza aver cambiato niente.
 */
export function PhaseRerunDialog({ phase, units, states, mediaCounts = {}, onClose, onRun }: {
  phase: 'outline' | 'rewrite' | 'review'
  units: { id: string; title: string }[]
  states?: UnitState[]
  /** Rielaborazione: immagini messe dall'utente in ogni unità (anche quelle della sua macro). */
  mediaCounts?: Record<string, number>
  onClose: () => void
  onRun: (request: RerunRequest) => void
}) {
  const byId = new Map((states ?? []).map((s) => [s.unit_id, s]))
  const withUnits = phase !== 'outline' && units.length > 0
  const selectable = units.filter((u) => byId.get(u.id)?.state !== 'excluded')
  const staleIds = selectable.filter((u) => ['stale', 'missing'].includes(byId.get(u.id)?.state ?? '')).map((u) => u.id)
  const [mode, setMode] = useState<Mode>(staleIds.length ? 'stale' : 'chosen')
  const [chosen, setChosen] = useState<string[]>([])
  const [extra, setExtra] = useState('')
  const [confirmEdited, setConfirmEdited] = useState<string[] | null>(null)
  const [mediaOn, setMediaOn] = useState(true)

  const target = mode === 'stale' ? staleIds : mode === 'all' ? selectable.map((u) => u.id) : chosen
  const targetSet = new Set(target)
  const extraPrompt = extra.trim() ? extra : undefined
  const mediaChoice = phase === 'rewrite' && target.some((id) => mediaCounts[id]) && !mediaOn ? { unit_media: false } : {}

  const request = (): RerunRequest => {
    if (!withUnits) return { force: true, extra_prompt: extraPrompt, ...mediaChoice }
    if (mode === 'all') return { force: true, extra_prompt: extraPrompt, ...mediaChoice }
    // Da aggiornare: tutta la fase se lo sono tutte (più veloce), se no solo quelle unità.
    if (mode === 'stale') {
      return { units: staleIds.length === selectable.length ? undefined : staleIds, force: false, extra_prompt: extraPrompt, ...mediaChoice }
    }
    return { units: chosen, force: true, extra_prompt: extraPrompt, ...mediaChoice }
  }

  const submit = () => {
    const edited = phase === 'rewrite' ? target.filter((id) => byId.get(id)?.edited_at) : []
    if (edited.length) setConfirmEdited(edited)
    else onRun(request())
  }

  const toggle = (id: string, on: boolean) => {
    const base = mode === 'chosen' ? chosen : target
    setChosen(on ? [...base.filter((x) => x !== id), id] : base.filter((x) => x !== id))
    setMode('chosen')
  }

  const segment = (value: Mode, label: string, count: number, disabled = false) => (
    <button
      type="button"
      aria-pressed={mode === value}
      disabled={disabled}
      data-testid={`rerun-mode-${value}`}
      onClick={() => setMode(value)}
      className={cn(
        'min-h-8 flex-auto whitespace-nowrap rounded-md px-2 py-1 text-meta transition-colors focus-visible:outline-2 focus-visible:outline-ring',
        mode === value ? 'bg-background font-semibold text-foreground shadow-sm ring-1 ring-border' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        disabled && 'cursor-not-allowed opacity-45 hover:bg-transparent',
      )}
    >
      {label} <span className="tabular-nums opacity-80">({count})</span>
    </button>
  )

  return (
    <Modal
      open
      onClose={onClose}
      title={
        <span className="flex items-center gap-1.5">
          Riesegui {PHASE_LABELS[phase].toLowerCase()}
          <Tooltip content={withUnits ? HELP.units : HELP.outline} openOnClick>
            {(trigger) => (
              <button
                type="button"
                {...trigger}
                aria-label="Come funziona"
                className="inline-flex size-4 shrink-0 cursor-default items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Info className="size-3.5" aria-hidden />
              </button>
            )}
          </Tooltip>
        </span>
      }
      testId="phase-options-dialog"
      className="w-[min(440px,calc(100vw-32px))]"
    >
      <div className="mt-3 flex min-w-0 flex-col gap-2.5">
        {withUnits && (
          <>
            <div role="group" aria-label="Quali unità" className="flex gap-1 rounded-lg border bg-muted/60 p-1">
              {segment('stale', 'Da aggiornare', staleIds.length, staleIds.length === 0)}
              {segment('all', 'Tutte', selectable.length)}
              {segment('chosen', 'Scelte', chosen.length)}
            </div>
            <fieldset className="min-w-0 max-h-60 overflow-y-auto rounded-md border p-1.5 text-meta">
              <legend className="sr-only">Unità</legend>
              {units.map((u) => {
                const state = byId.get(u.id)
                const excluded = state?.state === 'excluded'
                const on = targetSet.has(u.id)
                return (
                  <label
                    key={u.id}
                    data-on={on}
                    className={cn('group flex min-w-0 items-center gap-2 rounded px-1.5 py-1', !excluded && 'hover:bg-muted', excluded && 'opacity-60')}
                    title={`${u.id} ${u.title}`}
                  >
                    <input
                      type="checkbox"
                      className="shrink-0"
                      checked={on}
                      disabled={excluded}
                      onChange={(e) => toggle(u.id, e.target.checked)}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      <span className="text-muted-foreground">{u.id}</span> {u.title}
                    </span>
                    {phase === 'rewrite' && !!mediaCounts[u.id] && (
                      <Tooltip content={mediaCounts[u.id] === 1 ? '1 immagine messa da te' : `${mediaCounts[u.id]} immagini messe da te`}>
                        {(trigger) => (
                          <span {...trigger} tabIndex={0} data-testid="unit-media" className="inline-flex shrink-0 text-muted-foreground">
                            <ImageIcon className="size-3.5" aria-hidden />
                          </span>
                        )}
                      </Tooltip>
                    )}
                    <StateIcon state={state?.state} editedAt={phase === 'rewrite' ? state?.edited_at : null} />
                  </label>
                )
              })}
            </fieldset>
          </>
        )}

        <div className="flex flex-col gap-1">
          <label htmlFor={`extra-${phase}`} className="text-meta text-muted-foreground">
            Istruzioni aggiuntive
          </label>
          <Textarea
            id={`extra-${phase}`}
            rows={3}
            className="p-2 text-meta"
            value={extra}
            onChange={(e) => setExtra(e.target.value)}
            placeholder="Facoltativo"
          />
        </div>

        <div className="flex items-center justify-end gap-1.5 pt-1">
          {phase === 'rewrite' && (() => {
            const available = target.some((id) => mediaCounts[id])
            return (
              <IconButton
                label={mediaOn ? 'Usa come contesto le immagini delle unità scelte' : 'Non usare le immagini delle unità'}
                icon={Images}
                side="top"
                active={available && mediaOn}
                aria-pressed={available && mediaOn}
                unavailable={available ? null : 'Usa come contesto: nessuna unità scelta ha immagini'}
                onClick={() => setMediaOn(!mediaOn)}
                data-testid="rerun-unit-media"
              />
            )
          })()}
          <Button size="sm" variant="default" disabled={withUnits && target.length === 0} onClick={submit} data-testid="rerun-submit">
            <Play className="size-3" />
            {withUnits ? `Rifai ${target.length}` : 'Riesegui'}
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmEdited !== null}
        title="Sovrascrivere le modifiche a mano?"
        confirmLabel="Sovrascrivi"
        onCancel={() => setConfirmEdited(null)}
        onConfirm={() => {
          setConfirmEdited(null)
          onRun(request())
        }}
      >
        {confirmEdited && (confirmEdited.length === 1
          ? `L’unità ${confirmEdited[0]} ha modifiche fatte a mano.`
          : `Le unità ${confirmEdited.join(', ')} hanno modifiche fatte a mano.`)}
      </ConfirmDialog>
    </Modal>
  )
}
