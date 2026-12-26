import { Check, ChevronDown, ChevronUp, Copy, Download, Info, Loader2, MessageSquare, MoreHorizontal, Pencil, Play, RotateCcw, RotateCw, ListRestart, ScrollText, ShieldCheck, ShieldAlert, Trash2, Tags } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useClassifier } from '@/api/classifier'
import { useStudyNotes } from '@/api/studyNotes'
import { useNavigate } from 'react-router'

import { api, errorMessage, unwrap, type Schemas } from '@/api/client'
import { useOutline } from '@/api/jobs'
import { useSubjects, useTeacherSuggestions } from '@/api/subjects'
import { useSources, useSourcesJob, useUpdateLesson } from '@/api/sources'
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
import { LinkMenuButton } from '@/components/ui/menu'
import { Modal } from '@/components/ui/modal'
import { useMenuPosition } from '@/lib/useMenuPosition'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { PHASE_LABELS, PHASE_ORDER, STATE_LABELS, formatCost, formatDateTime, phaseTone } from '@/lib/format'
import { copyFromRequest } from '@/lib/copyText'
import { JOB_STATE_LABELS, formatBytes } from '@/lib/jobs'
import { formatDuration } from '@/lib/lessonsPage'
import { lessonTopics, topicsAndKeywordsText } from '@/lib/lessonTopics'
import { CostPanel } from '../CostPanel'
import { JobsPanel } from '../JobsPanel'
import { LessonUpdateBar } from '../LessonUpdateBar'
import { SourcesSection } from './SourcesSection'

