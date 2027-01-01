import { Minus, Pause, Plus, Square, Timer } from 'lucide-react'
import { useEffect, useEffectEvent, useId, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'

import { SettingsInfoButton } from '@/components/settings/ui'
import { DurationSliders } from '@/components/ui/duration-sliders'
import { IconButton } from '@/components/ui/icon-button'
import { Switch } from '@/components/ui/switch'
import { Tooltip } from '@/components/ui/tooltip'
import { pickerPanelClass, usePickerPopover } from '@/components/ui/usePickerPopover'
import { timerBarHeight, timerDigits, type TimerView } from '@/lib/studyTimerView'
import { cn } from '@/lib/utils'
import { TIMER_STEP, useStudyTimerReading, type StudyTimerRun, type useStudyTimer } from './useStudyTimer'

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

/** Verde all'inizio, poi giallo e arancione, rosso alla fine. */
const COLORS: readonly (readonly [fraction: number, color: string])[] = [[0.08, '#e5604d'], [0.3, '#ee9440'], [0.6, '#e8c23a'], [1, '#4cb782']]

function timerColor(fraction: number) {
  const next = COLORS.findIndex(([from]) => fraction <= from)
  if (next === 0) return COLORS[0][1]
  if (next < 0) return COLORS[COLORS.length - 1][1]
  const [[from, low], [to, high]] = [COLORS[next - 1], COLORS[next]]
  return `color-mix(in oklch, ${high} ${Math.round((fraction - from) / (to - from) * 100)}%, ${low})`
}

export function StudyTimerBar({ run, view }: { run: StudyTimerRun; view: TimerView }) {
  const { seconds, fraction } = useStudyTimerReading(run)
  // rt-screen-body: con il pannello delle impostazioni aperto la barra finisce dove comincia lui.
  return <div className="rt-screen-body"><TimerBar view={view} seconds={seconds} fraction={fraction} paused={run.endsAt === null} testId="study-timer-bar" /></div>
}

function TimerBar({ view, seconds, fraction, paused = false, testId }: {
  view: TimerView; seconds: number; fraction: number; paused?: boolean; testId?: string
}) {
  const height = timerBarHeight(view)
  const digits = timerDigits(view) === 'bar'
  return (
    <div
      data-testid={testId}
      data-paused={paused || undefined}
      className={cn('relative isolate grid w-full place-items-center overflow-hidden bg-muted font-semibold leading-none tabular-nums text-foreground', digits && 'border-b')}
      style={{ height }}
    >
      <span aria-hidden className="absolute inset-y-0 left-0 -z-10 transition-[width,background-color] duration-300 ease-linear motion-reduce:transition-none"
        style={{ width: `${fraction * 100}%`, backgroundColor: timerColor(fraction) }} />
      <span role="timer" aria-label="Tempo rimasto" className={digits ? 'flex h-[82%] items-center gap-1 rounded bg-background/85 px-1.5' : 'sr-only'}
        style={digits ? { fontSize: Math.min(13, 6 + height / 4) } : undefined}>
        {digits && paused && <Pause className="size-[1.1em]" aria-hidden />}
        {formatTime(seconds)}
      </span>
    </div>
  )
}

/** Barra e pulsante come appariranno, per scegliere le impostazioni anche a timer spento. */
export function StudyTimerPreview({ view }: { view: TimerView }) {
  const inButton = timerDigits(view) === 'button'
  return <div aria-hidden data-testid="study-timer-preview" className="flex h-9 items-center gap-3">
    <div className="min-w-0 flex-1 overflow-hidden rounded-sm">{timerBarHeight(view) > 0 && <TimerBar view={view} seconds={178} fraction={0.7} />}</div>
    {view.icon && <span className={cn(timerButtonClass, view.tint && 'text-study-pause-foreground', inButton ? 'gap-1 px-2' : 'w-9')} style={view.tint ? { backgroundColor: timerColor(0.7) } : undefined}>
      <Timer className="size-[18px] stroke-[1.7]" />
      {inButton && <TimerDigits seconds={178} />}
    </span>}
  </div>
}

const timerButtonClass = 'inline-flex h-9 shrink-0 items-center justify-center rounded-md'

function TimerDigits({ seconds }: { seconds: number }) {
  return <span className="text-xs font-semibold tabular-nums max-md:text-[11px]">{formatTime(seconds)}</span>
}

export function StudyTimerButton({ timer, view, wordsPerMinute, shortcutEnabled = true }: {
  timer: ReturnType<typeof useStudyTimer>
  view: TimerView
  /** Velocità di studio da cui viene la stima. */
  wordsPerMinute: number
  shortcutEnabled?: boolean
}) {
  const popover = usePickerPopover()
  const { open, panel, close, setOpen, style, root, id, host } = popover
  const { run, resume, duration } = timer
  const { seconds, fraction } = useStudyTimerReading(run)
  const canStart = duration != null && duration > 0

  function activate() {
    if (run) {
      if (open) close(true)
      else {
        timer.pause()
        setOpen(true)
      }
    } else if (open) {
      // A conto partito il riquadro si chiude: si riapre solo cliccando il timer.
      if (!canStart) return
      timer.start()
      close()
    } else setOpen(true)
  }

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    const target = event.target instanceof Element ? event.target : null
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      close(true)
      return
    }
    if (!shortcutEnabled || !root.current?.getClientRects().length || event.key.toLowerCase() !== 't' || target?.closest('input, textarea, select, [contenteditable], [role="slider"]')) return
    if (document.querySelector('[role="menu"], dialog[open]') || (!open && document.querySelector('[role="dialog"]'))) return
    event.preventDefault()
    activate()
  })

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => onShortcut(event)
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [])
  useEffect(() => {
    if (!open) resume()
    return () => { if (open) resume() }
  }, [open, resume])
  useLayoutEffect(() => {
    if (open && style.visibility !== 'hidden') panel.current?.focus({ preventScroll: true })
  }, [open, panel, style.visibility])

  const inButton = Boolean(run) && timerDigits(view) === 'button'
  const tinted = Boolean(run) && view.tint
  const label = !run && open ? 'Avvia timer' : 'Timer dell’unità'
  return (
    <div ref={root} className="shrink-0">
      {/* Senza icona resta il punto a cui si aggancia il riquadro aperto con T. */}
      {!view.icon ? <span data-menu-anchor="" aria-hidden className="block h-(--control-size) w-0" /> : <Tooltip content={`${label} · T`} disabled={open} describe={false}>{trigger => (
        <button {...trigger} type="button" aria-label={label} aria-keyshortcuts="T" aria-haspopup="dialog"
          aria-expanded={open} aria-controls={open ? id : undefined} aria-disabled={!run && open && !canStart || undefined}
          data-menu-anchor="" data-testid="study-timer-toggle" data-running={Boolean(run) || undefined}
          className={cn('inline-flex h-(--control-size) min-w-(--control-size) shrink-0 cursor-pointer items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-disabled:cursor-default aria-disabled:opacity-50', inButton && 'gap-1 px-2 max-md:px-0.5', tinted ? 'text-study-pause-foreground hover:opacity-85' : open ? 'bg-accent text-accent-foreground' : 'hover:bg-muted')}
          style={tinted ? { backgroundColor: timerColor(fraction) } : undefined} onClick={activate}>
          <Timer className={cn('size-[18px] stroke-[1.7]', inButton && 'max-md:hidden')} aria-hidden />
          {inButton && <TimerDigits seconds={seconds} />}
        </button>
      )}</Tooltip>}
      {open && createPortal(
        <div ref={panel} id={id} role="dialog" aria-label="Timer dell’unità" tabIndex={-1} style={style}
          className={cn(pickerPanelClass, 'w-64 p-3 outline-none')} data-testid="study-timer-popup"
          onKeyDown={event => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            close(true)
          }}>
          {run ? (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">{seconds === 0 ? 'Tempo scaduto' : run.endsAt === null ? 'In pausa' : 'Tempo rimasto'}</p>
                <p className="whitespace-nowrap text-sm font-semibold tabular-nums" data-testid="study-timer-reading">
                  {formatTime(seconds)} <span className="font-normal text-muted-foreground">/ {formatTime(run.totalMs / 1000)}</span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <IconButton label="Aggiungi 15 secondi" icon={Plus} onClick={timer.add}
                  className={cn('size-8 min-w-8', stepClass)} />
                <IconButton label="Ferma timer" icon={Square} onClick={() => { timer.stop(); close(true) }}
                  className="size-8 min-w-8 bg-danger-soft text-danger hover:bg-danger/20 [&_svg]:size-3.5 [&_svg]:fill-current" />
              </div>
            </div>
          ) : (
            <div className="grid gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold">Timer dell’unità</p>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums" data-testid="study-timer-duration">{duration != null ? formatTime(duration) : '—'}</span>
                  <IconButton label="Aggiungi 15 secondi" icon={Plus} onClick={() => timer.adjust(TIMER_STEP)} disabled={!timer.canAdjust(TIMER_STEP)}
                    className={cn('size-7 min-w-7 [&_svg]:size-4', stepClass)} />
                  <IconButton label="Togli 15 secondi" icon={Minus} onClick={() => timer.adjust(-TIMER_STEP)} disabled={!timer.canAdjust(-TIMER_STEP)}
                    className={cn('size-7 min-w-7 [&_svg]:size-4', stepClass)} />
                </div>
              </div>
              <div className="grid gap-1.5">
                <TimerOption label="Usa stima di lettura" checked={timer.estimated} onChange={timer.setEstimated}
                  info={`La tua velocità di studio: ${Math.round(wordsPerMinute)} parole/min`} />
                <DurationSliders value={timer.customSeconds} onChange={timer.setCustomSeconds} disabled={timer.estimated} />
              </div>
              <div role="group" aria-label="Al cambio di unità" className="grid gap-1.5 border-t pt-2">
                <p className="text-xs text-muted-foreground">Al cambio di unità</p>
                <TimerOption label="Mantieni il timer" checked={timer.keep} onChange={timer.setKeep} />
                <TimerOption label="Riavvia in automatico" checked={!timer.keep && timer.restart} onChange={timer.setRestart} disabled={timer.keep} />
              </div>
              <p className="border-t pt-2 text-xs text-muted-foreground">
                {canStart ? view.icon ? 'Clicca di nuovo sul bottone per avviare il timer.' : 'Premi di nuovo T per avviare il timer.' : 'Scegli una durata per avviare il timer.'}
              </p>
            </div>
          )}
        </div>, host,
      )}
    </div>
  )
}

const stepClass = 'bg-sky-100 text-sky-800 hover:bg-sky-200 dark:bg-sky-950 dark:text-sky-200 dark:hover:bg-sky-900'

function TimerOption({ label, info, checked, onChange, disabled }: {
  label: string; info?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean
}) {
  const id = useId()
  return (
    <div className={cn('flex min-h-5 items-center gap-1 text-xs', disabled && 'text-muted-foreground')}>
      <label htmlFor={id} className={cn(!info && 'flex-1', !disabled && 'cursor-pointer')}>{label}</label>
      {info && <SettingsInfoButton label={label} info={info} side="bottom" />}
      <Switch id={id} label={label} checked={checked} onChange={onChange} disabled={disabled}
        className={cn('ml-auto h-4 w-7 [&>span]:size-3', checked && '[&>span]:translate-x-3')} />
    </div>
  )
}
