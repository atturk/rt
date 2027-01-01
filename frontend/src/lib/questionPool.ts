import type { Schemas } from '@/api/client'
import type { Lesson } from './format'
import { matchesQuery } from './lessonSearch'

export type QuestionMatch = Schemas['DailyQuestionMatch']
export type QuestionResult = QuestionMatch & { lesson: Lesson }

export type QuestionFilters = {
  /** Testo su materia, docente e titolo; vale solo senza lezioni precise. */
  lesson: string
  /** Lezioni precise (arrivando da una lezione o da una selezione). */
  lessonIds: number[]
  /** Solo con una lezione precisa: gli stessi numeri tornano in ogni lezione. */
  unit: string
  date: string
  types: string[]
  visibility: 'seen' | 'unseen' | 'all'
  schedule: 'due' | 'all'
  outcome: 'sbagliata' | 'corretta' | 'all'
  question: string
}

export const ALL_QUESTIONS: QuestionFilters = {
  lesson: '', lessonIds: [], unit: '', date: '', types: [], visibility: 'all', schedule: 'all', outcome: 'all', question: '',
}

/** Da dove si arriva: decide le prime domande e i filtri accesi. */
export type QuestionPreset =
  | { kind: 'due' }
  /** answers: la pagina si apre sull'elenco delle domande già poste, con le risposte. */
  | { kind: 'lessons'; lessonIds: number[]; answers?: boolean }
  | { kind: 'unit'; lessonId: number; unitId: string; types: string[] }
  | { kind: 'chosen'; keys: string[] }

export type QueueItem = { lessonId: number; questionId: string; due: boolean; seen: boolean }

export type QuestionPool = {
  /** pending: le domande da porre di una lezione o di un'unità; custom: scelte dai filtri. */
  kind: 'due' | 'pending' | 'custom'
  queue: QueueItem[]
  position: number
}

export function questionKey(lessonId: number, questionId: string) {
  return `${lessonId}:${questionId}`
}

export const itemKey = (item: QueueItem) => questionKey(item.lessonId, item.questionId)
export const matchKey = (item: QuestionMatch) => questionKey(item.lesson_id, item.question_id)

export function presetFromParams(params: URLSearchParams): QuestionPreset {
  const keys = (params.get('domande') ?? '').split(',').map(key => key.trim()).filter(key => /^\d+:.+$/.test(key))
  if (keys.length) return { kind: 'chosen', keys: [...new Set(keys)] }
  const lessonIds = (params.get('lezioni') ?? '').split(',').map(Number).filter(id => Number.isInteger(id) && id > 0)
  return lessonIds.length ? { kind: 'lessons', lessonIds: [...new Set(lessonIds)], answers: params.get('mostra') === 'risposte' } : { kind: 'due' }
}

export const lessonsReviewPath = (ids: readonly number[]) => `/domande?lezioni=${[...new Set(ids)].sort((a, b) => a - b).join(',')}`
export const lessonAnswersPath = (id: number) => `${lessonsReviewPath([id])}&mostra=risposte`
export const chosenReviewPath = (keys: readonly string[]) => `/domande?domande=${encodeURIComponent(keys.join(','))}`

export function presetFilters(preset: QuestionPreset): QuestionFilters {
  switch (preset.kind) {
    case 'due': return { ...ALL_QUESTIONS, schedule: 'due' }
    case 'lessons': return { ...ALL_QUESTIONS, lessonIds: preset.lessonIds, visibility: preset.answers ? 'seen' : 'unseen' }
    case 'unit': return { ...ALL_QUESTIONS, lessonIds: [preset.lessonId], unit: preset.unitId, types: preset.types, visibility: 'unseen' }
    case 'chosen': return ALL_QUESTIONS
  }
}

/** `textKeys`: le domande che contengono le parole cercate, dette dal server (null senza ricerca). */
export function filterQuestions(items: readonly QuestionMatch[], lessons: readonly Lesson[], filters: QuestionFilters,
  textKeys: ReadonlySet<string> | null = null): QuestionResult[] {
  const scoped = new Map(lessons
    .filter(lesson => (filters.lessonIds.length ? filters.lessonIds.includes(lesson.id) : matchesQuery(lesson, filters.lesson))
      && (!filters.date || lesson.data.slice(0, 10) === filters.date))
    .map(lesson => [lesson.id, lesson]))
  return items.flatMap(item => {
    const lesson = scoped.get(item.lesson_id)
    if (!lesson || (textKeys && !textKeys.has(matchKey(item)))) return []
    // Le unità ignorate o tolte dalle domande restano fuori, finché non si sceglie proprio quell'unità.
    if (filters.unit ? !item.unit_ids.includes(filters.unit) : item.excluded) return []
    if (filters.types.length && !filters.types.includes(item.type)) return []
    if (filters.visibility !== 'all' && item.seen !== (filters.visibility === 'seen')) return []
    if (filters.schedule === 'due' && !item.due) return []
    if (filters.outcome !== 'all' && item.outcome !== filters.outcome) return []
    return [{ ...item, lesson }]
  })
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

/** Prima le domande lasciate a metà; le scadute dalla più vecchia; le altre mescolate. */
export function buildQueue(items: readonly QuestionMatch[], random: () => number = Math.random): QueueItem[] {
  const open = items.filter(item => item.open)
  const rest = items.filter(item => !item.open)
  const due = rest.filter(item => item.due)
  return [...open, ...due, ...shuffled(rest.filter(item => !item.due), random)].map(item => ({
    lessonId: item.lesson_id, questionId: item.question_id, due: item.due, seen: item.seen,
  }))
}

export function presetPool(preset: QuestionPreset, items: readonly QuestionMatch[], lessons: readonly Lesson[]): QuestionPool {
  if (preset.kind === 'chosen') {
    const keys = new Set(preset.keys)
    return { kind: 'custom', position: 1, queue: buildQueue(items.filter(item => keys.has(matchKey(item)))) }
  }
  return {
    kind: preset.kind === 'due' ? 'due' : 'pending',
    position: 1,
    queue: buildQueue(filterQuestions(items, lessons, presetFilters(preset.kind === 'lessons' ? { ...preset, answers: false } : preset))),
  }
}

export type SavedReview = {
  /** Voce della cronologia del browser: ricaricando la pagina si riprende, da un nuovo clic si riparte. */
  entry: string
  pool: QuestionPool
  filters: QuestionFilters
  /** Chiavi scelte a mano, null se vale l'elenco filtrato. */
  selected: string[] | null
  reviewed: string[]
}

const STORAGE_PREFIX = 'rt-domande:'

/** Le domande scelte restano fra pagine e ricarichi; chiudendo RT spariscono (sessionStorage). */
export function readSavedReview(scope: string): SavedReview | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_PREFIX + scope) ?? 'null') as SavedReview | null
    return saved && Array.isArray(saved.pool?.queue) && saved.pool.queue.length > 0 && saved.filters ? saved : null
  } catch { return null }
}

export function saveReview(scope: string, review: SavedReview | null) {
  try {
    if (review) sessionStorage.setItem(STORAGE_PREFIX + scope, JSON.stringify(review))
    else sessionStorage.removeItem(STORAGE_PREFIX + scope)
  } catch { /* Senza sessionStorage il ripasso vale finché la pagina resta aperta. */ }
}
