import { Focus, Locate, PictureInPicture2, Slash, BookOpen, Brain, Check, ChevronDown, Columns2, Eraser, Gauge, Headphones, Highlighter as HighlighterIcon, Info, List, Rows2, SkipBack, SkipForward, Trash2, X, PencilRuler, AlertTriangle, Compass, FlagTriangleRight } from 'lucide-react'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useLessons, useIssues } from '@/api/hooks'
import { AudioPlayer } from '@/components/lesson/AudioPlayer'
import { AudioProvider, useLessonAudio } from '@/components/lesson/audio'
import { commandShortcut, editorCommands, matchesShortcut, DEFAULT_SHORTCUTS, type ShortcutPreferences } from '@/components/lesson/markdownShortcuts'
import { formatUnitAsMarkdown } from '@/lib/studyMarkdown'
import { readCopyFormat, selectionHtml } from '@/lib/copyFormat'
import { elementCaption } from '@/lib/enrichment'
import { usePreference } from '@/lib/preferences'
import { lessonNeighbors } from '@/lib/lessonNeighbors'
import { LessonJumpTab } from '@/components/shared/LessonJump'
import { useLessonJump } from '@/lib/useLessonJump'
import { getStudyAudioOpen, setStudyAudioOpen, resetStudyAudioOpen } from '@/lib/studyAudio'

import { studyNavigation } from './studyNavigation'
import {
  extendSelection,
  mergeKeywords,
  navigationOrigin,
  selectionRange,
  stepSelection,
  uniformStatusTarget,
  type UnitSelection,
} from './studySelection'
import { detectSwipe, isElementScrollableX } from './swipe'

import { errorMessage } from '@/api/client'
import { jobFinished, useJobStatus } from '@/api/jobStatus'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { MissingModelAction } from '@/components/jobs/LessonConflictAction'
import {
  recallKeys, useGenerateForUnits, useStudyLesson,
  type StudyUnit,
} from '@/api/recall'
import { useQueryClient, QueryClientContext } from '@tanstack/react-query'
import { ChatSparkIcon } from './ChatSparkIcon'
import { StudyChat } from './StudyChat'
import { RecallAfterUnit, ScoreBars, StudyPredictions } from './StudyPredictions'
import { StudyTimerBar, StudyTimerButton } from './StudyTimer'
import { timerBarHeight, timerDigits, useTimerView } from '@/lib/studyTimerView'
import { useStudyTimer } from './useStudyTimer'
import { useStudySplitSize } from './useStudySplitSize'
import { predictionDate, useStudyPredictions, type StudyPrediction } from '@/api/studyPredictions'
import { formatPause, useStudyPlan, type StudyPlan } from '@/api/studySessions'
import { useActiveReading } from './useActiveReading'
import { PageHeader } from '@/components/shell/PageHeader'
import { UnitQuestions } from '@/components/recall/QuestionsPage'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { lessonTitle, type Lesson } from '@/lib/format'
import { formatDuration, longDate, subjectName } from '@/lib/lessonsPage'
import { withImageUrls } from '@/lib/images'
import { mountDocumentImageStrips } from '@/components/images/imageStripDOM'
import { OPEN_STUDY_BOARD, type BoardLayout, type ImageItem } from '@/components/images/imageUtils'
import { renderDelimitedMath } from '@/lib/math'
import { sourceOffsets, sourceParts } from '@/lib/sourceText'
import { useClickExpand } from '@/lib/useClickExpand'
import { useIsPhone } from '@/lib/phone'
import { useHighlighterPrefs, useRsvpPrefs, useZenPrefs, type RsvpPreference } from '@/lib/studyPrefs'
import { studyFontStack, useScreenText, type ScreenText } from '@/lib/studyText'
import { StudySettingsPanel, ZenSettingsPanel } from './StudySettings'
import { useFloatingBoard, useStudyBoardPosition, useStudyMinute, useStudySplitContent } from './studyView'
import { ScreenSettingsButton } from '@/components/shell/ScreenSettings'
import { SCREEN_PANEL_PARAM, revealFoundSetting } from '@/lib/screenPanel'
import { useFocusParagraph } from './useFocusParagraph'
import { useRsvpLayout, useZenLayout, useStudyZen } from '@/lib/zen'
import { cn } from '@/lib/utils'
import { HIGHLIGHT_COLORS, useStudyHighlighter, type HighlightMode } from './highlights'
import { ZenHeader, type ZenPauseFlag } from './ZenHeader'
import { SpeedReader } from './SpeedReader'
import { ReturnMark } from './ReturnMark'
import { wordRange, type Word } from './rsvp'
import { useStudyRead, useStudyStatus } from '@/api/studyProgress'
import { useSettings } from '@/api/settings'
import { useEnrichment } from '@/api/enrichment'
import { GeneratedElement } from '@/components/lesson/Enrichment'
import { buildEnrichmentViewerItems, openEnrichmentViewer } from '@/components/lesson/enrichmentView'
import { studyImages } from './studyMedia'
import { FloatingBoard, type FloatingBoardHandle } from './FloatingBoard'
import { Stamps, type StampActions } from './Stamps'
import { unitBoardMedia, useLessonBoardMedia } from '@/components/board/boardMedia'
import { useRemoveStamp, useSaveStamp, type Stamp } from '@/api/stamps'
import { useBoardScope } from './boardScope'
import { StudyBoard } from './StudyBoard'
import { initialStudyUnit, nextStudyStatus, studyDate, resolveStudyStatus, resolveStatusOrder, type CustomStudyStatus } from './studyProgress'
import { StudyStatusIcon } from './StudyStatusIcon'

function findTopParagraph(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null
  const paragraphs = Array.from(root.querySelectorAll<HTMLElement>('p, h2, h3, li, blockquote'))
  const top = root.closest('[data-study-reading-scroll]')?.getBoundingClientRect().top ?? 60
  return paragraphs.find(el => el.getBoundingClientRect().bottom > top) ?? paragraphs[0] ?? null
}

const NO_STAMPS: Stamp[] = []

/**
 * Studio (schermate 05, 05b, 06, wireframe Studio-Indice.dc.html):
 * si legge un'unità intera, poi le sue domande una alla volta, poi l'unità dopo;
 * l'indice "Unità N di M ▾" permette di saltare direttamente a qualsiasi unità.
 */
// oxlint-disable-next-line react/only-export-components
export const resetSessionAudioPlayer = resetStudyAudioOpen

export function StudyFlow(props: {
  /** Lezioni nell'ordine dello studio (pronte: rielaborazione valida). */
  lessons: Lesson[]
  /** Solo queste unità, partendo dalle domande (Domande su questa parte). */
  onlyUnits?: string[] | null
  back: { to: string; label: string }
}) {
  return (
    <AudioProvider>
      <StudyFlowInner {...props} />
    </AudioProvider>
  )
}

