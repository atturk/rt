import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'

import RecallReview from './RecallReview'

vi.mock('@/api/hooks', () => ({
  useLesson: () => ({}),
  useIssues: () => ({ data: { items: [
    { issue: { id: 'sci_1', unit_id: '1.3', reason: 'Controlla la definizione nel trascritto.' } },
    { issue: { id: 'sci_2', reason: 'Verifica il riferimento.' } },
  ] } }),
}))

vi.mock('@/api/recall', () => ({
  useStudyLesson: () => ({ data: { units: [{ id: '1.1', title: 'Introduzione' }] } }),
  useRecallHistory: () => ({ data: {
    questions: [{ id: 'q1', unit_ids: ['1.3'], question_text: 'Qual è la definizione?' }],
    answers: [{ question_id: 'q1', answer_text: '[Non lo so]', outcome: 'sbagliata' }],
  } }),
}))

it('mostra risposte e dubbi senza un paragrafo disponibile, senza proporne la rilettura', () => {
  render(
    <MemoryRouter>
      <RecallReview lessonIds={[1]} questionIds={new Map([[1, new Set(['q1'])]])}
        onBack={vi.fn()} onFinish={vi.fn()} closing={false} error={null} onDismissError={vi.fn()} />
    </MemoryRouter>,
  )
  expect(screen.getByRole('heading', { name: 'Unità 1.3 non disponibile' })).toBeVisible()
  expect(screen.getByText('Qual è la definizione?')).toBeVisible()
  expect(screen.getByText('Controlla la definizione nel trascritto.')).toBeVisible()
  expect(screen.getByText('Verifica il riferimento.')).toBeVisible()
  expect(screen.queryByRole('link', { name: /Rileggi il paragrafo/ })).not.toBeInTheDocument()
  expect(screen.queryByText('Nessun punto da rivedere.')).not.toBeInTheDocument()
})
