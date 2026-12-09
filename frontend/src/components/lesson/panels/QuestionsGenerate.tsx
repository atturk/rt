import { BookOpen, ChevronDown, Info, ListChecks, Sparkles } from 'lucide-react'
import type { FormEvent } from 'react'
import { Link } from 'react-router'

import type { RecallGenerateType, RecallType, RecallTypeInfo } from '@/api/recall'
import { QuestionTypeChips } from '@/components/recall/QuestionTypeChips'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { InteractiveUnitStrip, UnitPickerPopover } from './UnitHierarchyPicker'
import { formatUnits, type UnitSectionGroup } from './questionsPanelUtils'

export type RecallGenerationFeedback =
  | { kind: 'auth_error'; details?: string | null }
  | { kind: 'error'; message: string; details?: string | null }
  | { kind: 'empty' }

function InfoTooltipIcon({ label, content }: { label: string; content: string }) {
  return (
    <Tooltip content={content} openOnClick>
      {(trigger) => (
        <button
          type="button"
          aria-label={label}
          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          {...trigger}
        >
          <Info className="size-3.5" aria-hidden />
        </button>
      )}
    </Tooltip>
  )
}

function GenerationFeedbackRow({ feedback }: { feedback: RecallGenerationFeedback }) {
  if (feedback.kind === 'auth_error') {
    return (
      <p
        role="alert"
        data-testid="questions-generate-feedback"
        className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-meta text-danger"
      >
        <span>Chiave API scaduta o non valida</span>
        <span aria-hidden>·</span>
        <Link
          to="/impostazioni/modelli-connessioni"
          className="font-medium underline underline-offset-2 hover:no-underline"
        >
          Impostazioni &gt; Modelli e connessioni
        </Link>
      </p>
    )
  }
  if (feedback.kind === 'error') {
    return (
      <p
        role="alert"
        data-testid="questions-generate-feedback"
        className="mt-2 flex items-center gap-1.5 text-meta text-danger"
      >
        <span className="min-w-0 truncate">{feedback.message}</span>
        {feedback.details && feedback.details !== feedback.message && (
          <InfoTooltipIcon label="Dettagli dell'errore" content={feedback.details} />
        )}
      </p>
    )
  }
  return (
    <p
      role="status"
      data-testid="questions-generate-feedback"
      className="mt-2 flex items-center gap-1.5 text-meta text-muted-foreground"
    >
      <span>Nessuna domanda nuova</span>
      <InfoTooltipIcon
        label="Informazioni su nessuna domanda nuova"
        content="L'unità è già coperta dalle domande esistenti; si possono aggiungere direttive."
      />
    </p>
  )
}

