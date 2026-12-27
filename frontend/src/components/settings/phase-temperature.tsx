import { Thermometer } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

import { errorMessage } from '@/api/client'
import { useSetPhaseTemperature, type Settings } from '@/api/settings'
import { Tooltip } from '@/components/ui/tooltip'
import { useMenuPosition } from '@/lib/useMenuPosition'
import { cn } from '@/lib/utils'

type Phase = Settings['phases'][number]

const MAX = 1.5
const STEP = 0.05
const fmt = (v: number) => v.toFixed(2).replace(/0$/, '')

/** Termometro dentro il campo Modello: vuoto = consigliata della fase; il clic apre cursore e «Ripristina». */
export function PhaseTemperature({ phase }: { phase: Phase }) {
  const save = useSetPhaseTemperature()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<number | null>(phase.temperature ?? null)
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const position = useMenuPosition(open, root, panel)
  const panelId = useId()
  const sliderId = useId()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    if (!open) return
    panel.current?.querySelector<HTMLInputElement>('input[type=range]')?.focus({ preventScroll: true })
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false)
    }
    // Esc chiude anche quando il focus è uscito dal pannello (es. dopo «Ripristina», che sparisce)
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, position.host, position.style.visibility])
  useEffect(() => () => clearTimeout(timer.current), [])

  if (phase.job === 'enrichment_image' || !phase.model) return null

  const recommended = phase.recommended_temperature ?? null
  const custom = phase.temperature != null
  const label = custom
    ? `Temperatura ${fmt(phase.temperature!)}`
    : recommended != null ? `Temperatura: consigliata ${fmt(recommended)}` : 'Temperatura: predefinita del modello'

  if (phase.temperature_supported === false) {
    return (
      <Tooltip content="Questo modello non usa la temperatura" describe={false}>
        {(props) => (
          <span {...props} tabIndex={0} aria-label="Questo modello non usa la temperatura" className="flex size-7 items-center justify-center rounded text-muted-foreground/30" data-testid="phase-temperature-off">
            <Thermometer className="size-4" aria-hidden />
          </span>
        )}
      </Tooltip>
    )
  }

  const commit = (value: number | null) => {
    setDraft(value)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => save.mutate({ job: phase.job, temperature: value }), 400)
  }
  const close = () => {
    setOpen(false)
    root.current?.querySelector<HTMLButtonElement>('button[aria-haspopup]')?.focus({ preventScroll: true })
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }
  const shown = draft ?? recommended ?? 1

  return (
    <div ref={root} className="relative flex">
      <Tooltip content={label} describe={false} disabled={open}>
        {(props) => (
          <button
            {...props}
            type="button"
            aria-label={label}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            data-testid="phase-temperature"
            onClick={() => {
              if (!open) setDraft(phase.temperature ?? null)
              setOpen(!open)
            }}
            className={cn(
              'flex h-7 min-w-7 items-center justify-center gap-0.5 rounded px-1 text-meta tabular-nums text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
              (custom || open) && 'bg-muted font-medium text-link hover:text-link',
            )}
          >
            <Thermometer className="size-4" aria-hidden />
            {custom && <span>{fmt(phase.temperature!)}</span>}
          </button>
        )}
      </Tooltip>
      {open && createPortal(
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label="Temperatura"
          onKeyDown={onKeyDown}
          style={position.style}
          className="fixed z-50 flex w-64 flex-col gap-2.5 rounded-lg border bg-card p-3 text-body shadow-panel"
          data-testid="phase-temperature-panel"
        >
          <div className="flex items-center justify-between">
            <label htmlFor={sliderId} className="text-meta font-semibold text-foreground">Temperatura</label>
            <span className="rounded border px-2 py-0.5 text-meta tabular-nums text-foreground">{fmt(shown)}</span>
          </div>
          <div className="relative">
            <input
              id={sliderId}
              type="range"
              min={0}
              max={MAX}
              step={STEP}
              value={shown}
              onChange={(e) => commit(Number(e.target.value))}
              className="w-full accent-[var(--color-link)]"
            />
            {recommended != null && (
              <span aria-hidden className="pointer-events-none absolute -bottom-1 h-1.5 w-px bg-muted-foreground/60" style={{ left: `calc(${(recommended / MAX) * 100}% )` }} />
            )}
          </div>
          <div className="flex justify-between text-meta text-muted-foreground" aria-hidden>
            <span>0</span>
            <span>{fmt(MAX)}</span>
          </div>
          {draft != null && (
            <button type="button" className="self-end text-meta text-link hover:underline" onClick={() => {
              commit(null)
              panel.current?.querySelector<HTMLInputElement>('input[type=range]')?.focus({ preventScroll: true })
            }}>
              {recommended != null ? `Ripristina consigliata (${fmt(recommended)})` : 'Ripristina predefinita del modello'}
            </button>
          )}
          {save.isError && <p role="alert" className="text-meta text-danger">{errorMessage(save.error)}</p>}
        </div>, position.host,
      )}
    </div>
  )
}