type Section = Schemas['DocumentSection']
type Phase = 'prepare' | 'outline' | 'rewrite' | 'review' | 'build'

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
      className={`size-7 min-w-7 [&_svg]:size-3.5 ${valid ? 'text-study-learned' : 'text-danger'}`}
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
  droppedFiles,
  onDroppedFilesConsumed,
}: {
  lesson: Schemas['LessonDetail']
  sections: Section[]
  editingDocument: boolean
  droppedFiles?: File[]
  onDroppedFilesConsumed?: () => void
}) {
  const navigate = useNavigate()
  const deleteInputId = useId()

  // Metadati modificabili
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
  const [confirmPipeline, setConfirmPipeline] = useState<'force' | 'reingest' | null>(null)

  const [withReview, setWithReview] = useState(false)
  const [openOptionsPhase, setOpenOptionsPhase] = useState<Phase | null>(null)
  const [selectedUnits, setSelectedUnits] = useState<Record<string, string[]>>({})
  const [extraPrompts, setExtraPrompts] = useState<Record<string, string>>({})
  const [forcePhase, setForcePhase] = useState<Record<string, boolean>>({})
  const [confirmValidate, setConfirmValidate] = useState<Phase | null>(null)

  const busy = editingDocument || (jobs.data ?? []).some((j) => j.type !== 'documents' && isActiveJob(j.state)) || run.isPending || validate.isPending || updateSources.isPending || sourceJob.running
  const buildWarnings = phases.data?.phases.find((p) => p.phase === 'build')?.warnings ?? []

  const start = (
    body: { type: 'run_pipeline' | 'run_phase'; phase?: Phase; units?: string[]; extra_prompt?: string; force?: boolean },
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

  const runPhase = (phase: Phase, force = false) => {
    const chosen = selectedUnits[phase] ?? []
    start(
      {
        type: 'run_phase',
        phase,
        units: (phase === 'rewrite' || phase === 'review') && chosen.length ? chosen : undefined,
        extra_prompt: phase in extraPrompts ? extraPrompts[phase] : undefined,
        force,
      },
      () => {
        setExtraPrompts((old) => {
          const { [phase]: _used, ...rest } = old
          return rest
        })
        setOpenOptionsPhase(null)
      },
    )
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

  // Riepilogo job status
  const runningJob = (jobs.data ?? []).find((j) => isActiveJob(j.state))
  const lastFinishedJob = (jobs.data ?? []).find((j) => !isActiveJob(j.state))
  const jobSummary = runningJob
    ? `In corso: ${PHASE_LABELS[runningJob.payload?.phase as string] ?? (runningJob.type === 'documents' ? 'Aggiornamento documento' : runningJob.type)}`
    : lastFinishedJob
      ? `Nessun job in corso. L'ultimo: ${PHASE_LABELS[lastFinishedJob.payload?.phase as string] ?? (lastFinishedJob.type === 'documents' ? 'Aggiornamento documento' : lastFinishedJob.type)} (${JOB_STATE_LABELS[lastFinishedJob.state] ?? lastFinishedJob.state})`
      : 'Nessun job registrato.'

  return (
    <div className="flex flex-col gap-4 text-body" data-testid="details-panel">
      <LessonUpdateBar lessonId={l.id} inPanel />
      {/* Sezione Fonti e Versioni */}
      <SourcesSection
        lessonId={l.id}
        droppedFiles={droppedFiles}
        onDroppedFilesConsumed={onDroppedFilesConsumed}
      />
      <hr className="border-border" />

      {/* Campi metadati */}
      <div className="grid grid-cols-2 gap-2.5">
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
          <Input
            id="details-teacher"
            list="details-known-teachers"
            value={docente}
            disabled={busy}
            onChange={(e) => setDocente(e.target.value)}
            onBlur={() => saveMetadata()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveMetadata()
            }}
          />
          <datalist id="details-known-teachers">{teachers.map(name => <option key={name} value={name} />)}</datalist>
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

      <div className="grid grid-cols-1 gap-1.5">
        {copyText && (
          <Button
            variant="outline"
            className="h-auto w-full min-w-0 justify-start gap-2.5 py-2"
            onClick={() => void navigator.clipboard.writeText(copyText).then(() => setCopied(true)).catch(() => undefined)}
            data-testid="copy-topics-keywords"
          >
            {copied ? <Check size={16} className="shrink-0" aria-hidden /> : <Copy size={16} className="shrink-0" aria-hidden />}
            <span className="truncate text-body font-medium">{copied ? 'Copiati' : 'Copia argomenti e keywords'}</span>
          </Button>
        )}
        <Button
          variant="outline"
          className="h-auto w-full min-w-0 justify-start gap-2.5 overflow-hidden py-2"
          onClick={() => navigate(`/lezioni/${l.id}?panel=classificatore`)}
          data-testid="open-classifier-panel"
        >
          <Tags size={16} className="shrink-0" aria-hidden />
          <span className="truncate text-body font-medium">Classificatore</span>
          <span className="ml-auto shrink-0 text-meta text-muted-foreground">
            {classifier.data ? `${classifier.data.pending} unità da rivedere` : ''}
          </span>
        </Button>
        <Button
          variant="outline"
          className="h-auto w-full min-w-0 justify-start gap-2.5 overflow-hidden py-2"
          onClick={() => navigate(`/lezioni/${l.id}?panel=note`)}
          data-testid="open-study-notes-panel"
        >
          <MessageSquare size={16} className="shrink-0" aria-hidden />
          <span className="truncate text-body font-medium">Messaggi salvati</span>
          {changedCount > 0 && (
            <span
              className="size-2 shrink-0 rounded-full bg-warning inline-block"
              title="Testo cambiato"
              data-testid="notes-changed-dot"
            />
          )}
          <span className="ml-auto shrink-0 text-meta text-muted-foreground">
            {notesCount} {notesCount === 1 ? 'voce' : 'voci'}
            {changedCount > 0 ? ` · ${changedCount} da guardare` : ''}
          </span>
        </Button>
        <Button
          variant="outline"
          className="h-auto w-full min-w-0 justify-start gap-2.5 overflow-hidden py-2"
          disabled={logCopyState.status === 'loading'}
          title={logCopyState.status === 'error' ? logCopyState.message : undefined}
          onClick={() => void handleCopyLessonLog()}
          data-testid="copy-lesson-log"
        >
          {logCopyState.status === 'loading' ? (
            <Loader2 size={16} className="shrink-0 animate-spin" aria-hidden />
          ) : logCopyState.status === 'copied' ? (
            <Check size={16} className="shrink-0" aria-hidden />
          ) : (
            <ScrollText size={16} className="shrink-0" aria-hidden />
          )}
          <span className="truncate text-body font-medium">
            {logCopyState.status === 'loading'
              ? 'Copio…'
              : logCopyState.status === 'copied'
                ? 'Copiato'
                : logCopyState.status === 'error'
                  ? 'Copia non riuscita'
                  : 'Copia log'}
          </span>
          {logCopyState.status === 'copied' && (
            <span className="ml-auto shrink-0 text-meta text-muted-foreground">
              {formatBytes(logCopyState.bytes)}
              {logCopyState.troncato ? ' · ridotto' : ''}
            </span>
          )}
        </Button>
      </div>
      {showCostDetail && <CostPanel lesson={l} />}

      <hr className="border-border" />

      {/* Fasi */}
      <div className="flex flex-col gap-2" data-testid="phase-panel">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">Fasi</h3>
          <div className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
            <IconButton label="Includi la Verifica" icon={ShieldCheck} active={withReview} aria-pressed={withReview}
              unavailable={busy ? 'Lavorazione in corso' : null} onClick={() => setWithReview(!withReview)} />
            <IconButton label="Fai le fasi mancanti" hint="Solo le fasi da fare" icon={Play}
              unavailable={busy ? 'Lavorazione in corso' : null} onClick={() => start({ type: 'run_pipeline' })} />
            <IconButton label="Riesegui tutte le fasi" hint="Anche quelle già fatte" icon={RotateCw}
              unavailable={busy ? 'Lavorazione in corso' : null} onClick={() => setConfirmPipeline('force')} />
            <IconButton label="Riesegui tutto da capo" hint="Anche trascrizione e lettura dei documenti" icon={ListRestart}
              unavailable={busy ? 'Lavorazione in corso' : !sources.data?.reingest_available ? sources.data?.reingest_reason ?? 'Fonti originali non disponibili' : null}
              onClick={() => setConfirmPipeline('reingest')} />
          </div>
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

        <ul className="flex flex-col divide-y divide-border/60">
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

            let statusLabel = p.reason || p.status.toLowerCase()
            if (p.phase === 'prepare' && p.status === 'VALID') statusLabel = 'aggiornata'
            if (p.phase === 'outline' && p.status === 'VALID') statusLabel = 'approvata'
            if (p.phase === 'rewrite' && p.status === 'VALID') statusLabel = `${sections.length} unità`
            if (p.phase === 'review') {
              if (l.pending_issues > 0) statusLabel = `${l.pending_issues} segnalazioni da decidere`
              else if (p.status === 'VALID') statusLabel = 'completata'
            }
            if (p.phase === 'build') {
              if (p.status !== 'VALID') statusLabel = 'in aggiornamento'
              else statusLabel = 'aggiornato'
            }

            return (
              <li key={phase} className="flex flex-col py-1.5" data-phase-row={phase} data-status={p.status}>
                <div className="flex items-center gap-2.5">
                  <span className={`size-2 shrink-0 rounded-full ${dotClass}`} aria-hidden />
                  <span className="w-28 shrink-0 text-body font-medium">{PHASE_LABELS[phase] ?? phase}</span>
                  <span className="min-w-0 flex-1 truncate text-meta text-muted-foreground" title={statusLabel}>
                    {statusLabel}
                  </span>
                  {(phase === 'outline' || phase === 'rewrite') && <Validation
                    title={phase === 'outline' ? 'outline' : 'draft'}
                    report={phase === 'outline' ? phases.data?.outline_validation : phases.data?.draft_validation} />}
                  {phase !== 'build' && (
                    <LinkMenuButton
                      label={`Azioni su ${PHASE_LABELS[phase] ?? phase}`}
                      icon={MoreHorizontal}
                      buttonClassName="size-7 min-w-7"
                      unavailable={busy ? 'Lavorazione in corso' : null}
                      items={[
                        { label: 'Riesegui', onSelect: () => runPhase(phase) },
                        ...(phase === 'outline' || phase === 'rewrite' || phase === 'review'
                          ? [{ label: 'Riesegui con opzioni…', onSelect: () => setOpenOptionsPhase(phase) }]
                          : []),
                        {
                          label: 'Segna come valida',
                          unavailable: VALIDATABLE_STATUSES.has(p.status) ? null : 'La fase non è parziale né da aggiornare',
                          onSelect: () => setConfirmValidate(phase),
                        },
                      ]}
                    />
                  )}
                </div>

                {p.manual_validation && (
                  <p className="mt-0.5 text-meta text-muted-foreground" data-testid={`manual-validation-${phase}`}>
                    Validata a mano {formatDateTime(p.manual_validation.at) || ''} (era{' '}
                    {p.manual_validation.previous_status}).
                  </p>
                )}

                {phase === 'build' && buildWarnings.length > 0 && (
                  <ul className="mt-1 flex flex-col gap-0.5 text-meta text-warning" data-testid="build-warnings">
                    {buildWarnings.map((w) => (
                      <li key={w.code}>⚠ {w.message}</li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>

        {/* Opzioni avanzate della fase: popup centrale, così l'elenco delle unità non esce dal pannello. */}
        {openOptionsPhase && (() => {
          const phase = openOptionsPhase
          return (
            <Modal
              open
              onClose={() => setOpenOptionsPhase(null)}
              title={`Riesegui ${PHASE_LABELS[phase].toLowerCase()}`}
              testId="phase-options-dialog"
              className="w-[min(440px,calc(100vw-32px))]"
            >
              <div className="mt-3 flex min-w-0 flex-col gap-2.5">
                {(phase === 'rewrite' || phase === 'review') && unitsFor(phase).length > 0 && (
                  <fieldset className="min-w-0 max-h-60 overflow-y-auto rounded-md border p-2 text-meta">
                    <legend className="px-1 text-muted-foreground">Unità (nessuna = tutte)</legend>
                    {unitsFor(phase).map((u) => {
                      const isChecked = (selectedUnits[phase] ?? []).includes(u.id)
                      return (
                        <label key={u.id} className="flex min-w-0 items-center gap-2 py-0.5" title={`${u.id} ${u.title}`}>
                          <input
                            type="checkbox"
                            className="shrink-0"
                            checked={isChecked}
                            onChange={(e) =>
                              setSelectedUnits((old) => {
                                const current = old[phase] ?? []
                                return {
                                  ...old,
                                  [phase]: e.target.checked
                                    ? [...current, u.id]
                                    : current.filter((id) => id !== u.id),
                                }
                              })
                            }
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {u.id} {u.title}
                          </span>
                        </label>
                      )
                    })}
                  </fieldset>
                )}

                <div className="flex flex-col gap-1">
                  <label htmlFor={`extra-${phase}`} className="text-meta text-muted-foreground">
                    Istruzioni aggiuntive
                  </label>
                  <Textarea
                    id={`extra-${phase}`}
                    rows={3}
                    className="p-2 text-meta"
                    value={extraPrompts[phase] ?? ''}
                    onChange={(e) => setExtraPrompts((old) => ({ ...old, [phase]: e.target.value }))}
                    placeholder="Facoltativo"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="flex items-center gap-1.5 text-meta text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={forcePhase[phase] ?? false}
                      onChange={(e) => setForcePhase((old) => ({ ...old, [phase]: e.target.checked }))}
                    />
                    anche se è già valida
                  </label>
                  <Button
                    size="sm"
                    variant="default"
                    onClick={() => runPhase(phase, forcePhase[phase] ?? false)}
                  >
                    <Play className="size-3" />
                    Riesegui
                    {(selectedUnits[phase] ?? []).length > 0
                      ? ` ${(selectedUnits[phase] ?? []).length} unità`
                      : ''}
                  </Button>
                </div>
              </div>
            </Modal>
          )
        })()}

        {phases.data?.validation_error && <Alert tone="danger">{phases.data.validation_error}</Alert>}
        <ConfirmDialog open={confirmPipeline !== null} title={confirmPipeline === 'reingest' ? 'Rieseguire tutto da capo?' : 'Rifare tutte le fasi?'}
          confirmLabel="Riesegui" onCancel={() => setConfirmPipeline(null)}
          confirmDisabled={busy || (confirmPipeline === 'reingest' && !sources.data?.reingest_available)}
          onConfirm={() => {
            if (busy) return
            if (confirmPipeline === 'reingest') {
              if (!sources.data?.reingest_available) return
              updateSources.mutate({ mode: 'rebuild', reingest: true, with_review: withReview }, { onSuccess: queued => sourceJob.start(queued.job_id) })
            } else start({ type: 'run_pipeline', force: true })
            setConfirmPipeline(null)
          }}>
          {confirmPipeline === 'reingest'
            ? "Si rifanno anche la trascrizione degli audio e la lettura dei documenti: richiedono tempo. Scaletta e rielaborazione si rifanno con l'IA, con il loro costo. Le note di studio sui vecchi passaggi potrebbero risultare cambiate. Le versioni precedenti restano in Versioni."
            : "Scaletta e rielaborazione si rifanno con l'IA, con il loro costo. Le versioni precedenti restano in Versioni."}
        </ConfirmDialog>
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
        <p className="text-meta text-muted-foreground">{jobSummary}</p>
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
