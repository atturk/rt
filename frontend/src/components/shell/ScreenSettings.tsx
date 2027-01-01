import { RotateCcw, SlidersHorizontal, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { SettingsInfoButton, SettingsSelect } from '@/components/settings/ui'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { SlideToggle } from '@/components/ui/slide-toggle'
import { Switch } from '@/components/ui/switch'
import { Tooltip } from '@/components/ui/tooltip'
import { useIsPhone } from '@/lib/phone'
import type { RsvpPreference } from '@/lib/studyPrefs'
import { LINE_HEIGHT_MAX, LINE_HEIGHT_MIN, STUDY_FONTS, STUDY_TEXT_SCALE_MAX, STUDY_TEXT_SCALE_MIN, ZEN_MARGINS_MAX, studyFontAvailable, type ScreenText, type StudyFont } from '@/lib/studyText'
import { cn } from '@/lib/utils'

/** Quanto resta scoperto il testo dopo l'ultimo tocco. */
const PEEK_MS = 1000

type Peek = { row: string | null; touch: (row: string, held: boolean) => void }
const PeekContext = createContext<Peek>({ row: null, touch: () => undefined })

/** Il pulsante delle impostazioni di una schermata: sempre l'ultimo a destra nella barra. */
export function ScreenSettingsButton({ label = 'Impostazioni di questa schermata', open, onToggle, dot, testId, disabled }: {
  disabled?: boolean; label?: string; open: boolean; onToggle: () => void; dot?: boolean; testId?: string
}) {
  return <IconButton label={label} icon={SlidersHorizontal} active={open} aria-expanded={open} onClick={onToggle}
    data-screen-settings-toggle data-testid={testId} disabled={disabled}
    badge={dot ? <span className="absolute right-1 top-1 size-2 rounded-full bg-(--acc) dark:bg-success" data-testid="screen-settings-dot" aria-hidden /> : undefined} />
}

/**
 * Impostazioni di una schermata: pannello a destra sotto la barra che stringe il contenuto
 * (`rt-screen-body`), foglio dal basso sul telefono. Le righe con `preview` cambiano il testo:
 * mentre si toccano il testo torna a tutta larghezza e resta visibile solo quella riga.
 */
export function ScreenSettings({ title, testId, onClose, onReset, footer, toolbar, actions, interactive = false, closeLabel = 'Chiudi le impostazioni', children }: {
  /** Pulsanti accanto alla chiusura e riga fissa sotto il titolo. */
  actions?: ReactNode; toolbar?: ReactNode; closeLabel?: string
  /** Il contenuto si usa insieme al pannello: toccarlo sul telefono non lo chiude. */
  interactive?: boolean
  title: string; testId: string; onClose: () => void; onReset?: () => void; footer?: ReactNode; children: ReactNode
}) {
  const ref = useRef<HTMLElement>(null)
  const phone = useIsPhone()
  const [row, setRow] = useState<string | null>(null)
  const held = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const later = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setRow(null), PEEK_MS)
  }, [])
  const touch = useCallback((id: string, hold: boolean) => {
    clearTimeout(timer.current)
    if (hold) held.current = true
    setRow(id)
    if (!held.current) later()
  }, [later])
  useEffect(() => {
    const release = () => {
      if (!held.current) return
      held.current = false
      later()
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      clearTimeout(timer.current)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [later])

  // Lo spazio si toglie al contenuto (`--screen-panel`), e si ridà mentre si guarda il testo.
  useLayoutEffect(() => {
    document.documentElement.dataset.screenPanel = row ? 'peek' : 'open'
  }, [row])
  useLayoutEffect(() => () => { delete document.documentElement.dataset.screenPanel }, [])

  const close = useCallback(() => {
    onClose()
    document.querySelector<HTMLElement>('[data-screen-settings-toggle]')?.focus()
  }, [onClose])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open], [role="dialog"], [role="menu"], [role="listbox"]')) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])
  useEffect(() => {
    if (!phone || interactive) return
    const outside = (event: PointerEvent) => {
      const target = event.target as Element
      if (!ref.current?.contains(target) && !target.closest('[data-screen-settings-toggle], dialog')) onClose()
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [phone, interactive, onClose])

  const peek = useMemo(() => ({ row, touch }), [row, touch])
  return (
    <PeekContext value={peek}>
      <aside ref={ref} aria-label={title} data-testid={testId} data-screen-settings data-phone={phone || undefined} data-peek={row ? '' : undefined}
        className="rt-screen-settings">
        <div className="rt-screen-settings-head flex shrink-0 items-center gap-1 py-2 pl-4 pr-2">
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold">{title}</h2>
          {actions}
          <IconButton label={closeLabel} icon={X} onClick={close} />
        </div>
        {toolbar}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pb-4">
          {children}
          {onReset && <ResetButton onReset={onReset} />}
        </div>
        {footer}
      </aside>
    </PeekContext>
  )
}

/** Due tocchi: il primo chiede conferma, così un clic di troppo non cancella le scelte. */
function ResetButton({ onReset }: { onReset: () => void }) {
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    if (!asking) return
    const timeout = setTimeout(() => setAsking(false), 4000)
    return () => clearTimeout(timeout)
  }, [asking])
  return <div className="rt-screen-settings-head px-4 pt-5">
    <Button variant="outline" size="sm" className="w-full" data-testid="screen-settings-reset"
      onClick={() => { if (asking) onReset(); setAsking(!asking) }}>
      <RotateCcw className="size-4" aria-hidden />{asking ? 'Conferma il ripristino' : 'Ripristina'}
    </Button>
  </div>
}

