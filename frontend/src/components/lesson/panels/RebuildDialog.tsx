import { AudioLines, FileText, Image as ImageIcon, ListRestart, Mic, Paperclip, Play, Plus, RotateCw, ShieldCheck } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import type { SourceItem, SourceKind } from '@/api/sources'
import { IconButton } from '@/components/ui/icon-button'
import { LinkMenuButton } from '@/components/ui/menu'
import { Modal } from '@/components/ui/modal'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { rebuildPhaseCount, type RebuildMode } from '@/lib/rebuild'

function SourceThumb({ source }: { source: SourceItem }) {
  const Icon = source.tipo === 'audio' ? AudioLines : source.tipo === 'appunti' ? FileText : /\.(jpe?g|png|heic|webp)$/i.test(source.file) ? ImageIcon : Paperclip
  return (
    <div className="flex w-[72px] flex-col items-center gap-1 text-center" data-testid="rebuild-source" data-new={!source.usata}>
      <div className={cn('relative grid h-14 w-full place-items-center rounded-lg border bg-card', !source.usata && 'border-primary')}>
        <Icon className="size-5 text-muted-foreground" aria-hidden />
        {!source.usata && (
          <span className="absolute -right-1.5 -top-2 rounded bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground">nuova</span>
        )}
      </div>
      <span className="w-full truncate text-meta text-muted-foreground" title={source.nome}>{source.nome}</span>
    </div>
  )
}

function Choice({ pressed, disabled, tip, icon, label, onClick, testId }: {
  pressed: boolean; disabled?: boolean; tip: string; icon: ReactNode; label: string; onClick: () => void; testId: string
}) {
  return (
    <Tooltip content={tip}>
      {(trigger) => (
        <button
          type="button"
          {...trigger}
          aria-pressed={pressed}
          aria-disabled={disabled || undefined}
          data-testid={testId}
          onClick={disabled ? undefined : onClick}
          className={cn(
            'flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-xl border bg-card px-2 py-2.5 text-center text-meta transition-colors focus-visible:outline-2 focus-visible:outline-ring [&_svg]:size-5',
            pressed ? 'border-primary bg-primary/10 font-semibold text-foreground' : 'hover:bg-muted',
            disabled && 'cursor-not-allowed opacity-40 hover:bg-card',
          )}
        >
          {icon}
          {label}
        </button>
      )}
    </Tooltip>
  )
}

/**
 * «Rifai la lezione…»: un solo punto per rifare la lezione come nuova versione, nello stile di
 * Nuova lezione. Le fonti aggiunte da qui entrano subito nell'elenco (come «Aggiungi fonte») e
 * la prima scelta diventa «Aggiorna con le nuove fonti» (Estendi).
 */
export function RebuildDialog({
  sources, freshSources, rebuildOnly, reingestUnavailable, statuses, withReview, onWithReview,
  comment, onAddSource, onClose, onStart,
}: {
  sources: SourceItem[]
  freshSources: boolean
  rebuildOnly: boolean
  reingestUnavailable: string | null
  statuses: Record<string, string>
  withReview: boolean
  onWithReview: (value: boolean) => void
  comment: string
  onAddSource: (kind: SourceKind) => void
  onClose: () => void
  onStart: (mode: RebuildMode, comment: string) => void
}) {
  const [mode, setMode] = useState<RebuildMode>(rebuildOnly ? 'all' : 'missing')
  const [draft, setDraft] = useState(comment)
  const count = rebuildPhaseCount(mode, withReview, statuses, freshSources)
  const nothing = mode === 'missing' && count === 0

  return (
    <Modal open onClose={onClose} title="Rifai la lezione" testId="rebuild-dialog" className="w-[min(520px,calc(100vw-32px))]">
      <div className="mt-3 flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap gap-2.5 rounded-xl border border-dashed p-3">
          {sources.map((source) => <SourceThumb key={source.id} source={source} />)}
          <div className="flex w-[72px] flex-col items-center gap-1 text-center">
            <LinkMenuButton
              testId="rebuild-add-source"
              icon={Plus}
              label="Aggiungi documenti"
              buttonClassName="h-14 w-[72px] rounded-lg border border-dashed"
              items={[
                { label: 'Parte di registrazione', icon: Mic, onSelect: () => onAddSource('audio') },
                { label: 'Appunti', icon: FileText, onSelect: () => onAddSource('appunti') },
                { label: 'Materiali (PDF, slide, foto)', icon: Paperclip, onSelect: () => onAddSource('materiale') },
              ]}
            />
          </div>
        </div>

        <div role="group" aria-label="Cosa rifare" className="grid grid-cols-3 gap-2">
          <Choice
            testId="rebuild-mode-missing"
            pressed={mode === 'missing'}
            disabled={rebuildOnly}
            tip={rebuildOnly ? 'Ordine o fonte principale cambiati: serve «Tutte le fasi»'
              : freshSources ? 'Rifà solo le unità toccate dalle fonti nuove' : 'Fa solo le fasi da fare o da aggiornare'}
            icon={<Play aria-hidden />}
            label={freshSources ? 'Aggiorna con le nuove fonti' : 'Solo le fasi mancanti'}
            onClick={() => setMode('missing')}
          />
          <Choice
            testId="rebuild-mode-all"
            pressed={mode === 'all'}
            tip="Rifà scaletta, rielaborazione e documento anche se aggiornati"
            icon={<RotateCw aria-hidden />}
            label="Tutte le fasi"
            onClick={() => setMode('all')}
          />
          <Choice
            testId="rebuild-mode-zero"
            pressed={mode === 'zero'}
            disabled={!!reingestUnavailable}
            tip={reingestUnavailable ?? 'Rifà anche trascrizione e lettura dei documenti'}
            icon={<ListRestart aria-hidden />}
            label="Tutto da capo"
            onClick={() => setMode('zero')}
          />
        </div>

        <details className="rounded-xl border px-3 py-2 text-meta" open={!!comment}>
          <summary className="cursor-pointer text-muted-foreground">Commento per l'IA (facoltativo)</summary>
          <Textarea
            aria-label="Commento per l'IA"
            rows={2}
            className="mt-2 p-2 text-meta"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </details>

        <div className="flex items-center justify-between pt-1">
          <IconButton
            label="Crea la nuova versione"
            icon={Play}
            variant="solid"
            side="top"
            className="h-11 w-14 rounded-xl [&_svg]:size-5"
            unavailable={nothing ? 'Niente da fare: tutte le fasi sono aggiornate' : null}
            onClick={() => onStart(mode, draft)}
            data-testid="rebuild-start"
          />
          <div className="flex items-center gap-1.5">
            <span className="text-meta tabular-nums text-muted-foreground" data-testid="rebuild-count">
              {count} {count === 1 ? 'fase' : 'fasi'}
            </span>
            <IconButton
              label="Includi la Verifica"
              icon={ShieldCheck}
              side="top"
              active={withReview}
              aria-pressed={withReview}
              onClick={() => onWithReview(!withReview)}
              data-testid="rebuild-with-review"
            />
          </div>
        </div>
      </div>
    </Modal>
  )
}
