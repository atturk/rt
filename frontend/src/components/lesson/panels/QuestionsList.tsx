import {
  Check,
  CheckSquare,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  Clock,
  FolderTree,
  MoreHorizontal,
  Pencil,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type { RecallQuestionDetail, RecallTypeInfo } from '@/api/recall'
import { MathText } from '@/components/MathText'
import { Checkbox } from '@/components/ui/checkbox'
import { IconButton } from '@/components/ui/icon-button'
import { LinkMenuButton } from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { questionTypeId, typeLabel } from '@/lib/recall'
import { useMenuPosition } from '@/lib/useMenuPosition'
import { cn } from '@/lib/utils'
import {
  formatScores,
  groupQuestionsByUnit,
  questionMeta,
  resolveQuestionEsito,
  type UnitSectionGroup,
} from './questionsPanelUtils'

export type QuickSelectAction = 'all' | 'filtered' | 'wrong' | 'pending' | 'none'

function QuestionRowMenu({
  asked,
  onDelete,
  onEdit,
  onStatus,
}: {
  asked: boolean
  onDelete: () => void
  onEdit: () => void
  onStatus: (status: 'pending' | 'asked') => void
}) {
  return (
    <LinkMenuButton
      label="Azioni sulla domanda"
      icon={MoreHorizontal}
      className="shrink-0"
      buttonClassName="size-7 min-w-7"
      items={[
        { label: 'Modifica', icon: Pencil, onSelect: onEdit },
        {
          label: asked ? 'Segna da porre' : 'Segna come posta',
          icon: asked ? CircleDashed : CircleCheck,
          onSelect: () => onStatus(asked ? 'pending' : 'asked'),
        },
        { label: 'Elimina', icon: Trash2, className: 'text-danger', onSelect: onDelete },
      ]}
    />
  )
}

function SelectMenuButton({
  selectionMode,
  allCount,
  filteredCount,
  wrongCount,
  pendingCount,
  onEnterSelectionMode,
  onQuickSelect,
}: {
  selectionMode: boolean
  allCount: number
  filteredCount: number
  wrongCount: number
  pendingCount: number
  onEnterSelectionMode: () => void
  onQuickSelect: (action: QuickSelectAction) => void
}) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const position = useMenuPosition(open, rootRef, menuRef)

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
    const onPointerDown = (event: PointerEvent) => {
      if (
        !rootRef.current?.contains(event.target as Node) &&
        !menuRef.current?.contains(event.target as Node)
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
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
        if (items.length === 0) return
        event.preventDefault()
        const index = items.indexOf(document.activeElement as HTMLElement)
        const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next]?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const items: { action: QuickSelectAction; label: string }[] = [
    { action: 'all', label: `Tutte le domande (${allCount})` },
    { action: 'filtered', label: `Tutte quelle filtrate (${filteredCount})` },
    { action: 'wrong', label: `Tutte le sbagliate (${wrongCount})` },
    { action: 'pending', label: `Tutte quelle da porre (${pendingCount})` },
    { action: 'none', label: 'Nessuna' },
  ]

  return (
    <div ref={rootRef} className="relative">
      <IconButton
        label="Seleziona"
        icon={CheckSquare}
        active={selectionMode || open}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-testid="questions-select-btn"
        onClick={() => {
          onEnterSelectionMode()
          setOpen((v) => !v)
        }}
      />
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label="Seleziona domande"
            style={position.style}
            data-testid="questions-select-menu"
            className="fixed z-50 w-60 max-w-[calc(100vw-1rem)] rounded-lg border bg-card p-1.5 text-body shadow-panel"
          >
            {items.map((item) => (
              <button
                key={item.action}
                type="button"
                role="menuitem"
                onClick={() => {
                  onQuickSelect(item.action)
                  setOpen(false)
                }}
                className="flex min-h-9 w-full items-center rounded-md px-2.5 text-left text-meta hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                {item.label}
              </button>
            ))}
          </div>,
          position.host,
        )}
    </div>
  )
}

function EsitoBadge({ esito }: { esito: 'corretta' | 'sbagliata' | null }) {
  if (esito === 'corretta') {
    return (
      <span className="inline-flex shrink-0 items-center text-success" aria-label="Corretta" title="Corretta">
        <Check className="size-3.5" aria-hidden />
      </span>
    )
  }
  if (esito === 'sbagliata') {
    return (
      <span className="inline-flex shrink-0 items-center text-danger" aria-label="Sbagliata" title="Sbagliata">
        <X className="size-3.5" aria-hidden />
      </span>
    )
  }
  return null
}

