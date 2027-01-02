import { BookOpen, Brain, Check, Download, Image, Info, LoaderCircle, SearchX, ShieldCheck, TriangleAlert } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import { ApiError, errorMessage, type Schemas } from '@/api/client'
import { useDeleteLesson, useDismissLessonNotice, useLesson, useLessonDocument, useLessons } from '@/api/hooks'
import { LessonPageNavigation } from '@/components/shared/LessonPageNavigation'
import { AudioPlayer } from '@/components/lesson/AudioPlayer'
import { AudioProvider } from '@/components/lesson/audio'
import { LessonPanel } from '@/components/lesson/LessonPanel'
import type { EditorSaveStatus, LessonEditorActions } from '@/components/lesson/LessonEditor'
import { LessonOutline } from '@/components/lesson/LessonOutline'
import { isRewriting, liveRewrite } from '@/components/lesson/lessonWorkflow'
import { isPanelView, OPEN_QUESTIONS_EVENT, PANEL_ID, usePanelView, type PanelView } from '@/lib/lessonPanel'
import { PhaseProgress } from '@/components/jobs/PhaseProgress'
import { RetryButton } from '@/components/jobs/JobParts'
import { MissingModelAction } from '@/components/jobs/LessonConflictAction'
import { LessonWaiting } from '@/components/jobs/JobsIndicator'
import { LessonsHeaderActions, LessonsList, SelectionBar } from '@/components/lessons/LessonsView'
import { LessonsSettingsPanel } from '@/components/lessons/LessonsSettings'
import { useStudyStatuses } from '@/components/lessons/useStudyStatuses'
import { lessonFinished } from '@/lib/studyOverview'
import { WelcomeBox } from '@/components/lessons/WelcomeBox'
import { LessonSettingsPanel } from '@/components/lesson/LessonSettings'
import { useLessonTextProps } from '@/components/lesson/lessonView'
import { PageHeader } from '@/components/shell/PageHeader'
import { ScreenSettingsButton } from '@/components/shell/ScreenSettings'
import { useScreenPanel } from '@/lib/screenPanel'
import { LESSON_SOURCES_DROP_EVENT } from '@/components/shell/globalFileDropUtils'
import { useOpenNewLesson } from '@/components/shell/newLesson'
import { useDismissJob, useJob, useJobs, useOutline } from '@/api/jobs'
import { useSources } from '@/api/sources'
import { LessonUpdateBar } from '@/components/lesson/LessonUpdateBar'
import { useUnusedSourcesDismissed } from '@/lib/unusedSourcesDismiss'
import { hasMissingModelError, isActive, isMainPipelineJob } from '@/lib/jobs'
import { useFilteredLessons } from '@/lib/lessonFilters'
import {
  LEGACY_PINNED_VIEW_PREF,
  formatDuration,
  isPinnableGrouping,
  lessonsGroups,
  sameSearchPin,
  shortDate,
  subjectName,
  useCategoryPins,
  useLessonRows,
  useLessonsPrefs,
  useSearchPin,
  type LessonsPrefs,
  type SearchPin,
} from '@/lib/lessonsPage'
import { consumeLastClosedLessonId, setLastClosedLessonId } from '@/lib/lastClosedLesson'
import { fetchExport } from '@/lib/fileExport'
import { trackFileExport } from '@/lib/fileStatus'
import { recentExportItems } from '@/lib/recentExports'
import { useRecentExports } from '@/api/exports'
import { UnknownFilters } from '@/components/shell/SearchHelp'
import type { LessonListFilters } from '@/lib/lessonSearch'
import { cn } from '@/lib/utils'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton, IconLink } from '@/components/ui/icon-button'
import { LinkMenuButton } from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { lessonTitle } from '@/lib/format'
import { usePreference } from '@/lib/preferences'

export { PrintLessonPage } from '@/components/lesson/PrintLessonPage'

