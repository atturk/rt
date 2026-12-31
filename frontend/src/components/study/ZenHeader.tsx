import { FlagTriangleRight, Info, SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Tooltip } from '@/components/ui/tooltip'
import { formatPause } from '@/api/studySessions'
import { openGuide } from '@/lib/guide'
import { IconButton } from '@/components/ui/icon-button'
import { Modal } from '@/components/ui/modal'
import { Switch } from '@/components/ui/switch'
import { useRsvpPrefs, type RsvpPreference } from '@/lib/studyPrefs'
import { useZenMargins, ZEN_MARGINS_MAX } from '@/lib/studyText'
import type { StudyStatus } from '@/api/studyProgress'
import { useSettings } from '@/api/settings'
import { resolveStudyStatus, type CustomStudyStatus } from './studyProgress'
import { cn } from '@/lib/utils'
import { IrlenWarningModal } from './IrlenWarningModal'

/** La barra segue il mouse e il focus, mai lo scroll del testo. */
/** Bandierina della sessione nella barra zen: unità che mancano alla pausa, gialla a pausa pronta. */
export type ZenPauseFlag = { left: number; seconds: number | null; ready: boolean; onOpen: () => void }

const IRLEN_SWATCHES = [
  { value: null, label: 'Spenta', color: 'var(--background)' },
  { value: 'pesca', label: 'Pesca', color: '#f6dcc8' },
  { value: 'menta', label: 'Menta', color: '#d5eee2' },
  { value: 'pergamena', label: 'Pergamena', color: '#efe4c7' },
] as const

