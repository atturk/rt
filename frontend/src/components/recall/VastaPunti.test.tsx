import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LightweightSession } from './LightweightSession'
import { PointsBox } from './PointsBox'
import { VastaFinalCard, VastaIntermediateThread } from './VastaColloquium'

vi.mock('@/api/recallRules', () => ({ useRecallRules: () => ({ data: { votes_enabled: true } }) }))

const mockNextMutateAsync = vi.fn()
const mockSubjectNextMutateAsync = vi.fn()
const mockAnswerMutateAsync = vi.fn()
const mockPointsOpenedMutate = vi.fn()
const mockSeenMutateAsync = vi.fn().mockResolvedValue({})
const mockHistoryRefetch = vi.fn()

vi.mock('@/components/JobProgress', () => ({
  JobProgress: ({ label, onFinished }: { label: string; onFinished: (state: string) => void }) => (
    <button type="button" onClick={() => onFinished('succeeded')}>{label}</button>
  ),
}))

vi.mock('@/api/hooks', () => ({
  useLesson: vi.fn(() => ({
    data: { id: 1, materia: 'Patologia', titolo: 'Danno cellulare' },
  })),
  useLessons: vi.fn(() => ({ data: [] })),
  useIssues: vi.fn(() => ({ data: { items: [], pending: 0 } })),
}))

vi.mock('@/api/recall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/recall')>()
  return {
    ...actual,
    useRecallTypes: () => ({ data: actual.BASE_RECALL_TYPES }),
    recallKeys: { all: (id: number) => ['recall', id] },
    useStudyLesson: () => ({ data: { suggestions: false } }),
    useGenerateRecall: () => ({ mutate: vi.fn(), isPending: false }),
    useRecallOverview: () => ({ data: { questions: { vasta: { pending: 3 } } } }),
    useRecallQuestions: () => ({ data: { questions: [] } }),
    useRecallHistory: () => ({ data: { answers: [] }, refetch: mockHistoryRefetch }),
    useSubjectRecall: () => ({ data: { lessons: [] } }),
    useNextQuestion: () => ({ mutateAsync: mockNextMutateAsync, isPending: false }),
    useSubjectNext: () => ({ mutateAsync: mockSubjectNextMutateAsync, isPending: false }),
    useAnswerSeen: () => ({ mutateAsync: mockSeenMutateAsync }),
    usePointsOpened: () => ({ mutate: mockPointsOpenedMutate }),
    useAnswer: () => ({ mutateAsync: mockAnswerMutateAsync, isPending: false }),
    useVote: () => ({ mutate: vi.fn(), isPending: false }),
    useRegenerateQuestion: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useSkip: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useEndSession: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useSubjectEnd: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useRestorable: () => ({ data: { asked: 0, wrong: 0 } }),
    useRestoreQuestions: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  }
})

const VASTA_Q = {
  id: 'v1',
  type: 'vasta',
  status: 'pending',
  unit_ids: ['1.1', '1.2'],
  question_text: 'Discuti le risposte adattive della cellula.',
  punti: ['Ipertrofia', 'Iperplasia', 'Atrofia', 'Metaplasia'],
}

function renderSession(lessonId: number | undefined = 1, selectionIds?: number[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <LightweightSession lessonId={lessonId} selectionIds={selectionIds} />
      </BrowserRouter>
    </QueryClientProvider>,
  )
}

