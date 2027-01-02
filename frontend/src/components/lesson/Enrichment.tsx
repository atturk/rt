import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Loader2, Maximize2, Minus, Plus, RotateCcw, Scan, Sparkles, TriangleAlert, X } from 'lucide-react'
import { useEnrichment, useEnrichmentActions, type Element } from '@/api/enrichment'
import { assetUrl, elementCaption, ideaFamily, ideaTooltip, kindLabel } from '@/lib/enrichment'
import { usePreference } from '@/lib/preferences'
import { useEnrichmentPanelOpen } from '@/lib/enrichmentPanelOpen'
import { cn } from '@/lib/utils'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { JobProgress } from '@/components/JobProgress'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { openEnrichmentViewer, useEnrichmentView } from './enrichmentView'
import { IdeaRow, STALE_IDEA_TEXT, type IdeaElement } from './IdeaRow'

export type IdeaInlineVariant = 'segnaposto' | 'riga'

function IdeaSilhouette({ family, busy }: { family: 'interactive' | 'image'; busy: boolean }) {
  if (family === 'image') {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 180 120"
        className={cn(
          'pointer-events-none h-28 w-44 text-muted-foreground/25',
          busy && 'motion-safe:animate-pulse',
        )}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="14" y="14" width="152" height="92" rx="10" />
        <circle cx="54" cy="46" r="10" fill="currentColor" stroke="none" />
        <path d="M24 96 L70 54 L104 84 L126 66 L156 96" />
      </svg>
    )
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 180 96"
      className={cn(
        'pointer-events-none h-24 w-44 text-muted-foreground/25',
        busy && 'motion-safe:animate-pulse',
      )}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M22 14 V80 H164" />
      <path d="M30 68 C58 64, 72 24, 102 36 C126 46, 138 20, 158 22" />
    </svg>
  )
}

