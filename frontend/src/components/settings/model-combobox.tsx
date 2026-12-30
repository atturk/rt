import { Check, Thermometer } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import type { CatalogModel } from '@/api/settings'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** Voce del menu: un modello del catalogo, o una variante batch della stessa connessione. */
export type ModelOption = Pick<CatalogModel, 'id' | 'name'> &
  Partial<Pick<CatalogModel, 'prompt_price' | 'recommended' | 'supports_temperature'>> & { batch?: boolean }

function formatTokenPrice(price: number | null | undefined): string | null {
  if (price == null || !Number.isFinite(price)) return null
  const formatted = price >= 10 ? price.toFixed(2) : Number(price.toFixed(4)).toString()
  return `$${formatted} / M token`
}

/** Campo modello con menu curato (nome, ID, Consigliato, prezzo, temperatura): configurazione guidata e Modelli e connessioni. */
export function ModelCombobox({
  id,
  ariaLabel,
  items,
  value,
  selectedModel,
  onInputChange,
  onSelect,
  onBlur,
  freeField = false,
  loading = false,
  disabled = false,
  placeholder = 'Cerca o scegli un modello…',
  size = 'lg',
  trailing,
  temperatureColumn = false,
}: {
  id: string
  ariaLabel?: string
  items: ModelOption[]
  value: string
  selectedModel: string
  onInputChange: (text: string) => void
  onSelect: (modelId: string) => void
  /** Il focus è uscito dal campo e dal menu. */
  onBlur?: () => void
  freeField?: boolean
  loading?: boolean
  disabled?: boolean
  placeholder?: string
  size?: 'md' | 'lg'
  /** Controllo dentro il campo, a destra (es. il termometro della fase). */
  trailing?: ReactNode
  temperatureColumn?: boolean
}) {
  const listboxId = useId()
  const activeOption = useRef<HTMLLIElement>(null)
  const [open, setOpen] = useState(false)
  const [typing, setTyping] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const query = typing ? value.trim().toLowerCase() : ''
  const filtered = items
    .filter((item) => !query || item.id.toLowerCase().includes(query) || item.name.toLowerCase().includes(query))
    .slice(0, 50)
  const clampedActive = filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : -1

  useLayoutEffect(() => {
    if (open) activeOption.current?.scrollIntoView?.({ block: 'nearest' })
  }, [open, clampedActive])

  function choose(modelId: string) {
    onSelect(modelId)
    setTyping(false)
    setOpen(false)
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIndex(0)
      } else if (filtered.length > 0) {
        setActiveIndex((i) => (i + 1) % filtered.length)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIndex(Math.max(0, filtered.length - 1))
      } else if (filtered.length > 0) {
        setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length)
      }
    } else if (e.key === 'Enter') {
      if (open && clampedActive >= 0 && filtered[clampedActive]) {
        e.preventDefault()
        choose(filtered[clampedActive].id)
      } else if (freeField && value.trim()) {
        e.preventDefault()
        choose(value.trim())
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault()
        setOpen(false)
      }
    }
  }

  const showTemperature = temperatureColumn && filtered.some((item) => item.supports_temperature != null)

  return (
    <div
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false)
          setTyping(false)
          onBlur?.()
        }
      }}
    >
      <Input
        id={id}
        role="combobox"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && clampedActive >= 0 ? `${listboxId}-opt-${clampedActive}` : undefined}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className={cn('w-full', size === 'lg' ? 'h-11' : 'h-(--control-size)', trailing && 'pr-14')}
        value={value}
        disabled={disabled}
        placeholder={loading ? 'Carico i modelli…' : placeholder}
        onFocus={() => {
          if (disabled) return
          setOpen(true)
          // L'evidenziata parte dal modello scelto: altrimenti la prima voce sembra selezionata
          // insieme a quella con la spunta.
          setActiveIndex(Math.max(0, filtered.findIndex((item) => item.id === selectedModel)))
        }}
        onClick={() => {
          if (!disabled) setOpen(true)
        }}
        onChange={(e) => {
          setTyping(true)
          setOpen(true)
          setActiveIndex(0)
          onInputChange(e.target.value)
        }}
        onKeyDown={handleKeyDown}
      />
      {trailing && <div className="absolute inset-y-0 right-1 flex items-center">{trailing}</div>}
      {open && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel ?? 'Modelli'}
          className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border bg-card p-1 shadow-panel"
        >
          {loading && filtered.length === 0 && (
            <li className="px-3 py-2 text-meta text-muted-foreground">Caricamento elenco modelli…</li>
          )}
          {!loading && filtered.length === 0 && (
            <li className="px-3 py-2 text-meta text-muted-foreground">
              {freeField ? 'Nessun modello in elenco: premi Invio per usare questo ID.' : 'Nessun modello trovato.'}
            </li>
          )}
          {filtered.map((item, idx) => {
            const isActive = idx === clampedActive
            const isSelected = item.id === selectedModel
            const priceLabel = formatTokenPrice(item.prompt_price)
            return (
              <li
                key={item.id}
                ref={isActive ? activeOption : undefined}
                id={`${listboxId}-opt-${idx}`}
                role="option"
                aria-selected={isActive}
                data-testid="model-option"
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => setActiveIndex(idx)}
                onClick={() => choose(item.id)}
                className={cn(
                  'flex cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-2 text-body',
                  isActive ? 'bg-muted text-foreground' : 'hover:bg-muted/60',
                )}
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {isSelected && <Check className="size-3.5 shrink-0 text-link" aria-hidden />}
                    <span className="truncate font-medium">{item.name}</span>
                    {item.recommended && <Badge tone="success">Consigliato</Badge>}
                    {item.batch && <Badge tone="warning">batch −50% · entro 24 h</Badge>}
                  </span>
                  {item.name !== item.id && <span className="truncate text-meta text-muted-foreground">{item.id}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {priceLabel && <span className="text-meta tabular-nums text-muted-foreground">{priceLabel}</span>}
                  {showTemperature && (
                    <Tooltip content={item.supports_temperature ? 'Usa la temperatura' : 'Non usa la temperatura'} disabled={item.supports_temperature == null} describe={false}>
                      {trigger => <span
                        {...trigger}
                        role="img"
                        aria-hidden={item.supports_temperature == null}
                        className={cn(
                          'flex size-4 items-center justify-center',
                          item.supports_temperature === false ? 'text-muted-foreground/30' : 'text-muted-foreground',
                          item.supports_temperature == null && 'invisible',
                        )}
                        aria-label={item.supports_temperature ? 'Usa la temperatura' : 'Non usa la temperatura'}
                        data-testid="model-option-temperature"
                      >
                        <Thermometer className="size-4" aria-hidden />
                      </span>}
                    </Tooltip>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
