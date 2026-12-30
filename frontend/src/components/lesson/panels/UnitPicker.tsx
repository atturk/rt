import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

import { cn } from '@/lib/utils'
import type { DocUnit } from './mediaGalleryUtils'

export interface UnitPickerProps {
  mode: 'add' | 'move'
  units: DocUnit[]
  /** Unità in cui l'immagine è già presente. */
  currentUnits: string[]
  /** Unità di partenza (obbligatoria in modalità sposta). */
  fromUnit?: string
  onSelect: (unitId: string) => void
  /** Chiamata in modalità aggiungi quando l'utente conferma un'unità in cui l'immagine è già presente. */
  onAlreadyPresent?: (unitId: string) => void
  onCancel: () => void
  className?: string
}

const MAX_SUGGESTIONS = 6

function filterUnitCandidates(
  units: DocUnit[],
  query: string,
  mode: 'add' | 'move',
  currentUnits: string[],
  fromUnit?: string,
): DocUnit[] {
  const currentSet = new Set(currentUnits)
  const pool =
    mode === 'add'
      ? units.filter((u) => !currentSet.has(u.id))
      : units.filter((u) => u.id !== fromUnit)

  const trimmed = query.trim()
  if (!trimmed) return pool

  const byPrefix = pool.filter((u) => u.id.startsWith(trimmed))
  if (byPrefix.length > 0) return byPrefix

  const needle = trimmed.toLowerCase()
  return pool.filter((u) => u.title.toLowerCase().includes(needle))
}

export function UnitPicker({
  mode,
  units,
  currentUnits,
  fromUnit,
  onSelect,
  onAlreadyPresent,
  onCancel,
  className,
}: UnitPickerProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [listStyle, setListStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  const [host, setHost] = useState<Element>(document.body)
  const inputRef = useRef<HTMLInputElement>(null)
  const navigated = useRef(false)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const onCancelRef = useRef(onCancel)
  const listId = useId()

  useEffect(() => {
    onCancelRef.current = onCancel
  }, [onCancel])

  const trimmed = query.trim()
  const exactUnit = useMemo(
    () => (trimmed ? units.find((u) => u.id === trimmed) : undefined),
    [units, trimmed],
  )
  const isAlreadyPresentAdd =
    mode === 'add' && Boolean(exactUnit) && currentUnits.includes(exactUnit!.id)
  const isSameMove = mode === 'move' && Boolean(exactUnit) && exactUnit!.id === fromUnit

  const filtered = useMemo(
    () => filterUnitCandidates(units, query, mode, currentUnits, fromUnit).slice(0, MAX_SUGGESTIONS),
    [units, query, mode, currentUnits, fromUnit],
  )

  const isInvalid = Boolean(trimmed) && filtered.length === 0 && !isAlreadyPresentAdd && !isSameMove
  const safeActiveIndex = filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : -1
  const listOpen = filtered.length > 0

  useEffect(() => {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== inputRef.current) {
      returnFocusRef.current = document.activeElement
    }
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (inputRef.current?.contains(target) || listRef.current?.contains(target)) return
      onCancelRef.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [])

  useLayoutEffect(() => {
    if (!listOpen) return
    const place = () => {
      const input = inputRef.current
      const list = listRef.current
      if (!input || !list) return
      setHost(input.closest('dialog') ?? document.body)
      const anchor = input.getBoundingClientRect()
      const margin = 8
      const width = Math.max(list.offsetWidth, 160)
      const height = list.offsetHeight
      const below = anchor.bottom + 4
      const above = anchor.top - 4 - height
      const fitsBelow = below + height <= window.innerHeight - margin
      const top = fitsBelow || above < margin
        ? Math.min(below, window.innerHeight - height - margin)
        : above
      const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin))
      setListStyle({
        top: Math.max(margin, top),
        left,
        minWidth: '160px',
        maxWidth: '240px',
      })
    }
    place()
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [listOpen, filtered.length])

  const commit = (unitId: string) => {
    if (mode === 'add' && currentUnits.includes(unitId)) {
      onAlreadyPresent?.(unitId)
      return
    }
    if (mode === 'move' && unitId === fromUnit) {
      onCancel()
      return
    }
    onSelect(unitId)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') navigated.current = true
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      if (filtered.length > 0) setActiveIndex((i) => (i + 1) % filtered.length)
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      if (filtered.length > 0) setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      if (!trimmed && !navigated.current) {
        returnFocusRef.current?.focus({ preventScroll: true })
        onCancel()
        return
      }
      if (isAlreadyPresentAdd && exactUnit) {
        onAlreadyPresent?.(exactUnit.id)
        return
      }
      if (isSameMove) {
        onCancel()
        return
      }
      if (safeActiveIndex >= 0 && filtered[safeActiveIndex]) {
        commit(filtered[safeActiveIndex].id)
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      returnFocusRef.current?.focus({ preventScroll: true })
      onCancel()
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      // Non far scattare "seleziona tutto" nella galleria mentre si modifica il campo.
      e.stopPropagation()
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={mode === 'add' ? "Aggiungi a un'unità" : `Sposta da ${fromUnit ?? ''}`}
        aria-expanded={listOpen}
        aria-controls={listOpen ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={listOpen && safeActiveIndex >= 0 ? `${listId}-opt-${safeActiveIndex}` : undefined}
        aria-invalid={isInvalid || undefined}
        autoComplete="off"
        spellCheck={false}
        value={query}
        placeholder={fromUnit ?? 'id'}
        aria-describedby={isInvalid ? `${listId}-error` : undefined}
        data-testid="unit-picker-input"
        onChange={(e) => {
          navigated.current = false
          setQuery(e.target.value)
          setActiveIndex(0)
        }}
        onKeyDown={handleKeyDown}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        className={cn(
          'h-5 max-md:h-(--control-size) w-[5.2ch] min-w-[3.1rem] shrink-0 rounded border bg-background px-1 font-mono text-[11px] leading-none text-foreground outline-none transition-colors',
          isInvalid
            ? 'border-danger focus-visible:ring-1 focus-visible:ring-danger'
            : 'border-ring focus-visible:ring-1 focus-visible:ring-ring',
          className,
        )}
      />
      {isInvalid && (
        <span id={`${listId}-error`} role="status" className="text-meta text-danger wrap-anywhere">
          Unità non trovata
        </span>
      )}
      {listOpen &&
        createPortal(
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Unità di destinazione"
            data-unit-picker-listbox
            data-testid="unit-picker-listbox"
            style={listStyle}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed z-[70] flex max-h-[calc(100dvh-1rem)] flex-col overflow-y-auto rounded-md border border-border bg-card py-1 text-meta shadow-panel"
          >
            {filtered.map((unit, index) => {
              const active = index === safeActiveIndex
              return (
                <li
                  key={unit.id}
                  id={`${listId}-opt-${index}`}
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation()
                    commit(unit.id)
                  }}
                  className={cn(
                    'flex max-md:min-h-(--control-size) cursor-pointer items-center gap-2 px-2 py-1 text-left transition-colors',
                    active ? 'bg-primary/15 text-foreground' : 'text-foreground hover:bg-muted',
                  )}
                >
                  <span className="shrink-0 font-mono text-[11px] font-semibold">{unit.id}</span>
                  {unit.title && (
                    <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                      {unit.title}
                    </span>
                  )}
                </li>
              )
            })}
          </ul>,
          host,
        )}
    </>
  )
}