export function IdeaInline({ element: e, lessonId }: { element: IdeaElement; lessonId: number }) {
  const [variant] = usePreference<IdeaInlineVariant>('enrichment.idee-nel-testo', 'segnaposto')
  const { generate, action, refresh } = useEnrichmentActions(lessonId)
  const busy = e.status === 'queued' || e.status === 'generating'
  const isError = e.status === 'error'
  const isDismissed = e.status === 'dismissed'
  const family = ideaFamily(e.kind)
  const title = e.title || e.description
  const tooltipText = ideaTooltip(e) || undefined

  if (variant === 'riga') {
    return (
      <div className="not-prose my-4 flex flex-col gap-2" data-enrichment-id={e.id} data-idea-variant="riga">
        <div className="rounded-[10px] border border-dashed px-2 py-1.5">
          <IdeaRow
            element={e}
            alwaysShowActions
            showUnit={false}
            generatePending={generate.isPending}
            actionPending={action.isPending}
            onGenerate={(elementId) => generate.mutate({ element_id: elementId })}
            onDismiss={(elementId) => action.mutate({ element: elementId, action: 'dismiss' })}
            onRestore={(elementId) => action.mutate({ element: elementId, action: 'restore' })}
          />
        </div>
        {(generate.isError || action.isError) && (
          <ActionErrorAlert
            error={generate.error ?? action.error}
            onDismiss={() => {
              generate.reset()
              action.reset()
            }}
          />
        )}
      </div>
    )
  }

  return (
    <div className="not-prose my-4 flex flex-col gap-2" data-enrichment-id={e.id} data-idea-variant="segnaposto">
      <section
        className={cn(
          'relative flex flex-col overflow-hidden rounded-[12px] border-[1.5px] border-dashed bg-muted/30',
          family === 'image' ? 'h-[200px]' : 'h-[160px]',
          isError ? 'border-danger' : 'border-border',
        )}
      >
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <IdeaSilhouette family={family} busy={busy} />
        </div>
        {busy && (
          <div
            aria-hidden="true"
            className="rt-idea-shimmer pointer-events-none absolute inset-0"
          />
        )}

        <div className="relative z-10 flex items-center gap-1.5 px-3 pt-2.5">
          <Tooltip content={tooltipText} disabled={!tooltipText} describe={Boolean(tooltipText)}>
            {(trigger) => (
              <span
                className="min-w-0 truncate text-meta text-muted-foreground"
                {...trigger}
              >
                {title}
              </span>
            )}
          </Tooltip>
          {e.stale && (
            <Tooltip content={STALE_IDEA_TEXT} describe={false}>
              {(trigger) => (
                <span
                  role="img"
                  aria-label={STALE_IDEA_TEXT}
                  className="inline-flex size-5 shrink-0 items-center justify-center text-warning"
                  {...trigger}
                >
                  <TriangleAlert className="size-3.5" aria-hidden />
                </span>
              )}
            </Tooltip>
          )}
          <div className="flex-1" />
          {!busy && !isDismissed && (
            <IconButton
              label={`Ignora ${title}`}
              icon={X}
              className="size-7 min-w-7 [&_svg]:size-4"
              disabled={action.isPending}
              onClick={() => action.mutate({ element: e.id, action: 'dismiss' })}
            />
          )}
          {!busy && isDismissed && (
            <IconButton
              label="Ripristina"
              icon={RotateCcw}
              className="size-7 min-w-7 [&_svg]:size-4"
              disabled={action.isPending}
              onClick={() => action.mutate({ element: e.id, action: 'restore' })}
            />
          )}
        </div>

        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-2 px-3 pb-3">
          {busy ? (
            e.job_id ? (
              <JobProgress jobId={e.job_id} label="Generazione" compact onFinished={refresh} />
            ) : (
              <div
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-1.5 rounded-full bg-background/80 px-3 py-1 text-meta font-medium text-muted-foreground"
              >
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                <span>Generazione in corso</span>
              </div>
            )
          ) : (
            <div className="flex items-center gap-2">
              {isError && (
                <Tooltip content={e.error || 'Errore durante la generazione.'} describe={false}>
                  {(trigger) => (
                    <span
                      role="img"
                      aria-label={e.error || 'Errore durante la generazione.'}
                      className="inline-flex size-6 items-center justify-center text-danger"
                      {...trigger}
                    >
                      <AlertCircle className="size-4" aria-hidden />
                    </span>
                  )}
                </Tooltip>
              )}
              <Button
                size="sm"
                className="rounded-full px-4"
                disabled={generate.isPending}
                onClick={() => generate.mutate({ element_id: e.id })}
              >
                <Sparkles className="size-3.5" aria-hidden />
                {isError ? 'Riprova' : 'Genera'}
              </Button>
            </div>
          )}
        </div>
      </section>
      {(generate.isError || action.isError) && (
        <ActionErrorAlert
          error={generate.error ?? action.error}
          onDismiss={() => {
            generate.reset()
            action.reset()
          }}
        />
      )}
    </div>
  )
}

const ZOOM_FACTOR = 1.25

export function GeneratedElement({
  element,
  lessonId,
  onFullscreen,
}: {
  element: Element
  lessonId: number
  onFullscreen?: () => void
}) {
  if (!element.asset_image) return null
  const snapshotUrl = assetUrl(lessonId, element.asset_image)
  return element.asset_html && (element.asset_mode ?? element.mode) === 'interactive' ? (
    <InteractiveElement
      title={elementCaption(element)}
      url={assetUrl(lessonId, element.asset_html)}
      snapshotUrl={snapshotUrl}
      onFullscreen={onFullscreen}
    />
  ) : (
    <img
      src={snapshotUrl}
      alt={elementCaption(element)}
      className={cn('w-full rounded-lg', onFullscreen && 'cursor-zoom-in')}
      loading="lazy"
      onDoubleClick={onFullscreen}
    />
  )
}