function StudyFlowInner({ lessons, onlyUnits = null, back }: {
  /** Lezioni nell'ordine dello studio (pronte: rielaborazione valida). */
  lessons: Lesson[]
  /** Solo queste unità, partendo dalle domande (Domande su questa parte). */
  onlyUnits?: string[] | null
  back: { to: string; label: string }
}) {
  const { audioRef, currentTime, seek } = useLessonAudio()
  const [shortcutPrefs] = usePreference<ShortcutPreferences>('editor.shortcuts', DEFAULT_SHORTCUTS)
  const [predictionInZen] = usePreference('study.previsione-in-zen', true)
  const [studyMediaOpen] = usePreference('study.media-aperti', false)
  const [minuteShown] = useStudyMinute()
  const [sessionFlag] = usePreference('study.bandierina-sessione', true)
  const [zenPauseCount] = usePreference('study.zen-unita-alla-pausa', true)
  const [zenPauseReady] = usePreference('study.zen-avviso-pausa', true)
  const [playerFollowsUnit] = usePreference('study.player-follows-unit', true)
  const [recallAfterUnit] = usePreference('study.ora-dillo-tu', false)
  const [startFromPredictions] = usePreference('study.parti-da-previsioni', true)
  const [readingRate] = usePreference('study.velocita-lettura', 180)
  const [audioPlayerOpen, setAudioPlayerOpenState] = useState(getStudyAudioOpen)
  const setAudioPlayerOpen = (value: boolean | ((prev: boolean) => boolean)) => {
    setAudioPlayerOpenState((prev) => {
      const next = typeof value === 'function' ? value(prev) : value
      setStudyAudioOpen(next)
      return next
    })
  }
  const [zenMinHeight, setZenMinHeight] = useState(0)
  const readingScroll = useRef(0)
  const readingPaneRef = useRef<HTMLDivElement>(null)
  const readingViewport = useCallback(() => {
    const pane = readingPaneRef.current
    return pane?.hasAttribute('data-study-reading-scroll') ? pane : window
  }, [])
  const resetReadingScroll = () => {
    if (readingPaneRef.current) readingPaneRef.current.scrollTop = 0
    window.scrollTo?.({ top: 0 })
  }
  const anchor = useRef<{ node: Element; top: number } | null>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const entry = location.state as { enter?: 'first' | 'last'; zen?: boolean } | null
  const enterLast = useRef(entry?.enter === 'last')
  const enterFirst = useRef(entry?.enter === 'first')
  const lessonJump = useLessonJump()
  const allLessons = useLessons({}, Boolean(lessonJump.jump))
  const [edge, setEdge] = useState<{ side: 'left' | 'right'; sequence: number } | null>(null)
  const edgeSequence = useRef(0)
  useEffect(() => {
    if (!edge) return
    const timer = setTimeout(() => setEdge(null), 450)
    return () => clearTimeout(timer)
  }, [edge])
  const [lessonIndex, setLessonIndex] = useState(0)
  const [unitIndex, setUnitIndex] = useState(0)
  const [selection, setSelection] = useState<UnitSelection | null>(null)
  const selRange = useMemo(() => selectionRange(selection), [selection])
  const [phase, setPhase] = useState<'lettura' | 'domande'>(onlyUnits ? 'domande' : 'lettura')
  const [indexOpen, setIndexOpen] = useState(false)
  const [finished, setFinished] = useState(false)
  // Prima pagina dello Studio: titoli delle unità e previsioni dello studente.
  const [predictionsOpen, setPredictionsOpen] = useState(false)
  const [boardOpen, setBoardOpen] = useState(false)
  const [boardScope, setBoardScope] = useBoardScope()
  const [chosenMedia, setChosenMedia] = useState<string>()
  const lesson = lessons[lessonIndex] ?? null
  const issuesQuery = useIssues(lesson?.id ?? 0, Boolean(lesson?.id))
  const pendingItems = (issuesQuery.data?.items ?? []).filter(item => !item.decision || item.needs_reconfirmation)
  const openIssuesCount = issuesQuery.data?.pending ?? (issuesQuery.data ? pendingItems.length : (lesson?.pending_issues ?? 0))
  // Chiuso con la X: resta chiuso finché i punti aperti non superano quelli visti alla chiusura.
  const [issuesBannerDismissed, setIssuesBannerDismissed] = usePreference<number | null>(`study.issues-banner-dismissed.${lesson?.id ?? 0}`, null)
  const showIssuesBanner = openIssuesCount > 0 && (issuesBannerDismissed == null || openIssuesCount > issuesBannerDismissed)
  const pendingUnitIds = useMemo(() => new Set(
    pendingItems
      .map(item => String((item.issue as { unit_id?: string })?.unit_id || ''))
      .filter(Boolean)
  ), [pendingItems])
  const study = useStudyLesson(lesson?.id ?? null)
  // La lavagna nella finestra separata, se è aperta, passa alla lezione che si studia.
  useEffect(() => { if (lesson) void window.pywebview?.api?.segui_lavagna?.(lesson.id) }, [lesson?.id]) // oxlint-disable-line react-hooks/exhaustive-deps
  const predictionsQuery = useStudyPredictions(onlyUnits ? null : lesson?.id)
  const planQuery = useStudyPlan(onlyUnits ? null : lesson?.id)
  const plan = planQuery.data
  const pauseRunning = plan?.session?.pause?.state === 'running' || plan?.history.some(entry => entry.pause?.state === 'running')
  const timerAvailable = !onlyUnits && !pauseRunning
  const planReady = Boolean(onlyUnits) || planQuery.isFetched || planQuery.isError
  // Le unità della lezione nell'ordine: con onlyUnits quelle della parte.
  const [units, setUnits] = useState<StudyUnit[] | null>(null)
  const reloadUnits = useCallback(() => setUnits(null), [])
  const loaded = study.data && study.data.id === lesson?.id ? study.data : null
  const chatUnitIds = useMemo(() => loaded?.units.map((u) => u.id), [loaded])
  const settingsQuery = useSettings()
  const customStatuses = useMemo(() => (settingsQuery.data?.stati_studio as CustomStudyStatus[]) ?? [], [settingsQuery.data])
  // Prima unità scelta in automatico: se le impostazioni arrivano dopo, gli stati «Salta in Studio» la correggono.
  const autoStart = useRef(false)
  useEffect(() => {
    // La lista si fissa all'ingresso nella lezione: dopo ogni risposta il conteggio cambia, l'ordine no.
    if (loaded && units === null && planReady) {
      // oxlint-disable-next-line react/set-state-in-effect
      setUnits(onlyUnits ? loaded.units.filter((u) => onlyUnits.includes(u.id)) : loaded.units)
      const requested = onlyUnits ? -1 : loaded.units.findIndex(u => u.id === new URLSearchParams(location.search).get('unita'))
      autoStart.current = !(requested >= 0 || enterLast.current || onlyUnits || enterFirst.current)
      // Lezione «pulita» (tutte le unità nello stato iniziale, anche se già aperte): si comincia dalle previsioni, se l'opzione è accesa.
      // Con una sessione aperta (o la pausa da fare) si parte sempre dalla bussola.
      setPredictionsOpen(autoStart.current && !new URLSearchParams(location.search).has(SCREEN_PANEL_PARAM) && (Boolean(plan?.session) || (startFromPredictions && loaded.units.every(u => (u.status ?? 'da-imparare') === 'da-imparare'))))
      setUnitIndex(requested >= 0 ? requested : enterLast.current ? Math.max(0, loaded.units.length - 1) : onlyUnits || enterFirst.current ? 0 : initialStudyUnit(loaded.units, customStatuses))
      setSelection(null)
      enterLast.current = false
      enterFirst.current = false
    }
  }, [loaded, units, onlyUnits, location.search, customStatuses, planReady]) // oxlint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!settingsQuery.data || !units) return
    if (autoStart.current) {
      setUnitIndex(initialStudyUnit(units, customStatuses))
      setSelection(null)
    }
    autoStart.current = false
  }, [settingsQuery.data, units, customStatuses])
  const unit = units?.[unitIndex] ?? null
  const estimatedMinutes = unit ? plan?.estimates[unit.id] : undefined
  const markdown = unit?.markdown
  const wordsPerMinute = plan?.rate.wpm ?? readingRate
  const estimateSeconds = useMemo(() => {
    if (estimatedMinutes != null) return Math.max(1, Math.round(estimatedMinutes * 60))
    const wordCount = markdown?.trim().match(/\S+/g)?.length
    return wordCount ? Math.max(1, Math.round(wordCount * 60 / Math.max(1, wordsPerMinute))) : null
  }, [estimatedMinutes, markdown, wordsPerMinute])
  const [studioTimer] = useTimerView('studio')
  const [zenTimer] = useTimerView('zen')
  const timer = useStudyTimer(timerAvailable && !finished ? lesson?.id : undefined, unit?.id, estimateSeconds)
  const lessonUrl = lesson ? `/lezioni/${lesson.id}${unit ? `#unit-${encodeURIComponent(unit.id)}` : ''}` : back.to
  const studyBack = { to: lessonUrl, label: back.label, state: { fromStudy: true } }
  const live = loaded?.units.find((u) => u.id === unit?.id) ?? unit
  const enrichment = useEnrichment(lesson?.id ?? 0, { enabled: Boolean(lesson?.id && unit && !predictionsOpen && phase === 'lettura') })
  const lessonId = lesson?.id
  const unitId = live?.id
  const unitHtml = live?.html
  const attachments = live?.immagini_sezione
  const stamps = live?.stamps ?? NO_STAMPS
  const generated = enrichment.data?.elements
  const boardItems = useMemo(() => {
    if (!lessonId || !unitId) return []
    const images = studyImages(lessonId, unitHtml ?? '', attachments, stamps)
    const enriched = buildEnrichmentViewerItems(lessonId, (generated ?? []).filter(el => el.unit_id === unitId))
    return [...images, ...enriched.items]
  }, [lessonId, unitId, unitHtml, attachments, stamps, generated])
  const liveUnits = units?.map(u => loaded?.units.find(current => current.id === u.id) ?? u) ?? []
  useEffect(() => {
    if (!units || !loaded || onlyUnits) return
    const params = new URLSearchParams(location.search)
    if (!params.has('unita') && !params.has('azione')) return
    const requested = params.get('unita')
    const index = requested ? units.findIndex(u => u.id === requested) : unitIndex
    if (index >= 0 && units[index]) {
      // oxlint-disable-next-line react/set-state-in-effect
      setUnitIndex(index)
      setSelection(null)
      setPhase('lettura')
      if (params.get('azione') === 'ripasso') {
        setPhase('domande')
      }
    }
    params.delete('unita')
    params.delete('azione')
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true, state: location.state })
  }, [units, loaded, onlyUnits, unitIndex, location.pathname, location.search, location.hash, location.state, navigate])

  // Quando l'unità cambia e il player è aperto, l'audio segue l'inizio della nuova unità.
  const lastActiveUnitId = useRef<string | null>(null)
  useEffect(() => {
    if (!unit) return
    if (lastActiveUnitId.current === null) {
      lastActiveUnitId.current = unit.id
      return
    }
    if (lastActiveUnitId.current !== unit.id) {
      lastActiveUnitId.current = unit.id
      if (audioPlayerOpen && playerFollowsUnit && live?.start != null && Number.isFinite(live.start)) {
        const isPlaying = audioRef.current ? !audioRef.current.paused : false
        seek(live.start, isPlaying)
      }
    }
  }, [unit, live?.start, audioPlayerOpen, playerFollowsUnit, seek, audioRef])
  const savedOrder = (settingsQuery.data?.ordine_stati_studio as string[]) ?? []
  const statusOrder = resolveStatusOrder(customStatuses, savedOrder)
  const status = useStudyStatus(lesson?.id ?? 0)
  const read = useStudyRead(lesson?.id ?? 0)
  const markRead = read.mutate
  const changeStatus = () => {
    if (unit) {
      const next = nextStudyStatus(live?.status, statusOrder)
      status.mutate({ unitId: unit.id, status: next })
      return next
    }
  }
  const changeSelectionStatus = () => {
    if (!selRange) return changeStatus()
    const selectedUnits = liveUnits.slice(selRange.from, selRange.to + 1)
    const anchorStatus = liveUnits[unitIndex]?.status ?? 'da-imparare'
    const next = uniformStatusTarget(
      selectedUnits.map(u => u.status ?? 'da-imparare'),
      anchorStatus,
      statusOrder,
    )
    selectedUnits.forEach(u => status.mutate({ unitId: u.id, status: next }))
    return next
  }

  useEffect(() => {
    if (!selection) return
    const onPointer = (e: Event) => {
      const target = e.target as Element | null
      if (target?.closest?.('[data-testid="study-text"], #study-unit-title')) {
        setSelection(null)
      }
    }
    const onSelectionChange = () => {
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed && sel.toString().length > 0) {
        setSelection(null)
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('selectionchange', onSelectionChange)
    }
  }, [selection])

  useEffect(() => {
    if (!unit || finished || phase !== 'lettura' || predictionsOpen) return
    const timer = window.setTimeout(() => markRead(unit.id), 3000)
    return () => window.clearTimeout(timer)
  }, [lesson?.id, unit?.id, phase, finished, markRead, predictionsOpen]) // oxlint-disable-line react-hooks/exhaustive-deps

  const goToUnit = (idx: number) => {
    anchor.current = null
    readingScroll.current = 0
    setZenMinHeight(0)
    lessonJump.close()
    setSelection(null)
    setPredictionsOpen(false)
    setUnitIndex(idx)
    setPhase('lettura')
    resetReadingScroll()
  }

  const advance = () => {
    anchor.current = null
    readingScroll.current = 0
    setZenMinHeight(0)
    lessonJump.close()
    setSelection(null)
    if (units && unitIndex + 1 < units.length) {
      setUnitIndex(unitIndex + 1)
      setPhase(onlyUnits ? 'domande' : 'lettura')
    } else if (lessonIndex + 1 < lessons.length) {
      setLessonIndex(lessonIndex + 1)
      setUnitIndex(0)
      setUnits(null)
      setPhase('lettura')
    } else setFinished(true)
    resetReadingScroll()
  }

  const navigateReading = (direction: -1 | 1) => {
    if (!units || !unit) return
    const origin = navigationOrigin(selection, unitIndex, direction)
    const target = studyNavigation(direction, origin, units.length, lessonIndex, lessons.length)
    setSelection(null)
    if (lessonJump.jump && lessonJump.jump.side !== (direction === -1 ? 'left' : 'right')) lessonJump.close()
    if (target === 'left-edge' || target === 'right-edge') {
      if (!zenMode && !speedReading) lessonJump.show(direction === -1 ? 'left' : 'right')
      setEdge({ side: target === 'left-edge' ? 'left' : 'right', sequence: ++edgeSequence.current })
    } else if (target === 'previous-unit' || target === 'next-unit') {
      goToUnit(origin + direction)
    } else if (target === 'next-lesson') advance()
    else {
      anchor.current = null
      readingScroll.current = 0
      setZenMinHeight(0)
      enterLast.current = true
      setLessonIndex(lessonIndex - 1)
      setUnits(null)
      setUnitIndex(0)
      resetReadingScroll()
    }
  }

  const [detailsOpen, setDetailsOpen] = useState(false)
  const titleButtonRef = useRef<HTMLButtonElement>(null)
  const [highlighterPrefs, setHighlighterPrefs] = useHighlighterPrefs()
  const [hlMode, setHlMode] = useState<HighlightMode>(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [textRoot, setTextRoot] = useState<HTMLElement | null>(null)
  // Testo selezionato nell'unità mentre la chat è aperta: va con il prossimo messaggio. Resta se il
  // focus passa alla chat; sparisce con un clic nel testo, con un'altra unità o con la sua ×.
  const [chatSelection, setChatSelection] = useState<string | null>(null)
  useEffect(() => {
    setChatSelection(null)
    if (!chatOpen || !textRoot) return
    let frame = 0
    const update = () => {
      frame = 0
      const sel = window.getSelection()
      if (!sel?.rangeCount) return
      const range = sel.getRangeAt(0)
      if (sel.isCollapsed) {
        if (textRoot.contains(range.startContainer)) setChatSelection(null)
        return
      }
      const inside = clipToRoot(range, textRoot)
      if (!inside) return
      const { text, start, end } = sourceOffsets(textRoot, inside)
      const picked = text.slice(start, end).replace(/\s+/g, ' ').trim()
      if (picked) setChatSelection(picked)
    }
    update()
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }
    document.addEventListener('selectionchange', schedule)
    return () => {
      document.removeEventListener('selectionchange', schedule)
      cancelAnimationFrame(frame)
    }
  }, [chatOpen, textRoot])
  const [speedReading, setSpeedReading] = useState(false)
  const [readerMounted, setReaderMounted] = useState(false)
  const [readerSettings, setReaderSettings] = useState(false)
  const [tint, setTint] = useState<RsvpPreference['irlen']>(null)
  const setRsvpLayout = useRsvpLayout()
  const setZenLayout = useZenLayout()
  const [zenMode, setZenMode] = useStudyZen(entry?.zen ?? false)
  const zenActive = zenMode && !speedReading
  const boardAvailable = !finished && !predictionsOpen && !speedReading && phase === 'lettura'
  const [zenPrefs, setZenPrefs] = useZenPrefs()
  const [rsvpPrefs] = useRsvpPrefs()
  const [studyBoard, setStudyBoard] = useStudyBoardPosition()
  const [splitContent] = useStudySplitContent()
  const boardLayout: BoardLayout | null = boardOpen ? zenActive ? zenPrefs.board : studyBoard : null
  // Accanto al testo, se c'è posto: sul telefono resta la vista divisa.
  const [floatPref, setFloatPref] = useFloatingBoard()
  const roomy = !useIsPhone()
  const [editingStamp, setEditingStamp] = useState<Stamp | null>(null)
  const editing = editingStamp && roomy && stamps.some(stamp => stamp.id === editingStamp.id) ? editingStamp : null
  const floating = boardAvailable && roomy && Boolean(editing || (boardOpen && boardScope === 'board' && floatPref))
  const floatingRef = useRef<FloatingBoardHandle>(null)
  const [boardFar, setBoardFar] = useState(false)
  const lessonMedia = useLessonBoardMedia(lesson?.id ?? 0, generated, floating)
  const unitMedia = useMemo(() => unitBoardMedia(boardItems, unitId), [boardItems, unitId])
  const activeBoardLayout = boardAvailable && !floating ? boardLayout : null
  const mediaOpen = zenActive ? zenPrefs.mediaOpen : studyMediaOpen
  // Con una tinta Irlen il foglio è chiaro anche nel tema scuro: le stampe restano chiare, come nel testo.
  const tinted = zenActive && zenPrefs.irlen !== null
  const viewerItems = useMemo(() => tinted ? boardItems.map((item) => ({ ...item, darkSrc: undefined })) : boardItems, [boardItems, tinted])
  // Un pannello laterale alla volta: aprendo le impostazioni si chiude la chat, e viceversa.
  const [settingsOpen, setSettingsOpen] = useState(false)
  const toggleSettings = useCallback((open: boolean) => { setSettingsOpen(open); if (open) setChatOpen(false) }, [])
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const toggleChat = useCallback(() => { setSettingsOpen(false); setChatOpen(v => !v) }, [])
  const studyText = useScreenText('studio')
  const zenText = useScreenText('zen')
  const text = zenActive ? zenText : studyText
  const { scale: textScale, setScale: setTextScale } = text
  const [scaleNotice, setScaleNotice] = useState<string | null>(null)
  const scaleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showScaleNotice = useCallback((val: number) => {
    if (scaleTimerRef.current) clearTimeout(scaleTimerRef.current)
    setScaleNotice(`Testo ${Math.round(val * 100)}%`)
    scaleTimerRef.current = setTimeout(() => {
      setScaleNotice(null)
      scaleTimerRef.current = null
    }, 1000)
  }, [])
  // Tornando dalla lettura veloce comanda la parola letta, non la posizione salvata.
  const returning = useRef(false)
  const savePosition = useCallback(() => {
    const viewport = readingViewport()
    const pane = viewport instanceof HTMLElement ? viewport : null
    readingScroll.current = pane?.scrollTop ?? window.scrollY
    if (readingScroll.current <= 1) {
      anchor.current = null
      return
    }
    const top = pane?.getBoundingClientRect().top ?? 52
    const node = Array.from(textRoot?.querySelectorAll('p, h2, h3, li') ?? []).find(el => el.getBoundingClientRect().bottom > top)
    anchor.current = node ? { node, top: node.getBoundingClientRect().top - top } : null
  }, [readingViewport, textRoot])
  const closeBoard = useCallback(() => {
    savePosition()
    setBoardOpen(false)
  }, [savePosition])
  /** Dalla barra della lavagna: cambia posto e se lo ricorda, come dal pannello. */
  const flipBoard = () => {
    savePosition()
    if (zenActive) setZenPrefs({ board: zenPrefs.board === 'vertical' ? 'horizontal' : 'vertical' })
    else setStudyBoard(studyBoard === 'vertical' ? 'horizontal' : 'vertical')
  }
  const closeFloating = useCallback(() => {
    if (editing) setEditingStamp(null)
    else closeBoard()
  }, [editing, closeBoard])
  const setFloating = (on: boolean) => { savePosition(); setFloatPref(on) }
  const toggleBoard = useCallback(() => {
    // Rimasta indietro scorrendo: prima torna dove si legge.
    if (floating && boardFar) { floatingRef.current?.recall(); return }
    if (floating) { closeFloating(); return }
    if (boardOpen) { closeBoard(); return }
    savePosition()
    if (splitContent !== 'last') setBoardScope(splitContent)
    setBoardOpen(true)
  }, [floating, boardFar, closeFloating, boardOpen, closeBoard, savePosition, splitContent, setBoardScope])
  const openInlineMedia = (src: string) => {
    const index = boardItems.findIndex(item => item.src === src)
    if (index < 0) return
    window.dispatchEvent(new CustomEvent('rt-image-viewer-open', {
      cancelable: true,
      detail: { images: viewerItems, index },
    }))
  }
  useEffect(() => {
    if (!boardAvailable) return
    const fromViewer = (event: Event) => {
      const item = (event as CustomEvent<ImageItem>).detail
      event.preventDefault()
      savePosition()
      setChosenMedia(item?.src)
      setBoardScope('unit')
      setBoardOpen(true)
    }
    const selectMedia = (event: Event) => {
      // Con la lavagna aperta le immagini del testo si aprono nel visore, come senza riquadro.
      if (!activeBoardLayout || boardScope === 'board' || !event.cancelable) return
      const { images, index = 0 } = (event as CustomEvent<{ images: ImageItem[]; index?: number }>).detail
      const image = images?.[index]
      if (!image || !boardItems.some(item => item.src === image.src)) return
      event.preventDefault()
      setChosenMedia(image.src)
    }
    window.addEventListener(OPEN_STUDY_BOARD, fromViewer)
    window.addEventListener('rt-image-viewer-open', selectMedia, true)
    window.addEventListener('rt-interactive-viewer-open', selectMedia, true)
    return () => {
      window.removeEventListener(OPEN_STUDY_BOARD, fromViewer)
      window.removeEventListener('rt-image-viewer-open', selectMedia, true)
      window.removeEventListener('rt-interactive-viewer-open', selectMedia, true)
    }
  }, [activeBoardLayout, boardAvailable, boardItems, boardScope, savePosition, setBoardScope])
  const toggleZen = () => {
    if (speedReading) return
    savePosition()
    if (!zenMode) setZenMinHeight(document.documentElement.scrollHeight)
    textRoot?.closest('[data-testid=study]')?.querySelector('audio')?.pause()
    lessonJump.close()
    setSelection(null)
    setZenMode(current => !current)
    setSettingsOpen(false)
    setIndexOpen(false)
    setDetailsOpen(false)
  }
  const review = () => {
    savePosition()
    setSelection(null)
    if (speedReading) closeReader()
    setPhase('domande')
  }
  useLayoutEffect(() => {
    if (phase !== 'lettura') return
    const restore = () => {
      if (returning.current) return
      const saved = anchor.current
      const viewport = readingViewport()
      const top = viewport instanceof HTMLElement ? viewport.getBoundingClientRect().top : 52
      if (saved?.node.isConnected) viewport.scrollBy?.(0, saved.node.getBoundingClientRect().top - top - saved.top)
      else if (readingScroll.current || viewport instanceof HTMLElement) viewport.scrollTo?.({ top: readingScroll.current })
    }
    restore()
    const frame = requestAnimationFrame(() => {
      restore()
      // L'altezza di prima serve solo a ritrovare il punto entrando in zen: poi la pagina
      // segue il testo, così con margini zen più larghi non resta spazio vuoto in fondo.
      if (zenActive) setZenMinHeight(0)
    })
    return () => cancelAnimationFrame(frame)
  }, [zenActive, phase, activeBoardLayout, floating, readingViewport])
  const [notice, setNotice] = useState<{
    kind: 'status' | 'pen' | 'eraser' | 'unit'
    label: string
    off?: boolean
    color?: number
    status?: string
    direction?: -1 | 1
  } | null>(null)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 1200)
    return () => clearTimeout(timer)
  }, [notice])
  // Cambio d'unità durante la lettura veloce: il lettore della nuova unità riparte da solo.
  const resumeReader = useRef(false)
  const [readerStartAt, setReaderStartAt] = useState<{ node: Node; offset: number } | undefined>(undefined)
  const [readerOpenId, setReaderOpenId] = useState(0)

  const handleUnitChange = (direction: -1 | 1, playing = false) => {
    if (!units) return
    setReaderStartAt(undefined)
    const nextIndex = unitIndex + direction
    if (nextIndex < 0 || nextIndex >= units.length) return
    resumeReader.current = playing
    goToUnit(nextIndex)
    const nextUnit = units[nextIndex]
    setNotice({
      kind: 'unit',
      direction,
      label: `Unità ${nextUnit?.id ?? ''}`,
    })
  }

  const handleStatusFromReader = () => {
    const next = changeStatus()
    if (next) {
      const def = resolveStudyStatus(next, customStatuses)
      setNotice({ kind: 'status', status: next, label: def.label })
    }
  }

  useEffect(() => {
    setRsvpLayout({ active: speedReading, tint })
    return () => setRsvpLayout({ active: false, tint: null })
  }, [speedReading, tint, setRsvpLayout])
  useEffect(() => {
    if (speedReading || !readerMounted) return
    const timer = setTimeout(() => setReaderMounted(false), globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 300)
    return () => clearTimeout(timer)
  }, [speedReading, readerMounted])
  useEffect(() => {
    setZenLayout({ active: zenActive && phase === 'lettura', tint: zenPrefs.irlen })
    return () => setZenLayout({ active: false, tint: null })
  }, [zenActive, phase, zenPrefs.irlen, setZenLayout])
  useFocusParagraph(zenActive && zenPrefs.focusParagraph && phase === 'lettura' ? textRoot : null, readingViewport)
  const highlights = useStudyHighlighter({
    root: phase === 'lettura' ? textRoot : null, lessonId: lesson?.id ?? 0, unitId: unit?.id ?? '',
    mode: hlMode, color: highlighterPrefs.color,
  })
  const arrows = highlighterPrefs.arrows

  const saveStamp = useSaveStamp(lesson?.id ?? 0)
  const removeStamp = useRemoveStamp(lesson?.id ?? 0)
  const [toast, setToast] = useState<{ message: ReactNode; actionLabel?: string; onAction?: () => void } | null>(null)
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 6000)
    return () => clearTimeout(timer)
  }, [toast])

  const savedSelectionRange = useRef<Range | null>(null)
  const saveSelection = useCallback(() => {
    if (!textRoot) return
    const sel = window.getSelection()
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0)
      if (textRoot.contains(range.commonAncestorContainer) && range.toString().trim()) {
        savedSelectionRange.current = range.cloneRange()
        return
      }
    }
    savedSelectionRange.current = null
  }, [textRoot])

  const getSelectionRange = useCallback(() => {
    if (!textRoot) return null
    const sel = window.getSelection()
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0)
      if (textRoot.contains(range.commonAncestorContainer) && range.toString().trim()) {
        return range
      }
    }
    const saved = savedSelectionRange.current
    if (saved && !saved.collapsed && textRoot.contains(saved.commonAncestorContainer) && saved.toString().trim()) {
      return saved
    }
    return null
  }, [textRoot])

  const applyPen = useCallback((color: number, range?: Range | null) => {
    const targetRange = range ?? getSelectionRange()
    if (!targetRange) return false
    highlights.highlight(targetRange, color)
    setHlMode(null)
    savedSelectionRange.current = null
    if (zenActive) setNotice({ kind: 'pen', off: false, color, label: `Evidenziatore ${HIGHLIGHT_COLORS[color]}` })
    return true
  }, [getSelectionRange, highlights, zenActive, setHlMode, setNotice])

  const applyEraser = useCallback((range?: Range | null) => {
    const targetRange = range ?? getSelectionRange()
    if (!targetRange) return false
    highlights.eraseRange(targetRange)
    setHlMode(null)
    savedSelectionRange.current = null
    if (zenActive) setNotice({ kind: 'eraser', off: false, label: 'Gomma' })
    return true
  }, [getSelectionRange, highlights, zenActive, setHlMode, setNotice])

  // Ultima parola della lettura veloce: tornando al testo la si centra e la si segna per un attimo.
  const readerWord = useRef<Word | undefined>(undefined)
  const readingTick = useActiveReading(lesson?.id, unit?.id, Boolean(unit) && !onlyUnits && !finished && phase === 'lettura' && !predictionsOpen, speedReading)
  const onReaderWord = useCallback((word: Word | undefined) => { readerWord.current = word; if (word) readingTick() }, [readingTick])
  const [returnMark, setReturnMark] = useState<{ range: Range; id: number } | null>(null)

  const closeReader = useCallback(() => {
    resumeReader.current = false
    setReaderStartAt(undefined)
    setSpeedReading(false)
    setReaderSettings(false)
    setIndexOpen(false)
  }, [setSpeedReading, setReaderSettings, setReaderStartAt, setIndexOpen])

  const backToText = useCallback(() => {
    const range = wordRange(readerWord.current)
    closeReader()
    if (!range) return
    returning.current = true
    setReturnMark({ range, id: Date.now() })
  }, [closeReader])

  useLayoutEffect(() => {
    if (!returnMark || speedReading) return
    const center = () => {
      const rect = returnMark.range.getBoundingClientRect?.()
      if (!rect) return
      const viewport = readingViewport()
      const pane = viewport instanceof HTMLElement ? viewport.getBoundingClientRect() : null
      if (rect.height) viewport.scrollBy?.(0, rect.top + rect.height / 2 - (pane ? pane.top + pane.height / 2 : window.innerHeight / 2))
    }
    center()
    // Uscendo dalla lettura veloce lo Studio (e la barra zen) cambia ancora al frame dopo.
    const frame = requestAnimationFrame(() => { center(); returning.current = false })
    return () => { cancelAnimationFrame(frame); returning.current = false }
  }, [returnMark, speedReading, readingViewport])

  const openReader = useCallback(() => {
    if (!textRoot) return
    textRoot.closest('[data-testid=study]')?.querySelector('audio')?.pause()
    window.scrollTo?.({ top: 0 })

    const range = getSelectionRange()
    let startAt: { node: Node; offset: number } | undefined
    if (range) {
      startAt = { node: range.startContainer, offset: range.startOffset }
    }
    setReaderStartAt(startAt)
    // Dalla parola selezionata la lettura parte da sola, se l'utente non l'ha spento.
    resumeReader.current = Boolean(startAt) && rsvpPrefs.autoStartSelection
    savedSelectionRange.current = null
    window.getSelection()?.removeAllRanges()

    setReaderOpenId((id) => id + 1)
    setSelection(null)
    setSpeedReading(true)
    setSettingsOpen(false)
    setReaderMounted(true)
    setIndexOpen(false)
    setDetailsOpen(false)
  }, [textRoot, getSelectionRange, setSpeedReading, setReaderMounted, setIndexOpen, setDetailsOpen, setReaderStartAt, setReaderOpenId, rsvpPrefs.autoStartSelection])

  // Dalla ricerca delle Impostazioni: pannello dello Studio, della zen o della lettura veloce già aperto.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const requested = params.get(SCREEN_PANEL_PARAM)
    if (!requested || !textRoot || !unit || phase !== 'lettura') return
    params.delete(SCREEN_PANEL_PARAM)
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true, state: location.state })
    if (requested === 'lettura') {
      openReader()
      setReaderSettings(true)
    } else {
      if (requested === 'zen') setZenMode(true)
      toggleSettings(true)
    }
    revealFoundSetting(location.state)
  }, [location.pathname, location.search, location.hash, location.state, navigate, textRoot, unit, phase, openReader, setZenMode, toggleSettings])

  // Tasto P: apre e chiude il player audio, sia nello Studio sia nella lettura veloce.
  const studyHasAudio = Boolean(loaded?.has_audio)
  useEffect(() => {
    if (phase !== 'lettura' || !studyHasAudio) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'p') return
      const target = e.target as HTMLElement | null
      if (target?.closest?.('[data-study-chat], input, textarea, select, [contenteditable], [role="menu"], [role="listbox"], [role="dialog"]')) return
      e.preventDefault()
      setAudioPlayerOpen((v) => !v)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- setAudioPlayerOpen usa solo setState
  }, [phase, studyHasAudio])

  // Con il player aperto, Spazio mette in pausa o fa ripartire l'audio (non nella lettura veloce, che usa Spazio).
  useEffect(() => {
    if (phase !== 'lettura' || !audioPlayerOpen || speedReading) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || (e.key !== ' ' && e.code !== 'Space')) return
      const target = e.target instanceof Element ? e.target : null
      // Su un pulsante o un campo Spazio fa già il suo lavoro.
      if (target?.closest('[data-study-chat], input, textarea, select, button, a, [role="button"], [role="slider"], [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]')) return
      e.preventDefault()
      if (e.repeat) return
      const audio = audioRef.current
      if (!audio) return
      if (audio.paused) void audio.play().catch(() => {})
      else audio.pause()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, audioPlayerOpen, speedReading, audioRef])

  // B apre le previsioni (la bussola) e, da lì, torna all'unità.
  useEffect(() => {
    if (phase !== 'lettura' || speedReading || onlyUnits) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'b') return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]')) return
      e.preventDefault()
      setSelection(null)
      setPredictionsOpen((open) => !open)
      window.scrollTo?.({ top: 0 })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, speedReading, onlyUnits])

  // Tasti ← / → per cambiare unità nella sola fase di lettura (disattivabili da study.highlighter.arrows)
  useEffect(() => {
    if (phase !== 'lettura' || speedReading || predictionsOpen) return
    const prevCmd = editorCommands.find(c => c.id === 'study-prev-unit')
    const nextCmd = editorCommands.find(c => c.id === 'study-next-unit')
    const copyMdCmd = editorCommands.find(c => c.id === 'study-copy-unit-markdown')
    const prevShortcut = prevCmd ? commandShortcut(prevCmd, shortcutPrefs) : 'Alt-ArrowLeft'
    const nextShortcut = nextCmd ? commandShortcut(nextCmd, shortcutPrefs) : 'Alt-ArrowRight'
    const copyMdShortcut = copyMdCmd ? commandShortcut(copyMdCmd, shortcutPrefs) : 'Mod-Alt-c'
    const copyKwCmd = editorCommands.find(c => c.id === 'study-copy-unit-keywords')
    const copyKwShortcut = copyKwCmd ? commandShortcut(copyKwCmd, shortcutPrefs) : 'Mod-k'

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target?.closest?.('[data-study-chat], input, textarea, select, [contenteditable], [role="slider"], [role="menu"], [role="listbox"], [role="dialog"]')) return
      if (indexOpen || detailsOpen || document.querySelector('dialog[open], [role="dialog"], [role="menu"]')) return

      if (matchesShortcut(e, prevShortcut)) {
        e.preventDefault()
        navigateReading(-1)
        return
      }
      if (matchesShortcut(e, nextShortcut)) {
        e.preventDefault()
        navigateReading(1)
        return
      }
      if (copyMdShortcut && matchesShortcut(e, copyMdShortcut)) {
        e.preventDefault()
        if (selRange) {
          const selectedUnits = liveUnits.slice(selRange.from, selRange.to + 1)
          const text = selectedUnits.map(formatUnitAsMarkdown).join('\n\n')
          navigator.clipboard.writeText(text).catch(() => {})
          setToast({ message: `Unità copiate in Markdown (${selRange.count})` })
        } else {
          const currentUnit = units?.[unitIndex]
          if (currentUnit) {
            const text = formatUnitAsMarkdown(currentUnit)
            navigator.clipboard.writeText(text).catch(() => {})
            setToast({ message: 'Unità copiata in Markdown' })
          }
        }
        return
      }
      if (copyKwShortcut && matchesShortcut(e, copyKwShortcut)) {
        e.preventDefault()
        if (selRange) {
          const selectedUnits = liveUnits.slice(selRange.from, selRange.to + 1)
          const keywords = mergeKeywords(selectedUnits)
          if (keywords.length) {
            navigator.clipboard.writeText(keywords.join('\n')).catch(() => {})
            setToast({ message: `Keywords copiate (${keywords.length} da ${selRange.count} unità)` })
          } else {
            setToast({ message: 'Le unità non hanno keywords' })
          }
        } else {
          const keywords = units?.[unitIndex]?.key_concepts ?? []
          if (keywords.length) {
            // Una per riga: una keyword può contenere virgole.
            navigator.clipboard.writeText(keywords.join('\n')).catch(() => {})
            setToast({ message: `Keywords copiate (${keywords.length})` })
          } else {
            setToast({ message: "L'unità non ha keywords" })
          }
        }
        return
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
        const titleEl = document.getElementById('study-unit-title')
        const textEl = document.querySelector('[data-testid="study-text"]')
        if (titleEl && textEl) {
          e.preventDefault()
          setSelection(null)
          const sel = window.getSelection()
          if (sel) {
            if (typeof sel.setBaseAndExtent === 'function') {
              sel.setBaseAndExtent(titleEl, 0, textEl, textEl.childNodes.length)
            } else {
              const range = document.createRange()
              range.setStart(titleEl, 0)
              range.setEnd(textEl, textEl.childNodes.length)
              sel.removeAllRanges()
              sel.addRange(range)
            }
          }
        }
        return
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (e.shiftKey && key === 'm') {
        if (boardAvailable && !e.repeat) {
          e.preventDefault()
          setSelection(null)
          toggleBoard()
        }
        return
      }

      const isZoomIn = e.key === '+' || (!e.shiftKey && e.key === '=') || e.code === 'NumpadAdd'
      const isZoomOut = !e.shiftKey && (e.key === '-' || e.code === 'NumpadSubtract')
      if (isZoomIn || isZoomOut) {
        e.preventDefault()
        setSelection(null)
        const topEl = findTopParagraph(textRoot)
        const next = isZoomIn
          ? Math.min(2.0, Math.round((textScale + 0.1) * 10) / 10)
          : Math.max(0.8, Math.round((textScale - 0.1) * 10) / 10)
        setTextScale(next)
        showScaleNotice(next)
        if (topEl) {
          requestAnimationFrame(() => {
            topEl.scrollIntoView({ block: 'start' })
          })
        }
        return
      }

      if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (!zenActive && arrows && units && units.length > 0) {
          e.preventDefault()
          const direction = e.key === 'ArrowLeft' ? -1 : 1
          setSelection(current => stepSelection(current, unitIndex, direction, units.length))
        }
        return
      }

      if (e.shiftKey && key !== 'e') return
      if (key === 'z') {
        if (speedReading) return
        e.preventDefault()
        setSelection(null)
        toggleZen()
      }
      else if (key === 'l') {
        if (textRoot) {
          e.preventDefault()
          setSelection(null)
          openReader()
        }
      }
      else if (key === 'm') {
        if (!unit) return
        e.preventDefault()
        setSelection(null)
        const currentButton = document.querySelector<HTMLButtonElement>(`.rt-unit-images-button[data-unit-images="${CSS.escape(unit.id)}"]`)
        const currentSlot = document.querySelector<HTMLElement>(`.rt-image-strip-slot[data-unit-images="${CSS.escape(unit.id)}"]`)
        if (currentButton) {
          currentButton.click()
        } else if (currentSlot) {
          currentSlot.hidden = !currentSlot.hidden
        }
      }
      else if (key === 'd') { e.preventDefault(); setSelection(null); review() }
      else if (key === 'e' || key === 'g') {
        e.preventDefault()
        setSelection(null)
        const range = getSelectionRange()
        if (range) {
          if (key === 'e') {
            const color = e.shiftKey ? (highlighterPrefs.color + 1) % HIGHLIGHT_COLORS.length : highlighterPrefs.color
            if (e.shiftKey) setHighlighterPrefs({ ...highlighterPrefs, color })
            applyPen(color, range)
          } else {
            applyEraser(range)
          }
          return
        }
        const mode = key === 'g' ? 'gomma' : 'evidenzia'
        const next = e.shiftKey ? 'evidenzia' : hlMode === mode ? null : mode
        const color = e.shiftKey ? (highlighterPrefs.color + 1) % HIGHLIGHT_COLORS.length : highlighterPrefs.color
        setHlMode(next)
        if (e.shiftKey) setHighlighterPrefs({ ...highlighterPrefs, color })
        if (zenActive) setNotice({ kind: key === 'g' ? 'eraser' : 'pen', off: next === null, color,
          label: key === 'g' ? next ? 'Gomma attiva' : 'Gomma spenta' : next ? `Evidenziatore ${HIGHLIGHT_COLORS[color]}` : 'Evidenziatore spento' })
      } else if (key === 'c') {
        if (!speedReading && phase === 'lettura') {
          e.preventDefault()
          setSelection(null)
          toggleChat()
        }
      } else if (key === 's') {
        e.preventDefault()
        const next = changeSelectionStatus()
        if (zenActive && next) {
          const def = resolveStudyStatus(next, customStatuses)
          setNotice({ kind: 'status', status: next, label: selRange ? `${def.label} (${selRange.count} unità)` : def.label })
        }
      } else if (e.key === 'Escape') {
        if (selRange) {
          e.preventDefault()
          setSelection(null)
        } else if (floating) {
          e.preventDefault()
          closeFloating()
        } else if (activeBoardLayout) {
          e.preventDefault()
          closeBoard()
        } else if (zenActive) {
          e.preventDefault()
          toggleZen()
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (audioPlayerOpen) {
          e.preventDefault()
          const audio = audioRef.current
          const curTime = audio ? audio.currentTime : currentTime
          const isPlaying = audio ? !audio.paused : false
          seek(curTime + (e.key === 'ArrowRight' ? 5 : -5), isPlaying)
        } else if (arrows) {
          e.preventDefault()
          navigateReading(e.key === 'ArrowLeft' ? -1 : 1)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [phase, unitIndex, units, selection, selRange, liveUnits, lessonIndex, lessons.length, speedReading, arrows, live?.status, hlMode, highlighterPrefs, zenActive, indexOpen, detailsOpen, textRoot, openReader, textScale, showScaleNotice, audioPlayerOpen, audioRef, currentTime, seek, shortcutPrefs, predictionsOpen, boardAvailable, activeBoardLayout, floating, closeFloating, toggleBoard, toggleChat, closeBoard]) // oxlint-disable-line react-hooks/exhaustive-deps

  // Gestione swipe touch fra le unità nella fase di lettura (F1)
  const swipeStartRef = useRef<{ x: number; y: number; time: number; id: number } | null>(null)

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (phase !== 'lettura' || speedReading || !arrows) return
    if (e.pointerType !== 'touch' || (e.target instanceof Element && e.target.closest('.rt-floating-board'))) return
    if (e.clientX <= 25) return
    if (window.getSelection()?.toString()) return
    if (isElementScrollableX(e.target as Element, e.currentTarget)) return

    swipeStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      time: Date.now(),
      id: e.pointerId,
    }
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!swipeStartRef.current || e.pointerId !== swipeStartRef.current.id) return
    const start = swipeStartRef.current
    swipeStartRef.current = null

    if (window.getSelection()?.toString()) return

    const swipe = detectSwipe({
      startX: start.x,
      startY: start.y,
      startTime: start.time,
      endX: e.clientX,
      endY: e.clientY,
      endTime: Date.now(),
    })

    if (swipe === 'next' || swipe === 'prev') navigateReading(swipe === 'next' ? 1 : -1)
  }

  const handlePointerCancel = () => {
    swipeStartRef.current = null
  }

  if (lessons.length === 0) {
    return (
      <StudyShell title="Studio" back={studyBack}>
        <p className="text-body text-muted-foreground" data-testid="study-empty">Nessuna lezione pronta per lo Studio: serve la rielaborazione.</p>
      </StudyShell>
    )
  }
  const title = lesson ? lessonTitle(lesson) : 'Studio'
  if (finished) {
    return (
      <StudyShell title={title} back={studyBack}>
        <div className="flex flex-col items-start gap-4" data-testid="study-done">
          <p className="text-body">{onlyUnits ? 'Hai finito le domande su questa parte.' : lessons.length > 1 ? 'Hai finito lo Studio di queste lezioni.' : 'Hai finito lo Studio della lezione.'}</p>
          <Link to={back.to} className="font-semibold text-link underline-offset-2 hover:underline">{back.label === 'Esci' ? 'Torna indietro' : back.label}</Link>
        </div>
      </StudyShell>
    )
  }
  if (study.isError) {
    return (
      <StudyShell title={title} back={studyBack}>
        <p role="alert" className="flex items-center gap-3 text-body"><span className="text-danger">{errorMessage(study.error)}</span>
          <Button variant="outline" size="sm" onClick={() => void study.refetch()}>Riprova</Button></p>
      </StudyShell>
    )
  }
  if (!units || !loaded) {
    return (
      <StudyShell title={title} back={studyBack}>
        <ReadingSkeleton />
      </StudyShell>
    )
  }
  const none = onlyUnits && units.every((u) => u.questions === 0)
  if (units.length === 0 || !unit || !live || none) {
    return (
      <StudyShell title={title} back={studyBack}>
        {onlyUnits ? <NoQuestionsYet lessonId={lesson!.id} units={units.length ? units.map((u) => u.id) : onlyUnits} onReady={reloadUnits} /> : (
          <div className="flex flex-col items-start gap-4">
            <p className="text-body text-muted-foreground">Questa lezione non ha unità da studiare.</p>
            {lessonIndex + 1 < lessons.length && <Button onClick={advance}>Lezione successiva</Button>}
          </div>
        )}
      </StudyShell>
    )
  }
  const openUnit = (id: string) => {
    const index = units.findIndex(u => u.id === id)
    if (index >= 0) goToUnit(index)
  }
  const takeStampAway = (stamp: Stamp) => {
    if (editing?.id === stamp.id) setEditingStamp(null)
    removeStamp.mutate(stamp, {
      onSuccess: (files) => setToast({ message: 'Stampa tolta', actionLabel: 'Annulla', onAction: () => saveStamp.mutate({ files }, { onError: (error) => setToast({ message: errorMessage(error) }) }) }),
      onError: (error) => setToast({ message: errorMessage(error) }),
    })
  }
  const hasAudio = Boolean(loaded?.has_audio)
  const reading = phase === 'lettura'
  const unitPrediction = predictionsQuery.data?.units?.[unit.id]
  const timerView = zenActive && reading ? zenTimer : studioTimer
  const timerControl = timerAvailable && <StudyTimerButton timer={timer} view={timerView} wordsPerMinute={wordsPerMinute} shortcutEnabled={!detailsOpen && !indexOpen && !readerSettings} />
  const timerHeight = timer.run ? timerBarHeight(timerView) : 0
  const timerBar = timer.run && timerHeight > 0 && <StudyTimerBar run={timer.run} view={timerView} />
  const boardControl = boardAvailable && <IconButton
    data-testid="study-split-toggle"
    label={floating ? boardFar ? 'Porta qui la lavagna' : 'Chiudi la lavagna' : activeBoardLayout ? 'Chiudi vista divisa' : 'Apri vista divisa'}
    shortcut="Shift+M"
    data-far={floating && boardFar || undefined}
    icon={floating ? boardFar ? Locate : PictureInPicture2 : (zenActive ? zenPrefs.board : studyBoard) === 'horizontal' ? Columns2 : Rows2}
    active={Boolean(activeBoardLayout) || floating}
    className={floating && boardFar ? 'ring-2 ring-(--acc)' : undefined}
    onClick={toggleBoard}
  />

  const titleButton = (
    <Tooltip content="Dettagli della lezione">{(trigger) => <button
      {...trigger}
      ref={(node) => { titleButtonRef.current = node; trigger.ref(node) }}
      type="button"
      onClick={() => setDetailsOpen((v) => !v)}
      aria-haspopup="dialog"
      aria-expanded={detailsOpen}
      data-testid="study-title-button"
      className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring max-md:px-0"
    >
      <span className="truncate text-[15px] font-semibold text-foreground max-md:hidden">{title}</span>
      <Info className="size-4 shrink-0 text-muted-foreground max-md:size-[18px] max-md:text-foreground" aria-hidden />
      <span className="sr-only">Dettagli della lezione</span>
    </button>}</Tooltip>
  )

  const currentUnitStatus = live.status ?? 'da-imparare'
  const currentDef = resolveStudyStatus(currentUnitStatus, customStatuses)
  const rsvpTitle = (
    <div className="flex items-center gap-1.5 min-w-0">
      <IconButton
        label={`Stato: ${currentDef.label} · S`}
        aria-label={`Stato: ${currentDef.label.toLocaleLowerCase('it')}`}
        icon={currentDef.icon}
        className={cn(currentDef.className, 'size-7 min-w-7 [&_svg]:size-4')}
        onClick={handleStatusFromReader}
        data-testid="rsvp-status"
      />
      <span className="truncate">{unit.id} {unit.title}</span>
    </div>
  )

  const liveDef = resolveStudyStatus(live.status ?? 'da-imparare', customStatuses)
  const headerActions = (
    <div className="ml-6 flex items-center gap-1.5 max-md:ml-0.5 max-md:gap-0.5" data-testid="study-header-tools">
      <IconButton label="Modalità zen · Z" icon={Focus} onClick={toggleZen} data-testid="study-zen-btn" />
      <HighlightTools
        mode={hlMode}
        color={highlighterPrefs.color}
        chatOpen={chatOpen}
        onToggleChat={toggleChat}
        onMode={setHlMode}
        onColor={(color) => setHighlighterPrefs({ ...highlighterPrefs, color })}
        onClear={highlights.clear}
        onApplyPen={(c) => applyPen(c)}
        onApplyEraser={() => applyEraser()}
        onSaveSelection={saveSelection}
      />
      <IconButton
        label={`${liveDef.label} · S`}
        aria-label={`Stato: ${liveDef.label.toLocaleLowerCase('it')}`}
        icon={liveDef.icon}
        className={liveDef.className}
        onClick={changeStatus}
        data-testid="study-status"
      />
      <IconButton
        label="Lettura veloce · L"
        icon={Gauge}
        onClick={openReader}
        onPointerDown={saveSelection}
        onMouseDown={(e) => e.preventDefault()}
        unavailable={textRoot ? null : 'attendi il testo'}
        data-testid="study-rsvp-btn"
      />
      {reading && !zenActive && timerControl}
      {!zenActive && boardControl}
      <IconButton
        label="Domande su questa unità · D"
        icon={Brain}
        onClick={review}
        data-testid="study-unit-questions-btn"
      />
      {hasAudio && (
        <IconButton
          label={audioPlayerOpen ? 'Chiudi player audio · P' : 'Player audio · P'}
          icon={Headphones}
          active={audioPlayerOpen}
          aria-expanded={audioPlayerOpen}
          onClick={() => setAudioPlayerOpen((v) => !v)}
          data-testid="study-audio-player-btn"
        />
      )}
      {units.length > 1 && (
        <UnitIndexMenu
          units={liveUnits}
          unitIndex={unitIndex}
          open={indexOpen}
          onOpenChange={setIndexOpen}
          onSelectUnit={goToUnit}
          pendingUnitIds={pendingUnitIds}
        />
      )}
      <ScreenSettingsButton label="Impostazioni dello Studio" open={settingsOpen} onToggle={() => toggleSettings(!settingsOpen)} testId="study-settings-btn" />
    </div>
  )

  const rsvpActions = <div className="flex items-center gap-1">
    <IconButton label="Torna allo Studio · L" icon={BookOpen} onClick={backToText}
      // Ha il fuoco appena si apre: Esc deve uscire subito, anche se il mouse ne mostra il suggerimento.
      onKeyDown={(e) => { if (e.key === 'Escape' && !readerSettings) { e.preventDefault(); e.stopPropagation(); backToText() } }} />
    <IconButton
      label="Domande su questa unità · D"
      icon={Brain}
      onClick={review}
      data-testid="rsvp-unit-questions-btn"
    />
    {hasAudio && (
      <IconButton
        label={audioPlayerOpen ? 'Chiudi player audio · P' : 'Player audio · P'}
        icon={Headphones}
        active={audioPlayerOpen}
        aria-expanded={audioPlayerOpen}
        onClick={() => setAudioPlayerOpen((v) => !v)}
        data-testid="rsvp-audio-player-btn"
      />
    )}
    {reading && timerControl}
    <UnitIndexMenu units={liveUnits} unitIndex={unitIndex} open={indexOpen} onOpenChange={setIndexOpen} onSelectUnit={goToUnit} pendingUnitIds={pendingUnitIds} />
    <ScreenSettingsButton label="Impostazioni della lettura veloce" open={readerSettings} onToggle={() => setReaderSettings(!readerSettings)} />
  </div>

  return (
    <>
      {returnMark && !speedReading && <ReturnMark key={returnMark.id} range={returnMark.range} onDone={() => setReturnMark(null)} />}
      {reading && !zenActive && !speedReading && lessonJump.jump && <LessonJumpTab neighbors={lessonNeighbors((allLessons.data ?? lessons) as Lesson[], lesson!.id, { readyOnly: true })}
        side={lessonJump.jump.side} sequence={lessonJump.jump.sequence} paused={lessonJump.paused} onPause={lessonJump.pause} onResume={lessonJump.resume}
        onJump={(target, side) => navigate(`/studio/lezione/${target.id}`, { state: { enter: side === 'left' ? 'last' : 'first', zen: zenMode } })} />}
      <div hidden={!reading}>
        <StudyShell
          title={speedReading ? rsvpTitle : titleButton}
          back={speedReading ? undefined : studyBack}
          actions={speedReading ? rsvpActions : predictionsOpen ? <div className="flex items-center gap-1.5">
            {reading && timer.run && !zenActive && timerControl}
            <ScreenSettingsButton label="Impostazioni dello Studio" open={settingsOpen} onToggle={() => toggleSettings(!settingsOpen)} testId="study-settings-btn" />
          </div> : headerActions}
          headerStrip={reading && !zenActive ? timerBar : undefined}
          timerHeight={reading ? timerHeight : 0}
          readingPaneRef={readingPaneRef}
          mediaAvailable={boardAvailable && Boolean(boardLayout || boardItems.length)}
          boardLayout={activeBoardLayout}
          board={activeBoardLayout && <StudyBoard
            lessonId={lesson!.id}
            unitItems={viewerItems}
            elements={generated}
            units={enrichment.data?.units}
            selected={chosenMedia}
            onSelect={setChosenMedia}
            layout={activeBoardLayout}
            minimal={zenActive}
            unitId={live.id}
            scope={boardScope}
            onScope={setBoardScope}
            onOpenUnit={openUnit}
            onCycleLayout={flipBoard}
            onFloat={roomy ? () => setFloating(true) : undefined}
            onClose={closeBoard}
          />}
          rsvp={speedReading}
          zen={zenActive}
          zenMinHeight={zenMinHeight}
          banner={
            showIssuesBanner && !zenActive && !speedReading ? (
              <Alert
                tone="warning"
                data-testid="study-pending-issues-banner"
                className="flex items-center justify-between gap-3 px-4"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="size-4 shrink-0" aria-hidden />
                  <span>
                    {openIssuesCount} {openIssuesCount === 1 ? 'punto da verificare' : 'punti da verificare'}
                  </span>
                </div>
                <Link
                  to={`/lezioni/${lesson!.id}?panel=verifica`}
                  className="ml-auto font-medium underline underline-offset-2 hover:opacity-80"
                >
                  Apri Verifica
                </Link>
                <IconButton label="Chiudi l'avviso" icon={X} onClick={() => setIssuesBannerDismissed(openIssuesCount)} data-testid="study-pending-issues-dismiss" />
              </Alert>
            ) : undefined
          }
          zenBar={zenActive ? <ZenHeader title={`${unit.id} ${unit.title}`} settings={settingsOpen} onSettings={toggleSettings} onExit={toggleZen}
            timerControl={reading && timerControl}
            timerStrip={reading && timerBar}
            timerHeight={timerHeight}
            timerIcon={timerView.icon}
            timerWide={Boolean(timer.run) && timerDigits(timerView) === 'button'}
            splitControl={boardControl}
            hideBar={zenPrefs.hideBar}
            status={live.status ?? 'da-imparare'}
            pauseFlag={onlyUnits ? null : zenPauseFlag(plan, zenPauseCount, zenPauseReady,
              () => { toggleZen(); setSelection(null); setPredictionsOpen(true); window.scrollTo?.({ top: 0 }) })}
            onStatus={() => {
              const next = changeStatus()
              if (next) {
                const def = resolveStudyStatus(next, customStatuses)
                setNotice({ kind: 'status', status: next, label: def.label })
              }
            }} /> : undefined}
          notice={(zenActive || speedReading) && notice ? (
            <div
              className={cn(
                'fixed left-1/2 z-40 -translate-x-1/2 rounded-lg border bg-card p-3 shadow-panel',
                speedReading ? 'top-1/3' : 'top-16',
              )}
              data-testid="zen-notice"
              aria-hidden
            >
              {notice.kind === 'status' ? (
                <StudyStatusIcon status={notice.status} />
              ) : notice.kind === 'unit' ? (
                notice.direction === -1 ? <SkipBack className="size-6" /> : <SkipForward className="size-6" />
              ) : (
                <div className="relative">
                  {notice.kind === 'pen' ? <HighlighterIcon className="size-6" /> : <Eraser className="size-6" />}
                  {notice.off && <Slash className="absolute inset-0 size-6 text-muted-foreground" />}
                  {notice.kind === 'pen' && <span className={`absolute -bottom-1 inset-x-0 h-1 rounded rt-hl-${notice.color}`} />}
                </div>
              )}
            </div>
          ) : undefined}
          edge={edge}
          text={text}
          minuteHidden={!minuteShown}
          settingsPanel={!settingsOpen || speedReading || !reading ? undefined : zenActive
            ? <ZenSettingsPanel onClose={closeSettings} hasNonYellowHighlight={Boolean(textRoot?.querySelector('.rt-hl-1, .rt-hl-2, .rt-hl-3, .rt-hl-4'))} />
            : <StudySettingsPanel onClose={closeSettings} />}
          reader={readerMounted && textRoot && textRoot.dataset.unitId === unit.id ? (
            <SpeedReader
              key={`${lesson!.id}-${unit.id}-${readerOpenId}`}
              source={textRoot}
              active={speedReading}
              startAt={readerStartAt}
              settings={readerSettings}
              onSettingsChange={setReaderSettings}
              blocked={indexOpen}
              onTintChange={setTint}
              onIrlenEdit={() => setZenPrefs({ irlen: zenPrefs.irlen })}
              onClose={backToText}
              onWord={onReaderWord}
              onUnit={handleUnitChange}
              canPrevUnit={unitIndex > 0}
              canNextUnit={unitIndex < units.length - 1}
              // oxlint-disable-next-line react/refs
              autoStart={resumeReader.current && speedReading}
              onStatus={handleStatusFromReader}
            />
          ) : undefined}
          readingProps={{
            onPointerDown: handlePointerDown,
            onPointerUp: handlePointerUp,
            onPointerCancel: handlePointerCancel,
          }}
          sidePanel={
            chatOpen && reading && !speedReading && lesson ? (
              <StudyChat
                lessonId={lesson.id}
                unitId={unit.id}
                zen={zenActive}
                selection={chatSelection}
                onClearSelection={() => setChatSelection(null)}
                unitIds={chatUnitIds}
                onOpenUnit={(unitId) => {
                  const idx = units.findIndex((u) => u.id === unitId)
                  // Con lo Studio ristretto a una parte, un'unità fuori parte si apre nello Studio di tutta la lezione.
                  if (idx >= 0) goToUnit(idx)
                  else navigate(`/studio/lezione/${lesson.id}?unita=${encodeURIComponent(unitId)}`)
                }}
                onClose={() => setChatOpen(false)}
                onToast={(message) => setToast({ message })}
              />
            ) : undefined
          }
          popup={
            <>
              {lesson && (
              <LessonDetailsPopup
                lesson={lesson}
                unitCount={units.length}
                currentUnitIndex={unitIndex}
                lessonUrl={lessonUrl}
                open={detailsOpen}
                onClose={() => setDetailsOpen(false)}
                anchorRef={titleButtonRef}
              />
              )}
              {scaleNotice && (
                <div
                  role="status"
                  className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 flex items-center gap-3 rounded-full bg-foreground px-4 py-2 text-meta text-background shadow-panel animate-in fade-in slide-in-from-bottom-2 pointer-events-none"
                  data-testid="study-scale-notice"
                >
                  <span>{scaleNotice}</span>
                </div>
              )}
            </>
          }
        >
          {status.isError && <Alert tone="danger">{errorMessage(status.error)}</Alert>}
          {read.isError && <Alert tone="danger">{errorMessage(read.error)}</Alert>}
          <div hidden={zenActive}>
            <Dots
              units={liveUnits}
              current={predictionsOpen ? -1 : unitIndex}
              predictions={onlyUnits ? undefined : { open: predictionsOpen, label: title, tone: plan?.compass ?? 'normale', onOpen: () => { setSelection(null); setPredictionsOpen(true); window.scrollTo?.({ top: 0 }) } }}
              onSelect={goToUnit}
              selected={selRange ?? undefined}
              onExtend={(idx) => setSelection(current => extendSelection(current, unitIndex, idx, units.length))}
              pendingUnitIds={pendingUnitIds}
              sessionEnd={sessionEndFlag(sessionFlag && !onlyUnits ? plan : undefined)}
            />
          </div>
          <span className="sr-only" aria-live="polite">
            {(zenActive || speedReading)
              ? notice?.label
              : selRange
                ? <span key={`${selRange.from}-${selRange.to}`}>{`${selRange.count} unità selezionate`}</span>
                : null}
          </span>
          {predictionsOpen ? (
            <StudyPredictions lessonId={lesson!.id} title={title} materia={lesson!.materia} units={liveUnits} customStatuses={customStatuses}
              onStart={(unitId) => { const at = unitId ? liveUnits.findIndex((u) => u.id === unitId) : -1; goToUnit(at >= 0 ? at : initialStudyUnit(liveUnits, customStatuses)) }} />
          ) : (
          <UnitText
            mediaOpen={mediaOpen}
            key={`${lesson!.id}-${unit.id}`}
            lessonId={lesson!.id}
            unit={live}
            highlightMode={hlMode}
            onReady={setTextRoot}
            textScale={textScale}
            lineHeight={text.line}
            fontFamily={studyFontStack(text.font)}
            prediction={zenActive && !predictionInZen ? undefined : unitPrediction}
            onOpenInlineMedia={boardAvailable && boardItems.length ? openInlineMedia : undefined}
            stampActions={{ onEdit: boardAvailable && roomy ? setEditingStamp : undefined, onRemove: takeStampAway }}
          />
          )}
          {floating && textRoot && textRoot.dataset.unitId === unit.id && <FloatingBoard
            key={lesson!.id}
            ref={floatingRef}
            lessonId={lesson!.id}
            unitId={unit.id}
            root={textRoot}
            stamps={stamps}
            editing={editing}
            onEdited={() => setEditingStamp(null)}
            unitMedia={unitMedia}
            lessonMedia={lessonMedia}
            zen={zenActive}
            onFar={setBoardFar}
            onSplit={() => { setFloating(false); setBoardScope('board'); setBoardOpen(true) }}
            onClose={closeFloating}
            onOpenUnit={openUnit}
            onToast={(message) => setToast({ message })}
          />}
          {!predictionsOpen && recallAfterUnit && !onlyUnits && (
            <RecallAfterUnit key={`${lesson!.id}-${unit.id}-dillo`} lessonId={lesson!.id} unitId={unit.id} prediction={unitPrediction} recall={predictionsQuery.data?.recalls?.[unit.id]} />
          )}
        </StudyShell>
      </div>
              {toast && (
                <div role="status" className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 flex items-center gap-3 rounded-full bg-foreground px-4 py-2 text-meta text-background shadow-panel animate-in fade-in slide-in-from-bottom-2">
                  <span>{toast.message}</span>
                  {toast.actionLabel && toast.onAction && (
                    <button
                      type="button"
                      className="font-semibold underline underline-offset-2 hover:opacity-80"
                      onClick={() => {
                        toast.onAction?.()
                        setToast(null)
                      }}
                    >
                      {toast.actionLabel}
                    </button>
                  )}
                </div>
              )}
      {phase === 'domande' && (
        <div>
          {/* Ripasso dell'unità appena letta: la pagina Domande ferma su questa unità, qui dentro
              così timer e audio vanno avanti. */}
          <UnitQuestions
            key={`${lesson!.id}-${unit.id}`}
            lessonId={lesson!.id}
            unitId={unit.id}
            title={unit.title}
            headerAction={timerControl}
            headerStrip={timerBar}
            suggestions={loaded.suggestions}
            suggestedQtype={live.suggested_qtype}
            onBack={() => setPhase('lettura')}
            onDone={onlyUnits || unitIndex + 1 < units.length || lessonIndex + 1 < lessons.length ? advance : undefined}
            doneLabel={unitIndex + 1 < units.length ? 'Unità successiva' : lessonIndex + 1 < lessons.length ? 'Lezione successiva' : 'Fine'}
          />
        </div>
      )}
      {audioPlayerOpen && lesson?.id && (
        <AudioPlayer
          lessonId={lesson.id}
          initialTime={live?.start != null ? live.start : undefined}
          className="z-30"
        />
      )}
    </>
  )
}

