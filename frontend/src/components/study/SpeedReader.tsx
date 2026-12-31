import { Pause, Play, Rewind, RotateCcw, SkipBack, SkipForward, X, type LucideIcon } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'

import { isMacKeyboard } from '@/components/lesson/markdownShortcuts'
import { useIsPhone } from '@/lib/phone'
import { PAUSE_SHARP_ALL, useRsvpPrefs, type RsvpPreference } from '@/lib/studyPrefs'
import { IrlenWarningModal } from './IrlenWarningModal'
import { Checkbox } from '@/components/settings/common'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { SlideToggle } from '@/components/ui/slide-toggle'
import { cn } from '@/lib/utils'
import { createSound } from './rsvpSound'
import {
  MAX_WPM, MIN_WPM, adaptWord, type DisplayWord, findWordIndexAt, fitFormula, type FitFormulaResult, focusIndex, graveWord, formatRemaining, isFullStop, nextSentence, previousSentence, readUnitWords,
  remainingSeconds, wallLines, wordDelay, type Word,
} from './rsvp'

const RING = 2 * Math.PI * 50
const NOISE_KINDS = [['bianco', 'Bianco'], ['rosa', 'Rosa'], ['marrone', 'Marrone']] as const
const TINTS = [['pesca', 'Pesca'], ['menta', 'Menta'], ['pergamena', 'Pergamena']] as const
const ORPS = [['prima', 'Prima'], ['bilanciata', 'Bilanciata'], ['dopo', 'Dopo']] as const
const STEPS = [1, 3, 5, 10]
/** Ultimo passo dello slider delle righe in pausa: «fino al bordo» (pauseLines 0). */
const PAUSE_LINES_EDGE = 11

/** Un pezzo del muro di testo: una parola (con il suo indice nell'unità) o il segno di un a capo. */
type WallItem = { word: Word; index: number } | { pilcrow: true }

function wallItems(words: Word[], from: number, to: number, focusPara: number | undefined, side: 'before' | 'after' | 'all'): WallItem[] {
  const items: WallItem[] = []
  to = Math.min(to, words.length)
  for (let i = from; i < to; i++) {
    const prevPara = i === from ? (side === 'after' ? focusPara : undefined) : words[i - 1].para
    if (prevPara !== undefined && words[i].para !== prevPara) items.push({ pilcrow: true })
    items.push({ word: words[i], index: i })
  }
  if (side === 'before' && to > from && focusPara !== undefined && words[to - 1].para !== focusPara) items.push({ pilcrow: true })
  return items
}

function WallPiece({ item, highlights, focus, onPick }: { item: WallItem; highlights: boolean; focus?: boolean; onPick?: (index: number) => void }) {
  if ('pilcrow' in item) return <span aria-hidden className="rt-rsvp-pilcrow">¶</span>
  const { word, index } = item
  return (
    <span
      data-index={index}
      onClick={onPick ? () => onPick(index) : undefined}
      className={cn(word.hl !== undefined && highlights && cn('rt-rsvp-hl', `rt-rsvp-hl-${word.hl}`), focus && 'rt-rsvp-wall-focus', onPick && 'cursor-pointer')}
    >{word.math ? <span className="rt-rsvp-math-context" dangerouslySetInnerHTML={{ __html: word.math.html }} /> : word.text}</span>
  )
}

/** Misura le parole fuori schermo e le divide in righe piene, tutte della stessa larghezza. */
function useWall(items: WallItem[], forward: boolean, maxLines: (box: { height: number; line: number }) => number, highlights: boolean, deps: unknown[]) {
  const box = useRef<HTMLDivElement>(null)
  const measurer = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<{ items: WallItem[]; lines: number[][]; space: number; complete: boolean; line: number } | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const read = () => setSize((old) => (old.width === el.clientWidth && old.height === el.clientHeight ? old : { width: el.clientWidth, height: el.clientHeight }))
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const m = measurer.current
    if (!m || !size.width) { setLayout(null); return }
    const spans = Array.from(m.children).slice(1) as HTMLElement[]
    const space = (m.children[0] as HTMLElement).getBoundingClientRect().width || 4
    const widths = spans.map((el) => el.getBoundingClientRect().width)
    const line = parseFloat(getComputedStyle(m).lineHeight) || 28
    const max = Math.max(0, maxLines({ height: size.height, line }))
    const lines = wallLines(widths, space, size.width, forward, max)
    setLayout({ items, lines, space, line, complete: lines.reduce((n, l) => n + l.length, 0) >= items.length })
  }, [items, size, forward, ...deps]) // oxlint-disable-line react-hooks/exhaustive-deps
  // Fuori dal contenitore delle righe (stesso corpo del testo): chi legge le righe non vede le copie.
  const measure = items.length ? (
    <div ref={measurer} aria-hidden className="rt-rsvp-lines rt-rsvp-wall-measure">
      <span>{'\u00a0'}</span>
      {items.map((item, i) => <WallPiece key={i} item={item} highlights={highlights} />)}
    </div>
  ) : null
  // Righe calcolate per un altro testo (la parola è appena cambiata): non valgono più.
  return { box, measure, layout: layout?.items === items ? layout : null }
}

function WallLine({ indices, items, full, align, space, highlights, focusIndex, onPick, hideBefore, hideAfter }: {
  indices: number[]; items: WallItem[]; full: boolean; align: 'start' | 'end'; space: number; highlights: boolean; focusIndex?: number; onPick?: (index: number) => void
  /** Muro durante la lettura: la riga della parola si spezza lì, le parole restano al loro posto. */
  hideBefore?: number; hideAfter?: number
}) {
  const justify = full && indices.length > 1 ? 'space-between' : align === 'end' ? 'flex-end' : 'flex-start'
  return (
    <div className="rt-rsvp-wall-line" style={{ justifyContent: justify, columnGap: space }}>
      {indices.map((i, pos) => {
        const item = items[i]
        const hidden = (hideBefore !== undefined && pos <= hideBefore) || (hideAfter !== undefined && pos >= hideAfter)
        const piece = <WallPiece key={i} item={item} highlights={highlights} onPick={hidden ? undefined : onPick} focus={'index' in item && item.index === focusIndex} />
        return hidden ? <span key={i} className="rt-rsvp-wall-hidden" aria-hidden>{piece}</span> : piece
      })}
    </div>
  )
}
const MemoWallLine = memo(WallLine)

