import { KnownBadge } from '@/components/sources/ArchiveFileBadge'
import { type PendingMark } from '@/components/sources/pageMarks'
import { EMPTY_SELECTION, clickSelection, reconcileSelection, selectAllSelection, type SelectionState } from '@/components/sources/selection'
import { ExtractOptions, NotaControl, OptionGroup, PagesOptions, ReliabilityOptions, SourceBadges, UseOptions } from '@/components/sources/SourceControls'
import { MaterialThumbnail, SourcePreview } from '@/components/sources/SourcePreview'
import { fileFacts, type SourceOptions } from '@/api/archive'
import { fileIdentity } from '@/lib/fileIdentity'
import { createPdfSession } from '@/lib/pdf'
import { defaultGuide, defaultOptions, hasPages, selectionReasons, useSourceDefaults } from '@/lib/sourceDefaults'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Archive,
  Check,
  Ban,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileAudio,
  FileText,
  Image,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'

import { api, unwrap, type Schemas, ApiError, errorMessage } from '@/api/client'
import { useComponents } from '@/api/components'
import { useLessons } from '@/api/hooks'
import { useSettings } from '@/api/settings'
import { useSubjects, useTeacherSuggestions } from '@/api/subjects'
import { calendarApi, calendarKeys, type CalendarEventView } from '@/api/calendar'
import {
  invalidateAfterJob,
  sendLesson,
  sendLessonZips,
  type NewLesson,
  type ZipImportDecision,
  type ZipImportResult,
} from '@/api/jobs'
import { jobFinished, useJobStatus } from '@/api/jobStatus'
import { JobProgress } from '@/components/JobProgress'
import { AudioOrder } from '@/components/lessons/AudioOrder'
import { ImportConflicts } from '@/components/lessons/ImportConflicts'
import { MergeAudioToggle } from '@/components/lessons/MergeAudioToggle'
import { createPdfInputs } from './pdfInputs'
import { ProgressBar } from '@/components/jobs/JobParts'
import { Alert } from '@/components/ui/alert'
import { Tooltip } from '@/components/ui/tooltip'
import { SetupIncompleteNotice } from '@/components/settings/SetupIncompleteNotice'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Modal } from '@/components/ui/modal'
import { AUDIO_EXTENSIONS, MATERIAL_EXTENSIONS, formatBytes } from '@/lib/jobs'
import { cancelUpload, enqueueUpload, isUploadActive, useUpload, type UploadSend } from '@/lib/uploadQueue'
import { usePptxConverterGuard } from '@/components/shell/PptxConverterWarning'
import { cn } from '@/lib/utils'

const DROP_LABEL = "Trascina l'audio o il pacchetto della lezione, o fai clic"
const DROP_TEXT = "Trascina qui l'audio della lezione, slide, PDF o foto, oppure un pacchetto .zip. Clic per scegliere."

// MATERIAL_EXTENSIONS arriva da @/lib/jobs (stesso insieme di rt/core/materials.py).

function isAudioFile(file: File): boolean {
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : ''
  // Solo l'estensione: un .opus o un .webm con tipo audio/* il server lo rifiuterebbe a upload finito.
  return AUDIO_EXTENSIONS.includes(ext)
}

function isMaterialFile(file: File): boolean {
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : ''
  return MATERIAL_EXTENSIONS.includes(ext)
}

const minutesOf = (time: string) => {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + (m || 0)
}

/**
 * Ora proposta all'apertura: oggi quella in corso o, se nessuna, l'ultima appena finita;
 * negli altri giorni (o prima delle lezioni) la prima non ancora registrata.
 */
function pickSlot(hours: CalendarEventView[], date: string, now = new Date()) {
  const free = hours.filter((h) => !h.is_recorded && h.status !== 'annullata')
  if (free.length === 0) return null
  if (date === today()) {
    const current = now.getHours() * 60 + now.getMinutes()
    const running = free.find(
      (h) => minutesOf(h.start_time) <= current && current < minutesOf(h.end_time),
    )
    if (running) return running
    const ended = free.filter((h) => minutesOf(h.end_time) <= current)
    if (ended.length > 0) {
      return ended.reduce((a, b) => (minutesOf(b.end_time) > minutesOf(a.end_time) ? b : a))
    }
  }
  return free[0]
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0))

  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1]
      } else {
        dp[i][j] = 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1])
      }
    }
  }

  return dp[m][n]
}

/** Fino a 3 scelte rapide che contengono il testo scritto (nessuna se coincide già). */
function quickPicks(options: readonly string[], typed: string): string[] {
  const text = typed.trim().toLocaleLowerCase('it')
  if (options.some((o) => o.toLocaleLowerCase('it') === text && text)) return []
  return options.filter((o) => !text || o.toLocaleLowerCase('it').includes(text)).slice(0, 3)
}

function findSimilarSubject(input: string, subjectsList: string[]): string | null {
  const normInput = input.toLowerCase().replace(/\s+/g, '')
  const lowerInput = input.toLowerCase()

  // 1. Uguale senza spazi e maiuscole
  for (const s of subjectsList) {
    if (s.toLowerCase().replace(/\s+/g, '') === normInput) {
      return s
    }
  }

  // 2. Distanza di Levenshtein <= 2
  let best: string | null = null
  let minDistance = Infinity

  for (const s of subjectsList) {
    const dist = Math.min(
      levenshteinDistance(input, s),
      levenshteinDistance(lowerInput, s.toLowerCase()),
    )
    if (dist <= 2 && dist < minDistance) {
      minDistance = dist
      best = s
    }
  }

  return best
}

function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatDayLabel(dateStr: string): string {
  const parts = dateStr.split('-').map(Number)
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr
  const d = new Date(parts[0], parts[1] - 1, parts[2])
  const isToday = dateStr === today()
  const days = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato']
  const months = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic']
  const dayName = days[d.getDay()]
  const dayNum = d.getDate()
  const monthName = months[d.getMonth()]
  return `${isToday ? 'Oggi, ' : ''}${dayName} ${dayNum} ${monthName}`
}

const isZip = (file: File) => file.name.toLowerCase().endsWith('.zip') || file.name.toLowerCase().endsWith('.rt')

/** Il server rifiuta due file con lo stesso nome (anche solo per maiuscole), e lo scopre solo
 * a upload finito: un file già scelto, o ripetuto nella stessa scelta, si tiene una volta sola. */
function withoutRepeated(chosen: File[], current: File[]) {
  const names = new Set(current.map((file) => file.name.toLowerCase()))
  const fresh: File[] = []
  const repeated: string[] = []
  for (const file of chosen) {
    const name = file.name.toLowerCase()
    if (names.has(name)) repeated.push(file.name)
    else {
      names.add(name)
      fresh.push(file)
    }
  }
  return { fresh, repeated }
}

const repeatedNotice = (repeated: string[]) =>
  repeated.length === 0 ? null
    : repeated.length === 1 ? `${repeated[0]} è già nell'elenco: l'ho aggiunto una volta sola.`
      : `${repeated.join(', ')} sono già nell'elenco: li ho aggiunti una volta sola.`

function formatReadableDate(dateStr: string): string {
  if (!dateStr) return ''
  const months = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']
  const parts = dateStr.split('T')[0].split('-')
  if (parts.length === 3) {
    const year = Number(parts[0])
    const month = Number(parts[1])
    const day = Number(parts[2])
    if (month >= 1 && month <= 12 && !Number.isNaN(day) && !Number.isNaN(year)) {
      return `${day} ${months[month - 1]} ${year}`
    }
  }
  return dateStr
}

