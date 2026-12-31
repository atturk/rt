import { Brain, SlidersHorizontal } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import type { Schemas } from '@/api/client'
import { useDailyReview, usePostponeDailyReview } from '@/api/dailyReview'
import { useLessons } from '@/api/hooks'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { IconButton } from '@/components/ui/icon-button'
import { lessonTitle } from '@/lib/format'
import { DAILY_REVIEW_PREFERENCE, usePreference } from '@/lib/preferences'
import { DAILY_FILTERS_ID, DailyQuestionResults, DailyQuestionsSkeleton, DailyReviewFilters } from './DailyReviewFilters'
import { reviewQuestionKey, useDailyQuestionFilter, type ReviewFilters, type ReviewResult } from './useDailyQuestionFilter'
import { LightweightSession, RecallSessionContent, RecallSessionHeader } from './LightweightSession'

type DailyItem = Schemas['DailyReviewItem']
type QueueItem = {
  lessonId: number
  lessonTitle: string
  questionId: string
  question?: ReviewResult['question']
}

function questionKey(item: QueueItem) {
  return reviewQuestionKey(item.lessonId, item.questionId)
}

function DailyScreen({ count, action, sidebar, onClose, children }: {
  count?: number
  action?: ReactNode
  sidebar?: ReactNode
  onClose?: () => void
  children: ReactNode
}) {
  return (
    <div className="flex flex-1 flex-col bg-background" data-testid="recall-session-page"
      onKeyDown={event => {
        if (event.key !== 'Escape' || !onClose || event.defaultPrevented) return
        event.preventDefault()
        onClose()
      }}>
      <RecallSessionHeader
        title="Ripasso di oggi"
        back={{ to: '/', label: 'Esci' }}
        actions={<>
          {count !== undefined && <span className="shrink-0 text-meta text-muted-foreground">{count} da porre</span>}
          {action}
        </>}
      />
      <div className="flex flex-1 flex-col md:flex-row">
        {sidebar}
        <RecallSessionContent>{children}</RecallSessionContent>
      </div>
    </div>
  )
}

function DisabledReview() {
  return (
    <DailyScreen>
      <p className="text-body">
        Il ripasso giornaliero è disattivato.{' '}
        <Link to="/impostazioni/domande" className="text-link underline">Apri Impostazioni › Domande</Link>
      </p>
    </DailyScreen>
  )
}

