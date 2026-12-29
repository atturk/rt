import type { Schemas } from '@/api/client'
import { PHASE_LABELS, type Tone } from '@/lib/format'

export type Job = Schemas['Job']
export type JobEvent = Schemas['JobEvent']

export const JOB_TYPE_LABELS: Record<string, string> = {
  review_unit: "Verifica di un'unità",
  ingest_sources: 'Aggiunta di fonti',
  ingest_notes: 'Importazione degli appunti',
  update_lesson: 'Aggiornamento della lezione',
  enrichment_analyze: 'Idee per la lezione',
  enrichment_generate: "Generazione di un'idea",
  classifier: 'Classificatore',
  compact_audio: "Compressione dell'audio",
  study_note: 'Nota di studio',
  recall_comment: 'Commento alla risposta',
  restore_version: 'Ripristino di una versione',
  recall_regenerate: 'Nuova domanda di ripasso',
  archive_backfill: 'Archivio delle fonti',
  documents: 'Aggiornamento documento',
  review_part: 'Verifica di una selezione',
  run_pipeline: 'Lavorazione completa',
  ingest_audio: 'Importazione audio',
  run_phase: 'Fase singola',
  rewrite_unit: 'Rielaborazione di una unità',
  outline_revision: 'Revisione della scaletta',
  add_images: 'Immagini',
  describe_images: 'Descrizione delle immagini',
  recall_generate: 'Domande di ripasso',
  recall_batch: 'Domande di ripasso',
  recall_rules_update: 'Aggiorna regole dai voti',
  recall_refill: 'Rifornimento domande',
  recall_vasta_split: 'Conversione domande vaste',
  unit_relevance: 'Etichette del classificatore',
  recall_evaluate: 'Valutazione risposta',
  transcribe_voice: 'Trascrizione vocale',
  credential_test: 'Prova credenziale',
  import_lesson_zips: 'Importazione da ZIP',
  export_lessons: 'Esportazione di lezioni',
}

export const PROGRESS_PHASE_LABELS: Record<string, string> = {
  setup: 'Trascrizione e setup',
  archive: 'Archivio delle fonti',
  add_images: 'Immagini',
  describe_images: 'Descrizione delle immagini',
  enrichment: 'Idee per la lezione',
  enrichment_generate: "Generazione di un'idea",
  import_lesson_zips: 'Importazione da ZIP',
  export_lessons: 'Esportazione di lezioni',
  batch: 'Batch differito',
}

export const QUIET_JOB_TYPES = new Set(['recall_evaluate', 'recall_comment', 'credential_test'])

export const JOB_STATE_LABELS: Record<string, string> = {
  queued: 'In coda',
  running: 'In esecuzione',
  waiting_for_decision: 'Serve la tua decisione',
  waiting_for_provider: 'In attesa del fornitore',
  succeeded: 'Completato',
  failed: 'Fallito',
  cancelled: 'Annullato',
}

export const ACTIVE_STATES = ['queued', 'running'] as const
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled'])

export function isActive(state: string | undefined): boolean {
  return state === 'queued' || state === 'running'
}

export function isTerminal(state: string | undefined): boolean {
  return TERMINAL.has(state ?? '')
}

export function jobStateTone(state: string | undefined): Tone {
  switch (state) {
    case 'succeeded':
      return 'success'
    case 'failed':
      return 'danger'
    case 'waiting_for_decision':
      return 'warning'
    default:
      return 'neutral'
  }
}

export function jobTypeLabel(job: Pick<Job, 'type' | 'payload'>): string {
  if (job.type === 'run_phase') {
    const phase = String(job.payload?.phase ?? '')
    return `Fase: ${PHASE_LABELS[phase] ?? PROGRESS_PHASE_LABELS[phase] ?? phase}`
  }
  return JOB_TYPE_LABELS[job.type] ?? job.type
}

const DECISION_LABELS: Record<string, string> = {
  outline_approval: 'approvare la scaletta',
  science_issue: 'valutare le segnalazioni della Verifica',
  setup_metadata: 'completare i dati della lezione',
  lesson_spend_limit: 'confermare la spesa',
}

/** Cosa aspetta un job in waiting_for_decision, in parole. */
export function decisionLabel(decision: Job['decision']): string {
  const kind = String(decision?.kind ?? '')
  return DECISION_LABELS[kind] ?? 'prendere una decisione'
}