function sharedValue<T>(values: T[]): T | 'misto' {
  const first = values[0]
  return values.every((v) => v === first) ? first : 'misto'
}

// Campi «morbidi» (4.3.15): fondo pieno, etichetta dentro, bordo d'accento solo col focus.
const softField =
  'flex h-14 min-w-0 cursor-text flex-col justify-center gap-0.5 rounded-lg border-[1.5px] border-transparent bg-muted px-3.5 transition-[background-color,border-color,box-shadow] focus-within:border-link focus-within:bg-card focus-within:shadow-[0_0_0_4px_var(--primary)] motion-reduce:transition-none'
const softFieldDanger = 'border-danger focus-within:border-danger'
const softLabel = 'text-[11px] leading-none text-muted-foreground'
const softInput =
  'w-full min-w-0 border-0 bg-transparent p-0 text-body text-foreground outline-none placeholder:text-muted-foreground/70 disabled:opacity-50'
const dateTimeField =
  'inline-flex h-(--control-size) max-w-full cursor-text items-center gap-2 rounded-lg border-[1.5px] border-transparent bg-muted px-3.5 transition-[background-color,border-color,box-shadow] focus-within:border-link focus-within:bg-card focus-within:shadow-[0_0_0_4px_var(--primary)] motion-reduce:transition-none'
const dateTimeInput = 'min-w-0 border-0 bg-transparent p-0 text-body tabular-nums text-foreground outline-none disabled:opacity-50'
const quickChip =
  'inline-flex h-(--control-size) max-w-full cursor-pointer items-center truncate rounded-full bg-muted px-2.5 text-meta text-foreground transition-colors hover:bg-primary hover:text-primary-foreground disabled:opacity-50'

/**
 * Popup Nuova lezione (4.2.5 con wireframe RT-import.html):
 * - Riquadro unico che accetta audio e materiali (e zip) separandoli automaticamente.
 * - Righe audio numerate riordinabili con maniglia e tastiera (AudioOrder).
 * - Miniature dei materiali: un clic apre sotto il riquadro modalità, uso e pagine del file.
 *   Senza audio c'è sempre una guida (il primo documento con testo, o quello scelto).
 * - Ore del giorno dal calendario (GET /calendar/day) come scelte rapide; matita per i campi a mano.
 * - Menu materie da GET /subjects.
 */
export type NewLessonDialogProps = {
  open: boolean
  onClose: () => void
  initialDate?: string
  initialSlotKey?: string
  initialFiles?: File[]
  initialJob?: Schemas['Job']
}