describe('Vasta con punti da toccare', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.setItem('rt-recall-last-type', 'vasta')
    mockNextMutateAsync.mockResolvedValue(VASTA_Q)
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
  })

  it('PointsBox chiuso di default, si apre e registra points-opened una sola volta', () => {
    const onFirstOpen = vi.fn()
    render(<PointsBox points={['Ipertrofia', 'Iperplasia', 'Atrofia']} onFirstOpen={onFirstOpen} />)
    const toggle = screen.getByTestId('points-box-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('points-box-content')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('points-box-content')).toBeInTheDocument()
    expect(screen.getByText('Ipertrofia')).toBeInTheDocument()
    expect(onFirstOpen).toHaveBeenCalledTimes(1)

    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(onFirstOpen).toHaveBeenCalledTimes(1)
  })

  it('testo domanda non giustificato e riga meta con titolo lezione solo in multi-lezione', async () => {
    renderSession(1)
    const qText = await screen.findByTestId('recall-question-text')
    expect(qText).not.toHaveClass('text-justify')
    expect(qText).not.toHaveClass('hyphens-auto')
    const metaSingle = screen.getByTestId('recall-question-meta')
    expect(metaSingle.textContent).toBe('VASTA · unità 1.1, 1.2 · domanda 1')
    expect(screen.queryByTestId('question-lesson-title')).toBeNull()

    cleanup()
    mockSubjectNextMutateAsync.mockResolvedValue({
      lesson_id: 2,
      lesson_title: 'Infiammazione acuta e cronica molto lunga',
      question: { ...VASTA_Q, lesson_title: 'Infiammazione acuta e cronica molto lunga' },
    })
    renderSession(undefined, [1, 2])
    const titleEl = await screen.findByTestId('question-lesson-title')
    expect(titleEl).toHaveClass('truncate')
    expect(titleEl).toHaveTextContent('Infiammazione acuta e cronica molto lunga')
  })

  it('scheda intermedia mostra stati covered/missing, errori, e scompare PointsBox dopo giro 1', async () => {
    mockAnswerMutateAsync.mockResolvedValue({ job: { job_id: 'j-r1' } })
    mockHistoryRefetch.mockResolvedValue({
      data: {
        answers: [{
          question_id: 'v1',
          answer_text: 'Parlo di ipertrofia e iperplasia.',
          points_covered: [0, 1],
          points_unknown: [],
          rounds: [{
            answer_text: 'Parlo di ipertrofia e iperplasia.',
            is_voice: false,
            dont_know: false,
            covered: [0, 1],
            errors: ['Hai confuso iperplasia con ipertrofia nel miocardio.'],
            at: '2026-12-10T10:00:00',
          }],
        }],
      },
    })
    renderSession(1)
    await screen.findByTestId('points-box-toggle')
    fireEvent.click(screen.getByTestId('points-box-toggle'))
    expect(mockPointsOpenedMutate).toHaveBeenCalledTimes(1)

    fireEvent.change(screen.getByLabelText('Risposta scritta'), { target: { value: 'Parlo di ipertrofia e iperplasia.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }))
    await waitFor(() => expect(mockAnswerMutateAsync).toHaveBeenCalledWith({
      questionId: 'v1',
      answer: 'Parlo di ipertrofia e iperplasia.',
      round: 1,
    }))
    fireEvent.click(await screen.findByRole('button', { name: 'Valutazione della risposta' }))

    expect(await screen.findByTestId('vasta-intermediate-card')).toBeInTheDocument()
    expect(screen.queryByTestId('points-box')).toBeNull()
    expect(screen.getByText('Mancano 2 punti')).toBeInTheDocument()
    expect(screen.getByText('2 di 4')).toBeInTheDocument()
    expect(screen.getByText('Hai confuso iperplasia con ipertrofia nel miocardio.')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Completa la tua risposta…')).toBeInTheDocument()

    const items = screen.getByTestId('points-stepper').querySelectorAll('li')
    expect(items[0]).toHaveAttribute('data-point-status', 'covered')
    expect(items[1]).toHaveAttribute('data-point-status', 'covered')
    expect(items[2]).toHaveAttribute('data-point-status', 'missing')
    expect(items[3]).toHaveAttribute('data-point-status', 'missing')
  })

  it('conserva il giro della vasta mentre recupera la valutazione finale', async () => {
    const first = { answer_text: 'Ipertrofia e iperplasia.', covered: [0, 1], at: '2026-12-10T10:01:00' }
    const second = { answer_text: 'Atrofia e metaplasia.', covered: [2, 3], at: '2026-12-10T10:02:00' }
    const partial = { question_id: VASTA_Q.id, rounds: [first], points_covered: [0, 1] }
    mockNextMutateAsync.mockResolvedValue({ ...VASTA_Q, saved_evaluation: partial })
    mockAnswerMutateAsync.mockResolvedValue({ job: { job_id: 'j-r2' } })
    mockHistoryRefetch
      .mockResolvedValueOnce({ data: { answers: [partial] } })
      .mockResolvedValueOnce({ data: { answers: [{
        ...partial,
        rounds: [first, second],
        points_covered: [0, 1, 2, 3],
        evaluation: 'Hai trattato tutti i punti.',
        grade: 28,
        correttezza: 90,
      }] } })
    mockSeenMutateAsync.mockRejectedValueOnce(new Error('Connessione interrotta.'))
    renderSession()

    fireEvent.change(await screen.findByLabelText('Completa la tua risposta'), { target: { value: second.answer_text } })
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Valutazione della risposta' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('La valutazione aggiornata manca dalla cronologia.')
    expect(screen.getByLabelText('Completa la tua risposta')).toHaveValue(second.answer_text)
    expect(screen.getByRole('button', { name: 'Rispondi' })).toBeDisabled()
    expect(screen.getByText('Mancano 2 punti')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Ricarica la valutazione' }))
    expect(await screen.findByTestId('vasta-final-grade')).toHaveTextContent('28/30')
    expect(screen.getByText('Correttezza 90%')).toBeVisible()
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossibile confermare la lettura.')
    fireEvent.click(screen.getByRole('button', { name: 'Ricarica la valutazione' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByTestId('vasta-final-grade')).toHaveTextContent('28/30')
    expect(mockAnswerMutateAsync.mock.calls).toEqual([[{ questionId: VASTA_Q.id, answer: second.answer_text, round: 2 }]])
    expect(mockHistoryRefetch).toHaveBeenCalledTimes(2)
    expect(mockSeenMutateAsync).toHaveBeenCalledTimes(2)
  })

  it('scheda intermedia comprime i giri precedenti quando ce ne sono più di uno', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
      <BrowserRouter>
        <VastaIntermediateThread
          points={['A', 'B', 'C']}
          rounds={[
            { answer_text: 'Risposta giro 1', is_voice: false, dont_know: false, covered: [0], errors: [], at: 't1' },
            { answer_text: 'Risposta giro 2', is_voice: false, dont_know: false, covered: [1], errors: [], at: 't2' },
          ]}
          covered={[0, 1]}
          busy={false}
          evaluating={false}
          writtenAnswer=""
          onWrittenAnswerChange={vi.fn()}
          onSubmitWritten={vi.fn()}
          onDontKnow={vi.fn()}
          submitShortcut="⌘ Invio"
          lessonId={1}
          resetKey="v1:vasta:2"
        />
      </BrowserRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByTestId('vasta-round-collapsed')).toHaveTextContent('Giro 1')
    expect(screen.getByTestId('vasta-round-collapsed')).toHaveTextContent('1 di 3 punti')
    expect(screen.getByText('Manca 1 punto')).toBeInTheDocument()
  })

  it('scheda finale mostra 30 e lode e Insufficiente con stepper compact', () => {
    const { rerender } = render(
      <BrowserRouter>
        <VastaFinalCard
          points={['A', 'B', 'C']}
          rounds={[{ answer_text: 'Tutto', is_voice: false, dont_know: false, covered: [0, 1, 2], errors: [], at: 't1' }]}
          covered={[0, 1, 2]}
          finalState={{ grade: 31, outcome: 'corretta', commento: 'Eccellente.', correttezza: 99, completezza: 98, attinenza: 97 }}
          unitIds={['1.1']}
          activeLessonId={1}
        />
      </BrowserRouter>,
    )
    expect(screen.getByTestId('vasta-final-grade')).toHaveTextContent('30 e lode')
    expect(screen.getByTestId('points-stepper')).toHaveAttribute('data-variant', 'compact')
    expect(screen.getByTestId('vasta-answers-toggle')).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByTestId('vasta-answers-toggle'))
    expect(screen.getByTestId('vasta-answers-list')).toBeInTheDocument()

    rerender(
      <BrowserRouter>
        <VastaFinalCard
          points={['A', 'B', 'C']}
          rounds={[{ answer_text: '[Non lo so]', is_voice: false, dont_know: true, covered: [], errors: [], at: 't1' }]}
          covered={[]}
          finalState={{ grade: 12, outcome: 'sbagliata', commento: 'Spiegazione completa.', correttezza: 20, completezza: 10, attinenza: 30 }}
          unitIds={['1.1', '1.2']}
          activeLessonId={1}
        />
      </BrowserRouter>,
    )
    expect(screen.getByTestId('vasta-final-grade')).toHaveTextContent('Insufficiente')
    const items = screen.getByTestId('points-stepper').querySelectorAll('li')
    expect(items[0]).toHaveAttribute('data-point-status', 'unknown')
  })
})
