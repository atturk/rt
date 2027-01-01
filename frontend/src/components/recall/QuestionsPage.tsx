import { Brain, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { useAllQuestions, usePostponeDailyReview } from '@/api/dailyReview'
import { useIssues, useLessons } from '@/api/hooks'
import { useQuestionSettings } from '@/api/questionSettings'
import { BASE_RECALL_TYPES, useQuestionActions, useRecallQuestions, useRecallTypes, useStudyLesson, type RecallType } from '@/api/recall'
import { pageClient, randomId } from '@/api/pageClient'
import { useReviewSync, useSharedReview, type SharedReview } from '@/api/sharedReview'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { QuestionEditModal } from '@/components/lesson/panels/QuestionEditModal'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { cn } from '@/lib/utils'
import { lessonTitle } from '@/lib/format'
import { isoDay } from '@/lib/lessonView'
import { shortDate, subjectName } from '@/lib/lessonsPage'
import { compileLessonSearch } from '@/lib/lessonSearch'
import { compileQuestionSearch } from '@/lib/questionSearch'
import { DAILY_REVIEW_PREFERENCE, usePreference } from '@/lib/preferences'
import {
  buildQueue, filterQuestions, itemKey, matchKey, presetFilters, presetFromParams, presetPool, questionKey, resumedReview, samePreset,
  type HeldAnswer, type QuestionFilters, type QuestionPool, type QuestionPreset, type QuestionResult, type QueueItem,
  type SavedReview,
} from '@/lib/questionPool'
import { useRecallReviewPreference } from '@/lib/recallReviewPreference'
import { useConfirmQuestionDelete } from './DeleteQuestion'
import { EmptyGeneration } from './EmptyGeneration'
import { LightweightSession, RecallSessionContent, RecallSessionHeader, type SessionProgress } from './LightweightSession'
import { QuestionSettings } from './QuestionSettings'
import { ScreenSettings, ScreenSettingsButton } from '@/components/shell/ScreenSettings'
import { useStudyStatuses } from '@/components/lessons/useStudyStatuses'
import { dailyLeft, useReviewOptions } from '@/lib/reviewPrefs'
import { SCREEN_PANEL_PARAM, revealFoundSetting } from '@/lib/screenPanel'
import { QuestionFiltersContent, QuestionReviewButton, QuestionSelectionBar } from './QuestionFilters'
import { QuestionResults, QuestionsSkeleton } from './QuestionResults'

const RecallReview = lazy(() => import('./RecallReview'))

const SEARCH_DELAY_MS = 180
const DELETED_TYPE = '_deleted'

type UnitReview = {
  title: string
  headerAction?: ReactNode
  headerStrip?: ReactNode
  suggestions?: boolean
  suggestedQtype?: RecallType | null
  onBack: () => void
  /** Finite le domande dell'unità: avanti nello Studio (unità o lezione successiva). */
  onDone?: () => void
  doneLabel?: string
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Domande da porre della lezione ferme finché la Verifica della loro unità non è chiusa. */
function PendingReviewNote({ lessonId }: { lessonId: number }) {
  const issues = useIssues(lessonId)
  const units = new Set((issues.data?.items ?? [])
    // Come il server e il pannello Domande: le segnalazioni ASR non bloccano le domande.
    .filter(item => (!item.decision || item.needs_reconfirmation) && !String((item.issue as { type?: string })?.type ?? '').startsWith('ERR_ASR'))
    .map(item => String((item.issue as { unit_id?: string })?.unit_id || ''))
    .filter(Boolean))
  const questions = useRecallQuestions(lessonId, false, units.size > 0)
  const count = (questions.data?.questions ?? [])
    .filter(question => (question.status === 'pending' || question.status === 'asked') && question.unit_ids.some(unit => units.has(unit))).length
  if (!units.size || !count) return null
  return (
    <p className="mt-2 text-meta text-muted-foreground" data-testid="pending-review-note">
      {plural(count, 'domanda', 'domande')} in attesa della Verifica{' · '}
      <Link to={`/lezioni/${lessonId}?panel=verifica`} className="font-semibold text-link hover:underline">Apri Verifica</Link>
    </p>
  )
}

const IDLE: SessionProgress = { taken: false, evaluating: false, engaged: false, rounds: 0 }

function QuestionsLoading({ unit }: { unit?: UnitReview }) {
  return (
    <div className="flex flex-1 flex-col bg-background" data-testid="recall-session-page">
      <RecallSessionHeader title={unit ? unit.title : 'Domande'} back={unit ? { onClick: unit.onBack, label: 'Torna allo studio' } : { to: '/', label: 'Esci' }}
        strip={unit?.headerStrip} actions={unit?.headerAction} />
      <RecallSessionContent><QuestionsSkeleton /></RecallSessionContent>
    </div>
  )
}

/** Prima si legge il ripasso aperto, anche su un altro dispositivo: decide da quale domanda si parte. */
function QuestionsScreen(props: { preset: QuestionPreset; scope: string; unit?: UnitReview }) {
  const shared = useSharedReview(props.scope)
  if (!shared.isFetchedAfterMount) return <QuestionsLoading unit={props.unit} />
  return <QuestionsReview {...props} shared={shared.data} />
}

/**
 * La pagina di tutte le domande: ripasso una domanda alla volta, filtri, selezione e registro.
 * La usano la barra, la lezione, le selezioni e lo Studio (con `unit`).
 */
function QuestionsReview({ preset, scope, unit, shared }: { preset: QuestionPreset; scope: string; unit?: UnitReview; shared: SharedReview | undefined }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [dailyEnabled] = usePreference(DAILY_REVIEW_PREFERENCE, true)
  const [reviewEnabled] = useRecallReviewPreference()
  // Aprendo un indirizzo a mano la voce è sempre «default»: conta anche da dove si parte.
  const entry = `${location.key} ${JSON.stringify(preset)}`
  const [saved] = useState(() => resumedReview(shared, { preset, entry, client: pageClient(), day: isoDay(new Date()), unit: Boolean(unit) }))
  const [pool, setPool] = useState<QuestionPool | null>(saved?.pool ?? null)
  /** Ripasso in corso, lo stesso su tutti i dispositivi; cambia scegliendo altre domande. */
  const [review, setReview] = useState(() => saved ? { id: saved.id, preset: saved.preset, day: saved.day } : { id: randomId(), preset, day: isoDay(new Date()) })
  const startReview = () => setReview({ id: randomId(), preset, day: isoDay(new Date()) })
  /** Ripreso da prima: le domande fatte altrove nel frattempo si tolgono appena arrivano i dati. */
  const [stale, setStale] = useState(saved !== null && saved.pool.kind !== 'custom')
  const [progress, setProgress] = useState(IDLE)
  /** Domanda rimasta aperta solo qui, perché c'era una risposta cominciata. */
  const [held, setHeld] = useState<string | null>(() => saved?.evaluating && itemKey(saved.evaluating) === itemKey(saved.pool.queue[0]) ? itemKey(saved.evaluating) : null)
  /** Risposte già date alla domanda aperta, viste da un altro dispositivo. */
  const [sharedRounds, setSharedRounds] = useState(saved?.rounds ?? null)
  const [filters, setFilters] = useState<QuestionFilters>(saved?.filters ?? (() => presetFilters(preset)))
  const [selected, setSelected] = useState<string[] | null>(saved ? saved.selected : preset.kind === 'chosen' ? preset.keys : null)
  const [reviewed, setReviewed] = useState<ReadonlySet<string>>(() => new Set(saved?.reviewed))
  /** Filtri e selezione all'apertura: chiudendo senza cambiare niente il ripasso resta com'è. */
  const [options] = useReviewOptions()
  const [searchParams] = useSearchParams()
  const reviewRule = `${options.order} ${options.limit} ${options.daily}`
  const [opened, setOpened] = useState<{ filters: QuestionFilters; selected: string[] | null; rule: string } | null>(
    () => (preset.kind === 'lessons' && preset.answers) || (!unit && searchParams.has(SCREEN_PANEL_PARAM)) ? { filters, selected, rule: reviewRule } : null)
  const filtersOpen = opened !== null
  useEffect(() => { if (searchParams.has(SCREEN_PANEL_PARAM)) revealFoundSetting(location.state) }, []) // oxlint-disable-line react-hooks/exhaustive-deps
  const [turn, setTurn] = useState(0)
  const [evaluationLocked, setEvaluationLocked] = useState(false)
  const [answerComplete, setAnswerComplete] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [summarySeen, setSummarySeen] = useState(false)
  const [editing, setEditing] = useState<QuestionResult | null>(null)
  const [query, setQuery] = useState(filters.question.trim())

  const finished = pool !== null && pool.queue.length === 0
  const questions = useAllQuestions(false, filtersOpen || !pool || finished || stale)
  const lessons = useLessons()
  const text = filters.question.trim()
  const search = useAllQuestions(true, filtersOpen && text !== '')
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text), SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [text])
  const postpone = usePostponeDailyReview()
  const actions = useQuestionActions()
  const { confirmDelete, deleteDialog } = useConfirmQuestionDelete()
  const settings = useQuestionSettings()

  const lessonList = useMemo(() => lessons.data ?? [], [lessons.data])
  const lessonById = useMemo(() => new Map(lessonList.map(lesson => [lesson.id, lesson])), [lessonList])
  const items = useMemo(() => questions.data?.items ?? [], [questions.data])

  const left = dailyLeft(options.daily, questions.data?.done_today ?? 0)

  // Le prime domande si scelgono una volta sola, sui dati appena letti: una risposta non le rimescola.
  if (!pool && questions.data && questions.isFetchedAfterMount && lessons.data) setPool(presetPool(preset, items, lessonList, options, left))

  if (stale && pool && questions.data && questions.isFetchedAfterMount && lessons.data) {
    setStale(false)
    const kept = presetPool(preset, items, lessonList, { ...options, limit: 0 }).queue
    const open = new Map(kept.map(item => [itemKey(item), item]))
    const queue = pool.queue.filter((item, index) => index === 0 || item.later || open.has(itemKey(item)))
    if (queue.length < pool.queue.length) setPool({ ...pool, queue })
  }

  // ---------------------------------------------------------------- altri dispositivi

  const front = pool?.queue[0]
  const frontKey = front && itemKey(front)
  // Appena risposta, per gli altri la domanda è finita: qui resta aperto l'esito.
  const passed = frontKey !== undefined && ((progress.taken && !front?.later) || held === frontKey)
  const rounds = Math.max(progress.rounds, sharedRounds && sharedRounds.key === frontKey ? sharedRounds.count : 0)
  const outgoing: SavedReview | null = !pool || filtersOpen ? null : {
    ...review, entry, filters, selected, reviewed: [...reviewed],
    pool: passed ? { ...pool, queue: pool.queue.slice(1), position: pool.position + 1 } : pool,
    rounds: !passed && frontKey && rounds ? { key: frontKey, count: rounds } : null,
    evaluating: passed && progress.evaluating ? front : null,
  }
  const { close } = useReviewSync({
    scope, remote: shared, review: outgoing,
    follows: other => other.id === review.id || (samePreset(other.preset, preset) && (other.pool.kind !== 'due' || other.day === isoDay(new Date()))),
    adopt: (other, done) => {
      const next = other.pool.queue.filter(item => !done.includes(itemKey(item)))
      const first = next[0]
      const same = front && first && itemKey(first) === frontKey && Boolean(first.later) === Boolean(front.later)
      if (front && progress.engaged && !front.later && !same) {
        const rest = next.filter(item => itemKey(item) !== frontKey)
        setPool({ ...other.pool, queue: [front, ...rest], position: Math.max(1, other.pool.position - 1) })
        setHeld(frontKey!)
      } else {
        setPool({ ...other.pool, queue: next })
        setHeld(null)
        const moreRounds = other.rounds?.key === frontKey && (other.rounds?.count ?? 0) > rounds
        if (!same || (moreRounds && !progress.engaged)) {
          setTurn(previous => previous + 1)
          setAnswerComplete(false)
          setEvaluationLocked(false)
          setProgress(IDLE)
        }
      }
      setSharedRounds(other.rounds ?? null)
      setReview({ id: other.id, preset: other.preset, day: other.day })
      setReviewed(previous => new Set(other.id === review.id ? [...other.reviewed, ...previous] : other.reviewed))
      if (!filtersOpen) {
        setFilters(other.filters)
        setSelected(other.selected)
      }
    },
  })

  // ---------------------------------------------------------------- filtri

  const statuses = useStudyStatuses()
  const lessonSearch = useMemo(() => compileLessonSearch(filters.lesson, statuses), [filters.lesson, statuses])
  const scopedLessons = lessonList.filter(lesson =>
    (filters.lessonIds.length ? filters.lessonIds.includes(lesson.id) : !lessonSearch.empty && lessonSearch.test(lesson)))
  const unitLesson = scopedLessons.length === 1 ? scopedLessons[0].id : null
  const study = useStudyLesson(filtersOpen ? unitLesson : null)
  const types = settings.data?.types ?? []
  const typeName = (id: string) => BASE_RECALL_TYPES.find(type => type.id === id)?.nome ?? types.find(type => type.id === id)?.nome ?? 'Tipo eliminato'
  const questionSearch = useMemo(() => compileQuestionSearch(query, lessonById, typeName, statuses),
    [query, lessonById, settings.data, statuses]) // oxlint-disable-line react-hooks/exhaustive-deps
  const textKeys = useMemo(() => text && search.data ? new Set(search.data.items.filter(questionSearch.test).map(matchKey)) : null,
    [text, search.data, questionSearch])
  const unknownFilters = [...(filters.lessonIds.length ? [] : lessonSearch.unknown), ...(text ? questionSearch.unknown : [])]
  const results = useMemo(() => filtersOpen ? filterQuestions(items, lessonList, filters, textKeys, statuses) : [],
    [filtersOpen, items, lessonList, filters, textKeys, statuses])
  const searching = text !== '' && (text !== query || search.isPending)
  const pending = questions.isPending || lessons.isPending || (searching && !search.isError)
  const error = questions.error || lessons.error || (text ? search.error : null)
  const known = useMemo(() => new Set(items.map(matchKey)), [items])
  const selectedKeys = useMemo(() => new Set((selected ?? []).filter(key => known.has(key))), [selected, known])
  const resultKeys = results.map(matchKey)
  const target = selected ? [...selectedKeys] : pending || error ? [] : resultKeys
  // Il limite vale per le domande filtrate: quelle scelte a mano si fanno tutte.
  // Con i filtri di partenza sono le domande del giorno: vale anche il massimo, finché non è raggiunto.
  const daily = preset.kind === 'due' && !selected && left > 0 && JSON.stringify(filters) === JSON.stringify(presetFilters(preset))
  const targetCount = selected ? target.length : Math.min(target.length, options.limit || Infinity, daily ? left : Infinity)

  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (filtersOpen) for (const item of filterQuestions(items, lessonList, { ...filters, types: [] }, textKeys, statuses)) counts.set(item.type, (counts.get(item.type) ?? 0) + 1)
    return counts
  }, [filtersOpen, items, lessonList, filters, textKeys, statuses])
  const typeOption = (id: string) => ({ value: id, label: typeName(id), count: typeCounts.get(id) ?? 0 })
  const deletedTypes = [...new Set(items.map(item => item.type))].filter(id => id === DELETED_TYPE || (settings.data && typeName(id) === 'Tipo eliminato'))
  const typeGroups = [BASE_RECALL_TYPES.map(type => typeOption(type.id)), [...types.map(type => typeOption(type.id)), ...deletedTypes.map(typeOption)]]
    .filter(group => group.length > 0)

  const openFilters = (change: Partial<QuestionFilters> = {}) => {
    const next = {
      filters: { ...filters, ...change },
      // Di un ripasso scelto a mano restano spuntate le domande ancora da fare.
      selected: selected && pool?.queue.length ? pool.queue.map(itemKey) : null,
      rule: reviewRule,
    }
    setFilters(next.filters)
    setSelected(next.selected)
    setOpened(next)
  }

  const closePanel = () => setOpened(null)


  const startPool = (matches: Parameters<typeof buildQueue>[0], kind: QuestionPool['kind'] = 'custom', limit = options.limit) => {
    const current = pool?.queue[0]
    // Gli esiti tenuti per la fine restano in coda anche cambiando domande.
    const later = pool?.queue.filter(item => item.later) ?? []
    const waiting = new Set(later.map(itemKey))
    const fresh = buildQueue(matches.filter(item => !waiting.has(matchKey(item))), { order: options.order, limit, lessons: lessonList })
    let queue = [...fresh.slice(0, kind === 'due' ? left : undefined), ...later]
    // La domanda aperta resta davanti se è fra le scelte; se ha già avuto risposta è finita.
    const open = current && queue.find(item => itemKey(item) === itemKey(current))
    if (open) {
      const rest = queue.filter(item => item !== open)
      queue = answerComplete ? rest : [{ ...current }, ...rest]
    }
    if (!open || answerComplete) {
      setTurn(previous => previous + 1)
      setAnswerComplete(false)
      setEvaluationLocked(false)
      setProgress(IDLE)
    }
    setHeld(null)
    setStale(false)
    startReview()
    setPool({ kind, position: 1, queue })
    setReviewed(new Set())
    setSummarySeen(false)
    postpone.reset()
  }

  const applyFilters = () => {
    const keys = new Set(target)
    const chosen = items.filter(item => keys.has(matchKey(item)))
    startPool(chosen, daily ? 'due' : 'custom', selected ? 0 : options.limit)
    closePanel()
  }

  const closeFilters = () => {
    if (!opened) return
    const changed = JSON.stringify({ filters, selected }) !== JSON.stringify({ filters: opened.filters, selected: opened.selected })
    if (changed && target.length > 0) return applyFilters()
    // Cambiati solo ordine o numero: le stesse domande, ricomposte.
    if (!changed && pool?.queue.length && opened.rule !== reviewRule) {
      if (pool.kind === 'custom') {
        const keys = new Set(pool.queue.map(itemKey))
        startPool(items.filter(item => keys.has(matchKey(item))), 'custom', selected ? 0 : options.limit)
      } else startPool(filterQuestions(items, lessonList, presetFilters(preset.kind === 'lessons' ? { ...preset, answers: false } : preset)), pool.kind)
    }
    setFilters(opened.filters)
    setSelected(opened.selected)
    closePanel()
  }

  const changeFilters = (next: QuestionFilters) => {
    // I numeri delle unità valgono dentro una lezione sola.
    const scoped = next.lessonIds.length === 1 || (!next.lessonIds.length && next.lesson === filters.lesson && unitLesson !== null)
    setFilters(scoped ? next : { ...next, unit: '' })
  }

  const allSelected = resultKeys.length > 0 && resultKeys.every(key => selectedKeys.has(key))
  const toggleAll = () => {
    const shown = new Set(resultKeys)
    setSelected(allSelected
      ? [...selectedKeys].filter(key => !shown.has(key))
      : [...new Set([...selectedKeys, ...resultKeys])])
  }

  const retry = () => {
    if (lessons.isError) void lessons.refetch()
    if (questions.isError) void questions.refetch()
    if (search.isError) void search.refetch()
  }

  // ---------------------------------------------------------------- ripasso

  const current: QueueItem | undefined = pool?.queue[0]
  const updateQueue = (change: (queue: QueueItem[]) => QueueItem[], step = 0) => {
    setPool(previous => previous && { ...previous, queue: change(previous.queue), position: previous.position + step })
    setTurn(previous => previous + 1)
    setAnswerComplete(false)
    setEvaluationLocked(false)
    setProgress(IDLE)
    setHeld(null)
  }
  /** Domande ancora da fare; dietro, gli esiti da vedere alla fine. */
  const waiting = pool?.queue.filter(item => item.later).length ?? 0
  const markReviewed = (item: QueueItem) => setReviewed(previous => previous.has(itemKey(item)) ? previous : new Set(previous).add(itemKey(item)))
  const holdResult = (item: QueueItem, held?: HeldAnswer) => {
    markReviewed(item)
    updateQueue(queue => [...without(itemKey(item))(queue), { ...item, later: true, held }], 1)
  }
  const without = (key: string) => (queue: QueueItem[]) => queue.filter(item => itemKey(item) !== key)

  const deleteQuestion = (lessonId: number, questionId: string) => confirmDelete(1, () => {
    actions.mutate({ lessonId, questionId, action: 'delete' }, {
      onSuccess: () => {
        const key = questionKey(lessonId, questionId)
        setSelected(previous => previous && previous.filter(item => item !== key))
        if (current && itemKey(current) === key) updateQueue(without(key))
        else setPool(previous => previous && { ...previous, queue: without(key)(previous.queue) })
      },
    })
  })

  const reviewedByLesson = useMemo(() => {
    const map = new Map<number, Set<string>>()
    for (const key of reviewed) {
      const split = key.indexOf(':')
      const lessonId = Number(key.slice(0, split))
      map.set(lessonId, (map.get(lessonId) ?? new Set()).add(key.slice(split + 1)))
    }
    return map
  }, [reviewed])
  const presetLessons = preset.kind === 'lessons' ? preset.lessonIds : preset.kind === 'unit' ? [preset.lessonId] : []
  const singleLesson = presetLessons.length === 1 ? presetLessons[0] : null
  const summaryLessons = [...new Set([...presetLessons, ...reviewedByLesson.keys()])]
  const exitPath = preset.kind === 'lessons' && singleLesson ? `/lezioni/${singleLesson}` : '/'

  const leave = () => {
    close()
    if (unit) unit.onBack()
    else void navigate(exitPath)
  }
  const openSummary = () => {
    setSummarySeen(true)
    setSummaryOpen(true)
  }
  const end = () => {
    if (reviewEnabled && summaryLessons.length) openSummary()
    else leave()
  }
  const advance = (item: QueueItem) => {
    // «Fine» apre il riepilogo; tornando al ripasso, la volta dopo chiude davvero.
    if (pool?.queue.length === 1 && reviewEnabled && !summarySeen) openSummary()
    else updateQueue(without(itemKey(item)), 1)
  }

  // Finito un ripasso col limite: le altre domande dello stesso ripasso.
  const remaining = !finished || (!options.limit && preset.kind !== 'due') || questions.isFetching || pool?.kind === 'custom' || preset.kind === 'chosen' ? 0
    : filterQuestions(items, lessonList, presetFilters(preset.kind === 'lessons' ? { ...preset, answers: false } : preset))
      .filter(item => !reviewed.has(matchKey(item))).length
  const more = Math.min(remaining, options.limit || Infinity, pool?.kind === 'due' ? left : Infinity)
  /** Massimo del giorno raggiunto con altre domande ancora in scadenza. */
  const capped = pool?.kind === 'due' && left === 0 && remaining > 0

  const wrongFilters: QuestionFilters = { ...presetFilters(preset), types: [], visibility: 'seen', schedule: 'all', outcome: 'sbagliata' }
  const wrong = !finished || questions.isFetching ? [] : presetLessons.length
    ? filterQuestions(items, lessonList, wrongFilters)
    : items.filter(item => item.outcome === 'sbagliata' && reviewed.has(matchKey(item)))

  const rebuild = async () => {
    const { data } = await questions.refetch()
    setReviewed(new Set())
    setTurn(previous => previous + 1)
    startReview()
    if (data) setPool(presetPool(preset, data.items, lessonList, options, dailyLeft(options.daily, data.done_today ?? 0)))
  }

  const lessonLabel = filters.lessonIds.length === 1
    ? (lessonById.get(filters.lessonIds[0]) ? lessonTitle(lessonById.get(filters.lessonIds[0])!) : 'Lezione')
    : plural(filters.lessonIds.length, 'lezione', 'lezioni')
  const currentLesson = current && lessonById.get(current.lessonId)
  const preparing = !pool && !error

  const emptyTitle = capped ? 'Hai finito le domande di oggi.'
    : reviewed.size || (pool && pool.position > 1)
    ? 'Hai finito queste domande.'
    : pool?.kind === 'due'
      ? dailyEnabled === false ? 'Il ripasso giornaliero è disattivato.' : 'Nessuna domanda in scadenza oggi.'
      : pool?.kind === 'pending' ? 'Nessuna domanda da porre.' : 'Nessuna domanda da ripassare.'

  const screen = (
    <div className="flex flex-1 flex-col bg-background" data-testid="recall-session-page" hidden={summaryOpen}
>
      <RecallSessionHeader
        title={unit ? unit.title : 'Domande'}
        back={unit ? { onClick: unit.onBack, label: 'Torna allo studio' } : { to: exitPath, label: 'Esci' }}
        strip={unit?.headerStrip}
        actions={<>
          {(filtersOpen ? !pending : current) && (
            <span className="shrink-0 text-meta text-muted-foreground" data-testid="questions-count">
              {filtersOpen ? plural(results.length, 'domanda', 'domande')
                : current?.later ? plural(waiting, 'esito', 'esiti') : `${pool!.queue.length - waiting} da fare`}
            </span>
          )}
          {unit?.headerAction}
          <ScreenSettingsButton
            label="Filtri e impostazioni"
            testId="question-filters-btn"
            open={filtersOpen}
            dot={pool?.kind === 'custom'}
            disabled={!filtersOpen && (evaluationLocked || postpone.isPending)}
            onToggle={filtersOpen ? closeFilters : () => openFilters()}
          />
        </>}
      />
      <div className={cn('rt-screen-body flex flex-1 flex-col', filtersOpen && 'max-md:pb-[75dvh]')}>
        {filtersOpen && (
          <ScreenSettings title="Filtri e impostazioni" testId="question-filters" closeLabel="Chiudi e applica" interactive onClose={closeFilters}
            actions={<IconButton label="Azzera i filtri" icon={RotateCcw}
              onClick={() => { setFilters(presetFilters({ kind: 'chosen', keys: [] })); setSelected(null) }} />}
            toolbar={<QuestionSelectionBar active={selected !== null} count={selectedKeys.size} allSelected={allSelected} hasResults={results.length > 0}
              onToggle={() => setSelected(selected ? null : [])} onSelectAll={toggleAll} />}
            footer={<div className="shrink-0 border-t px-4 py-3"><QuestionReviewButton count={targetCount} onClick={applyFilters} /></div>}>
            <QuestionFiltersContent filters={filters} onChange={changeFilters} lessonLabel={lessonLabel} types={typeGroups}
              units={(unitLesson !== null && study.data?.units || []).map(item => ({ id: item.id, label: `${item.id} ${item.title}` }))} />
            <QuestionSettings />
          </ScreenSettings>
        )}
        <RecallSessionContent>
          <ActionErrorAlert error={error} onDismiss={retry} dismissLabel="Riprova" />
          <ActionErrorAlert error={actions.error} onDismiss={actions.reset} />
          {filtersOpen && (pending && !error
            ? <QuestionsSkeleton />
            : (!error || results.length > 0) && (
              <QuestionResults key={JSON.stringify(filters)} results={results} typeName={typeName} selecting={selected !== null} selected={selectedKeys}
                busy={actions.isPending} unknownFilters={unknownFilters} onEdit={setEditing}
                onToggle={key => setSelected([...(selectedKeys.has(key) ? [...selectedKeys].filter(item => item !== key) : [...selectedKeys, key])])}
                onStatus={(question, action) => actions.mutate({ lessonId: question.lesson_id, questionId: question.question_id, action })}
                onDelete={question => deleteQuestion(question.lesson_id, question.question_id)} />
            ))}

          <div hidden={filtersOpen}>
            <div className="flex flex-col gap-5">
              <ActionErrorAlert error={postpone.error} onDismiss={postpone.reset} />
              {preparing && <QuestionsSkeleton />}
              {current ? (
                <LightweightSession
                  key={`${itemKey(current)}:${turn}`}
                  lessonId={current.lessonId}
                  questionId={current.questionId}
                  queue={{
                    lessonTitle: currentLesson ? lessonTitle(currentLesson) : 'Lezione',
                    lessonDetails: currentLesson && [subjectName(currentLesson.materia), shortDate(currentLesson.data)].filter(Boolean).join(' · '),
                    position: pool!.position,
                    total: pool!.position - 1 + pool!.queue.length - waiting,
                    later: options.later,
                    showOrigin: options.origin,
                    resultsLeft: current.later ? waiting : 0,
                    held: current.held,
                    onHold: current.later ? undefined : held => holdResult(current, held),
                    hasMore: pool!.queue.length > 1,
                    postponing: postpone.isPending,
                    deleting: actions.isPending,
                    practice: !current.due,
                    seen: current.seen,
                    refill: pool!.kind === 'pending' && !unit,
                    onAdvance: () => advance(current),
                    onSkip: () => updateQueue(queue => {
                      const rest = without(itemKey(current))(queue)
                      return [...rest.filter(item => !item.later), current, ...rest.filter(item => item.later)]
                    }),
                    onRemove: () => updateQueue(without(itemKey(current))),
                    onDelete: () => deleteQuestion(current.lessonId, current.questionId),
                    onReplace: questionId => updateQueue(queue => queue.map(item =>
                      itemKey(item) === itemKey(current) ? { ...item, questionId, due: false, seen: false } : item)),
                    onPostpone: current.due ? () => postpone.mutate(
                      { lessonId: current.lessonId, questionId: current.questionId },
                      { onSuccess: () => updateQueue(without(itemKey(current)), 1) },
                    ) : undefined,
                    onReviewed: () => markReviewed(current),
                    onEnd: end,
                    onEvaluationLock: setEvaluationLocked,
                    onAnswerComplete: setAnswerComplete,
                    onProgress: setProgress,
                  }}
                />
              ) : finished && (
                <div className="rounded-lg border bg-card p-6 text-center" data-testid="recall-empty">
                  <Brain className="mx-auto mb-3 size-8 text-muted-foreground" aria-hidden />
                  <p className="text-body font-semibold" role="status">{emptyTitle}</p>
                  {capped && <p className="mt-2 text-meta text-muted-foreground" data-testid="daily-capped">{remaining === 1 ? 'Ne resta 1' : `Ne restano ${remaining}`} in scadenza.</p>}
                  {singleLesson !== null && !unit && <PendingReviewNote lessonId={singleLesson} />}
                  {singleLesson !== null && (
                    <EmptyGeneration lessonId={singleLesson} onGenerated={() => void rebuild()}
                      unit={unit && preset.kind === 'unit' ? { id: preset.unitId, suggestions: unit.suggestions, suggestedQtype: unit.suggestedQtype } : undefined} />
                  )}
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2 [&_button]:min-h-(--control-size)">
                    {more > 0 && <Button size="sm" onClick={() => void rebuild()}>Continua con {more}</Button>}
                    {wrong.length > 0 && (
                      <Button variant="outline" size="sm" onClick={() => { setSelected(null); startPool(wrong) }}>Ripassa le sbagliate ({wrong.length})</Button>
                    )}
                    <Button variant={pool?.kind === 'due' && !reviewed.size ? 'default' : 'outline'} size="sm"
                      onClick={() => openFilters({ schedule: capped ? 'due' : 'all', visibility: 'all', outcome: 'all' })}>
                      <SlidersHorizontal aria-hidden />Scegli le domande
                    </Button>
                    {reviewEnabled && summaryLessons.length > 0 && (
                      <Button variant="outline" size="sm" onClick={openSummary}>Apri il riepilogo</Button>
                    )}
                    {unit && <Button variant="outline" size="sm" onClick={unit.onBack}>Torna allo studio</Button>}
                    {unit?.onDone && <Button size="sm" onClick={unit.onDone} data-testid="recall-unit-done">{unit.doneLabel ?? 'Avanti'}</Button>}
                  </div>
                </div>
              )}
            </div>
          </div>
        </RecallSessionContent>
      </div>
      {editing && (
        <QuestionEditModal lessonId={editing.lesson_id} open onClose={() => setEditing(null)}
          question={{ id: editing.question_id, ...questionType(editing.type) }}
          onSaved={() => { if (current && itemKey(current) === matchKey(editing)) setTurn(previous => previous + 1) }} />
      )}
      {deleteDialog}
    </div>
  )

  return (
    <>
      {summaryOpen && (
        <Suspense fallback={<p role="status" className="p-4 text-body text-muted-foreground">Carico il riepilogo…</p>}>
          <RecallReview
            lessonIds={summaryLessons}
            unitId={preset.kind === 'unit' ? preset.unitId : undefined}
            questionIds={reviewedByLesson}
            onBack={() => setSummaryOpen(false)}
            onFinish={async () => leave()}
            onAdvance={unit?.onDone}
            advanceLabel={unit?.doneLabel}
            closing={false}
            error={null}
            onDismissError={() => {}}
          />
        </Suspense>
      )}
      {screen}
    </>
  )
}

function questionType(type: string) {
  return BASE_RECALL_TYPES.some(base => base.id === type)
    ? { type: type as 'quiz' | 'mirata' | 'vasta', custom_type: null }
    : { type: 'personalizzata' as const, custom_type: type === DELETED_TYPE ? null : type }
}

export function QuestionsPage() {
  const [params] = useSearchParams()
  const preset = presetFromParams(params)
  return <QuestionsScreen key={JSON.stringify(preset)} preset={preset} scope="pagina" />
}

/** Ripasso di un'unità dentro lo Studio: le vaste, che prendono più unità, si aggiungono dai filtri. */
export function UnitQuestions({ lessonId, unitId, ...unit }: UnitReview & { lessonId: number; unitId: string }) {
  const types = useRecallTypes(lessonId)
  if (types.isPending) return <QuestionsLoading unit={unit} />
  const preset: QuestionPreset = {
    kind: 'unit', lessonId, unitId,
    types: (types.data ?? BASE_RECALL_TYPES).map(type => type.id).filter(id => id !== 'vasta'),
  }
  return <QuestionsScreen key={`${lessonId}:${unitId}`} preset={preset} scope={`${lessonId}:${unitId}`} unit={unit} />
}
