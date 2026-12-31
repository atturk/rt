import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'

import { DailyReviewPage } from './DailyReview'

type Queue = { practice: boolean; lessonTitle: string; onAdvance: () => void; onPostpone?: () => void }

const state = vi.hoisted(() => ({ filters: [] as unknown[] }))

vi.mock('@/lib/preferences', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/preferences')>(),
  usePreference: () => [true, vi.fn()],
}))
vi.mock('@/api/hooks', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/hooks')>(),
  useLessons: () => ({
    data: [
      { id: 1, titolo: 'Acidi', materia: 'BIOCHIMICA', docente: 'Rossi', data: '2026-12-01' },
      { id: 2, titolo: 'Forze', materia: 'FISICA', docente: 'Bianchi', data: '2026-12-02' },
    ],
    isPending: false, isError: false, error: null, refetch: vi.fn(),
  }),
}))
vi.mock('@/api/dailyReview', () => ({
  useDailyReview: () => ({
    data: { enabled: true, items: [
      { lesson_id: 1, question_id: 'q1', lesson_title: 'Acidi', materia: 'BIOCHIMICA' },
      { lesson_id: 1, question_id: 'q2', lesson_title: 'Acidi', materia: 'BIOCHIMICA' },
    ] },
    isFetching: false, isFetchedAfterMount: true, error: null, refetch: vi.fn(),
  }),
  usePostponeDailyReview: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  useDailyQuestions: (filters: { outcome: string }) => {
    state.filters.push(filters)
    const item = (lesson_id: number, question_id: string) => ({
      lesson_id, question_id, question_text: question_id, type: 'quiz', unit_id: '1.1', seen: true, due: false, outcome: 'corretta',
    })
    return {
      data: { items: filters.outcome === 'corretta' ? [item(2, 'q9')] : [item(1, 'q1'), item(1, 'q2'), item(2, 'q9')] },
      isPending: false, isError: false, error: null, refetch: vi.fn(),
    }
  },
}))
vi.mock('./LightweightSession', async (importOriginal) => ({
  ...await importOriginal<typeof import('./LightweightSession')>(),
  LightweightSession: ({ dailyQuestionId, dailyQueue }: { dailyQuestionId: string; dailyQueue: Queue }) => (
    <div data-testid="session" data-question={dailyQuestionId} data-practice={dailyQueue.practice} data-postpone={Boolean(dailyQueue.onPostpone)}>
      <button onClick={dailyQueue.onAdvance}>Avanti</button>
    </div>
  ),
}))

beforeEach(() => { state.filters = [] })

function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><DailyReviewPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}

it('pone le domande in scadenza una dopo l’altra', () => {
  open()
  expect(screen.getByText('2 da porre')).toBeTruthy()
  expect(screen.getByTestId('session').dataset).toMatchObject({ question: 'q1', practice: 'false', postpone: 'true' })
  fireEvent.click(screen.getByText('Avanti'))
  expect(screen.getByTestId('session').dataset.question).toBe('q2')
  fireEvent.click(screen.getByText('Avanti'))
  expect(screen.getByTestId('daily-review-empty').textContent).toContain('Hai finito il ripasso di oggi.')
})

it('«Solo filtrate» passa alle domande scelte come esercizio, senza rimando', async () => {
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Apri filtri' }))
  fireEvent.click(screen.getByRole('switch', { name: 'Solo filtrate' }))
  fireEvent.click(screen.getByText('Corrette', { exact: true }))
  await waitFor(() => expect(screen.getByText('1 da porre')).toBeTruthy())
  expect(state.filters.at(-1)).toMatchObject({ outcome: 'corretta' })
  fireEvent.click(screen.getByRole('button', { name: 'Chiudi filtri' }))
  expect(screen.getByTestId('session').dataset).toMatchObject({ question: 'q9', practice: 'true', postpone: 'false' })
})