/** Pagina dove prendere la decisione attesa dal job. */
export function decisionLink(job: Pick<Job, 'decision' | 'lesson_id'>): string | null {
  if (job.lesson_id == null) return null
  const kind = job.decision?.kind
  // Le issue si decidono nella revisione (la pagina della lezione la apre dal pannello Verifica).
  if (kind === 'lesson_spend_limit') return null
  return kind === 'science_issue' ? `/lezioni/${job.lesson_id}/revisione` : `/lezioni/${job.lesson_id}`
}

// Decisioni che hanno una loro schermata: il job che le aspetta si può chiudere e decidere dopo.
const CLOSABLE_DECISIONS = new Set(['outline_approval', 'science_issue'])

/** Il job è fermo su una decisione che si può prendere più tardi dalla sua schermata. */
export function canCloseJob(job: Pick<Job, 'state' | 'decision' | 'lesson_id'>): boolean {
  return job.state === 'waiting_for_decision' && job.lesson_id != null && CLOSABLE_DECISIONS.has(String(job.decision?.kind ?? ''))
}

/** Job chiuso con la decisione rimandata (POST /jobs/{id}/close): messaggio e pagina dove decidere. */
export function closedJob(job: Pick<Job, 'state' | 'result' | 'lesson_id'>): { message: string; link: string | null; kind: string } | null {
  const closed = (job.result as Record<string, unknown> | null | undefined)?.closed as Record<string, unknown> | undefined
  if (job.state !== 'succeeded' || !closed) return null
  const kind = String(closed.kind ?? '')
  const page = kind === 'science_issue' ? 'revisione' : ''
  const link = job.lesson_id == null ? null : `/lezioni/${job.lesson_id}${page ? `/${page}` : ''}`
  return { message: String(closed.message ?? 'Chiuso'), link, kind }
}

function phaseName(payload: Record<string, unknown>): string {
  const phase = String(payload.phase ?? '')
  return PHASE_LABELS[phase] ?? PROGRESS_PHASE_LABELS[phase] ?? (phase === 'setup' ? 'Trascrizione e setup' : phase)
}

/** Riga leggibile per un evento del job (stream SSE o elenco). */
export function describeEvent(event: Pick<JobEvent, 'type' | 'payload'>): { text: string; tone: Tone } {
  const p = (event.payload ?? {}) as Record<string, unknown>
  switch (event.type) {
    case 'job_queued':
      return { text: p.retry_of ? 'In coda (nuovo tentativo di un job fallito)' : 'In coda', tone: 'neutral' }
    case 'job_started':
      return { text: Number(p.attempt ?? 1) > 1 ? `Avviato (tentativo ${p.attempt})` : 'Avviato dal worker', tone: 'neutral' }
    case 'job_requeued':
      return { text: 'Rimesso in coda', tone: 'neutral' }
    case 'job_resumed':
      if (p.source === 'provider') {
        return {
          text: p.batch_fallback
            ? String(p.reason ?? 'Lotto batch non riuscito: ripresa in modalità sincrona')
            : 'Risposte dal fornitore ricevute: la lavorazione riparte',
          tone: p.batch_fallback ? 'warning' : 'success',
        }
      }
      return { text: 'Decisione presa: la lavorazione riparte', tone: 'success' }
    case 'job_cancel_requested':
      return { text: 'Annullamento richiesto', tone: 'warning' }
    case 'job_waiting':
      return { text: 'In attesa di una tua decisione', tone: 'warning' }
    case 'job_waiting_provider': {
      const reqs = p.requests ? ` (${p.requests} richieste${p.provider ? ` · ${p.provider}` : ''})` : ''
      return { text: `In attesa del fornitore${reqs}`, tone: 'neutral' }
    }
    case 'job_finished': {
      if (p.closed) return { text: String(p.message ?? 'Chiuso'), tone: 'success' }
      const state = String(p.state ?? '')
      const text = JOB_STATE_LABELS[state] ?? state
      return { text: p.error ? `${text}: ${p.error}` : text, tone: jobStateTone(state) }
    }
    case 'phase_started': {
      const step = p.step && p.total_steps ? ` (${p.step}/${p.total_steps})` : ''
      return { text: `${phaseName(p)}: avviata${step}`, tone: 'neutral' }
    }
    case 'phase_progress': {
      // La trascrizione avanza in percentuale e il messaggio la dice già ("Trascrizione audio: 12%").
      if (p.phase === 'setup' && p.message) return { text: String(p.message), tone: 'neutral' }
      const count = p.current != null && p.total ? ` ${p.current}/${p.total}` : ''
      return { text: `${phaseName(p)}:${count} ${String(p.message ?? '')}`.trim(), tone: 'neutral' }
    }
    case 'phase_completed': {
      if (p.partial) {
        const r = (p.result ?? {}) as Record<string, unknown>
        const count = r.completed_units != null && r.expected_units ? ` (${r.completed_units}/${r.expected_units} unità)` : ''
        return { text: `${phaseName(p)}: parziale${count}`, tone: 'warning' }
      }
      return { text: `${phaseName(p)}: ${p.skipped ? 'già aggiornata' : 'completata'}`, tone: 'success' }
    }
    case 'phase_failed':
      return { text: `${phaseName(p)}: errore. ${String(p.message ?? '')}`.trim(), tone: 'danger' }
    case 'cost_updated':
      return { text: `Costo stimato: $${Number(p.total_estimated_cost_usd ?? 0).toFixed(2)}`, tone: 'neutral' }
    case 'decision_required':
      return { text: `Serve la tua decisione: ${decisionLabel(p as Job['decision'])}`, tone: 'warning' }
    case 'notice':
      return { text: String(p.message ?? ''), tone: p.level === 'error' ? 'danger' : p.level === 'warning' ? 'warning' : 'neutral' }
    default:
      return { text: event.type, tone: 'neutral' }
  }
}

