import { AppWindow, Columns2, Ellipsis, Eraser, GripVertical, ImagePlus, Maximize2, Minimize2, MousePointer2, Palette, Pen, RotateCcw, Stamp as StampIcon, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref } from 'react'

import { errorMessage } from '@/api/client'
import { stampElements, useSaveStamp, type Stamp } from '@/api/stamps'
import { LazyBoard } from '@/components/board/LazyBoard'
import { openBoardWindow } from '@/components/board/boardWindow'
import type { BoardControls, BoardMedia } from '@/components/board/types'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { anchorOf, keepWhole, putAtLine, sizeSlot, takeOut, type Side } from './textFloat'

const KEY = 'rt-device:lavagna-flottante'
const BAR = 41
const MIN = { w: 290, h: 200 }
const MAX = { w: 640, h: 560 }
/** Distanza dal bordo della finestra e dal testo sotto. */
const EDGE = 8
const BELOW = 12
const BUTTON = 'size-8 min-w-8 [&_svg]:size-[17px]'
const TOOLS = [
  { name: 'selection', label: 'Selezione', icon: MousePointer2 },
  { name: 'freedraw', label: 'Penna', icon: Pen },
  { name: 'eraser', label: 'Gomma', icon: Eraser },
] as const

const MORE = [
  { action: 'style', label: 'Colori e spessore', icon: Palette },
  { action: 'split', label: 'Torna alla vista divisa', icon: Columns2 },
  { action: 'window', label: 'Apri in una finestra', icon: AppWindow },
  { action: 'full', label: 'Schermo intero', icon: Maximize2 },
] as const

type Box = { x: number; y: number; w: number; h: number }
type Saved = { w: number; h: number; side: Side; out: number }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value))

function readSaved(): Saved {
  const fallback: Saved = { w: 370, h: 290, side: 'right', out: 130 }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null
    return saved && [saved.w, saved.h, saved.out].every(Number.isFinite) ? { ...fallback, ...saved } : fallback
  } catch {
    return fallback
  }
}

/** Lato e sporgenza nel margine di un riquadro in `x` rispetto alla colonna. */
function sideOf({ x, w }: Pick<Box, 'x' | 'w'>, column: number): { side: Side; out: number } {
  const side: Side = x + w / 2 >= column / 2 ? 'right' : 'left'
  return { side, out: Math.round(Math.max(0, side === 'right' ? x + w - column : -x)) }
}

/** Cambia il testo sopra lo schermo senza far saltare la riga che si sta leggendo. */
function keepReading(root: HTMLElement, top: number, change: () => void) {
  const line = Array.from(root.querySelectorAll<HTMLElement>('p, h2, h3, li')).find((e) => e.getBoundingClientRect().bottom > top)
  const before = line?.getBoundingClientRect().top
  change()
  if (line && before !== undefined && before < top) window.scrollBy?.(0, line.getBoundingClientRect().top - before)
}

export type FloatingBoardHandle = { recall: () => void }

type Props = {
  ref?: Ref<FloatingBoardHandle>
  lessonId: number
  unitId: string
  /** Testo dell'unità, con le formule pronte. */
  root: HTMLElement
  stamps: Stamp[]
  editing: Stamp | null
  onEdited: () => void
  unitMedia: BoardMedia[]
  lessonMedia: BoardMedia[] | null
  zen: boolean
  onFar: (far: boolean) => void
  onSplit: () => void
  onClose: () => void
  onOpenUnit: (unit: string) => void
  onToast: (message: string) => void
}

