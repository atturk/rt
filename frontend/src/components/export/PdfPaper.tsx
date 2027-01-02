import { AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowUp, MoveHorizontal, Trash2, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

import { pagePixels, previewPageUrl, type PdfPreview } from '@/api/pdfPreview'
import { IconButton } from '@/components/ui/icon-button'
import { PDF_MARGIN_MAX, PDF_MARGIN_MIN, type PdfImagePlace, type PdfImages, type PdfOptions } from '@/lib/pdfOptions'
import { clampWidth, currentPlace, dropAt, pointsOf, stepBlock, textBox, type Drop } from '@/lib/pdfPlacement'
import { cn } from '@/lib/utils'

type Margin = 'margin_top' | 'margin_right' | 'margin_bottom' | 'margin_left'
const MARGINS: readonly Margin[] = ['margin_top', 'margin_right', 'margin_bottom', 'margin_left']
/** Sotto questi pixel è un clic, non un trascinamento. */
const DRAG_MIN = 4
const EDGE = 70
/** Metà della barra dell'immagine, per tenerla sul foglio. */
const TOOLBAR_HALF = 175

/** Segue il puntatore fino al rilascio; `done(false)` se il gesto viene interrotto. */
function track(event: ReactPointerEvent, move: (e: PointerEvent) => void, done: (ok: boolean) => void) {
  event.preventDefault()
  event.stopPropagation()
  const onMove = (e: PointerEvent) => move(e)
  const end = (ok: boolean) => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', key, true)
    done(ok)
  }
  const up = () => end(true)
  const cancel = () => end(false)
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    end(false)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('keydown', key, true)
}

