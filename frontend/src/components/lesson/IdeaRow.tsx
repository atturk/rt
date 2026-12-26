import { AlertCircle, ChartSpline, Image, Loader2, RotateCcw, Sparkles, TriangleAlert, X } from 'lucide-react'

import type { Element } from '@/api/enrichment'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { ideaBadgeLabel, ideaFamily, ideaTooltip, type IdeaFields, type IdeaKind } from '@/lib/enrichment'
import { EDITOR_SCROLL_EVENT } from '@/lib/lessonPanel'
import { cn } from '@/lib/utils'

export const STALE_IDEA_TEXT = "Il testo dell'unità è cambiato da quando è stata preparata questa idea"

export type IdeaElement = Omit<Element, 'kind'> & Partial<Pick<IdeaFields, 'form' | 'concept'>> & { kind: IdeaKind }

export function IdeaKindBadge({ kind, form, className }: { kind: IdeaKind; form?: string | null; className?: string }) {
  const family = ideaFamily(kind)
  const label = ideaBadgeLabel({ kind, form })
  const Icon = family === 'image' ? Image : ChartSpline
  return (
    <Tooltip content={label} describe={false}>
      {(trigger) => (
        <span
          role="img"
          aria-label={label}
          className={cn(
            'inline-flex size-[26px] shrink-0 items-center justify-center rounded-[8px]',
            family === 'image'
              ? 'bg-idea-image-soft text-idea-image'
              : 'bg-idea-interactive-soft text-idea-interactive',
            className,
          )}
          {...trigger}
        >
          <Icon className="size-3.5" aria-hidden />
        </span>
      )}
    </Tooltip>
  )
}

export type IdeaRowProps = {
  element: IdeaElement
  onGenerate: (elementId: string) => void
  onDismiss: (elementId: string) => void
  onRestore: (elementId: string) => void
  generatePending?: boolean
  actionPending?: boolean
  /** Sempre visibili (es. variante A nel testo, dove non c'è hover affidabile su touch). */
  alwaysShowActions?: boolean
  /** Mostra il numero dell'unità nella riga (di default sì nel pannello). */
  showUnit?: boolean
  className?: string
  'data-enrichment-id'?: string
}

export function IdeaRow({
  element,
  onGenerate,
  onDismiss,
  onRestore,
  generatePending = false,
  actionPending = false,
  alwaysShowActions = false,
  showUnit = true,
  className,
  'data-enrichment-id': dataEnrichmentId,
}: IdeaRowProps) {
  const busy = element.status === 'queued' || element.status === 'generating'
  const isError = element.status === 'error'
  const isDismissed = element.status === 'dismissed'
  const title = element.title || element.description
  const tooltipText = ideaTooltip(element) || undefined

  const scrollToUnit = () => {
    window.dispatchEvent(new CustomEvent(EDITOR_SCROLL_EVENT, { detail: { unitId: element.unit_id } }))
  }

  return (
    <div
      data-enrichment-id={dataEnrichmentId}
      className={cn(
        'group flex min-h-10 items-center gap-2 rounded-lg px-2 py-1 transition-colors hover:bg-muted',
        isDismissed && 'opacity-70',
        className,
      )}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button')) return
        scrollToUnit()
      }}
    >
      <IdeaKindBadge kind={element.kind} form={element.form} />

      <Tooltip content={tooltipText} disabled={!tooltipText} describe={Boolean(tooltipText)}>
        {(trigger) => (
          <button
            type="button"
            className="min-w-0 flex-1 cursor-pointer truncate rounded-sm text-left text-body font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            {...trigger}
            onClick={scrollToUnit}
          >
            {title}
          </button>
        )}
      </Tooltip>

      {showUnit && (
        <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
          {element.unit_id}
        </span>
      )}

      <div className="flex shrink-0 items-center gap-1">
        {element.stale && (
          <Tooltip content={STALE_IDEA_TEXT} describe={false}>
            {(trigger) => (
              <span
                role="img"
                aria-label={STALE_IDEA_TEXT}
                className="inline-flex size-6 items-center justify-center text-warning"
                {...trigger}
              >
                <TriangleAlert className="size-3.5" aria-hidden />
              </span>
            )}
          </Tooltip>
        )}

        {isError && (
          <Tooltip content={element.error || 'Errore durante la generazione.'} describe={false}>
            {(trigger) => (
              <span
                role="img"
                aria-label={element.error || 'Errore durante la generazione.'}
                className="inline-flex size-6 items-center justify-center text-danger"
                {...trigger}
              >
                <AlertCircle className="size-3.5" aria-hidden />
              </span>
            )}
          </Tooltip>
        )}

        {busy ? (
          <Tooltip content="Generazione in corso" describe={false}>
            {(trigger) => (
              <span
                role="status"
                aria-label="Generazione in corso"
                className="inline-flex size-7 items-center justify-center text-muted-foreground"
                {...trigger}
              >
                <Loader2 className="size-4 animate-spin" aria-hidden />
              </span>
            )}
          </Tooltip>
        ) : (
          <div
            className={cn(
              'flex items-center gap-0.5',
              !alwaysShowActions &&
                'rt-idea-actions opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100',
            )}
          >
            <IconButton
              label={isError ? 'Riprova' : 'Genera'}
              icon={Sparkles}
              className="size-7 min-w-7 [&_svg]:size-4"
              disabled={generatePending}
              onClick={() => onGenerate(element.id)}
            />
            {isDismissed ? (
              <IconButton
                label="Ripristina"
                icon={RotateCcw}
                className="size-7 min-w-7 [&_svg]:size-4"
                disabled={actionPending}
                onClick={() => onRestore(element.id)}
              />
            ) : (
              <IconButton
                label="Ignora"
                icon={X}
                className="size-7 min-w-7 [&_svg]:size-4"
                disabled={actionPending}
                onClick={() => onDismiss(element.id)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
