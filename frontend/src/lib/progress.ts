import { PHASE_LABELS } from './format'
import { AUDIO_EXTENSIONS, PROGRESS_PHASE_LABELS, type Job } from './jobs'

/**
 * Avanzamento a due barre (design 4.2, schermata 03): davanti il totale, dietro la fase in
 * corso. Il totale pesa ogni fase in modo uguale: (fasi finite + avanzamento della fase) / n.
 * Tutto si ricava da job.type, job.payload e job.progress (l'ultimo evento di fase salvato).
 */
export type PhaseProgress = {
  /** Nome della fase in corso ("Rielaborazione"), null se il job non è ancora partito. */
  phase: string | null
  /** Dettaglio della fase ("unità 10 di 12", "Trascrizione audio: 42%"). */
  detail: string | null
  /** Posizione della fase in corso, da 1. */
  step: number
  /** Numero di fasi del job. */
  steps: number
  /** Avanzamento della fase in corso, 0-1. */
  phaseFraction: number
  /** Avanzamento totale, 0-1. */
  overall: number
}

export type ProgressTrackState = 'running' | 'done' | 'failed'

export type ProgressTrack = {
  id: string
  label: string
  current: number | null
  total: number | null
  fraction: number | null
  detail: string | null
  state: ProgressTrackState
  message: string
  runningUnits: string[]
  doneUnits: string[]
}

const TRACK_ORDER = ['transcription', 'materials', 'outline', 'rewrite', 'review', 'build'] as const
const TRACK_LABELS: Record<string, string> = {
  transcription: 'Trascrizione',
  materials: 'Foto e materiali',
  outline: 'Scaletta',
  rewrite: 'Rielaborazione',
  review: 'Revisione',
  build: 'Documento',
}

const UNIT_PHASES = new Set(['rewrite', 'review'])

function isAudio(path: unknown): boolean {
  const name = String(path ?? '').toLowerCase()
  return AUDIO_EXTENSIONS.some((ext) => name.endsWith(ext))
}

/** Fasi del job nell'ordine in cui le esegue la pipeline (rt/services/pipeline_service.py). */
export function jobPhases(job: Pick<Job, 'type' | 'payload'>): string[] {
  const payload = (job.payload ?? {}) as Record<string, unknown>
  const options = (payload.options ?? {}) as Record<string, unknown>
  switch (job.type) {
    case 'run_pipeline': {
      const inputs = Array.isArray(payload.inputs) ? payload.inputs : []
      return [
        ...(inputs.some(isAudio) ? ['setup'] : []),
        'prepare',
        'outline',
        'rewrite',
        ...(options.with_review ? ['review'] : []),
        'build',
      ]
    }
    case 'ingest_audio':
      return ['setup']
    case 'run_phase':
      return [String(payload.phase ?? 'phase')]
    case 'rewrite_unit':
      return ['rewrite']
    case 'review_unit':
      return ['review']
    default:
      return []
  }
}

export function phaseLabel(phase: string): string {
  if (phase === 'setup') return 'Trascrizione'
  return PHASE_LABELS[phase] ?? PROGRESS_PHASE_LABELS[phase] ?? phase
}

const clamp = (n: number) => Math.min(1, Math.max(0, n))

/** Stato delle due barre per un job. */
export function phaseProgress(job: Pick<Job, 'type' | 'payload' | 'progress' | 'state'>): PhaseProgress {
  const p = (job.progress ?? {}) as Record<string, unknown>
  const current = typeof p.phase === 'string' ? p.phase : null
  let phases = jobPhases(job)
  // Fase che l'elenco non prevede (job di altri tipi, es. le domande di recall): una fase sola.
  if (current && !phases.includes(current)) phases = [current]
  if (phases.length === 0) phases = ['job']
  const index = current ? phases.indexOf(current) : 0

  const done = Number(p.current)
  const total = Number(p.total)
  const counted = Number.isFinite(done) && Number.isFinite(total) && total > 0
  let fraction = p.completed ? 1 : counted ? clamp(done / total) : 0
  let detail: string | null = null
  if (!p.completed && counted) {
    if (current === 'setup' || current === 'prepare') detail = typeof p.message === 'string' && p.message ? p.message : `${Math.round(fraction * 100)}%`
    else detail = UNIT_PHASES.has(current ?? '') ? `unità ${done} di ${total}` : `${done} di ${total}`
  } else if (!p.completed && typeof p.message === 'string' && p.message) detail = p.message

  if (job.state === 'succeeded') fraction = 1
  const overall = job.state === 'succeeded' ? 1 : clamp((index + fraction) / phases.length)
  return {
    phase: current ? phaseLabel(current) : null,
    detail,
    step: index + 1,
    steps: phases.length,
    phaseFraction: fraction,
    overall: job.state === 'queued' && !current ? 0 : overall,
  }
}

/** Stato delle tracce parallele/sequenziali in job.progress.tracks, ordinate per flusso. */
export function trackProgress(job: Pick<Job, 'progress' | 'state'> | null | undefined): ProgressTrack[] {
  const p = (job?.progress ?? {}) as Record<string, unknown>
  const rawTracks = p.tracks
  if (!rawTracks || typeof rawTracks !== 'object' || Array.isArray(rawTracks)) return []
  const entries = Object.entries(rawTracks as Record<string, unknown>)
  if (entries.length === 0) return []

  const orderIndex = (id: string) => {
    const idx = TRACK_ORDER.indexOf(id as (typeof TRACK_ORDER)[number])
    return idx >= 0 ? idx : TRACK_ORDER.length
  }

  const sorted = [...entries].sort(([a], [b]) => orderIndex(a) - orderIndex(b))
  return sorted.flatMap(([id, value]) => {
    if (!value || typeof value !== 'object') return []
    const raw = value as Record<string, unknown>
    const rawState = raw.state === 'done' || raw.state === 'failed' ? raw.state : 'running'
    const state: ProgressTrackState = job?.state === 'succeeded' && rawState === 'running' ? 'done' : rawState
    const rawCurrent = raw.current != null ? Number(raw.current) : Number.NaN
    const rawTotal = raw.total != null ? Number(raw.total) : Number.NaN
    const total = Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : null
    const current = Number.isFinite(rawCurrent) ? rawCurrent : null
    const message = typeof raw.message === 'string' ? raw.message : ''
    const label = typeof raw.label === 'string' && raw.label ? raw.label : TRACK_LABELS[id] ?? phaseLabel(id)

    let fraction: number | null = null
    if (state === 'done') {
      fraction = total !== null && current !== null ? clamp(current / total) : 1
    } else if (total !== null && current !== null) {
      fraction = clamp(current / total)
    }

    let detail: string | null = null
    if (current !== null && total !== null) {
      if (UNIT_PHASES.has(id)) detail = `unità ${current} di ${total}`
      else if (id === 'transcription' && total === 100) detail = message && state !== 'done' ? message : null
      else detail = `${current} di ${total}`
    } else if (message && state !== 'done') {
      detail = message
    }

    const runningUnits = Array.isArray(raw.running_units) ? raw.running_units.map(String) : []
    const doneUnits = Array.isArray(raw.done_units) ? raw.done_units.map(String) : []
    return [{ id, label, current, total, fraction, detail, state, message, runningUnits, doneUnits }]
  })
}

/** Testo a destra delle barre: "fase 4 di 6 · 64%". */
export function progressSummary(progress: PhaseProgress): string {
  const percent = `${Math.round(progress.overall * 100)}%`
  return progress.steps > 1 ? `fase ${progress.step} di ${progress.steps} · ${percent}` : percent
}
