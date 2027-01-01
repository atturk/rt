import { Brain, CircleCheck, CircleDashed, Trash2, X } from 'lucide-react'

import { IconButton } from '@/components/ui/icon-button'
import { SelectionBar } from '@/components/ui/selection-bar'

export function QuestionsBatchBar({
  selectedCount,
  busy,
  wide,
  onMarkPending,
  onMarkAsked,
  onReviewSelected,
  onDeleteSelected,
  onClearSelection,
}: {
  selectedCount: number
  busy: boolean
  wide: boolean
  onMarkPending: () => void
  onMarkAsked: () => void
  onReviewSelected: () => void
  onDeleteSelected: () => void
  onClearSelection: () => void
}) {
  if (selectedCount === 0) return null

  const countLabel = selectedCount === 1 ? '1 selezionata' : `${selectedCount} selezionate`

  const bar = (
    <SelectionBar count={countLabel}>
      <IconButton
        icon={CircleDashed}
        label="Segna da porre"
        disabled={busy}
        onClick={onMarkPending}
        data-testid="batch-mark-pending"
      />
      <IconButton
        icon={CircleCheck}
        label="Segna come poste"
        disabled={busy}
        onClick={onMarkAsked}
        data-testid="batch-mark-asked"
      />
      <IconButton
        icon={Brain}
        label="Ripassa solo queste"
        disabled={busy}
        onClick={onReviewSelected}
        data-testid="batch-review-selected"
      />
      <IconButton
        icon={Trash2}
        label="Elimina"
        disabled={busy}
        className="text-danger hover:text-danger"
        onClick={onDeleteSelected}
        data-testid="batch-delete"
      />
      <IconButton
        icon={X}
        label="Annulla selezione"
        onClick={onClearSelection}
        data-testid="batch-clear"
      />
    </SelectionBar>
  )

  return wide ? (
        <div className="flex items-center" data-testid="questions-batch-bar">
          {bar}
        </div>
      ) : (
        <div
          className="sticky bottom-3 z-20 flex justify-center animate-in fade-in slide-in-from-bottom-2 duration-150"
          data-testid="questions-batch-bar"
        >
          {bar}
        </div>
      )
}
