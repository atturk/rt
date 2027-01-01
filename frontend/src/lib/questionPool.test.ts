import { describe, expect, it } from 'vitest'

import type { Lesson } from './format'
import {
  ALL_QUESTIONS, buildQueue, chosenReviewPath, filterQuestions, itemKey, lessonAnswersPath, lessonsReviewPath, matchKey, presetFilters,
  presetFromParams, presetPool, resumedReview, type QuestionMatch, type QuestionPreset, type SavedReview,
} from './questionPool'

const lesson = (id: number, titolo: string, data = '2026-12-01') => ({ id, titolo, materia: 'FISICA', docente: 'Rossi', data }) as Lesson
const lessons = [lesson(1, 'Forze'), lesson(2, 'Onde', '2026-12-02')]
const item = (lesson_id: number, question_id: string, extra: Partial<QuestionMatch> = {}) => ({
  lesson_id, question_id, question_text: question_id, type: 'quiz', unit_ids: ['1.1'], seen: false, due: false, open: false, outcome: null,
  answers: 0, excluded: false, ...extra,
}) as QuestionMatch
const keys = (items: QuestionMatch[]) => items.map(matchKey)
const params = (path: string) => new URLSearchParams(path.split('?')[1])

describe('indirizzi', () => {
  it('ogni ingresso si rilegge come è stato scritto', () => {
    expect(presetFromParams(params('/domande'))).toEqual({ kind: 'due' })
    expect(presetFromParams(params(lessonsReviewPath([7, 3, 7])))).toEqual({ kind: 'lessons', lessonIds: [3, 7], answers: false })
    expect(presetFromParams(params(lessonAnswersPath(3)))).toEqual({ kind: 'lessons', lessonIds: [3], answers: true })
    expect(presetFromParams(params(chosenReviewPath(['3:q1', '4:q2'])))).toEqual({ kind: 'chosen', keys: ['3:q1', '4:q2'] })
    expect(presetFromParams(params('/domande?domande=rotto&lezioni=x'))).toEqual({ kind: 'due' })
  })
})

describe('filtri', () => {
  const items = [
    item(1, 'a'), item(1, 'b', { seen: true, outcome: 'sbagliata', due: true }), item(1, 'c', { unit_ids: ['1.2'], type: 'vasta' }),
    item(1, 'd', { excluded: true }), item(2, 'e', { type: 'codice' }),
  ]
  const filter = (change: object) => keys(filterQuestions(items, lessons, { ...ALL_QUESTIONS, ...change }))

  it('lezione, data, unità, tipi, stato, scadenza ed esito', () => {
    expect(filter({})).toEqual(['1:a', '1:b', '1:c', '2:e'])
    expect(filter({ lesson: 'onde' })).toEqual(['2:e'])
    expect(filter({ lessonIds: [1] })).toEqual(['1:a', '1:b', '1:c'])
    expect(filter({ date: '2026-12-02' })).toEqual(['2:e'])
    expect(filter({ types: ['vasta', 'codice'] })).toEqual(['1:c', '2:e'])
    expect(filter({ visibility: 'unseen' })).toEqual(['1:a', '1:c', '2:e'])
    expect(filter({ schedule: 'due' })).toEqual(['1:b'])
    expect(filter({ outcome: 'sbagliata' })).toEqual(['1:b'])
  })

  it('un’unità esclusa torna solo scegliendola', () => {
    expect(filter({ lessonIds: [1], unit: '1.1' })).toEqual(['1:a', '1:b', '1:d'])
  })

  it('la ricerca nel testo usa le chiavi trovate dal server', () => {
    expect(keys(filterQuestions(items, lessons, ALL_QUESTIONS, new Set(['2:e'])))).toEqual(['2:e'])
  })
})