/** I fogli del PDF, con margini e immagini che si spostano trascinandoli. */
export function PdfPaper({ lessonId, preview, options, images, width, scroller, onOptions, onImages, onExpired }: {
  lessonId: number
  preview: PdfPreview
  options: PdfOptions
  images: PdfImages
  /** Larghezza del foglio sullo schermo. */
  width: number
  scroller: RefObject<HTMLElement | null>
  onOptions: (change: Partial<PdfOptions>) => void
  onImages: (images: PdfImages) => void
  onExpired: () => void
}) {
  const pages = useRef<(HTMLDivElement | null)[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ key: string; x: number; y: number; drop: Drop } | null>(null)
  const [resize, setResize] = useState<{ key: string; width: number } | null>(null)
  const scale = width / (preview.pages[0]?.width ?? 595)
  const png = pagePixels(width)

  useEffect(() => {
    if (!selected) return
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelected(null) }
    const outside = (event: PointerEvent) => { if (!(event.target as Element).closest('[data-pdf-selected]')) setSelected(null) }
    window.addEventListener('keydown', key)
    window.addEventListener('pointerdown', outside)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('pointerdown', outside)
    }
  }, [selected])

  // Spostata con i comandi, l'immagine può finire fuori vista.
  useEffect(() => {
    document.querySelector('[data-pdf-selected]')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [preview.id])

  const place = (key: string, change: Partial<PdfImagePlace>) =>
    onImages({ ...images, [key]: { ...currentPlace(preview, options, key, images[key]), ...change } })
  const restore = (key: string) => {
    const next = { ...images }
    delete next[key]
    onImages(next)
  }

  /** Pagina sotto il puntatore (o la più vicina) e punto in cui si trova. */
  const pointAt = (clientX: number, clientY: number) => {
    let best = { page: 1, x: 0, y: 0, distance: Infinity }
    pages.current.slice(0, preview.pages.length).forEach((el, i) => {
      if (!el) return
      const r = el.getBoundingClientRect()
      const distance = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0
      if (distance < best.distance) best = { page: i + 1, x: (clientX - r.left) / scale, y: (clientY - r.top) / scale, distance }
    })
    return best
  }

  const startDrag = (event: ReactPointerEvent, key: string) => {
    if (event.button !== 0) return
    // Col dito il primo tocco seleziona, così si può scorrere anche partendo da un'immagine.
    if (event.pointerType === 'touch' && selected !== key) return
    const start = { x: event.clientX, y: event.clientY, top: scroller.current?.scrollTop ?? 0 }
    let last = { x: start.x, y: start.y }
    let drop: Drop | null = null
    let frame = 0
    const update = () => {
      const at = pointAt(last.x, last.y)
      drop = dropAt(preview, options, at.page, at.x, at.y)
      setDrag({ key, x: last.x - start.x, y: last.y - start.y + (scroller.current?.scrollTop ?? 0) - start.top, drop })
    }
    const autoscroll = () => {
      const el = scroller.current
      if (el) {
        const r = el.getBoundingClientRect()
        const speed = last.y < r.top + EDGE ? last.y - r.top - EDGE : last.y > r.bottom - EDGE ? last.y - r.bottom + EDGE : 0
        if (speed) {
          el.scrollTop += speed / 5
          update()
        }
      }
      frame = requestAnimationFrame(autoscroll)
    }
    track(event, (e) => {
      last = { x: e.clientX, y: e.clientY }
      if (!drop && Math.hypot(last.x - start.x, last.y - start.y) < DRAG_MIN) return
      if (!frame) frame = requestAnimationFrame(autoscroll)
      update()
    }, (ok) => {
      cancelAnimationFrame(frame)
      setDrag(null)
      if (ok && drop) place(key, { side: drop.side, before: drop.before })
      setSelected(key)
    })
  }

  const startResize = (event: ReactPointerEvent, key: string, page: number, side: PdfImagePlace['side']) => {
    const box = textBox(preview.pages[page - 1], options)
    const from = currentPlace(preview, options, key, images[key]).width
    const x = event.clientX
    // Al centro cresce da tutti e due i lati; a destra la maniglia è sul lato sinistro.
    const factor = side === 'center' ? 2 : side === 'right' ? -1 : 1
    let next = from
    track(event, (e) => {
      next = clampWidth(from + ((e.clientX - x) / scale) * factor / (box.right - box.left) * 100)
      setResize({ key, width: next })
    }, (ok) => {
      setResize(null)
      if (ok && next !== from) place(key, { width: next })
    })
  }

  const startMargin = (event: ReactPointerEvent, margin: Margin) => {
    if (event.button !== 0) return
    const vertical = margin === 'margin_top' || margin === 'margin_bottom'
    const sign = margin === 'margin_top' || margin === 'margin_left' ? 1 : -1
    const from = options[margin]
    const at = vertical ? event.clientY : event.clientX
    track(event, (e) => {
      const moved = ((vertical ? e.clientY : e.clientX) - at) * sign / scale / pointsOf(1)
      onOptions({ [margin]: Math.round(Math.min(PDF_MARGIN_MAX, Math.max(PDF_MARGIN_MIN, from + moved))) })
    }, (ok) => { if (!ok) onOptions({ [margin]: from }) })
  }

  return (
    <div className="mx-auto flex flex-col gap-6" style={{ width }}>
      {preview.pages.map((page, i) => {
        const number = i + 1
        const box = textBox(page, options)
        const line = { margin_top: box.top, margin_bottom: box.bottom, margin_left: box.left, margin_right: box.right }
        return (
          <div key={number} ref={(el) => { pages.current[i] = el }} data-testid="pdf-page" data-page={number}
            className={cn('group/page relative shrink-0 bg-white shadow-panel', drag && 'cursor-grabbing select-none')}
            style={{ width, height: page.height * scale }}>
            <img src={previewPageUrl(lessonId, preview.id, number, png)} alt={`Pagina ${number} di ${preview.pages.length}`} draggable={false}
              loading={number > 2 ? 'lazy' : undefined} onError={onExpired} className="pointer-events-none size-full select-none" />

            {MARGINS.map((margin) => {
              const vertical = margin === 'margin_top' || margin === 'margin_bottom'
              return (
                <div key={margin} data-testid={`pdf-${margin}`} onPointerDown={(e) => startMargin(e, margin)} aria-hidden
                  className={cn('group/margin absolute touch-none opacity-0 transition-opacity group-hover/page:opacity-100 max-md:hidden',
                    vertical ? 'inset-x-0 h-3 -translate-y-1/2 cursor-row-resize' : 'inset-y-0 w-3 -translate-x-1/2 cursor-col-resize')}
                  style={vertical ? { top: line[margin] * scale } : { left: line[margin] * scale }}>
                  <div className={cn('absolute border-dashed border-sky-500/60 group-hover/margin:border-sky-600',
                    vertical ? 'inset-x-0 top-1/2 border-t' : 'inset-y-0 left-1/2 border-l')} />
                </div>
              )
            })}

            {preview.images.map((image) => {
              const rect = image.rect
              if (!rect || rect.page !== number) return null
              const current = images[image.key]
              const side = current?.side ?? 'center'
              const active = selected === image.key
              const dragging = drag?.key === image.key
              const factor = resize?.key === image.key ? resize.width / currentPlace(preview, options, image.key, current).width : 1
              const w = rect.width * scale * factor
              const left = side === 'left' ? rect.x * scale : side === 'right' ? (rect.x + rect.width) * scale - w : rect.x * scale + (rect.width * scale - w) / 2
              return (
                <div key={image.key} className={cn('absolute', active && 'z-10', dragging && 'pointer-events-none z-20')} data-pdf-selected={active || undefined}
                  style={{ left, top: rect.y * scale, width: w, height: rect.height * scale * factor, transform: dragging ? `translate(${drag.x}px, ${drag.y}px)` : undefined }}>
                  <button type="button" aria-label={`Immagine: ${image.label}`} aria-pressed={active}
                    onPointerDown={(e) => startDrag(e, image.key)} onClick={() => setSelected(image.key)} onFocus={(e) => { if (e.target.matches(':focus-visible')) setSelected(image.key) }}
                    className={cn('absolute inset-0 cursor-grab rounded-sm outline-offset-2 hover:outline-2 hover:outline-sky-500/60 focus-visible:outline-2 focus-visible:outline-sky-600',
                      active && 'touch-none outline-2 outline-sky-600', dragging && 'bg-sky-500/20', resize?.key === image.key && 'bg-sky-500/15')} />
                  {active && !drag && <>
                    <div onPointerDown={(e) => startResize(e, image.key, number, side)} aria-hidden data-testid="pdf-image-resize"
                      className={cn('absolute -bottom-2 size-4 touch-none rounded-full border-2 border-white bg-sky-600 shadow', side === 'right' ? '-left-2 cursor-nesw-resize' : '-right-2 cursor-nwse-resize')} />
                    <ImageToolbar below={rect.y * scale < 60} shift={Math.min(Math.max(left + w / 2, TOOLBAR_HALF), Math.max(TOOLBAR_HALF, width - TOOLBAR_HALF)) - left} side={side} moved={!!current} full={current?.width === 100}
                      width={resize?.width ?? currentPlace(preview, options, image.key, current).width}
                      up={stepBlock(preview, image.key, current, -1)} down={stepBlock(preview, image.key, current, 1)}
                      onPlace={(change) => place(image.key, change)} onRestore={() => restore(image.key)} />
                  </>}
                </div>
              )
            })}

            {drag?.drop.line?.page === number && (() => {
              const column = (box.right - box.left) * scale
              const mark = drag.drop.side === 'center' ? { left: box.left * scale, width: column }
                : { left: box.left * scale + (drag.drop.side === 'right' ? column * 2 / 3 : 0), width: column / 3 }
              return <div data-testid="pdf-drop" data-side={drag.drop.side} className="pointer-events-none absolute z-30 h-1 -translate-y-1/2 rounded-full bg-sky-600"
                style={{ top: drag.drop.line.y * scale, ...mark }} />
            })()}
          </div>
        )
      })}
    </div>
  )
}