export function QuestionsGenerate({
  lessonId,
  registry,
  globalType,
  onGlobalTypeChange,
  suggestions,
  advice,
  globalScope,
  onGlobalScopeChange,
  sections,
  pickedUnits,
  onPickedUnitsChange,
  globalInstructions,
  onGlobalInstructionsChange,
  onGlobalSubmit,
  isGenerating,
  wide,
  isSelectionMode,
  selectedUnits,
  onClearSelection,
  selectionTypes,
  partType,
  onPartTypeChange,
  partInstructions,
  onPartInstructionsChange,
  onPartSubmit,
  feedback,
}: {
  lessonId: number
  registry: RecallTypeInfo[]
  globalType: RecallGenerateType
  onGlobalTypeChange: (value: RecallGenerateType) => void
  suggestions: boolean
  advice: { type: RecallType; count: number; total: number }
  globalScope: 'all' | 'pick'
  onGlobalScopeChange: (scope: 'all' | 'pick') => void
  sections: UnitSectionGroup[]
  pickedUnits: string[]
  onPickedUnitsChange: (unitIds: string[]) => void
  globalInstructions: string
  onGlobalInstructionsChange: (value: string) => void
  onGlobalSubmit: (e: FormEvent) => void
  isGenerating: boolean
  wide: boolean
  isSelectionMode: boolean
  selectedUnits?: string[]
  onClearSelection?: () => void
  selectionTypes: RecallTypeInfo[]
  partType: RecallType
  onPartTypeChange: (value: RecallType) => void
  partInstructions: string
  onPartInstructionsChange: (value: string) => void
  onPartSubmit: (e: FormEvent) => void
  feedback?: RecallGenerationFeedback | null
}) {
  const feedbackNode = !isGenerating && feedback ? <GenerationFeedbackRow feedback={feedback} /> : null

  if (isSelectionMode && selectedUnits) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="text-meta text-muted-foreground">
            Filtro su: {formatUnits(selectedUnits)}
          </span>
          {onClearSelection && (
            <button
              type="button"
              onClick={onClearSelection}
              className="text-meta font-medium text-link hover:underline"
            >
              Mostra tutte le domande
            </button>
          )}
        </div>

        <form onSubmit={onPartSubmit} className="flex flex-col gap-2.5 rounded-lg border bg-card p-3">
          <p className="text-body font-semibold">
            Nuove domande su {formatUnits(selectedUnits)}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-meta text-muted-foreground">Tipo</span>
            <QuestionTypeChips lessonId={lessonId} types={selectionTypes} value={partType} onChange={onPartTypeChange} unit />
          </div>
          <div className="flex items-center gap-2">
            <Input
              value={partInstructions}
              onChange={(e) => onPartInstructionsChange(e.target.value)}
              placeholder="Direttive (facoltative)"
              aria-label="Istruzioni aggiuntive"
              className="h-8 flex-1 text-meta"
            />
            <Button
              type="submit"
              size="icon"
              title={isGenerating ? 'Generazione…' : 'Genera'}
              aria-label={isGenerating ? 'Generazione…' : 'Genera'}
              disabled={isGenerating}
              className="size-8 shrink-0"
            >
              <Sparkles aria-hidden />
            </Button>
          </div>
        </form>

        {isGenerating && (
          <div className="flex items-center gap-2.5 rounded-lg border bg-muted/30 p-2.5 text-meta" data-testid="part-generating-banner">
            <div className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-primary border-r-transparent" />
            <span className="flex-1">
              Genero domande su {formatUnits(selectedUnits)}…
            </span>
          </div>
        )}
        {feedbackNode}
      </div>
    )
  }

  const allUnits = sections.flatMap((s) => s.units)
  const totalUnits = allUnits.length
  const orderedPicked = allUnits.map((u) => u.unit_id).filter((uid) => pickedUnits.includes(uid))

  const generateDisabled =
    isGenerating ||
    (globalScope === 'pick' && orderedPicked.length === 0) ||
    (globalScope === 'all' &&
      globalType !== 'consigliato' &&
      registry.some((t) => t.id === globalType && t.custom && !t.available))

  const scopeControls = (
    <div className="flex min-w-0 items-center gap-1.5" data-testid="generate-scope-row">
      <div
        role="group"
        aria-label="Su"
        className="inline-flex shrink-0 overflow-hidden rounded-md border bg-card"
      >
        <Tooltip content="Tutta la lezione">
          {(trigger) => (
            <button
              {...trigger}
              type="button"
              aria-label="Tutta la lezione"
              aria-pressed={globalScope === 'all'}
              onClick={() => onGlobalScopeChange('all')}
              className={cn(
                'inline-flex size-7 items-center justify-center transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                globalScope === 'all'
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <BookOpen className="size-3.5" aria-hidden />
            </button>
          )}
        </Tooltip>
        <Tooltip content="Scegli le unità">
          {(trigger) => (
            <button
              {...trigger}
              type="button"
              aria-label="Scegli le unità"
              aria-pressed={globalScope === 'pick'}
              onClick={() => onGlobalScopeChange('pick')}
              className={cn(
                'inline-flex size-7 items-center justify-center border-l transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                globalScope === 'pick'
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <ListChecks className="size-3.5" aria-hidden />
            </button>
          )}
        </Tooltip>
      </div>

      {totalUnits > 0 && (
        <>
          <InteractiveUnitStrip
            units={allUnits}
            selectedUnitIds={orderedPicked}
            onChange={onPickedUnitsChange}
            interactive={globalScope === 'pick'}
            disabled={isGenerating}
          />
          <UnitPickerPopover
            sections={sections}
            selectedUnitIds={orderedPicked}
            onChange={onPickedUnitsChange}
            triggerAriaLabel="Scegli le unità dalla lista"
            triggerContent={
              <span className="tabular-nums">
                {globalScope === 'pick' ? `${orderedPicked.length}/${totalUnits}` : `${totalUnits}/${totalUnits}`}
              </span>
            }
            triggerClassName="h-7 shrink-0 px-2"
            active={globalScope === 'pick' && orderedPicked.length > 0}
            disabled={isGenerating || totalUnits === 0}
            testId="generate-unit-count"
            onBeforeOpen={() => {
              if (globalScope === 'all') onGlobalScopeChange('pick')
            }}
          />
        </>
      )}
    </div>
  )

  const directiveAndSubmit = (
    <div className={cn('flex items-center gap-1.5', wide && 'min-w-[14rem] flex-1')}>
      <Input
        id="q-instructions"
        value={globalInstructions}
        onChange={(e) => onGlobalInstructionsChange(e.target.value)}
        placeholder="Direttive (facoltative)"
        aria-label="Direttive (facoltative)"
        className="h-8 flex-1 text-meta"
      />
      <Button
        type="submit"
        size="icon"
        title={isGenerating ? 'Generazione in corso…' : 'Genera'}
        aria-label={isGenerating ? 'Generazione in corso…' : 'Genera'}
        disabled={generateDisabled}
        className="size-8 shrink-0"
      >
        <Sparkles aria-hidden />
      </Button>
    </div>
  )

  return (
    <div className="rounded-lg border bg-card px-3 py-2.5" data-testid="questions-generate">
      <details className="group">
        <summary className="flex cursor-pointer items-center justify-between text-body font-semibold">
          <span>Genera altre domande</span>
          <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <form
          onSubmit={onGlobalSubmit}
          className={cn(
            'mt-2.5',
            wide ? 'flex flex-wrap items-center gap-2' : 'flex flex-col gap-2',
          )}
        >
          <div className={cn(wide ? 'shrink-0' : undefined)}>
            <QuestionTypeChips
              lessonId={lessonId}
              types={registry}
              value={globalType}
              onChange={onGlobalTypeChange}
              suggested={suggestions && advice.count ? advice.type : null}
              hint={`Consigliato per ${advice.count} unità su ${advice.total}`}
              disabled={isGenerating}
              withConsigliato
            />
          </div>
          <div className={cn(wide ? 'min-w-[14rem] flex-1' : undefined)}>
            {scopeControls}
          </div>
          {directiveAndSubmit}
        </form>
      </details>
      {feedbackNode}
    </div>
  )
}