/** Popup con i dettagli della lezione aperto dal pulsante titolo. */
function LessonDetailsPopup({
  lesson,
  unitCount,
  currentUnitIndex,
  lessonUrl,
  open,
  onClose,
  anchorRef,
}: {
  lesson: Lesson
  unitCount: number
  currentUnitIndex: number
  lessonUrl: string
  open: boolean
  onClose: () => void
  anchorRef: React.RefObject<HTMLButtonElement | null>
}) {
  const popoverRef = useRef<HTMLDivElement>(null)
  // Fisso sotto la ⓘ, che sta nell'intestazione sempre in vista: agganciato alla pagina
  // restava in cima al documento e, scorso il testo, non si vedeva (4.2.3.1).
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const update = () => {
      const r = anchorRef.current?.getBoundingClientRect()
      if (r) setPlace({ top: r.bottom + 8, left: r.left })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [open, anchorRef])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        !anchorRef.current?.contains(e.target as Node)
      ) {
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [open, onClose, anchorRef])

  if (!open) return null

  const title = lessonTitle(lesson)
  const materia = lesson.is_sample ? 'Esempio' : (lesson.materia ? subjectName(lesson.materia) : null)
  const data = lesson.data ? longDate(lesson.data) : null
  const duration = lesson.duration_seconds ? formatDuration(lesson.duration_seconds) : null

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Dettagli della lezione"
      data-testid="study-details-popup"
      style={{ '--popup-top': `${place?.top ?? 0}px`, '--popup-left': `${place?.left ?? 0}px` } as React.CSSProperties}
      className="fixed left-(--popup-left) top-(--popup-top) z-30 grid w-[min(440px,calc(100%-24px))] gap-2.5 rounded-xl border bg-background p-4 text-body shadow-xl max-md:left-2 max-md:right-2 max-md:w-auto"
    >
      <strong className="font-semibold text-foreground [overflow-wrap:anywhere]">{title}</strong>
      <div className="grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1 text-meta">
        {materia && (
          <>
            <span className="text-muted-foreground">Materia</span>
            <span>{materia}</span>
          </>
        )}
        {!lesson.is_sample && lesson.docente && (
          <>
            <span className="text-muted-foreground">Docente</span>
            <span>{lesson.docente}</span>
          </>
        )}
        {data && (
          <>
            <span className="text-muted-foreground">Data</span>
            <span>{data}</span>
          </>
        )}
        <span className="text-muted-foreground">Unità</span>
        <span>{unitCount} · stai leggendo la {currentUnitIndex + 1}</span>
        {duration && (
          <>
            <span className="text-muted-foreground">Audio</span>
            <span>{duration}</span>
          </>
        )}
      </div>
      <div>
        <Link
          to={lessonUrl}
          className="text-meta font-semibold text-link hover:underline"
          onClick={onClose}
        >
          Apri la lezione ›
        </Link>
      </div>
    </div>
  )
}