/** Riga e posto nella riga di ogni parola dell'unità. */
function wordPlaces(items: WallItem[], lines: number[][]): Map<number, [number, number]> {
  const places = new Map<number, [number, number]>()
  lines.forEach((indices, l) => indices.forEach((i, pos) => { const item = items[i]; if ('index' in item) places.set(item.index, [l, pos]) }))
  return places
}

/**
 * Muro acceso (lettura e pausa): tutta l'unità impaginata una volta, con righe fisse. Sopra la parola le righe
 * già lette e la riga corrente fino alla parola; sotto il resto della riga e le prossime. A ogni parola se ne sposta
 * una sola da sotto a sopra; cambiando riga il muro scorre di una riga. Così niente sfarfalla.
 */
function LiveWall({ words, index, prefs, playing, onPick, children }: {
  words: Word[]; index: number; prefs: RsvpPreference; playing: boolean; onPick: (index: number) => void; children: ReactNode
}) {
  const items = useMemo(() => wallItems(words, 0, words.length, undefined, 'all'), [words])
  const { box, measure, layout } = useWall(items, true, () => Infinity, prefs.highlights, [prefs.pauseMargin])
  const places = useMemo(() => (layout ? wordPlaces(items, layout.lines) : null), [items, layout])
  const [line, pos] = places?.get(index) ?? [0, -1]
  const edge = prefs.pauseLines === 0
  const visible = edge ? 60 : prefs.pauseLines + 1
  const before = useRef<HTMLDivElement>(null)
  const after = useRef<HTMLDivElement>(null)
  const lastLine = useRef(line)
  useLayoutEffect(() => {
    const step = line - lastLine.current
    lastLine.current = line
    if (!layout || !playing || (step !== 1 && step !== -1) || matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const frames = [{ transform: `translateY(${step * layout.line}px)` }, { transform: 'none' }]
    for (const el of [before.current, after.current]) el?.animate?.(frames, { duration: 160, easing: 'ease-out' })
  }, [line, layout, playing])
  const style = {
    '--rsvp-lines': prefs.pauseLines || 4, '--rsvp-sharp': Math.min(prefs.pauseSharp, PAUSE_SHARP_ALL),
    ...(prefs.pauseMargin ? { width: `${100 - 2 * prefs.pauseMargin}%` } : {}),
    opacity: playing ? prefs.liveWall / 100 : 1,
  } as CSSProperties
  const sharp = prefs.pauseSharp >= PAUSE_SHARP_ALL ? 'all' : undefined
  const lines = layout?.lines ?? []
  const last = lines.length - 1
  const lineProps = (l: number) => ({ indices: lines[l], items, space: layout!.space, highlights: prefs.highlights, onPick: playing ? undefined : onPick, full: l < last, align: 'start' as const })
  const top = layout ? Array.from({ length: Math.min(visible, line) }, (_, k) => line - Math.min(visible, line) + k) : []
  const bottom = layout ? Array.from({ length: Math.max(0, Math.min(visible, last - line)) }, (_, k) => line + 1 + k) : []
  return (<>
    {measure}
    <div ref={box} data-testid="speed-reader-before" data-side="before" data-live={playing || undefined} className="rt-rsvp-lines rt-rsvp-live" data-edge={edge || undefined} data-sharp={sharp} style={style}>
      <div ref={before} className="rt-rsvp-live-track">
        {top.map((l) => <MemoWallLine key={l} {...lineProps(l)} />)}
        {layout && pos >= 0 && <WallLine {...lineProps(line)} hideAfter={pos} />}
      </div>
    </div>
    {children}
    <div data-testid="speed-reader-after" data-side="after" data-live={playing || undefined} className="rt-rsvp-lines rt-rsvp-live" data-edge={edge || undefined} data-sharp={sharp} style={style}>
      <div ref={after} className="rt-rsvp-live-track">
        {layout && pos >= 0 && <WallLine {...lineProps(line)} hideBefore={pos} />}
        {bottom.map((l) => <MemoWallLine key={l} {...lineProps(l)} />)}
      </div>
    </div>
  </>)
}

/**
 * In pausa: un muro di testo sopra e sotto la parola, righe piene e tutte della stessa larghezza
 * (gli a capo diventano ¶). Sopra le righe si riempiono all'indietro dalla parola prima, così la riga
 * vicina alla parola è sempre piena; si vede lo stesso numero di righe sopra e sotto, che sfumano ai bordi.
 */
function PauseLines({ side, words, index, prefs, onPick }: { side: 'before' | 'after'; words: Word[]; index: number; prefs: RsvpPreference; onPick: (index: number) => void }) {
  const edge = prefs.pauseLines === 0
  const span = edge ? 320 : 30 * prefs.pauseLines
  const focusPara = words[index]?.para
  const items = useMemo(() => side === 'before'
    ? wallItems(words, Math.max(0, index - span), index, focusPara, 'before')
    : wallItems(words, index + 1, Math.min(words.length, index + 1 + span), focusPara, 'after'), [words, index, span, side, focusPara])
  const { box, measure, layout } = useWall(items, side === 'after', ({ height, line }) => (edge ? Math.floor(height / line) : prefs.pauseLines), prefs.highlights, [prefs.pauseLines, prefs.pauseMargin])
  const lines = layout ? (side === 'before' ? [...layout.lines].reverse() : layout.lines) : []
  const farthest = side === 'before' ? 0 : lines.length - 1
  return (<>
    {measure}
    <div ref={box} data-testid={`speed-reader-${side}`} data-side={side} className="rt-rsvp-lines"
      data-edge={edge || undefined} data-sharp={prefs.pauseSharp >= PAUSE_SHARP_ALL ? 'all' : undefined}
      style={{ '--rsvp-lines': prefs.pauseLines || 4, '--rsvp-sharp': Math.min(prefs.pauseSharp, PAUSE_SHARP_ALL), ...(prefs.pauseMargin ? { width: `${100 - 2 * prefs.pauseMargin}%` } : {}) } as CSSProperties}>
      {layout ? lines.map((indices, l) => (
        <WallLine key={l} indices={indices} items={items} space={layout.space} highlights={prefs.highlights} onPick={onPick}
          full={!(l === farthest && layout.complete)} align={side === 'before' ? 'end' : 'start'} />
      )) : items.length > 0 && <div>{items.map((item, i) => <span key={i}><WallPiece item={item} highlights={prefs.highlights} />{' '}</span>)}</div>}
    </div>
  </>)
}

/** Pausa da scorrere: tutto il testo dell'unità a muro, con la parola ferma segnata; un clic su una parola riparte da lì. */
function PauseBrowse({ words, index, prefs, onPick }: { words: Word[]; index: number; prefs: RsvpPreference; onPick: (index: number) => void }) {
  const items = useMemo(() => wallItems(words, 0, words.length, undefined, 'all'), [words])
  const { box, measure, layout } = useWall(items, true, () => Infinity, prefs.highlights, [prefs.pauseMargin])
  const scroller = useRef<HTMLDivElement>(null)
  const centered = useRef(false)
  // Mezza altezza di spazio sopra e sotto: anche la prima e l'ultima riga possono stare al centro,
  // dove c'era la parola, così aprendo la vista il testo non salta.
  const [pad, setPad] = useState(0)
  useLayoutEffect(() => { setPad(Math.round((scroller.current?.clientHeight ?? 0) / 2)) }, [])
  useLayoutEffect(() => {
    const el = scroller.current
    const focus = el?.querySelector<HTMLElement>('.rt-rsvp-wall-focus')
    if (!layout || centered.current || !pad || !el || !focus) return
    el.scrollTop += focus.getBoundingClientRect().top + focus.offsetHeight / 2 - (el.getBoundingClientRect().top + el.clientHeight / 2)
    centered.current = true
  }, [layout, pad])
  return (
    <div ref={scroller} data-testid="speed-reader-browse" className="rt-rsvp-browse" tabIndex={-1}>
      {measure}
      <div aria-hidden style={{ flex: 'none', height: pad }} />
      <div ref={box} className="rt-rsvp-lines rt-rsvp-browse-text" data-sharp="all"
        style={prefs.pauseMargin ? { width: `${100 - 2 * prefs.pauseMargin}%` } : undefined}>
        {layout?.lines.map((indices, l) => (
          <WallLine key={l} indices={indices} items={items} space={layout.space} highlights={prefs.highlights} onPick={onPick} focusIndex={index}
            full={l < layout.lines.length - 1} align="start" />
        ))}
      </div>
      <div aria-hidden style={{ flex: 'none', height: pad }} />
    </div>
  )
}

/** Lettura veloce integrata nello Studio: conserva suoni, tasti e preferenze. */
export function SpeedReader({
  source, active, settings, onSettingsChange, settingsButton, blocked, onTintChange, onClose,
  onUnit, canPrevUnit, canNextUnit, autoStart, onStatus, startAt, onWord,
}: {
  source: Element; active: boolean; settings: boolean; onSettingsChange: (open: boolean) => void
  settingsButton: RefObject<HTMLElement | null>; blocked: boolean
  questions?: number; onReview?: () => void; onGenerate?: () => void
  onTintChange: (tint: RsvpPreference['irlen']) => void; onClose: () => void
  onUnit: (direction: -1 | 1, playing?: boolean) => void
  canPrevUnit: boolean
  canNextUnit: boolean
  autoStart?: boolean
  onStatus?: () => void
  startAt?: { node: Node; offset: number }
  /** Parola mostrata ora: lo Studio ci torna quando si esce dalla lettura veloce. */
  onWord?: (word: Word | undefined) => void
}) {
  const [saved, save] = useRsvpPrefs()
  const [prefs, setPrefs] = useState<RsvpPreference>(saved)
  const [{ words }, setText] = useState(() => readUnitWords(source))
  useEffect(() => {
    const observer = new MutationObserver(() => setText(readUnitWords(source)))
    observer.observe(source, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [source])
  const [index, setIndex] = useState(() => findWordIndexAt(words, startAt))
  useEffect(() => { if (active) onWord?.(words[index]) }, [active, words, index, onWord])
  const [pieceIndex, setPieceIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [formulaScale, setFormulaScale] = useState(1)
  const [countdownValue, setCountdownValue] = useState<number | null>(null)
  const pausedAt = useRef<number | null>(null)
  const unitStarted = useRef(false)
  const countdownTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    unitStarted.current = false
    pausedAt.current = null
    clearTimeout(countdownTimer.current)
    countdownTimer.current = undefined
    // oxlint-disable-next-line react/set-state-in-effect
    setCountdownValue(null)
    setPlaying(false)
  }, [source])

  const cancelCountdown = useCallback(() => {
    clearTimeout(countdownTimer.current)
    countdownTimer.current = undefined
    setCountdownValue(null)
  }, [])
  useEffect(() => () => cancelCountdown(), [cancelCountdown])
  useEffect(() => onTintChange(prefs.irlen), [prefs.irlen, onTintChange])
  const phone = useIsPhone()
  const [sound] = useState(createSound)
  const prefsRef = useRef(prefs)
  const ramp = useRef(0)
  const autoStarted = useRef(false)
  const persist = useRef<ReturnType<typeof setTimeout>>(undefined)
  useLayoutEffect(() => { prefsRef.current = prefs }, [prefs])

  const [showIrlenWarning, setShowIrlenWarning] = useState(() =>
    Boolean(active && prefs.irlen && prefs.irlenHighlightWarning && words.some((w) => w.hl !== undefined && w.hl !== 0)),
  )

  /** Le preferenze si vedono subito e si salvano su RT poco dopo (gli slider cambiano spesso). */
  const update = useCallback((change: Partial<RsvpPreference>) => {
    setPrefs((old) => {
      const next = { ...old, ...change }
      clearTimeout(persist.current)
      persist.current = setTimeout(() => { persist.current = undefined; save(next) }, 400)
      return next
    })
  }, [save])
  const saveRef = useRef(save)
  useLayoutEffect(() => { saveRef.current = save }, [save])
  useEffect(() => () => {
    if (persist.current) { clearTimeout(persist.current); saveRef.current(prefsRef.current) }
  }, [])

  const previousSettings = useRef(settings)
  useLayoutEffect(() => {
    if (previousSettings.current && !settings && persist.current) {
      clearTimeout(persist.current)
      persist.current = undefined
      saveRef.current(prefsRef.current)
    }
    previousSettings.current = settings
  }, [settings])

  const readingArea = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLSpanElement>(null)
  const fallback = useMemo(() => words.map((word, sourceIndex) => [{ ...word, sourceIndex, scale: 1, lastPiece: true }]), [words])
  const [adapted, setAdapted] = useState<{ source: typeof words; pieces: DisplayWord[][] } | null>(null)
  useLayoutEffect(() => {
    const area = readingArea.current, element = probe.current
    if (!area || !element) return
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let alive = true
    const fit = () => {
      if (!alive || area.clientWidth <= 0) return
      const font = getComputedStyle(element)
      ctx.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
      setAdapted({ source: words, pieces: words.map((word, i) => adaptWord(word, i, area.clientWidth, text => ctx.measureText(text).width, prefs.orp)) })
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(area)
    void document.fonts?.ready.then(fit)
    document.fonts?.addEventListener('loadingdone', fit)
    return () => { alive = false; observer.disconnect(); document.fonts?.removeEventListener('loadingdone', fit) }
  }, [words, prefs.size, prefs.dyslexic, prefs.orp, phone])
  const pieces = adapted?.source === words ? adapted.pieces : fallback
  const currentPieces = pieces[index] ?? []
  const currentPieceIndex = Math.min(pieceIndex, Math.max(0, currentPieces.length - 1))
  const entry = currentPieces[currentPieceIndex]
  const atLastPiece = currentPieceIndex === currentPieces.length - 1
  const word = entry?.text ?? ''
  const full = entry?.lastPiece !== false && isFullStop(word, prefs.comma)

  useEffect(() => {
    if (!active || !playing || !entry || countdownValue !== null) return
    const current = prefsRef.current
    const end = graveWord(entry, current)
    if (current.sound) sound.click(end, current.pitch, current.clickSound)
    const delay = wordDelay(entry, current, ramp.current)
    if (ramp.current > 0) ramp.current--
    const timer = setTimeout(() => {
      if (currentPieceIndex + 1 < currentPieces.length) setPieceIndex(currentPieceIndex + 1)
      else if (index < words.length - 1) { setIndex(index + 1); setPieceIndex(0) }
      else setPlaying(false)
    }, delay)
    return () => clearTimeout(timer)
  }, [active, playing, index, currentPieceIndex, words, pieces, sound, countdownValue]) // oxlint-disable-line react-hooks/exhaustive-deps

  // Il rumore suona durante la lettura e il conto alla rovescia; in pausa solo l'anteprima di 2 s delle impostazioni.
  useEffect(() => {
    if (!active || !playing || !prefs.noise) return
    sound.noise(prefs.noise, prefsRef.current.noiseVolume)
    return () => sound.stopNoise()
  }, [active, playing, prefs.noise, sound])
  useEffect(() => sound.volume(prefs.noiseVolume), [prefs.noiseVolume, sound])
  useEffect(() => () => sound.dispose(), [sound])

  const startCountdown = useCallback((from: number) => {
    cancelCountdown()
    setCountdownValue(from)
    const tick = (val: number) => {
      if (val <= 1) {
        countdownTimer.current = setTimeout(() => {
          countdownTimer.current = undefined
          setCountdownValue(null)
          unitStarted.current = true
        }, 1000)
      } else {
        countdownTimer.current = setTimeout(() => {
          setCountdownValue(val - 1)
          tick(val - 1)
        }, 1000)
      }
    }
    tick(from)
  }, [cancelCountdown])

  const shouldCountdown = useCallback(() => {
    const cd = prefs.countdown ?? 3
    if (cd <= 0) return false
    if (!unitStarted.current) return true
    if (pausedAt.current === null) return true
    return Date.now() - pausedAt.current > 5000
  }, [prefs.countdown])

  const play = useCallback(() => {
    if (!words.length) return
    sound.unlock()
    ramp.current = 5
    if (index >= words.length - 1 && atLastPiece) { setIndex(0); setPieceIndex(0) }
    setPlaying(true)
    if (shouldCountdown()) {
      startCountdown(prefs.countdown ?? 3)
    } else {
      unitStarted.current = true
    }
  }, [words.length, index, atLastPiece, sound, shouldCountdown, startCountdown, prefs.countdown])

  useEffect(() => {
    if (autoStart && !autoStarted.current && words.length > 0) {
      autoStarted.current = true
      play()
    }
  }, [autoStart, words.length, play])

  const pause = useCallback(() => {
    cancelCountdown()
    pausedAt.current = Date.now()
    setPlaying(false)
  }, [cancelCountdown])

  const toggle = useCallback(() => (playing ? pause() : play()), [playing, pause, play])
  // In pausa la rotella (o il dito) apre il testo da scorrere; Play o un'altra parola lo richiudono.
  const [browsing, setBrowsing] = useState(false)
  // oxlint-disable-next-line react/set-state-in-effect
  useEffect(() => { setBrowsing(false) }, [index, playing])
  const jump = useCallback((to: number) => {
    cancelCountdown()
    setIndex(Math.max(0, Math.min(words.length - 1, to)))
    setPieceIndex(0)
    if (playing) ramp.current = 5
  }, [words.length, playing, cancelCountdown])
  const pick = useCallback((to: number) => { jump(to); setBrowsing(false) }, [jump])

  useEffect(() => {
    if (!active || blocked) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey) return
      if (e.altKey) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          e.stopPropagation()
          const field = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable=true], header, [data-testid=speed-reader-settings]')
          if (field) return
          if (e.key === 'ArrowLeft') { cancelCountdown(); onUnit(-1, playing) }
          else { cancelCountdown(); onUnit(1, playing) }
        }
        return
      }
      const field = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable=true], header, [data-testid=speed-reader-settings]')
      if (field && e.key !== 'Escape') return
      const key = e.key.toLowerCase()
      if (key === 'z') {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (key === 'l' && !e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        cancelCountdown()
        onClose()
        return
      }
      if (key === 'r' && !e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        cancelCountdown(); setPlaying(false); setIndex(0); setPieceIndex(0)
        return
      }
      if (key === 's' && !e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        onStatus?.()
        return
      }
      const keys: Record<string, () => void> = {
        ' ': toggle,
        ArrowLeft: () => jump(previousSentence(words, index)),
        ArrowRight: () => jump(nextSentence(words, index)),
        ArrowUp: () => update({ wpm: Math.min(MAX_WPM, prefsRef.current.wpm + 25) }),
        ArrowDown: () => update({ wpm: Math.max(MIN_WPM, prefsRef.current.wpm - 25) }),
        Home: () => { cancelCountdown(); setPlaying(false); setIndex(0); setPieceIndex(0) },
        Escape: () => {
          if (settings) { onSettingsChange(false); settingsButton.current?.querySelector('button')?.focus() }
          else { cancelCountdown(); onClose() }
        },
      }
      const action = keys[e.key]
      if (!action) return
      // Spazio su un pulsante lo premerebbe due volte.
      e.preventDefault()
      e.stopPropagation()
      action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, blocked, toggle, jump, update, words, index, settings, settingsButton, onSettingsChange, onClose, onUnit, playing, onStatus, cancelCountdown])

  const closeSettings = () => { onSettingsChange(false); settingsButton.current?.querySelector('button')?.focus() }

  const k = word ? focusIndex(word, prefs.orp) : 0
  const remaining = remainingSeconds(words.length, index, prefs.wpm)
  const progress = words.length ? (index + 1) / words.length : 0
  const animate = playing && full && !matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const mac = isMacKeyboard()
  const prevLabel = mac ? 'Unità precedente (⌥←)' : 'Unità precedente (Alt+←)'
  const nextLabel = mac ? 'Unità successiva (⌥→)' : 'Unità successiva (Alt+→)'

  return (
    <div
      role="region"
      aria-label="Lettura veloce"
      aria-hidden={!active || undefined}
      inert={!active || undefined}
      data-testid="speed-reader"
      data-active={active || undefined}
      data-settings={settings && !phone || undefined}
      className="rt-rsvp absolute inset-0 flex flex-col gap-3 overflow-hidden bg-background px-5 pb-[max(20px,env(safe-area-inset-bottom))] pt-5 text-foreground max-md:px-3.5"
    >
      <div ref={readingArea}
        onWheel={(e) => { if (!playing && countdownValue === null && Math.abs(e.deltaY) > 2 && words.length) setBrowsing(true) }}
        onTouchMove={() => { if (!playing && countdownValue === null && words.length) setBrowsing(true) }}
        className="rt-rsvp-reading-area relative flex min-h-0 flex-1 flex-col items-center justify-center gap-[18px]">
        <span ref={probe} aria-hidden className={cn('rt-rsvp-word rt-rsvp-measure', prefs.dyslexic && 'dyslexic')} style={{ '--rsvp-size': `${phone ? Math.round(prefs.size * .6) : prefs.size}px` } as CSSProperties}>M</span>
        {browsing && !playing ? <PauseBrowse words={words} index={index} prefs={prefs} onPick={pick} /> : <>
        {(() => { const center = countdownValue !== null ? (
          <div
            data-testid="speed-reader-countdown"
            className="rt-rsvp-countdown"
            style={{ '--rsvp-size': `${phone ? Math.round(prefs.size * 0.6) : prefs.size}px` } as CSSProperties}
          >
            <svg className="rt-rsvp-countdown-ring" viewBox="0 0 100 100" aria-hidden>
              <circle className="rt-rsvp-countdown-track" cx="50" cy="50" r="44" />
              <circle
                key={countdownValue}
                className="rt-rsvp-countdown-progress"
                cx="50"
                cy="50"
                r="44"
              />
            </svg>
            <span key={countdownValue} className="rt-rsvp-countdown-num">
              {countdownValue}
            </span>
          </div>
        ) : (
          <div
            key={animate ? `out-${index}` : 'still'}
            className={cn('rt-rsvp-word', prefs.dyslexic && 'dyslexic', animate && 'out')}
            style={{ '--rsvp-scale': entry?.scale ?? 1, '--rsvp-size': `${phone ? Math.round(prefs.size * 0.6) : prefs.size}px`, '--rsvp-out': `${Math.max(250, prefs.pauseMs + 60000 / prefs.wpm)}ms` } as CSSProperties}
            data-testid="speed-reader-word"
            data-source-index={index}
            data-piece={currentPieceIndex}
            data-scale={words[index]?.math ? formulaScale : (entry?.scale ?? 1)}
            data-hl={prefs.highlights && words[index]?.hl !== undefined ? words[index].hl : undefined}
            data-math={words[index]?.math ? true : undefined}
            data-kind={full ? 'fine' : 'normale'}
            aria-live="off"
          >
            {words[index]?.math ? <FormulaWord html={words[index].math!.html} readingArea={readingArea} phone={phone} onScale={setFormulaScale} /> : <><span className="pre"><span>{word.slice(0, k)}</span></span><span className="orp">{word.charAt(k)}</span><span className="post"><span>{word.slice(k + 1)}</span></span></>}
          </div>
        )
        // Muro acceso (opacità > 0): righe fisse anche in pausa, così premendo pausa non salta niente.
        return prefs.liveWall > 0 && words.length ? (
          <LiveWall words={words} index={index} prefs={prefs} playing={playing && countdownValue === null} onPick={pick}>{center}</LiveWall>
        ) : (<>
          <PauseLines side="before" words={playing ? [] : words} index={index} prefs={prefs} onPick={pick} />
          {center}
          <PauseLines side="after" words={playing ? [] : words} index={index} prefs={prefs} onPick={pick} />
        </>) })()}
        </>}
        {!words.length && <p className="text-body text-muted-foreground">Questa unità non ha testo da leggere.</p>}
      </div>

      <div
        data-testid="speed-reader-panel"
        className={cn(
          'transition-opacity duration-300 motion-reduce:transition-none hover:opacity-100 focus-within:opacity-100',
          playing ? 'opacity-25' : 'opacity-100',
        )}
      >
        <div className="flex items-center justify-center gap-4 text-meta text-muted-foreground">
          {phone && (
            <RoundButton
              label={prevLabel}
              icon={SkipBack}
              onClick={() => { cancelCountdown(); onUnit(-1, playing) }}
              unavailable={canPrevUnit ? null : 'prima unità'}
              small
            />
          )}
          <div className="grid grid-cols-1 items-center justify-items-center gap-x-5 gap-y-1">
            <span>Velocità <b className="font-normal text-foreground">{prefs.wpm}</b> parole/min</span>
            <input type="range" min={MIN_WPM} max={MAX_WPM} step={25} value={prefs.wpm} aria-label="Velocità" className="w-[220px] max-md:w-[170px] accent-accent-foreground justify-self-center"
              onChange={(e) => update({ wpm: Number(e.target.value) })} />
          </div>
          {phone && (
            <RoundButton
              label={nextLabel}
              icon={SkipForward}
              onClick={() => { cancelCountdown(); onUnit(1, playing) }}
              unavailable={canNextUnit ? null : 'ultima unità'}
              small
            />
          )}
        </div>

        <div className="mt-1.5 flex items-center justify-center gap-6 max-md:gap-4" data-testid="speed-reader-controls">
          {!phone && (
            <RoundButton
              label={prevLabel}
              icon={SkipBack}
              onClick={() => { cancelCountdown(); onUnit(-1, playing) }}
              unavailable={canPrevUnit ? null : 'prima unità'}
              small
            />
          )}
          <RoundButton label={`Indietro di ${prefs.step} parole`} icon={Rewind} onClick={() => jump(index - prefs.step)} note={`−${prefs.step}`} />
          <RoundButton label={playing ? 'Pausa' : 'Avvia'} icon={playing ? Pause : Play} onClick={toggle} note={playing ? 'Pausa' : 'Play'} primary testId="speed-reader-play" badge={
            <svg className="pointer-events-none absolute -inset-1.5 -rotate-90" style={{ width: 'calc(100% + 12px)', height: 'calc(100% + 12px)' }} viewBox="0 0 104 104" aria-hidden>
              <circle cx="52" cy="52" r="50" fill="none" strokeWidth="2" stroke="var(--border)" />
              <circle cx="52" cy="52" r="50" fill="none" strokeWidth="2" stroke="var(--rsvp-focus)" strokeLinecap="round"
                strokeDasharray={RING} strokeDashoffset={RING * (1 - progress)} />
            </svg>
          } />
          <RoundButton label="Ricomincia l'unità · R" icon={RotateCcw} onClick={() => { cancelCountdown(); setPlaying(false); setIndex(0); setPieceIndex(0) }} note="Ricomincia" />
          {!phone && (
            <RoundButton
              label={nextLabel}
              icon={SkipForward}
              onClick={() => { cancelCountdown(); onUnit(1, playing) }}
              unavailable={canNextUnit ? null : 'ultima unità'}
              small
            />
          )}
        </div>
        <div className="mt-3 text-center text-meta text-muted-foreground" data-testid="speed-reader-count">
          {words.length ? `${index + 1} / ${words.length} parole · ${formatRemaining(remaining)}` : ''}
        </div>
      </div>
      {settings && (
        <SettingsPanel
          anchor={settingsButton}
          phone={phone}
          prefs={prefs}
          update={update}
          onDone={closeSettings}
          onPreviewNoise={(kind, volume) => { if (!kind) sound.stopNoise(); else if (!playing) sound.preview(kind, volume) }}
          onPitch={(pitch) => sound.click(false, pitch, prefs.clickSound)}
          hasNonYellowHighlight={words.some((w) => w.hl !== undefined && w.hl !== 0)}
          onIrlenWarn={() => setShowIrlenWarning(true)}
        />
      )}
      <IrlenWarningModal
        open={showIrlenWarning}
        onClose={() => setShowIrlenWarning(false)}
        onDismiss={(dontShowAgain) => {
          if (dontShowAgain) {
            setPrefs((old) => {
              const next = { ...old, irlenHighlightWarning: false }
              save(next)
              return next
            })
          }
        }}
      />
    </div>
  )
}

