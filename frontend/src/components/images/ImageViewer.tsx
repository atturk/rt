import {
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  Scan,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent,
} from 'react'
import { useEnrichmentView } from '@/components/lesson/enrichmentView'
import { IconButton } from '@/components/ui/icon-button'
import { copyImageToClipboard } from '@/lib/copyImage'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { ImageItem } from './imageUtils'

const MIN_SCALE = 0.25
const MAX_SCALE = 4
const ZOOM_FACTOR = 1.25
const MINIMAP_W = 180
const MINIMAP_H = 96

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

type ViewerState = { images: ImageItem[]; index: number }
type ImageView = { scale: number; x: number; y: number }

export function ImageViewer() {
  const [state, setState] = useState<ViewerState | null>(null)
  const [copied, setCopied] = useState<'ok' | 'error' | null>(null)
  const [imgView, setImgView] = useState<ImageView>({ scale: 1, x: 0, y: 0 })
  const [imgDragging, setImgDragging] = useState(false)

  const frameRef = useRef<HTMLIFrameElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const minimapRef = useRef<HTMLDivElement>(null)
  const backButtonRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const touchStartX = useRef<number | null>(null)
  const imgDragRef = useRef<{ id: number; startX: number; startY: number; origX: number; origY: number } | null>(null)
  const minimapDragRef = useRef<number | null>(null)

  const current = state && state.images.length > 0 ? state.images[state.index] : null
  const isInteractive = Boolean(current?.interactiveUrl)

  const close = useCallback(() => {
    setState(null)
  }, [])

  const setIndex = useCallback((nextIndex: number) => {
    setState((prev) => {
      if (!prev || prev.images.length === 0) return null
      const n = prev.images.length
      const idx = ((nextIndex % n) + n) % n
      return { images: prev.images, index: idx }
    })
    setImgView({ scale: 1, x: 0, y: 0 })
  }, [])

  // Gestione apertura da entrambi gli eventi (galleria immagini ed elementi interattivi).
  useEffect(() => {
    const onOpen = (e: Event) => {
      const custom = e as CustomEvent<{ images: ImageItem[]; index?: number }>
      if (custom.detail?.images?.length) {
        if (!previousFocusRef.current) {
          previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        }
        const rawIndex = custom.detail.index ?? 0
        const safeIndex = clamp(rawIndex, 0, custom.detail.images.length - 1)
        setImgView({ scale: 1, x: 0, y: 0 })
        setState({ images: custom.detail.images, index: safeIndex })
      }
    }
    window.addEventListener('rt-image-viewer-open', onOpen)
    window.addEventListener('rt-interactive-viewer-open', onOpen)
    return () => {
      window.removeEventListener('rt-image-viewer-open', onOpen)
      window.removeEventListener('rt-interactive-viewer-open', onOpen)
    }
  }, [])

  // Focus sul pulsante Indietro all'apertura e ritorno del focus alla chiusura.
  const isOpen = state !== null
  useEffect(() => {
    if (isOpen) {
      backButtonRef.current?.focus()
      return
    }
    const prev = previousFocusRef.current
    previousFocusRef.current = null
    if (prev && prev.isConnected) {
      prev.focus()
    }
  }, [isOpen])

  const fitImage = useCallback(() => {
    setImgView({ scale: 1, x: 0, y: 0 })
  }, [])

  const realImage = useCallback(() => {
    const img = imgRef.current
    if (img && img.naturalWidth > 0 && img.offsetWidth > 0) {
      const scale = clamp(img.naturalWidth / img.offsetWidth, MIN_SCALE, MAX_SCALE)
      setImgView({ scale, x: 0, y: 0 })
    } else {
      setImgView({ scale: 1, x: 0, y: 0 })
    }
  }, [])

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
  }, [])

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
    viewControlsRef.current = { zoomBy, fit, real }
  }, [zoomBy, fit, real])

  // Tasti sulla finestra del visore.
  useEffect(() => {
    if (!state) return
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const editing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable))
      // ⌘C (Ctrl+C su Windows) copia l'immagine aperta; con del testo selezionato copia il testo.
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'c') {
        // Degli interattivi si copia la loro istantanea.
        const src = current?.interactiveUrl ? current.snapshotUrl : current?.src
        if (editing || window.getSelection()?.toString().trim() || !src) return
        e.preventDefault()
        copyImageToClipboard(src).then(() => setCopied('ok'), () => setCopied('error'))
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (editing) return
      if (['Escape', 'ArrowLeft', 'ArrowRight', '+', '=', '-', '0', '1'].includes(e.key)) {
        e.preventDefault()
        handleViewKey(e.key)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [state, current, handleViewKey])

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

  if (!state || !current) return null

  const count = state.images.length
  const docRef = current.docName
    ? `${current.docName}${current.pageNumber !== undefined ? `, pagina ${current.pageNumber}` : ''}`
    : ''
  const mainCaption = current.caption || docRef || current.alt || 'Immagine'
  const subRef = current.subtitle || (current.caption && docRef ? docRef : '')
  const fullTitle = subRef ? `${mainCaption} — ${subRef}` : mainCaption

  const scale = isInteractive ? (viewState?.scale ?? 1) : imgView.scale
  const percent = Math.round(scale * 100)

  const handleZoomOut = () => (isInteractive ? zoomBy(1 / ZOOM_FACTOR) : zoomImage(1 / ZOOM_FACTOR))
  const handleZoomIn = () => (isInteractive ? zoomBy(ZOOM_FACTOR) : zoomImage(ZOOM_FACTOR))
  const handleFit = () => (isInteractive ? fit('contain') : fitImage())
  const handleReal = () => (isInteractive ? real() : realImage())

  const showMinimap =
    isInteractive &&
    Boolean(current.snapshotUrl) &&
    viewState !== null &&
    (viewState.viewport.w < viewState.content.w - 1 || viewState.viewport.h < viewState.content.h - 1)

  const showStrip = count > 1 && !state.images.some((img) => Boolean(img.interactiveUrl))

  const barBtnClass =
    'size-8 min-w-8 text-white hover:bg-white/15 hover:text-white focus-visible:outline-white [&_svg]:size-4'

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
      className="rt-viewer-overlay rt-viewer-dots flex flex-col p-0"
      role="dialog"
      aria-modal="true"
      aria-label="Visore immagini"
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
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
      {/* Barra superiore scura (Z2) */}
      <header className="flex h-12 w-full shrink-0 items-center gap-2 border-b border-white/10 bg-neutral-950/90 px-3 text-white backdrop-blur-sm">
        <IconButton
          ref={backButtonRef}
          label="Torna alla lezione (Esc)"
          icon={ChevronLeft}
          side="bottom"
          className={barBtnClass}
          onClick={close}
        />
        <div className="cap flex min-w-0 flex-1 flex-col leading-tight" title={fullTitle}>
          <span className="cap-title truncate text-[13px] font-medium text-white">{mainCaption}</span>
          {subRef && <span className="cap-ref truncate text-[11px] text-neutral-400">{subRef}</span>}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            label="Riduci (−)"
            icon={Minus}
            side="bottom"
            className={barBtnClass}
            onClick={handleZoomOut}
          />
          <Tooltip content="Dimensione reale (1)" side="bottom" describe={false}>
            {(trigger) => (
              <button
                type="button"
                aria-label={`Dimensione reale (${percent}%)`}
                className="inline-flex h-8 min-w-[46px] cursor-pointer items-center justify-center rounded-md px-1.5 text-[12px] font-medium tabular-nums text-white transition-colors hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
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
            className={barBtnClass}
            onClick={handleZoomIn}
          />
          <IconButton
            label="Adatta allo schermo (0)"
            icon={Scan}
            side="bottom"
            className={barBtnClass}
            onClick={handleFit}
          />
          <IconButton
            label="Dimensione reale (1)"
            icon={Maximize}
            side="bottom"
            className={barBtnClass}
            onClick={handleReal}
          />
          {isInteractive && (
            <IconButton
              label="Ripristina lo stato iniziale dell'elemento"
              icon={RotateCcw}
              side="bottom"
              className={barBtnClass}
              onClick={reset}
            />
          )}
          <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-white/15" />
          <IconButton
            label="Esci da schermo intero (Esc)"
            icon={Minimize2}
            side="bottom"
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
          if (e.target === e.currentTarget) close()
        }}
      >
        {isInteractive ? (
          <iframe
            ref={frameRef}
            key={current.interactiveUrl}
            title={current.alt}
            src={current.interactiveUrl}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="h-full w-full border-0 bg-white"
          />
        ) : (
          <img
            ref={imgRef}
            src={current.src}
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
              'rt-viewer-slide max-h-[calc(100vh-8rem)] max-w-[calc(100vw-4rem)] select-none rounded-md object-contain shadow-2xl',
              imgView.scale > 1.001 && (imgDragging ? 'cursor-grabbing' : 'cursor-grab'),
            )}
          />
        )}

        {/* Minimappa in basso a sinistra (180×96) */}
        {showMinimap && (
          <div
            ref={minimapRef}
            data-testid="viewer-minimap"
            aria-label="Minimappa della vista"
            className="absolute bottom-3 left-3 z-20 overflow-hidden rounded-md border border-white/20 bg-neutral-950/85 shadow-lg backdrop-blur-sm select-none touch-none cursor-crosshair"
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
              src={current.snapshotUrl}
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
                  <img src={img.src} alt={img.alt} loading="lazy" />
                </button>
              )
            })}
          </div>
        )}

        {/* Navigazione in basso a destra: ‹ n / N › */}
        <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1 rounded-lg border border-white/15 bg-neutral-950/85 p-1 text-white shadow-lg backdrop-blur-sm">
          <IconButton
            label="Precedente"
            icon={ChevronLeft}
            side="top"
            className={barBtnClass}
            disabled={count <= 1}
            onClick={() => setIndex(state.index - 1)}
          />
          <span className="count min-w-[44px] text-center text-[12px] font-medium tabular-nums text-white/90">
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
        </div>
      </div>
    </div>
  )
}
