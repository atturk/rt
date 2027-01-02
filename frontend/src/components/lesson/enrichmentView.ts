import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { Element } from '@/api/enrichment'
import type { ImageItem } from '@/components/images/imageUtils'
import { assetUrl, elementCaption } from '@/lib/enrichment'

export type EnrichmentViewState = {
  scale: number
  fitScale: number
  canPan: boolean
  viewport: { x: number; y: number; w: number; h: number }
  content: { w: number; h: number }
}

export type EnrichmentViewCommand =
  | { action: 'zoom'; factor: number; cx?: number; cy?: number; fullscreen?: boolean }
  | { action: 'set'; scale?: number; x?: number; y?: number; fullscreen?: boolean }
  | { action: 'fit'; mode: 'width' | 'contain'; fullscreen?: boolean }
  | { action: 'real'; fullscreen?: boolean }
  | { action: 'reset' }

type UseEnrichmentViewOptions = {
  /** Chiave che cambia quando cambia l'elemento caricato nell'iframe (es. URL). */
  resetKey?: string
  /** Modalità di adattamento iniziale inviata al primo rt-enrichment-view-state. */
  initialFit?: 'width' | 'contain'
  onResize?: (height: number) => void
  onDblClick?: () => void
  onKey?: (key: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseRect(value: unknown): { x: number; y: number; w: number; h: number } | null {
  if (!isRecord(value)) return null
  if (
    !isFiniteNumber(value.x) ||
    !isFiniteNumber(value.y) ||
    !isFiniteNumber(value.w) ||
    !isFiniteNumber(value.h)
  ) {
    return null
  }
  return { x: value.x, y: value.y, w: value.w, h: value.h }
}

function parseSize(value: unknown): { w: number; h: number } | null {
  if (!isRecord(value)) return null
  if (!isFiniteNumber(value.w) || !isFiniteNumber(value.h)) return null
  return { w: value.w, h: value.h }
}

function parseViewState(data: Record<string, unknown>): EnrichmentViewState | null {
  if (!isFiniteNumber(data.scale) || !isFiniteNumber(data.fitScale)) return null
  const viewport = parseRect(data.viewport)
  const content = parseSize(data.content)
  if (!viewport || !content) return null
  return {
    scale: data.scale,
    fitScale: data.fitScale,
    canPan: Boolean(data.canPan),
    viewport,
    content,
  }
}

export function useEnrichmentView(
  frameRef: RefObject<HTMLIFrameElement | null>,
  options: UseEnrichmentViewOptions = {},
) {
  const { resetKey, initialFit, onResize, onDblClick, onKey } = options
  const [entry, setEntry] = useState<{ key?: string; state: EnrichmentViewState } | null>(null)
  const viewState = entry && entry.key === resetKey ? entry.state : null
  const didInitialFitRef = useRef(false)
  const callbacksRef = useRef({ onResize, onDblClick, onKey, initialFit, resetKey })

  useEffect(() => {
    callbacksRef.current = { onResize, onDblClick, onKey, initialFit, resetKey }
  }, [onResize, onDblClick, onKey, initialFit, resetKey])

  useEffect(() => {
    didInitialFitRef.current = false
  }, [resetKey])

  const send = useCallback((command: EnrichmentViewCommand) => {
    const win = frameRef.current?.contentWindow
    if (!win) return
    win.postMessage({ type: 'rt-enrichment-view', ...command }, '*')
  }, [frameRef])

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      const win = frameRef.current?.contentWindow
      if (!win || event.source !== win) return
      const data: unknown = event.data
      if (!isRecord(data) || typeof data.type !== 'string') return

      if (data.type === 'rt-enrichment-resize') {
        if (isFiniteNumber(data.height)) {
          callbacksRef.current.onResize?.(Math.max(240, Math.min(4000, Math.ceil(data.height))))
        }
        return
      }

      if (data.type === 'rt-enrichment-view-state') {
        const next = parseViewState(data)
        if (!next) return
        setEntry({ key: callbacksRef.current.resetKey, state: next })
        if (!didInitialFitRef.current && callbacksRef.current.initialFit) {
          didInitialFitRef.current = true
          send({ action: 'fit', mode: callbacksRef.current.initialFit })
        }
        return
      }

      if (data.type === 'rt-enrichment-view-event') {
        if (data.event === 'dblclick') {
          callbacksRef.current.onDblClick?.()
        } else if (data.event === 'key' && typeof data.key === 'string') {
          callbacksRef.current.onKey?.(data.key)
        }
      }
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [frameRef, send])

  const zoomBy = useCallback(
    (factor: number, cx?: number, cy?: number) => send({ action: 'zoom', factor, cx, cy }),
    [send],
  )
  const setScale = useCallback((scale: number) => send({ action: 'set', scale }), [send])
  const setView = useCallback(
    (view: { scale?: number; x?: number; y?: number }) => send({ action: 'set', ...view }),
    [send],
  )
  const fit = useCallback((mode: 'width' | 'contain') => send({ action: 'fit', mode }), [send])
  const real = useCallback(() => send({ action: 'real' }), [send])
  const reset = useCallback(() => {
    didInitialFitRef.current = false
    send({ action: 'reset' })
  }, [send])

  return { viewState, send, zoomBy, setScale, setView, fit, real, reset }
}

/** Converte gli elementi generati della lezione in voci per il visore a schermo intero. */
export function buildEnrichmentViewerItems(
  lessonId: number,
  elements: Element[],
  unitTitles?: Record<string, string>,
): { items: ImageItem[]; ids: string[] } {
  const generated = elements.filter(
    (el) => Boolean(el.asset_image) && el.status !== 'dismissed' && el.status !== 'deleted',
  )
  const items: ImageItem[] = generated.map((el) => {
    const isInteractive = Boolean(el.asset_html && (el.asset_mode ?? el.mode) === 'interactive')
    const snapshotUrl = el.asset_image ? assetUrl(lessonId, el.asset_image) : undefined
    const unitTitle = unitTitles?.[el.unit_id]
    const subtitle = unitTitle ? `${el.unit_id} · ${unitTitle}` : el.unit_id
    return {
      src: snapshotUrl ?? '',
      snapshotUrl: isInteractive ? snapshotUrl : undefined,
      alt: elementCaption(el),
      caption: elementCaption(el),
      subtitle,
      docName: subtitle || 'Arricchimento',
      interactiveUrl: isInteractive && el.asset_html ? assetUrl(lessonId, el.asset_html) : undefined,
    }
  })
  return { items, ids: generated.map((el) => el.id) }
}

/** Apre il visore a schermo intero con tutti gli elementi generati della lezione. */
export function openEnrichmentViewer(
  lessonId: number,
  elements: Element[],
  startId: string,
  unitTitles?: Record<string, string>,
) {
  const { items, ids } = buildEnrichmentViewerItems(lessonId, elements, unitTitles)
  if (!items.length) return
  const index = Math.max(0, ids.indexOf(startId))
  window.dispatchEvent(
    new CustomEvent('rt-interactive-viewer-open', {
      cancelable: true,
      detail: { images: items, index },
    }),
  )
}