function DailyAgenda({ items, error, retry }: { items: DailyItem[]; error: unknown; retry: () => void }) {
  const [params] = useSearchParams()
  const materia = params.get('materia') ?? ''
  const docente = params.get('docente') ?? ''
  const data = params.get('data') ?? ''
  const [filters, setFilters] = useState<ReviewFilters>(() => ({
    lesson: [materia, docente].filter(Boolean).join(' '),
    date: data,
    visibility: 'all',
    schedule: 'all',
    outcome: 'all',
    question: '',
  }))
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [onlyFiltered, setOnlyFiltered] = useState(false)
  const [applied, setApplied] = useState<{ key: string; items?: ReviewResult[] } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  // Mantiene la domanda corrente anche se una risposta la fa sparire dalla coda dell'API.
  const [queue] = useState(items)
  const [dailyCompleted, setDailyCompleted] = useState<ReadonlySet<string>>(() => new Set())
  const [filteredCompleted, setFilteredCompleted] = useState<ReadonlySet<string>>(() => new Set())
  const [position, setPosition] = useState(1)
  const [evaluationLocked, setEvaluationLocked] = useState(false)
  const [answerComplete, setAnswerComplete] = useState(false)
  const postpone = usePostponeDailyReview()
  const browsing = filtersOpen || Boolean(applied && !applied.items)
  const needsLessonMetadata = queue.length > 0 && Boolean(docente || data)
  const lessons = useLessons({}, browsing || needsLessonMetadata)

  const dueItems = queue.filter(item => !dailyCompleted.has(reviewQuestionKey(item.lesson_id, item.question_id)))
  const dueIds = new Set(dueItems.map(item => reviewQuestionKey(item.lesson_id, item.question_id)))
  const preview = useDailyQuestionFilter(filters, lessons.data, dueIds, browsing)
  const previewPending = lessons.isPending || preview.pending
  const previewError = lessons.error || preview.error

  if (applied && !applied.items && !filtersOpen && !previewPending && !previewError) {
    setApplied({ ...applied, items: preview.results })
  }

  const lessonById = new Map(lessons.data?.map(lesson => [lesson.id, lesson]))
  const scheduled: QueueItem[] = dueItems.filter(item => {
    const lesson = lessonById.get(item.lesson_id)
    return (!materia || item.materia === materia) &&
      (!docente || lesson?.docente === docente) && (!data || lesson?.data.slice(0, 10) === data)
  }).map(item => ({ lessonId: item.lesson_id, questionId: item.question_id, lessonTitle: item.lesson_title }))
  const pending = applied ? (applied.items ?? []).filter(({ lesson, question }) =>
    !filteredCompleted.has(reviewQuestionKey(lesson.id, question.id))).map(({ lesson, question }) => ({
      lessonId: lesson.id, questionId: question.id, lessonTitle: lessonTitle(lesson), question,
    })) : scheduled
  const current: QueueItem | undefined = pending[0]
  const currentIsDue = current != null && dueIds.has(questionKey(current))

  const complete = (item: QueueItem) => {
    const key = questionKey(item)
    if (dueIds.has(key)) setDailyCompleted(previous => new Set(previous).add(key))
    if (applied) setFilteredCompleted(previous => new Set(previous).add(key))
    setAnswerComplete(false)
  }

  const closeFilters = () => {
    const key = JSON.stringify(filters)
    const changingQueue = onlyFiltered ? applied?.key !== key : applied !== null
    if (changingQueue) {
      if (answerComplete && current) complete(current)
      setApplied(onlyFiltered ? { key, items: previewPending || previewError ? undefined : preview.results } : null)
      setFilteredCompleted(new Set())
      setPosition(1)
      setEvaluationLocked(false)
      postpone.reset()
    }
    setFiltersOpen(false)
    trigger.current?.focus()
  }

  const advance = (item: QueueItem) => {
    complete(item)
    setPosition(previous => previous + 1)
  }

  const retryPreview = () => {
    if (lessons.isError) void lessons.refetch()
    preview.retry()
  }
  const preparing = applied && !applied.items ? previewPending : needsLessonMetadata && lessons.isPending
  const preparingError = applied && !applied.items ? previewError : needsLessonMetadata ? lessons.error : null

  return (
    <DailyScreen
      count={filtersOpen ? preview.results.length : pending.length}
      action={(
        <IconButton
          ref={trigger}
          label={filtersOpen ? 'Chiudi filtri' : 'Apri filtri'}
          icon={SlidersHorizontal}
          active={filtersOpen || applied !== null}
          aria-expanded={filtersOpen}
          aria-controls={filtersOpen ? DAILY_FILTERS_ID : undefined}
          disabled={!filtersOpen && (evaluationLocked || postpone.isPending)}
          onClick={filtersOpen ? closeFilters : () => setFiltersOpen(true)}
        />
      )}
      sidebar={filtersOpen && (
        <DailyReviewFilters filters={filters} onChange={setFilters}
          onlyFiltered={onlyFiltered} onOnlyFiltered={setOnlyFiltered} onClose={closeFilters} />
      )}
      onClose={filtersOpen ? closeFilters : undefined}
    >
      {filtersOpen && (
        <>
          <ActionErrorAlert error={previewError} onDismiss={retryPreview} dismissLabel="Riprova" />
          {previewPending
            ? <DailyQuestionsSkeleton />
            : (!previewError || preview.results.length > 0) && <DailyQuestionResults results={preview.results} />}
        </>
      )}

      <div hidden={filtersOpen}>
        <div className="flex flex-col gap-5">
          <ActionErrorAlert error={error} onDismiss={retry} dismissLabel="Riprova" />
          <ActionErrorAlert error={preparingError} onDismiss={retryPreview} dismissLabel="Riprova" />
          <ActionErrorAlert error={postpone.error} onDismiss={postpone.reset} />
          {preparing && <DailyQuestionsSkeleton />}
          {current ? (
            <LightweightSession
              key={`${applied?.key ?? 'daily'}:${questionKey(current)}`}
              lessonId={current.lessonId}
              dailyQuestionId={currentIsDue ? current.questionId : undefined}
              dailyQueue={{
                lessonTitle: current.lessonTitle,
                position,
                hasMore: pending.length > 1,
                postponing: postpone.isPending,
                practiceQuestion: currentIsDue ? undefined : current.question,
                onEvaluationLock: setEvaluationLocked,
                onAnswerComplete: setAnswerComplete,
                onAdvance: () => advance(current),
                onPostpone: currentIsDue ? () => postpone.mutate(
                  { lessonId: current.lessonId, questionId: current.questionId },
                  { onSuccess: () => advance(current) },
                ) : undefined,
              }}
            />
          ) : !preparing && !preparingError && (
            <div className="rounded-lg border bg-card p-6 text-center" role="status" data-testid="daily-review-empty">
              <Brain className="mx-auto mb-3 size-8 text-muted-foreground" aria-hidden />
              <p className="text-body font-semibold">
                {applied
                  ? filteredCompleted.size ? 'Hai finito le domande filtrate.' : 'Nessuna domanda corrisponde ai filtri.'
                  : dailyCompleted.size ? 'Hai finito il ripasso di oggi.' : 'Nessuna domanda in scadenza oggi.'}
              </p>
            </div>
          )}
        </div>
      </div>
    </DailyScreen>
  )
}

function DailyQueue() {
  const query = useDailyReview('')
  if (query.data?.enabled === false) return <DisabledReview />
  const retry = () => void query.refetch()
  if (!query.data || (query.isFetching && !query.isFetchedAfterMount)) {
    return (
      <DailyScreen>
        <ActionErrorAlert error={query.error} onDismiss={retry} dismissLabel="Riprova" />
        {query.isFetching && <DailyQuestionsSkeleton />}
      </DailyScreen>
    )
  }
  return <DailyAgenda items={query.data.items} error={query.error} retry={retry} />
}

export function DailyReviewPage() {
  const [enabled] = usePreference(DAILY_REVIEW_PREFERENCE, true)
  return enabled === false ? <DisabledReview /> : <DailyQueue />
}

export function DailyReviewSession() {
  const { questionId } = useParams()
  const [enabled] = usePreference(DAILY_REVIEW_PREFERENCE, true)
  if (enabled === false) return <DisabledReview />
  return <LightweightSession key={questionId} dailyQuestionId={questionId} />
}