export function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return <section aria-labelledby={id}>
    <h3 id={id} className="rt-screen-settings-head px-4 pb-1 pt-4 text-meta font-semibold text-muted-foreground">{title}</h3>
    {children}
  </section>
}

type PanelRowProps = { /** Nome con cui la ricerca delle Impostazioni la trova. */ setting?: string; rowId?: string; preview?: boolean; className?: string; children: ReactNode }

/** Una riga del pannello; con `preview` mostra il testo mentre la si tocca. */
export function PanelRow({ setting, rowId, preview = false, className, children }: PanelRowProps) {
  const { row, touch } = useContext(PeekContext)
  return <div data-setting={setting} className={cn('rt-screen-settings-row flex flex-col gap-2 px-4 py-2.5 text-body', className)} data-peeking={(preview && row !== null && row === rowId) || undefined}
    onPointerDown={preview && rowId ? (event) => { if ((event.target as Element).matches('input[type="range"]')) touch(rowId, true) } : undefined}>
    {children}
  </div>
}

/** Identità della riga e avviso «sto cambiando il testo», da chiamare a ogni modifica. */
function usePreview(preview: boolean | undefined) {
  const rowId = useId()
  const { touch } = useContext(PeekContext)
  return { row: { rowId, preview }, changed: () => { if (preview) touch(rowId, false) } }
}

function Label({ id, label, info, htmlFor }: { id?: string; label: string; info?: ReactNode; htmlFor?: string }) {
  return <span className="flex min-w-0 flex-1 items-center gap-1">
    {htmlFor ? <label id={id} htmlFor={htmlFor}>{label}</label> : <span id={id}>{label}</span>}
    {info && <SettingsInfoButton label={label} info={info} />}
  </span>
}

export function PanelSwitch({ id, label, info, checked, onChange, preview, disabled, children }: {
  id: string; label: string; info?: ReactNode; checked: boolean; onChange: (on: boolean) => void; preview?: boolean; disabled?: boolean; children?: ReactNode
}) {
  const { row, changed } = usePreview(preview)
  return <PanelRow {...row} setting={label}>
    <div className="flex items-center justify-between gap-3">
      <Label label={label} info={info} htmlFor={id} />
      <Switch id={id} label={label} checked={checked} onChange={on => { changed(); onChange(on) }} disabled={disabled} />
    </div>
    {children}
  </PanelRow>
}

export function PanelRange({ id, label, info, value, min, max, step = 1, text, onChange, preview, valueTestId, ends }: {
  id: string; label: string; info?: ReactNode; value: number; min: number; max: number; step?: number
  /** Valore come si legge («20%», «Automatici»). */
  text: string; onChange: (value: number) => void; preview?: boolean; valueTestId?: string
  ends?: [string, string]
}) {
  const { row, changed } = usePreview(preview)
  return <PanelRow {...row} setting={label}>
    <div className="flex items-center justify-between gap-3">
      <Label label={label} info={info} htmlFor={id} />
      <span className="shrink-0 text-meta tabular-nums text-muted-foreground" data-testid={valueTestId}>{text}</span>
    </div>
    <input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={text}
      onChange={event => { changed(); onChange(Number(event.target.value)) }} className="w-full accent-accent-foreground" />
    {ends && <div className="flex justify-between text-meta text-muted-foreground" aria-hidden><span>{ends[0]}</span><span>{ends[1]}</span></div>}
  </PanelRow>
}

