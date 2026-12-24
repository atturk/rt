import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Loader2, RotateCcw, Sparkles, TriangleAlert, X } from 'lucide-react'
import { useEnrichment, useEnrichmentActions, type Element } from '@/api/enrichment'
import { assetUrl, ideaFamily, ideaTooltip, kindLabel } from '@/lib/enrichment'
import { usePreference } from '@/lib/preferences'
import { useEnrichmentPanelOpen } from '@/lib/enrichmentPanelOpen'
import { cn } from '@/lib/utils'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { JobProgress } from '@/components/JobProgress'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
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

export function GeneratedElement({ element, lessonId }: { element: Element; lessonId: number }) {
  if (!element.asset_image) return null
  return element.asset_html && (element.asset_mode ?? element.mode) === 'interactive'
    ? <InteractiveElement title={element.title} url={assetUrl(lessonId, element.asset_html)} />
    : <img src={assetUrl(lessonId, element.asset_image)} alt={element.title} className="w-full rounded-lg" loading="lazy" />
}

export function InteractiveElement({ title, url }: { title: string; url: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(600)
  useEffect(() => {
    function resize(event: MessageEvent) {
      if (!frame.current?.contentWindow || event.source !== frame.current.contentWindow) return
      const data: unknown = event.data
      if (typeof data !== 'object' || data === null || !('type' in data) || !('height' in data)) return
      if (data.type === 'rt-enrichment-resize' && typeof data.height === 'number' && Number.isFinite(data.height))
        setHeight(Math.max(240, Math.min(4000, Math.ceil(data.height))))
    }
    window.addEventListener('message', resize)
    return () => window.removeEventListener('message', resize)
  }, [])
  return <iframe ref={frame} title={title} src={url} sandbox="allow-scripts" referrerPolicy="no-referrer"
    style={{ height }} className="w-full rounded-lg border bg-white" loading="lazy" />
}

export function EnrichmentCard({ element: e, lessonId, manage = false }: { element: Element; lessonId: number; manage?: boolean }) {
  const { generate, action, refresh } = useEnrichmentActions(lessonId)
  if (!e.asset_image) {
    return <IdeaInline element={e} lessonId={lessonId} />
  }
  const busy = e.status === 'queued' || e.status === 'generating'
  return <section className="not-prose my-4 flex flex-col gap-3 rounded-lg border bg-card p-4" data-enrichment-id={e.id}>
    <div className="flex items-start justify-between gap-2">
      <div><p className="text-xs text-muted-foreground">{kindLabel(e.kind)} · {e.unit_id}{e.status === 'dismissed' ? ' · Ignorata' : ''}</p>
        <h4 className="font-semibold">{e.title}</h4></div>
    </div>
    {e.stale && <Alert tone="warning">Il testo dell’unità è cambiato da quando è stata preparata questa idea.</Alert>}
    <GeneratedElement element={e} lessonId={lessonId} />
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
  return <>{query.data?.elements.filter(e => (e.asset_image && e.status !== 'dismissed') || ['queued', 'generating', 'error'].includes(e.status) || e.status === 'suggestion' && !e.stale && showIdeas)
    .map(e => slots[e.unit_id]
      ? createPortal(
          e.asset_image ? <EnrichmentCard element={e} lessonId={lessonId} /> : <IdeaInline element={e} lessonId={lessonId} />,
          slots[e.unit_id],
          e.id,
        )
      : null)}</>
}
