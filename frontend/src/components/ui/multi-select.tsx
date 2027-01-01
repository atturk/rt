import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

import { normalizeText } from '@/lib/lessonSearch'
import { cn } from '@/lib/utils'
import { Input } from './input'
import { pickerPanelClass, usePickerPopover } from './usePickerPopover'

export type MultiSelectOption = { value: string; label: string; count?: number }

/** Da quante voci in su compare la ricerca. */
const SEARCH_FROM = 9

/**
 * Menu a scelta multipla disegnato da RT: resta aperto mentre si spuntano le voci, i gruppi
 * sono separati da una riga. Nessuna voce spuntata vale «tutte» (`allLabel`).
 */
export function MultiSelect({ label, allLabel, groups, value, onChange, disabled, className, testId }: {
  label: string
  allLabel: string
  groups: MultiSelectOption[][]
  value: readonly string[]
  onChange: (value: string[]) => void
  disabled?: boolean
  className?: string
  testId?: string
}) {
  const { root, panel, open, style, host, id, setOpen, close } = usePickerPopover(true, !disabled)
  const [search, setSearch] = useState('')
  const searchField = useRef<HTMLInputElement>(null)
  const options = groups.flat()
  const searchable = options.length >= SEARCH_FROM
  const query = normalizeText(search.trim())
  const shown = groups
    .map(group => group.filter(option => !query || normalizeText(option.label).includes(query)))
    .filter(group => group.length > 0)
  const chosen = options.filter(option => value.includes(option.value))

  const ready = open && style.visibility !== 'hidden'
  useEffect(() => {
    if (!ready) return
    if (searchField.current) searchField.current.focus({ preventScroll: true })
    else panel.current?.querySelector<HTMLElement>('[role=option]')?.focus({ preventScroll: true })
  }, [ready, panel])

  const toggle = (option: string) =>
    onChange(value.includes(option) ? value.filter(item => item !== option) : [...value, option])

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'Tab') {
      close(true)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    if (event.target === searchField.current && (event.key === 'Home' || event.key === 'End')) return
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role=option]') ?? [])
    if (!items.length) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? (index + 1) % items.length : (index <= 0 ? items.length : index) - 1
    items[next].focus()
  }

  return (
    <div ref={root} className={cn('relative', className)}>
      <button
        type="button"
        data-menu-anchor=""
        data-testid={testId}
        aria-label={`${label}: ${chosen.length ? chosen.map(option => option.label).join(', ') : allLabel}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={() => {
          setSearch('')
          if (open) close()
          else setOpen(true)
        }}
        className={cn(
          'flex h-9 w-full cursor-pointer items-center gap-2 rounded-md border border-input bg-card pl-2.5 pr-2.5 text-left text-sm disabled:cursor-default disabled:opacity-60',
          'focus-visible:border-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{chosen.length ? chosen.map(option => option.label).join(', ') : allLabel}</span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {open && createPortal(
        <div ref={panel} id={id} role="presentation" style={style} onKeyDown={onKeyDown}
          className={cn(pickerPanelClass, 'max-h-[min(22rem,calc(100dvh-1rem))] w-max min-w-40 text-body')}>
          {searchable && (
            <Input ref={searchField} type="search" aria-label={`Cerca: ${label}`} placeholder="Cerca" value={search}
              className="mb-1" onChange={event => setSearch(event.target.value)} />
          )}
          <div role="listbox" aria-label={label} aria-multiselectable="true">
            {shown.map((group, index) => (
              <div key={group[0].value} role="group" className={cn(index > 0 && 'mt-1 border-t pt-1')}>
                {group.map(option => {
                  const checked = value.includes(option.value)
                  return (
                    <button key={option.value} type="button" role="option" aria-selected={checked} tabIndex={-1}
                      onClick={() => toggle(option.value)}
                      className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left wrap-anywhere hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                      <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-[4px] border',
                        checked ? 'border-accent-foreground bg-accent text-accent-foreground' : 'border-muted-foreground')}>
                        {checked && <Check className="size-3" />}
                      </span>
                      <span className="min-w-0 flex-1">{option.label}</span>
                      {option.count !== undefined && <span className="text-meta tabular-nums text-muted-foreground">{option.count}</span>}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          {shown.length === 0 && <p className="px-2.5 py-2 text-meta text-muted-foreground">Nessun risultato</p>}
        </div>,
        host,
      )}
    </div>
  )
}
