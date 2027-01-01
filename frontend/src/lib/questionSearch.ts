import type { Lesson } from './format'
import { lessonSchema } from './lessonSearch'
import type { QuestionMatch } from './questionPool'
import { compileSearch, type CompiledSearch, type SearchSchema } from './searchQuery'
import type { StatusStyle } from './studyOverview'

/** Campi, stati e numeri delle domande; quelli della lezione valgono anche qui, così un solo campo
 *  basta per «materia:pat* is:due». Chi aggiunge una voce la scrive anche nella guida (ricerca.md). */
export function compileQuestionSearch(query: string, lessons: ReadonlyMap<number, Lesson>, typeName: (id: string) => string,
  statuses?: readonly StatusStyle[]): CompiledSearch<QuestionMatch> {
  const lesson = lessonSchema(statuses)
  const ofLesson = <V>(read: (lesson: Lesson) => V, none: V) => (item: QuestionMatch) => {
    const found = lessons.get(item.lesson_id)
    return found ? read(found) : none
  }
  const mapped = <V>(entries: Record<string, (lesson: Lesson) => V>, none: V) =>
    Object.fromEntries(Object.entries(entries).map(([name, read]) => [name, ofLesson(read, none)]))
  const due = (item: QuestionMatch) => item.due
  const unseen = (item: QuestionMatch) => !item.seen
  const schema: SearchSchema<QuestionMatch> = {
    text: item => [item.question_text, ...item.options ?? [], ...item.responses ?? []],
    fields: {
      ...mapped<readonly string[]>(lesson.fields, []),
      domanda: item => [item.question_text],
      alternativa: item => item.options ?? [],
      risposta: item => item.responses ?? [],
      tipo: item => [item.type, typeName(item.type)],
      // Come i sotto-tag di Anki: unità:1 comprende 1.2.
      unita: item => item.unit_ids.flatMap(id => id.split('.').map((_, i, all) => all.slice(0, i + 1).join('.'))),
    },
    dates: mapped(lesson.dates ?? {}, ''),
    is: {
      ...mapped(lesson.is, false),
      scadenza: due,
      due,
      'da-porre': unseen,
      nuova: unseen,
      new: unseen,
      posta: item => item.seen,
      review: item => item.seen,
      sbagliata: item => item.outcome === 'sbagliata',
      corretta: item => item.outcome === 'corretta',
    },
    prop: { ...mapped<number | null | undefined>(lesson.prop, null), risposte: item => item.answers },
    rated: item => item.answered_on,
  }
  return compileSearch(query, schema)
}
