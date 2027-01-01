import { lessonTitle, type Lesson } from './format'
import { lessonStatus } from './lessonsPage'
import { compileSearch, type SearchSchema } from './searchQuery'
import { learnedOf, lessonFinished, type StatusStyle } from './studyOverview'

/** Filtri degli elenchi di lezioni (dashboard, Recall, Immagini, Review), tenuti nell'URL. */
export type LessonListFilters = { q: string; materia: string; state: string }

const MONTHS = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre',
]

/** Le forme in cui si può cercare una data ISO: 2026-09-26, 26/09/2026, 26-09-2026, 26.09.2026,
 * 26/9/2026 e 26 settembre 2026. Una data in altro formato resta com'è. */
export function dateForms(date: string): string[] {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date.trim())
  if (!m) return date ? [date] : []
  const [, y, mm, dd] = m
  const d = String(Number(dd))
  const mo = String(Number(mm))
  const month = MONTHS[Number(mm) - 1]
  return [
    `${y}-${mm}-${dd}`,
    `${dd}/${mm}/${y}`,
    `${dd}-${mm}-${y}`,
    `${dd}.${mm}.${y}`,
    `${d}/${mo}/${y}`,
    month ? `${d} ${month} ${y}` : '',
  ].filter(Boolean)
}

const filled = (values: readonly (string | null | undefined)[]) => values.filter((value): value is string => Boolean(value?.trim()))
/** Il valore intero e le sue parti: «Ferri, Rossi» si trova anche con docente:rossi. */
const parts = (value: string | null | undefined, separator: RegExp) =>
  filled([value, ...(value ?? '').split(separator).map(part => part.trim())])

/** data: accetta le forme intere e anche solo mese o anno. */
function dateValues(date: string): string[] {
  const m = /^(\d{4})-(\d{2})/.exec(date)
  const month = m && MONTHS[Number(m[2]) - 1]
  return [...dateForms(date), ...(m && month ? [`${m[1]}-${m[2]}`, m[1], month, `${month} ${m[1]}`] : [])]
}

/** Cosa si può cercare di una lezione. Chi aggiunge una voce la scrive anche nella guida (ricerca.md). */
export function lessonSchema(statuses: readonly StatusStyle[] = []): SearchSchema<Lesson> {
  const teacher = (lesson: Lesson) => lesson.is_sample ? '' : lesson.docente ?? ''
  const subject = (lesson: Lesson) => lesson.is_sample ? 'Esempio' : lesson.materia
  const topics = (lesson: Lesson) => parts(lesson.argomenti, /[,;\n]/)
  const started = (lesson: Lesson) => (lesson.study_learned ?? 0) + (lesson.study_learning ?? 0) > 0
  const status = (wanted: string) => (lesson: Lesson) => lessonStatus(lesson, false) === wanted
  const isNew = (lesson: Lesson) => !started(lesson)
  return {
    text: lesson => [lessonTitle(lesson), lesson.titolo, lesson.argomenti, subject(lesson), teacher(lesson), ...dateForms(lesson.data)],
    fields: {
      materia: lesson => filled([subject(lesson)]),
      docente: lesson => parts(teacher(lesson), /[,;/&]|\s+e\s+/),
      titolo: lesson => filled([lessonTitle(lesson), lesson.titolo]),
      argomenti: topics,
      argomento: topics,
      data: lesson => dateValues(lesson.data),
    },
    dates: { data: lesson => lesson.data.slice(0, 10) },
    is: {
      pronta: status('pronta'),
      'da-verificare': status('da-verificare'),
      'da-completare': status('da-completare'),
      errore: status('errore'),
      nuova: isNew,
      new: isNew,
      iniziata: lesson => started(lesson) && !lessonFinished(lesson, statuses),
      finita: lesson => lessonFinished(lesson, statuses),
    },
    prop: {
      unita: lesson => lesson.unit_count,
      apprese: lesson => lesson.unit_count == null ? null : learnedOf(lesson, statuses),
      domande: lesson => lesson.recall_questions,
      'da-porre': lesson => lesson.recall_pending,
      media: lesson => lesson.media_count,
      durata: lesson => lesson.duration_seconds == null ? null : lesson.duration_seconds / 60,
      costo: lesson => lesson.cost_usd,
    },
    rated: lesson => localDay(lesson.study_last_at),
  }
}

/** Il giorno di un istante, nell'ora di questo computer. */
function localDay(at: string | null | undefined): string | null {
  const date = at ? new Date(at) : null
  if (!date || Number.isNaN(date.getTime())) return null
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export const compileLessonSearch = (query: string, statuses?: readonly StatusStyle[]) => compileSearch(query, lessonSchema(statuses))

export function matchesQuery(lesson: Lesson, query: string, statuses?: readonly StatusStyle[]): boolean {
  return compileLessonSearch(query, statuses).test(lesson)
}

/** Filtro lato client sull'elenco completo già caricato (GET /lessons senza parametri). */
export function filterLessons(lessons: Lesson[], filters: Partial<LessonListFilters>, statuses?: readonly StatusStyle[]): Lesson[] {
  const search = compileLessonSearch(filters.q ?? '', statuses)
  return lessons.filter(
    (l) =>
      (!filters.materia || (!l.is_sample && l.materia === filters.materia)) &&
      (!filters.state || l.state === filters.state) &&
      search.test(l),
  )
}
