import { Check, ChevronDown, ChevronUp, Copy, Download, Info, Loader2, MessageSquare, Pencil, RotateCcw, SlidersHorizontal, RotateCw, ScrollText, ShieldCheck, ShieldAlert, Trash2, Tags } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useClassifier } from '@/api/classifier'
import { useStudyNotes } from '@/api/studyNotes'
import { useNavigate } from 'react-router'

import { api, errorMessage, unwrap, type Schemas } from '@/api/client'
import { useOutline } from '@/api/jobs'
import { useSubjects, useTeacherSuggestions } from '@/api/subjects'
import { useSources, useSourcesJob, useUnitMedia, useUpdateLesson, type UnitMedia } from '@/api/sources'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { createPortal } from 'react-dom'
import {
  isActiveJob,
  useDeleteLesson,
  useLessonJobs,
  useLessons,
  usePhases,
  usePipelineVersion,
  useRestorePipeline,
  useRunJob,
  useUpdateLessonMetadata,
  useValidatePhase,
} from '@/api/hooks'
import { Alert } from '@/components/ui/alert'
import { IconButton } from '@/components/ui/icon-button'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/dialog'
import { fetchExport, saveFile } from '@/lib/fileExport'
import { useMenuPosition } from '@/lib/useMenuPosition'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { SuggestionInput } from '@/components/ui/suggestion-input'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { PHASE_LABELS, PHASE_ORDER, STATE_LABELS, formatCost, formatDateTime, phaseTone } from '@/lib/format'
import { copyFromRequest } from '@/lib/copyText'
import { JOB_STATE_LABELS, formatBytes, jobRedidNothing } from '@/lib/jobs'
import { formatDuration } from '@/lib/lessonsPage'
import { lessonTopics, topicsAndKeywordsText } from '@/lib/lessonTopics'
import { CostPanel } from '../CostPanel'
import { JobsPanel } from '../JobsPanel'
import { LessonUpdateBar } from '../LessonUpdateBar'
import { SourcesSection } from './SourcesSection'
import { PhaseRerunDialog } from './PhaseRerunDialog'
import { RebuildDialog, type RebuildExtras } from './RebuildDialog'
import { type RebuildMode } from '@/lib/rebuild'
import { type SourceKind } from '@/api/sources'

type Section = Schemas['DocumentSection']
type Phase = 'prepare' | 'outline' | 'rewrite' | 'review' | 'build'

/** Numerino sull'icona: arancione se c'è qualcosa da guardare, grigio se è solo un conteggio. */
function CountBadge({ value, muted = false, testId }: { value: number; muted?: boolean; testId?: string }) {
  return (
    <span
      data-testid={testId}
      aria-hidden
      className={`absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums ${muted ? 'bg-muted-foreground/30 text-foreground' : 'bg-warning text-background'}`}
    >
      {value > 99 ? '99+' : value}
    </span>
  )
}

/** Immagini dell'utente per sottounità: le sue più quelle messe sotto il titolo della sua macro. */
function mediaByUnit(media: UnitMedia | undefined, units: { id: string }[]): Record<string, number> {
  if (!media) return {}
  return Object.fromEntries(units.map((u) => {
    const macro = u.id.includes('.') ? u.id.slice(0, u.id.lastIndexOf('.')) : u.id
    return [u.id, (media.unita[u.id] ?? 0) + (media.macro[macro] ?? 0)]
  }).filter(([, n]) => n))
}

const VALIDATABLE_STATUSES = new Set(['STALE', 'PARTIAL'])

const VALIDATION_LABELS: Record<string, string> = {
  macro_count: 'Macro-sezioni',
  units_count: 'Unità',
  total_segments: 'Segmenti',
  covered_segments: 'Segmenti coperti',
  coverage_percentage: 'Copertura (%)',
  omitted_count: 'Segmenti omessi',
  duplicate_count: 'Segmenti duplicati',
  draft_units_count: 'Unità rielaborate',
  expected_units_count: 'Unità attese',
  all_units_covered: 'Tutte le unità coperte',
  provenance_verified_units: 'Unità con provenienza verificata',
  total_source_segments_used: 'Segmenti usati',
}

function formatValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'sì' : 'no'
  if (Array.isArray(value)) return value.length ? value.map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ') : '—'
  if (value && typeof value === 'object') return JSON.stringify(value)
  return String(value ?? '—')
}

function Validation({ title, report }: { title: string; report: Record<string, unknown> | null | undefined }) {
  return report ? <ValidationPopover title={title} report={report} /> : null
}