/** Riduce e centra le formule in base allo spazio reale del lettore (4.3.3b3 piano 6). */
function FormulaWord({
  html,
  readingArea,
  phone,
  onScale,
}: {
  html: string
  readingArea?: RefObject<HTMLDivElement | null>
  phone?: boolean
  onScale?: (scale: number) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mathRef = useRef<HTMLSpanElement>(null)
  const [result, setResult] = useState<FitFormulaResult>({ scale: 1, boxWidth: 0, boxHeight: 0, scrollable: false })

  useLayoutEffect(() => {
    const container = containerRef.current
    const mathEl = mathRef.current
    if (!container || !mathEl) return

    let alive = true
    const fit = () => {
      if (!alive) return
      const area = readingArea?.current ?? container.closest<HTMLDivElement>('.rt-rsvp-reading-area') ?? container.parentElement
      if (!area || area.clientWidth <= 0) return

      const marginX = phone ? 32 : 64
      const availW = Math.max(0, area.clientWidth - marginX)
      const availH = Math.max(0, area.clientHeight * 0.5)

      // Misura la formula naturale senza trasformazioni
      const prevTransform = mathEl.style.transform
      mathEl.style.transform = 'none'
      const rect = mathEl.getBoundingClientRect()
      const naturalW = rect.width || mathEl.offsetWidth || mathEl.scrollWidth || 1
      const naturalH = rect.height || mathEl.offsetHeight || mathEl.scrollHeight || 1
      mathEl.style.transform = prevTransform

      const res = fitFormula({ width: naturalW, height: naturalH }, { width: availW, height: availH }, 0.35)
      setResult(res)
      onScale?.(res.scale)
    }

    fit()

    const area = readingArea?.current ?? container.closest<HTMLDivElement>('.rt-rsvp-reading-area') ?? container.parentElement
    const observer = new ResizeObserver(fit)
    if (area) observer.observe(area)
    observer.observe(mathEl)

    void document.fonts?.ready.then(fit)
    document.fonts?.addEventListener('loadingdone', fit)

    return () => {
      alive = false
      observer.disconnect()
      document.fonts?.removeEventListener('loadingdone', fit)
    }
  }, [html, phone, readingArea, onScale])

  return (
    <div
      ref={containerRef}
      className="rt-rsvp-formula"
      data-scale={result.scale}
      data-scrollable={result.scrollable || undefined}
      style={{
        width: result.boxWidth > 0 ? `${result.boxWidth}px` : undefined,
        height: result.boxHeight > 0 ? `${result.boxHeight}px` : undefined,
      }}
    >
      <span
        ref={mathRef}
        className="rt-rsvp-math"
        data-scale={result.scale}
        style={{
          transform: result.scale < 1 ? `scale(${result.scale})` : undefined,
          transformOrigin: 'top left',
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}

function Pill(props: React.ComponentProps<typeof Button>) { return <Button variant="outline" size="sm" {...props} /> }

function RoundButton({ label, icon, onClick, note, primary, badge, testId, small, unavailable }: {
  label: string; icon: LucideIcon; onClick: () => void; note?: string; primary?: boolean; badge?: ReactNode; testId?: string; small?: boolean; unavailable?: string | null
}) {
  return <div className="flex flex-col items-center gap-2">
    <IconButton label={label} icon={icon} onClick={onClick} variant={primary ? 'solid' : 'ghost'} badge={badge} data-testid={testId} unavailable={unavailable}
      className={cn(small ? 'size-11 min-w-11 max-md:size-10 max-md:min-w-10 [&_svg]:size-4' : 'size-14 min-w-14 max-md:size-12 max-md:min-w-12 [&_svg]:size-5',
        'rounded-full border border-border', !primary && 'bg-muted')} />
    {note ? <span className="text-meta text-muted-foreground">{note}</span> : <span className="text-meta text-muted-foreground invisible" aria-hidden>&nbsp;</span>}
  </div>
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return <Checkbox id={`rsvp-${label}`} label={label} checked={checked} onChange={onChange} />
}

function Segments<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void
}) {
  return <SlideToggle label={label} value={String(value)} options={options.map(([v, text]) => ({ value: String(v), label: text }))}
    onChange={next => { const choice = options.find(([v]) => String(v) === next); if (choice) onChange(choice[0]) }} />
}

function Row({ children }: { children: ReactNode }) {
  return <div className="grid gap-[7px] border-b border-border px-3.5 py-2.5 last:border-b-0">{children}</div>
}

function SettingsPanel({ anchor, phone, prefs, update, onDone, onPreviewNoise, onPitch, hasNonYellowHighlight, onIrlenWarn }: {
  anchor: RefObject<HTMLElement | null>
  phone: boolean
  prefs: RsvpPreference
  update: (change: Partial<RsvpPreference>) => void
  onDone: () => void
  onPreviewNoise: (kind: RsvpPreference['noise'], volume: number) => void
  onPitch: (pitch: number) => void
  hasNonYellowHighlight?: boolean
  onIrlenWarn?: () => void
}) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!phone) return
    const outside = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node) && !anchor.current?.contains(event.target as Node)) onDone()
    }
    window.addEventListener('mousedown', outside)
    return () => window.removeEventListener('mousedown', outside)
  }, [phone, anchor, onDone])
  const section = (title: string) => <h3 className="px-3.5 pb-1 pt-4 text-meta font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
  return (
    <section ref={ref} role="dialog" aria-label="Impostazioni della lettura veloce" data-testid="speed-reader-settings"
      className={cn('rt-rsvp-settings z-30 overflow-auto border bg-card py-1 text-body shadow-panel [&_input]:accent-accent-foreground',
        phone ? 'fixed inset-x-0 bottom-0 max-h-[75dvh] rounded-t-[14px] pb-[env(safe-area-inset-bottom)]' : 'absolute inset-y-0 right-0 w-[340px] border-y-0 border-r-0')}>
      <Row><div className="flex items-center justify-between"><b className="font-semibold">Impostazioni</b><IconButton label="Chiudi le impostazioni" icon={X} onClick={onDone} /></div></Row>
      {section('Lettura')}
      <Row>
        <span>Pausa dopo la frase <b className="font-normal">{prefs.pauseMs}</b> ms</span>
        <input type="range" min={0} max={1200} step={50} value={prefs.pauseMs} aria-label="Pausa dopo la frase" onChange={(e) => update({ pauseMs: Number(e.target.value) })} />
      </Row>
      <Row><Toggle label="Virgola come pausa piena" checked={prefs.comma} onChange={(comma) => update({ comma })} /></Row>
      <Row><span>Pausa sulle formule</span>
        <Segments label="Pausa sulle formule" value={prefs.formulaPause} options={[
          ['adattiva', 'Adattiva'], ['standard', 'Standard'], ['personalizzata', 'Personalizzata'],
        ]} onChange={(formulaPause) => update({ formulaPause })} />
        {prefs.formulaPause === 'personalizzata' && <>
          <span>Formule complesse · {(prefs.formulaMs / 1000).toFixed(1).replace('.', ',')} s</span>
          <input type="range" min={500} max={5000} step={250} value={prefs.formulaMs} aria-label="Formule complesse"
            onChange={e => update({ formulaMs: Number(e.target.value) })} />
        </>}
      </Row>
      <Row><span>Lettera di fuoco</span><Segments label="Lettera di fuoco" value={prefs.orp} options={ORPS} onChange={(orp) => update({ orp })} /></Row>
      <Row><span>Passo indietro: <b className="font-normal">{prefs.step}</b> parole</span>
        <Segments label="Passo indietro" value={prefs.step} options={STEPS.map((n) => [n, `−${n}`] as const)} onChange={(step) => update({ step })} />
      </Row>
      {section('Muro di testo')}
      <Row>
        <span>Mentre leggi <b className="font-normal">{prefs.liveWall ? `${prefs.liveWall}%` : 'nascosto'}</b></span>
        <input type="range" min={0} max={100} step={5} value={prefs.liveWall} aria-label="Muro mentre leggi"
          aria-valuetext={prefs.liveWall ? `${prefs.liveWall}%` : 'nascosto'} onChange={(e) => update({ liveWall: Number(e.target.value) })} />
        <div className="flex justify-between text-meta text-muted-foreground" aria-hidden><span>nascosto</span><span>pieno</span></div>
      </Row>
      <Row>
        <span>Righe sopra e sotto <b className="font-normal">{prefs.pauseLines === 0 ? 'fino al bordo' : prefs.pauseLines}</b></span>
        <input type="range" min={1} max={PAUSE_LINES_EDGE} step={1} value={prefs.pauseLines === 0 ? PAUSE_LINES_EDGE : prefs.pauseLines} aria-label="Righe sopra e sotto"
          aria-valuetext={prefs.pauseLines === 0 ? 'fino al bordo' : String(prefs.pauseLines)}
          onChange={(e) => { const v = Number(e.target.value); update({ pauseLines: v >= PAUSE_LINES_EDGE ? 0 : v }) }} />
        <div className="flex justify-between text-meta text-muted-foreground" aria-hidden><span>1</span><span>al bordo</span></div>
      </Row>
      <Row>
        <span>Righe nitide prima della sfumatura <b className="font-normal">{prefs.pauseSharp >= PAUSE_SHARP_ALL ? 'tutte' : prefs.pauseSharp}</b></span>
        <input type="range" min={0} max={PAUSE_SHARP_ALL} step={1} value={prefs.pauseSharp} aria-label="Righe nitide prima della sfumatura" onChange={(e) => update({ pauseSharp: Number(e.target.value) })} />
      </Row>
      <Row>
        <span>Margini delle righe <b className="font-normal">{prefs.pauseMargin ? `${prefs.pauseMargin}%` : 'automatici'}</b></span>
        <input type="range" min={0} max={30} step={2} value={prefs.pauseMargin} aria-label="Margini delle righe" onChange={(e) => update({ pauseMargin: Number(e.target.value) })} />
      </Row>
      {section('Aspetto')}
      <Row><div className="flex items-center justify-between">
        <span>Dimensione del testo <b className="font-normal">{prefs.size}</b></span>
        <div className="flex gap-1">
          <Pill aria-label="Testo più piccolo" onClick={() => update({ size: Math.max(24, prefs.size - 4) })}>−</Pill>
          <Pill aria-label="Testo più grande" onClick={() => update({ size: Math.min(96, prefs.size + 4) })}>+</Pill>
        </div>
      </div></Row>
      <Row><Toggle label="Font per dislessia" checked={prefs.dyslexic} onChange={(dyslexic) => update({ dyslexic })} /></Row>
      <Row><Toggle label="Modalità Irlen" checked={prefs.irlen !== null} onChange={(on) => {
        if (on && prefs.irlenHighlightWarning && hasNonYellowHighlight) {
          onIrlenWarn?.()
        }
        update({ irlen: on ? 'pesca' : null })
      }} />
        {prefs.irlen && <Segments label="Sfondo" value={prefs.irlen} options={TINTS} onChange={(irlen) => update({ irlen })} />}
      </Row>
      <Row><Toggle label="Mostra le evidenziazioni" checked={prefs.highlights} onChange={highlights => update({ highlights })} /></Row>
      <Row><Toggle label="Rallenta sulle evidenziate" checked={prefs.slowHighlights} onChange={slowHighlights => update({ slowHighlights })} /></Row>
      {section('Suono')}
      <Row><Toggle label="Suono" checked={prefs.sound} onChange={(sound) => update({ sound })} />
        {prefs.sound && <><span>Tipo di clic</span><Segments label="Tipo di clic" value={prefs.clickSound} options={[
          ['legno', 'Legno'], ['tick', 'Tick morbido'], ['classico', 'Classico'],
        ]} onChange={clickSound => update({ clickSound })} /></>}
        <span>Tono <b className="font-normal">{prefs.pitch.toFixed(1)}</b>×</span>
        <input type="range" min={0.5} max={2} step={0.1} value={prefs.pitch} aria-label="Tono"
          onChange={(e) => { const pitch = Number(e.target.value); update({ pitch }); onPitch(pitch) }} />
      </Row>
      <Row><Toggle label="Rumore di fondo" checked={prefs.noise !== null}
          onChange={(on) => { update({ noise: on ? 'rosa' : null }); onPreviewNoise(on ? 'rosa' : null, prefs.noiseVolume) }} />
        {prefs.noise && <>
          <Segments label="Tipo di rumore" value={prefs.noise} options={NOISE_KINDS} onChange={(noise) => { update({ noise }); onPreviewNoise(noise, prefs.noiseVolume) }} />
          <input type="range" min={0} max={0.6} step={0.02} value={prefs.noiseVolume} aria-label="Volume del rumore"
            onChange={(e) => update({ noiseVolume: Number(e.target.value) })} />
        </>}
      </Row>
      <Row>
        <span>Conto alla rovescia <b className="font-normal">{prefs.countdown === 0 ? 'Spento' : `${prefs.countdown} s`}</b></span>
        <input type="range" min={0} max={10} step={1} value={prefs.countdown ?? 3} aria-label="Conto alla rovescia"
          onChange={(e) => update({ countdown: Number(e.target.value) })} />
      </Row>
    </section>
  )
}