export function InteractiveElement({
  title,
  url,
  snapshotUrl,
  onFullscreen,
}: {
  title: string
  url: string
  snapshotUrl?: string
  onFullscreen?: () => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(600)

  const handleFullscreen = useCallback(() => {
    if (onFullscreen) {
      onFullscreen()
      return
    }
    window.dispatchEvent(
      new CustomEvent('rt-interactive-viewer-open', {
        detail: {
          images: [
            {
              src: snapshotUrl ?? '',
              snapshotUrl,
              alt: title,
              caption: title,
              docName: 'Arricchimento',
              interactiveUrl: url,
            },
          ],
          index: 0,
        },
      }),
    )
  }, [onFullscreen, snapshotUrl, title, url])

  const { viewState, zoomBy, fit, real } = useEnrichmentView(frame, {
    resetKey: url,
    initialFit: 'width',
    onResize: setHeight,
    onDblClick: handleFullscreen,
  })

  const percent = Math.round((viewState?.scale ?? 1) * 100)
  const btnClass = 'size-7 min-w-7 text-white hover:bg-white/20 hover:text-white focus-visible:outline-white [&_svg]:size-3.5'

  return (
    <div className="group relative">
      <div
        role="toolbar"
        aria-label={`Controlli vista ${title}`}
        className="rt-enrichment-toolbar absolute right-2.5 top-2.5 z-10 flex items-center gap-0.5 rounded-lg bg-neutral-900/75 p-1 text-white shadow-sm backdrop-blur-sm"
      >
        <IconButton
          label="Riduci (−)"
          icon={Minus}
          side="bottom"
          className={btnClass}
          onClick={() => zoomBy(1 / ZOOM_FACTOR)}
        />
        <Tooltip content="Dimensione reale (1)" side="bottom" describe={false}>
          {(trigger) => (
            <button
              type="button"
              aria-label={`Dimensione reale (${percent}%)`}
              className="inline-flex h-7 min-w-[42px] cursor-pointer items-center justify-center rounded-md px-1.5 text-[11px] font-medium tabular-nums text-white transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              onClick={real}
              {...trigger}
            >
              {percent}%
            </button>
          )}
        </Tooltip>
        <IconButton
          label="Ingrandisci (+)"
          icon={Plus}
          side="bottom"
          className={btnClass}
          onClick={() => zoomBy(ZOOM_FACTOR)}
        />
        <IconButton
          label="Adatta alla larghezza"
          icon={Scan}
          side="bottom"
          className={btnClass}
          onClick={() => fit('width')}
        />
        <IconButton
          label="Schermo intero"
          icon={Maximize2}
          side="bottom"
          className={btnClass}
          onClick={handleFullscreen}
        />
      </div>
      <iframe
        ref={frame}
        title={title}
        src={url}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ height }}
        className="w-full rounded-lg border bg-white"
        loading="lazy"
      />
    </div>
  )
}