function statusShortLabel(status: string): string {
  if (status === 'pending' || status === 'asked') return 'da porre'
  if (status === 'answered') return 'posta'
  if (status === 'discarded') return 'scartata'
  return status
}

export function QuestionsListHeader({
  listOpen,
  onToggleOpen,
  isSelectionMode,
  filteredCount,
  wide,
  groupByUnit,
  onToggleGroupByUnit,
  selectionMode,
  allCount,
  wrongCount,
  pendingCount,
  onEnterSelectionMode,
  onQuickSelect,
}: {
  listOpen: boolean
  onToggleOpen: () => void
  isSelectionMode: boolean
  filteredCount: number
  wide: boolean
  groupByUnit: boolean
  onToggleGroupByUnit: () => void
  selectionMode: boolean
  allCount: number
  wrongCount: number
  pendingCount: number
  onEnterSelectionMode: () => void
  onQuickSelect: (action: QuickSelectAction) => void
}) {
  return (
    <div className="mt-1 flex items-center justify-between gap-2">
      <button
        type="button"
        onClick={onToggleOpen}
        aria-expanded={listOpen}
        aria-controls="questions-list-body"
        data-testid="questions-list-toggle"
        className="flex min-w-0 items-center gap-1 text-left text-meta font-semibold uppercase tracking-[.05em] text-muted-foreground hover:text-foreground"
      >
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', !listOpen && '-rotate-90')} aria-hidden />
        {isSelectionMode
          ? `Domande della parte (${filteredCount})`
          : `Domande della lezione (${filteredCount})`}
      </button>
      {listOpen && (
        <div className="flex shrink-0 items-center gap-1">
          {!wide && !isSelectionMode && (
            <IconButton
              label="Raggruppa per unità"
              icon={FolderTree}
              active={groupByUnit}
              aria-pressed={groupByUnit}
              onClick={onToggleGroupByUnit}
              data-testid="questions-group-toggle"
            />
          )}
          <SelectMenuButton
            selectionMode={selectionMode}
            allCount={allCount}
            filteredCount={filteredCount}
            wrongCount={wrongCount}
            pendingCount={pendingCount}
            onEnterSelectionMode={onEnterSelectionMode}
            onQuickSelect={onQuickSelect}
          />
        </div>
      )}
    </div>
  )
}

