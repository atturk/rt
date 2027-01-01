import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { errorMessage } from '@/api/client'
import { useIssues } from '@/api/hooks'
import { useJobs, useOutline } from '@/api/jobs'
import { useRelevance } from '@/api/relevance'
import {
  BASE_RECALL_TYPES,
  useBatchQuestionStatus,
  useDeleteQuestions,
  useGenerateRecall,
  useQuestionStatus,
  useRecallHistory,
  useRecallQuestions,
  useRecallTypes,
  useRecallUnits,
  useSelectRecallUnits,
  useStudyLesson,
  type RecallGenerateType,
  type RecallQuestionDetail,
  type RecallType,
} from '@/api/recall'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { mostSuggested } from '@/lib/questionTypes'
import { isActive } from '@/lib/jobs'
import { useConfirmQuestionDelete } from '@/components/recall/DeleteQuestion'
import { chosenReviewPath, lessonAnswersPath, questionKey } from '@/lib/questionPool'
import { questionTypeId, typeLabel } from '@/lib/recall'
import { cn } from '@/lib/utils'
import { QuestionEditModal } from './QuestionEditModal'
import { QuestionsBatchBar } from './QuestionsBatchBar'
import { ActiveFilterChips, QuestionsFiltersBarA, QuestionsFiltersSidebarB } from './QuestionsFilters'
import { QuestionsGenerate, type RecallGenerationFeedback } from './QuestionsGenerate'
import { QuestionsList, QuestionsListHeader, type QuickSelectAction } from './QuestionsList'
import { QuestionsOverview } from './QuestionsOverview'
import { UnitStrip } from './UnitStrip'
import {
  buildUnitSections,
  formatRecallDate,
  resolveQuestionEsito,
  resolveQuestionTypeKey,
  type OutcomeFilter,
  type StatusFilter,
} from './questionsPanelUtils'