function ValidationPopover({ title, report }: { title: string; report: Record<string, unknown> }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null), menu = useRef<HTMLDivElement>(null)
  const id = useId()
  const position = useMenuPosition(open, root, menu)
  const valid = report.valid === true
  const label = `${title === 'outline' ? 'Scaletta' : 'Bozza'} ${valid ? 'valida' : 'non valida: apri per i dettagli'}`
  useEffect(() => {
    if (!open) return
    menu.current?.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation()
      setOpen(false)
      root.current?.querySelector('button')?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open, position.host])
  return <div ref={root} className="inline-flex">
    <IconButton label={label} icon={valid ? ShieldCheck : ShieldAlert} active={open}
      className={valid ? 'text-study-learned' : 'text-danger'}
      data-testid={`validation-${title}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)} />
    {open && createPortal(<div ref={menu} id={id} role="dialog" aria-label={label} tabIndex={-1} style={position.style}
      className="fixed z-50 max-h-[calc(100dvh-1rem)] w-72 max-w-[calc(100vw-1rem)] overflow-auto rounded-lg border bg-card p-3 text-meta shadow-panel">
      <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,auto)] gap-x-3 gap-y-1">
        {Object.entries(report).filter(([key]) => key !== 'valid').map(([key, value]) => <div key={key} className="contents">
          <dt className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{VALIDATION_LABELS[key] ?? key}</dt>
          <dd className="min-w-0 text-right tabular-nums [overflow-wrap:anywhere]">{formatValue(value)}</dd>
        </div>)}
      </dl>
    </div>, position.host)}
  </div>
}

// Senza duplicati che differiscono solo per maiuscole: vince la prima grafia
// (quella della lezione corrente, poi quella del registro).
function uniqueSubjects(names: (string | null | undefined)[]): string[] {
  const byKey = new Map<string, string>()
  for (const raw of names) {
    const name = (raw ?? '').trim()
    if (!name) continue
    const key = name.toLocaleLowerCase()
    if (!byKey.has(key)) byKey.set(key, name)
  }
  return Array.from(byKey.values()).sort((a, b) => a.localeCompare(b))
}

function formatDataOra(data: string, ora: string): string {
  if (!data) return ora ? `· ${ora}` : ''
  const parts = data.split('-')
  const dateFormatted = parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : data
  return ora ? `${dateFormatted} · ${ora}` : dateFormatted
}

function parseDataOra(input: string): { data?: string; ora?: string; invalid?: boolean } {
  const trimmed = input.trim()
  if (!trimmed) return {}
  const match = trimmed.match(/^(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})(?:\s*[·\s]\s*(\d{1,2}:\d{2}))?$/)
  if (!match) return { invalid: true }
  const rawDate = match[1]
  const rawTime = match[2]
  let year: number
  let month: number
  let day: number
  if (rawDate.includes('/')) {
    const [d, m, y] = rawDate.split('/')
    day = Number(d)
    month = Number(m)
    year = Number(y)
  } else {
    const [y, m, d] = rawDate.split('-')
    year = Number(y)
    month = Number(m)
    day = Number(d)
  }
  const check = new Date(year, month - 1, day)
  if (
    month < 1 || month > 12 ||
    day < 1 || day > 31 ||
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    return { invalid: true }
  }
  const data = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  let ora: string | undefined
  if (rawTime) {
    const [h, m] = rawTime.split(':')
    const hour = Number(h)
    const minute = Number(m)
    if (hour > 23 || minute > 59) return { invalid: true }
    ora = `${h.padStart(2, '0')}:${m.padStart(2, '0')}`
  } else {
    ora = ''
  }
  return { data, ora }
}

export function DetailsPanel({
  lesson: l,
  sections,
  editingDocument = false,
  metadataHighlight,
  droppedFiles,
  onDroppedFilesConsumed,
}: {
  lesson: Schemas['LessonDetail']
  sections: Section[]
  editingDocument: boolean
  metadataHighlight?: number
  droppedFiles?: File[]
  onDroppedFilesConsumed?: () => void
}) {
  const navigate = useNavigate()
  const deleteInputId = useId()

  // Metadati modificabili
  const metadataRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (metadataHighlight === undefined) return
    const fields = metadataRef.current
    fields?.focus({ preventScroll: true })
    fields?.scrollIntoView?.({ block: 'center', behavior: 'instant' })
  }, [metadataHighlight])
  const [prevId, setPrevId] = useState(l.id)
  const [title, setTitle] = useState(l.titolo || '')
  const [materia, setMateria] = useState(l.materia || '')
  const [dataOra, setDataOra] = useState(formatDataOra(l.data, l.ora))
  const [dataOraError, setDataOraError] = useState<string | null>(null)
  const [docente, setDocente] = useState(l.docente || '')
  const [editingComment, setEditingComment] = useState(false)
  const [commentDraft, setCommentDraft] = useState(l.commento_ia || '')
  const [logCopyState, setLogCopyState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'copied'; bytes: number; troncato: boolean }
    | { status: 'error'; message: string }
  >({ status: 'idle' })

  if (prevId !== l.id) {
    setPrevId(l.id)
    setTitle(l.titolo || '')
    setMateria(l.materia || '')
    setDataOra(formatDataOra(l.data, l.ora))
    setDataOraError(null)
    setDocente(l.docente || '')
    setEditingComment(false)
    setCommentDraft(l.commento_ia || '')
    setLogCopyState({ status: 'idle' })
  }

  // Tutte le materie del registro (anche senza lezioni), più quelle delle lezioni
  // come riserva finché il registro non è caricato.
  const allLessons = useLessons()
  const subjects = useSubjects()
  const teachers = useTeacherSuggestions(materia)
  const subjectOptions = uniqueSubjects([
    l.materia,
    ...(Array.isArray(subjects.data) ? subjects.data.map((s) => s.nome) : []),
    ...(allLessons.data ?? []).map((les) => les.materia),
  ])

  const updateMetadata = useUpdateLessonMetadata(l.id)

  const saveMetadata = (overrides?: Partial<Schemas['LessonMetadataUpdate']>) => {
    const parsed = parseDataOra(dataOra)
    if (parsed.invalid) {
      setDataOraError('Usa gg/mm/aaaa · hh:mm')
      return
    }
    setDataOraError(null)
    const payload: Schemas['LessonMetadataUpdate'] = {
      titolo: title.trim() || l.titolo,
      materia: materia.trim() || l.materia,
      data: parsed.data ?? l.data,
      ora: parsed.ora !== undefined ? parsed.ora : l.ora,
      docente: docente.trim(),
      ...overrides,
    }
    // Salva solo se cambiato
    if (
      payload.titolo !== l.titolo ||
      payload.materia !== l.materia ||
      payload.data !== l.data ||
      payload.ora !== l.ora ||
      payload.docente !== l.docente
    ) {
      updateMetadata.mutate(payload)
    }
  }

  // Fasi e Job
  const phases = usePhases(l.id)
  const outline = useOutline(l.id, {
    enabled: !!l.phases?.outline && l.phases.outline !== 'MISSING',
  })
  const draftUnits = sections.map((unit) => ({ id: unit.unit_id, title: unit.title }))
  const outlineUnits = outline.data?.macro_sections.flatMap((section) => section.units) ?? draftUnits
  const unitsFor = (phase: string) => (phase === 'review' ? draftUnits : outlineUnits)
  // Argomenti e poi le keywords di tutte le unità, una per riga: la scaletta se c'è, se no la bozza.
  const copyText = topicsAndKeywordsText(
    lessonTopics(l.argomenti, outline.data?.generated_topics ?? []),
    outline.data?.macro_sections.flatMap((section) => section.units) ?? sections,
  )
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  const logCopyTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (logCopyTimerRef.current !== null) {
        window.clearTimeout(logCopyTimerRef.current)
        logCopyTimerRef.current = null
      }
    }
  }, [l.id])

  const handleCopyLessonLog = async () => {
    if (logCopyTimerRef.current !== null) {
      window.clearTimeout(logCopyTimerRef.current)
      logCopyTimerRef.current = null
    }
    setLogCopyState({ status: 'loading' })
    try {
      const meta = { bytes: 0, troncato: false }
      await copyFromRequest(async () => {
        const data = await unwrap(
          api.GET('/api/v1/lessons/{lesson_id}/debug-log', {
            params: { path: { lesson_id: l.id } },
          }),
        )
        meta.bytes = data.bytes
        meta.troncato = data.troncato
        return data.testo
      })
      setLogCopyState({
        status: 'copied',
        bytes: meta.bytes,
        troncato: meta.troncato,
      })
      logCopyTimerRef.current = window.setTimeout(() => {
        setLogCopyState({ status: 'idle' })
        logCopyTimerRef.current = null
      }, 2000)
    } catch (err) {
      setLogCopyState({ status: 'error', message: errorMessage(err) })
      logCopyTimerRef.current = window.setTimeout(() => {
        setLogCopyState({ status: 'idle' })
        logCopyTimerRef.current = null
      }, 3000)
    }
  }

  const classifier = useClassifier(l.id)
  const studyNotes = useStudyNotes(l.id)
  const notesCount = studyNotes.data?.length ?? 0
  const changedCount = studyNotes.data?.filter((n) => n.anchor_state === 'cambiata').length ?? 0
  const jobs = useLessonJobs(l.id)
  const run = useRunJob(l.id)
  const validate = useValidatePhase(l.id)
  const sources = useSources(l.id)
  const updateSources = useUpdateLesson(l.id)
  const sourceJob = useSourcesJob(l.id, 'update')
  const [confirmRedo, setConfirmRedo] = useState<Phase | null>(null)
  const [rebuildOpen, setRebuildOpen] = useState(false)
  const unitMedia = useUnitMedia(l.id, rebuildOpen)
  const addSourceRef = useRef<((kind: SourceKind) => void) | null>(null)

  const [withReview, setWithReview] = useState(false)
  const [openOptionsPhase, setOpenOptionsPhase] = useState<Phase | null>(null)
  const unitMediaOptions = useUnitMedia(l.id, openOptionsPhase === 'rewrite')
  const [confirmValidate, setConfirmValidate] = useState<Phase | null>(null)

  const busy = editingDocument || (jobs.data ?? []).some((j) => j.type !== 'documents' && isActiveJob(j.state)) || run.isPending || validate.isPending || updateSources.isPending || sourceJob.running
  const buildWarnings = phases.data?.phases.find((p) => p.phase === 'build')?.warnings ?? []

  const start = (
    body: { type: 'run_pipeline' | 'run_phase'; phase?: Phase; units?: string[]; extra_prompt?: string; force?: boolean; unit_media?: boolean },
    onQueued?: () => void,
  ) =>
    run.mutate(
      {
        ...body,
        force: body.force ?? false,
        mock: false,
        with_review: body.type === 'run_pipeline' && withReview,
        auto_accept: false,
      },
      { onSuccess: onQueued },
    )

  const runPhase = (phase: Phase, force = false) => start({ type: 'run_phase', phase, force })

  // «Rifai la lezione…»: con fonti nuove o con ordine cambiato passa da Estendi/Ricostruisci
  // (nuova versione), altrimenti dalle fasi; il commento per l'IA si salva prima di partire.
  const startRebuild = (mode: RebuildMode, comment: string, extras: RebuildExtras = { unitMedia: true, mediaSources: null }) => {
    const close = () => setRebuildOpen(false)
    const media = { unit_media: extras.unitMedia, ...(extras.mediaSources?.length ? { media_sources: extras.mediaSources } : {}) }
    const go = () => {
      const view = sources.data
      if (mode === 'zero') {
        updateSources.mutate({ mode: 'rebuild', reingest: true, with_review: withReview, ...media }, { onSuccess: (queued) => { sourceJob.start(queued.job_id); close() } })
      } else if (view?.has_unused_sources || view?.solo_ricostruzione) {
        const update = mode === 'all' || view.solo_ricostruzione ? 'rebuild' : 'extend'
        updateSources.mutate({ mode: update, with_review: withReview, unit_media: extras.unitMedia }, { onSuccess: (queued) => { sourceJob.start(queued.job_id); close() } })
      } else {
        start({ type: 'run_pipeline', force: mode === 'all', ...(extras.unitMedia ? {} : { unit_media: false }) }, close)
      }
    }
    const next = comment.trim()
    if (next !== (l.commento_ia || '').trim()) updateMetadata.mutate({ commento_ia: next }, { onSuccess: go })
    else go()
  }

  // Costi e Job expand
  const [showCostDetail, setShowCostDetail] = useState(false)
  const [showJobsDetail, setShowJobsDetail] = useState(false)

  // Pipeline Version Restore
  const pipelineVersion = usePipelineVersion(l.id)
  const restorePipeline = useRestorePipeline(l.id)
  const [showRestorePrompt, setShowRestorePrompt] = useState(false)

  // Scarica la bozza attuale prima del ripristino: il file deve arrivare prima che cambi
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const downloadAndRestore = async () => {
    setDownloadError(null)
    try {
      const url = `/api/v1/lesson-exports?${new URLSearchParams([
        ['ids', String(l.id)],
        ['format', 'markdown'],
        ['name', l.titolo || l.folder_name],
      ])}`
      const file = await fetchExport(url, `${l.folder_name}.md`)
      saveFile(file)
    } catch (error) {
      setDownloadError(errorMessage(error))
      return
    }
    restorePipeline.mutate(null, { onSuccess: () => setShowRestorePrompt(false) })
  }

  // Eliminazione lezione
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteTyped, setDeleteTyped] = useState('')
  const deleteLesson = useDeleteLesson(l.id)

  const handleDeleteSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (deleteTyped === 'confermo') {
      deleteLesson.mutate(undefined, {
        onSuccess: () => {
          navigate('/')
        },
      })
    }
  }

  // Riepilogo job status (i job di singole unità non hanno la fase nel payload)
  const UNIT_JOB_PHASE: Record<string, string> = { rewrite_unit: 'rewrite', review_unit: 'review' }
  const runningJob = (jobs.data ?? []).find((j) => isActiveJob(j.state))
  const lastFinishedJob = (jobs.data ?? []).find((j) => !isActiveJob(j.state))
  const jobSummary = runningJob
    ? `In corso: ${PHASE_LABELS[(runningJob.payload?.phase as string) ?? UNIT_JOB_PHASE[runningJob.type]] ?? (runningJob.type === 'documents' ? 'Aggiornamento documento' : runningJob.type)}`
    : lastFinishedJob
      ? `Nessun job in corso. L'ultimo: ${PHASE_LABELS[(lastFinishedJob.payload?.phase as string) ?? UNIT_JOB_PHASE[lastFinishedJob.type]] ?? (lastFinishedJob.type === 'documents' ? 'Aggiornamento documento' : lastFinishedJob.type)} (${JOB_STATE_LABELS[lastFinishedJob.state] ?? lastFinishedJob.state})`
      : 'Nessun job registrato.'

  return (
    <div className="flex flex-col gap-4 text-body" data-testid="details-panel">
      <LessonUpdateBar lessonId={l.id} inPanel />
      {/* Sezione Fonti e Versioni */}
      <SourcesSection
        lessonId={l.id}
        droppedFiles={droppedFiles}
        onDroppedFilesConsumed={onDroppedFilesConsumed}
        addRef={addSourceRef}
      />
      <hr className="border-border" />

      {/* Campi metadati */}
      <div ref={metadataRef} role="group" aria-label="Dati della lezione" tabIndex={-1}
        data-testid="lesson-metadata" data-highlighted={metadataHighlight !== undefined || undefined}
        className="relative isolate grid grid-cols-2 gap-2.5 outline-none before:pointer-events-none before:absolute before:-inset-2 before:-z-10 before:rounded-lg before:bg-accent/65 before:opacity-0 before:ring-1 before:ring-success/60 before:transition-opacity data-[highlighted=true]:before:opacity-100 motion-reduce:before:transition-none [&_input]:h-(--control-size) [&_select]:h-(--control-size)">
        <div className="col-span-2 flex flex-col gap-1">
          <label htmlFor="details-title" className="text-meta text-muted-foreground">
            Titolo
          </label>
          <Input
            id="details-title"
            value={title}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => saveMetadata()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveMetadata()
            }}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="details-subject" className="text-meta text-muted-foreground">
            Materia
          </label>
          <Select
            id="details-subject"
            className="min-w-0"
            value={materia}
            disabled={busy}
            onChange={(e) => {
              setMateria(e.target.value)
              saveMetadata({ materia: e.target.value })
            }}
          >
            {!materia.trim() && (
              // Senza materia (la lezione d'esempio) il menu mostrerebbe la prima materia
              // dell'elenco come se fosse quella della lezione.
              <option value="" disabled>
                {l.is_sample ? 'Esempio' : '—'}
              </option>
            )}
            {subjectOptions.map((subj) => (
              <option key={subj} value={subj}>
                {subj}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="details-datetime" className="text-meta text-muted-foreground">
            Data e ora
          </label>
          <Input
            id="details-datetime"
            value={dataOra}
            disabled={busy}
            aria-invalid={dataOraError ? true : undefined}
            aria-describedby={dataOraError ? 'details-datetime-error' : undefined}
            onChange={(e) => {
              setDataOra(e.target.value)
              if (dataOraError) setDataOraError(null)
            }}
            onBlur={() => saveMetadata()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveMetadata()
            }}
          />
          {dataOraError && (
            <p id="details-datetime-error" role="alert" className="text-meta text-danger">
              {dataOraError}
            </p>
          )}
        </div>
        <div className="col-span-2 flex flex-col gap-1">
          <label htmlFor="details-teacher" className="text-meta text-muted-foreground">
            Docente
          </label>
          <SuggestionInput
            id="details-teacher"
            options={teachers}
            value={docente}
            disabled={busy}
            onValueChange={setDocente}
            onBlur={() => saveMetadata()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveMetadata()
            }}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1" data-testid="lesson-comment-section">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-meta text-muted-foreground">Commento per l'IA</span>
            <Tooltip content="Vale dalla prossima rigenerazione di scaletta, rielaborazione o verifica.">
              {(trigger) => (
                <button
                  type="button"
                  {...trigger}
                  aria-label="Informazioni sul commento per l'IA"
                  className="inline-flex size-4 shrink-0 cursor-default items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <Info className="size-3.5" aria-hidden />
                </button>
              )}
            </Tooltip>
          </div>
          {!editingComment && (
            <IconButton
              icon={Pencil}
              label="Modifica commento per l'IA"
              disabled={busy}
              onClick={() => {
                setCommentDraft(l.commento_ia || '')
                setEditingComment(true)
              }}
            />
          )}
        </div>
        {editingComment ? (
          <div className="flex flex-col gap-2">
            <Textarea
              aria-label="Commento per l'IA"
              rows={3}
              maxLength={4000}
              disabled={busy || updateMetadata.isPending}
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
            />
            {commentDraft.length > 3500 && (
              <span className="text-right text-meta text-muted-foreground tabular-nums">
                {commentDraft.length}/4000
              </span>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={updateMetadata.isPending}
                onClick={() => {
                  setCommentDraft(l.commento_ia || '')
                  setEditingComment(false)
                }}
              >
                Annulla
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={updateMetadata.isPending}
                onClick={() => {
                  const next = commentDraft.trim()
                  if (next === (l.commento_ia || '').trim()) {
                    setEditingComment(false)
                    return
                  }
                  updateMetadata.mutate(
                    { commento_ia: next },
                    { onSuccess: () => setEditingComment(false) },
                  )
                }}
              >
                Salva
              </Button>
            </div>
          </div>
        ) : (
          <p className={l.commento_ia ? 'whitespace-pre-wrap text-body' : 'text-body text-muted-foreground'}>
            {l.commento_ia || 'Nessuno'}
          </p>
        )}
      </div>

      {updateMetadata.isError && <Alert tone="danger">{errorMessage(updateMetadata.error)}</Alert>}

      {/* Riepilogo */}
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-body" data-testid="lesson-details">
        {/* Generati dall'IA con la scaletta: non si scrivono, ma si cercano dalla lista. */}
        {l.argomenti && (
          <div className="col-span-2 flex flex-col gap-1 mb-1">
            <dt className="text-meta text-muted-foreground">Argomenti</dt>
            <dd data-testid="lesson-topics">{l.argomenti}</dd>
          </div>
        )}

        <dt className="self-center text-meta text-muted-foreground">Stato</dt>
        <dd>{l.state ? STATE_LABELS[l.state] ?? l.state : '—'}</dd>

        <dt className="self-center text-meta text-muted-foreground">Durata</dt>
        <dd>
          {l.duration_seconds ? `${formatDuration(l.duration_seconds)} · ` : ''}
          {sections.length} unità
        </dd>

        <dt className="self-center text-meta text-muted-foreground">Costo</dt>
        <dd className="flex items-center gap-2">
          <span className="tabular-nums">{formatCost(l.cost_usd)}</span>
          <button
            type="button"
            className="flex items-center gap-0.5 text-meta text-link hover:underline"
            onClick={() => setShowCostDetail(!showCostDetail)}
          >
            dettaglio {showCostDetail ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
          </button>
        </dd>
      </dl>

      {/* Strumenti della lezione: icone con il nome e il conteggio nel suggerimento. */}
      <div className="flex w-max items-center gap-0.5 rounded-lg bg-muted p-0.5" data-testid="lesson-tools">
        {copyText && (
          <IconButton
            label={copied ? 'Copiati' : 'Copia argomenti e keywords'}
            icon={copied ? Check : Copy}
            side="top"
            onClick={() => void navigator.clipboard.writeText(copyText).then(() => setCopied(true)).catch(() => undefined)}
            data-testid="copy-topics-keywords"
          />
        )}
        <IconButton
          label={`Classificatore${classifier.data?.pending ? ` · ${classifier.data.pending} unità da rivedere` : ''}`}
          icon={Tags}
          side="top"
          onClick={() => navigate(`/lezioni/${l.id}?panel=classificatore`)}
          data-testid="open-classifier-panel"
          badge={classifier.data?.pending ? <CountBadge value={classifier.data.pending} /> : undefined}
        />
        <IconButton
          label={`Messaggi salvati · ${notesCount} ${notesCount === 1 ? 'voce' : 'voci'}${changedCount > 0 ? ` · ${changedCount} da guardare` : ''}`}
          icon={MessageSquare}
          side="top"
          onClick={() => navigate(`/lezioni/${l.id}?panel=note`)}
          data-testid="open-study-notes-panel"
          badge={changedCount > 0
            ? <CountBadge value={changedCount} testId="notes-changed-dot" />
            : notesCount > 0 ? <CountBadge value={notesCount} muted /> : undefined}
        />
        <IconButton
          label={logCopyState.status === 'loading'
            ? 'Copio il log…'
            : logCopyState.status === 'copied'
              ? `Log copiato · ${formatBytes(logCopyState.bytes)}${logCopyState.troncato ? ' · ridotto' : ''}`
              : logCopyState.status === 'error'
                ? `Copia non riuscita: ${logCopyState.message}`
                : 'Copia log'}
          icon={logCopyState.status === 'loading' ? Loader2 : logCopyState.status === 'copied' ? Check : ScrollText}
          side="top"
          className={logCopyState.status === 'loading' ? '[&_svg]:animate-spin' : undefined}
          unavailable={logCopyState.status === 'loading' ? 'Copio il log…' : null}
          onClick={() => void handleCopyLessonLog()}
          data-testid="copy-lesson-log"
        />
      </div>
      {showCostDetail && <CostPanel lesson={l} />}

      <hr className="border-border" />

      {/* Fasi */}
      <div className="flex flex-col gap-2" data-testid="phase-panel">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">Fasi</h3>
          <IconButton label="Rifai la lezione…" icon={RotateCw} data-testid="open-rebuild"
            unavailable={busy ? 'Lavorazione in corso' : null} onClick={() => setRebuildOpen(true)} />
        </div>

        {editingDocument && (
          <p className="text-meta text-muted-foreground">
            Termina la modifica del documento prima di avviare una fase.
          </p>
        )}
        {phases.isError && <Alert tone="danger">{errorMessage(phases.error)}</Alert>}
        {run.isError && <ActionErrorAlert error={run.error} onDismiss={run.reset} />}
        {updateSources.isError && <ActionErrorAlert error={updateSources.error} onDismiss={updateSources.reset} />}
        {sourceJob.error && <Alert tone="danger">{sourceJob.error}</Alert>}

        <ul className="@container flex flex-col divide-y divide-border/60">
          {PHASE_ORDER.map((phaseKey) => {
            const p = phases.data?.phases.find((item) => item.phase === phaseKey) ?? {
              phase: phaseKey,
              status: 'MISSING',
              reason: '',
            }
            const phase = p.phase as Phase
            const tone = phaseTone(p.status)
            const dotClass =
              tone === 'success'
                ? 'bg-success'
                : tone === 'warning'
                  ? 'bg-warning'
                  : tone === 'danger'
                    ? 'bg-danger'
                    : 'bg-muted-foreground/50'

            const statusWord = p.status === 'VALID' ? 'Aggiornata'
              : p.status === 'MISSING' ? 'Da fare'
              : p.status === 'PARTIAL' ? 'Parziale'
              : p.status === 'INVALID' ? 'Non valida'
              : 'Da aggiornare'
            const tipLines = [
              p.status === 'VALID' && phase === 'rewrite' ? `${statusWord} · ${sections.length} unità`
                : phase === 'review' && l.pending_issues > 0 ? `${statusWord} · ${l.pending_issues} segnalazioni da decidere`
                : p.status === 'VALID' || !p.reason ? statusWord : `${statusWord}: ${p.reason}`,
              ...(p.manual_validation ? [`Validata a mano ${formatDateTime(p.manual_validation.at) || ''} (era ${p.manual_validation.previous_status})`] : []),
              ...(phase === 'build' ? buildWarnings.map((w) => `⚠ ${w.message}`) : []),
            ]
            const label = PHASE_LABELS[phase] ?? phase
            const hasOptions = phase === 'outline' || phase === 'rewrite' || phase === 'review'
            const report = phase === 'outline' ? phases.data?.outline_validation : phase === 'rewrite' ? phases.data?.draft_validation : null

            return (
              <li key={phase} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-1" data-phase-row={phase} data-status={p.status}>
                <Tooltip content={<span className="whitespace-pre-line">{tipLines.join('\n')}</span>}>
                  {(trigger) => (
                    <span {...trigger} tabIndex={0} role="img" aria-label={tipLines.join('. ')} data-testid={`phase-dot-${phase}`}
                      className={`relative size-2 shrink-0 rounded-full ${dotClass} before:absolute before:-inset-2 focus-visible:outline-2 focus-visible:outline-ring`} />
                  )}
                </Tooltip>
                <span className="min-w-0 flex-1 text-body font-medium [overflow-wrap:anywhere]">{label}</span>
                {report && report.valid !== true && <Validation title={phase === 'outline' ? 'outline' : 'draft'} report={report} />}
                <div className="flex shrink-0 items-center justify-end @max-[22.5rem]:basis-full">
                  <IconButton label={`Rifai ${label.toLowerCase()}`} icon={RotateCw} side="top"
                    data-testid={`phase-redo-${phase}`}
                    unavailable={busy ? 'Lavorazione in corso' : null}
                    onClick={() => (phase === 'rewrite' || phase === 'review' ? setConfirmRedo(phase) : runPhase(phase, true))} />
                  <IconButton label="Rifai con opzioni…" icon={SlidersHorizontal} side="top"
                    data-testid={`phase-options-${phase}`}
                    unavailable={!hasOptions ? 'Nessuna opzione' : busy ? 'Lavorazione in corso' : null}
                    onClick={() => setOpenOptionsPhase(phase)} />
                  <IconButton label="Segna come valida" icon={ShieldCheck} side="top"
                    data-testid={`phase-validate-${phase}`}
                    unavailable={busy ? 'Lavorazione in corso' : VALIDATABLE_STATUSES.has(p.status) && phase !== 'build' ? null : p.status === 'VALID' ? 'Già valida' : 'La fase non è parziale né da aggiornare'}
                    onClick={() => setConfirmValidate(phase)} />
                </div>
              </li>
            )
          })}
        </ul>

        {/* Opzioni avanzate della fase: popup centrale, così l'elenco delle unità non esce dal pannello. */}
        {openOptionsPhase && (
          <PhaseRerunDialog
            key={openOptionsPhase}
            phase={openOptionsPhase as 'outline' | 'rewrite' | 'review'}
            units={unitsFor(openOptionsPhase)}
            states={phases.data?.unit_states?.[openOptionsPhase]}
            mediaCounts={openOptionsPhase === 'rewrite' ? mediaByUnit(unitMediaOptions.data, unitsFor('rewrite')) : undefined}
            onClose={() => setOpenOptionsPhase(null)}
            onRun={(request) => start({ type: 'run_phase', phase: openOptionsPhase, ...request }, () => setOpenOptionsPhase(null))}
          />
        )}

        {phases.data?.validation_error && <Alert tone="danger">{phases.data.validation_error}</Alert>}
        <ConfirmDialog open={confirmRedo !== null}
          title={confirmRedo === 'review' ? 'Rifare la verifica?' : 'Rifare la rielaborazione?'}
          confirmLabel="Rifai" onCancel={() => setConfirmRedo(null)} confirmDisabled={busy}
          onConfirm={() => {
            if (confirmRedo) runPhase(confirmRedo, true)
            setConfirmRedo(null)
          }}>
          {`Tutte le ${unitsFor(confirmRedo ?? 'rewrite').length} unità.`}
        </ConfirmDialog>
        {rebuildOpen && (
          <RebuildDialog
            sources={sources.data?.sources ?? []}
            freshSources={!!sources.data?.has_unused_sources}
            rebuildOnly={!!sources.data?.solo_ricostruzione}
            reingestUnavailable={sources.data?.reingest_available ? null : sources.data?.reingest_reason ?? 'Fonti originali non disponibili'}
            statuses={Object.fromEntries((phases.data?.phases ?? []).map((p) => [p.phase, p.status]))}
            withReview={withReview}
            onWithReview={setWithReview}
            comment={l.commento_ia || ''}
            unitMedia={unitMedia.data}
            onAddSource={(kind) => addSourceRef.current?.(kind)}
            onClose={() => setRebuildOpen(false)}
            onStart={startRebuild}
          />
        )}
      </div>

      <hr className="border-border" />

      {/* Job */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <h3 className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">Job</h3>
          <button
            type="button"
            className="flex items-center gap-0.5 text-meta text-link hover:underline"
            onClick={() => setShowJobsDetail(!showJobsDetail)}
          >
            ultimi 5 {showJobsDetail ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
          </button>
        </div>
        <p className="text-meta text-muted-foreground">
          {jobSummary}
          {!runningJob && lastFinishedJob && jobRedidNothing(lastFinishedJob) && (
            <span data-testid="job-nothing-redone" className="ml-1.5 rounded bg-warning/15 px-1.5 py-0.5 text-warning">nessuna unità rifatta</span>
          )}
        </p>
        {showJobsDetail && <JobsPanel lessonId={l.id} />}
      </div>

      <hr className="border-border" />

      {/* In fondo: Ripristina la versione della pipeline ed Elimina la lezione */}
      <div className="flex flex-col gap-3 pt-1">
        {pipelineVersion.data?.available && !showRestorePrompt && (
          <button
            type="button"
            className="flex items-center gap-1.5 self-start text-meta text-foreground hover:underline"
            onClick={() => setShowRestorePrompt(true)}
          >
            <RotateCcw className="size-3.5" /> Ripristina la versione di RT…
          </button>
        )}

        {showRestorePrompt && (
          <Card className="flex flex-col gap-2.5 p-3">
            <p className="text-body font-semibold">Ripristinare la versione di RT?</p>
            <p className="text-meta text-muted-foreground">
              Testo, titoli, timecode e immagini tornano come li ha scritti RT; le decisioni della Verifica
              restano.
            </p>
            <div className="rounded-md bg-muted p-2 text-meta">
              <p className="font-semibold">Modificate a mano: {pipelineVersion.data?.modified_units ?? 0} unità</p>
            </div>
            {restorePipeline.isError && <Alert tone="danger">{errorMessage(restorePipeline.error)}</Alert>}
            {downloadError && <Alert tone="danger">{downloadError}</Alert>}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                size="sm"
                variant="default"
                disabled={restorePipeline.isPending}
                onClick={() => void downloadAndRestore()}
              >
                <Download className="size-3" /> Scarica e ripristina
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={restorePipeline.isPending}
                onClick={() => restorePipeline.mutate(null, { onSuccess: () => setShowRestorePrompt(false) })}
              >
                Ripristina
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowRestorePrompt(false)}>
                Annulla
              </Button>
            </div>
          </Card>
        )}

        {!confirmDelete ? (
          <button
            type="button"
            className="flex items-center gap-1.5 self-start text-meta text-danger hover:underline"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="size-3.5" /> Elimina la lezione…
          </button>
        ) : (
          <form onSubmit={handleDeleteSubmit} className="flex flex-col gap-2 rounded-lg border border-danger/30 p-3">
            <label htmlFor={deleteInputId} className="text-meta text-danger">
              Eliminare definitivamente la lezione e tutti i suoi file? Scrivi confermo
            </label>
            <Input
              id={deleteInputId}
              value={deleteTyped}
              autoFocus
              disabled={deleteLesson.isPending}
              onChange={(e) => setDeleteTyped(e.target.value)}
            />
            {deleteLesson.isError && <Alert tone="danger">{errorMessage(deleteLesson.error)}</Alert>}
            <div className="flex justify-end gap-2 pt-1">
              <Button size="sm" variant="outline" type="button" onClick={() => setConfirmDelete(false)}>
                Annulla
              </Button>
              <Button
                size="sm"
                variant="destructive"
                type="submit"
                disabled={deleteTyped !== 'confermo' || deleteLesson.isPending}
              >
                Elimina
              </Button>
            </div>
          </form>
        )}
      </div>

      {/* Dialogo conferma validazione */}
      <ConfirmDialog
        open={confirmValidate !== null}
        title={`Validare ${confirmValidate ? PHASE_LABELS[confirmValidate] ?? confirmValidate : ''} senza rieseguirla?`}
        confirmLabel="Valida"
        confirmDisabled={validate.isPending}
        onCancel={() => setConfirmValidate(null)}
        onConfirm={() => {
          if (!confirmValidate) return
          validate.mutate(confirmValidate, { onSuccess: () => setConfirmValidate(null) })
        }}
      >
        <p>
          La fase viene segnata come valida con i file attuali, così come sono, senza eseguirla di nuovo. Usalo quando
          la differenza è voluta (per esempio un file modificato a mano).
        </p>
        <p className="mt-2 text-muted-foreground">Le fasi successive costruite su file diversi restano da rifare.</p>
        {validate.isError && <Alert tone="danger" className="mt-3">{errorMessage(validate.error)}</Alert>}
      </ConfirmDialog>

    </div>
  )
}