const isTranscriptionProgress = (event: Pick<JobEvent, 'type' | 'payload'>) =>
  event.type === 'phase_progress' && (event.payload as Record<string, unknown> | null)?.phase === 'setup'

/** Eventi da mostrare: di una serie di avanzamenti della trascrizione (uno per punto
 * percentuale) resta solo l'ultimo, che si aggiorna sul posto. */
export function collapseTranscription<T extends Pick<JobEvent, 'type' | 'payload'>>(events: T[]): T[] {
  return events.filter((event, i) => !(isTranscriptionProgress(event) && events[i + 1] && isTranscriptionProgress(events[i + 1])))
}

/**
 * Etichetta dell'avanzamento dai dati strutturati di jobs.progress (evento phase_progress):
 * fase e, nelle fasi a unità, unità in lavorazione sul totale ("Revisione · 8/31"), poi
 * l'unità e le eventuali unità fallite. Mai dedotta dal testo del messaggio.
 */
export function progressLabel(progress: Job['progress']): { phase: string | null; count: string | null; detail: string | null } {
  if (!progress) return { phase: null, count: null, detail: null }
  const p = progress as Record<string, unknown>
  const phase = typeof p.phase === 'string' ? (PHASE_LABELS[p.phase] ?? PROGRESS_PHASE_LABELS[p.phase] ?? p.phase) : null
  const current = Number(p.current)
  const total = Number(p.total)
  // La trascrizione (fase setup) avanza in percentuale: il dettaglio la dice già, niente "42/100".
  const count = Number.isFinite(current) && Number.isFinite(total) && total > 0 && !p.completed && p.phase !== 'setup' ? `${current}/${total}` : null
  const unit = typeof p.unit_id === 'string' ? [p.unit_id, typeof p.unit_title === 'string' ? p.unit_title : null].filter(Boolean).join(' ') : null
  const failed = Number(p.failed)
  const parts = [unit ?? (typeof p.message === 'string' && p.message ? p.message : null)]
  if (Number.isFinite(failed) && failed > 0) parts.push(failed === 1 ? '1 unità non riuscita' : `${failed} unità non riuscite`)
  const detail = parts.filter(Boolean).join(' · ') || null
  return { phase, count, detail }
}

/** "Revisione · 8/31" (fase e unità sul totale), per la riga sopra la barra. */
export function progressTitle(progress: Job['progress']): string | null {
  const { phase, count } = progressLabel(progress)
  return [phase, count].filter(Boolean).join(' · ') || null
}

/** Avanzamento del job (0-100) dalla colonna progress, se c'è. */
export function progressPercent(progress: Job['progress']): number | null {
  if (!progress) return null
  const current = Number(progress.current)
  const total = Number(progress.total)
  if (Number.isFinite(current) && Number.isFinite(total) && total > 0) return Math.min(100, Math.round((current / total) * 100))
  const step = Number(progress.step)
  const steps = Number(progress.total_steps)
  if (Number.isFinite(step) && Number.isFinite(steps) && steps > 0) {
    const done = progress.completed ? step : step - 1
    return Math.min(100, Math.max(0, Math.round((done / steps) * 100)))
  }
  return null
}