/** Intestazione (Esci, dove sei, azione a destra), colonna di lettura e pulsante in basso. */
function StudyShell({
  title,
  back,
  actions,
  headerStrip,
  timerHeight = 0,
  popup,
  banner,
  footer,
  readingProps,
  edge,
  children,
  rsvp = false,
  zen = false,
  zenMinHeight,
  zenBar,
  notice,
  reader,
  sidePanel,
  settingsPanel,
  text,
  minuteHidden,
  readingPaneRef,
  mediaAvailable,
  boardLayout,
  board,
}: {
  /** Impostazioni di questa schermata, sotto la barra. */
  settingsPanel?: ReactNode
  text?: ScreenText
  minuteHidden?: boolean
  rsvp?: boolean
  zen?: boolean
  zenMinHeight?: number
  zenBar?: ReactNode
  notice?: ReactNode
  reader?: ReactNode
  sidePanel?: ReactNode
  readingPaneRef?: RefObject<HTMLDivElement | null>
  mediaAvailable?: boolean
  boardLayout?: BoardLayout | null
  board?: ReactNode
  title: ReactNode
  back?: { to: string; label: string }
  actions?: ReactNode
  headerStrip?: ReactNode
  /** Spazio preso dalla barra del timer: in zen, dove la barra è sopra il testo, lo sposta in basso. */
  timerHeight?: number
  popup?: ReactNode
  banner?: ReactNode
  footer?: ReactNode
  edge?: { side: 'left' | 'right'; sequence: number } | null
  readingProps?: ComponentProps<'div'>
  children: ReactNode
}) {
  const margins = text?.margins ?? null
  const customMargins = margins !== null
  const { gridRef, style: splitStyle, resizing, dividerProps } = useStudySplitSize(boardLayout)
  return (
    <div className={cn('relative flex min-h-[calc(100dvh-64px)] flex-1 flex-col md:min-h-dvh', boardLayout && 'rt-study-split')}
      data-testid="study" data-rsvp={rsvp || undefined} data-zen={zen || undefined} data-minute-hidden={minuteHidden || undefined}
      data-study-media-available={mediaAvailable || undefined} data-split-layout={boardLayout ?? undefined}
      style={{
        ...(timerHeight > 0 && { '--study-timer': `${timerHeight}px`, paddingTop: zen ? timerHeight : undefined }),
        ...(zen && zenMinHeight && !boardLayout && { minHeight: zenMinHeight }),
      } as CSSProperties}>
      <div className="rt-study-classic-header sticky top-0 z-20 shrink-0" aria-hidden={zen || undefined} inert={zen || undefined}>
        <PageHeader title={title} muted titleAs="h1" back={back} actions={actions} className="max-md:flex-nowrap max-md:gap-1 max-md:px-2 max-md:[--control-size:32px] [&_h1]:max-md:min-w-0 [&_h1]:max-md:text-meta" />
        {headerStrip}
      </div>
      {zenBar}
      {settingsPanel}
      {notice}
      {popup}
      {banner}
      <div className="rt-screen-body relative flex min-h-0 flex-1 flex-row">
        <div ref={gridRef} style={splitStyle} data-resizing={resizing || undefined}
          className={cn('min-w-0 flex-1', boardLayout ? 'rt-study-split-grid grid' : 'flex')}>
          <div
            ref={readingPaneRef}
            data-study-reading-scroll={boardLayout ? '' : undefined}
            className={cn('rt-study-text min-w-0 flex-1 touch-pan-y px-7 max-md:px-[18px]', boardLayout && 'min-h-0 overflow-y-auto overscroll-contain',
              boardLayout === 'vertical' && 'col-start-1 row-start-3', boardLayout === 'horizontal' && 'col-start-1 row-start-1')}
            style={customMargins ? { paddingInline: `max(${boardLayout ? 18 : 28}px, ${margins}%)` } : undefined}
            aria-hidden={rsvp || undefined}
            inert={rsvp || undefined}
            {...readingProps}
          >
            <div
              className={cn('relative mx-auto w-full pb-8', zen && boardLayout === 'horizontal' ? timerHeight > 0 ? 'pt-14' : 'pt-12' : 'pt-3',
                customMargins ? 'max-w-none' : 'max-w-(--reading-width)', edge && `rt-study-bump-${edge.side}`)}
              style={customMargins ? { maxWidth: 'none' } : undefined}
              data-testid="study-reading-column"
            >
              {children}
            </div>
          </div>
          {boardLayout && <>
            <div role="separator" aria-label="Dimensione della lavagna" aria-controls="study-board-pane" tabIndex={0} {...dividerProps}
              className={cn('rt-study-divider', boardLayout === 'vertical' ? 'col-start-1 row-start-2' : 'col-start-2 row-start-1')} />
            <div id="study-board-pane" className={cn('min-h-0 min-w-0', boardLayout === 'vertical' ? 'col-start-1 row-start-1' : 'col-start-3 row-start-1')}>
              {board}
            </div>
          </>}
        </div>
        {edge && <div key={edge.sequence} data-testid={`study-edge-${edge.side}`} className={`rt-study-edge rt-study-edge-${edge.side}`} aria-hidden /> }
        <div className="sr-only" aria-live="polite"><span key={edge?.sequence}>{edge ? edge.side === 'left' ? 'Prima unità' : 'Ultima unità' : ''}</span></div>
        {reader}
        {sidePanel}
      </div>
      {footer && (
        <div aria-hidden={rsvp || zen || undefined} inert={rsvp || zen || undefined} className="rt-study-footer sticky bottom-0 z-10 flex justify-center border-t bg-background p-4 max-md:bottom-[calc(64px+env(safe-area-inset-bottom))] max-md:border-t-0 max-md:px-[18px] max-md:pt-0 [&_button]:min-h-12">
          {footer}
        </div>
      )}
    </div>
  )
}

