import { Brain, Headphones, SlidersHorizontal, X } from 'lucide-react'
import { ChatSparkIcon } from './ChatSparkIcon'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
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
export function ZenHeader({
  title, settings, onSettings, onExit, irlen, onIrlen, hasNonYellowHighlight, status, onStatus,
  hasAudio, audioOpen, onToggleAudio, onReview, chatOpen, onToggleChat,
}: {
  title: string; settings: boolean; onSettings: (open: boolean) => void; onExit: () => void
  irlen: RsvpPreference['irlen']; onIrlen: (value: RsvpPreference['irlen']) => void
  hasNonYellowHighlight?: boolean
  status?: StudyStatus
  onStatus?: () => void
  hasAudio?: boolean
  audioOpen?: boolean
  onToggleAudio?: () => void
  onReview?: () => void
  chatOpen?: boolean
  onToggleChat?: () => void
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
  return <>
    <div className="rt-zen-hot" data-testid="zen-hot" aria-hidden />
    {pinnedStatus && renderStatusButton(true)}
    <div ref={bar} className="rt-zen-bar flex items-center gap-2 bg-background px-3" data-open={barOpen || undefined}
      data-testid="zen-bar" onPointerEnter={event => { if (event.pointerType === 'mouse') show() }}
      onPointerLeave={event => {
        if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.rt-zen-status'))) leave()
      }}
      onFocusCapture={show} onBlurCapture={leave}>
      {onStatus && (prefs.zenStatusPinned ? (
        <span className="size-7 min-w-7 shrink-0" aria-hidden />
      ) : renderStatusButton(false))}
      {onReview && (
        <IconButton
          label="Domande su questa unità · D"
          icon={Brain}
          className="size-7 min-w-7 [&_svg]:size-4"
          onClick={onReview}
          data-testid="zen-unit-questions-btn"
        />
      )}
      {hasAudio && onToggleAudio && (
        <IconButton
          label={audioOpen ? 'Chiudi player audio · P' : 'Player audio · P'}
          icon={Headphones}
          active={audioOpen}
          aria-expanded={audioOpen}
          className="size-7 min-w-7 [&_svg]:size-4"
          onClick={onToggleAudio}
          data-testid="zen-audio-player-btn"
        />
      )}
      {onToggleChat && (
        <IconButton
          label={chatOpen ? 'Chiudi chat · C' : 'Chat · C'}
          icon={ChatSparkIcon}
          active={chatOpen}
          aria-pressed={chatOpen}
          className="size-7 min-w-7 [&_svg]:size-4"
          onClick={onToggleChat}
          data-testid="zen-chat-btn"
        />
      )}
      <span className="min-w-0 flex-1 truncate text-meta text-muted-foreground">{title}</span>
      <IconButton label="Impostazioni zen" icon={SlidersHorizontal} aria-expanded={settings} onClick={() => onSettings(!settings)} />
      <IconButton label="Esci dalla modalità zen · Z" icon={X} onClick={onExit} />
    </div>
    <Modal open={settings} onClose={() => onSettings(false)} title="Impostazioni zen" testId="zen-settings"
      className="max-md:mb-0 max-md:w-full max-md:rounded-b-none">
      <p className="mb-2 mt-4 text-meta text-muted-foreground">Modalità Irlen</p>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Modalità Irlen">
        {([null, 'pesca', 'menta', 'pergamena'] as const).map(value => <Button key={value ?? 'off'} size="sm"
          variant={irlen === value ? 'outline' : 'ghost'} aria-pressed={irlen === value} onClick={() => {
            if (value !== null && irlen === null && prefs.irlenHighlightWarning && hasNonYellowHighlight) {
              setShowWarning(true)
            }
            onIrlen(value)
          }}>
          {value === null ? 'Spenta' : value === 'pesca' ? 'Pesca' : value === 'menta' ? 'Menta' : 'Pergamena'}
        </Button>)}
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