export function DashboardPage() {
  // Elenco completo una volta sola; il testo si filtra qui, senza una richiesta per tasto
  // (GET /lessons ricalcola fasi, issue e costi di ogni lezione). Il testo cercato e la
  // materia (link vecchi con ?materia=) restano filtri dell'URL.
  const all = useLessons()
  const jobs = useJobs({ limit: 50 })
  const openNewLesson = useOpenNewLesson()
  const statuses = useStudyStatuses()
  const { filters, setFilter, resetFilters, applyFilters, filtered, unknown } = useFilteredLessons(all.data, statuses)
  const [prefs, setPrefs] = useLessonsPrefs()
  const [settingsOpen, setSettingsOpen] = useScreenPanel()
  const [rows, setRows] = useLessonRows()
  const { pins, togglePin } = useCategoryPins()
  const { searchPin, pinSearch, unpinSearch } = useSearchPin()
  const [legacyPinned, setLegacyPinned] = usePreference<unknown>(LEGACY_PINNED_VIEW_PREF, undefined)
  const [searchParams] = useSearchParams()
  // Il pin può arrivare da RT dopo il primo disegno (copia locale vuota): si applica la prima
  // volta che è noto, solo se la pagina non è stata aperta con filtri nell'URL.
  const pinAppliedRef = useRef(false)
  const [openedWithUrlFilters] = useState(() =>
    Boolean(searchParams.get('q') || searchParams.get('materia') || searchParams.get('stato')))

  useEffect(() => {
    if (legacyPinned !== undefined) {
      setLegacyPinned(undefined)
    }
  }, [legacyPinned, setLegacyPinned])

  useEffect(() => {
    if (pinAppliedRef.current || !searchPin) return
    pinAppliedRef.current = true
    if (!openedWithUrlFilters) {
      applyFilters({ q: searchPin.q, materia: searchPin.materia, stato: searchPin.stato })
    }
  }, [searchPin]) // eslint-disable-line react-hooks/exhaustive-deps

  const [highlightedLessonId, setHighlightedLessonId] = useState<number | null>(null)
  const consumedRef = useRef(false)

  useEffect(() => {
    if (consumedRef.current || !all.data || all.data.length === 0) return
    consumedRef.current = true
    const targetId = consumeLastClosedLessonId()
    if (targetId == null) return

    if (!filtered.some((l) => l.id === targetId)) return

    // oxlint-disable-next-line react/set-state-in-effect
    setHighlightedLessonId(targetId)

    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-lesson-id="${targetId}"]`)
      if (el) {
        el.scrollIntoView({ block: 'center' })
      }
    })
  }, [all.data, filtered])

  useEffect(() => {
    if (highlightedLessonId == null) return
    const timer = setTimeout(() => {
      setHighlightedLessonId(null)
    }, 2000)
    return () => clearTimeout(timer)
  }, [highlightedLessonId])

  const pinnableGrouping = isPinnableGrouping(prefs.group) ? prefs.group : null
  const activeCategoryPin = !searchPin && pinnableGrouping ? pins[pinnableGrouping] : undefined
  const hasSearchFilters = Boolean(filters.q.trim() || filters.materia || filters.state)

  const handleTogglePin = () => {
    if (searchPin) {
      unpinSearch()
    } else if (hasSearchFilters) {
      pinSearch({ q: filters.q.trim(), materia: filters.materia, stato: filters.state })
    }
  }

  const handlePrefs = (patch: Partial<LessonsPrefs>) => {
    setPrefs(patch)
  }

  const handleFilter = (key: keyof LessonListFilters, value: string) => {
    if (searchPin) {
      const nextFilters: SearchPin = {
        q: (key === 'q' ? value : filters.q).trim(),
        materia: key === 'materia' ? value : filters.materia,
        stato: key === 'state' ? value : filters.state,
      }
      if (!sameSearchPin(searchPin, nextFilters)) {
        unpinSearch()
      }
    }
    setFilter(key, value)
  }

  const handleResetFilters = () => {
    if (searchPin) {
      unpinSearch()
    }
    resetFilters()
  }

  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const running = new Set((jobs.data ?? []).filter((j) => isActive(j.state) && j.lesson_id != null).map((j) => j.lesson_id!))
  const failedJobs = new Map<number, Schemas['Job']>()
  const seenLessonJobs = new Set<number>()
  for (const j of jobs.data ?? []) {
    if (j.lesson_id == null || seenLessonJobs.has(j.lesson_id)) continue
    seenLessonJobs.add(j.lesson_id)
    if (j.state === 'failed' && !j.dismissed) failedJobs.set(j.lesson_id, j)
  }
  // Cercando si trovano anche le finite: nasconderle serve solo a sfoltire l'elenco.
  const shown = rows.hideFinished && !filters.q.trim() ? filtered.filter(lesson => !lessonFinished(lesson, statuses)) : filtered
  const hiddenCount = filtered.length - shown.length
  const groups = lessonsGroups(shown, prefs, undefined, activeCategoryPin)
  const chosen = shown.filter((l) => selected.has(l.id))
  useSearchShortcut('lessons-search')
  const stopSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
  }
  return (
    <>
      <PageHeader
        title="Lezioni"
        className="max-md:gap-x-0 max-md:pr-2 max-[380px]:[&>h1]:basis-full"
        actions={
          <LessonsHeaderActions
            prefs={prefs}
            onPrefs={handlePrefs}
            query={filters.q}
            onQuery={(q) => handleFilter('q', q)}
            selecting={selecting}
            onSelecting={(on) => (on ? setSelecting(true) : stopSelecting())}
            pinned={Boolean(searchPin)}
            onTogglePin={searchPin || hasSearchFilters ? handleTogglePin : undefined}
            settingsOpen={settingsOpen}
            onSettings={() => setSettingsOpen(!settingsOpen)}
          />
        }
      />
      {settingsOpen && <LessonsSettingsPanel prefs={prefs} onPrefs={handlePrefs} onClose={() => setSettingsOpen(false)} />}
      <div className={cn('rt-screen-body flex-1 px-7 py-6 max-md:px-4 max-md:py-2', selecting && 'pb-24')} data-testid="lessons-page">
        {all.isPending && <LessonsSkeleton />}
        {all.isError && (
          <p role="alert" className="flex items-center gap-3 text-body">
            <span className="text-danger">{errorMessage(all.error)}</span>
            <Button variant="outline" size="sm" onClick={() => void all.refetch()}>Riprova</Button>
          </p>
        )}
        {all.data?.length === 0 && (
          <WelcomeBox onNewLesson={openNewLesson} onSampleImported={() => void all.refetch()} />
        )}
        {all.data && all.data.length > 0 && filtered.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-3 py-24 text-center text-muted-foreground" data-testid="lessons-empty">
            <SearchX className="size-10 opacity-60" strokeWidth={1.5} aria-hidden />
            <p className="text-body">Nessuna lezione corrisponde alla ricerca.</p>
            <UnknownFilters names={unknown} />
          </div>
        )}
        {filters.materia && filtered.length > 0 && (
          <p className="mb-4 text-meta text-muted-foreground">
            Solo {subjectName(filters.materia)}.{' '}
            <button type="button" className="underline" onClick={handleResetFilters}>Mostra tutte</button>
          </p>
        )}
        {shown.length > 0 && (
          <LessonsList
            groups={groups}
            grouping={prefs.group}
            running={running}
            failedJobs={failedJobs}
            selecting={selecting}
            selected={selected}
            onSelected={setSelected}
            highlightedLessonId={highlightedLessonId}
            pinnedGroupKey={activeCategoryPin}
            hideGroupPins={Boolean(searchPin)}
            onToggleGroupPin={(key) => {
              if (pinnableGrouping) togglePin(pinnableGrouping, key)
            }}
          />
        )}
        {hiddenCount > 0 && (
          <p className="mt-4 text-center text-meta text-muted-foreground" data-testid="lessons-hidden">
            {hiddenCount === 1 ? '1 lezione finita nascosta' : `${hiddenCount} lezioni finite nascoste`}{' · '}
            <button type="button" className="underline" onClick={() => setRows({ hideFinished: false })}>Mostra</button>
          </p>
        )}
      </div>
      {selecting && <SelectionBar
        lessons={chosen}
        visibleLessons={shown}
        onSelectAll={(on) => setSelected((current) => {
          const next = new Set(current)
          for (const lesson of shown) {
            if (on) next.add(lesson.id)
            else next.delete(lesson.id)
          }
          return next
        })}
        onCancel={stopSelecting}
        onDeleted={() => setSelected(new Set())}
      />}
    </>
  )
}

/** Caricamento: righe grigie della forma dell'elenco, non uno spinner. */
/** Caricamento: la forma della pagina vera (gruppi a card, titolo del gruppo, righe con titolo
 * e sottotitolo) con barre che luccicano, senza testo. */
const SKELETON_GROUPS = [
  { title: 18, rows: [[82, 22], [64, 26], [74, 20], [58, 24]] },
  { title: 14, rows: [[70, 18], [86, 24], [62, 22]] },
]

function LessonsSkeleton() {
  return (
    <div aria-busy="true" aria-label="Carico le lezioni" role="status" data-testid="lessons-skeleton" className="space-y-4">
      {SKELETON_GROUPS.map((group, g) => (
        <div key={g} className="rounded-xl bg-muted/40 px-1.5 pt-2.5 pb-1.5" aria-hidden>
          <div className="px-2.5 pt-1 pb-2"><div className="rt-skeleton h-2.5 rounded-md" style={{ width: `${group.title}%` }} /></div>
          {group.rows.map(([title, meta], r) => (
            <div key={r} className="flex items-start gap-3 px-2.5 py-3">
              <span className="rt-skeleton mt-1.5 size-1.5 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="rt-skeleton h-3 rounded-md" style={{ width: `${title}%` }} />
                <div className="rt-skeleton h-2 rounded-md" style={{ width: `${meta}%` }} />
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

/** Dopo Avvia nel popup Nuova lezione: avanzamento finché il setup non ha creato la lezione,
 * poi la pagina della lezione (dove l'avanzamento continua). */
export function NewLessonPage() {
  const jobId = useParams().jobId ?? ''
  const job = useJob(jobId)
  const navigate = useNavigate()
  const lessonId = job.data?.lesson_id
  useEffect(() => {
    if (lessonId != null) navigate(`/lezioni/${lessonId}`, { replace: true })
  }, [lessonId, navigate])
  const options = ((job.data?.payload as Record<string, unknown> | undefined)?.options ?? {}) as Record<string, unknown>
  const path = [options.materia ? subjectName(String(options.materia)) : null, options.docente ? String(options.docente) : null, options.date ? shortDate(String(options.date)) : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <PageHeader title={path || 'Nuova lezione'} muted titleAs="p" back={{ to: '/', label: 'Lezioni' }} />
      <article className="mx-auto w-full max-w-(--reading-width) px-4 pb-28 pt-7">
        <h1 className="mb-2 text-heading font-semibold leading-tight">Nuova lezione</h1>
        {job.isError && <Alert tone="danger">{errorMessage(job.error)}</Alert>}
        <PhaseProgress jobId={jobId} className="my-6" onRetried={(id) => navigate(`/lezioni/nuova/${id}`, { replace: true })} />
        <DocumentSkeleton />
      </article>
    </>
  )
}

/** Il testo che ancora manca (linee guida §4, "In corso"). */
function DocumentSkeleton() {
  return (
    <div aria-hidden>
      {[['40%', 14, 0], ['100%', 10, 0], ['92%', 10, 0], ['75%', 10, 0], ['35%', 14, 22], ['100%', 10, 0], ['88%', 10, 0]].map(([width, height, top], index) => (
        <div key={index} className="rt-skeleton my-3 rounded-md" style={{ width: String(width), height: Number(height), marginTop: Number(top) || undefined }} />
      ))}
    </div>
  )
}

/** "/" porta nel campo di ricerca (se non si sta già scrivendo altrove). */
function useSearchShortcut(inputId: string) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      const input = document.getElementById(inputId)
      if (!input) return
      event.preventDefault()
      input.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [inputId])
}

export function LessonPage() {
  const id = Number(useParams().lessonId)
  const navigate = useNavigate()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const deleteLesson = useDeleteLesson(id)

  useEffect(() => {
    setLastClosedLessonId(id)
    return () => {
      setLastClosedLessonId(id)
    }
  }, [id])
  const editorActions = useRef<LessonEditorActions | null>(null)
  const [editingDocument, setEditingDocument] = useState(false)
  const [saveStatus, setSaveStatus] = useState<EditorSaveStatus>({ kind: 'idle' })
  const [droppedSourceFiles, setDroppedSourceFiles] = useState<File[]>([])
  const [metadataHighlight, setMetadataHighlight] = useState<{ lessonId: number; sequence: number }>()
  const [storedPanel, storePanel] = usePanelView()
  const [params, setParams] = useSearchParams()
  // ?panel=… (link da altre pagine e redirect delle pagine tolte) apre quel pannello
  const requestedPanel = params.get('panel')
  const openPanel = isPanelView(requestedPanel) ? requestedPanel : storedPanel
  // Domande su una parte: unità (dal link ?unita= o dal menu contestuale) e testo selezionato
  const [selectionContext, setSelectionContext] = useState<{ units: string[]; text: string } | null>(() => {
    const units = params.get('unita')?.split(',').filter(Boolean)
    return units?.length ? { units, text: '' } : null
  })
  // Un pannello laterale alla volta: le impostazioni e gli altri si danno il cambio.
  const [settingsOpen, setSettingsOpen] = useScreenPanel()
  const textProps = useLessonTextProps()
  const panel = settingsOpen ? null : openPanel
  const setPanel = (next: PanelView | null, revealMetadata = false) => {
    if (next) setSettingsOpen(false)
    storePanel(next)
    setMetadataHighlight(previous => revealMetadata ? { lessonId: id, sequence: (previous?.sequence ?? 0) + 1 } : undefined)
    if (next !== 'domande') setSelectionContext(null)
    if (params.has('panel') || params.has('issue') || params.has('unita') || params.has('note')) {
      const query = new URLSearchParams(params)
      query.delete('panel')
      query.delete('issue')
      query.delete('unita')
      query.delete('note')
      setParams(query, { replace: true })
    }
  }
  useEffect(() => {
    if (!metadataHighlight) return
    const timer = window.setTimeout(() => setMetadataHighlight(undefined), 3000)
    return () => window.clearTimeout(timer)
  }, [metadataHighlight])
  const openQuestions = useRef(setPanel)
  useEffect(() => { openQuestions.current = setPanel })
  const selectedNoteId = params.get('note') ? Number(params.get('note')) : null
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ units: string[]; text: string }>).detail
      if (!detail) return
      setSelectionContext(detail)
      openQuestions.current('domande')
    }
    window.addEventListener(OPEN_QUESTIONS_EVENT, handler)
    return () => window.removeEventListener(OPEN_QUESTIONS_EVENT, handler)
  }, [])
  const openDetailsForDrop = useRef(setPanel)
  useEffect(() => { openDetailsForDrop.current = setPanel })
  useEffect(() => {
    const handler = (e: Event) => {
      const files = (e as CustomEvent<{ files?: File[] }>).detail?.files
      if (!files?.length) return
      setDroppedSourceFiles(files)
      openDetailsForDrop.current('dettagli')
    }
    window.addEventListener(LESSON_SOURCES_DROP_EVENT, handler)
    return () => window.removeEventListener(LESSON_SOURCES_DROP_EVENT, handler)
  }, [])
  const lesson = useLesson(id)
  const document = useLessonDocument(id)
  const outline = useOutline(id, {
    enabled: !!lesson.data?.phases?.outline && lesson.data.phases.outline !== 'MISSING',
  })
  const jobs = useJobs({ lesson_id: id, limit: 20, include_documents: true })
  const dismissJob = useDismissJob()
  const dismissNotice = useDismissLessonNotice(id)
  const latestJob = jobs.data?.[0]
  const isRecallGenerationJob = latestJob?.type === 'recall_generate' || latestJob?.type === 'recall_batch'
  const failedJob =
    latestJob?.state === 'failed' && !latestJob.dismissed && !(panel === 'domande' && isRecallGenerationJob)
      ? latestJob
      : null
  const lessonHasContent = lesson.data?.phases.rewrite === 'VALID' || (Boolean(document.data?.markdown?.trim()) && !document.data?.pending)
  const isBrokenLessonFailure = Boolean(failedJob && isMainPipelineJob(failedJob) && !lessonHasContent)
  const job = jobs.data?.find((j) => j.type !== 'documents' && isActive(j.state)) ?? jobs.data?.find((j) => j.state === 'waiting_for_decision')
  const back = { to: '/', label: 'Lezioni' }
  if (lesson.isPending || lesson.isError) {
    return (
      <>
        <PageHeader title="Lezione" muted titleAs="p" back={back} />
        <article className="mx-auto w-full max-w-(--reading-width) px-4 pb-28 pt-7">
          {lesson.isPending ? <DocumentSkeleton /> : <Alert tone="danger">{errorMessage(lesson.error)}</Alert>}
        </article>
      </>
    )
  }
  const l = lesson.data
  // Le lezioni già rielaborate (anche importate da versioni precedenti) non richiedono il gate della scaletta.
  const pendingOutline = !!outline.data && !outline.data.approved && l.phases.rewrite !== 'VALID'
  const sections = document.data?.sections ?? []
  const path = [
    l.is_sample ? 'Esempio' : (l.materia ? subjectName(l.materia) : null),
    l.data ? shortDate(l.data) : null,
    l.is_sample ? null : (l.docente?.trim() || null),
  ].filter(Boolean).join(' · ')
  const meta = [l.unit_count != null ? `${l.unit_count} unità` : null, l.duration_seconds ? formatDuration(l.duration_seconds) : null].filter(Boolean).join(' · ')
  const toggle = (view: PanelView) => setPanel(panel === view ? null : view)
  return (
    <AudioProvider>
      <PageHeader
        title={null}
        className="max-md:gap-x-0 max-md:px-3"
        muted
        titleAs="p"
        back={back}
        actions={<LessonHeaderActions lesson={l} panel={panel} onToggle={toggle} saveStatus={saveStatus} settingsOpen={settingsOpen} onSettings={() => setSettingsOpen(!settingsOpen)} />}
      />
      {settingsOpen && <LessonSettingsPanel onClose={() => setSettingsOpen(false)} />}
      <div data-lesson-drop-zone style={textProps.margins} className={cn('rt-screen-body flex-1 px-7 max-md:px-4 md:[@media(hover:hover)]:px-[76px]', textProps.wide && 'rt-lesson-margins', panel && 'min-[900px]:pr-[calc(var(--rt-panel-width)+28px)]! max-xl:min-[900px]:[@media(hover:hover)]:pl-7! xl:[@media(hover:hover)]:pr-[calc(var(--rt-panel-width)+76px)]!')}>
        <LessonPageNavigation id={id} panel={panel} wide={textProps.wide} onEditMetadata={() => setPanel('dettagli', true)} title={<>
          <h1 className="mb-2 text-heading font-semibold leading-tight">{lessonTitle(l)}</h1>
          {path && <p className="text-meta text-muted-foreground" data-testid="lesson-path">{path}</p>}
          {meta && <p className="text-meta text-muted-foreground" data-testid="lesson-meta">{meta}</p>}
        </>}>
          {failedJob && (
            <Alert
              tone="danger"
              className="mt-5 flex flex-col gap-2"
              data-testid={isBrokenLessonFailure ? 'failed-lesson-banner' : 'failed-job-notice'}
            >
              <p className="font-medium">
                {failedJob.error_message || failedJob.error || (isBrokenLessonFailure ? 'Elaborazione della lezione fallita.' : 'Operazione non riuscita.')}
              </p>
              {failedJob.error && failedJob.error_message && failedJob.error !== failedJob.error_message && (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer select-none">Dettagli</summary>
                  <pre className="mt-1 whitespace-pre-wrap break-words font-mono">{failedJob.error}</pre>
                </details>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {/* Aggiornamento fonti: Riprendi ed Estendi/Ricostruisci sono nella riga dell'aggiornamento. */}
                {!hasMissingModelError(failedJob) && failedJob.type !== 'update_lesson' && <RetryButton jobId={failedJob.id} />}
                <MissingModelAction job={failedJob} />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={dismissJob.isPending}
                  onClick={() => dismissJob.mutate(failedJob.id)}
                  data-testid="dismiss-failed-job"
                >
                  Chiudi
                </Button>
                {isBrokenLessonFailure && (
                  <Button variant="outline" size="sm" onClick={() => setConfirmDelete(true)}>
                    Elimina
                  </Button>
                )}
              </div>
            </Alert>
          )}
          {l.notices?.map((notice) => {
            const label = notice.link_label || 'Componenti di RT'
            const linkIndex = notice.link ? notice.message.indexOf(label) : -1
            return (
              <Alert
                key={notice.id}
                tone="warning"
                className="mt-5 flex flex-col gap-2"
                data-testid={`lesson-notice-${notice.id}`}
              >
                <p className="font-medium">
                  {notice.link && linkIndex >= 0 ? (
                    <>
                      {notice.message.slice(0, linkIndex)}
                      <Link to={notice.link} className="font-medium text-link underline">
                        {label}
                      </Link>
                      {notice.message.slice(linkIndex + label.length)}
                    </>
                  ) : (
                    <>
                      {notice.message}
                      {notice.link && (
                        <>
                          {' '}
                          <Link to={notice.link} className="font-medium text-link underline">
                            {label}
                          </Link>
                        </>
                      )}
                    </>
                  )}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={dismissNotice.isPending}
                    onClick={() => dismissNotice.mutate(notice.id)}
                    data-testid={`dismiss-lesson-notice-${notice.id}`}
                  >
                    Chiudi
                  </Button>
                </div>
              </Alert>
            )
          })}
          <LessonProgress lessonId={l.id} job={job} pendingOutline={pendingOutline} />
          {outline.isError && !(outline.error instanceof ApiError && outline.error.code === 'outline_not_found') && <Alert tone="danger" className="mt-5">{errorMessage(outline.error)}<Button size="sm" variant="outline" onClick={() => void outline.refetch()}>Riprova</Button></Alert>}
          {outline.data && pendingOutline
            ? <LessonOutline key={outline.data.expires_at ?? JSON.stringify(outline.data.macro_sections)} lessonId={id} outline={outline.data} busy={!!job && isActive(job.state)} mock={job?.payload.mock === true || (typeof job?.payload.options === 'object' && job.payload.options != null && 'mock' in job.payload.options && job.payload.options.mock === true)} refresh={outline.refetch} />
            : <div {...textProps.document}><DocumentCard lesson={l} outline={outline.data} job={job} failed={!!failedJob} actionsRef={editorActions} reviewOpen={panel === 'verifica'} classifierOpen={panel === 'classificatore'} onEditingChange={setEditingDocument} onSaveStatusChange={setSaveStatus} /></div>}
        </LessonPageNavigation>
      </div>
      {l.has_audio && <AudioPlayer lessonId={id} panelOpen={!!panel} />}
      {panel && (
        <LessonPanel
          view={panel}
          lesson={l}
          sections={sections}
          editingDocument={editingDocument}
          metadataHighlight={metadataHighlight?.lessonId === id ? metadataHighlight.sequence : undefined}
          beforeReviewAction={async () => { await editorActions.current?.flush() }}
          onClose={() => setPanel(null)}
          onSwitchView={(next) => setPanel(next)}
          selectionContext={selectionContext}
          onClearSelection={() => setSelectionContext(null)}
          selectedNoteId={selectedNoteId}
          droppedSourceFiles={droppedSourceFiles}
          onDroppedSourceFilesConsumed={() => setDroppedSourceFiles([])}
          onSelectNote={(noteId) => {
            const query = new URLSearchParams(params)
            if (noteId) {
              query.set('note', String(noteId))
            } else {
              query.delete('note')
            }
            setParams(query, { replace: true })
          }}
        />
      )}
      <ConfirmDialog
        open={confirmDelete}
        title={`Elimina «${lessonTitle(l)}»`}
        confirmLabel="Elimina"
        confirmDisabled={deleteLesson.isPending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          deleteLesson.mutate(undefined, {
            onSuccess: () => {
              setConfirmDelete(false)
              navigate('/')
            },
          })
        }}
      >
        Eliminare «{lessonTitle(l)}»? L'azione non può essere annullata.
      </ConfirmDialog>
    </AudioProvider>
  )
}

/** Indicatore fisso dello stato di salvataggio nella barra in alto (spazio sempre riservato). */
function SaveStatusIndicator({ status }: { status: EditorSaveStatus }) {
  const slotClass = 'inline-flex size-(--control-size) min-w-(--control-size) shrink-0 items-center justify-center max-md:min-w-6 max-md:w-6'
  if (status.kind === 'idle') {
    return (
      <span
        className={slotClass}
        data-testid="editor-status"
        data-status="idle"
        aria-hidden="true"
      />
    )
  }
  const label = status.kind === 'pending'
    ? 'Modifiche da salvare'
    : status.kind === 'saving'
      ? 'Salvo…'
      : status.kind === 'saved'
        ? 'Salvato'
        : `Errore: ${status.message}`
  return (
    <span className={slotClass}>
      <Tooltip content={label} side="bottom" describe={false}>
        {(trigger) => (
          <span
            {...trigger}
            tabIndex={0}
            role="img"
            aria-label={label}
            aria-live="polite"
            data-testid="editor-status"
            data-status={status.kind}
            className="inline-flex size-5 items-center justify-center"
          >
            {status.kind === 'pending' && (
              <span className="size-2 rounded-full bg-muted-foreground" aria-hidden />
            )}
            {status.kind === 'saving' && (
              <LoaderCircle size={15} className="animate-spin text-muted-foreground" aria-hidden />
            )}
            {status.kind === 'saved' && (
              <Check
                size={15}
                className={cn('text-success transition-opacity duration-500', status.fading && 'opacity-0')}
                aria-hidden
              />
            )}
            {status.kind === 'error' && (
              <TriangleAlert size={15} className="text-danger" aria-hidden />
            )}
          </span>
        )}
      </Tooltip>
    </span>
  )
}

/** Azioni della lezione nell’ordine del wireframe Main. */
const LESSON_KEYS: Record<string, PanelView> = { a: 'arricchimento', d: 'domande', i: 'dettagli', v: 'verifica' }

/** S Studio, D Domande, I Dettagli, V Verifica: non mentre si scrive (testo della lezione, campi) né sopra finestre e menu. */
function useLessonKeys(lessonId: number, studyAvailable: boolean, onToggle: (view: PanelView) => void) {
  const navigate = useNavigate()
  const latest = useRef({ studyAvailable, onToggle })
  useEffect(() => { latest.current = { studyAvailable, onToggle } })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()
      if (key !== 's' && !(key in LESSON_KEYS)) return
      const target = event.target as HTMLElement | null
      if (target?.closest?.('[contenteditable=""], [contenteditable="true"], input, textarea, select, [role="menu"], [role="dialog"], dialog')) return
      if (window.document.querySelector('dialog[open], [role="menu"], [role="dialog"][aria-modal="true"]')) return
      event.preventDefault()
      if (key === 's') {
        if (latest.current.studyAvailable) navigate(`/studio/lezione/${lessonId}`)
        return
      }
      latest.current.onToggle(LESSON_KEYS[key])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lessonId, navigate])
}

function LessonHeaderActions({ lesson: l, panel, onToggle, saveStatus, settingsOpen, onSettings }: { settingsOpen: boolean; onSettings: () => void; lesson: Schemas['LessonDetail']; panel: PanelView | null; onToggle: (view: PanelView) => void; saveStatus: EditorSaveStatus }) {
  const [exportStudy, setExportStudy] = usePreference('export.study', true)
  const recentExports = useRecentExports(l.id)
  const sourcesQuery = useSources(l.id)
  const { dismissed: unusedDismissed } = useUnusedSourcesDismissed(l.id, sourcesQuery.data)
  const hasDot = Boolean(
    sourcesQuery.data?.solo_ricostruzione || (sourcesQuery.data?.has_unused_sources && !unusedDismissed),
  )
  const a = l.actions ?? { recall: NOT_LOADED, images: NOT_LOADED, export_markdown: NOT_LOADED, export_zip: NOT_LOADED }
  const reason = (action: ActionState) => (action.available ? null : (action.reason ?? 'non disponibile'))
  const exportSingle = (url: string, busyMessage: string, doneLabel: string, fileType = 'application/octet-stream') => {
    void trackFileExport((signal) => fetchExport(url, { signal }), {
      busyMessage,
      doneLabel,
      fileType,
      url,
      shareTitle: l.titolo || l.folder_name,
    })
  }
  useLessonKeys(l.id, a.recall.available, onToggle)
  return (
    <div className="relative flex flex-wrap items-center gap-0.5 max-md:gap-0 max-md:[&_:is(a,button)]:w-[38px] max-md:[&_:is(a,button)]:min-w-[38px]" data-testid="lesson-actions">
      <SaveStatusIndicator status={saveStatus} />
      <IconButton label="Domande" shortcut="D" icon={Brain} active={panel === 'domande'} aria-expanded={panel === 'domande'} aria-controls={PANEL_ID} onClick={() => onToggle('domande')} />
      <IconLink label="Studio" shortcut="S" icon={BookOpen} to={`/studio/lezione/${l.id}`} unavailable={reason(a.recall)} />
      <IconButton label="Arricchimento" shortcut="A" icon={Image} active={panel === 'arricchimento'} aria-expanded={panel === 'arricchimento'} aria-controls={PANEL_ID} onClick={() => onToggle('arricchimento')} />
      <IconButton label="Verifica" shortcut="V" icon={ShieldCheck} active={panel === 'verifica'} aria-expanded={panel === 'verifica'} aria-controls={PANEL_ID} onClick={() => onToggle('verifica')} />
      <div className="relative">
        <IconButton
          label={hasDot ? 'Dettagli · fonti nuove' : 'Dettagli'}
          shortcut="I"
          icon={Info}
          active={panel === 'dettagli'}
          aria-expanded={panel === 'dettagli'}
          aria-controls={PANEL_ID}
          onClick={() => onToggle('dettagli')}
        />
        {hasDot && (
          <span
            className="absolute top-1.5 right-1.5 size-2 rounded-full bg-warning ring-2 ring-background pointer-events-none"
            data-testid="details-dot"
          />
        )}
      </div>
      <LinkMenuButton
        label="Esporta"
        icon={Download}
        onOpen={() => void recentExports.refetch()}
        items={[
          { label: 'Markdown', onSelect: () => exportSingle(`/api/v1/lessons/${l.id}/export?format=markdown`, 'Preparo il Markdown…', 'Markdown pronto', 'text/markdown'), title: a.export_markdown.preview ? PREVIEW_HINT : undefined, unavailable: reason(a.export_markdown) },
          { label: 'PDF', onSelect: () => exportSingle(`/api/v1/lessons/${l.id}/export?format=pdf`, 'Preparo il PDF…', 'PDF pronto', 'application/pdf'), title: a.export_markdown.preview ? PREVIEW_HINT : undefined, unavailable: reason(a.export_markdown) },
          { label: 'Lezione (.rt)', onSelect: () => exportSingle(`/api/v1/lessons/${l.id}/export?format=zip&scope=all${exportStudy ? '&study=1' : ''}`, 'Preparo la lezione…', 'Lezione pronta (.rt)', 'application/zip'), title: a.export_zip.preview ? PREVIEW_HINT : undefined, unavailable: reason(a.export_zip) },
          { label: 'Solo le fonti (zip)', onSelect: () => exportSingle(`/api/v1/lessons/${l.id}/export?format=zip&scope=sources`, 'Preparo le fonti…', 'Fonti pronte', 'application/zip') },
          { label: 'Includi lo stato di studio', checked: exportStudy, onSelect: () => setExportStudy(!exportStudy) },
          { label: 'Debug (senza media)', onSelect: () => exportSingle(`/api/v1/lessons/${l.id}/export?format=zip&scope=debug`, 'Preparo il pacchetto di debug…', 'Debug pronto', 'application/zip') },
          ...recentExportItems(recentExports.data),
        ]}
      />
      <ScreenSettingsButton label="Impostazioni della lezione" open={settingsOpen} onToggle={onSettings} testId="lesson-settings-btn" />
    </div>
  )
}

/** Pipeline o fase in corso sulla lezione: le due barre con gli eventi dal vivo (schermata 03). */
function LessonProgress({ lessonId, job, pendingOutline }: { lessonId: number; job?: Schemas['Job']; pendingOutline: boolean }) {
  return (
    <>
      {!pendingOutline && <LessonWaiting lessonId={lessonId} className="mt-5" />}
      {job && !(job.state === 'waiting_for_decision' && pendingOutline) ? <PhaseProgress jobId={job.id} className="my-6" /> : null}
    </>
  )
}

// L'editor (CodeMirror con atomic-editor) è un pezzo a sé: si carica con la pagina della lezione.
const LessonEditor = lazy(() => import('@/components/lesson/LessonEditor').then((m) => ({ default: m.LessonEditor })))

/** Documento della lezione: si legge e si modifica nello stesso posto, come in Obsidian. */
function DocumentCard({ lesson: l, outline, job, failed = false, onEditingChange, onSaveStatusChange, actionsRef, reviewOpen, classifierOpen }: { outline?: Schemas['Outline']; job?: Schemas['Job']; failed?: boolean; classifierOpen: boolean; reviewOpen: boolean; actionsRef: RefObject<LessonEditorActions | null>; lesson: Schemas['LessonDetail']; onEditingChange: (editing: boolean) => void; onSaveStatusChange: (status: EditorSaveStatus) => void }) {
  const id = l.id
  const document = useLessonDocument(id)
  const running = !!job && isActive(job.state)
  const live = outline && job && isRewriting(job, l.phases.rewrite === 'VALID') ? liveRewrite(outline, document.data, job) : null
  const doc = live?.document ?? document.data
  // Il documento non c'è ancora e una fase lo sta preparando: lo scheletro, non il testo che lo spiega.
  const writing = !!doc?.pending && !live && running
  if (failed && doc?.pending && !running) return null
  return (
    <div className="mt-6">
      {document.isPending && !live && <DocumentSkeleton />}
      {/* In corso: lo scheletro al posto del testo che ancora manca (linee guida §4). */}
      {document.isError && !live && (running ? <DocumentSkeleton /> : <Alert tone="danger">{errorMessage(document.error)}</Alert>)}
      {writing && <DocumentSkeleton />}
      {doc && !writing && (
        <>
          <LessonUpdateBar lessonId={id} />
          <Suspense fallback={<DocumentSkeleton />}>
            <LessonEditor
              key={id}
              classifierOpen={classifierOpen}
              reviewOpen={reviewOpen}
              actionsRef={actionsRef}
              lessonId={id}
              document={doc}
              unitTasks={live?.tasks}
              hasAudio={l.has_audio}
              ready={l.phases.rewrite === 'VALID'}
              locked={running}
              onEditingChange={onEditingChange}
              onSaveStatusChange={onSaveStatusChange}
            />
          </Suspense>
        </>
      )}
    </div>
  )
}

type ActionState = Schemas['LessonAction']
const NOT_LOADED: ActionState = { available: false, reason: 'Stato della lezione non disponibile.', preview: false }
const PREVIEW_HINT = 'Anteprima dalla bozza: il documento finale non è ancora stato creato o non è aggiornato.'