describe('prime domande', () => {
  it('prima quelle a metà, poi le scadute nell’ordine ricevuto, poi le altre mescolate', () => {
    const queue = buildQueue([item(1, 'd1', { due: true }), item(1, 'd2', { due: true }), item(1, 'x'), item(1, 'y'), item(1, 'o', { open: true })], undefined, () => 0)
    expect(queue.map(itemKey)).toEqual(['1:o', '1:d1', '1:d2', '1:y', '1:x'])
  })

  it('ordine per lezione e numero di domande', () => {
    const lessons = [{ id: 1, data: '2026-12-09', ora: '' }, { id: 2, data: '2026-12-01', ora: '' }] as never
    const items = [item(1, 'a', { unit_ids: ['1.10'] }), item(1, 'b', { unit_ids: ['1.2'] }), item(2, 'c', { unit_ids: ['3.1'] })]
    expect(buildQueue(items, { order: 'lezione', limit: 0, lessons }).map(entry => entry.questionId)).toEqual(['c', 'b', 'a'])
    expect(buildQueue(items, { order: 'lezione', limit: 2, lessons })).toHaveLength(2)
  })

  it('dall’unità le vaste restano fuori, dalla lezione no; dalle risposte si ripassa quel che manca', () => {
    const items = [item(1, 'a'), item(1, 'v', { type: 'vasta' }), item(1, 's', { seen: true })]
    const unit: QuestionPreset = { kind: 'unit', lessonId: 1, unitId: '1.1', types: ['quiz', 'mirata'] }
    expect(presetPool(unit, items, lessons).queue.map(itemKey)).toEqual(['1:a'])
    const answers: QuestionPreset = { kind: 'lessons', lessonIds: [1], answers: true }
    expect(presetFilters(answers).visibility).toBe('seen')
    expect(presetPool(answers, items, lessons).queue.map(itemKey).sort()).toEqual(['1:a', '1:v'])
  })
})

describe('ripasso ripreso', () => {
  const question = (questionId: string) => ({ lessonId: 1, questionId, due: false, seen: false })
  const review = (change: Partial<SavedReview> = {}, kind: SavedReview['pool']['kind'] = 'custom'): SavedReview => ({
    id: 'r', preset: { kind: 'due' }, day: '2027-01-01', entry: 'k', filters: ALL_QUESTIONS, selected: null, reviewed: [],
    pool: { kind, position: 9, queue: [question('a')] }, ...change,
  })
  const page = (change: object = {}) => ({ preset: { kind: 'due' } as QuestionPreset, entry: 'k', client: 'pc', day: '2027-01-01', unit: false, ...change })
  const lesson: QuestionPreset = { kind: 'lessons', lessonIds: [1], answers: false }

  it('le domande scelte si riprendono dalla barra, da ogni dispositivo', () => {
    expect(resumedReview({ client: 'pc', review: review() }, page({ entry: 'altro' }))?.pool.position).toBe(9)
    expect(resumedReview({ client: 'tablet', review: review({ preset: lesson }) }, page())).not.toBeNull()
    expect(resumedReview({ client: 'tablet', review: review() }, page({ preset: lesson }))).toBeNull()
    expect(resumedReview(undefined, page())).toBeNull()
    expect(resumedReview({ client: 'pc', review: review({ pool: { kind: 'custom', position: 1, queue: [] } }) }, page())).toBeNull()
  })

  it('quelle del giorno e della lezione continuano altrove; qui un nuovo clic riparte, ricaricando no', () => {
    const due = review({}, 'due')
    expect(resumedReview({ client: 'tablet', review: due }, page({ entry: 'altro' }))).toBe(due)
    expect(resumedReview({ client: 'pc', review: due }, page())).toBe(due)
    expect(resumedReview({ client: 'pc', review: due }, page({ entry: 'altro' }))).toBeNull()
    expect(resumedReview({ client: 'tablet', review: due }, page({ day: '2027-01-02' }))).toBeNull()
    expect(resumedReview({ client: 'tablet', review: review({ preset: lesson }, 'pending') }, page({ preset: lesson }))).not.toBeNull()
  })

  it('una risposta in valutazione torna davanti solo dove è stata inviata', () => {
    const sent = review({ evaluating: question('b') })
    expect(resumedReview({ client: 'pc', review: sent }, page())?.pool).toMatchObject({ position: 8, queue: [{ questionId: 'b' }, { questionId: 'a' }] })
    expect(resumedReview({ client: 'tablet', review: sent }, page())?.pool).toMatchObject({ position: 9, queue: [{ questionId: 'a' }] })
  })
})
