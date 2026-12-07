import { UnitStrip } from './UnitStrip'
import { Brain, ChevronDown, CircleCheck, CircleDashed, CircleX, Clock, History, MoreHorizontal, Pencil, RotateCcw, Sparkles, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { errorMessage } from '@/api/client'
import { useIssues } from '@/api/hooks'
import { useJobs } from '@/api/jobs'
import { useRelevance } from '@/api/relevance'
import {
  useRecallTypes,
  BASE_RECALL_TYPES,
  type RecallTypeInfo,
  useDeleteQuestions,
  useGenerateRecall,
  useStudyLesson,
  useRecallHistory,
  useRecallQuestions,
  useRecallUnits,
  useRestorable,
  useRestoreQuestions,
  useQuestionStatus,
  useSelectRecallUnits,
  type RecallQuestionDetail,
  type RecallType,
  type RecallGenerateType,
} from '@/api/recall'
import { QuestionEditModal } from './QuestionEditModal'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { Chip } from '@/components/ui/chip'
import { IconButton } from '@/components/ui/icon-button'
import { LinkMenuButton } from '@/components/ui/menu'
import { MathText } from '@/components/MathText'
import { Modal } from '@/components/ui/modal'
import { Tooltip } from '@/components/ui/tooltip'
import { QuestionTypeChips } from '@/components/recall/QuestionTypeChips'
import { mostSuggested } from '@/lib/questionTypes'
import { questionTypeId, typeLabel } from '@/lib/recall'
import { isActive } from '@/lib/jobs'
import { cn } from '@/lib/utils'

function formatUnits(units: string[]): string {
  if (units.length === 0) return ''
  if (units.length === 1) return units[0]
  if (units.length === 2) return `${units[0]} e ${units[1]}`
  return `${units.slice(0, -1).join(', ')} e ${units[units.length - 1]}`
}

function formatRecallDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const thatDay = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const diffDays = Math.round((today.getTime() - thatDay.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays === 0) return 'oggi'
  if (diffDays === 1) return 'ieri'
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
}

function questionMeta(q: RecallQuestionDetail, hideUnit: boolean, types: RecallTypeInfo[]): string {
  const parts: string[] = [typeLabel(questionTypeId(q), types)]
  if (!hideUnit && q.unit_ids.length > 0) {
    parts.push(`unità ${q.unit_ids.join(', ')}`)
  }
  if (q.outcome === 'corretta') {
    parts.push('risposta corretta')
  } else if (q.outcome === 'parziale') {
    parts.push('risposta parziale')
  } else if (q.outcome === 'sbagliata') {
    parts.push(q.status === 'asked' ? 'posta, sbagliata' : 'risposta sbagliata')
  } else if (q.status === 'pending') {
    parts.push('da porre')
  } else if (q.status === 'asked') {
    parts.push('posta')
  } else if (q.status === 'answered') {
    parts.push('risposta')
  } else if (q.status === 'discarded') {
    parts.push('scartata')
  }
  return parts.join(' · ')
}

function QuestionRowMenu({ asked, onDelete, onEdit, onStatus }: {
  /** La domanda è già stata posta (o risposta): il menu offre di rimetterla fra quelle da porre. */
  asked: boolean
  onDelete: () => void
  onEdit: () => void
  onStatus: (status: 'pending' | 'asked') => void
}) {
  // Menu in un portale: non resta tagliato in fondo al pannello che scorre.
  return (
    <LinkMenuButton
      label="Azioni sulla domanda"
      icon={MoreHorizontal}
      className="shrink-0"
      buttonClassName="size-7 min-w-7"
      items={[
        { label: 'Modifica', icon: Pencil, onSelect: onEdit },
        { label: asked ? 'Segna da porre' : 'Segna come posta', icon: asked ? CircleDashed : CircleCheck, onSelect: () => onStatus(asked ? 'pending' : 'asked') },
        { label: 'Elimina', icon: Trash2, className: 'text-danger', onSelect: onDelete },
      ]}
    />
  )
}

export function QuestionsPanel({
  lessonId,
  selectedUnits,
  selectedText,
  onSwitchToClassifier,
  onClearSelection,
}: {
  lessonId?: number
  selectedUnits?: string[]
  selectedText?: string
  onSwitchToClassifier?: () => void
  onClearSelection?: () => void
}) {
  const id = lessonId ?? 0
  const navigate = useNavigate()
  const registry = useRecallTypes(id).data ?? BASE_RECALL_TYPES
  const types = registry.map(t => ({ id: t.id, label: t.nome, plural: ({ quiz: "quiz", mirata: "mirate", vasta: "vaste" } as Record<string, string>)[t.id] ?? t.nome }))
  const selectionTypes = registry.filter(t => t.id !== "vasta")
  const questionsQuery = useRecallQuestions(id, false)
  const history = useRecallHistory(id)
  const recallUnits = useRecallUnits(id)
  const selectUnits = useSelectRecallUnits(id)
  const generate = useGenerateRecall(id)
  const deleteQuestions = useDeleteQuestions(id)
  const questionStatus = useQuestionStatus(id)
  const restorable = useRestorable(id, Boolean(lessonId))
  const restore = useRestoreQuestions(id)
  const jobs = useJobs({ lesson_id: id, limit: 10 })
  const relevance = useRelevance(id)
  const study = useStudyLesson(id).data
  const suggestions = study?.suggestions ?? false
  const selectedIds = new Set((recallUnits.data?.units ?? []).filter(u => u.selected).map(u => u.unit_id))
  const advice = mostSuggested((study?.units ?? []).filter(u => selectedIds.has(u.id)), registry)

  const issuesQuery = useIssues(id, Boolean(id))
  const pendingUnitIds = useMemo(() => new Set(
    (issuesQuery.data?.items ?? [])
      .filter(item => !item.decision || item.needs_reconfirmation)
      .map(item => String((item.issue as { unit_id?: string })?.unit_id || ''))
      .filter(Boolean)
  ), [issuesQuery.data])

  const [unitModalOpen, setUnitModalOpen] = useState(false)

  // Filtro tipo (solo vista normale)
  const [activeFilter, setActiveFilter] = useState<RecallType | null>(null)
  // Filtro stato: tutte, da porre, poste (4.2.2b3)
  const [statusFilter, setStatusFilter] = useState<'tutte' | 'pending' | 'asked'>('tutte')
  // Elenco contraibile
  const [listOpen, setListOpen] = useState(true)
  // Domanda aperta nel popup di modifica
  const [editing, setEditing] = useState<RecallQuestionDetail | null>(null)

  // Form generazione globale
  const [chosenGlobalType, setGlobalType] = useState<RecallGenerateType | null>(null)
  const globalType: RecallGenerateType = chosenGlobalType ?? (suggestions ? advice.type : 'quiz')
  const [globalScope, setGlobalScope] = useState<'all' | 'pick'>('all')
  const [pickedUnits, setPickedUnits] = useState<string[]>([])
  const [globalInstructions, setGlobalInstructions] = useState<string>('')

  // Form generazione su parte
  const [partType, setPartType] = useState<RecallType>('mirata')
  const [partInstructions, setPartInstructions] = useState<string>('')

  const isSelectionMode = Boolean(selectedUnits && selectedUnits.length > 0)
  const questionsList = questionsQuery.data?.questions

  const isGenerating =
    generate.isPending ||
    (jobs.data ?? []).some(
      (j) => isActive(j.state) && (j.type === 'recall_generate' || j.type === 'recall_batch') && j.lesson_id === id,
    )

  // Conteggio da porre e conteggio per tipo
  const counts = useMemo(() => {
    const byType: Record<RecallType, number> = {}
    let daPorre = 0
    for (const q of questionsList ?? []) {
      if (q.status !== 'discarded') {
        const key = registry.some(t => t.id === questionTypeId(q)) ? questionTypeId(q) : "_deleted"
        byType[key] = (byType[key] ?? 0) + 1
        const inPendingUnit = q.unit_ids.some(u => pendingUnitIds.has(u))
        if ((q.status === 'pending' || q.status === 'asked') && !inPendingUnit) daPorre++
      }
    }
    return { byType, daPorre }
  }, [questionsList, registry, pendingUnitIds])

  // Domande filtrate
  const filteredQuestions = useMemo(() => {
    return (questionsList ?? []).filter((q) => {
      if (q.status === 'discarded') return false
      if (isSelectionMode) {
        return q.unit_ids.some((u) => selectedUnits!.includes(u))
      }
      if (activeFilter && (registry.some(t => t.id === questionTypeId(q)) ? questionTypeId(q) : "_deleted") !== activeFilter) return false
      if (statusFilter === 'pending' && q.status !== 'pending') return false
      if (statusFilter === 'asked' && q.status !== 'asked' && q.status !== 'answered') return false
      return true
    }).sort((a, b) => Number(!registry.some(t => t.id === questionTypeId(a))) - Number(!registry.some(t => t.id === questionTypeId(b))))
  }, [questionsList, isSelectionMode, selectedUnits, activeFilter, statusFilter, registry])

  // Ultimo ripasso
  const lastRecallText = useMemo(() => {
    const answers = history.data?.answers ?? []
    if (answers.length === 0) return 'Nessun ripasso recente'
    const last = answers[answers.length - 1]
    const q = questionsList?.find((item) => item.id === last.question_id)
    const label = q ? typeLabel(questionTypeId(q), registry) : 'Quiz'
    const dateText = last.answered_at ? formatRecallDate(last.answered_at) : ''
    return dateText ? `Ultimo ripasso: ${dateText} · ${label}` : `Ultimo ripasso · ${label}`
  }, [history.data, questionsList, registry])

  const orderedPickedUnits = useMemo(() => {
    const picked = new Set(pickedUnits)
    return (recallUnits.data?.units ?? []).filter((u) => picked.has(u.unit_id)).map((u) => u.unit_id)
  }, [pickedUnits, recallUnits.data?.units])

  const handleGlobalGenerate = (e: React.FormEvent) => {
    e.preventDefault()
    if (globalScope === 'pick' && orderedPickedUnits.length === 0) return
    generate.mutate(
      {
        qtype: globalType,
        ...(globalScope === 'pick' ? { unit_ids: orderedPickedUnits } : {}),
        instructions: globalInstructions.trim() || null,
      },
      {
        onSuccess: () => {
          setGlobalInstructions('')
        },
      },
    )
  }

  const handlePartGenerate = (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedUnits?.length) return
    generate.mutate(
      {
        unit_ids: selectedUnits,
        selection: selectedText || null,
        qtype: partType,
        instructions: partInstructions.trim() || null,
      },
      {
        onSuccess: () => {
          setPartInstructions('')
        },
      },
    )
  }

  const handleDelete = (questionId: string) => {
    deleteQuestions.mutate([questionId])
  }

  const askedCount = restorable.data?.asked ?? 0
  const wrongCount = restorable.data?.wrong ?? 0
  const answersCount = history.data?.answers?.length ?? 0

  const summary = relevance.data?.summary
  const unitsData = recallUnits.data
  const totalUnits = unitsData?.units?.length ?? 0
  const selectedUnitsCount = unitsData?.selected ?? unitsData?.units?.filter((u) => u.selected).length ?? 0

  return (
    <div className="flex flex-col gap-3.5" data-testid="questions-panel">
      {generate.isError && <ActionErrorAlert error={generate.error} onDismiss={generate.reset} />}
      {deleteQuestions.isError && <Alert tone="danger">{errorMessage(deleteQuestions.error)}</Alert>}

      {/* Vista normale: scheda ripassa, filtri per tipo, form genera */}
      {!isSelectionMode && (
        <>
          <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3.5">
            <div className="min-w-0 flex-1">
              <p className="text-body font-semibold">{counts.daPorre} domande da porre</p>
              <p className="text-meta text-muted-foreground">{lastRecallText}</p>
            </div>
            <Link to={`/lezioni/${id}/sessione`} className={cn(buttonVariants({ size: 'sm' }), 'shrink-0')}>
              <Brain aria-hidden />
              Ripassa
            </Link>
          </div>

          <div
            role="group"
            aria-label="Filtra per tipo di domanda"
            className="grid grid-cols-3 gap-1"
          >
            {[...types, ...(counts.byType._deleted ? [{ id: "_deleted", label: "Tipo eliminato", plural: "Tipo eliminato" }] : [])].map(({ id: typeId, plural }) => {
              const active = activeFilter === typeId
              const count = counts.byType[typeId] ?? 0
              return (
                <button
                  key={typeId}
                  type="button"
                  aria-pressed={active}
                  aria-label={`Mostra solo ${plural}`}
                  onClick={() => setActiveFilter(active ? null : typeId)}
                  className={cn(
                    'flex flex-col items-center rounded-lg border p-1.5 text-center transition-colors',
                    active
                      ? 'border-primary bg-primary text-primary-foreground font-semibold'
                      : 'border-border bg-card text-foreground hover:bg-muted/50',
                  )}
                >
                  <span className="text-heading font-semibold leading-tight">{count}</span>
                  <span className="text-meta text-muted-foreground">{plural}</span>
                </button>
              )
            })}
          </div>

          <details className="group rounded-lg border bg-card p-3">
            <summary className="flex cursor-pointer items-center justify-between text-body font-semibold">
              <span>Genera altre domande</span>
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <form onSubmit={handleGlobalGenerate} className="mt-3 flex flex-col gap-2.5">
              <div>
                <span className="mb-1 block text-meta text-muted-foreground">Tipo</span>
                <QuestionTypeChips lessonId={id} types={registry} value={globalType} onChange={setGlobalType} suggested={suggestions && advice.count ? advice.type : null} hint={`Consigliato per ${advice.count} unità su ${advice.total}`} disabled={isGenerating} withConsigliato />
              </div>
              <div>
                <span className="mb-1 block text-meta text-muted-foreground">Su</span>
                <div role="group" aria-label="Su" className="flex flex-wrap gap-1.5">
                  <Chip
                    size="sm"
                    active={globalScope === 'all'}
                    aria-pressed={globalScope === 'all'}
                    onClick={() => setGlobalScope('all')}
                  >
                    Tutta la lezione
                  </Chip>
                  <Chip
                    size="sm"
                    active={globalScope === 'pick'}
                    aria-pressed={globalScope === 'pick'}
                    onClick={() => setGlobalScope('pick')}
                  >
                    Scegli unità…
                  </Chip>
                </div>
                {globalScope === 'pick' && (
                  <div className="mt-2 flex flex-col gap-1.5 rounded-md border bg-muted/20 p-2" data-testid="global-unit-picker">
                    <div className="flex items-center justify-between gap-2 text-meta">
                      <span className="text-muted-foreground">
                        {orderedPickedUnits.length} di {totalUnits} unità
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPickedUnits((unitsData?.units ?? []).map((u) => u.unit_id))}
                          className="font-medium text-link hover:underline"
                        >
                          Seleziona tutte
                        </button>
                        <button
                          type="button"
                          onClick={() => setPickedUnits([])}
                          className="font-medium text-link hover:underline"
                        >
                          Nessuna
                        </button>
                      </div>
                    </div>
                    <ul className="flex max-h-44 flex-col gap-1 overflow-y-auto" aria-label="Unità della lezione">
                      {(unitsData?.units ?? []).map((u) => {
                        const checked = pickedUnits.includes(u.unit_id)
                        return (
                          <li key={u.unit_id}>
                            <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-meta hover:bg-muted">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setPickedUnits((prev) =>
                                    prev.includes(u.unit_id)
                                      ? prev.filter((item) => item !== u.unit_id)
                                      : [...prev, u.unit_id],
                                  )
                                }
                                className="size-3.5 shrink-0 rounded border-input text-primary focus-visible:outline-2 focus-visible:outline-ring"
                              />
                              <span className="shrink-0 font-mono text-muted-foreground">{u.unit_id}</span>
                              <span className="min-w-0 flex-1 truncate">{u.title || `Unità ${u.unit_id}`}</span>
                            </label>
                          </li>
                        )
                      })}
                    </ul>
                    <p className="text-meta text-muted-foreground">
                      Per i tipi personalizzati le unità scelte arrivano insieme al modello, per esempio per un problema che attraversa più unità.
                    </p>
                  </div>
                )}
              </div>
              <div>
                <label htmlFor="q-instructions" className="mb-1 block text-meta text-muted-foreground">
                  Direttive (facoltative)
                </label>
                <textarea
                  id="q-instructions"
                  value={globalInstructions}
                  onChange={(e) => setGlobalInstructions(e.target.value)}
                  placeholder="Per esempio: più domande sui valori di riferimento"
                  rows={2}
                  className="block w-full resize-none rounded-md border bg-card px-2.5 py-1.5 text-meta placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
              </div>
              <Button
                type="submit"
                variant="default"
                size="sm"
                disabled={
                  isGenerating ||
                  (globalScope === 'pick' && orderedPickedUnits.length === 0) ||
                  (globalScope === 'all' && globalType !== 'consigliato' && registry.some(t => t.id === globalType && t.custom && !t.available))
                }
                className="self-start"
              >
                <Sparkles className="mr-1.5 size-3.5" aria-hidden />
                {isGenerating ? 'Generazione in corso…' : 'Genera'}
              </Button>
            </form>
          </details>
        </>
      )}

      {/* Vista selezione parte: scheda e form dedicato */}
      {isSelectionMode && selectedUnits && (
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

          <div className="flex flex-col gap-2.5 rounded-lg border bg-card p-3">
            <p className="text-body font-semibold">
              Nuove domande su {formatUnits(selectedUnits)}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-meta text-muted-foreground">Tipo</span>
              <QuestionTypeChips lessonId={id} types={selectionTypes} value={partType} onChange={setPartType} unit />
            </div>

            <details className="text-meta text-muted-foreground">
              <summary className="cursor-pointer font-medium hover:text-foreground">
                Istruzioni aggiuntive (facoltative)
              </summary>
              <textarea
                value={partInstructions}
                onChange={(e) => setPartInstructions(e.target.value)}
                placeholder="Per esempio: concentrati sui valori soglia"
                rows={2}
                aria-label="Istruzioni aggiuntive"
                className="mt-1.5 block w-full resize-none rounded-md border bg-card px-2.5 py-1.5 text-meta text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
            </details>

            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={isGenerating}
              onClick={handlePartGenerate}
              className="self-start"
            >
              <Sparkles className="mr-1.5 size-3.5" aria-hidden />
              {isGenerating ? 'Generazione…' : 'Genera'}
            </Button>
          </div>

          {isGenerating && (
            <div className="flex items-center gap-2.5 rounded-lg border bg-muted/30 p-2.5 text-meta" data-testid="part-generating-banner">
              <div className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-primary border-r-transparent" />
              <span className="flex-1">
                Genero domande su {formatUnits(selectedUnits)}…
              </span>
            </div>
          )}
        </div>
      )}

      {/* Intestazione elenco: contraibile, con il filtro per stato (4.2.2b3) */}
      <div className="mt-1 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setListOpen(!listOpen)}
          aria-expanded={listOpen}
          aria-controls="questions-list-body"
          data-testid="questions-list-toggle"
          className="flex min-w-0 items-center gap-1 text-left text-meta font-semibold uppercase tracking-[.05em] text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', !listOpen && '-rotate-90')} aria-hidden />
          {isSelectionMode ? `Domande della parte (${filteredQuestions.length})` : `Domande della lezione (${filteredQuestions.length})`}
        </button>
        {activeFilter && !isSelectionMode && (
          <button
            type="button"
            onClick={() => setActiveFilter(null)}
            className="shrink-0 text-meta text-link hover:underline"
          >
            Azzera filtro
          </button>
        )}
      </div>

      {listOpen && !isSelectionMode && (
        <div role="group" aria-label="Filtra per stato" className="flex flex-wrap gap-1.5">
          {([['tutte', 'Tutte'], ['pending', 'Da porre'], ['asked', 'Poste']] as const).map(([value, label]) => (
            <Chip
              key={value}
              size="sm"
              active={statusFilter === value}
              aria-pressed={statusFilter === value}
              onClick={() => setStatusFilter(value)}
            >
              {label}
            </Chip>
          ))}
        </div>
      )}

      {/* Elenco domande */}
      <div id="questions-list-body" data-testid="questions-list-body" hidden={!listOpen} className="flex flex-col gap-3.5">
      {questionsQuery.isPending && (
        <div className="flex flex-col gap-2 py-2">
          <div className="h-4 w-3/4 rounded bg-muted" />
          <div className="h-4 w-full rounded bg-muted" />
          <div className="h-4 w-2/3 rounded bg-muted" />
        </div>
      )}

      {questionsQuery.isError && (
        <Alert tone="danger">{errorMessage(questionsQuery.error)}</Alert>
      )}

      {!questionsQuery.isPending && filteredQuestions.length === 0 && (
        <p className="py-4 text-center text-meta text-muted-foreground" data-testid="questions-empty">
          {isSelectionMode
            ? 'Nessuna domanda per questa parte.'
            : activeFilter
              ? 'Nessuna domanda di questo tipo.'
              : 'Nessuna domanda presente.'}
        </p>
      )}

      {filteredQuestions.length > 0 && (
        <ul className="divide-y divide-border" data-testid="questions-list">
          {filteredQuestions.map((q, index) => {
            const hideUnit = Boolean(isSelectionMode && selectedUnits?.length === 1)
            const meta = questionMeta(q, hideUnit, registry)
            return (
              <li key={q.id} className="flex items-start gap-2 py-2.5 first:pt-1">
                <div className="min-w-0 flex-1">
                  {!registry.some(t => t.id === questionTypeId(q)) && (index === 0 || registry.some(t => t.id === questionTypeId(filteredQuestions[index - 1]))) && <p className="mb-2 text-body font-semibold">Tipo eliminato</p>}
                  <p className="text-meta text-muted-foreground flex items-center gap-1.5">
                    {q.unit_ids.some(u => pendingUnitIds.has(u)) && (
                      <span
                        data-testid="unit-pending-marker"
                        title="Punto da verificare"
                        className="size-1.5 shrink-0 rounded-full bg-amber-500 ring-1 ring-background"
                      />
                    )}
                    <span>{meta}</span>
                  </p>
                  <p className="mt-0.5 text-body flex items-start gap-1.5">
                    <MathText text={q.question_text} />
                    {q.precedente && (
                      <Tooltip content="Precedente all'ultima aggiunta di fonti">
                        {(trigger) => (
                          <span
                            {...trigger}
                            className="inline-flex shrink-0 items-center text-muted-foreground mt-0.5"
                            data-testid="question-precedente-icon"
                          >
                            <Clock className="size-3.5" aria-hidden />
                          </span>
                        )}
                      </Tooltip>
                    )}
                  </p>
                </div>
                <QuestionRowMenu
                  asked={q.status === 'asked' || q.status === 'answered'}
                  onDelete={() => handleDelete(q.id)}
                  onEdit={() => setEditing(q)}
                  onStatus={(status) => questionStatus.mutate({ questionId: q.id, status })}
                />
              </li>
            )
          })}
        </ul>
      )}

      {/* Riproponi le domande già poste (4.2.2b3, icone 4.2.2b4 F4) */}
      {!isSelectionMode && (askedCount > 0 || wrongCount > 0 || answersCount > 0) && (
        <div className="flex items-center gap-3" data-testid="questions-restore">
          <div className="flex items-center gap-1.5">
            <IconButton
              label="Riproponi le risposte"
              icon={RotateCcw}
              disabled={askedCount === 0 || restore.isPending}
              onClick={() => restore.mutate('asked')}
            />
            <span className="text-meta text-muted-foreground">{askedCount}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <IconButton
              label="Solo quelle sbagliate"
              icon={CircleX}
              disabled={wrongCount === 0 || restore.isPending}
              onClick={() => restore.mutate('wrong')}
            />
            <span className="text-meta text-muted-foreground">{wrongCount}</span>
          </div>
          {answersCount > 0 && (
            <IconButton
              label="Risposte"
              icon={History}
              onClick={() => navigate(`/lezioni/${id}/risposte`)}
            />
          )}
        </div>
      )}
      {restore.isError && <Alert tone="danger">{errorMessage(restore.error)}</Alert>}
      {questionStatus.isError && <Alert tone="danger">{errorMessage(questionStatus.error)}</Alert>}
      </div>

      {editing && (
        <QuestionEditModal lessonId={id} question={editing} open onClose={() => setEditing(null)} />
      )}

      {!isSelectionMode && <UnitStrip target="recaller"
        units={(unitsData?.units ?? []).map(unit => { const classification = relevance.data?.units.find(u => u.unit_id === unit.unit_id); return { unit_id: unit.unit_id, title: unit.title, included: unit.selected, unclassified: relevance.data?.mode !== 'disabled' && !!classification && (classification.stale || !classification.prediction) } })}
        rule={unitsData?.custom ? 'Scelta personalizzata' : 'Al recaller vanno le unità rilevanti'}
        onSelect={() => setUnitModalOpen(true)} onClassifier={onSwitchToClassifier}
        classifierEnabled={!!relevance.data && relevance.data.mode !== 'disabled'} classifierUpdated={!!summary && summary.missing + summary.stale + summary.errors === 0} />}

      {/* Modal selezione unità per il recaller */}
      <Modal
        open={unitModalOpen}
        onClose={() => setUnitModalOpen(false)}
        title="Unità per il recaller"
      >
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-muted-foreground">
            <span>
              {selectedUnitsCount} di {totalUnits} unità selezionate · {unitsData?.custom ? 'scelta personalizzata' : 'solo rilevanti'}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!unitsData?.custom || selectUnits.isPending}
                onClick={() => selectUnits.mutate(null)}
              >
                Solo rilevanti
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={selectUnits.isPending}
                onClick={() => selectUnits.mutate((unitsData?.units ?? []).map((u) => u.unit_id))}
              >
                Tutte
              </Button>
            </div>
          </div>

          {selectUnits.isError && <Alert tone="danger">{errorMessage(selectUnits.error)}</Alert>}

          <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto divide-y divide-border/50" aria-label="Elenco unità per il recaller">
            {(unitsData?.units ?? []).map((u) => {
              const isChecked = u.selected
              const handleToggle = () => {
                const currentRows = unitsData?.units ?? []
                const newIds = currentRows
                  .filter((row) => (row.unit_id === u.unit_id ? !isChecked : row.selected))
                  .map((row) => row.unit_id)
                selectUnits.mutate(newIds)
              }
              return (
                <li key={u.unit_id} className="pt-1.5 first:pt-0">
                  <label
                    className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-body hover:bg-muted"
                    data-testid="recall-unit-choice"
                    data-unit-id={u.unit_id}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={handleToggle}
                      className="size-4 shrink-0 rounded border-input text-primary focus-visible:outline-2 focus-visible:outline-ring"
                    />
                    <span className="shrink-0 font-mono text-meta text-muted-foreground">{u.unit_id}</span>
                    <span className={cn('min-w-0 flex-1 truncate text-body', !u.suggested && 'text-muted-foreground')}>
                      {u.title || `Unità ${u.unit_id}`}
                    </span>
                    {u.category && u.category !== 'didactic' && (
                      <span className="shrink-0 text-meta text-muted-foreground">
                        {u.category === 'organizational' ? 'organizzativa' : 'senza contenuto'}
                      </span>
                    )}
                  </label>
                </li>
              )
            })}
          </ul>

          <div className="mt-2 flex justify-end border-t pt-3">
            <Button variant="default" size="sm" onClick={() => setUnitModalOpen(false)}>
              Fine
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
