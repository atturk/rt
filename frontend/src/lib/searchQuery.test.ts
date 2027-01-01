import { describe, expect, it } from 'vitest'

import type { Lesson } from './format'
import { compileLessonSearch } from './lessonSearch'
import type { QuestionMatch } from './questionPool'
import { compileQuestionSearch } from './questionSearch'

const lesson = (id: number, over: Partial<Lesson>): Lesson => ({
  id, folder_name: '', path: '', data: '2026-10-28', ora: '', materia: 'PATOLOGIA GENERALE 2', docente: 'Ferri', titolo: 'Lipoproteine', argomenti: '',
  state: 'completato', phases: { build: 'VALID' }, pending_issues: 0, unit_count: 10, study_learned: 0, study_learning: 0, study_ignored: 0,
  recall_questions: 0, recall_pending: 0, media_count: 0, ...over,
}) as Lesson

const lessons = [
  lesson(1, { titolo: 'Metabolismo delle lipoproteine: trasporto dell’LDL (a)', argomenti: 'Colesterolo, Dislipidemie', recall_questions: 64, study_learned: 10 }),
  lesson(2, { titolo: 'Diabete mellito', data: '2026-10-22', docente: 'Ferrino', study_learning: 2, duration_seconds: 5400 }),
  lesson(3, { titolo: 'Il rene', materia: 'FISIOLOGIA', docente: 'Rossi, Ferri', data: '2026-11-03', pending_issues: 2 }),
  lesson(4, { titolo: 'Plesso brachiale', materia: 'ANATOMIA', docente: '', data: '2026-09-26' }),
]
const find = (query: string) => { const search = compileLessonSearch(query); return lessons.filter(search.test).map(({ id }) => id) }

describe('ricerca come nel browser di Anki', () => {
  it.each<[string, number[]]>([
    // la ricerca chiesta, con ogni tipo di virgolette
    ['docente:"ferri" materia:pat*', [1]], ['docente:”ferri” materia:pat*', [1]], ['docente:“ferri″ materia:pat*', [1]], ['"docente:ferri" materia:pat*', [1]],
    // campi: valore intero, jolly, vuoto e non vuoto
    ['docente:ferri', [1, 3]], ['docente:ferr*', [1, 2, 3]], ['docente:ferri__', [2]], ['docente:', [4]], ['docente:_*', [1, 2, 3]], ['materia:patologia', []],
    ['materia:"patologia generale 2"', [1, 2]], ['titolo:*diabete*', [2]], ['argomenti:dislipidemie', [1]], ['docente:re:^ros', [3]],
    // AND, or, negazione, parentesi
    ['ferri rene', [3]], ['rene or diabete', [2, 3]], ['-ferri', [4]], ['-docente:ferri', [2, 4]], ['ferri (rene or diabete)', [2, 3]], ['-(rene or diabete)', [1, 4]],
    ['plesso or ferri rene', [3, 4]], ['ferri and rene', [3]],
    // frasi, jolly nel testo, parole intere, espressioni
    ['"plesso brachiale"', [4]], ['"brachiale plesso"', []], ['d_abete', [2]], ['lipo*trasporto', [1]], ['w:ferri', [1, 3]], ['w:ferr*', [1, 2, 3]], ['re:ren[ei]', [3]], ['"re:(diabete|rene)"', [2, 3]], ['nc:diabetè', [2]],
    ['\\*', []], ['"dell\'ldl"', [1]],
    // date
    ['data:28/10/2026', [1]], ['data:2026-10', [1, 2]], ['data:ottobre', [1, 2]], ['data:>=28/10/2026', [1, 3]], ['data:<2026-10-01', [4]], ['26/09', [4]],
    // stati e numeri
    ['is:finita', [1]], ['is:iniziata', [2]], ['is:nuova', [3, 4]], ['is:da-verificare', [3]], ['prop:domande>0', [1]], ['prop:durata>=90', [2]], ['prop:unità=10 is:new', [3, 4]],
    // a metà mentre si scrive, e titoli incollati
    ['', [1, 2, 3, 4]], ['(rene', [3]], ['rene or', [3]], ['rene)', [3]], ['docente:"ferri', [1, 3]], ['lipoproteine: trasporto', [1]], ['LDL (a)', [1]], ['"re:("', []],
  ])('%s', (query, ids) => expect(find(query)).toEqual(ids))

  it('dice i filtri che non esistono', () => {
    expect(compileLessonSearch('docnte:ferri is:boh prop:peso>1 11:30 docente:rossi').unknown).toEqual(['docnte:', 'is:boh', 'prop:peso>1'])
  })

  it('cerca le domande anche per campi della lezione, risposte ed esito', () => {
    const question = (question_id: string, over: Partial<QuestionMatch>): QuestionMatch => ({
      question_id, lesson_id: 1, question_text: 'Che cosa trasporta l’LDL?', type: 'quiz', unit_ids: ['1.2'], due: false, seen: false, open: false,
      answers: 0, excluded: false, outcome: null, options: [], responses: [], ...over,
    })
    const today = new Date()
    const day = (ago: number) => { const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ago); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
    const questions = [
      question('a', { options: ['Colesterolo', 'Glucosio'] }),
      question('b', { type: 'esa', lesson_id: 3, unit_ids: ['10.1'], seen: true, due: true, outcome: 'sbagliata', answers: 3, responses: ['Il sodio'], answered_on: day(6) }),
      question('c', { type: 'vasta', lesson_id: 2, unit_ids: ['1'], seen: true, outcome: 'corretta', answers: 1, responses: ['L’insulina'], answered_on: day(0) }),
    ]
    const byId = new Map(lessons.map(item => [item.id, item]))
    const ask = (query: string) => questions.filter(compileQuestionSearch(query, byId, id => id === 'esa' ? 'Esercizio' : id).test).map(item => item.question_id)
    for (const [query, ids] of Object.entries({
      'glucosio': ['a'], 'alternativa:gluc*': ['a'], 'risposta:*sodio': ['b'], 'risposta:': ['a'], 'materia:pat*': ['a', 'c'], 'docente:rossi is:due': ['b'],
      'tipo:esercizio': ['b'], 'tipo:quiz or tipo:vasta': ['a', 'c'], 'unità:1': ['a', 'c'], 'unità:1.2': ['a'], 'is:sbagliata': ['b'], 'is:da-porre': ['a'],
      'rated:1': ['c'], 'rated:6': ['c'], 'rated:7': ['b', 'c'], 'prop:risposte>2': ['b'], 'ferri': [], 'is:iniziata': ['c'],
    })) expect(ask(query), query).toEqual(ids)
  })
})