export function ZenHeader({
  title, settings, onSettings, onExit, irlen, onIrlen, hasNonYellowHighlight, status, onStatus, pauseFlag, timerControl, timerStrip, splitControl,
}: {
  title: string; settings: boolean; onSettings: (open: boolean) => void; onExit: () => void
  irlen: RsvpPreference['irlen']; onIrlen: (value: RsvpPreference['irlen']) => void
  hasNonYellowHighlight?: boolean
  status?: StudyStatus
  onStatus?: () => void
  pauseFlag?: ZenPauseFlag | null
  timerControl?: ReactNode
  timerStrip?: ReactNode
  splitControl?: ReactNode
}) {
  const [prefs, setPrefs] = useRsvpPrefs()
  const [zenMargins, setZenMargins] = useZenMargins()
  const [showWarning, setShowWarning] = useState(false)
  const [open, setOpen] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null }
  const show = () => { cancel(); setOpen(true) }
  const leave = () => {
    cancel()
    if (!settings && !bar.current?.contains(document.activeElement)) timer.current = setTimeout(() => setOpen(false), 2000)
  }
  useEffect(() => {
    const mouse = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      if (event.clientY <= 40 || bar.current?.contains(event.target as Node)) show()
      else if (!timer.current) leave()
    }
    const touch = (event: PointerEvent) => {
      if (!window.matchMedia('(hover: none)').matches || event.pointerType !== 'touch' || settings) return
      if ((event.target as Element | null)?.closest?.('.rt-zen-status')) return
      if (event.clientY <= 40) show()
      else if (!bar.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('pointermove', mouse)
    window.addEventListener('pointerdown', touch)
    return () => { cancel(); window.removeEventListener('pointermove', mouse); window.removeEventListener('pointerdown', touch) }
  }, [settings]) // oxlint-disable-line react-hooks/exhaustive-deps
  const settingsQuery = useSettings()
  const customStatuses = settingsQuery.data?.stati_studio as CustomStudyStatus[] | undefined
  const currentStatus = status ?? 'da-imparare'
  const currentDef = resolveStudyStatus(currentStatus, customStatuses)
  const barOpen = open || settings
  const pinnedStatus = Boolean(onStatus && prefs.zenStatusPinned)
  const renderStatusButton = (pinned: boolean) => (
    <IconButton
      label={`Stato: ${currentDef.label} · S`}
      aria-label={`Stato: ${currentDef.label.toLocaleLowerCase('it')}`}
      icon={currentDef.icon}
      className={cn(
        currentDef.className,
        'size-7 min-w-7 [&_svg]:size-4',
        pinned && 'rt-zen-status',
        pinned && !barOpen && 'bg-background/80',
      )}
      onPointerEnter={pinned ? event => { if (event.pointerType === 'mouse') show() } : undefined}
      onPointerLeave={pinned ? event => {
        if (!(event.relatedTarget instanceof Element && bar.current?.contains(event.relatedTarget))) leave()
      } : undefined}
      onClick={onStatus}
      data-testid="zen-status"
    />
  )
  const flagLabel = pauseFlag
    ? pauseFlag.ready ? 'Pausa pronta · apri la bussola'
      : `${pauseFlag.left === 1 ? 'Manca 1 unità' : `Mancano ${pauseFlag.left} unità`} ${pauseFlag.seconds ? `alla pausa di ${formatPause(pauseFlag.seconds, 'minuti')}` : 'alla fine della sessione'}`
    : ''
  // La bandierina resta visibile anche con la barra chiusa, accanto allo stato, come lui.
  const renderFlag = (pinned: boolean) => pauseFlag && (
    <Tooltip content={flagLabel} describe={false}>{(trigger) => (
      <button {...trigger} type="button" onClick={pauseFlag.onOpen} aria-label={flagLabel}
        className={cn('inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-meta tabular-nums transition-colors',
          pauseFlag.ready ? 'rt-zen-pause bg-study-pause text-study-pause-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          pinned && 'rt-zen-flag', pinned && !barOpen && !pauseFlag.ready && 'bg-background/80')}
        style={pinned ? { left: 'calc(0.75rem + 2.25rem)' } : undefined}
        onPointerEnter={pinned ? event => { if (event.pointerType === 'mouse') show() } : undefined}
        onPointerLeave={pinned ? event => {
          if (!(event.relatedTarget instanceof Element && bar.current?.contains(event.relatedTarget))) leave()
        } : undefined}
        data-testid="zen-pause-flag" data-pause={pauseFlag.ready || undefined}>
        <FlagTriangleRight className={cn('size-4', pauseFlag.ready && 'fill-current')} aria-hidden />
        {!pauseFlag.ready && pauseFlag.left}
      </button>
    )}</Tooltip>
  )
  return <>
    <div className="rt-zen-hot" data-testid="zen-hot" aria-hidden />
    {pinnedStatus && renderStatusButton(true)}
    {pinnedStatus && renderFlag(true)}
    {timerStrip && <div className={cn('fixed inset-x-0 z-[38]', barOpen ? 'top-[52px]' : 'top-0')}>{timerStrip}</div>}
    {timerControl && <div className={cn('fixed right-2 z-[41] rounded-md bg-background/90', !barOpen && timerStrip ? 'top-6' : 'top-2')}>{timerControl}</div>}
    <div ref={bar} className={cn('rt-zen-bar flex items-center gap-2 bg-background px-3', timerControl && 'pr-[calc(var(--control-size)+1rem)]')} data-open={barOpen || undefined}
      data-testid="zen-bar" onPointerEnter={event => { if (event.pointerType === 'mouse') show() }}
      onPointerLeave={event => {
        if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.rt-zen-status, .rt-zen-flag'))) leave()
      }}
      onFocusCapture={show} onBlurCapture={leave}>
      {onStatus && (prefs.zenStatusPinned ? (
        <span className="size-7 min-w-7 shrink-0" aria-hidden />
      ) : renderStatusButton(false))}
      {pinnedStatus ? pauseFlag && <span className="h-7 w-12 shrink-0" aria-hidden /> : renderFlag(false)}
      <span className="min-w-0 flex-1 truncate text-meta text-muted-foreground">{title}</span>
      {splitControl}
      <IconButton label="Impostazioni zen" icon={SlidersHorizontal} aria-expanded={settings} onClick={() => onSettings(!settings)} />
      <IconButton label="Esci dalla modalità zen · Z" icon={X} onClick={onExit} />
    </div>
    <Modal open={settings} onClose={() => onSettings(false)} testId="zen-settings"
      title={<span className="inline-flex items-center gap-1.5">Impostazioni zen
        <Tooltip content="La maggior parte delle funzioni dello Studio è disponibile come scorciatoia. Clicca per aprire la guida.">{(trigger) => (
          <button {...trigger} type="button" aria-label="Scorciatoie dello Studio e della modalità zen"
            className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => { onSettings(false); openGuide('scorciatoie#studio') }} data-testid="zen-shortcuts-info">
            <Info className="size-4" aria-hidden />
          </button>
        )}</Tooltip></span>}
      className="max-md:mb-0 max-md:w-full max-md:rounded-b-none">
      <div className="mt-4 flex items-center justify-between gap-3">
        <span className="text-meta text-muted-foreground" id="zen-irlen-label">Sfondo Irlen</span>
        <div className="flex items-center gap-2" role="radiogroup" aria-labelledby="zen-irlen-label">
          {IRLEN_SWATCHES.map(({ value, label, color }) => (
            <Tooltip key={label} content={label} describe={false}>{(trigger) => (
              <button {...trigger} type="button" role="radio" aria-checked={irlen === value} aria-label={label}
                className={cn('relative size-7 rounded-full border transition-shadow',
                  irlen === value ? 'ring-2 ring-foreground ring-offset-2 ring-offset-card' : 'hover:ring-2 hover:ring-border hover:ring-offset-2 hover:ring-offset-card')}
                style={{ background: color }}
                data-testid={`zen-irlen-${value ?? 'off'}`}
                onClick={() => {
                  if (value !== null && irlen === null && prefs.irlenHighlightWarning && hasNonYellowHighlight) {
                    setShowWarning(true)
                  }
                  onIrlen(value)
                }}>
                {value === null && <span className="absolute inset-[5px] rotate-45 border-l border-muted-foreground/60" style={{ left: '50%' }} aria-hidden />}
              </button>
            )}</Tooltip>
          ))}
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3">
        <label htmlFor="zen-margins" className="text-meta text-muted-foreground">Margini</label>
        <div className="flex items-center gap-2.5">
          <input
            id="zen-margins"
            type="range"
            min={-1}
            max={ZEN_MARGINS_MAX}
            step={1}
            value={zenMargins ?? -1}
            onChange={(e) => {
              const val = Number(e.target.value)
              setZenMargins(val < 0 ? null : val)
            }}
            className="w-32 accent-accent-foreground"
          />
          <span className="w-20 text-right text-meta tabular-nums text-foreground" data-testid="zen-margins-value">
            {zenMargins === null ? 'Automatici' : `${zenMargins}%`}
          </span>
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3">
        <label htmlFor="zen-status-pinned" className="text-meta text-muted-foreground">
          Stato dell&apos;unità sempre visibile
        </label>
        <Switch
          id="zen-status-pinned"
          label="Stato dell'unità sempre visibile"
          checked={prefs.zenStatusPinned}
          onChange={(zenStatusPinned) => setPrefs({ ...prefs, zenStatusPinned })}
        />
      </div>
    </Modal>
    <IrlenWarningModal
      open={showWarning}
      onClose={() => setShowWarning(false)}
      onDismiss={(dontShowAgain) => {
        if (dontShowAgain) setPrefs({ ...prefs, irlenHighlightWarning: false })
      }}
    />
  </>
}
