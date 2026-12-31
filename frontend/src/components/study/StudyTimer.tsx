import { Pause, Plus, Square, Timer } from 'lucide-react'
import { useEffect, useEffectEvent, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'

import { DurationSliders } from '@/components/ui/duration-sliders'
import { IconButton } from '@/components/ui/icon-button'
import { Switch } from '@/components/ui/switch'
import { Tooltip } from '@/components/ui/tooltip'
import { pickerPanelClass, usePickerPopover } from '@/components/ui/usePickerPopover'
import { cn } from '@/lib/utils'
import { useStudyTimerReading, type StudyTimerRun, type useStudyTimer } from './useStudyTimer'

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function timerColor(fraction: number) {
  const yellowShare = Math.round(fraction * 100)
  return `color-mix(in oklch, var(--study-pause) ${yellowShare}%, #f19371)`
}

export function StudyTimerBar({ run }: { run: StudyTimerRun }) {
  const { seconds, fraction } = useStudyTimerReading(run)
  return (
    <div
      data-testid="study-timer-bar"
      data-paused={run.endsAt === null || undefined}
      className="relative isolate grid h-5 w-full place-items-center overflow-hidden border-b bg-muted text-[11px] font-semibold tabular-nums text-foreground"
    >
      <span aria-hidden className="absolute inset-y-0 left-0 -z-10 transition-[width,background-color] duration-300 ease-linear motion-reduce:transition-none"
        style={{ width: `${fraction * 100}%`, backgroundColor: timerColor(fraction) }} />
      <span role="timer" aria-label="Tempo rimasto" className="flex items-center gap-1 rounded bg-background/85 px-1.5 leading-4">
        {run.endsAt === null && <Pause className="size-3" aria-hidden />}
        {formatTime(seconds)}
      </span>
    </div>
  )
}

export function StudyTimerButton({ timer, shortcutEnabled = true }: {
  timer: ReturnType<typeof useStudyTimer>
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
      if (canStart) timer.start()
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

  const label = !run && open ? 'Avvia timer' : 'Timer dell’unità'
  return (
    <div ref={root} className="shrink-0">
      <Tooltip content={`${label} · T`} disabled={open} describe={false}>{trigger => (
        <button {...trigger} type="button" aria-label={label} aria-keyshortcuts="T" aria-haspopup="dialog"
          aria-expanded={open} aria-controls={open ? id : undefined} aria-disabled={!run && open && !canStart || undefined}
          data-menu-anchor="" data-testid="study-timer-toggle" data-running={Boolean(run) || undefined}
          className={cn('inline-flex size-(--control-size) shrink-0 cursor-pointer items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-disabled:cursor-default aria-disabled:opacity-50', run ? 'text-study-pause-foreground hover:opacity-85' : open ? 'bg-accent text-accent-foreground' : 'hover:bg-muted')}
          style={run ? { backgroundColor: timerColor(fraction) } : undefined} onClick={activate}>
          <Timer className="size-[18px] stroke-[1.7]" aria-hidden />
        </button>
      )}</Tooltip>
      {open && createPortal(
        <div ref={panel} id={id} role="dialog" aria-label="Timer dell’unità" tabIndex={-1} style={style}
          className={cn(pickerPanelClass, 'w-60 p-3 outline-none')} data-testid="study-timer-popup"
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
                  className="size-8 min-w-8 bg-sky-100 text-sky-800 hover:bg-sky-200 dark:bg-sky-950 dark:text-sky-200 dark:hover:bg-sky-900" />
                <IconButton label="Ferma timer" icon={Square} onClick={() => { timer.stop(); close(true) }}
                  className="size-8 min-w-8 bg-danger-soft text-danger hover:bg-danger/20 [&_svg]:size-3.5 [&_svg]:fill-current" />
              </div>
            </div>
          ) : (
            <div className="grid gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold">Timer dell’unità</p>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums">{duration != null ? formatTime(duration) : '—'}</span>
              </div>
              <div className="grid gap-1.5">
                <TimerOption label="Usa stima di lettura" checked={timer.estimated} onChange={timer.setEstimated} />
                <DurationSliders value={timer.customSeconds} onChange={timer.setCustomSeconds} disabled={timer.estimated} />
              </div>
              <div role="group" aria-label="Al cambio di unità" className="grid gap-1.5 border-t pt-2">
                <p className="text-xs text-muted-foreground">Al cambio di unità</p>
                <TimerOption label="Mantieni il timer" checked={timer.keep} onChange={timer.setKeep} />
                <TimerOption label="Riavvia in automatico" checked={!timer.keep && timer.restart} onChange={timer.setRestart} disabled={timer.keep} />
              </div>
              <p className="border-t pt-2 text-xs text-muted-foreground">
                {canStart ? 'Clicca di nuovo sul bottone per avviare il timer.' : 'Scegli una durata per avviare il timer.'}
              </p>
            </div>
          )}
        </div>, host,
      )}
    </div>
  )
}

function TimerOption({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cn('flex min-h-5 items-center justify-between gap-2 text-xs', disabled ? 'text-muted-foreground' : 'cursor-pointer')}>
      {label}
      <Switch label={label} checked={checked} onChange={onChange} disabled={disabled}
        className={cn('h-4 w-7 [&>span]:size-3', checked && '[&>span]:translate-x-3')} />
    </label>
  )
}
