import { ChevronDown } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { Checkbox } from '@/components/ui/checkbox'
import { Tooltip } from '@/components/ui/tooltip'
import { useMenuPosition } from '@/lib/useMenuPosition'
import { cn } from '@/lib/utils'
import type { UnitSectionGroup } from './questionsPanelUtils'

export function UnitHierarchyList({
  sections,
  selectedUnitIds,
  onChange,
  countsByUnit,
  showCounts = false,
  className,
}: {
  sections: UnitSectionGroup[]
  selectedUnitIds: string[]
  onChange: (nextIds: string[]) => void
  countsByUnit?: Record<string, number>
  showCounts?: boolean
  className?: string
}) {
  const selectedSet = useMemo(() => new Set(selectedUnitIds), [selectedUnitIds])
  const allOrder = useMemo(
    () => sections.flatMap((s) => s.units.map((u) => u.unit_id)),
    [sections],
  )

  const applySelection = (nextSet: Set<string>) => {
    onChange(allOrder.filter((uid) => nextSet.has(uid)))
  }

  const toggleSection = (section: UnitSectionGroup) => {
    const unitIds = section.units.map((u) => u.unit_id)
    const allChecked = unitIds.length > 0 && unitIds.every((uid) => selectedSet.has(uid))
    const next = new Set(selectedSet)
    if (allChecked) {
      for (const uid of unitIds) next.delete(uid)
    } else {
      for (const uid of unitIds) next.add(uid)
    }
    applySelection(next)
  }

  const toggleUnit = (unitId: string) => {
    const next = new Set(selectedSet)
    if (next.has(unitId)) next.delete(unitId)
    else next.add(unitId)
    applySelection(next)
  }

  if (sections.length === 0) {
    return <p className="py-2 text-meta text-muted-foreground">Nessuna unità disponibile.</p>
  }

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {sections.map((section) => {
        const unitIds = section.units.map((u) => u.unit_id)
        const checkedCount = unitIds.filter((uid) => selectedSet.has(uid)).length
        const allChecked = unitIds.length > 0 && checkedCount === unitIds.length
        const indeterminate = checkedCount > 0 && !allChecked
        const sectionQuestionCount = showCounts
          ? section.units.reduce((acc, u) => acc + (countsByUnit?.[u.unit_id] ?? 0), 0)
          : 0

        return (
          <div key={section.id} className="flex flex-col gap-1">
            <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-meta font-semibold hover:bg-muted">
              <Checkbox
                label={`Sezione ${section.id}: ${section.title}`}
                checked={allChecked}
                indeterminate={indeterminate}
                onChange={() => toggleSection(section)}
                className="size-3.5"
              />
              <span className="min-w-0 flex-1 truncate">
                {section.id}. {section.title}
              </span>
              {showCounts && (
                <span className="shrink-0 tabular-nums font-normal text-muted-foreground">
                  {sectionQuestionCount}
                </span>
              )}
            </label>
            <ul className="flex flex-col gap-0.5 pl-4" aria-label={`Unità sezione ${section.id}`}>
              {section.units.map((u) => {
                const checked = selectedSet.has(u.unit_id)
                const count = countsByUnit?.[u.unit_id] ?? 0
                return (
                  <li key={u.unit_id}>
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-meta hover:bg-muted">
                      <Checkbox
                        label={`${u.unit_id} ${u.title}`}
                        checked={checked}
                        onChange={() => toggleUnit(u.unit_id)}
                        className="size-3.5"
                      />
                      <span className="shrink-0 font-mono text-muted-foreground">{u.unit_id}</span>
                      <span className="min-w-0 flex-1 truncate">{u.title}</span>
                      {showCounts && (
                        <span className="shrink-0 tabular-nums text-muted-foreground">{count}</span>
                      )}
                    </label>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

export function UnitPickerPopover({
  sections,
  selectedUnitIds,
  onChange,
  triggerLabel,
  triggerAriaLabel,
  triggerContent,
  triggerClassName,
  active = false,
  disabled = false,
  countsByUnit,
  showCounts = false,
  testId,
  onBeforeOpen,
}: {
  sections: UnitSectionGroup[]
  selectedUnitIds: string[]
  onChange: (nextIds: string[]) => void
  triggerLabel?: string
  triggerAriaLabel: string
  triggerContent?: ReactNode
  triggerClassName?: string
  active?: boolean
  disabled?: boolean
  countsByUnit?: Record<string, number>
  showCounts?: boolean
  testId?: string
  onBeforeOpen?: () => void
}) {
  const [open, setOpen] = useState(false)
  const popoverId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const position = useMenuPosition(open, rootRef, panelRef)

  const allUnitIds = useMemo(
    () => sections.flatMap((s) => s.units.map((u) => u.unit_id)),
    [sections],
  )

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (
        !rootRef.current?.contains(event.target as Node) &&
        !panelRef.current?.contains(event.target as Node)
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        rootRef.current?.querySelector('button')?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        disabled={disabled}
        aria-label={triggerAriaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        data-testid={testId}
        onClick={() => {
          if (!open) onBeforeOpen?.()
          setOpen((v) => !v)
        }}
        className={cn(
          'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-meta transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
          active
            ? 'border-primary bg-primary/10 font-medium text-foreground'
            : 'border-border bg-card text-foreground hover:bg-muted',
          triggerClassName,
        )}
      >
        {triggerContent ?? (
          <>
            <span>{triggerLabel}</span>
            <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
          </>
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={popoverId}
            role="dialog"
            aria-label={triggerAriaLabel}
            style={position.style}
            data-testid={testId ? `${testId}-popover` : 'unit-picker-popover'}
            className="fixed z-50 flex max-h-[min(22rem,calc(100dvh-2rem))] w-72 max-w-[calc(100vw-1rem)] flex-col gap-2 rounded-lg border bg-card p-2.5 text-body shadow-panel"
          >
            <div className="flex items-center justify-between gap-2 border-b pb-1.5 text-meta">
              <span className="tabular-nums text-muted-foreground">
                {selectedUnitIds.length}/{allUnitIds.length}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onChange(allUnitIds)}
                  className="font-medium text-link hover:underline"
                >
                  Seleziona tutte
                </button>
                <button
                  type="button"
                  onClick={() => onChange([])}
                  className="font-medium text-link hover:underline"
                >
                  Nessuna
                </button>
              </div>
            </div>
            <div className="min-h-0 overflow-y-auto pr-0.5">
              <UnitHierarchyList
                sections={sections}
                selectedUnitIds={selectedUnitIds}
                onChange={onChange}
                countsByUnit={countsByUnit}
                showCounts={showCounts}
              />
            </div>
          </div>,
          position.host,
        )}
    </div>
  )
}

export function InteractiveUnitStrip({
  units,
  selectedUnitIds,
  onChange,
  interactive,
  disabled = false,
}: {
  units: { unit_id: string; title: string }[]
  selectedUnitIds: string[]
  onChange: (nextIds: string[]) => void
  interactive: boolean
  disabled?: boolean
}) {
  const selectedSet = useMemo(() => new Set(selectedUnitIds), [selectedUnitIds])
  const lastAnchorRef = useRef<number | null>(null)
  const dragRef = useRef<{ startIndex: number; lastIndex: number; moved: boolean } | null>(null)
  const suppressNextClickRef = useRef(false)
  const stripRef = useRef<HTMLDivElement>(null)

  const selectRange = useCallback(
    (from: number, to: number, mergeWithExisting: boolean) => {
      const start = Math.min(from, to)
      const end = Math.max(from, to)
      const rangeIds = units.slice(start, end + 1).map((u) => u.unit_id)
      const next = mergeWithExisting ? new Set(selectedUnitIds) : new Set<string>()
      for (const uid of rangeIds) next.add(uid)
      onChange(units.map((u) => u.unit_id).filter((uid) => next.has(uid)))
    },
    [units, selectedUnitIds, onChange],
  )

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (!dragRef.current || !interactive || disabled) return
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-strip-index]')
      if (!target || !stripRef.current?.contains(target)) return
      const idx = Number(target.dataset.stripIndex)
      if (!Number.isInteger(idx) || idx === dragRef.current.lastIndex) return
      dragRef.current.moved = true
      dragRef.current.lastIndex = idx
      selectRange(dragRef.current.startIndex, idx, false)
    }
    const onPointerUp = () => {
      if (!dragRef.current) return
      if (dragRef.current.moved) {
        lastAnchorRef.current = dragRef.current.lastIndex
        suppressNextClickRef.current = true
        setTimeout(() => {
          suppressNextClickRef.current = false
        }, 0)
      }
      dragRef.current = null
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }, [interactive, disabled, selectRange])

  const handleTickClick = (index: number, shiftKey: boolean) => {
    if (!interactive || disabled) return
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    if (shiftKey && lastAnchorRef.current !== null) {
      selectRange(lastAnchorRef.current, index, true)
      lastAnchorRef.current = index
      return
    }
    const uid = units[index].unit_id
    const next = new Set(selectedUnitIds)
    if (next.has(uid)) next.delete(uid)
    else next.add(uid)
    onChange(units.map((u) => u.unit_id).filter((id) => next.has(id)))
    lastAnchorRef.current = index
  }

  return (
    <div
      ref={stripRef}
      role="group"
      aria-label="Striscia delle unità"
      data-testid="generate-unit-strip"
      className="flex min-h-[28px] min-w-0 flex-1 select-none items-center gap-0.5 rounded-md border bg-muted/20 px-1.5"
    >
      {units.map((unit, index) => {
        const included = !interactive || selectedSet.has(unit.unit_id)
        const hint = `${unit.unit_id} ${unit.title}`
        return (
          <Tooltip key={unit.unit_id} content={hint}>
            {(props) => (
              <button
                {...props}
                type="button"
                disabled={!interactive || disabled}
                aria-label={hint}
                aria-pressed={interactive ? selectedSet.has(unit.unit_id) : true}
                data-strip-index={index}
                data-state={included ? 'included' : 'excluded'}
                onPointerDown={(e) => {
                  props.onPointerDown()
                  if (!interactive || disabled || e.button !== 0) return
                  dragRef.current = { startIndex: index, lastIndex: index, moved: false }
                }}
                onPointerEnter={() => {
                  if (!dragRef.current || !interactive || disabled) return
                  if (index !== dragRef.current.startIndex || dragRef.current.moved) {
                    dragRef.current.moved = true
                    dragRef.current.lastIndex = index
                    selectRange(dragRef.current.startIndex, index, false)
                  }
                }}
                onClick={(e) => handleTickClick(index, e.shiftKey)}
                className={cn(
                  'h-2.5 min-w-0 flex-1 rounded-xs border transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  included
                    ? interactive
                      ? 'border-accent-foreground bg-accent-foreground'
                      : 'border-accent-foreground/40 bg-accent-foreground/40'
                    : 'border-border bg-background hover:border-accent-foreground/60',
                  !interactive && 'cursor-default',
                )}
              />
            )}
          </Tooltip>
        )
      })}
    </div>
  )
}
