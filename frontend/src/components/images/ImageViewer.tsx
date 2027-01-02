import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  Rows2,
  Ruler,
  Scaling,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SetStateAction,
  type SyntheticEvent,
  type TouchEvent,
} from 'react'
import { useEnrichmentView } from '@/components/lesson/enrichmentView'
import { IconButton } from '@/components/ui/icon-button'
import { copyImageToClipboard } from '@/lib/copyImage'
import { useTheme } from '@/lib/theme'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { OPEN_STUDY_BOARD, type BoardLayout, type ImageItem } from './imageUtils'

const MIN_SCALE = 0.25
const MAX_SCALE = 4
const ZOOM_FACTOR = 1.25
const MINIMAP_W = 180
const MINIMAP_H = 96

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)

/** Versione scura che non si legge: resta quella chiara. */
const showLight = (src: string) => ({ currentTarget }: SyntheticEvent<HTMLImageElement>) => {
  if (currentTarget.getAttribute('src') !== src) currentTarget.src = src
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

type ViewerState = { images: ImageItem[]; index: number }
type ImageView = { scale: number; x: number; y: number }
const FITTED_VIEW: ImageView = { scale: 1, x: 0, y: 0 }
type ViewerPane = {
  state: ViewerState
  layout: BoardLayout
  minimal: boolean
  onSelect: (index: number) => void
  onCycleLayout: () => void
  onClose: () => void
  /** Pulsanti unità / lezione / lavagna e quale dei primi due è mostrato qui. */
  scope?: { current: 'unit' | 'lesson'; control: ReactNode }
  emptyMessage?: string
  notice?: ReactNode
}

export function ImageViewer({ pane }: { pane?: ViewerPane } = {}) {
  const [overlay, setOverlay] = useState<ViewerState | null>(null)
  const state = pane?.state ?? overlay
  const embedded = pane !== undefined
  const minimal = pane?.minimal === true
  const onClose = pane?.onClose
  const onSelect = pane?.onSelect
  const paneCount = pane?.state.images.length ?? 0
  const [copied, setCopied] = useState<'ok' | 'error' | null>(null)
  const [savedView, setSavedView] = useState<{ src: string | undefined; view: ImageView } | null>(null)
  const [imgDragging, setImgDragging] = useState(false)

  const frameRef = useRef<HTMLIFrameElement>(null)
  const viewerRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const minimapRef = useRef<HTMLDivElement>(null)
  const backButtonRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const touchStartX = useRef<number | null>(null)
  const imgDragRef = useRef<{ id: number; startX: number; startY: number; origX: number; origY: number } | null>(null)
  const minimapDragRef = useRef<number | null>(null)

  const current = state && state.images.length > 0 ? state.images[state.index] : null
  const [theme] = useTheme()
  const shown = (image: ImageItem) => (theme === 'dark' && image.darkSrc) || image.src
  const src = current?.src
  const imgView = savedView && savedView.src === src ? savedView.view : FITTED_VIEW
  const setImgView = useCallback((update: SetStateAction<ImageView>) => {
    setSavedView(previous => ({
      src,
      view: typeof update === 'function' ? update(previous && previous.src === src ? previous.view : FITTED_VIEW) : update,
    }))
  }, [src])
  const isInteractive = Boolean(current?.interactiveUrl)
  const canSplit = !embedded && Boolean(current && document.querySelector('[data-study-media-available]'))

  const close = useCallback(() => {
    if (onClose) onClose()
    else setOverlay(null)
  }, [onClose])

  const setIndex = useCallback((nextIndex: number) => {
    if (onSelect && paneCount) onSelect(((nextIndex % paneCount) + paneCount) % paneCount)
    else {
      setOverlay((prev) => {
        if (!prev?.images.length) return null
        const n = prev.images.length
        return { images: prev.images, index: ((nextIndex % n) + n) % n }
      })
    }
    setSavedView(null)
  }, [onSelect, paneCount])

  const cycleLayout = useCallback(() => {
    if (pane) {
      pane.onCycleLayout()
    } else if (current && canSplit && !window.dispatchEvent(
      new CustomEvent<ImageItem>(OPEN_STUDY_BOARD, { detail: current, cancelable: true }),
    )) {
      close()
    }
  }, [pane, current, canSplit, close])

  // Gestione apertura da entrambi gli eventi (galleria immagini ed elementi interattivi).
  useEffect(() => {
    if (embedded) return
    const onOpen = (e: Event) => {
      const custom = e as CustomEvent<{ images: ImageItem[]; index?: number }>
      if (!custom.defaultPrevented && custom.detail?.images?.length) {
        if (!previousFocusRef.current) {
          previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        }
        const rawIndex = custom.detail.index ?? 0
        const safeIndex = clamp(rawIndex, 0, custom.detail.images.length - 1)
        setSavedView(null)
        setOverlay({ images: custom.detail.images, index: safeIndex })
      }
    }
    window.addEventListener('rt-image-viewer-open', onOpen)
    window.addEventListener('rt-interactive-viewer-open', onOpen)
    return () => {
      window.removeEventListener('rt-image-viewer-open', onOpen)
      window.removeEventListener('rt-interactive-viewer-open', onOpen)
    }
  }, [embedded])

  // Focus sul pulsante Indietro all'apertura e ritorno del focus alla chiusura.
  const isOpen = state !== null
  useEffect(() => {
    if (embedded) return
    if (isOpen) {
      backButtonRef.current?.focus({ preventScroll: true })
      return
    }
    const prev = previousFocusRef.current
    previousFocusRef.current = null
    if (prev && prev.isConnected) {
      prev.focus({ preventScroll: true })
    }
  }, [embedded, isOpen])

  const fitImage = useCallback(() => {
    setSavedView(null)
  }, [])

  const realImage = useCallback(() => {
    const img = imgRef.current
    if (img && img.naturalWidth > 0 && img.offsetWidth > 0) {
      const scale = clamp(img.naturalWidth / img.offsetWidth, MIN_SCALE, MAX_SCALE)
      setImgView({ scale, x: 0, y: 0 })
    } else {
      setImgView({ scale: 1, x: 0, y: 0 })
    }
  }, [setImgView])

  const zoomImage = useCallback((factor: number, clientX?: number, clientY?: number) => {
    setImgView((prev) => {
      const nextScale = clamp(prev.scale * factor, MIN_SCALE, MAX_SCALE)
      if (nextScale <= 1 && Math.abs(nextScale - 1) < 0.01) {
        return { scale: 1, x: 0, y: 0 }
      }
      if (clientX !== undefined && clientY !== undefined && stageRef.current) {
        const rect = stageRef.current.getBoundingClientRect()
        const cx = clientX - (rect.left + rect.width / 2)
        const cy = clientY - (rect.top + rect.height / 2)
        const ratio = nextScale / prev.scale
        return {
          scale: nextScale,
          x: cx - (cx - prev.x) * ratio,
          y: cy - (cy - prev.y) * ratio,
        }
      }
      return { ...prev, scale: nextScale }
    })
  }, [setImgView])

  const viewControlsRef = useRef<{ zoomBy: (factor: number) => void; fit: (mode: 'width' | 'contain') => void; real: () => void } | null>(null)
  const handleViewKey = useCallback((key: string) => {
    if (!state) return
    if (key === 'Escape') {
      close()
    } else if (key === 'ArrowLeft') {
      setIndex(state.index - 1)
    } else if (key === 'ArrowRight') {
      setIndex(state.index + 1)
    } else if (key === '+' || key === '=') {
      if (isInteractive) viewControlsRef.current?.zoomBy(ZOOM_FACTOR)
      else zoomImage(ZOOM_FACTOR)
    } else if (key === '-') {
      if (isInteractive) viewControlsRef.current?.zoomBy(1 / ZOOM_FACTOR)
      else zoomImage(1 / ZOOM_FACTOR)
    } else if (key === '0') {
      if (isInteractive) viewControlsRef.current?.fit('contain')
      else fitImage()
    } else if (key === '1') {
      if (isInteractive) viewControlsRef.current?.real()
      else realImage()
    }
  }, [state, close, setIndex, isInteractive, zoomImage, fitImage, realImage])

  const { viewState, zoomBy, setView, fit, real, reset } = useEnrichmentView(frameRef, {
    resetKey: current?.interactiveUrl,
    initialFit: isInteractive ? 'contain' : undefined,
    onKey: handleViewKey,
  })
  useEffect(() => {
    const stage = stageRef.current
    if (!embedded || !isInteractive || !stage || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => fit('contain'))
    observer.observe(stage)
    return () => observer.disconnect()
  }, [embedded, isInteractive, fit])

  useEffect(() => {
    viewControlsRef.current = { zoomBy, fit, real }
  }, [zoomBy, fit, real])

  // Tasti sulla finestra del visore.
  useEffect(() => {
    if (!state) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (embedded && !(e.target instanceof Node && viewerRef.current?.contains(e.target)))) return
      const target = e.target instanceof HTMLElement ? e.target : null
      const editing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable))
      // ⌘C (Ctrl+C su Windows) copia l'immagine aperta; con del testo selezionato copia il testo.
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'c') {
        // Degli interattivi si copia la loro istantanea.
        const src = current?.interactiveUrl ? current.snapshotUrl : imgRef.current?.getAttribute('src') ?? current?.src
        if (editing || window.getSelection()?.toString().trim() || !src) return
        e.preventDefault()
        copyImageToClipboard(src).then(() => setCopied('ok'), () => setCopied('error'))
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (editing) return
      if ((embedded || canSplit) && e.key.toLowerCase() === 'm' && e.shiftKey && !e.repeat) {
        e.preventDefault()
        // ⇧M apre e chiude; il posto si cambia dalla barra della lavagna o dalle impostazioni.
        if (pane) pane.onClose()
        else cycleLayout()
        return
      }
      if (['Escape', 'ArrowLeft', 'ArrowRight', '+', '=', '-', '0', '1'].includes(e.key)) {
        e.preventDefault()
        handleViewKey(e.key)
      }
    }
    window.addEventListener('keydown', onKeyDown, embedded)
    return () => window.removeEventListener('keydown', onKeyDown, embedded)
  }, [state, current, handleViewKey, embedded, canSplit, cycleLayout, pane])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(null), 1400)
    return () => window.clearTimeout(timer)
  }, [copied])

  // Wheel zoom (Ctrl/⌘ + rotella / pizzico) per le immagini.
  useEffect(() => {
    const stage = stageRef.current
    if (!state || isInteractive || !stage) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const factor = clamp(Math.exp(-e.deltaY * 0.01), 0.75, 1.35)
      zoomImage(factor, e.clientX, e.clientY)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [state, isInteractive, zoomImage])

  const onTouchStart = (e: TouchEvent) => {
    if (isInteractive || imgView.scale > 1.001) {
      touchStartX.current = null
      return
    }
    touchStartX.current = e.touches[0].clientX
  }

  const onTouchEnd = (e: TouchEvent) => {
    if (touchStartX.current === null || isInteractive || imgView.scale > 1.001) {
      touchStartX.current = null
      return
    }
    const diff = e.changedTouches[0].clientX - touchStartX.current
    touchStartX.current = null
    const threshold = 50
    if (diff > threshold && state) {
      setIndex(state.index - 1)
    } else if (diff < -threshold && state) {
      setIndex(state.index + 1)
    }
  }

  const onImagePointerDown = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (e.button !== 0 || imgView.scale <= 1.001) return
    e.preventDefault()
    imgDragRef.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: imgView.x,
      origY: imgView.y,
    }
    setImgDragging(true)
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }

  const onImagePointerMove = (e: ReactPointerEvent<HTMLImageElement>) => {
    const drag = imgDragRef.current
    if (!drag || e.pointerId !== drag.id) return
    setImgView((prev) => ({
      ...prev,
      x: drag.origX + (e.clientX - drag.startX),
      y: drag.origY + (e.clientY - drag.startY),
    }))
  }

  const onImagePointerUp = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (!imgDragRef.current || e.pointerId !== imgDragRef.current.id) return
    imgDragRef.current = null
    setImgDragging(false)
  }

  const moveFromMinimap = (clientX: number, clientY: number) => {
    if (!minimapRef.current || !viewState) return
    const rect = minimapRef.current.getBoundingClientRect()
    const cw = Math.max(1, viewState.content.w)
    const ch = Math.max(1, viewState.content.h)
    const fitRatio = Math.min(MINIMAP_W / cw, MINIMAP_H / ch)
    const offsetX = (MINIMAP_W - cw * fitRatio) / 2
    const offsetY = (MINIMAP_H - ch * fitRatio) / 2
    const mx = clientX - rect.left
    const my = clientY - rect.top
    const contentX = (mx - offsetX) / fitRatio
    const contentY = (my - offsetY) / fitRatio
    const maxVx = Math.max(0, cw - viewState.viewport.w)
    const maxVy = Math.max(0, ch - viewState.viewport.h)
    const targetVx = clamp(contentX - viewState.viewport.w / 2, 0, maxVx)
    const targetVy = clamp(contentY - viewState.viewport.h / 2, 0, maxVy)
    setView({ x: -targetVx * viewState.scale, y: -targetVy * viewState.scale })
  }

  if (!state || (!embedded && !current)) return null

  const count = state.images.length
  const docRef = current?.docName
    ? `${current.docName}${current.pageNumber !== undefined ? `, pagina ${current.pageNumber}` : ''}`
    : ''
  const mainCaption = current?.caption || docRef || current?.alt || (embedded ? 'Lavagna' : 'Immagine')
  const subRef = current?.subtitle || (current?.caption && docRef ? docRef : '')
  const fullTitle = subRef ? `${mainCaption} — ${subRef}` : mainCaption
  const graphical = Boolean(current?.src || isInteractive)

  const scale = isInteractive ? (viewState?.scale ?? 1) : imgView.scale
  const percent = Math.round(scale * 100)

  const handleZoomOut = () => (isInteractive ? zoomBy(1 / ZOOM_FACTOR) : zoomImage(1 / ZOOM_FACTOR))
  const handleZoomIn = () => (isInteractive ? zoomBy(ZOOM_FACTOR) : zoomImage(ZOOM_FACTOR))
  const handleFit = () => (isInteractive ? fit('contain') : fitImage())
  const handleReal = () => (isInteractive ? real() : realImage())

  const showMinimap =
    !minimal && isInteractive &&
    Boolean(current?.snapshotUrl) &&
    viewState !== null &&
    (viewState.viewport.w < viewState.content.w - 1 || viewState.viewport.h < viewState.content.h - 1)

  const showStrip = !embedded && count > 1 && !state.images.some((img) => Boolean(img.interactiveUrl))

  // A tutto schermo il visore è sempre scuro; accanto al testo segue il tema.
  const floating = embedded ? 'border-border bg-background/90 text-foreground' : 'border-white/15 bg-neutral-950/85 text-white'
  const barBtnClass = cn(
    'size-8 min-w-8 [&_svg]:size-4',
    !embedded && 'text-white hover:bg-white/15 hover:text-white focus-visible:outline-white',
    embedded && '@max-xs:size-6 @max-xs:min-w-6 @max-xs:[&_svg]:size-3.5',
  )

  let minimapRect = { left: 0, top: 0, width: MINIMAP_W, height: MINIMAP_H }
  if (showMinimap && viewState) {
    const cw = Math.max(1, viewState.content.w)
    const ch = Math.max(1, viewState.content.h)
    const fitRatio = Math.min(MINIMAP_W / cw, MINIMAP_H / ch)
    const offsetX = (MINIMAP_W - cw * fitRatio) / 2
    const offsetY = (MINIMAP_H - ch * fitRatio) / 2
    const vx0 = clamp(viewState.viewport.x, 0, cw)
    const vy0 = clamp(viewState.viewport.y, 0, ch)
    const vx1 = clamp(viewState.viewport.x + viewState.viewport.w, 0, cw)
    const vy1 = clamp(viewState.viewport.y + viewState.viewport.h, 0, ch)
    minimapRect = {
      left: offsetX + vx0 * fitRatio,
      top: offsetY + vy0 * fitRatio,
      width: Math.max(8, (vx1 - vx0) * fitRatio),
      height: Math.max(8, (vy1 - vy0) * fitRatio),
    }
  }

  return (
    <div
      ref={viewerRef}
      className={cn('rt-viewer-dots flex flex-col p-0', embedded ? 'rt-viewer-pane @container group relative h-full min-h-0 overflow-hidden' : 'rt-viewer-overlay')}
      role={embedded ? 'region' : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-label={embedded ? 'Lavagna' : 'Visore immagini'}
      data-study-board={embedded || undefined}
      data-testid={embedded ? 'study-board' : undefined}
      data-minimal={minimal || undefined}
      data-slide-scope={pane?.scope?.current}
      onClick={(e) => {
        if (!embedded && e.target === e.currentTarget) close()
      }}
    >
      {copied && (
        <div
          role="status"
          data-testid="image-copied"
          className="pointer-events-none fixed left-1/2 top-16 z-[70] -translate-x-1/2 rounded-md border bg-card px-2.5 py-1 text-meta text-foreground shadow-panel"
        >
          {copied === 'ok' ? 'Immagine copiata' : 'Copia non riuscita'}
        </div>
      )}
      {/* Barra superiore (Z2) */}
      <header className={cn(
        'flex shrink-0 items-center gap-2',
        minimal ? cn('absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-2 z-20 rounded-lg border p-0.5 backdrop-blur-sm', floating)
          : cn('h-12 w-full border-b px-3 backdrop-blur-sm', embedded ? 'border-border bg-background text-foreground' : 'border-white/10 bg-neutral-950/90 text-white'),
        embedded && !minimal && 'h-10 gap-1 px-2 @max-xs:justify-end @max-xs:px-1',
      )}>
        {!embedded && <IconButton
          ref={backButtonRef}
          label="Torna alla lezione (Esc)"
          icon={ChevronLeft}
          side="bottom"
          className={barBtnClass}
          onClick={close}
        />}
        {!minimal && <div className={cn('cap flex min-w-0 flex-1 flex-col leading-tight', embedded && '@max-xs:hidden')} title={fullTitle}>
          <span className="cap-title truncate text-[13px] font-medium">{mainCaption}</span>
          {subRef && <span className={cn('cap-ref truncate text-[11px]', embedded ? 'text-muted-foreground' : 'text-neutral-400')}>{subRef}</span>}
        </div>}

        <div className="flex shrink-0 items-center gap-0.5">
          {!minimal && graphical && <>
            <IconButton
              label="Riduci (−)"
              icon={Minus}
              side="bottom"
              className={cn(barBtnClass, embedded && '@max-sm:hidden')}
              onClick={handleZoomOut}
            />
            <Tooltip content="Dimensione reale (1)" side="bottom" describe={false}>
              {(trigger) => (
                <button
                  type="button"
                  aria-label={`Dimensione reale (${percent}%)`}
                  className={cn('inline-flex h-8 min-w-[46px] cursor-pointer items-center justify-center rounded-md px-1.5 text-[12px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2', embedded ? 'hover:bg-muted focus-visible:outline-ring @max-sm:hidden' : 'text-white hover:bg-white/15 focus-visible:outline-white')}
                  onClick={handleReal}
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
              className={cn(barBtnClass, embedded && '@max-sm:hidden')}
              onClick={handleZoomIn}
            />
          </>}
          {graphical && <IconButton
            label="Adatta allo schermo (0)"
            icon={Scaling}
            side="bottom"
            className={barBtnClass}
            onClick={handleFit}
          />}
          {!minimal && graphical && <IconButton
            label="Dimensione reale (1)"
            icon={Ruler}
            side="bottom"
            className={cn(barBtnClass, embedded && 'rt-viewer-pane-real-size')}
            onClick={handleReal}
          />}
          {isInteractive && !minimal && (
            <IconButton
              label="Ripristina lo stato iniziale dell'elemento"
              icon={RotateCcw}
              side="bottom"
              className={cn(barBtnClass, embedded && '@max-sm:hidden')}
              onClick={reset}
            />
          )}
          {pane?.scope?.control}
          {!minimal && <span aria-hidden="true" className={cn('mx-1.5 h-5 w-px', embedded ? 'bg-border @max-xs:hidden' : 'bg-white/15')} />}
          {(pane || canSplit) && <IconButton
            data-testid="image-viewer-split"
            label={pane ? (pane.layout === 'vertical' ? 'Lavagna a destra' : 'Lavagna sopra') : 'Apri vista divisa'}
            shortcut={pane ? undefined : 'Shift+M'}
            icon={pane?.layout === 'vertical' ? Columns2 : Rows2}
            side={minimal ? 'top' : 'bottom'}
            className={cn(barBtnClass, embedded && 'bg-muted')}
            onClick={cycleLayout}
          />}
          <IconButton
            label={embedded ? 'Chiudi vista divisa (Esc)' : 'Esci da schermo intero (Esc)'}
            icon={embedded ? X : Minimize2}
            side={minimal ? 'top' : 'bottom'}
            className={barBtnClass}
            onClick={close}
          />
        </div>
      </header>

      {/* Area centrale a tutto schermo */}
      <div
        ref={stageRef}
        className="rt-vmain relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onClick={(e) => {
          if (!embedded && e.target === e.currentTarget) close()
        }}
      >
        {current?.interactiveUrl ? (
          <iframe
            ref={frameRef}
            key={current.interactiveUrl}
            title={current.alt}
            src={current.interactiveUrl}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="h-full w-full border-0 bg-white"
          />
        ) : current?.src ? (
          <img
            ref={imgRef}
            src={shown(current)}
            onError={current.darkSrc ? showLight(current.src) : undefined}
            alt={current.alt}
            draggable={false}
            onPointerDown={onImagePointerDown}
            onPointerMove={onImagePointerMove}
            onPointerUp={onImagePointerUp}
            onPointerCancel={onImagePointerUp}
            style={{
              transform: `translate(${imgView.x}px, ${imgView.y}px) scale(${imgView.scale})`,
              transformOrigin: 'center center',
            }}
            className={cn(
              'rt-viewer-slide select-none rounded-md object-contain shadow-2xl',
              embedded ? 'rt-viewer-pane-slide' : 'max-h-[calc(100vh-8rem)] max-w-[calc(100vw-4rem)]',
              imgView.scale > 1.001 && (imgDragging ? 'cursor-grabbing' : 'cursor-grab'),
            )}
          />
        ) : current?.text ? (
          <div className={cn('max-h-full w-full max-w-prose overflow-y-auto whitespace-pre-wrap px-4 py-8 text-sm', embedded ? 'text-foreground' : 'text-neutral-100')}>
            {current.text}
          </div>
        ) : (
          <p role="status" className={cn('px-3 text-center text-sm', embedded ? 'text-muted-foreground' : 'text-neutral-300')}>
            {current ? 'Anteprima non disponibile.' : pane?.emptyMessage}
          </p>
        )}
        {pane?.notice && <div className="absolute left-1/2 top-2 z-20 w-max max-w-full -translate-x-1/2 px-2">
          {pane.notice}
        </div>}

        {/* Minimappa in basso a sinistra (180×96) */}
        {showMinimap && (
          <div
            ref={minimapRef}
            data-testid="viewer-minimap"
            aria-label="Minimappa della vista"
            className={cn('absolute bottom-3 left-3 z-20 overflow-hidden rounded-md border border-white/20 bg-neutral-950/85 shadow-lg backdrop-blur-sm select-none touch-none cursor-crosshair', embedded && '@max-sm:hidden')}
            style={{ width: MINIMAP_W, height: MINIMAP_H }}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.preventDefault()
              e.stopPropagation()
              minimapDragRef.current = e.pointerId
              e.currentTarget.setPointerCapture?.(e.pointerId)
              moveFromMinimap(e.clientX, e.clientY)
            }}
            onPointerMove={(e) => {
              if (minimapDragRef.current !== e.pointerId) return
              e.preventDefault()
              moveFromMinimap(e.clientX, e.clientY)
            }}
            onPointerUp={(e) => {
              if (minimapDragRef.current === e.pointerId) minimapDragRef.current = null
            }}
            onPointerCancel={(e) => {
              if (minimapDragRef.current === e.pointerId) minimapDragRef.current = null
            }}
          >
            <img
              src={current?.snapshotUrl}
              alt=""
              draggable={false}
              className="h-full w-full object-contain opacity-80 pointer-events-none"
            />
            <div
              data-testid="viewer-minimap-viewport"
              className="pointer-events-none absolute rounded-[2px] border-2 border-blue-500 bg-blue-500/20"
              style={minimapRect}
            />
          </div>
        )}

        {/* Striscia miniature centrale per gallerie immagini di slide */}
        {showStrip && (
          <div className="rt-vstrip absolute bottom-3 left-1/2 z-10 max-w-[calc(100vw-260px)] -translate-x-1/2 rounded-lg bg-neutral-950/70 p-1.5 backdrop-blur-sm">
            {state.images.map((img, idx) => {
              const pageLabel = img.pageNumber !== undefined ? `Pagina ${img.pageNumber}` : `Immagine ${idx + 1}`
              return (
                <button
                  key={idx}
                  type="button"
                  className={idx === state.index ? 'on' : ''}
                  aria-label={pageLabel}
                  onClick={() => setIndex(idx)}
                >
                  {img.src && <img src={shown(img)} alt={img.alt} loading="lazy" onError={img.darkSrc ? showLight(img.src) : undefined} />}
                </button>
              )
            })}
          </div>
        )}

        {/* Navigazione in basso a destra: ‹ n / N › */}
        {(!embedded || count > 1) && <div className={cn('absolute bottom-3 right-3 z-20 flex items-center gap-1 rounded-lg border p-1 shadow-lg backdrop-blur-sm', floating,
          embedded && 'bottom-2 right-2 gap-0 p-0.5', minimal && '@max-xs:bottom-auto @max-xs:top-2')}>
          <IconButton
            label="Precedente"
            icon={ChevronLeft}
            side="top"
            className={barBtnClass}
            disabled={count <= 1}
            onClick={() => setIndex(state.index - 1)}
          />
          <span className="count min-w-[44px] text-center text-[12px] font-medium tabular-nums">
            {state.index + 1} / {count}
          </span>
          <IconButton
            label="Successiva"
            icon={ChevronRight}
            side="top"
            className={barBtnClass}
            disabled={count <= 1}
            onClick={() => setIndex(state.index + 1)}
          />
        </div>}
      </div>
    </div>
  )
}
