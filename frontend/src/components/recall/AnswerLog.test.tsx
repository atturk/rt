import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as recallApi from '@/api/recall'
import { AnswerLog } from './AnswerLog'

vi.mock('@/api/recall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/recall')>()
  return {
    ...actual,
    useRecallHistory: vi.fn(),
  }
})

describe('AnswerLog', () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  function renderPage() {
    return render(
      <QueryClientProvider client={queryClient}><AnswerLog lessonId={42} questionId="q1" /></QueryClientProvider>,
    )
  }

  it('mostra lo stato vuoto se non ci sono risposte', () => {
    vi.mocked(recallApi.useRecallHistory).mockReturnValue({
      data: { questions: [], answers: [] },
      isPending: false,
    } as never)

    renderPage()
    expect(screen.getByTestId('empty-answers')).toHaveTextContent('Nessuna risposta.')
  })

  it('mostra i soli tentativi della domanda, dal più recente', () => {
    vi.mocked(recallApi.useRecallHistory).mockReturnValue({
      data: {
        questions: [
          { id: 'q1', question_text: 'Domanda 1', type: 'mirata', unit_ids: ['1.1'], status: 'answered' },
          { id: 'q2', question_text: 'Domanda 2', type: 'quiz', unit_ids: ['1.2'], status: 'answered' },
        ],
        answers: [
          {
            attempt_id: 'a1_old',
            question_id: 'q1',
            answer_text: 'Primo tentativo domanda 1',
            outcome: 'sbagliata',
            answered_at: '2026-10-01T10:00:00Z',
            evaluation: 'Non corretta.',
          },
          {
            attempt_id: 'a1_new',
            question_id: 'q1',
            answer_text: 'Secondo tentativo domanda 1',
            outcome: 'corretta',
            answered_at: '2026-10-02T12:00:00Z',
            evaluation: 'Esatto!',
          },
          {
            attempt_id: 'a2',
            question_id: 'q2',
            answer_text: 'Risposta domanda 2',
            outcome: 'parziale',
            answered_at: '2026-10-02T11:00:00Z',
            evaluation: 'Incompleta.',
          },
        ],
      },
      isPending: false,
    } as never)

    renderPage()

    // Solo i tentativi di q1, il più recente in alto.
    const rows = screen.getAllByTestId('answer-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Secondo tentativo domanda 1')
    expect(rows[1]).toHaveTextContent('Primo tentativo domanda 1')
  })

  it('espande la valutazione al clic sulla riga del tentativo', () => {
    vi.mocked(recallApi.useRecallHistory).mockReturnValue({
      data: {
        questions: [
          { id: 'q1', question_text: 'Domanda 1', type: 'mirata', unit_ids: ['1.1'], status: 'answered' },
        ],
        answers: [
          {
            attempt_id: 'a1',
            question_id: 'q1',
            answer_text: 'La mia risposta',
            outcome: 'corretta',
            answered_at: '2026-10-02T10:00:00Z',
            evaluation: 'Spiegazione dettagliata della correzione.',
          },
        ],
      },
      isPending: false,
    } as never)

    renderPage()

    expect(screen.queryByTestId('answer-evaluation')).not.toBeInTheDocument()

    // Clic sulla riga
    fireEvent.click(screen.getByTestId('answer-row'))
    expect(screen.getByTestId('answer-evaluation')).toBeInTheDocument()
    expect(screen.getByTestId('answer-evaluation')).toHaveTextContent('Spiegazione dettagliata della correzione.')

    // Clic per richiudere
    fireEvent.click(screen.getByTestId('answer-row'))
    expect(screen.queryByTestId('answer-evaluation')).not.toBeInTheDocument()
  })

})
