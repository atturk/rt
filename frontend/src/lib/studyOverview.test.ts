import { heatmapWeeks, lessonRows, segmentsLabel, studySegments, studyTotals, wrongByUnit, wrongRecallPath } from './studyOverview'
import type { Lesson } from './format'

const lesson = (id: number, units: number | null, learned: number, ignored = 0, learning = 0) => ({
  id, folder_name: String(id), path: '', titolo: `L${id}`, materia: '', data: `2026-01-0${id}`, docente: '', argomenti: '', ora: '',
  pending_issues: 0, recall_questions: 4, recall_pending: 2, unit_count: units, study_learned: learned, study_ignored: ignored,
  study_learning: learning, phases: {},
}) as unknown as Lesson

it('conta solo indicatori reali: finite, apprese sulle unità da studiare, domande da fare', () => {
  const totals = studyTotals([lesson(1, 10, 8, 2), lesson(2, 10, 3, 0, 2), lesson(3, null, 0)])
  expect(totals).toMatchObject({ lessons: 3, finished: 1, units: 20, toStudy: 18, learned: 11, learning: 2, ignored: 2, toLearn: 5, pending: 6 })
  expect(totals.percent).toBe(61)
})

it('ordina le lezioni dalla più indietro, finite e senza scaletta in fondo', () => {
  const rows = lessonRows([lesson(1, 10, 10), lesson(2, null, 0), lesson(3, 10, 5), lesson(4, 10, 1)])
  expect(rows.map(row => row.lesson.id)).toEqual([4, 3, 1, 2])
  expect(rows[2].finished).toBe(true)
})

it('griglia annuale da lunedì con livelli sui quartili e i giorni futuri vuoti', () => {
  const { weeks, months } = heatmapWeeks({ today: '2026-12-25', days: [
    { date: '2026-12-25', units: 10, answers: 0 }, { date: '2026-12-24', units: 1, answers: 0 },
    { date: '2026-12-23', units: 0, answers: 3 }, { date: '2026-12-22', units: 2, answers: 3 },
  ] })
  expect(weeks).toHaveLength(53)
  expect(new Date(weeks[0][0].date + 'T12:00').getDay()).toBe(1)
  const last = weeks.at(-1)!
  expect(last.find(cell => cell.date === '2026-12-25')).toMatchObject({ level: 4, future: false })
  expect(last.find(cell => cell.date === '2026-12-24')?.level).toBe(1)
  expect(last.find(cell => cell.date === '2026-12-27')?.future).toBe(true)
  expect(months.length).toBeGreaterThanOrEqual(12)
})

it('ripasso mirato: una lezione con ?domande, più lezioni con le chiavi nella selezione', () => {
  const wrong = [
    { lesson_id: 3, question_id: 'q1', unit_id: 'u1', unit_title: 'A', lesson_title: 'L3', question_text: '', answered_at: null },
    { lesson_id: 3, question_id: 'q2', unit_id: 'u1', unit_title: 'A', lesson_title: 'L3', question_text: '', answered_at: null },
    { lesson_id: 5, question_id: 'q9', unit_id: 'u2', unit_title: 'B', lesson_title: 'L5', question_text: '', answered_at: null },
  ]
  expect(wrongByUnit(wrong).map(group => [group.unitTitle, group.keys.length])).toEqual([['A', 2], ['B', 1]])
  const path = (ids: number[]) => `/recall/selezione/${ids.join(',')}`
  expect(wrongRecallPath(['3:q1', '3:q2'], path)).toBe('/lezioni/3/recall?domande=q1%2Cq2')
  expect(wrongRecallPath(['3:q1', '5:q9'], path)).toBe('/recall/selezione/3,5?domande=3%3Aq1%2C5%3Aq9')
})

it('gli stati personalizzati escono da «in apprendimento», ognuno col suo colore e senza doppi conteggi', () => {
  const statuses = [
    { id: 'carte', nome: 'Carte create', colore: 'text-indigo-500' },
    { id: 'rivedere', nome: 'Da rivedere', colore: 'text-indigo-500' },
    { id: 'vuoto', nome: 'Mai usato', colore: 'text-rose-500' },
  ]
  const a = { ...lesson(1, 18, 6, 0, 12), study_custom: { carte: 12 } } as Lesson
  const b = { ...lesson(2, 10, 2, 1, 5), study_custom: { rivedere: 2, eliminato: 1 } } as Lesson
  const segments = studySegments([a, b], statuses)
  expect(segments.map(seg => [seg.key, seg.count])).toEqual([
    ['appreso', 8], ['in-apprendimento', 3], ['carte', 12], ['rivedere', 2], ['vuoto', 0], ['da-imparare', 2], ['ignorata', 1],
  ])
  expect(segments.reduce((n, seg) => n + seg.count, 0)).toBe(28)
  expect(segmentsLabel(studySegments([a], statuses))).toBe('6 apprese · 12 Carte create · 0 da imparare')
})

it('«Considera come appresa»: lo stato conta fra le apprese ma resta col suo nome e colore', () => {
  const statuses = [
    { id: 'carte', nome: 'Carte create', colore: 'text-indigo-500', appresa: true },
    { id: 'rivedere', nome: 'Da rivedere', colore: 'text-sky-500' },
  ]
  const a = { ...lesson(1, 10, 4, 1, 5), study_custom: { carte: 5 } } as Lesson
  const b = { ...lesson(2, 10, 2, 0, 6), study_custom: { carte: 2, rivedere: 3 } } as Lesson
  const totals = studyTotals([a, b], statuses)
  expect(totals).toMatchObject({ finished: 1, learned: 13, learning: 4, toLearn: 2, toStudy: 19 })
  expect(totals.percent).toBe(68)
  expect(totals.segments.map(seg => seg.key)).toEqual(['appreso', 'carte', 'in-apprendimento', 'rivedere', 'da-imparare', 'ignorata'])
  expect(lessonRows([a, b], statuses).map(row => [row.lesson.id, row.learned, row.finished])).toEqual([[2, 4, false], [1, 9, true]])
})