export const AUDIO_EXTENSIONS = ['.m4a', '.mp3', '.wav', '.aac', '.flac', '.ogg', '.m4b', '.wma']

/** Stesso insieme di rt/core/materials.py (MATERIAL_EXTENSIONS): il server rifiuta il resto. */
export const MATERIAL_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.heic', '.pptx', '.docx', '.txt', '.md']

/** Controllo prima dell'upload: l'API rifiuta comunque (415/413) con un messaggio suo. */
export function audioFileProblem(files: { name: string; size: number }[]): string | null {
  if (files.length === 0) return 'Scegli almeno un file audio.'
  for (const file of files) {
    const dot = file.name.lastIndexOf('.')
    const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : ''
    if (!AUDIO_EXTENSIONS.includes(ext)) return `Formato non supportato: ${file.name}. Usa ${AUDIO_EXTENSIONS.join(', ')}.`
    if (file.size === 0) return `Il file ${file.name} è vuoto.`
  }
  return null
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/** Aggiunge eventi nuovi evitando duplicati e progressivi con lo stesso testo mostrato all'utente. */
export function mergeEvents(current: JobEvent[], incoming: JobEvent[]): JobEvent[] {
  const seen = new Set(current.map((e) => e.id))
  const fresh = incoming.filter((e) => !seen.has(e.id))
  if (fresh.length === 0) return current
  const next = [...current]
  let changed = false
  for (const event of [...fresh].sort((a, b) => a.id - b.id)) {
    const last = next[next.length - 1]
    if (
      last &&
      event.type === 'phase_progress' &&
      last.type === 'phase_progress' &&
      (event.payload as Record<string, unknown> | null)?.phase ===
        (last.payload as Record<string, unknown> | null)?.phase &&
      describeEvent(last).text === describeEvent(event).text
    ) {
      continue
    }
    next.push(event)
    changed = true
  }
  return changed ? next : current
}


export function hasLessonConflict(job: Job) {
  return (job.result as { code?: string } | null)?.code === 'lesson_exists'
}

export function isMainPipelineJob(job: Pick<Job, 'type' | 'payload'>) {
  if (job.type === 'run_pipeline' || job.type === 'ingest_audio' || job.type === 'setup' || job.type === 'transcribe') return true
  if (job.type !== 'run_phase') return false
  const phase = String((job.payload as { phase?: string } | null)?.phase ?? '')
  return phase === 'setup' || phase === 'transcribe' || phase === 'outline' || phase === 'rewrite' || phase === 'build'
}

export function hasMissingModelError(job: Pick<Job, 'state' | 'result' | 'error' | 'error_message'>) {
  if (job.state !== 'failed') return false
  const code = (job.result as { code?: string } | null)?.code
  if (code === 'missing_model' || code === 'model_not_configured') return true
  const msg = job.error_message || job.error || ''
  // Solo i messaggi di modello/servizio mancante: chiave non valida, risposta non valida o
  // limiti di richieste citano anche Impostazioni › Modelli ma si risolvono con Riprova.
  const low = msg.toLowerCase()
  return [
    'sceglilo in impostazioni › modelli',
    'serve un modello',
    'manca il modello',
    'manca il servizio di ia',
    'mancano ancora',
    'completa la configurazione in impostazioni',
    'impostazioni › configurazione',
  ].some((k) => low.includes(k))
}

export function missingModelPath(job: Pick<Job, 'result'>) {
  const path = (job.result as { details?: { path?: string } } | null)?.details?.path
  return typeof path === 'string' && path.startsWith('/impostazioni') ? path : '/impostazioni/modelli'
}

/** Vero se un job di fase è finito senza rifare nessuna unità (tutte già valide). */
export function jobRedidNothing(job: { type: string; state: string; payload?: Record<string, unknown> | null; result?: Record<string, unknown> | null }) {
  if (job.state !== 'succeeded' || !job.result) return false
  if (!['run_phase', 'rewrite_unit', 'review_unit'].includes(job.type)) return false
  const result = job.result as { units?: { status?: string; result?: { skipped?: boolean } }[]; phase_results?: Record<string, { skipped?: boolean } | undefined> }
  if (Array.isArray(result.units)) {
    return result.units.length > 0 && result.units.every((u) => u.status === 'skipped' || u.result?.skipped === true)
  }
  const phase = job.payload?.phase as string | undefined
  return Boolean(phase && result.phase_results?.[phase]?.skipped === true)
}