/** Cosa dice la bussola: gialla = sessione finita e pausa da fare, verde = riepilogo della lezione da leggere. */
const COMPASS_TONE = { normale: 'Bussola', pausa: 'Bussola · pausa pronta', riepilogo: 'Bussola · riepilogo della lezione' } as const

/** La bandierina dopo l'ultima unità della sessione: segue il colore della bussola. */
function sessionEndFlag(plan: StudyPlan | undefined): { unitId: string; label: string; pause: boolean } | undefined {
  const session = plan?.session
  const last = session?.unit_ids[session.unit_ids.length - 1]
  if (!session || !last) return undefined
  const pause = plan.compass === 'pausa'
  if (session.completed_at && !pause) return undefined
  return {
    unitId: last,
    pause,
    label: session.pause_seconds ? `${formatPause(session.pause_seconds)} di pausa` : 'Fine della sessione',
  }
}

/** In zen la bussola non si vede: la bandierina nella barra zen dice quante unità mancano alla pausa
 * e diventa gialla quando la pausa è pronta (un clic esce dallo zen e apre la bussola). */
function zenPauseFlag(plan: StudyPlan | undefined, count: boolean, ready: boolean, onOpen: () => void): ZenPauseFlag | null {
  const session = plan?.session
  if (!session) return null
  if (plan.compass === 'pausa') return ready ? { left: 0, seconds: session.pause_seconds ?? null, ready: true, onOpen } : null
  if (!count || session.completed_at) return null
  const done = new Set([...session.done_unit_ids, ...session.excluded_unit_ids])
  const left = session.unit_ids.filter((id) => !done.has(id)).length
  return left ? { left, seconds: session.pause_seconds ?? null, ready: false, onOpen } : null
}