export function PanelChoice<T extends string | number>({ label, info, value, options, onChange, preview, testId, disabled, unavailable }: {
  label: string; info?: ReactNode; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; preview?: boolean; testId?: string; disabled?: boolean
  /** Scelta che adesso non si può fare. */
  unavailable?: T
}) {
  const { row, changed } = usePreview(preview)
  return <PanelRow {...row} setting={label}>
    <Label label={label} info={info} />
    <SlideToggle label={label} testId={testId} value={String(value)} disabled={disabled} options={options.map(([v, text]) => ({ value: String(v), label: text, disabled: v === unavailable }))}
      onChange={next => { const choice = options.find(([v]) => String(v) === next); if (choice) { changed(); onChange(choice[0]) } }} />
  </PanelRow>
}

export function PanelSelect<T extends string>({ id, label, info, value, options, onChange, preview, disabled }: {
  id: string; label: string; info?: ReactNode; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; preview?: boolean; disabled?: boolean
}) {
  const { row, changed } = usePreview(preview)
  return <PanelRow {...row} setting={label}>
    <div className="flex flex-col gap-2">
      <Label label={label} info={info} />
      <SettingsSelect id={id} value={value} disabled={disabled} className="w-full" aria-label={label} onChange={event => { changed(); onChange(event.target.value as T) }}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </SettingsSelect>
    </div>
  </PanelRow>
}

const IRLEN = [
  { value: null, label: 'Spenta', color: 'var(--background)' },
  { value: 'pesca', label: 'Pesca', color: '#f6dcc8' },
  { value: 'menta', label: 'Menta', color: '#d5eee2' },
  { value: 'pergamena', label: 'Pergamena', color: '#efe4c7' },
] as const

/** Sfondo Irlen: i colori, senza nomi (il nome è nel suggerimento). */
export function IrlenRow({ value, onChange, prefix }: { value: RsvpPreference['irlen']; onChange: (value: RsvpPreference['irlen']) => void; prefix: string }) {
  const id = useId()
  const { row, changed } = usePreview(true)
  return <PanelRow {...row} setting="Sfondo Irlen">
    <div className="flex items-center justify-between gap-3">
      <Label id={id} label="Sfondo Irlen" />
      <div className="flex items-center gap-2" role="radiogroup" aria-labelledby={id}>
        {IRLEN.map(({ value: option, label, color }) => (
          <Tooltip key={label} content={label} describe={false}>{(trigger) => (
            <button {...trigger} type="button" role="radio" aria-checked={value === option} aria-label={label}
              className={cn('relative size-7 rounded-full border transition-shadow',
                value === option ? 'ring-2 ring-foreground ring-offset-2 ring-offset-card' : 'hover:ring-2 hover:ring-border hover:ring-offset-2 hover:ring-offset-card')}
              style={{ background: color }} data-testid={`${prefix}-irlen-${option ?? 'off'}`} onClick={() => { changed(); onChange(option) }}>
              {option === null && <span className="absolute inset-[5px] rotate-45 border-l border-muted-foreground/60" style={{ left: '50%' }} aria-hidden />}
            </button>
          )}</Tooltip>
        ))}
      </div>
    </div>
  </PanelRow>
}

/** Margini, dimensione, interlinea e font del testo di una schermata. */
export function TextRows({ text, prefix }: { text: ScreenText; prefix: string }) {
  // Seravek e Avenir ci sono solo sul Mac: si mostrano i font installati, più quello salvato.
  const [available] = useState(() => new Set<StudyFont>(STUDY_FONTS.filter(([v]) => studyFontAvailable(v)).map(([v]) => v)))
  return <PanelSection title="Testo">
    <PanelRange preview id={`${prefix}-margins`} label="Margini" valueTestId={`${prefix}-margins-value`} min={-1} max={ZEN_MARGINS_MAX}
      value={text.margins ?? -1} text={text.margins === null ? 'Automatici' : `${text.margins}%`} onChange={v => text.setMargins(v < 0 ? null : v)} />
    <PanelRange preview id={`${prefix}-scale`} label="Dimensione" min={STUDY_TEXT_SCALE_MIN} max={STUDY_TEXT_SCALE_MAX} step={0.1}
      value={text.scale} text={`${Math.round(text.scale * 100)}%`} onChange={text.setScale} />
    <PanelRange preview id={`${prefix}-line`} label="Interlinea" min={LINE_HEIGHT_MIN} max={LINE_HEIGHT_MAX} step={0.05}
      value={text.line} text={text.line.toFixed(2).replace('.', ',')} onChange={text.setLine} />
    <PanelSelect preview id={`${prefix}-font`} label="Font" value={text.font} onChange={text.setFont}
      options={STUDY_FONTS.filter(([v]) => v === text.font || available.has(v)).map(([v, label]) => [v, label] as const)} />
  </PanelSection>
}
