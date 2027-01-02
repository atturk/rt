import { FlagTriangleRight, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Tooltip } from '@/components/ui/tooltip'
import { formatPause } from '@/api/studySessions'
import { IconButton } from '@/components/ui/icon-button'
import { ScreenSettingsButton } from '@/components/shell/ScreenSettings'
import { useRsvpPrefs } from '@/lib/studyPrefs'
import type { StudyStatus } from '@/api/studyProgress'
import { useSettings } from '@/api/settings'
import { resolveStudyStatus, type CustomStudyStatus } from './studyProgress'
import { cn } from '@/lib/utils'

/** La barra segue il mouse e il focus, mai lo scroll del testo. */
/** Bandierina della sessione nella barra zen: unità che mancano alla pausa, gialla a pausa pronta. */
export type ZenPauseFlag = { left: number; seconds: number | null; ready: boolean; onOpen: () => void }

export function ZenHeader({
  title, settings, onSettings, onExit, hideBar = false, status, onStatus, pauseFlag, timerControl, timerStrip, timerHeight = 0, timerWide = false, timerIcon = true, splitControl,
}: {
  title: string; settings: boolean; onSettings: (open: boolean) => void; onExit: () => void
  /** Con la barra chiusa non resta niente sullo schermo, neanche stato, bandierina e timer. */
  hideBar?: boolean
  status?: StudyStatus
  onStatus?: () => void
  pauseFlag?: ZenPauseFlag | null
  timerControl?: ReactNode
  timerStrip?: ReactNode
  timerHeight?: number
  /** Il pulsante del timer contiene anche i numeri. */
  timerWide?: boolean
  /** Spenta l'icona non occupa posto: resta solo il tasto T. */
  timerIcon?: boolean
  splitControl?: ReactNode
}) {
  const [prefs] = useRsvpPrefs()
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
  // A barra chiusa quello che resta in alto sta sotto la barra del timer, non sopra.
  const belowTimer = timerStrip ? timerHeight + 4 : 0
  const pinnedTop = !barOpen && belowTimer > 12 ? belowTimer : undefined
  const pinnedStatus = Boolean(onStatus && prefs.zenStatusPinned && !hideBar)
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
      style={pinned ? { top: pinnedTop } : undefined}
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
        style={pinned ? { left: 'calc(0.75rem + 2.25rem)', top: pinnedTop } : undefined}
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
    {timerStrip && (barOpen || !hideBar) && <div className={cn('fixed inset-x-0 z-[38]', barOpen ? 'top-[52px]' : 'top-0')}>{timerStrip}</div>}
    {/* Nascosto, non tolto: T deve funzionare anche a barra chiusa. */}
    {timerControl && <div className={cn('fixed right-2 z-[41] rounded-md bg-background/90', !barOpen && hideBar && 'invisible')} style={{ top: barOpen ? 8 : Math.max(8, belowTimer) }}>{timerControl}</div>}
    <div ref={bar} className={cn('rt-zen-bar flex items-center gap-2 bg-background px-3', timerControl && timerIcon && (timerWide ? 'pr-24' : 'pr-[calc(var(--control-size)+1rem)]'))} data-open={barOpen || undefined}
      data-testid="zen-bar" onPointerEnter={event => { if (event.pointerType === 'mouse') show() }}
      onPointerLeave={event => {
        if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.rt-zen-status, .rt-zen-flag'))) leave()
      }}
      onFocusCapture={show} onBlurCapture={leave}>
      {onStatus && (pinnedStatus ? (
        <span className="size-7 min-w-7 shrink-0" aria-hidden />
      ) : renderStatusButton(false))}
      {pinnedStatus ? pauseFlag && <span className="h-7 w-12 shrink-0" aria-hidden /> : renderFlag(false)}
      <span className="min-w-0 flex-1 truncate text-meta text-muted-foreground">{title}</span>
      {splitControl}
      <IconButton label="Esci dalla modalità zen · Z" icon={X} onClick={onExit} />
      <ScreenSettingsButton label="Impostazioni zen" open={settings} onToggle={() => onSettings(!settings)} />
    </div>
  </>
}