function Dots({
  units,
  current,
  onSelect,
  selected,
  onExtend,
  pendingUnitIds,
  predictions,
  sessionEnd,
}: {
  units: StudyUnit[]
  current: number
  /** Primo segmento con la bussola: apre le previsioni della lezione. */
  predictions?: { open: boolean; label: string; tone?: 'normale' | 'pausa' | 'riepilogo'; onOpen: () => void }
  onSelect: (index: number) => void
  selected?: { from: number; to: number }
  onExtend?: (index: number) => void
  pendingUnitIds?: Set<string>
  sessionEnd?: { unitId: string; label: string; pause: boolean }
}) {
  const settingsQuery = useSettings()
  const customStatuses = (settingsQuery.data?.stati_studio as CustomStudyStatus[]) ?? []
  return (
    <div className="mb-6 mt-1 flex items-center gap-1">
      {predictions && <Tooltip content={`${predictions.label} · ${COMPASS_TONE[predictions.tone ?? 'normale']} · B`}>{(trigger) => <button {...trigger} type="button"
        aria-label={`${predictions.label}: ${COMPASS_TONE[predictions.tone ?? 'normale']}`}
        data-tone={predictions.tone ?? 'normale'}
        aria-keyshortcuts="B"
        aria-current={predictions.open ? 'step' : undefined}
        onClick={predictions.onOpen}
        data-testid="study-predictions-dot"
        className={cn('inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-ring',
          predictions.tone === 'pausa' ? 'bg-study-pause text-study-pause-foreground hover:opacity-90'
            : predictions.tone === 'riepilogo' ? 'bg-study-learned text-background hover:opacity-90'
              : predictions.open ? 'bg-accent text-accent-foreground' : 'bg-muted text-foreground hover:bg-accent hover:text-accent-foreground')}>
        <Compass className="size-[18px]" aria-hidden />
      </button>}</Tooltip>}
      <div className="flex min-w-0 flex-1 items-center gap-1" data-testid="study-dots">
      {units.map((u, i) => {
        const hasPending = pendingUnitIds?.has(u.id)
        const def = resolveStudyStatus(u.status ?? 'da-imparare', customStatuses)
        const isSelected = Boolean(selected && i >= selected.from && i <= selected.to)
        const isSecondarySelected = isSelected && i !== current
        const label = `${u.title}, ${def.label}${hasPending ? ' · Punto da verificare' : ''}`
        const flag = sessionEnd?.unitId === u.id && (
          <Tooltip key={`${u.id}-fine`} content={sessionEnd.label}>{(trigger) => <button {...trigger} type="button"
            aria-label={sessionEnd.label}
            onClick={predictions?.onOpen}
            data-testid="study-session-flag"
            data-pause={sessionEnd.pause || undefined}
            className={cn('-mx-0.5 inline-flex h-5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded focus-visible:outline-2 focus-visible:outline-ring',
              sessionEnd.pause ? 'text-study-pause' : 'text-study-learned')}>
            <FlagTriangleRight className="size-[15px] fill-current" aria-hidden />
          </button>}</Tooltip>
        )
        const dot = <Tooltip key={u.id} content={label}>{(trigger) => <button {...trigger} type="button"
          aria-label={`Unità ${i + 1}: ${label}${isSecondarySelected ? ', selezionata' : ''}`}
          // Shift+clic estende la selezione di unità: senza preventDefault il browser estenderebbe anche quella del testo.
          onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }}
          onClick={(e) => { if (e.shiftKey && onExtend) onExtend(i); else onSelect(i) }}
          aria-current={i === current ? 'step' : undefined}
          data-selected={isSecondarySelected ? 'true' : undefined}
          className="relative flex h-4 min-w-0 flex-1 cursor-pointer items-center rounded-md focus-visible:outline-2 focus-visible:outline-ring">
          <span data-status={u.status ?? 'da-imparare'} className={cn('w-full rounded-md',
            i === current || isSelected ? 'h-[7px]' : 'h-[3px]',
            // Stato personalizzato: il segmento prende il suo colore (classe text-*, sfondo currentColor)
            !def.isDefault ? `bg-current ${def.className}` : u.status === 'appreso' ? 'bg-study-learned' : u.status === 'in-apprendimento' ? 'bg-study-learning' : u.status === 'ignorata' ? 'bg-study-ignored' : 'bg-study-track')} />
          {hasPending && (
            <span
              data-testid="unit-pending-marker"
              aria-hidden
              className="absolute -top-1.5 left-1/2 -translate-x-1/2 size-1.5 rounded-full bg-warning ring-1 ring-background"
            />
          )}
        </button>}</Tooltip>
        return flag ? [dot, flag] : dot
      })}
      </div>
    </div>
  )
}