export function QuestionsList({
  questions,
  sections,
  unitTitles,
  registry,
  pendingUnitIds,
  wide,
  groupByUnit,
  isSelectionMode,
  selectedUnits,
  selectionMode,
  selectedIds,
  onSelectedIdsChange,
  onEdit,
  onDelete,
  onStatus,
}: {
  questions: RecallQuestionDetail[]
  sections: UnitSectionGroup[]
  unitTitles?: Record<string, string>
  registry: RecallTypeInfo[]
  pendingUnitIds: Set<string>
  wide: boolean
  groupByUnit: boolean
  isSelectionMode: boolean
  selectedUnits?: string[]
  selectionMode: boolean
  selectedIds: Set<string>
  onSelectedIdsChange: (next: Set<string>) => void
  onEdit: (q: RecallQuestionDetail) => void
  onDelete: (questionId: string) => void
  onStatus: (questionId: string, status: 'pending' | 'asked') => void
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const lastClickedIndexRef = useRef<number | null>(null)
  const shiftPressedRef = useRef(false)

  const useGroupedA = !wide && groupByUnit && !isSelectionMode
  const groups = useMemo(
    () => (useGroupedA ? groupQuestionsByUnit(questions, sections, unitTitles) : []),
    [useGroupedA, questions, sections, unitTitles],
  )

  const orderedQuestions = useMemo(
    () => (useGroupedA ? groups.flatMap((g) => g.questions) : questions),
    [useGroupedA, groups, questions],
  )
  const indexById = useMemo(
    () => new Map(orderedQuestions.map((q, idx) => [q.id, idx])),
    [orderedQuestions],
  )

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleRowCheck = (questionId: string, checked: boolean) => {
    const idx = indexById.get(questionId)
    const next = new Set(selectedIds)
    if (shiftPressedRef.current && idx !== undefined && lastClickedIndexRef.current !== null) {
      const start = Math.min(lastClickedIndexRef.current, idx)
      const end = Math.max(lastClickedIndexRef.current, idx)
      for (const item of orderedQuestions.slice(start, end + 1)) {
        if (checked) next.add(item.id)
        else next.delete(item.id)
      }
    } else {
      if (checked) next.add(questionId)
      else next.delete(questionId)
    }
    shiftPressedRef.current = false
    if (idx !== undefined) lastClickedIndexRef.current = idx
    onSelectedIdsChange(next)
  }

  const handleUnitGroupToggle = (unitQuestions: RecallQuestionDetail[], checked: boolean) => {
    const next = new Set(selectedIds)
    for (const q of unitQuestions) {
      if (checked) next.add(q.id)
      else next.delete(q.id)
    }
    onSelectedIdsChange(next)
  }

  const renderRowA = (q: RecallQuestionDetail, hideUnit: boolean) => {
    const esito = resolveQuestionEsito(q)
    const scores = formatScores(q)
    const expanded = expandedIds.has(q.id)
    const meta = questionMeta(q, hideUnit, registry)
    const checked = selectedIds.has(q.id)

    return (
      <li key={q.id} className="flex items-start gap-2 py-2.5 first:pt-1">
        {selectionMode && (
          <div
            className="pt-0.5"
            onClick={(e) => {
              shiftPressedRef.current = e.shiftKey
            }}
          >
            <Checkbox
              label={`Seleziona domanda ${q.id}`}
              checked={checked}
              onChange={(nextChecked) => handleRowCheck(q.id, nextChecked)}
              className="size-3.5"
            />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1.5">
              {q.unit_ids.some((u) => pendingUnitIds.has(u)) && (
                <span
                  data-testid="unit-pending-marker"
                  title="Punto da verificare"
                  className="size-1.5 shrink-0 rounded-full bg-amber-500 ring-1 ring-background"
                />
              )}
              <span className="truncate">{meta}</span>
              {q.precedente && (
                <Tooltip content="Precedente all'ultima aggiunta di fonti">
                  {(trigger) => (
                    <span
                      {...trigger}
                      className="inline-flex shrink-0 items-center text-muted-foreground"
                      data-testid="question-precedente-icon"
                    >
                      <Clock className="size-3.5" aria-hidden />
                    </span>
                  )}
                </Tooltip>
              )}
            </span>
            <EsitoBadge esito={esito} />
          </div>
          <button
            type="button"
            onClick={() => toggleExpand(q.id)}
            aria-expanded={expanded}
            className="mt-0.5 block w-full text-left text-body focus-visible:outline-2 focus-visible:outline-ring rounded-sm"
          >
            <span className={cn(!expanded && 'line-clamp-3')}>
              <MathText text={q.question_text} />
            </span>
          </button>
          {expanded && q.type === 'vasta' && (q.punti?.length ?? 0) > 0 && (
            <ol className="mt-1.5 list-inside list-decimal space-y-0.5 text-meta text-muted-foreground" data-testid="question-punti-list">
              {q.punti!.map((p, i) => <li key={i}>{p}</li>)}
            </ol>
          )}
          {scores && (
            <p className="mt-0.5 text-meta text-muted-foreground" data-testid="question-scores">
              {scores}
            </p>
          )}
        </div>
        <QuestionRowMenu
          asked={q.status === 'answered'}
          onDelete={() => onDelete(q.id)}
          onEdit={() => onEdit(q)}
          onStatus={(status) => onStatus(q.id, status)}
        />
      </li>
    )
  }

  if (wide) {
    const allSelected = orderedQuestions.length > 0 && orderedQuestions.every((q) => selectedIds.has(q.id))
    const someSelected = orderedQuestions.some((q) => selectedIds.has(q.id))

    return (
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full table-fixed border-collapse text-left text-meta" data-testid="questions-list">
          <colgroup>
            <col className="w-7" />
            <col />
            <col className="w-20" />
            <col className="w-[4.5rem]" />
            <col className="w-11" />
            <col className="w-9" />
          </colgroup>
          <thead>
            <tr className="border-b bg-muted/40 text-muted-foreground">
              <th className="w-7 px-2 py-2">
                <Checkbox
                  label="Seleziona tutte le domande visibili"
                  checked={allSelected}
                  indeterminate={someSelected && !allSelected}
                  onChange={(checked) => handleUnitGroupToggle(orderedQuestions, checked)}
                  className="size-3.5"
                />
              </th>
              <th className="px-2 py-2 font-medium">Domanda</th>
              <th className="px-2 py-2 font-medium">Tipo</th>
              <th className="px-2 py-2 font-medium">Esito</th>
              <th className="px-1.5 py-2 font-medium">Unità</th>
              <th className="w-9 px-1.5 py-2 text-right font-medium">
                <span className="sr-only">Azioni</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {orderedQuestions.map((q) => {
              const checked = selectedIds.has(q.id)
              const esito = resolveQuestionEsito(q)
              const scores = formatScores(q)
              const expanded = expandedIds.has(q.id)
              const typeText = typeLabel(questionTypeId(q), registry)
              return (
                <tr key={q.id} className="hover:bg-muted/30">
                  <td
                    className="px-2 py-2 align-top"
                    onClick={(e) => {
                      shiftPressedRef.current = e.shiftKey
                    }}
                  >
                    <Checkbox
                      label={`Seleziona domanda ${q.id}`}
                      checked={checked}
                      onChange={(nextChecked) => handleRowCheck(q.id, nextChecked)}
                      className="mt-0.5 size-3.5"
                    />
                  </td>
                  <td className="px-2 py-2 align-top">
                    <div className="flex items-start gap-1.5">
                      {q.unit_ids.some((u) => pendingUnitIds.has(u)) && (
                        <span
                          data-testid="unit-pending-marker"
                          title="Punto da verificare"
                          className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500 ring-1 ring-background"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => toggleExpand(q.id)}
                        aria-expanded={expanded}
                        className="min-w-0 flex-1 text-left text-body focus-visible:outline-2 focus-visible:outline-ring rounded-sm"
                      >
                        <span className={cn('block break-words', !expanded && 'line-clamp-3')}>
                          <MathText text={q.question_text} />
                        </span>
                      </button>
                      {q.precedente && (
                        <Tooltip content="Precedente all'ultima aggiunta di fonti">
                          {(trigger) => (
                            <span
                              {...trigger}
                              className="mt-0.5 inline-flex shrink-0 items-center text-muted-foreground"
                              data-testid="question-precedente-icon"
                            >
                              <Clock className="size-3.5" aria-hidden />
                            </span>
                          )}
                        </Tooltip>
                      )}
                    </div>
                    {expanded && q.type === 'vasta' && (q.punti?.length ?? 0) > 0 && (
                      <ol className="mt-1.5 list-inside list-decimal space-y-0.5 text-meta text-muted-foreground" data-testid="question-punti-list">
                        {q.punti!.map((p, i) => <li key={i}>{p}</li>)}
                      </ol>
                    )}
                  </td>
                  <td className="px-2 py-2 align-top">
                    <span className="block truncate font-medium text-foreground">{typeText}</span>
                    <span className="block truncate text-muted-foreground">{statusShortLabel(q.status)}</span>
                  </td>
                  <td className="px-2 py-2 align-top">
                    <EsitoBadge esito={esito} />
                    {esito === null && <span className="text-muted-foreground">—</span>}
                    {scores?.split(' · ').map((part) => (
                      <span key={part} className="block truncate text-muted-foreground">{part}</span>
                    ))}
                  </td>
                  <td className="px-1.5 py-2 align-top font-mono text-muted-foreground">
                    <span className="block break-words">{q.unit_ids.join(', ')}</span>
                  </td>
                  <td className="px-1.5 py-1.5 text-right align-top">
                    <QuestionRowMenu
                      asked={q.status === 'answered'}
                      onDelete={() => onDelete(q.id)}
                      onEdit={() => onEdit(q)}
                      onStatus={(status) => onStatus(q.id, status)}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
  }

  if (useGroupedA) {
    return (
      <div className="flex flex-col gap-3" data-testid="questions-list">
        {groups.map((group) => {
          const allUnitChecked =
            group.questions.length > 0 && group.questions.every((q) => selectedIds.has(q.id))
          const someUnitChecked = group.questions.some((q) => selectedIds.has(q.id))
          return (
            <section key={group.unitId} className="flex flex-col gap-1" data-testid={`unit-group-${group.unitId}`}>
              <div className="flex items-center gap-2 border-b pb-1 text-meta font-semibold text-muted-foreground">
                {selectionMode && (
                  <Checkbox
                    label={`Seleziona tutte le domande dell'unità ${group.unitId}`}
                    checked={allUnitChecked}
                    indeterminate={someUnitChecked && !allUnitChecked}
                    onChange={(checked) => handleUnitGroupToggle(group.questions, checked)}
                    className="size-3.5"
                  />
                )}
                <span className="shrink-0 font-mono">{group.unitId}</span>
                <span className="min-w-0 flex-1 truncate">{group.title}</span>
                <span className="shrink-0 tabular-nums font-normal">{group.questions.length}</span>
              </div>
              <ul className="divide-y divide-border">
                {group.questions.map((q) => renderRowA(q, q.unit_ids.length <= 1))}
              </ul>
            </section>
          )
        })}
      </div>
    )
  }

  const hideUnit = Boolean(isSelectionMode && selectedUnits?.length === 1)
  return (
    <ul className="divide-y divide-border" data-testid="questions-list">
      {orderedQuestions.map((q) => renderRowA(q, hideUnit))}
    </ul>
  )
}