/** La lavagna accanto al paragrafo: il testo le gira intorno e una stampa ne lascia un'immagine nel testo. */
export function FloatingBoard({ ref, lessonId, unitId, root, stamps, editing, onEdited, unitMedia, lessonMedia, zen, onFar, onSplit, onClose, onOpenUnit, onToast }: Props) {
  const [theme] = useTheme()
  const frame = useRef<HTMLElement>(null)
  const slot = useRef<HTMLElement>(null)
  const box = useRef<Box>({ x: 0, y: 0, w: 0, h: 0 })
  const dragging = useRef(false)
  const controls = useRef<BoardControls | null>(null)
  const waiting = useRef<((controls: BoardControls) => void)[]>([])
  const [tool, setTool] = useState('selection')
  const [menu, setMenu] = useState(false)
  const [full, setFull] = useState(false)
  const [busy, setBusy] = useState(false)
  const [lost, setLost] = useState<unknown[] | null>(null)
  const save = useSaveStamp(lessonId)
  const notify = useRef({ onFar, onToast, onEdited })
  useEffect(() => { notify.current = { onFar, onToast, onEdited } })

  const onControls = useCallback((next: BoardControls | null) => {
    controls.current = next
    if (next) for (const ready of waiting.current.splice(0)) ready(next)
  }, [])
  const board = useCallback(() => controls.current ? Promise.resolve(controls.current) : new Promise<BoardControls>((ready) => waiting.current.push(ready)), [])

  /** Primo punto visibile sotto le barre fisse. */
  const top = useCallback(() => {
    const study = root.closest<HTMLElement>('[data-testid=study]')
    const header = study?.querySelector('.rt-study-classic-header')
    return zen ? parseFloat(study?.style.paddingTop ?? '') || 0 : Math.max(0, header?.getBoundingClientRect().bottom ?? 0)
  }, [root, zen])
  const draw = useCallback(() => {
    const { x, y, w, h } = box.current
    if (!frame.current) return
    Object.assign(frame.current.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` })
  }, [])
  const columnTop = useCallback(() => frame.current!.parentElement!.getBoundingClientRect().top, [])
  /** La lavagna resta nella finestra, anche quando si stringe. */
  const fit = useCallback(() => {
    const b = box.current
    const text = root.getBoundingClientRect()
    const pane = (root.closest('.rt-study-text') ?? document.documentElement).getBoundingClientRect()
    const low = pane.left - text.left + EDGE, high = pane.right - text.left - EDGE
    b.w = Math.min(b.w, high - low)
    b.x = clamp(b.x, low, high - b.w)
  }, [root])
  /** Il posto nel testo resta dov'è: la lavagna ci si appoggia sopra. */
  const settle = useCallback((smooth = false) => {
    const mark = slot.current
    if (!mark?.isConnected || !frame.current) return
    fit()
    sizeSlot(root, mark, box.current.x, box.current.w, box.current.h + BELOW)
    keepWhole(root)
    box.current.y = mark.getBoundingClientRect().top - columnTop() + 5
    frame.current.toggleAttribute('data-smooth', smooth)
    draw()
    controls.current?.moved()
  }, [root, fit, draw, columnTop])
  /** Cerca il posto nel testo all'altezza in cui sta la lavagna. */
  const anchor = useCallback(() => {
    const mark = slot.current!, pip = frame.current!
    pip.style.pointerEvents = 'none'
    putAtLine(root, mark, columnTop() + box.current.y + 14)
    pip.style.pointerEvents = ''
    sizeSlot(root, mark, box.current.x, box.current.w, box.current.h + BELOW)
  }, [root, columnTop])
  const intoView = useCallback((behavior?: ScrollBehavior) => {
    // La posizione d'arrivo: mentre scivola, quella misurata è ancora la vecchia.
    const from = top(), y = columnTop() + box.current.y, bottom = y + box.current.h
    const by = y < from ? y - from - EDGE : bottom > window.innerHeight - EDGE ? Math.min(bottom - window.innerHeight + EDGE, y - from - EDGE) : 0
    if (by) window.scrollBy?.({ top: by, behavior })
  }, [top, columnTop])
  const recall = useCallback(() => {
    const from = top()
    keepReading(root, from, () => {
      takeOut(slot.current!)
      box.current.y = from + Math.max(EDGE, (window.innerHeight - from - box.current.h) / 2) - columnTop()
      anchor()
    })
    settle()
    // Unità corta o altre stampe sopra: si scorre quanto basta a vederla intera.
    intoView()
  }, [root, top, anchor, settle, columnTop, intoView])
  useImperativeHandle(ref, () => ({ recall }), [recall])
  const remember = () => {
    const { x, w, h } = box.current
    const column = root.clientWidth
    const { side } = sideOf(box.current, column)
    // Negativo: un po' dentro la colonna.
    const out = Math.round(side === 'right' ? x + w - column : -x)
    try { localStorage.setItem(KEY, JSON.stringify({ w, h, side, out } satisfies Saved)) } catch { /* vale solo per ora */ }
  }

  useLayoutEffect(() => {
    const mark = document.createElement('span')
    mark.className = 'rt-board-slot'
    mark.setAttribute('aria-hidden', 'true')
    slot.current = mark
    const saved = readSaved()
    const w = clamp(saved.w, MIN.w, MAX.w)
    box.current = { w, h: clamp(saved.h, MIN.h, MAX.h), y: 0, x: saved.side === 'right' ? root.clientWidth - w + saved.out : -saved.out }
    fit()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (!dragging.current) settle() })
    observer?.observe(root)
    const pane = root.closest('.rt-study-text')
    if (pane) observer?.observe(pane)
    return () => {
      observer?.disconnect()
      if (mark.isConnected) keepReading(root, top(), () => { mark.remove(); keepWhole(root) })
    }
  }, [root]) // oxlint-disable-line react-hooks/exhaustive-deps
  // Aperta: al centro di dove si legge, dopo che lo Studio ha ritrovato il punto del testo.
  const editingId = editing?.id
  useEffect(() => {
    if (editingId) return
    let frameId = requestAnimationFrame(() => { frameId = requestAnimationFrame(() => { if (!slot.current?.isConnected) recall() }) })
    return () => cancelAnimationFrame(frameId)
  }, [root, editingId, recall])

  // «Modifica»: la lavagna prende il posto esatto della stampa e ne mostra i disegni.
  const editingRef = useRef(editing)
  useLayoutEffect(() => { editingRef.current = editing })
  useLayoutEffect(() => {
    const stamp = editingRef.current
    const host = editingId && root.querySelector<HTMLElement>(`[data-stamp="${editingId}"]`)
    if (!stamp || !host) return
    const column = frame.current!.parentElement!.getBoundingClientRect()
    const rect = (host.querySelector('.rt-stamp-frame') ?? host).getBoundingClientRect()
    const b = box.current
    b.w = clamp(rect.width + 2, MIN.w, MAX.w)
    b.h = clamp(rect.height + BAR + 1, MIN.h, MAX.h)
    b.x = stamp.side === 'right' ? rect.right - column.left + 1 - b.w : rect.left - column.left - 1
    keepReading(root, top(), () => {
      if (slot.current!.isConnected) takeOut(slot.current!)
      host.hidden = true
      host.after(slot.current!)
      settle()
    })
    let alive = true
    void (async () => {
      const ready = await board()
      // I disegni servono anche se il computer tarda a mandare la lavagna: intanto si vede il foglio.
      const [elements] = await Promise.all([stampElements(lessonId, stamp.id), ready.loaded])
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      if (alive) setLost(ready.open(elements, stamp.view) ? elements : null)
    })().catch((error: unknown) => { if (alive) notify.current.onToast(errorMessage(error)) })
    return () => { alive = false; host.hidden = false; setLost(null) }
  }, [root, editingId, lessonId, settle, board, top])

  // Dopo una stampa la lavagna scende appena sotto, così la stampa si vede.
  const printed = useRef<string | null>(null)
  useLayoutEffect(() => {
    const host = printed.current && root.querySelector<HTMLElement>(`[data-stamp="${printed.current}"]`)
    if (!host) return
    printed.current = null
    takeOut(slot.current!)
    host.after(slot.current!)
    settle(true)
  }, [root, stamps, editingId, settle])

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !frame.current || full) { notify.current.onFar(false); return }
    // Possono arrivarne più insieme: conta l'ultima.
    const observer = new IntersectionObserver((entries) => notify.current.onFar(entries.at(-1)!.intersectionRatio < 0.2), { threshold: [0, 0.2, 0.4], rootMargin: `-${Math.round(top())}px 0px 0px` })
    observer.observe(frame.current)
    return () => { observer.disconnect(); notify.current.onFar(false) }
  }, [full, top])
  useLayoutEffect(() => { if (!full) settle(); else controls.current?.moved() }, [full, settle])
  // A tutto schermo Esc riduce. Dentro la lavagna Esc è di Excalidraw.
  useEffect(() => {
    if (!full && !menu) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target instanceof Element && event.target.closest('.rt-board'))) return
      event.preventDefault()
      event.stopPropagation()
      if (menu) setMenu(false)
      else setFull(false)
    }
    const outside = (event: globalThis.PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest('[data-board-more]'))) setMenu(false)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', outside, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', outside, true) }
  }, [full, menu])

  const drag = (event: PointerEvent<HTMLElement>, move: (dx: number, dy: number, from: Box) => void) => {
    if (event.button) return
    event.preventDefault()
    const handle = event.currentTarget, from = { ...box.current }, start = { x: event.clientX, y: event.clientY, scroll: window.scrollY }
    let last = { x: start.x, y: start.y }, frameId = 0
    handle.setPointerCapture?.(event.pointerId)
    dragging.current = true
    frame.current?.removeAttribute('data-smooth')
    const step = () => {
      frameId = 0
      move(last.x - start.x, last.y - start.y + window.scrollY - start.scroll, from)
      fit()
      draw()
      anchor()
    }
    const onMove = (e: globalThis.PointerEvent) => { last = { x: e.clientX, y: e.clientY }; frameId ||= requestAnimationFrame(step) }
    const onEnd = () => {
      for (const name of ['pointerup', 'pointercancel'] as const) handle.removeEventListener(name, onEnd)
      handle.removeEventListener('pointermove', onMove)
      if (frameId) { cancelAnimationFrame(frameId); step() }
      dragging.current = false
      const dropped = box.current.y
      settle(true)
      // Spinta giù da una stampa che occupava il posto: la si segue, invece di perderla di vista.
      if (box.current.y - dropped > 60) intoView('smooth')
      remember()
    }
    handle.addEventListener('pointermove', onMove)
    for (const name of ['pointerup', 'pointercancel'] as const) handle.addEventListener(name, onEnd)
  }
  const moveTo = (dx: number, dy: number, from: Box) => { box.current.x = from.x + dx; box.current.y = Math.max(0, from.y + dy) }
  const resizeTo = (side: Side) => (dx: number, dy: number, from: Box) => {
    const w = clamp(from.w + (side === 'left' ? -dx : dx), MIN.w, MAX.w)
    if (side === 'left') box.current.x = from.x + from.w - w
    box.current.w = w
    box.current.h = clamp(from.h + dy, MIN.h, MAX.h)
  }
  const onGripKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -28], ArrowDown: [0, 28] }[event.key]
    if (!step) return
    event.preventDefault()
    event.stopPropagation()
    moveTo(step[0], step[1], { ...box.current })
    fit()
    if (step[1]) anchor()
    settle()
    remember()
  }

  const stamp = async () => {
    const ready = controls.current
    if (!ready || busy) return
    setBusy(true)
    try {
      const { light, dark, view, width, height, elements } = await ready.snapshot()
      const data = { unit_id: unitId, ...anchorOf(root, slot.current!), ...sideOf(box.current, root.clientWidth), view, width: Math.round(width), height: Math.round(height), elements }
      const saved = await save.mutateAsync({ id: editing?.id, files: { data, light, dark } })
      printed.current = saved.id
      if (editing) onEdited()
    } catch (error) {
      onToast(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  const choose = (action: (typeof MORE)[number]['action']) => {
    setMenu(false)
    if (action === 'style') controls.current?.style()
    else if (action === 'full') setFull(true)
    else if (action === 'split') { if (editing) onEdited(); onSplit() }
    else { openBoardWindow(lessonId); onClose() }
  }

  return (
    <section ref={frame} aria-label="Lavagna" data-testid="floating-board" data-editing={editingId} data-full={full || undefined} data-lost={lost ? '' : undefined} className="rt-floating-board">
      <header className="rt-floating-bar">
        {full ? <>
          <span className="flex-1 px-2 text-[13px] font-medium">Lavagna</span>
          <IconButton label="Riduci" icon={Minimize2} className={BUTTON} data-testid="board-full" onClick={() => setFull(false)} />
        </> : <>
          {TOOLS.map(({ name, label, icon }) => <IconButton key={name} label={label} icon={icon} side="top" active={tool === name} aria-pressed={tool === name} className={BUTTON}
            data-testid={`float-${name}`} onClick={() => controls.current?.tool(tool === name ? 'selection' : name)} />)}
          <IconButton label="Immagine" icon={ImagePlus} side="top" className={BUTTON} data-testid="float-image" onClick={() => controls.current?.image()} />
          <IconButton label="Annulla" icon={Undo2} side="top" className={BUTTON} data-testid="float-undo" onClick={() => controls.current?.undo()} />
          <Tooltip content="Trascina la lavagna" side="top" describe={false}>{(tip) => <button type="button" {...tip} aria-label="Sposta la lavagna" aria-description="Anche con le frecce" className="rt-floating-grip" data-testid="float-grip"
            onPointerDown={(event) => drag(event, moveTo)} onKeyDown={(event) => { tip.onKeyDown(event); onGripKey(event) }}><GripVertical className="size-4 rotate-90" aria-hidden /></button>}</Tooltip>
          <IconButton label={editing ? 'Aggiorna la stampa' : 'Stampa nel testo'} icon={StampIcon} side="top" variant="solid" className={BUTTON} data-testid="float-stamp"
            aria-busy={busy} disabled={busy} onClick={() => void stamp()} />
          <span data-board-more="" className="relative flex">
            <IconButton label="Altro" icon={Ellipsis} side="top" className={BUTTON} aria-haspopup="menu" aria-expanded={menu} data-testid="float-more" onClick={() => setMenu(!menu)} />
            {menu && <span role="menu" aria-label="Altro" className="rt-floating-menu">
              {MORE.map(({ label, icon: Icon, action }) => <button key={action} type="button" role="menuitem" onClick={() => choose(action)}><Icon aria-hidden />{label}</button>)}
            </span>}
          </span>
          <IconButton label={editing ? 'Chiudi senza aggiornare' : 'Chiudi'} icon={X} side="top" className={BUTTON} data-testid="float-close" onClick={onClose} />
        </>}
      </header>
      <div className="min-h-0 flex-1">
        <LazyBoard lessonId={lessonId} theme={theme} mode={full ? 'pane' : 'float'} unitMedia={unitMedia} lessonMedia={lessonMedia}
          onControls={onControls} onTool={setTool} onOpenUnit={(unit) => { setFull(false); onOpenUnit(unit) }} />
      </div>
      {lost && editing && !full && <button type="button" className="rt-floating-back" data-testid="float-put-back"
        onClick={() => { controls.current?.putBack(lost, editing.view); setLost(null) }}><RotateCcw className="size-4" aria-hidden />Rimetti i disegni della stampa</button>}
      {!full && (['left', 'right'] as const).map((side) => <span key={side} aria-hidden="true" data-testid={`float-resize-${side}`} className={cn('rt-floating-corner', side)}
        onPointerDown={(event) => drag(event, resizeTo(side))} />)}
    </section>
  )
}