function ImageToolbar({ below, shift, side, moved, full, width, up, down, onPlace, onRestore }: {
  /** Centro della barra dal bordo sinistro dell'immagine: così resta sul foglio. */
  below: boolean; shift: number; side: PdfImagePlace['side']; moved: boolean; full: boolean; width: number
  up: PdfImagePlace['before'] | null; down: PdfImagePlace['before'] | null
  onPlace: (change: Partial<PdfImagePlace>) => void; onRestore: () => void
}) {
  return (
    <div role="toolbar" aria-label="Immagine selezionata" data-testid="pdf-image-toolbar"
      style={{ '--toolbar-x': `${shift}px` } as CSSProperties}
      className={cn('z-30 flex items-center gap-0.5 rounded-lg border bg-card p-1 shadow-panel md:absolute md:left-(--toolbar-x) md:w-max md:-translate-x-1/2',
        'max-md:fixed max-md:inset-x-2 max-md:bottom-[calc(68px+var(--rt-bottom-dock,0px)+env(safe-area-inset-bottom))] max-md:justify-center max-md:[&_button]:w-[38px] max-md:[&_button]:min-w-0', below ? 'md:top-full md:mt-3' : 'md:bottom-full md:mb-3')}>
      <IconButton label="A sinistra, con il testo accanto" icon={AlignLeft} side="top" active={moved && side === 'left'} aria-pressed={moved && side === 'left'} onClick={() => onPlace({ side: 'left' })} />
      <IconButton label="Al centro" icon={AlignCenter} side="top" active={moved && side === 'center'} aria-pressed={moved && side === 'center'} onClick={() => onPlace({ side: 'center' })} />
      <IconButton label="A destra, con il testo accanto" icon={AlignRight} side="top" active={moved && side === 'right'} aria-pressed={moved && side === 'right'} onClick={() => onPlace({ side: 'right' })} />
      <IconButton label="A tutta larghezza" icon={MoveHorizontal} side="top" active={full} aria-pressed={full} onClick={() => onPlace({ side: 'center', width: 100 })} />
      <span className="w-10 text-center text-meta max-md:hidden tabular-nums text-muted-foreground" aria-label="Larghezza">{width}%</span>
      <IconButton label="Sposta più su" icon={ArrowUp} side="top" unavailable={up ? null : 'è già in cima'} onClick={() => { if (up) onPlace({ before: up }) }} />
      <IconButton label="Sposta più giù" icon={ArrowDown} side="top" unavailable={down ? null : 'è già in fondo'} onClick={() => { if (down) onPlace({ before: down }) }} />
      {moved && <IconButton label="Rimetti al suo posto" icon={Undo2} side="top" onClick={onRestore} />}
      <IconButton label="Togli dal PDF" icon={Trash2} side="top" onClick={() => onPlace({ off: true })} />
    </div>
  )
}