export function NewLessonDialog({
  open,
  onClose,
  initialDate,
  initialSlotKey,
  initialFiles,
  initialJob,
}: NewLessonDialogProps) {
  const original = initialJob?.payload as { options?: Record<string, string | boolean>; audio?: string[]; inputs?: string[]; materiali?: string[]; text?: string; appunti?: string; run?: boolean } | undefined
  const options = original?.options
  const navigate = useNavigate()
  const client = useQueryClient()
  const lessons = useLessons()
  // Il caricamento sta nella coda (lib/uploadQueue): chiudendo la finestra continua.
  const [uploadId, setUploadId] = useState<string | null>(null)
  const upload = useUpload(uploadId)
  const [recreating, setRecreating] = useState(false)
  const [uploadError, setUploadError] = useState<unknown>(null)
  const { guardPptxFiles, warningDialog: pptxWarningDialog } = usePptxConverterGuard()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const input = useRef<HTMLInputElement>(null)
  const materialsInput = useRef<HTMLInputElement>(null)
  const listId = useId()

  const [audioFiles, setAudioFiles] = useState<File[]>([])
  const [materialOptions, setMaterialOptions] = useState<Record<string, SourceOptions>>({})
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION)
  const [pendingMarks, setPendingMarks] = useState<Record<string, PendingMark | null>>({})
  const [materialFiles, setMaterialFiles] = useState<File[]>([])
  const [zipFiles, setZipFiles] = useState<File[]>([])
  const [selectedPrimaryMaterialName, setPrimaryMaterialName] = useState<string | null>(null)
  const [sourceDefaults] = useSourceDefaults()
  const [pdfInputs] = useState(createPdfInputs)
  const pdfSession = useMemo(() => (open ? createPdfSession(undefined, pdfInputs.read) : null), [open, pdfInputs])
  useEffect(() => {
    if (!pdfSession) return
    return () => pdfSession.destroyAll()
  }, [pdfSession])
  const prevMaterialFilesRef = useRef<File[]>([])
  useEffect(() => {
    const previous = prevMaterialFilesRef.current
    prevMaterialFilesRef.current = materialFiles
    const currentSet = new Set(materialFiles)
    for (const file of previous) {
      if (!currentSet.has(file)) {
        pdfSession?.releaseFile(file)
        pdfInputs.release(file)
      }
    }
  }, [materialFiles, pdfSession, pdfInputs])

  const facts = useQueries({
    queries: materialFiles.map((file) => ({
      queryKey: ['file-facts', fileIdentity(file)],
      queryFn: () => fileFacts(file, pdfInputs.digest(file)),
      staleTime: Infinity,
      retry: false,
    })),
  })
  const hasAudio = audioFiles.length > 0
  // Scelte dell'utente o, finché non tocca nulla, i default dal tipo di file (e dall'archivio).
  const chosenOptions = (file: File, i: number): SourceOptions => {
    const known = facts[i]?.data
    return materialOptions[file.name] ?? {
      ...defaultOptions(file.name, sourceDefaults, known?.estrai),
      pagine: known?.entry?.da_continuare?.replace('–', '-') ?? null,
    }
  }
  const withText = (file: File, i: number) => chosenOptions(file, i).estrai !== 'solo_immagini'
  // Senza registrazione c'è sempre una guida: quella scelta o la gerarchia di default (testi > PDF/PPTX > immagini).
  const primaryMaterialName = hasAudio
    ? null
    : (materialFiles.find((file, i) => file.name === selectedPrimaryMaterialName && withText(file, i))?.name
      ?? defaultGuide(
        materialFiles.map((file, i) => ({
          name: file.name,
          size: file.size,
          estrai: chosenOptions(file, i).estrai,
          pagine_totali: facts[i]?.data?.pagine_totali ?? null,
        })),
      )
      ?? materialFiles[0]?.name
      ?? null)
  const optionsOf = (file: File, i: number): SourceOptions => {
    const chosen = chosenOptions(file, i)
    const uso = chosen.estrai === 'solo_immagini' ? 'contesto'
      : file.name === primaryMaterialName ? 'guida' : chosen.uso === 'guida' ? 'contesto' : chosen.uso
    return { ...chosen, uso }
  }
  const updateMaterials = (items: Array<{ file: File; index: number }>, patch: SourceOptions) => {
    if (patch.uso === 'guida' && items.length === 1) {
      setPrimaryMaterialName(items[0].file.name)
    }
    setMaterialOptions((previous) => {
      const next = { ...previous }
      for (const { file, index } of items) {
        const current = optionsOf(file, index)
        if (patch.uso !== undefined && current.estrai === 'solo_immagini' && patch.estrai === undefined) {
          continue
        }
        next[file.name] = { ...current, ...patch }
      }
      return next
    })
  }
  const updateMaterial = (file: File, i: number, patch: SourceOptions) => {
    updateMaterials([{ file, index: i }], patch)
  }
  const [manualMode, setManualMode] = useState(!!initialJob)
  const [selectedKey, setSelectedKey] = useState<string | null>(initialSlotKey ?? null)

  const [dragging, setDragging] = useState(false)
  const [materia, setMateria] = useState(String(options?.materia ?? ''))
  const [conflict, setConflict] = useState<{ lesson_id?: number; titolo: string } | null>(() => (initialJob?.result as { details?: { lesson_id?: number; titolo: string } })?.details ?? null)
  const [audioDuplicate, setAudioDuplicate] = useState<{ lesson_id?: number; titolo: string; data: string } | null>(null)
  const [subjectConfirm, setSubjectConfirm] = useState<{ name: string; similar: string | null } | null>(null)
  const clearConflict = () => {
    setConflict(null)
    setAudioDuplicate(null)
    setSubjectConfirm(null)
    setUploadError(null)
    setNotice(null)
  }
  const [docente, setDocente] = useState(String(options?.docente ?? ''))
  const [date, setDate] = useState(() => initialDate ?? String(options?.date ?? today()))
  const [time, setTime] = useState(String(options?.ora ?? ''))
  const [commentoIa, setCommentoIa] = useState(String(options?.commento_ia ?? ''))
  const [soloChosen, setSolo] = useState(!!initialJob && (initialJob.type === 'ingest_audio' || original?.run === false))
  // Senza registrazione non c'è niente da trascrivere: l'opzione si spegne da sola.
  const solo = soloChosen && (audioFiles.length > 0 || !!initialJob)
  const [review, setReview] = useState(!!options?.with_review)
  // null = l'utente non ha toccato l'interruttore: vale la modalità «automatica» delle impostazioni.
  const [enrichmentChoice, setEnrichment] = useState<boolean | null>(options?.with_enrichment === undefined ? null : !!options.with_enrichment)
  const [unisciAudio, setUnisciAudio] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [zipJob, setZipJob] = useState<string | null>(null)
  // Gli ZIP dell'ultimo invio: per una lezione già presente si rimandano con la scelta.
  const [sentZips, setSentZips] = useState<File[]>([])
  const openedJob = useRef<string | null>(null)
  const job = useJobStatus(zipJob)
  const result = job.data?.state === 'succeeded' ? (job.data.result as ZipImportResult | null) : null

  const kind = zipJob
    ? 'zip'
    : zipFiles.length > 0
      ? 'zip'
      : audioFiles.length > 0 || materialFiles.length > 0
        ? 'audio'
        : null

  const zipFinished = !!zipJob && jobFinished(job.data)
  const busy =
    recreating || (!!upload && isUploadActive(upload)) || (!!zipJob && !job.isError && !jobFinished(job.data))

  const subjectsQuery = useSubjects()
  const settingsQuery = useSettings()
  const enrichment = enrichmentChoice ?? settingsQuery.data?.preferences?.modalita_arricchimento === 'automatica'
  const componentsQuery = useComponents({ enabled: open && hasAudio })
  const effectiveEngine = settingsQuery.data?.transcription?.effective_engine ?? 'parakeet'
  const requiredCompId = effectiveEngine === 'macparakeet' ? 'macparakeet' : effectiveEngine === 'parakeet' ? 'transcription' : null
  const transcriptionComp = requiredCompId && Array.isArray(componentsQuery.data)
    ? componentsQuery.data.find((c) => c.id === requiredCompId)
    : undefined
  const needsTranscriptionComp =
    hasAudio &&
    !!requiredCompId &&
    !!transcriptionComp &&
    transcriptionComp.available &&
    transcriptionComp.state !== 'ready'
  const compNoun = 'Il motore di trascrizione di RT'
  const approxLabel = effectiveEngine === 'macparakeet' ? '~500 MB' : '~900 MB'
  const transcriptionNotice = !needsTranscriptionComp || !transcriptionComp
    ? null
    : transcriptionComp.state === 'downloading'
      ? (() => {
          const parts: string[] = []
          if (transcriptionComp.percent != null) parts.push(`${transcriptionComp.percent}%`)
          if (transcriptionComp.eta_label) parts.push(transcriptionComp.eta_label)
          const detail = parts.length > 0 ? ` (${parts.join(', ')})` : ''
          return `${compNoun} si sta scaricando${detail} e sarà pronto a breve: la lezione partirà appena è pronto. Vedi l’avanzamento in Impostazioni › Lavorazione delle lezioni › Componenti.`
        })()
      : transcriptionComp.state === 'error'
        ? `${compNoun} non è ancora pronto: il download riprenderà all’avvio della lezione.`
        : `${compNoun} non è ancora pronto (${approxLabel}): si scaricherà all’avvio della lezione.`
  const subjects = Array.isArray(subjectsQuery.data)
    ? subjectsQuery.data.map((s) => s.nome)
    : [...new Set((lessons.data ?? []).filter((l) => !l.is_sample).map((l) => l.materia).filter(Boolean))].sort()
  const teachers = useTeacherSuggestions(materia)
  const subjectChips = quickPicks(subjects, materia)
  const teacherChips = materia.trim() ? quickPicks(teachers, docente) : []

  const calendarDayQuery = useQuery({
    queryKey: calendarKeys.day(date),
    queryFn: () => calendarApi.getDay(date),
    enabled: open && !!date,
  })
  const hours = useMemo(
    () => (Array.isArray(calendarDayQuery.data?.hours) ? calendarDayQuery.data.hours : []),
    [calendarDayQuery.data],
  )

  // La scelta si confronta per chiave (tpl_N/ovr_N): dopo un nuovo fetch gli oggetti cambiano.
  const selectedSlot = hours.find((h) => h.key === selectedKey && !h.is_recorded && h.status !== 'annullata') ?? null
  // Tutte registrate: niente da scegliere, restano i campi a mano.
  const allRecorded = hours.length > 0 && hours.every((h) => h.is_recorded)

  // Selezione automatica dello slot al cambio data o al caricamento ore
  useEffect(() => {
    if (manualMode || hours.length === 0) return
    if (selectedKey) {
      const match = hours.find((h) => h.key === selectedKey && !h.is_recorded && h.status !== 'annullata')
      if (match && !materia) {
        // oxlint-disable-next-line react/set-state-in-effect
        setMateria(match.materia)
        setDocente(match.docente ?? '')
        setTime(match.start_time)
      }
      return
    }
    const pick = pickSlot(hours, date)
    if (!pick) return
    // oxlint-disable-next-line react/set-state-in-effect
    setSelectedKey(pick.key)
    setMateria(pick.materia)
    setDocente(pick.docente ?? '')
    setTime(pick.start_time)
  }, [hours, manualMode, selectedKey, date, materia])

  const choose = useCallback(
    (chosen: File[]) => {
      if (busy || chosen.length === 0) return
      const empty = chosen.find((f) => f.size === 0)
      if (empty) {
        setProblem(`File vuoto: ${empty.name}.`)
        return
      }
      const zipsFound = chosen.filter(isZip)
      if (zipsFound.length > 0) {
        if (zipsFound.length !== chosen.length) {
          setProblem('Scegli o solo file audio/materiali o solo pacchetti .rt/.zip.')
          return
        }
        // I pacchetti si aggiungono a quelli già scelti (anche aperti dal Finder con la finestra aperta).
        setZipFiles((prev) => [...prev, ...zipsFound.filter((z) => !prev.some((p) => p.name === z.name && p.size === z.size))])
        setNotice(null)
        setAudioFiles([])
        setMaterialFiles([])
        setMaterialOptions({})
        setPendingMarks({})
        setPrimaryMaterialName(null)
        setSelection(EMPTY_SELECTION)
        setProblem(null)
        setZipJob(null)
        setUploadError(null)
        return
      }

      const unsupported = chosen.find((f) => !isAudioFile(f) && !isMaterialFile(f) && !isZip(f))
      if (unsupported) {
        setProblem(
          `Formato non supportato: ${unsupported.name}. Usa ${AUDIO_EXTENSIONS.join(', ')} o ${MATERIAL_EXTENSIONS.join(', ')}.`,
        )
        return
      }

      const { fresh, repeated } = withoutRepeated(chosen, [...audioFiles, ...materialFiles])
      const auds = fresh.filter(isAudioFile)
      const mats = fresh.filter(isMaterialFile)

      // Ordinamento di partenza: data di modifica del file, poi per nome
      const sortedAuds = [...auds].sort(
        (a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name),
      )

      const apply = () => {
        mats.forEach(pdfInputs.register)
        setZipFiles([])
        setAudioFiles((prev) => [...prev, ...sortedAuds])
        setMaterialFiles((prev) => [...prev, ...mats])
        setProblem(null)
        setNotice(repeatedNotice(repeated))
        setZipJob(null)
        setUploadError(null)
      }
      guardPptxFiles(mats, apply)
    },
    [busy, audioFiles, materialFiles, guardPptxFiles, pdfInputs],
  )

  // Ogni nuovo gruppo di file (anche aperto dal Finder con la finestra già aperta) si carica una volta.
  const initialFilesHandled = useRef<File[] | null>(null)
  useEffect(() => {
    if (initialFiles && initialFiles.length > 0 && initialFilesHandled.current !== initialFiles) {
      initialFilesHandled.current = initialFiles
      choose(initialFiles)
    }
  }, [initialFiles, choose])

  const chooseAdditionalMaterials = (chosen: File[]) => {
    if (busy || chosen.length === 0) return
    const empty = chosen.find((f) => f.size === 0)
    if (empty) {
      setProblem(`File vuoto: ${empty.name}.`)
      return
    }
    const { fresh, repeated } = withoutRepeated(chosen.filter(isMaterialFile), [...audioFiles, ...materialFiles])
    guardPptxFiles(fresh, () => {
      fresh.forEach(pdfInputs.register)
      setMaterialFiles((prev) => [...prev, ...fresh])
      setNotice(repeatedNotice(repeated))
    })
  }

  // Togliendo la guida passa al primo documento con testo rimasto (primaryMaterialName).
  const removeMaterials = (filesToRemove: File[]) => {
    clearConflict()
    const names = new Set(filesToRemove.map((f) => f.name))
    const remaining = materialFiles.filter((f) => !names.has(f.name))
    setMaterialFiles(remaining)
    setPrimaryMaterialName((name) => name && names.has(name) ? null : name)
    setMaterialOptions((prev) => {
      const next = { ...prev }
      for (const name of names) delete next[name]
      return next
    })
    setPendingMarks((prev) => {
      const next = { ...prev }
      for (const name of names) delete next[name]
      return next
    })
    setSelection((prev) => reconcileSelection(prev, remaining.map((f) => f.name)))
  }

  const clear = () => {
    setNotice(null)
    setAudioFiles([])
    setMaterialFiles([])
    setZipFiles([])
    setPrimaryMaterialName(null)
    setMaterialOptions({})
    setSelection(EMPTY_SELECTION)
    setPendingMarks({})
    setUnisciAudio(true)
    setProblem(null)
    setZipJob(null)
  }

  const changeDay = (delta: number) => {
    const parts = date.split('-').map(Number)
    const d = new Date(parts[0], parts[1] - 1, parts[2] + delta)
    const newDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    setDate(newDate)
    clearConflict()
    setSelectedKey(null)
  }

  const handleSelectSlot = (h: CalendarEventView) => {
    if (h.is_recorded || h.status === 'annullata') return
    clearConflict()
    setSelectedKey(h.key)
    setMateria(h.materia)
    setDocente(h.docente ?? '')
    setTime(h.start_time)
  }

  const finished = useCallback(() => {
    invalidateAfterJob(client)
  }, [client])

  const imported =
    result?.results.filter((item) => item.status === 'imported' && item.lesson_id != null) ?? []
  const conflicts = result?.results.filter((item) => item.status === 'conflict') ?? []
  const alreadyPresent =
    (result?.results.filter((item) => item.code === 'duplicate_lesson').length ?? 0) + conflicts.length
  const rejected =
    result?.results.filter(
      (item) => item.status === 'rejected' && item.code !== 'duplicate_lesson',
    ).length ?? 0
  const only =
    result && imported.length === 1 && result.rejected === 0 && conflicts.length === 0 ? imported[0].lesson_id : null

  useEffect(() => {
    if (only == null || !zipJob || openedJob.current === zipJob) return
    openedJob.current = zipJob
    onClose()
    navigate(`/lezioni/${only}`)
  }, [only, zipJob, onClose, navigate])

  function submit(event: FormEvent) {
    event.preventDefault()
    doSubmit(false)
  }

  function doSubmit(consentiDuplicato = false, overrideMateria?: string, skipSubjectConfirm = false) {
    if (busy || zipJob) return

    if (kind === 'zip') {
      sendZips(zipFiles)
      return
    }

    if (initialJob) {
      setUploadError(null)
      setRecreating(true)
      void unwrap(api.POST('/api/v1/jobs/{job_id}/recreate-lesson', { params: { path: { job_id: initialJob.id } }, body: { date, materia: (overrideMateria ?? materia).trim(), docente, ora: time } })).then(accepted => {
        invalidateAfterJob(client)
        onClose()
        navigate(`/lezioni/nuova/${accepted.job_id}`)
      }).catch(showError).finally(() => setRecreating(false))
      return
    }
    if (problem) return

    if (audioFiles.length === 0 && materialFiles.length === 0) {
      setProblem('Scegli almeno un file audio o un materiale.')
      return
    }

    const currentMateria = (overrideMateria ?? materia).trim()
    if (!currentMateria) {
      setProblem('Indica la materia.')
      return
    }

    const isFromSlot = !manualMode && selectedSlot && selectedSlot.materia === currentMateria
    if (!skipSubjectConfirm && !isFromSlot && Array.isArray(subjectsQuery.data) && subjectsQuery.data.length > 0) {
      const subjectsList = subjectsQuery.data.map((s) => s.nome)
      if (!subjectsList.includes(currentMateria)) {
        const similar = findSimilarSubject(currentMateria, subjectsList)
        setSubjectConfirm({
          name: currentMateria,
          similar,
        })
        return
      }
    }

    setProblem(null)

    const chosenSlot = manualMode ? null : selectedSlot

    const input: NewLesson = {
      files: audioFiles,
      materiali: materialFiles.length > 0 ? materialFiles : undefined,
      opzioni: Object.fromEntries(materialFiles.map((file, i) => {
        const { pagine, nota, ...chosen } = optionsOf(file, i)
        const trimmedNota = nota?.trim()
        const withPages = hasPages(file.name) && pagine ? { ...chosen, pagine } : chosen
        return [file.name, trimmedNota ? { ...withPages, nota: trimmedNota } : withPages]
      })),
      principale: primaryMaterialName ?? undefined,
      unisci: audioFiles.length > 1 ? unisciAudio : undefined,
      calendar_entry_id: chosenSlot?.key,
      calendar_date: chosenSlot ? date : undefined,
      date,
      materia: currentMateria,
      docente: docente.trim(),
      ora: time,
      commento_ia: commentoIa.trim() || undefined,
      run: !solo,
      mock: false,
      auto_accept: false,
      with_review: !solo && review,
      with_enrichment: !solo && enrichment,
      consenti_duplicato: consentiDuplicato || undefined,
    }
    startUpload(
      `${currentMateria} · ${date}`,
      [...audioFiles, ...materialFiles],
      (onProgress, signal) => sendLesson(input, onProgress, signal),
      (accepted) => {
        onClose()
        navigate(`/lezioni/nuova/${accepted.job_id}`)
      },
    )
  }

  /** Invia gli ZIP; con decisions sono le scelte per le lezioni già presenti del primo invio. */
  function sendZips(files: File[], decisions?: ZipImportDecision[]) {
    startUpload(
      files.length === 1 ? files[0].name : `${files.length} pacchetti .zip`,
      files,
      (onProgress, signal) => sendLessonZips(files, onProgress, signal, decisions),
      (accepted) => {
        setSentZips(files)
        setZipJob(accepted.job_id)
        setZipFiles([])
      },
    )
  }

  function showError(reason: unknown) {
    setUploadError(reason)
    if (reason instanceof ApiError && reason.code === 'lesson_exists') {
      setConflict(reason.details as { lesson_id?: number; titolo: string })
      setManualMode(true)
    } else if (reason instanceof ApiError && reason.code === 'audio_duplicate') {
      setAudioDuplicate(reason.details as { lesson_id?: number; titolo: string; data: string })
    }
  }

  /** Accoda l'invio. A finestra ancora aperta si prosegue come prima (pagina del job, esito
   * dello zip); a finestra chiusa il job compare in Job e gli errori restano nella sua riga. */
  function startUpload(
    label: string,
    files: File[],
    send: UploadSend<{ job_id: string }>,
    accepted: (value: { job_id: string }) => void,
  ) {
    setUploadError(null)
    const { id, done } = enqueueUpload(label, files, send)
    setUploadId(id)
    done.then(
      (value) => {
        invalidateAfterJob(client)
        if (!mounted.current) return
        setUploadId(null)
        accepted(value)
      },
      (reason: unknown) => {
        if (!mounted.current) return
        setUploadId(null)
        if (reason instanceof DOMException && reason.name === 'AbortError') return
        // L'errore si legge qui: la riga fallita non serve anche in Job.
        cancelUpload(id)
        showError(reason)
      },
    )
  }

  const percent = upload?.total ? Math.round((upload.loaded / upload.total) * 100) : null
  const error = uploadError
  const errorText =
    error instanceof ApiError && error.code === 'payload_too_large'
      ? `${error.message} Dividi l'audio in più file più piccoli.`
      : error instanceof ApiError && (error.code === 'lesson_exists' || error.code === 'audio_duplicate')
        ? null
        : error
          ? errorMessage(error)
          : null

  const totalAudioBytes = audioFiles.reduce((sum, f) => sum + f.size, 0)
  const totalZipBytes = zipFiles.reduce((sum, f) => sum + f.size, 0)

  // Composizione della frase dinamica
  const steps: string[] = [
    audioFiles.length === 0 && materialFiles.length > 0
      ? 'lettura dei materiali'
      : 'trascrizione',
    'scaletta',
    materialFiles.length > 0 ? 'rielaborazione con i materiali' : 'rielaborazione',
  ]
  if (!solo && review) steps.push('verifica')
  if (!solo && enrichment) steps.push('arricchimento')
  if (!solo && materialFiles.some((file, i) => optionsOf(file, i).estrai !== 'testo')) {
    steps.push('immagini nelle unità')
  }
  const stepsList =
    steps.length > 1 ? `${steps.slice(0, -1).join(', ')} e ${steps[steps.length - 1]}` : steps[0]
  let sentence = solo ? "Dopo l'importazione: solo trascrizione" : `Dopo l'importazione: ${stepsList}`
  if (!manualMode && selectedSlot) {
    sentence += ` · collegata a ${selectedSlot.materia} delle ${selectedSlot.start_time}`
  }

  const anyFiles = !!initialJob || audioFiles.length > 0 || materialFiles.length > 0 || zipFiles.length > 0
  const showSlots = hours.length > 0 && !manualMode && kind !== 'zip'

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="Nuova lezione"
        testId="new-lesson"
        dismissable={false}
        className="w-[min(760px,calc(100vw-32px))]"
      >
      <form onSubmit={submit} aria-label="Nuova lezione" noValidate>
        <SetupIncompleteNotice
          className="my-4"
          text="Mancano ancora la chiave e i modelli: RT può caricare e trascrivere la lezione, ma si ferma prima della scaletta."
        />
        {/* Input file principale (audio, zip, o materiali) */}
        <input
          ref={input}
          type="file"
          multiple
          hidden
          // Solo estensioni, niente 'audio/*': nell'app desktop (pywebview su macOS) il Finder
          // filtra solo sui tipi MIME e ignora le estensioni, quindi con 'audio/*' PDF e zip erano grigi.
          accept={['.zip', '.rt', ...MATERIAL_EXTENSIONS, ...AUDIO_EXTENSIONS].join(',')}
          aria-label="Audio o pacchetto della lezione"
          onChange={(event) => {
            choose(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />

        {/* Input file dedicato per aggiungere materiali secondari */}
        <input
          ref={materialsInput}
          type="file"
          multiple
          hidden
          accept={MATERIAL_EXTENSIONS.join(',')}
          aria-label="Altri documenti"
          onChange={(event) => {
            chooseAdditionalMaterials(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />

        {/* 1. Riquadro drop iniziale (nessun file) */}
        {!anyFiles ? (
          <div
            role="button"
            tabIndex={0}
            aria-label={DROP_LABEL}
            data-testid="drop-zone"
            onClick={() => input.current?.click()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                input.current?.click()
              }
            }}
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              choose(Array.from(event.dataTransfer.files))
            }}
            className={cn(
              'my-4 flex min-h-[110px] cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-4 text-center text-muted-foreground',
              'hover:border-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              dragging && 'border-foreground bg-muted',
            )}
          >
            <Upload className="size-[18px]" aria-hidden />
            <span className="text-meta">{DROP_TEXT}</span>
          </div>
        ) : initialJob ? (
          <ul className="my-3 text-meta [overflow-wrap:anywhere]" aria-label="Fonti già caricate">
            {[...(original?.audio ?? original?.inputs ?? []), ...(original?.materiali ?? [])].map(path => (
              <li key={path}>{path.split(/[\\/]/).pop()}</li>
            ))}
            {(original?.text || original?.appunti) && <li>Appunti</li>}
          </ul>
        ) : kind === 'zip' ? (
          /* 2. Pacchetto zip selezionato */
          <div
            className="my-4 flex min-h-[110px] items-center justify-center gap-2.5 rounded-lg border border-dashed px-4 py-3 text-foreground"
            data-testid="chosen-files"
            data-kind="zip"
          >
            <Archive className="size-[18px] shrink-0" aria-hidden />
            <span className="min-w-0 text-meta [overflow-wrap:anywhere]">
              {zipFiles.length === 1
                ? zipFiles[0].name
                : `${zipFiles.length} file · ${formatBytes(totalZipBytes)}`}
            </span>
            <IconButton label="Rimuovi" icon={X} disabled={busy} onClick={clear} />
          </div>
        ) : (
          /* 3. Audio e/o Materiali selezionati */
          <div
            className="my-4 flex flex-col gap-3 rounded-lg border border-dashed p-3 text-foreground"
            data-testid="chosen-files"
            data-kind="audio"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              choose(Array.from(event.dataTransfer.files))
            }}
          >
            {/* Sezione Audio */}
            {audioFiles.length > 1 ? (
              <div>
                <AudioOrder files={audioFiles} disabled={busy} onChange={(files) => { clearConflict(); setAudioFiles(files) }} />
                <div className="-mt-2 mb-1 flex items-center justify-between gap-2 text-meta text-muted-foreground">
                  <span className="flex items-center gap-1.5 min-w-0 truncate">
                    <FileAudio className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">
                      {audioFiles.length} parti · {formatBytes(totalAudioBytes)} ·{' '}
                      {unisciAudio
                        ? "diventano un'unica registrazione, in quest'ordine"
                        : `restano ${audioFiles.length} fonti separate`}
                    </span>
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <MergeAudioToggle merged={unisciAudio} disabled={busy} onChange={(m) => { clearConflict(); setUnisciAudio(m) }} />
                    <IconButton
                      label="Rimuovi tutti gli audio"
                      icon={X}
                      disabled={busy}
                      onClick={() => { clearConflict(); setAudioFiles([]) }}
                    />
                  </div>
                </div>
              </div>
            ) : audioFiles.length === 1 ? (
              <div className="flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-meta">
                <div className="flex items-center gap-2 min-w-0">
                  <FileAudio className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate font-medium">{audioFiles[0].name}</span>
                  <span className="text-muted-foreground">{formatBytes(audioFiles[0].size)}</span>
                </div>
                <IconButton
                  label="Rimuovi audio"
                  icon={X}
                  disabled={busy}
                  onClick={() => { clearConflict(); setAudioFiles([]) }}
                />
              </div>
            ) : null}

            {/* Sezione Materiali */}
            {materialFiles.length > 0 ? (() => {
              const materialNames = materialFiles.map((f) => f.name)
              const activeSelection = reconcileSelection(selection, materialNames)
              const selectedSet = new Set(activeSelection.selected)
              const selectedItems = materialFiles
                .map((file, index) => ({
                  file,
                  index,
                  options: optionsOf(file, index),
                  facts: facts[index],
                }))
                .filter((item) => selectedSet.has(item.file.name))
              const focusItem = activeSelection.focus
                ? selectedItems.find((item) => item.file.name === activeSelection.focus) ?? selectedItems[0] ?? null
                : null
              const reasons = selectedItems.length > 0
                ? selectionReasons(
                    selectedItems.map((item) => ({ name: item.file.name, options: item.options })),
                    { hasAudio, primaryMaterialName },
                  )
                : null
              const estraiShared = selectedItems.length > 0
                ? sharedValue(selectedItems.map((item) => item.options.estrai ?? 'immagini'))
                : null
              const usoShared = selectedItems.length > 0
                ? sharedValue(selectedItems.map((item) => item.options.uso ?? 'contesto'))
                : null
              const reliabilityShared = selectedItems.length > 0
                ? sharedValue(selectedItems.map((item) => item.options.affidabilita ?? 'normale'))
                : null
              const focusTotal = focusItem?.facts?.data?.pagine_totali ?? null
              const focusPending = focusItem ? (pendingMarks[focusItem.file.name] ?? null) : null

              return (
                <div
                  className="flex flex-col gap-1.5"
                  data-testid="materials-container"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && activeSelection.selected.length > 0) {
                      event.preventDefault()
                      event.stopPropagation()
                      setSelection(EMPTY_SELECTION)
                    }
                  }}
                >
                  <div className="flex flex-wrap items-end gap-2" data-testid="materials-list">
                    {materialFiles.map((m, i) => {
                      const isSelected = selectedSet.has(m.name)
                      const isFocused = activeSelection.focus === m.name
                      return (
                        <div
                          key={fileIdentity(m)}
                          className="relative flex w-16 flex-col gap-1 text-[11px] text-muted-foreground"
                          data-testid={`material-thumb-${i}`}
                        >
                          <div className="relative h-12 w-16">
                            <button
                              type="button"
                              aria-label={`Opzioni ${m.name}`}
                              aria-pressed={isSelected}
                              aria-expanded={isSelected}
                              onClick={(event) =>
                                setSelection((prev) =>
                                  clickSelection(reconcileSelection(prev, materialNames), materialNames, m.name, {
                                    shift: event.shiftKey,
                                    meta: event.metaKey || event.ctrlKey,
                                  }),
                                )
                              }
                              onKeyDown={(event) => {
                                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
                                  event.preventDefault()
                                  setSelection(selectAllSelection(materialNames, m.name))
                                }
                              }}
                              className={cn(
                                'relative flex h-12 w-16 items-center justify-center overflow-hidden rounded-lg bg-card shadow-xs',
                                isSelected ? 'border-2 border-link' : 'border border-border hover:border-foreground',
                                isFocused && 'ring-2 ring-link/40',
                              )}
                            >
                              {pdfSession && <MaterialThumbnail file={m} pdfSession={pdfSession} />}
                              <SourceBadges options={optionsOf(m, i)} />
                            </button>
                            {facts[i]?.data?.entry && <KnownBadge />}
                          </div>
                          <Tooltip content={<span className="wrap-anywhere">{m.name}</span>}>
                            {trigger => <span {...trigger} className="truncate text-center">{m.name}</span>}
                          </Tooltip>
                        </div>
                      )
                    })}
                    <button
                      type="button"
                      className="mb-4 flex size-12 items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground transition-colors hover:border-foreground hover:text-foreground"
                      aria-label="Aggiungi materiali"
                      onClick={() => materialsInput.current?.click()}
                      data-testid="add-materials-btn"
                    >
                      <Plus className="size-4" />
                    </button>
                  </div>
                  {selectedItems.length > 1 && (
                    <div className="mt-1 flex items-center gap-2 text-meta text-muted-foreground" data-testid="selection-summary">
                      <span>{selectedItems.length} file selezionati</span>
                      <button
                        type="button"
                        className="cursor-pointer text-link underline hover:text-link/80"
                        onClick={() => setSelection(EMPTY_SELECTION)}
                      >
                        Deseleziona
                      </button>
                    </div>
                  )}
                  {selectedItems.length > 0 && reasons && focusItem && (
                    <div className="-mx-3 -mb-3 mt-1 overflow-hidden rounded-b-lg border-t">
                      <div
                        data-testid="source-layer"
                        className="flex flex-wrap items-end gap-2.5 bg-muted/40 px-3 py-2 sm:flex-nowrap sm:gap-3"
                      >
                        <OptionGroup caption="Cosa usare">
                          <ExtractOptions
                            value={estraiShared === 'misto' ? null : estraiShared}
                            unavailable={reasons.extract}
                            onChange={(estrai) => updateMaterials(selectedItems, { estrai })}
                          />
                        </OptionGroup>
                        <OptionGroup caption="Come usarla">
                          <UseOptions
                            value={usoShared}
                            unavailable={reasons.use}
                            off={reasons.off}
                            onChange={(uso) => updateMaterials(selectedItems, { uso })}
                          />
                        </OptionGroup>
                        <OptionGroup caption="Affidabilità">
                          <ReliabilityOptions
                            value={reliabilityShared}
                            onChange={(affidabilita) => updateMaterials(selectedItems, { affidabilita })}
                          />
                        </OptionGroup>
                        {reasons.showPages && focusTotal !== 1 && (
                          <OptionGroup caption="Pagine">
                            <PagesOptions
                              key={fileIdentity(focusItem.file)}
                              value={focusItem.options.pagine}
                              total={focusTotal}
                              onChange={(pagine) => {
                                setPendingMarks((prev) => ({ ...prev, [focusItem.file.name]: null }))
                                updateMaterial(focusItem.file, focusItem.index, { pagine })
                              }}
                            />
                          </OptionGroup>
                        )}
                        <IconButton
                          label={selectedItems.length > 1 ? `Elimina ${selectedItems.length} fonti` : 'Elimina fonte'}
                          icon={Trash2}
                          disabled={busy}
                          className="ml-auto self-end"
                          onClick={() => removeMaterials(selectedItems.map((item) => item.file))}
                        />
                      </div>
                      <div className="border-t border-border/50 bg-muted/40 px-3 pb-2.5 pt-2">
                        <NotaControl
                          value={selectedItems.length > 1 ? '' : (focusItem.options.nota ?? '')}
                          multiple={selectedItems.length > 1}
                          disabled={busy}
                          onChange={(nota) => updateMaterial(focusItem.file, focusItem.index, { nota })}
                        />
                      </div>
                      {pdfSession && (
                        <SourcePreview
                          file={focusItem.file}
                          selectedCount={selectedItems.length}
                          facts={focusItem.facts?.data}
                          factsLoading={Boolean(focusItem.facts?.isLoading)}
                          pdfSession={pdfSession}
                          pagine={focusItem.options.pagine}
                          pending={focusPending}
                          onChangeRange={(pagine, nextPending) => {
                            setPendingMarks((prev) => ({ ...prev, [focusItem.file.name]: nextPending }))
                            updateMaterial(focusItem.file, focusItem.index, { pagine })
                          }}
                        />
                      )}
                    </div>
                  )}
                </div>
              )
            })() : audioFiles.length > 0 ? (
              <div className="flex items-center">
                <button
                  type="button"
                  className="flex items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1 text-meta text-muted-foreground hover:border-foreground hover:text-foreground"
                  aria-label="Slide, PDF o foto della lezione"
                  onClick={() => materialsInput.current?.click()}
                  data-testid="add-materials-btn"
                >
                  <Plus className="size-3.5" />
                  Materiali
                </button>
              </div>
            ) : null}
          </div>
        )}

        {/* 4. Calendario e campi manuali */}
        {kind !== 'zip' && (
          <>
            {/* Scelte rapide dal calendario */}
            {showSlots && (
              <div className="mb-3 flex flex-col gap-2" data-testid="calendar-slots-section">
                <div className="flex items-center justify-between text-meta text-muted-foreground">
                  <div className="flex items-center gap-1">
                    <IconButton
                      icon={ChevronLeft}
                      label="Giorno prima"
                      onClick={() => changeDay(-1)}
                      data-testid="calendar-prev-day"
                    />
                    <span className="font-semibold text-foreground px-1">
                      {formatDayLabel(date)}
                    </span>
                    <IconButton
                      icon={ChevronRight}
                      label="Giorno dopo"
                      onClick={() => changeDay(1)}
                      data-testid="calendar-next-day"
                    />
                  </div>
                  <IconButton
                    icon={Pencil}
                    label="Scrivi a mano"
                    active={manualMode}
                    onClick={() => setManualMode(!manualMode)}
                    data-testid="manual-fields-toggle"
                  />
                </div>

                <div className="flex flex-wrap gap-2" data-testid="calendar-slots-list">
                  {hours.map((h, i) => {
                    const isSelected = selectedSlot?.key === h.key
                    return (
                      <button
                        key={h.key}
                        type="button"
                        disabled={h.is_recorded || h.status === 'annullata'}
                        onClick={() => handleSelectSlot(h)}
                        className={cn(
                          'flex items-center gap-2 rounded-lg bg-card text-left text-meta transition-all min-w-0',
                          isSelected
                            ? 'border-2 border-link bg-primary/20 px-[9px] py-[5px]'
                            : 'border border-border px-2.5 py-1.5',
                          (h.is_recorded || h.status === 'annullata') && 'opacity-50 cursor-not-allowed',
                        )}
                        aria-label={h.status === 'annullata' ? `${h.materia} - Ora annullata` : h.is_recorded ? `${h.materia} - Già registrata` : `${h.materia} ${h.start_time}-${h.end_time}${h.docente ? ` - ${h.docente}` : ''}`}
                        data-testid={`calendar-slot-${i}`}
                      >
                        <span
                          className={cn(
                            'w-1 self-stretch rounded-full',
                            isSelected ? 'bg-link' : 'bg-muted-foreground/30',
                          )}
                        />
                        <div className="flex flex-col leading-tight">
                          <span className="font-semibold text-foreground text-xs">{h.materia}</span>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {h.start_time}–{h.end_time}
                          </span>
                        </div>
                        {h.is_recorded && (
                          <Check className="size-3.5 text-success shrink-0 ml-1" />
                        )}
                        {!h.is_recorded && h.status === 'annullata' && (
                          <Ban className="size-3.5 text-muted-foreground shrink-0 ml-1" aria-hidden />
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Campi manuali: etichetta dentro il campo, materie e docenti già usati come scelte rapide */}
            <div
              className={cn('mb-3 flex flex-col gap-2', showSlots && !allRecorded && 'hidden')}
              data-testid="manual-fields"
            >
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label className={cn(softField, conflict && softFieldDanger)}>
                    <span className={softLabel}>Materia</span>
                    <input
                      className={softInput}
                      list={`${listId}-materie`}
                      value={materia}
                      required
                      disabled={busy}
                      aria-invalid={!!conflict}
                      onChange={(e) => { setMateria(e.target.value); clearConflict() }}
                    />
                  </label>
                  {subjectChips.length > 0 && (
                    <div className="flex flex-wrap gap-1.5" data-testid="subject-chips">
                      {subjectChips.map((s) => (
                        <button key={s} type="button" disabled={busy} className={quickChip}
                          onClick={() => { setMateria(s); clearConflict() }}>
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label className={softField}>
                    <span className={softLabel}>Docente</span>
                    <input
                      className={softInput}
                      list={`${listId}-docenti`}
                      value={docente}
                      placeholder="facoltativo"
                      disabled={busy}
                      onChange={(e) => { setDocente(e.target.value); clearConflict() }}
                    />
                  </label>
                  {teacherChips.length > 0 && (
                    <div className="flex flex-wrap gap-1.5" data-testid="teacher-chips">
                      {teacherChips.map((t) => (
                        <button key={t} type="button" disabled={busy} className={quickChip}
                          onClick={() => { setDocente(t); clearConflict() }}>
                          {t}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className={cn(dateTimeField, conflict && softFieldDanger)}>
                  <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="sr-only">Data</span>
                  {date === today() && <span className="text-meta text-muted-foreground" aria-hidden>oggi ·</span>}
                  <input
                    className={dateTimeInput}
                    type="date"
                    value={date}
                    required
                    disabled={busy}
                    aria-invalid={!!conflict}
                    onChange={(e) => { setDate(e.target.value); clearConflict() }}
                  />
                </label>
                <label className={cn(dateTimeField, conflict && softFieldDanger)}>
                  <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="sr-only">Ora</span>
                  <input
                    className={dateTimeInput}
                    type="time"
                    value={time}
                    disabled={busy}
                    aria-invalid={!!conflict}
                    onChange={(e) => { setTime(e.target.value); clearConflict() }}
                  />
                </label>
              </div>
              <datalist id={`${listId}-materie`}>
                {subjects.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              <datalist id={`${listId}-docenti`}>
                {teachers.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>

            <details className="mb-3 rounded-lg border bg-card px-3 py-2">
              <summary className="cursor-pointer select-none text-meta font-medium text-muted-foreground hover:text-foreground">
                Commento per l'IA (facoltativo)
              </summary>
              <div className="mt-2 flex flex-col gap-1.5">
                <textarea
                  data-testid="lesson-ai-comment"
                  aria-label="Commento per l'IA"
                  rows={3}
                  maxLength={4000}
                  disabled={busy}
                  value={commentoIa}
                  onChange={(e) => {
                    setCommentoIa(e.target.value)
                    e.currentTarget.style.height = 'auto'
                    e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`
                  }}
                  placeholder="Es. le registrazioni 2 e 3 si sovrappongono per qualche minuto; usa uno stile più discorsivo; il prof corregge la formula al minuto 40"
                  className="w-full resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-body text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                />
                {commentoIa.length > 3500 && (
                  <span className="text-right text-meta text-muted-foreground tabular-nums">
                    {commentoIa.length}/4000
                  </span>
                )}
                <p className="text-meta text-muted-foreground">
                  Lo leggono la scaletta, la rielaborazione e la verifica. Per un singolo file usa la sua nota.
                </p>
              </div>
            </details>

            <p className="mb-3 text-meta text-muted-foreground" data-testid="pipeline-sentence">
              {sentence}
            </p>
            {transcriptionNotice && (
              <p className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-meta text-muted-foreground" data-testid="transcription-download-notice">
                {transcriptionNotice}
              </p>
            )}
          </>
        )}

        {problem && <Alert tone="danger">{problem}</Alert>}
        {notice && !problem && <Alert tone="warning">{notice}</Alert>}
        {conflict && <Alert tone="danger">Esiste già: <Link to={`/lezioni/${conflict.lesson_id}`} target="_blank" rel="noopener" className="underline">{conflict.titolo}</Link></Alert>}
        {errorText && !conflict && <Alert tone="danger">{errorText}</Alert>}
        {upload && isUploadActive(upload) && (
          <div className="my-3 flex flex-col gap-1.5" data-testid="upload-status">
            {upload.state === 'queued' ? (
              <p className="text-meta text-muted-foreground">In coda: parte quando finisce il caricamento in corso.</p>
            ) : (
              <ProgressBar value={percent} label="Caricamento" className="h-1.5" />
            )}
            <p className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
              <span>Puoi chiudere la finestra: il caricamento continua in Lavorazioni. Non chiudere RT finché non è finito.</span>
              <button type="button" className="underline" onClick={() => cancelUpload(upload.id)}>
                Annulla il caricamento
              </button>
            </p>
          </div>
        )}
        {zipJob && (
          <div className="my-3">
            <JobProgress
              jobId={zipJob}
              label="Importazione del pacchetto"
              onFinished={finished}
            />
          </div>
        )}
        {result && only == null && (
          <div className="my-3">
            <p className="text-meta font-semibold" data-testid="import-summary">
              {result.imported} importate, {alreadyPresent} già presenti, {rejected} rifiutate
            </p>
            <ul className="my-3 text-meta" aria-label="Esito dell'importazione">
              {result.results.map((item, index) => (
                <li key={index}>
                  {item.file}:{' '}
                  {item.status === 'imported' ? (
                    <>
                      importata
                      {item.lesson_id != null && (
                        <>
                          {' '}
                          ·{' '}
                          <Link
                            className="underline"
                            to={`/lezioni/${item.lesson_id}`}
                            onClick={onClose}
                          >
                            apri
                          </Link>
                        </>
                      )}
                    </>
                  ) : item.status === 'conflict' ? (
                    'già presente · scegli qui sotto'
                  ) : (
                    `${item.code === 'duplicate_lesson' ? 'già presente' : 'rifiutata'} · ${item.reason}`
                  )}
                  {item.replaced_lesson_id != null && ' (ha rimpiazzato la tua)'}
                </li>
              ))}
            </ul>
            {conflicts.length > 0 && (
              <ImportConflicts
                key={zipJob}
                items={conflicts}
                files={sentZips}
                onSubmit={(files, decisions) => {
                  setZipJob(null)
                  sendZips(files, decisions)
                }}
              />
            )}
          </div>
        )}

        <div className="mt-4 flex items-center justify-between">
          {zipFinished ? (
            <Button onClick={onClose}>Chiudi</Button>
          ) : (
            <Button
              type="submit"
              className={cn(
                kind === 'zip'
                  ? 'h-10 px-4 font-semibold'
                  : 'size-11 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90',
              )}
              disabled={busy || !!zipJob}
              aria-label={kind === 'zip' ? 'Importa' : 'Avvia'}
              title={kind === 'zip' ? 'Importa' : 'Avvia'}
            >
              {kind === 'zip' ? (
                <Upload aria-hidden />
              ) : (
                <Play className="size-5 fill-current" aria-hidden />
              )}
              {kind === 'zip' && <span>Importa</span>}
            </Button>
          )}

          {kind !== 'zip' && !initialJob && (
            <div
              className="flex items-center gap-1.5"
              role="group"
              aria-label="Fasi dopo l'importazione"
            >
              <IconButton
                label="Solo trascrizione"
                icon={FileText}
                aria-pressed={solo}
                active={solo}
                unavailable={busy ? 'importazione in corso' : !hasAudio ? 'serve una registrazione' : null}
                onClick={() => setSolo(!solo)}
              />
              <IconButton
                label="Verifica"
                icon={ShieldCheck}
                aria-pressed={review}
                active={review && !solo}
                unavailable={busy ? 'importazione in corso' : solo ? 'non con Solo trascrizione' : null}
                onClick={() => setReview(!review)}
              />
              <IconButton
                label="Arricchimento"
                icon={Image}
                aria-pressed={enrichment}
                active={enrichment && !solo}
                unavailable={busy ? 'importazione in corso' : solo ? 'non con Solo trascrizione' : null}
                onClick={() => setEnrichment(!enrichment)}
              />
            </div>
          )}
        </div>
      </form>
    </Modal>
    {audioDuplicate && (
      <Modal
        open={!!audioDuplicate}
        onClose={() => setAudioDuplicate(null)}
        title="Registrazione già presente"
        testId="audio-duplicate-modal"
      >
        <div className="flex flex-col gap-4">
          <p>
            {audioDuplicate.data
              ? `Questa registrazione è già nella lezione «${audioDuplicate.titolo}» del ${formatReadableDate(audioDuplicate.data)}`
              : `Questa registrazione è già nella lezione «${audioDuplicate.titolo}»`}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAudioDuplicate(null)}>
              Annulla
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={audioDuplicate.lesson_id == null}
              onClick={() => {
                const id = audioDuplicate.lesson_id
                setAudioDuplicate(null)
                onClose()
                if (id != null) navigate(`/lezioni/${id}`)
              }}
            >
              Apri la lezione
            </Button>
            <Button
              type="button"
              onClick={() => {
                setAudioDuplicate(null)
                doSubmit(true)
              }}
            >
              Crea comunque
            </Button>
          </div>
        </div>
      </Modal>
    )}
    {subjectConfirm && (
      <Modal
        open={!!subjectConfirm}
        onClose={() => setSubjectConfirm(null)}
        title="Nuova materia"
        testId="subject-confirm-modal"
      >
        <div className="flex flex-col gap-4">
          {subjectConfirm.similar ? (
            <p>Forse intendevi «{subjectConfirm.similar}»?</p>
          ) : (
            <p>Creare la nuova materia «{subjectConfirm.name}»?</p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setSubjectConfirm(null)}>
              Annulla
            </Button>
            {subjectConfirm.similar && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const sim = subjectConfirm.similar!
                  setMateria(sim)
                  setSubjectConfirm(null)
                  doSubmit(false, sim, true)
                }}
              >
                Usa «{subjectConfirm.similar}»
              </Button>
            )}
            <Button
              type="button"
              onClick={() => {
                const name = subjectConfirm.name
                setSubjectConfirm(null)
                doSubmit(false, name, true)
              }}
            >
              Crea «{subjectConfirm.name}»
            </Button>
          </div>
        </div>
      </Modal>
    )}
    {pptxWarningDialog}
    </>
  )
}