export function EnrichmentCard({
  element: e,
  lessonId,
  manage = false,
  onFullscreen,
}: {
  element: Element
  lessonId: number
  manage?: boolean
  onFullscreen?: () => void
}) {
  const { generate, action, refresh } = useEnrichmentActions(lessonId)
  if (!e.asset_image) {
    return <IdeaInline element={e} lessonId={lessonId} />
  }
  const busy = e.status === 'queued' || e.status === 'generating'
  return <section className="not-prose my-4 flex flex-col gap-3 rounded-lg border bg-card p-4" data-enrichment-id={e.id}>
    <div className="flex items-start justify-between gap-2">
      <div><p className="text-xs text-muted-foreground">{kindLabel(e.kind)} · {e.unit_id}{e.status === 'dismissed' ? ' · Ignorata' : ''}</p>
        <h4 className="font-semibold">{elementCaption(e)}</h4></div>
    </div>
    {e.stale && <Alert tone="warning">Il testo dell’unità è cambiato da quando è stata preparata questa idea.</Alert>}
    <GeneratedElement element={e} lessonId={lessonId} onFullscreen={onFullscreen} />
    {busy && <div role="status" aria-live="polite" className="flex min-h-52 items-center justify-center rounded-lg border bg-muted/40">
      Rigenerazione in corso…
    </div>}
    {busy && e.job_id && <JobProgress jobId={e.job_id} label="Generazione" onFinished={refresh} />}
    {e.error && <Alert tone="danger">{e.error}</Alert>}
    {!busy && <div className="flex flex-wrap gap-2">
      {manage && <Button size="sm" disabled={generate.isPending} onClick={() => generate.mutate({ element_id: e.id })}>
        Rigenera</Button>}
      {manage && e.status === 'dismissed' && <Button size="sm" variant="outline" onClick={() => action.mutate({ element: e.id, action: 'restore' })}>Ripristina idea</Button>}
      {manage && <Button size="sm" variant="outline" disabled={action.isPending} onClick={() => action.mutate({ element: e.id, action: 'delete' })}>Elimina</Button>}
    </div>}
    {(generate.isError || action.isError) && (
      <ActionErrorAlert
        error={generate.error ?? action.error}
        onDismiss={() => {
          generate.reset()
          action.reset()
        }}
      />
    )}
  </section>
}

/** Portals attach after the last text block of each existing unit, preserving audio markers. */
export function EnrichmentSlots({ root, lessonId, documentKey, enabled = true }: { root: RefObject<HTMLElement | null>; lessonId: number; documentKey: string; enabled?: boolean }) {
  const [slots, setSlots] = useState<Record<string, HTMLElement>>({})
  useEffect(() => {
    const node = root.current
    if (!node) return
    const next: Record<string, HTMLElement> = {}
    node.querySelectorAll<HTMLElement>('[data-unit-id]').forEach(heading => {
      const unit = heading.dataset.unitId
      if (!unit) return
      let last: globalThis.Element = heading
      while (last.nextElementSibling && !/^H[1-3]$/.test(last.nextElementSibling.tagName)) last = last.nextElementSibling
      const slot = window.document.createElement('div')
      slot.className = 'rt-enrichment-slot'
      last.after(slot)
      next[unit] = slot
    })
    // Portal targets synchronize with the externally rendered document DOM.
    // oxlint-disable-next-line react/set-state-in-effect
    setSlots(next)
    return () => { Object.values(next).forEach(slot => slot.remove()) }
  }, [root, documentKey])
  return <EnrichmentPortals slots={slots} lessonId={lessonId} enabled={enabled} />
}

/** Schede dell'arricchimento nei riquadri delle unità (elementi DOM già al loro posto). */
export function EnrichmentPortals({ slots, lessonId, enabled = true }: { slots: Record<string, HTMLElement>; lessonId: number; enabled?: boolean }) {
  const query = useEnrichment(lessonId, { enabled })
  const panelOpen = useEnrichmentPanelOpen()
  const [ideasShown] = usePreference<'arricchimento' | 'sempre'>('enrichment.idee-visibili', 'arricchimento')
  const showIdeas = panelOpen || ideasShown === 'sempre'
  const elements = query.data?.elements ?? []
  const unitTitles = useMemo(
    () => Object.fromEntries((query.data?.units ?? []).map((u) => [u.id, u.title])),
    [query.data?.units],
  )
  return <>{elements.filter(e => (e.asset_image && e.status !== 'dismissed') || ['queued', 'generating', 'error'].includes(e.status) || e.status === 'suggestion' && !e.stale && showIdeas)
    .map(e => slots[e.unit_id]
      ? createPortal(
          e.asset_image
            ? (
              <EnrichmentCard
                element={e}
                lessonId={lessonId}
                onFullscreen={() => openEnrichmentViewer(lessonId, elements, e.id, unitTitles)}
              />
            )
            : <IdeaInline element={e} lessonId={lessonId} />,
          slots[e.unit_id],
          e.id,
        )
      : null)}</>
}
