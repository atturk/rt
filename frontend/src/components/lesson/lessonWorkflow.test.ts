import type { Schemas } from '@/api/client'
import { isRewriting, liveRewrite } from './lessonWorkflow'

export const outline: Schemas['Outline'] = { lesson_title: 'Lezione', approved: true, timer_suspended: false, macro_sections: [
  { id: '1', title: 'Sezione', units: ['1.1', '1.2', '1.3'].map((id) => ({ id, title: `Unità ${id}`, key_concepts: [], start_segment_id: 's1', end_segment_id: 's2' })) },
] }
const document: Schemas['LessonDocument'] = { markdown: '## 1. Sezione\n### 1.1 Prima\n00:00\nTesto nuovo.\n### 1.2 Seconda\n00:20\nTesto vecchio.\n### 1.3 Terza\n00:30\nTesto vecchio.', html: '', final: false, pending: false, sections: ['1.1', '1.2', '1.3'].map((unit_id) => ({ unit_id, title: unit_id, start_segment_id: 's1', end_segment_id: 's2' })) }
const job: Schemas['Job'] = { id: 'j', type: 'run_pipeline', state: 'running', attempts: 1, cancel_requested: false, dismissed: false, payload: {}, progress: { phase: 'rewrite', unit_id: '1.2', current: 2, total: 3 } }

it('mostra i checkpoint precedenti, lo scheletro corrente e i titoli in attesa senza testo vecchio', () => {
  const live = liveRewrite(outline, document, job)
  expect(live.tasks).toEqual({ '1.1': 'done', '1.2': 'working', '1.3': 'waiting' })
  expect(live.document.markdown).toContain('Testo nuovo.')
  expect(live.document.markdown).toContain('00:00')
  expect(live.document.markdown).not.toContain('Testo vecchio.')
  expect(live.document.sections.map((s) => s.unit_id)).toEqual(['1.1'])
})
it('rende i titoli anche prima del primo checkpoint e mantiene il resto per un job di una sola unità', () => {
  expect(liveRewrite(outline, undefined, job).tasks).toEqual({ '1.1': 'waiting', '1.2': 'working', '1.3': 'waiting' })
  expect(liveRewrite(outline, document, { ...job, type: 'rewrite_unit' }).tasks['1.3']).toBe('done')
})
it('passa al documento completo alla fine della rielaborazione, mentre altri job restano attivi', () => {
  expect(isRewriting(job, false)).toBe(true)
  expect(isRewriting({ ...job, progress: { phase: 'rewrite', completed: true } }, true)).toBe(false)
  expect(isRewriting({ ...job, type: 'unit_relevance', progress: { phase: 'unit_relevance' } }, true)).toBe(false)
  expect(isRewriting({ ...job, state: 'succeeded' }, true)).toBe(false)
})

it('con tracks.rewrite usa running_units (anche in più capitoli) e done_units, ignorando testi vecchi', () => {
  const multiOutline: Schemas['Outline'] = {
    lesson_title: 'Lezione',
    approved: true,
    timer_suspended: false,
    macro_sections: [
      { id: '1', title: 'Cap 1', units: ['1.1', '1.2'].map((id) => ({ id, title: `Unità ${id}`, key_concepts: [], start_segment_id: 's1', end_segment_id: 's2' })) },
      { id: '2', title: 'Cap 2', units: ['2.1', '2.2'].map((id) => ({ id, title: `Unità ${id}`, key_concepts: [], start_segment_id: 's3', end_segment_id: 's4' })) },
    ],
  }
  const oldDoc: Schemas['LessonDocument'] = {
    markdown: '## 1. Cap 1\n### 1.1 Prima\nTesto nuovo 1.1\n### 1.2 Seconda\nTesto vecchio 1.2\n## 2. Cap 2\n### 2.1 Terza\nTesto vecchio 2.1\n### 2.2 Quarta\nTesto vecchio 2.2',
    html: '',
    final: false,
    pending: false,
    sections: ['1.1', '1.2', '2.1', '2.2'].map((unit_id) => ({ unit_id, title: unit_id, start_segment_id: 's1', end_segment_id: 's2' })),
  }
  const parallelJob: Schemas['Job'] = {
    id: 'j-macro',
    type: 'run_pipeline',
    state: 'running',
    attempts: 1,
    cancel_requested: false,
    dismissed: false,
    payload: { options: { force: true } },
    progress: {
      phase: 'rewrite',
      current: 1,
      total: 4,
      unit_id: '2.1',
      tracks: {
        rewrite: { label: 'Rielaborazione', current: 1, total: 4, state: 'running', running_units: ['1.2', '2.1'], done_units: ['1.1'] },
      },
    },
  }
  const live = liveRewrite(multiOutline, oldDoc, parallelJob)
  expect(live.tasks).toEqual({ '1.1': 'done', '1.2': 'working', '2.1': 'working', '2.2': 'waiting' })
  expect(live.document.markdown).toContain('Testo nuovo 1.1')
  expect(live.document.markdown).not.toContain('Testo vecchio 2.2')
  expect(live.document.sections.map((s) => s.unit_id)).toEqual(['1.1'])
})