const WIDE_THRESHOLD_PX = 700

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
  const panelRef = useRef<HTMLDivElement>(null)
  const [isWide, setIsWide] = useState(false)

  useEffect(() => {
    const el = panelRef.current
    if (!el) return
    const update = (width: number) => {
      if (width > 0) setIsWide(width >= WIDE_THRESHOLD_PX)
    }
    update(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        update(entry.contentRect.width)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const registry = useRecallTypes(id).data ?? BASE_RECALL_TYPES
  const types = useMemo(
    () =>
      registry.map((t) => ({
        id: t.id,
        label: t.nome,
        plural: ({ quiz: 'quiz', mirata: 'mirate', vasta: 'vaste' } as Record<string, string>)[t.id] ?? t.nome,
      })),
    [registry],
  )
  const selectionTypes = useMemo(() => registry.filter((t) => t.id !== 'vasta'), [registry])

  const questionsQuery = useRecallQuestions(id, false)
  const history = useRecallHistory(id)
  const recallUnits = useRecallUnits(id)
  const selectUnits = useSelectRecallUnits(id)
  const generate = useGenerateRecall(id)
  const deleteQuestions = useDeleteQuestions(id)
  const questionStatus = useQuestionStatus(id)
  const batchQuestionStatus = useBatchQuestionStatus(id)
  const { confirmDelete, deleteDialog } = useConfirmQuestionDelete()
  const jobs = useJobs({ lesson_id: id, limit: 10 })
  const outlineQuery = useOutline(id, { enabled: Boolean(id) })
  const relevance = useRelevance(id)
  const study = useStudyLesson(id).data
  const suggestions = study?.suggestions ?? false
  const selectedIds = new Set((recallUnits.data?.units ?? []).filter((u) => u.selected).map((u) => u.unit_id))
  const advice = mostSuggested((study?.units ?? []).filter((u) => selectedIds.has(u.id)), registry)

  const issuesQuery = useIssues(id, Boolean(id))
  const pendingUnitIds = useMemo(
    () =>
      new Set(
        (issuesQuery.data?.items ?? [])
          .filter(
            (item) =>
              (!item.decision || item.needs_reconfirmation) &&
              !String((item.issue as { type?: string })?.type ?? '').startsWith('ERR_ASR'),
          )
          .map((item) => String((item.issue as { unit_id?: string })?.unit_id || ''))
          .filter(Boolean),
      ),
    [issuesQuery.data],
  )

  const [unitModalOpen, setUnitModalOpen] = useState(false)

  // Filtri in memoria del pannello (si azzerano alla chiusura)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('tutte')
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>(null)
  const [unitFilter, setUnitFilter] = useState<string[]>([])
  const [typeFilter, setTypeFilter] = useState<string[]>([])
  const [groupByUnit, setGroupByUnit] = useState(true)

  // Elenco contraibile e modifica
  const [listOpen, setListOpen] = useState(true)
  const [editing, setEditing] = useState<RecallQuestionDetail | null>(null)

  // Selezione multipla
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<Set<string>>(() => new Set())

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
  const questionsData = questionsQuery.data as { questions: RecallQuestionDetail[]; unit_titles?: Record<string, string> } | undefined
  const questionsList = questionsData?.questions

  const isGenerating =
    generate.isPending ||
    (jobs.data ?? []).some(
      (j) => isActive(j.state) && (j.type === 'recall_generate' || j.type === 'recall_batch') && j.lesson_id === id,
    )

  const latestRecallJob = (jobs.data ?? []).find(
    (j) => (j.type === 'recall_generate' || j.type === 'recall_batch') && j.lesson_id === id,
  )

  const generationFeedback = useMemo<RecallGenerationFeedback | null>(() => {
    if (isGenerating || !latestRecallJob) return null
    if (latestRecallJob.state === 'failed' && !latestRecallJob.dismissed) {
      const raw = `${latestRecallJob.error_message ?? ''} ${latestRecallJob.error ?? ''}`.toLowerCase()
      if (
        raw.includes('401') ||
        raw.includes('authentication') ||
        raw.includes('api key') ||
        raw.includes('chiave api') ||
        raw.includes('scaduta') ||
        raw.includes('expired') ||
        raw.includes('non è valida') ||
        raw.includes('unauthorized')
      ) {
        return { kind: 'auth_error', details: latestRecallJob.error || latestRecallJob.error_message }
      }
      const message = (latestRecallJob.error_message || latestRecallJob.error || 'Generazione non riuscita.').trim()
      return {
        kind: 'error',
        message,
        details: latestRecallJob.error || latestRecallJob.error_message,
      }
    }
    if (
      latestRecallJob.state === 'succeeded' &&
      (latestRecallJob.result as { generated?: number } | null)?.generated === 0
    ) {
      return { kind: 'empty' }
    }
    return null
  }, [isGenerating, latestRecallJob])

  const nonDiscardedQuestions = useMemo(
    () => (questionsList ?? []).filter((q) => q.status !== 'discarded'),
    [questionsList],
  )

  const unitSections = useMemo(
    () =>
      buildUnitSections({
        recallUnits: recallUnits.data?.units,
        studyUnits: study?.units,
        unitTitles: questionsData?.unit_titles,
        outlineMacros: outlineQuery.data?.macro_sections,
        questions: nonDiscardedQuestions,
      }),
    [recallUnits.data?.units, study?.units, questionsData?.unit_titles, outlineQuery.data?.macro_sections, nonDiscardedQuestions],
  )

  // Conteggi complessivi per il riepilogo
  const { byType, daPorre, wrongIds, pendingIds } = useMemo(() => {
    const typeCounts: Record<string, number> = {}
    const wrong: string[] = []
    const pending: string[] = []
    let daPorreCount = 0

    for (const q of nonDiscardedQuestions) {
      const key = resolveQuestionTypeKey(q, registry)
      typeCounts[key] = (typeCounts[key] ?? 0) + 1
      // «Da porre» = mai posta o mostrata senza risposta (il ripasso la ripropone); «Poste» = risposte.
      if (q.status === 'pending' || q.status === 'asked') {
        // Il riepilogo conta quelle che il ripasso porrà: fuori le unità con punti da verificare.
        if (!q.unit_ids.some((u) => pendingUnitIds.has(u))) daPorreCount++
        pending.push(q.id)
      }
      if (resolveQuestionEsito(q) === 'sbagliata') {
        wrong.push(q.id)
      }
    }

    return {
      byType: typeCounts,
      daPorre: daPorreCount,
      wrongIds: wrong,
      pendingIds: pending,
    }
  }, [nonDiscardedQuestions, registry, pendingUnitIds])

  const unitFilterSet = useMemo(() => new Set(unitFilter), [unitFilter])
  const typeFilterSet = useMemo(() => new Set(typeFilter), [typeFilter])

  // Conteggi a faccette: ogni gruppo applica tutti gli altri filtri attivi tranne il proprio.
  const { facetStatusCounts, facetTypeCounts, facetUnitCounts } = useMemo(() => {
    const matchesStatus = (q: RecallQuestionDetail) => {
      if (statusFilter === 'pending') return q.status === 'pending' || q.status === 'asked'
      if (statusFilter === 'asked') return q.status === 'answered'
      return true
    }
    const matchesOutcome = (q: RecallQuestionDetail) => !outcomeFilter || resolveQuestionEsito(q) === outcomeFilter
    const matchesUnit = (q: RecallQuestionDetail) => unitFilterSet.size === 0 || q.unit_ids.some((u) => unitFilterSet.has(u))
    const matchesType = (q: RecallQuestionDetail) =>
      !isWide || typeFilterSet.size === 0 || typeFilterSet.has(resolveQuestionTypeKey(q, registry))

    const statusCounts = { tutte: 0, pending: 0, asked: 0 }
    const typeCounts: Record<string, number> = {}
    const unitCounts: Record<string, number> = {}

    for (const q of nonDiscardedQuestions) {
      const okStatus = matchesStatus(q)
      const okOutcome = matchesOutcome(q)
      const okUnit = matchesUnit(q)
      const okType = matchesType(q)

      if (okOutcome && okUnit && okType) {
        statusCounts.tutte++
        if (q.status === 'pending' || q.status === 'asked') statusCounts.pending++
        else if (q.status === 'answered') statusCounts.asked++
      }
      if (okStatus && okOutcome && okUnit) {
        const key = resolveQuestionTypeKey(q, registry)
        typeCounts[key] = (typeCounts[key] ?? 0) + 1
      }
      if (okStatus && okOutcome && okType) {
        for (const uid of q.unit_ids) {
          unitCounts[uid] = (unitCounts[uid] ?? 0) + 1
        }
      }
    }

    return { facetStatusCounts: statusCounts, facetTypeCounts: typeCounts, facetUnitCounts: unitCounts }
  }, [nonDiscardedQuestions, statusFilter, outcomeFilter, unitFilterSet, typeFilterSet, isWide, registry])

  // Domande filtrate
  const filteredQuestions = useMemo(() => {
    return nonDiscardedQuestions
      .filter((q) => {
        if (isSelectionMode) {
          return q.unit_ids.some((u) => selectedUnits!.includes(u))
        }
        if (statusFilter === 'pending' && q.status !== 'pending' && q.status !== 'asked') return false
        if (statusFilter === 'asked' && q.status !== 'answered') return false
        if (outcomeFilter && resolveQuestionEsito(q) !== outcomeFilter) return false
        if (unitFilterSet.size > 0 && !q.unit_ids.some((u) => unitFilterSet.has(u))) return false
        if (isWide && typeFilterSet.size > 0 && !typeFilterSet.has(resolveQuestionTypeKey(q, registry))) return false
        return true
      })
      .sort(
        (a, b) =>
          Number(!registry.some((t) => t.id === questionTypeId(a))) -
          Number(!registry.some((t) => t.id === questionTypeId(b))),
      )
  }, [
    nonDiscardedQuestions,
    isSelectionMode,
    selectedUnits,
    statusFilter,
    outcomeFilter,
    unitFilterSet,
    isWide,
    typeFilterSet,
    registry,
  ])

  const activeSelectedIds = useMemo(() => {
    const existing = new Set(nonDiscardedQuestions.map((q) => q.id))
    const next = new Set<string>()
    for (const qid of selectedQuestionIds) {
      if (existing.has(qid)) next.add(qid)
    }
    return next
  }, [nonDiscardedQuestions, selectedQuestionIds])

  // Esc esce dalla selezione senza chiudere il pannello
  useEffect(() => {
    if (!selectionMode && activeSelectedIds.size === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (
        document.querySelector('dialog[open]') ||
        document.querySelector('[role="menu"]') ||
        document.querySelector('[data-testid$="-popover"]')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setSelectionMode(false)
      setSelectedQuestionIds(new Set())
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [selectionMode, activeSelectedIds.size])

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

  const clearSelection = () => {
    setSelectionMode(false)
    setSelectedQuestionIds(new Set())
  }

  const handleQuickSelect = (action: QuickSelectAction) => {
    setSelectionMode(true)
    if (action === 'all') {
      setSelectedQuestionIds(new Set(nonDiscardedQuestions.map((q) => q.id)))
    } else if (action === 'filtered') {
      setSelectedQuestionIds(new Set(filteredQuestions.map((q) => q.id)))
    } else if (action === 'wrong') {
      setSelectedQuestionIds(new Set(wrongIds))
    } else if (action === 'pending') {
      setSelectedQuestionIds(new Set(pendingIds))
    } else {
      setSelectedQuestionIds(new Set())
    }
  }

  const selectedArray = useMemo(() => Array.from(activeSelectedIds), [activeSelectedIds])

  const handleBatchStatus = (status: 'pending' | 'asked') => {
    if (selectedArray.length === 0) return
    batchQuestionStatus.mutate(
      { questionIds: selectedArray, status },
      { onSuccess: clearSelection },
    )
  }

  const handleBatchDelete = () => {
    if (selectedArray.length === 0) return
    confirmDelete(selectedArray.length, () => deleteQuestions.mutate(selectedArray, { onSuccess: clearSelection }))
  }

  const handleReviewSelected = () => {
    if (selectedArray.length === 0) return
    void navigate(chosenReviewPath(selectedArray.map((questionId) => questionKey(id, questionId))))
  }

  const clearAllFilters = () => {
    setStatusFilter('tutte')
    setOutcomeFilter(null)
    setUnitFilter([])
    setTypeFilter([])
  }

  const filterTypes = useMemo(
    () => [
      ...types
        .filter((t) => (byType[t.id] ?? 0) > 0 || typeFilter.includes(t.id))
        .map((t) => ({ id: t.id, label: t.label })),
      ...(byType._deleted ? [{ id: '_deleted', label: 'Tipo eliminato' }] : []),
    ],
    [types, byType, typeFilter],
  )

  const answersCount = history.data?.answers?.length ?? 0
  const summary = relevance.data?.summary
  const unitsData = recallUnits.data
  const totalUnits = unitsData?.units?.length ?? 0
  const selectedUnitsCount = unitsData?.selected ?? unitsData?.units?.filter((u) => u.selected).length ?? 0
  const batchBusy = batchQuestionStatus.isPending || deleteQuestions.isPending

  const listContent = (
    <>
      {questionsQuery.isPending && (
        <div className="flex flex-col gap-2 py-2">
          <div className="h-4 w-3/4 rounded bg-muted" />
          <div className="h-4 w-full rounded bg-muted" />
          <div className="h-4 w-2/3 rounded bg-muted" />
        </div>
      )}

      {questionsQuery.isError && <Alert tone="danger">{errorMessage(questionsQuery.error)}</Alert>}

      {!questionsQuery.isPending && filteredQuestions.length === 0 && (
        <p className="py-4 text-center text-meta text-muted-foreground" data-testid="questions-empty">
          {isSelectionMode ? 'Nessuna domanda per questa parte.' : 'Nessuna domanda presente.'}
        </p>
      )}

      {filteredQuestions.length > 0 && (
        <QuestionsList
          questions={filteredQuestions}
          sections={unitSections}
          unitTitles={questionsData?.unit_titles}
          registry={registry}
          pendingUnitIds={pendingUnitIds}
          wide={isWide}
          groupByUnit={groupByUnit}
          isSelectionMode={isSelectionMode}
          selectedUnits={selectedUnits}
          selectionMode={selectionMode}
          selectedIds={activeSelectedIds}
          onSelectedIdsChange={(next) => {
            setSelectedQuestionIds(next)
            if (next.size > 0 && !selectionMode) setSelectionMode(true)
          }}
          onEdit={setEditing}
          onDelete={(qid) => confirmDelete(1, () => deleteQuestions.mutate([qid]))}
          onStatus={(qid, status) => questionStatus.mutate({ questionId: qid, status })}
        />
      )}
    </>
  )

  return (
    <div
      ref={panelRef}
      className="@container flex flex-col gap-3.5"
      data-testid="questions-panel"
      data-layout={isWide ? 'wide' : 'compact'}
    >
      {generate.isError && <ActionErrorAlert error={generate.error} onDismiss={generate.reset} />}
      {deleteQuestions.isError && <Alert tone="danger">{errorMessage(deleteQuestions.error)}</Alert>}
      {questionStatus.isError && <Alert tone="danger">{errorMessage(questionStatus.error)}</Alert>}
      {batchQuestionStatus.isError && <Alert tone="danger">{errorMessage(batchQuestionStatus.error)}</Alert>}

      {!isSelectionMode && (
        <QuestionsOverview
          lessonId={id}
          daPorre={daPorre}
          lastRecallText={lastRecallText}
          byType={byType}
          types={types}
          answersCount={answersCount}
          onOpenAnswers={() => navigate(lessonAnswersPath(id))}
          wide={isWide}
        />
      )}

      <QuestionsGenerate
        lessonId={id}
        registry={registry}
        globalType={globalType}
        onGlobalTypeChange={setGlobalType}
        suggestions={suggestions}
        advice={advice}
        globalScope={globalScope}
        onGlobalScopeChange={setGlobalScope}
        sections={unitSections}
        pickedUnits={pickedUnits}
        onPickedUnitsChange={setPickedUnits}
        globalInstructions={globalInstructions}
        onGlobalInstructionsChange={setGlobalInstructions}
        onGlobalSubmit={handleGlobalGenerate}
        isGenerating={isGenerating}
        wide={isWide}
        isSelectionMode={isSelectionMode}
        selectedUnits={selectedUnits}
        onClearSelection={onClearSelection}
        selectionTypes={selectionTypes}
        partType={partType}
        onPartTypeChange={setPartType}
        partInstructions={partInstructions}
        onPartInstructionsChange={setPartInstructions}
        onPartSubmit={handlePartGenerate}
        feedback={generationFeedback}
      />

      <QuestionsListHeader
        listOpen={listOpen}
        onToggleOpen={() => setListOpen(!listOpen)}
        isSelectionMode={isSelectionMode}
        filteredCount={filteredQuestions.length}
        wide={isWide}
        groupByUnit={groupByUnit}
        onToggleGroupByUnit={() => setGroupByUnit((v) => !v)}
        selectionMode={selectionMode}
        allCount={nonDiscardedQuestions.length}
        wrongCount={wrongIds.length}
        pendingCount={pendingIds.length}
        onEnterSelectionMode={() => setSelectionMode(true)}
        onQuickSelect={handleQuickSelect}
      />

      <div id="questions-list-body" data-testid="questions-list-body" hidden={!listOpen} className="flex flex-col gap-3">
        {isWide ? (
          <div className="flex items-start gap-3">
            {!isSelectionMode && (
              <QuestionsFiltersSidebarB
                statusFilter={statusFilter}
                onStatusChange={setStatusFilter}
                statusCounts={facetStatusCounts}
                outcomeFilter={outcomeFilter}
                onOutcomeChange={setOutcomeFilter}
                types={filterTypes}
                typeFilter={typeFilter}
                onTypeFilterChange={setTypeFilter}
                typeCounts={facetTypeCounts}
                sections={unitSections}
                unitFilter={unitFilter}
                onUnitFilterChange={setUnitFilter}
                countsByUnit={facetUnitCounts}
              />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              {!isSelectionMode && (
                <ActiveFilterChips
                  statusFilter={statusFilter}
                  onClearStatus={() => setStatusFilter('tutte')}
                  outcomeFilter={outcomeFilter}
                  onClearOutcome={() => setOutcomeFilter(null)}
                  typeFilter={typeFilter}
                  types={filterTypes}
                  onRemoveType={(tid) => setTypeFilter((prev) => prev.filter((item) => item !== tid))}
                  unitFilter={unitFilter}
                  onRemoveUnit={(uid) => setUnitFilter((prev) => prev.filter((item) => item !== uid))}
                  onClearAll={clearAllFilters}
                />
              )}
              <QuestionsBatchBar
                selectedCount={activeSelectedIds.size}
                busy={batchBusy}
                wide
                onMarkPending={() => handleBatchStatus('pending')}
                onMarkAsked={() => handleBatchStatus('asked')}
                onReviewSelected={() => {
                  handleReviewSelected()
                }}
                onDeleteSelected={handleBatchDelete}
                onClearSelection={clearSelection}
              />
              {listContent}
            </div>
          </div>
        ) : (
          <>
            {!isSelectionMode && (
              <QuestionsFiltersBarA
                statusFilter={statusFilter}
                onStatusChange={setStatusFilter}
                outcomeFilter={outcomeFilter}
                onOutcomeChange={setOutcomeFilter}
                sections={unitSections}
                unitFilter={unitFilter}
                onUnitFilterChange={setUnitFilter}
                countsByUnit={facetUnitCounts}
              />
            )}
            {listContent}
            {/* Spazio per la barra fluttuante: non copre l'ultima domanda. */}
            {activeSelectedIds.size > 0 && <div className="h-16 shrink-0" aria-hidden />}
            <QuestionsBatchBar
              selectedCount={activeSelectedIds.size}
              busy={batchBusy}
              wide={false}
              onMarkPending={() => handleBatchStatus('pending')}
              onMarkAsked={() => handleBatchStatus('asked')}
              onReviewSelected={() => {
                handleReviewSelected()
              }}
              onDeleteSelected={handleBatchDelete}
              onClearSelection={clearSelection}
            />
          </>
        )}
      </div>

      {deleteDialog}
      {editing && (
        <QuestionEditModal lessonId={id} question={editing} open onClose={() => setEditing(null)} />
      )}

      {!isSelectionMode && (
        <UnitStrip
          target="recaller"
          units={(unitsData?.units ?? []).map((unit) => {
            const classification = relevance.data?.units.find((u) => u.unit_id === unit.unit_id)
            return {
              unit_id: unit.unit_id,
              title: unit.title,
              included: unit.selected,
              unclassified:
                relevance.data?.mode !== 'disabled' &&
                !!classification &&
                (classification.stale || !classification.prediction),
            }
          })}
          rule={unitsData?.custom ? 'Scelta personalizzata' : 'Alle domande vanno le unità rilevanti'}
          onSelect={() => setUnitModalOpen(true)}
          onClassifier={onSwitchToClassifier}
          classifierEnabled={!!relevance.data && relevance.data.mode !== 'disabled'}
          classifierUpdated={!!summary && summary.missing + summary.stale + summary.errors === 0}
        />
      )}

      <Modal open={unitModalOpen} onClose={() => setUnitModalOpen(false)} title="Unità per le domande">
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-muted-foreground">
            <span>
              {selectedUnitsCount} di {totalUnits} unità selezionate ·{' '}
              {unitsData?.custom ? 'scelta personalizzata' : 'solo rilevanti'}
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

          <ul
            className="flex max-h-72 flex-col gap-1 divide-y divide-border/50 overflow-y-auto"
            aria-label="Elenco unità per le domande"
          >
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
