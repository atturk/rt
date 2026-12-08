import { Check, X } from 'lucide-react'

import { Checkbox } from '@/components/ui/checkbox'
import { Chip } from '@/components/ui/chip'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { UnitHierarchyList, UnitPickerPopover } from './UnitHierarchyPicker'
import type { OutcomeFilter, StatusFilter, UnitSectionGroup } from './questionsPanelUtils'

export function OutcomeFilterButtons({
  value,
  onChange,
}: {
  value: OutcomeFilter
  onChange: (next: OutcomeFilter) => void
}) {
  return (
    <div role="group" aria-label="Filtra per esito" className="inline-flex items-center gap-1">
      <Tooltip content="Solo corrette">
        {(trigger) => (
          <button
            {...trigger}
            type="button"
            aria-label="Solo corrette"
            aria-pressed={value === 'corretta'}
            onClick={() => onChange(value === 'corretta' ? null : 'corretta')}
            className={cn(
              'inline-flex size-7 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              value === 'corretta'
                ? 'border-success bg-success-soft text-success'
                : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <Check className="size-3.5" aria-hidden />
          </button>
        )}
      </Tooltip>
      <Tooltip content="Solo sbagliate">
        {(trigger) => (
          <button
            {...trigger}
            type="button"
            aria-label="Solo sbagliate"
            aria-pressed={value === 'sbagliata'}
            onClick={() => onChange(value === 'sbagliata' ? null : 'sbagliata')}
            className={cn(
              'inline-flex size-7 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              value === 'sbagliata'
                ? 'border-danger bg-danger-soft text-danger'
                : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        )}
      </Tooltip>
    </div>
  )
}

export function QuestionsFiltersBarA({
  statusFilter,
  onStatusChange,
  outcomeFilter,
  onOutcomeChange,
  sections,
  unitFilter,
  onUnitFilterChange,
  countsByUnit,
}: {
  statusFilter: StatusFilter
  onStatusChange: (value: StatusFilter) => void
  outcomeFilter: OutcomeFilter
  onOutcomeChange: (value: OutcomeFilter) => void
  sections: UnitSectionGroup[]
  unitFilter: string[]
  onUnitFilterChange: (unitIds: string[]) => void
  countsByUnit: Record<string, number>
}) {
  const unitChipLabel =
    unitFilter.length === 0
      ? 'Unità: tutte'
      : unitFilter.length === 1
        ? `Unità: ${unitFilter[0]}`
        : `Unità: ${unitFilter.length}`

  return (
    <div className="flex flex-wrap items-center justify-between gap-2" data-testid="questions-filters-compact">
      <div role="group" aria-label="Filtra per stato" className="flex flex-wrap items-center gap-1.5">
        {([
          ['tutte', 'Tutte'],
          ['pending', 'Da porre'],
          ['asked', 'Poste'],
        ] as const).map(([value, label]) => (
          <Chip
            key={value}
            size="sm"
            active={statusFilter === value}
            aria-pressed={statusFilter === value}
            onClick={() => onStatusChange(value)}
          >
            {label}
          </Chip>
        ))}
      </div>

      <div className="flex items-center gap-1.5">
        <OutcomeFilterButtons value={outcomeFilter} onChange={onOutcomeChange} />
        {sections.length > 0 && (
          <UnitPickerPopover
            sections={sections}
            selectedUnitIds={unitFilter}
            onChange={onUnitFilterChange}
            triggerLabel={unitChipLabel}
            triggerAriaLabel="Filtra per unità"
            active={unitFilter.length > 0}
            countsByUnit={countsByUnit}
            showCounts
            testId="unit-filter-chip"
          />
        )}
      </div>
    </div>
  )
}

export function QuestionsFiltersSidebarB({
  statusFilter,
  onStatusChange,
  statusCounts,
  outcomeFilter,
  onOutcomeChange,
  types,
  typeFilter,
  onTypeFilterChange,
  typeCounts,
  sections,
  unitFilter,
  onUnitFilterChange,
  countsByUnit,
}: {
  statusFilter: StatusFilter
  onStatusChange: (value: StatusFilter) => void
  statusCounts: { tutte: number; pending: number; asked: number }
  outcomeFilter: OutcomeFilter
  onOutcomeChange: (value: OutcomeFilter) => void
  types: { id: string; label: string }[]
  typeFilter: string[]
  onTypeFilterChange: (typeIds: string[]) => void
  typeCounts: Record<string, number>
  sections: UnitSectionGroup[]
  unitFilter: string[]
  onUnitFilterChange: (unitIds: string[]) => void
  countsByUnit: Record<string, number>
}) {
  const toggleType = (typeId: string) => {
    const next = typeFilter.includes(typeId)
      ? typeFilter.filter((t) => t !== typeId)
      : [...typeFilter, typeId]
    onTypeFilterChange(next)
  }

  return (
    <aside
      aria-label="Filtri"
      data-testid="questions-filters-sidebar"
      className="flex w-56 shrink-0 flex-col gap-4 border-r pr-3"
    >
      <div className="flex flex-col gap-1.5">
        <span className="text-meta font-semibold text-muted-foreground">Stato</span>
        <div role="group" aria-label="Filtra per stato" className="flex flex-wrap gap-1">
          {([
            ['tutte', `Tutte (${statusCounts.tutte})`],
            ['pending', `Da porre (${statusCounts.pending})`],
            ['asked', `Poste (${statusCounts.asked})`],
          ] as const).map(([value, label]) => (
            <Chip
              key={value}
              size="sm"
              active={statusFilter === value}
              aria-pressed={statusFilter === value}
              onClick={() => onStatusChange(value)}
            >
              {label}
            </Chip>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-meta font-semibold text-muted-foreground">Esito</span>
        <OutcomeFilterButtons value={outcomeFilter} onChange={onOutcomeChange} />
      </div>

      <div className="flex flex-col gap-1.5" role="group" aria-label="Filtra per tipo">
        <span className="text-meta font-semibold text-muted-foreground">Tipo</span>
        <ul className="flex flex-col gap-1">
          {types.filter((t) => (typeCounts[t.id] ?? 0) > 0 || typeFilter.includes(t.id)).map((t) => {
            const count = typeCounts[t.id] ?? 0
            const checked = typeFilter.includes(t.id)
            return (
              <li key={t.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-meta hover:bg-muted">
                  <Checkbox
                    label={t.label}
                    checked={checked}
                    onChange={() => toggleType(t.id)}
                    className="size-3.5"
                  />
                  <span className="min-w-0 flex-1 truncate">{t.label}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{count}</span>
                </label>
              </li>
            )
          })}
        </ul>
      </div>

      {sections.length > 0 && (
        <div className="flex flex-col gap-1.5" role="group" aria-label="Filtra per unità">
          <span className="text-meta font-semibold text-muted-foreground">Unità</span>
          <UnitHierarchyList
            sections={sections}
            selectedUnitIds={unitFilter}
            onChange={onUnitFilterChange}
            countsByUnit={countsByUnit}
            showCounts
          />
        </div>
      )}
    </aside>
  )
}

export function ActiveFilterChips({
  statusFilter,
  onClearStatus,
  outcomeFilter,
  onClearOutcome,
  typeFilter,
  types,
  onRemoveType,
  unitFilter,
  onRemoveUnit,
  onClearAll,
}: {
  statusFilter: StatusFilter
  onClearStatus: () => void
  outcomeFilter: OutcomeFilter
  onClearOutcome: () => void
  typeFilter: string[]
  types: { id: string; label: string }[]
  onRemoveType: (typeId: string) => void
  unitFilter: string[]
  onRemoveUnit: (unitId: string) => void
  onClearAll: () => void
}) {
  const hasAny =
    statusFilter !== 'tutte' ||
    outcomeFilter !== null ||
    typeFilter.length > 0 ||
    unitFilter.length > 0

  if (!hasAny) return null

  const typeName = (id: string) => types.find((t) => t.id === id)?.label ?? id

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="active-filter-chips">
      {statusFilter !== 'tutte' && (
        <RemovableChip
          label={statusFilter === 'pending' ? 'Da porre' : 'Poste'}
          onRemove={onClearStatus}
        />
      )}
      {outcomeFilter !== null && (
        <RemovableChip
          label={outcomeFilter === 'corretta' ? 'Solo corrette' : 'Solo sbagliate'}
          onRemove={onClearOutcome}
        />
      )}
      {typeFilter.map((tid) => (
        <RemovableChip
          key={`type-${tid}`}
          label={typeName(tid)}
          onRemove={() => onRemoveType(tid)}
        />
      ))}
      {unitFilter.map((uid) => (
        <RemovableChip
          key={`unit-${uid}`}
          label={`Unità ${uid}`}
          onRemove={() => onRemoveUnit(uid)}
        />
      ))}
      <button
        type="button"
        onClick={onClearAll}
        className="px-1.5 text-meta font-medium text-link hover:underline"
      >
        Azzera
      </button>
    </div>
  )
}

function RemovableChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border bg-muted/50 pl-2.5 pr-1 py-0.5 text-meta text-foreground">
      <span>{label}</span>
      <button
        type="button"
        aria-label={`Rimuovi filtro ${label}`}
        onClick={onRemove}
        className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  )
}