function ReadingSkeleton() {
  return (
    <div aria-busy="true" aria-label="Carico l'unità" role="status">
      {[['40%', 18], ['100%', 10], ['92%', 10], ['75%', 10], ['100%', 10], ['60%', 10]].map(([width, height], i) => (
        <div key={i} className="my-3 rounded-md bg-muted" style={{ width: String(width), height: Number(height) }} />
      ))}
    </div>
  )
}

/** La parte della selezione che cade nel testo dell'unità (Ctrl+A o titolo compresi). */
function clipToRoot(range: Range, root: HTMLElement): Range | null {
  if (!range.intersectsNode(root)) return null
  const clipped = range.cloneRange()
  if (!root.contains(range.startContainer)) clipped.setStart(root, 0)
  if (!root.contains(range.endContainer)) clipped.setEnd(root, root.childNodes.length)
  return clipped.collapsed ? null : clipped
}

/** Lettura del paragrafo dal riepilogo, con le preferenze dello Studio. */
export function ReviewReading({ lessonId, unitId, onBack }: { lessonId: number; unitId: string; onBack: () => void }) {
  const study = useStudyLesson(lessonId)
  const [prefs] = useZenPrefs()
  const [zen] = useStudyZen()
  const { margins, scale, line, font } = useScreenText(zen ? 'zen' : 'studio')
  const setZenLayout = useZenLayout()
  const root = useRef<HTMLDivElement>(null)
  const unit = study.data?.units.find(item => item.id === unitId)

  useLayoutEffect(() => {
    root.current?.focus()
  }, [])
  useLayoutEffect(() => {
    setZenLayout({ active: zen || prefs.irlen !== null, tint: prefs.irlen })
    return () => setZenLayout({ active: false, tint: null })
  }, [setZenLayout, zen, prefs.irlen])

  return (
    <div ref={root} tabIndex={-1} className="min-h-dvh outline-none">
      <PageHeader title="Rileggi il paragrafo" back={{ onClick: onBack, label: 'Torna al riepilogo' }} />
      <div
        className="mx-auto w-full max-w-(--reading-width) px-4 py-6"
        style={margins !== null ? { maxWidth: 'none', paddingInline: `max(18px, ${margins}vw)` } : undefined}
      >
        {study.isError && (
          <Alert tone="danger" className="flex flex-wrap items-center justify-between gap-2">
            Impossibile caricare il paragrafo.
            <Button variant="outline" size="sm" className="min-h-(--control-size)" onClick={() => void study.refetch()}>Riprova</Button>
          </Alert>
        )}
        {study.isPending && <ReadingSkeleton />}
        {unit && <UnitText lessonId={lessonId} unit={unit} titleId="recall-reading-unit-title" highlightMode={null} textScale={scale} lineHeight={line} fontFamily={studyFontStack(font)} />}
        {study.isSuccess && !unit && <Alert tone="warning">Paragrafo non ritrovato.</Alert>}
      </div>
    </div>
  )
}

/** Testo dell'unità: HTML sanificato dall'API, immagini della lezione e formule. */
export function UnitText({ lessonId, unit, highlightMode, onReady, textScale = 1, lineHeight, fontFamily, prediction, mediaOpen = false, titleId = 'study-unit-title', onOpenInlineMedia, stampActions }: {
  /** «Media sempre aperti»: la striscia delle immagini parte aperta. */
  mediaOpen?: boolean
  /** Previsione fatta sulla prima pagina: si guarda accanto al titolo, non si rifà da qui. */
  prediction?: StudyPrediction
  titleId?: string
  lessonId: number
  unit: StudyUnit
  highlightMode: HighlightMode
  /** Il testo è pronto (formule disegnate): evidenziatore e lettura veloce lo usano. */
  onReady?: (root: HTMLElement | null) => void
  textScale?: number
  lineHeight?: number
  /** Stack CSS del font scelto per la schermata (titolo e testo). */
  fontFamily?: string
  onOpenInlineMedia?: (src: string) => void
  /** Assente: le stampe della lavagna si guardano soltanto. */
  stampActions?: Omit<StampActions, 'onOpen'>
}) {
  const [ready, setReady] = useState<HTMLElement | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  // Strisce di immagini consecutive, rimontate a ogni unità (prima di formule e lettura veloce).
  useEffect(() => {
    const root = ref.current
    if (!root) return
    return mountDocumentImageStrips(
      root,
      [{
        unit_id: unit.id,
        immagini_sezione: unit.immagini_sezione,
        immagini_sezione_macro: unit.immagini_sezione_macro,
        start_formatted: unit.start_formatted,
      }],
      { metaBelow: true, open: mediaOpen },
    )
  }, [unit.html, unit.id, unit.immagini_sezione, unit.immagini_sezione_macro, unit.start_formatted, mediaOpen])
  useEffect(() => {
    const root = ref.current
    if (!root) return
    let alive = true
    void renderDelimitedMath(root).then(() => {
      if (!alive) return
      root.querySelectorAll('math[data-rt-source]').forEach(math => {
        if (math.nextElementSibling?.matches('.rt-math-src')) return
        const raw = document.createElement('span')
        raw.className = 'rt-math-src'
        raw.setAttribute('aria-hidden', 'true')
        raw.textContent = math.getAttribute('data-rt-source')
        math.after(raw)
      })
    }, () => undefined).finally(() => {
      // Anche se il motore delle formule non si carica, il testo resta usabile.
      if (!alive) return
      setReady(root)
      onReady?.(root)
    })
    return () => {
      alive = false
      setReady(null)
      onReady?.(null)
    }
  }, [unit.html, onReady])

  useEffect(() => {
    const root = ref.current
    if (!root) return
    let frame = 0
    const update = () => {
      frame = 0
      const sel = window.getSelection()
      const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null
      const inside = range && clipToRoot(range, root)
      const offsets = inside ? sourceOffsets(root, inside) : null
      for (const part of sourceParts(root)) {
        if (part.node.nodeType !== Node.ELEMENT_NODE) continue
        const selected = !!offsets && part.start < offsets.end && part.end > offsets.start
        ;(part.node as Element).classList.toggle('rt-math-raw', selected)
      }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }
    document.addEventListener('selectionchange', schedule)
    return () => {
      document.removeEventListener('selectionchange', schedule)
      cancelAnimationFrame(frame)
    }
  }, [unit.html])

  const handleCopy = (event: React.ClipboardEvent) => {
    if (event.defaultPrevented) return
    const sel = window.getSelection(), root = ref.current
    if (!root || !sel?.rangeCount || sel.isCollapsed) return
    const rawRange = sel.getRangeAt(0)
    const titleEl = document.getElementById(titleId)
    const includesTitle = Boolean(rawRange && titleEl && rawRange.intersectsNode(titleEl))

    if (includesTitle) {
      event.preventDefault()
      const titleText = titleEl ? (titleEl.textContent?.trim() || `${unit.id} ${unit.title}`) : `${unit.id} ${unit.title}`
      const fullRange = document.createRange()
      fullRange.selectNodeContents(root)
      const { text } = sourceOffsets(root, fullRange)
      const copyFormat = readCopyFormat()
      const bodyHtml = selectionHtml(fullRange, copyFormat)
      const escape = (str: string) => str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const titleHtml = `<h2>${escape(titleText)}</h2>`
      event.clipboardData.setData('text/plain', `${titleText}\n\n${text}`)
      event.clipboardData.setData('text/html', `${titleHtml}${bodyHtml}`)
      return
    }

    const range = clipToRoot(rawRange, root)
    if (!range) return
    // Senza formule la copia del browser va bene e tiene paragrafi e formattazione.
    if (!sourceParts(root).some(p => p.node.nodeType === Node.ELEMENT_NODE && range.intersectsNode(p.node))) return
    const { text, start, end } = sourceOffsets(root, range)
    if (start === end) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', text.slice(start, end))
  }

  return (
    <section aria-labelledby={titleId} data-testid="study-unit" onCopy={handleCopy} style={fontFamily ? { fontFamily } : undefined}>
      <div className="mb-3.5 flex items-start gap-3">
        <h2 id={titleId} className="min-w-0 flex-1 text-heading font-semibold leading-snug">{unit.id} {unit.title}</h2>
        {prediction && <PredictionChip prediction={prediction} />}
      </div>
      <div
        ref={ref}
        className={cn('rt-document rt-reading', onOpenInlineMedia && !highlightMode && '[&_img]:cursor-zoom-in')}
        data-testid="study-text"
        data-unit-id={unit.id}
        data-hl-mode={highlightMode === 'gomma' ? 'erase' : undefined}
        onCopy={handleCopy}
        onClick={event => {
          if (!onOpenInlineMedia || highlightMode || event.defaultPrevented || window.getSelection()?.toString()) return
          const target = event.target
          if (!(target instanceof HTMLImageElement) || target.closest('a, button')) return
          const src = target.getAttribute('src')
          if (src) onOpenInlineMedia(src)
        }}
        style={{
          '--study-text-scale': String(textScale),
          fontSize: 'calc(var(--size-body) * var(--study-text-scale, 1))',
          lineHeight,
        } as React.CSSProperties}
        dangerouslySetInnerHTML={{ __html: withImageUrls(unit.html, lessonId) }}
      />
      {ready && <Stamps root={ready} lessonId={lessonId} stamps={unit.stamps ?? NO_STAMPS} onOpen={onOpenInlineMedia} {...stampActions} />}
      <UnitEnrichmentElements lessonId={lessonId} unitId={unit.id} />
    </section>
  )
}

/** Chip della previsione accanto al titolo dell'unità: apre il riquadro con testo e punteggi (sola lettura). */
function PredictionChip({ prediction }: { prediction: StudyPrediction }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false) } }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', esc, true)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc, true) }
  }, [open])
  return (
    <div ref={ref} className="relative shrink-0">
      <Tooltip content="Clicca per vedere la tua previsione" disabled={open}>{(trigger) => <button {...trigger} type="button"
        aria-label={`La tua previsione: copertura ${prediction.scores.copertura}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="unit-prediction-chip"
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-accent px-2.5 text-meta font-semibold text-accent-foreground hover:opacity-85 focus-visible:outline-2 focus-visible:outline-ring">
        <Compass className="size-4" aria-hidden />{prediction.scores.copertura}
      </button>}</Tooltip>
      {open && (
        <div role="dialog" aria-label="La tua previsione" data-testid="unit-prediction-popup"
          className="absolute right-0 top-10 z-30 grid w-[min(360px,80vw)] gap-3 rounded-xl border bg-card p-4 shadow-panel">
          <div className="flex items-center justify-between gap-2"><b className="text-body font-semibold">La tua previsione</b><span className="text-meta text-muted-foreground">{predictionDate(prediction)}</span></div>
          <p className="max-h-48 overflow-y-auto overscroll-contain whitespace-pre-wrap pr-1 text-meta leading-relaxed" tabIndex={0} data-testid="unit-prediction-text">{prediction.text}</p>
          <ScoreBars prediction={prediction} />
        </div>
      )}
    </div>
  )
}

function UnitEnrichmentElements({ lessonId, unitId }: { lessonId: number; unitId: string }) {
  const client = useContext(QueryClientContext)
  if (!client) return null
  return <UnitEnrichmentList lessonId={lessonId} unitId={unitId} />
}

function UnitEnrichmentList({ lessonId, unitId }: { lessonId: number; unitId: string }) {
  const enrichment = useEnrichment(lessonId)
  const elements = enrichment.data?.elements ?? []
  const unitTitles = useMemo(
    () => Object.fromEntries((enrichment.data?.units ?? []).map((u) => [u.id, u.title])),
    [enrichment.data?.units],
  )
  const unitElements = elements.filter(
    (el) => el.unit_id === unitId && Boolean(el.asset_image) && el.status !== 'dismissed' && el.status !== 'deleted',
  )
  if (!unitElements.length) return null
  return (
    <div className="mt-8 flex flex-col gap-6" data-testid="study-enrichment-elements">
      {unitElements.map((el) => (
        <div key={el.id} className="flex flex-col gap-2" data-testid={`study-enrichment-${el.id}`}>
          <h3 className="text-body font-semibold text-foreground">{elementCaption(el)}</h3>
          <GeneratedElement
            element={el}
            lessonId={lessonId}
            onFullscreen={() => openEnrichmentViewer(lessonId, elements, el.id, unitTitles)}
          />
        </div>
      ))}
    </div>
  )
}

/** I tipi di domanda che si attaccano a una singola unità (le vaste no). */
/** Domande su una parte che non ne ha ancora: si generano solo su quelle unità (quiz e mirate). */
function NoQuestionsYet({ lessonId, units, onReady }: { lessonId: number; units: string[]; onReady: () => void }) {
  const generate = useGenerateForUnits(lessonId)
  const [jobId, setJobId] = useState<string | null>(null)
  const job = useJobStatus(jobId)
  const client = useQueryClient()
  const done = jobFinished(job.data)
  const issuesQuery = useIssues(lessonId)
  const pendingItems = (issuesQuery.data?.items ?? []).filter(item => !item.decision || item.needs_reconfirmation)
  const pendingUnitIds = new Set(
    pendingItems.map(item => String((item.issue as { unit_id?: string })?.unit_id || '')).filter(Boolean)
  )
  const hasPending = units.some(u => pendingUnitIds.has(u))
  const targetUnit = units.find(u => pendingUnitIds.has(u)) || units[0]
  const succeeded = job.data?.state === 'succeeded'

  useEffect(() => {
    if (!succeeded || issuesQuery.isPending || hasPending) return
    void client.invalidateQueries({ queryKey: recallKeys.all(lessonId) }).then(onReady)
  }, [succeeded, issuesQuery.isPending, hasPending, client, lessonId, onReady])

  return (
    <div className="flex flex-col items-start gap-4" data-testid="study-no-questions">
      <p className="text-body">Nessuna domanda su {units.length === 1 ? 'questa unità' : 'queste unità'} ({units.join(', ')}).</p>
      {jobId && !done && job.isError ? (
        <Alert tone="warning" className="flex flex-wrap items-center gap-2">
          <p>Impossibile leggere lo stato della generazione.</p>
          <Button
            variant="outline"
            size="sm"
            className="h-(--control-size) text-foreground"
            disabled={job.isFetching}
            onClick={() => void job.refetch({ cancelRefetch: false })}
          >
            Rileggi lo stato
          </Button>
        </Alert>
      ) : succeeded && hasPending ? (
        <Alert tone="warning" data-testid="recall-blocked-by-review">
          Domande pronte: compariranno quando avrai deciso le segnalazioni della{' '}
          <Link
            to={`/lezioni/${lessonId}?panel=verifica&review_unit=${targetUnit}`}
            className="font-semibold underline underline-offset-2"
          >
            Verifica
          </Link>
          .
        </Alert>
      ) : jobId && (!done || succeeded) ? (
        <p role="status" className="text-meta text-muted-foreground">
          {succeeded ? 'Carico le domande…' : 'Genero le domande…'}
        </p>
      ) : (
        <Button onClick={() => generate.mutate({ unitIds: units }, { onSuccess: (accepted) => setJobId(accepted.job_id) })} disabled={generate.isPending}>
          Genera le domande
        </Button>
      )}
      {job.data?.state === 'failed' && (
        <Alert tone="danger" className="flex flex-col gap-2">
          <p>{job.data.error_message || job.data.error || 'Generazione non riuscita.'}</p>
          <MissingModelAction job={job.data} />
        </Alert>
      )}
      {generate.isError && <ActionErrorAlert error={generate.error} onDismiss={generate.reset} />}
    </div>
  )
}

/** Indice delle unità della lezione (wireframe Studio-Indice.dc.html e Telefono-Studio-Indice.dc.html). */
function UnitIndexMenu({
  units,
  unitIndex,
  open,
  onOpenChange,
  onSelectUnit,
  pendingUnitIds,
}: {
  units: StudyUnit[]
  unitIndex: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelectUnit: (index: number) => void
  pendingUnitIds?: Set<string>
}) {
  const phone = useIsPhone()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false)
    }
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOpenChange(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onClick)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onClick)
    }
  }, [open, onOpenChange])

  // Raggruppamento per prefisso di sezione (1., 2., ecc.)
  const sectionGroups: { key: string; title: string; items: { unit: StudyUnit; index: number }[] }[] = []
  units.forEach((u, i) => {
    const secKey = u.id.includes('.') ? u.id.split('.')[0] : ''
    let group = sectionGroups.find((g) => g.key === secKey)
    if (!group) {
      group = { key: secKey, title: secKey ? `Sezione ${secKey}` : '', items: [] }
      sectionGroups.push(group)
    }
    group.items.push({ unit: u, index: i })
  })

  const renderItems = () => (
    <div className="flex flex-col gap-1">
      {sectionGroups.map((g) => (
        <div key={g.key || 'root'}>
          {g.title && (
            <p className="px-2.5 pt-2 pb-1 text-meta font-semibold uppercase tracking-[.05em] text-muted-foreground">
              {g.title}
            </p>
          )}
          {g.items.map(({ unit: u, index: i }) => {
            const hasPending = pendingUnitIds?.has(u.id)
            return (
              <button
                key={u.id}
                type="button"
                role="menuitem"
                className={cn(
                  'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-body transition-colors hover:bg-muted',
                  i === unitIndex && 'bg-accent font-medium text-accent-foreground',
                )}
                onClick={() => {
                  onSelectUnit(i)
                  onOpenChange(false)
                }}
              >
                <span className="mr-2 flex items-center gap-1.5">
                  <StudyStatusIcon status={u.status} />
                  {hasPending && (
                    <span
                      data-testid="unit-menu-pending-marker"
                      className="size-2 rounded-full bg-warning shrink-0"
                    ><span className="sr-only">Punto da verificare</span></span>
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{u.id} {u.title}</span>
                <span className="ml-2 shrink-0 text-meta text-muted-foreground">
                  {i === unitIndex ? 'qui' : studyDate(u.status_at)}
                </span>
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )

  return (
    <div className="relative" ref={ref}>
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-1 px-2 text-foreground max-md:px-1.5"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        data-testid="unit-index-toggle"
      >
        <List aria-hidden />
        <span className="sr-only">Unità {unitIndex + 1} di {units.length}</span>
        <ChevronDown className="!size-3" aria-hidden />
      </Button>

      {open && !phone && (
        <div
          role="menu"
          aria-label="Vai a un'unità"
          data-testid="unit-index-menu"
          className="absolute right-0 top-10 z-30 max-h-80 w-80 overflow-y-auto rounded-lg border bg-card p-1.5 shadow-panel"
        >
          {renderItems()}
        </div>
      )}

      {open && phone && (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/40 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) onOpenChange(false)
          }}
        >
          <section
            aria-label="Vai a un'unità"
            data-testid="unit-index-sheet"
            className="flex max-h-[75vh] flex-col rounded-t-[14px] bg-card p-4 shadow-panel"
          >
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-border" />
            <div className="flex items-center justify-between pb-2">
              <h2 className="text-body font-semibold">Vai a un'unità</h2>
              <IconButton label="Chiudi" icon={X} onClick={() => onOpenChange(false)} />
            </div>
            <div className="flex-1 overflow-y-auto pt-1">
              {renderItems()}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

/**
 * Evidenziatore e gomma (4.2.2, H1): selettore a due posizioni come quello di Lezioni; un clic
 * sull'evidenziatore già attivo cambia colore, a giro. Il cestino toglie tutto, dopo una conferma.
 */
function HighlightTools({ mode, color, chatOpen, onToggleChat, onMode, onColor, onClear, onApplyPen, onApplyEraser, onSaveSelection }: {
  mode: HighlightMode
  color: number
  chatOpen: boolean
  onToggleChat: () => void
  onMode: (mode: HighlightMode) => void
  onColor: (color: number) => void
  onClear: () => Promise<void>
  onApplyPen?: (color: number) => boolean
  onApplyEraser?: () => boolean
  onSaveSelection?: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [failed, setFailed] = useState(false)
  const { open, setOpen, ref } = useClickExpand<HTMLDivElement>()

  useEffect(() => {
    if (!confirm) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setConfirm(false) }
    const onClick = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setConfirm(false) }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onClick)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onClick)
    }
  }, [confirm, ref])

  const segment = 'relative inline-flex size-8 max-md:size-7 items-center justify-center rounded-md text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm'
  return (
    <div className="relative flex items-center gap-1 max-md:gap-0.5" ref={ref}>
      {!open && (
        <IconButton
          label="Strumenti"
          icon={
            mode === 'evidenzia'
              ? HighlighterIcon
              : mode === 'gomma'
                ? Eraser
                : chatOpen
                  ? ChatSparkIcon
                  : PencilRuler
          }
          active={mode !== null || chatOpen}
          badge={
            mode === 'evidenzia' ? (
              <span className={`absolute bottom-1 left-2 right-2 h-[3px] rounded-full rt-hl-${color}`} aria-hidden />
            ) : undefined
          }
          onPointerDown={onSaveSelection}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpen(true)}
          data-testid="study-tools-toggle"
          className="max-md:size-7"
        />
      )}
      <div
        role="group"
        aria-label="Strumenti"
        className={open ? 'inline-flex rounded-lg bg-muted p-0.5 max-md:p-0' : 'hidden'}
        data-testid="highlight-tools"
      >
        <Tooltip content={`Evidenziatore ${HIGHLIGHT_COLORS[color]} · E · ⇧ E`}>{(trigger) => <button
          {...trigger}
          type="button"
          aria-pressed={mode === 'evidenzia'}
          aria-label={mode === 'evidenzia' ? `Evidenziatore ${HIGHLIGHT_COLORS[color]}: clic per cambiare colore` : 'Evidenziatore'}
          data-color={color}
          data-testid="highlight-pen"
          className={segment}
          onPointerDown={onSaveSelection}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (onApplyPen?.(color)) return
            if (mode !== 'evidenzia') onMode('evidenzia')
            // Dopo l'ultimo colore si spegne, e la prossima volta riparte dal primo.
            else if (color === HIGHLIGHT_COLORS.length - 1) { onColor(0); onMode(null) }
            else onColor(color + 1)
          }}
        >
          <HighlighterIcon className="size-4" aria-hidden />
          <span className={`absolute bottom-1 left-2 right-2 h-[3px] rounded-full rt-hl-${color}`} aria-hidden />
        </button>}</Tooltip>
        <Tooltip content="Gomma · G">{(trigger) => <button
          {...trigger}
          type="button"
          aria-pressed={mode === 'gomma'}
          aria-label="Gomma"
          data-testid="highlight-eraser"
          className={segment}
          onPointerDown={onSaveSelection}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (onApplyEraser?.()) return
            onMode(mode === 'gomma' ? null : 'gomma')
          }}
        >
          <Eraser className="size-4" aria-hidden />
        </button>}</Tooltip>
        <span className="my-1 w-px bg-border/60 mx-0.5 max-md:mx-0 max-md:my-0.5" aria-hidden="true" />
        <Tooltip content="Chat · C">{(trigger) => <button
          {...trigger}
          type="button"
          aria-pressed={chatOpen}
          aria-expanded={chatOpen}
          aria-label="Chat"
          data-testid="study-chat-btn"
          className={segment}
          onClick={onToggleChat}
        >
          <ChatSparkIcon className="size-4" />
        </button>}</Tooltip>
        <span className="my-1 w-px bg-border/60 mx-0.5 max-md:mx-0 max-md:my-0.5" aria-hidden="true" />
        <Tooltip content="Togli tutte le evidenziazioni">{(trigger) => <button
          {...trigger}
          type="button"
          aria-expanded={confirm}
          aria-label="Togli tutte le evidenziazioni"
          data-testid="highlight-clear"
          className={segment}
          onClick={() => setConfirm(!confirm)}
        >
          <Trash2 className="size-4" aria-hidden />
        </button>}</Tooltip>
        <span className="my-1 w-px bg-border/60 mx-0.5 max-md:mx-0 max-md:my-0.5" aria-hidden="true" />
        <Tooltip content="Fatto">{(trigger) => <button
          {...trigger}
          type="button"
          aria-label="Fatto"
          data-testid="highlight-tools-done"
          className={segment}
          onClick={() => { setConfirm(false); setOpen(false) }}
        >
          <Check className="size-4" aria-hidden />
        </button>}</Tooltip>
      </div>
      {confirm && (
        <div role="dialog" aria-label="Togli le evidenziazioni" className="absolute right-0 top-10 z-30 w-64 rounded-lg border bg-card p-3 text-body shadow-panel">
          <p>Togli tutte le evidenziazioni di questa unità?</p>
          {failed && <p className="mt-1 text-meta text-danger">Non riuscito, riprova.</p>}
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirm(false)}>Annulla</Button>
            <Button size="sm" variant="destructive" data-testid="highlight-clear-confirm"
              onClick={() => onClear().then(() => { setFailed(false); setConfirm(false) }, () => setFailed(true))}>Togli</Button>
          </div>
        </div>
      )}
    </div>
  )
}
