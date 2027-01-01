import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { LightweightSession, type SessionQueue } from './LightweightSession'
import { testQueue } from './testQueue'

let mockVotesEnabled = true
vi.mock('@/api/recallRules', () => ({ useRecallRules: () => ({ data: { votes_enabled: mockVotesEnabled } }) }))

const mockNextMutateAsync = vi.fn()
const mockAnswerMutateAsync = vi.fn()
const mockVoteMutate = vi.fn()
const mockRegenerateMutateAsync = vi.fn()
const mockSkipMutateAsync = vi.fn()
const mockSeenMutateAsync = vi.fn().mockResolvedValue({})
const mockHistoryRefetch = vi.fn()

vi.mock('@/components/JobProgress', () => ({
  JobProgress: ({ label, onFinished }: { label: string; onFinished: (state: string) => void }) => (
    <button type="button" onClick={() => onFinished('succeeded')}>{label}</button>
  ),
}))

vi.mock('@/api/hooks', () => ({
  useLesson: vi.fn(() => ({
    data: { id: 1, materia: 'Fisiologia', titolo: 'Emogasanalisi e acidosi' },
  })),
  useLessons: vi.fn(() => ({
    data: [],
  })),
  useIssues: vi.fn(() => ({
    data: { items: [], pending: 0 },
  })),
}))

vi.mock('@/api/dailyReview', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/dailyReview')>(),
  useStartDailyReview: () => ({ mutateAsync: mockNextMutateAsync }),
}))

vi.mock('@/api/recall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/recall')>()
  return {
  ...actual,
  useRecallTypes: () => ({ data: [...actual.BASE_RECALL_TYPES,
    { id: 'query-sql', nome: 'Query SQL', icona: 'Database', custom: true, available: true },
    { id: 'codice', nome: 'Codice', icona: 'Code', custom: true, available: true }] }),
  recallKeys: { all: (id: number) => ['recall', id] },
  useRecallHistory: vi.fn(() => ({
    data: { answers: [] },
    refetch: mockHistoryRefetch,
  })),
  useAnswerSeen: () => ({ mutateAsync: mockSeenMutateAsync }),
  useAnswer: vi.fn(() => ({
    mutateAsync: mockAnswerMutateAsync,
    isPending: false,
  })),
  useVote: vi.fn(() => ({
    mutate: mockVoteMutate,
    isPending: false,
  })),
  useRegenerateQuestion: vi.fn(() => ({
    mutateAsync: mockRegenerateMutateAsync,
    isPending: false,
  })),
  useSkip: vi.fn(() => ({
    mutateAsync: mockSkipMutateAsync,
    isPending: false,
  })),
} })

const sampleQuestion = {
  id: 'q100',
  type: 'quiz',
  status: 'pending',
  unit_ids: ['1.2'],
  question_text: "Quale valore di bicarbonato definisce l'acidosi metabolica?",
  options: ['Sotto 22 mEq/L', 'Sotto 26 mEq/L', 'Sopra 30 mEq/L', 'Non cambia'],
  correct_index: 0,
  explanation: 'Sotto 22 mEq/L.',
}

function renderSession(overrides: Partial<SessionQueue> = {}, questionId = sampleQuestion.id) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const queue = testQueue(overrides)
  const view = render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <LightweightSession lessonId={1} questionId={questionId} queue={queue} />
      </BrowserRouter>
    </QueryClientProvider>,
  )
  return { ...view, queue }
}

describe('LightweightSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockVotesEnabled = true
    mockNextMutateAsync.mockResolvedValue(sampleQuestion)
  })

  it('apre proprio quella domanda, con tipo, unità e posto nel ripasso e senza scelta del tipo', async () => {
    renderSession({ practice: false, refill: true, position: 2, total: 5 })

    expect(await screen.findByText(sampleQuestion.question_text)).toBeInTheDocument()
    expect(mockNextMutateAsync).toHaveBeenCalledExactlyOnceWith({ questionId: 'q100', practice: false, refill: true })
    expect(screen.getByTestId('recall-question-meta')).toHaveTextContent(/Quiz · unità 1\.2.*2 di 5/)
    expect(screen.queryByRole('group', { name: 'Tipo di domanda' })).toBeNull()
    expect(screen.getByText('A.')).toBeInTheDocument()
  })

  it('«Salta» chiude la domanda sul server e la rimanda in fondo; sull’ultima è spento', async () => {
    mockSkipMutateAsync.mockResolvedValue({ message: 'ok' })
    const { queue, unmount } = renderSession()
    fireEvent.click(await screen.findByRole('button', { name: 'Salta la domanda' }))
    expect(mockSkipMutateAsync).toHaveBeenCalledWith('q100')
    await waitFor(() => expect(queue.onSkip).toHaveBeenCalledOnce())
    unmount()

    renderSession({ hasMore: false })
    fireEvent.click(await screen.findByRole('button', { name: /Salta la domanda/ }))
    expect(mockSkipMutateAsync).toHaveBeenCalledOnce()
  })

  it('eliminazione e fine del ripasso le decide la pagina', async () => {
    const { queue } = renderSession()
    fireEvent.click(await screen.findByRole('button', { name: 'Elimina la domanda' }))
    expect(queue.onDelete).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Termina' }))
    expect(queue.onEnd).toHaveBeenCalledOnce()
  })

  it('dopo la risposta si passa alla prossima, all’ultima si legge Fine', async () => {
    mockAnswerMutateAsync.mockResolvedValue({ quiz: { correct: true, question: sampleQuestion } })
    const { queue } = renderSession({ hasMore: false })
    fireEvent.click((await screen.findByText('Sotto 22 mEq/L')).closest('button')!)
    fireEvent.click(await screen.findByRole('button', { name: 'Fine' }))
    expect(queue.onAdvance).toHaveBeenCalledOnce()
    expect(queue.onReviewed).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Salta la domanda' })).not.toBeInTheDocument()
  })

  it('risposta aperta: aspetta la valutazione e mostra l’esito del valutatore', async () => {
    mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, id: 'q200', type: 'mirata', options: null, correct_index: null })
    mockAnswerMutateAsync.mockResolvedValue({ job: { job_id: 'j1' } })
    mockHistoryRefetch.mockResolvedValue({ data: { answers: [{ question_id: 'q200', outcome: 'parziale', evaluation: 'Manca il compenso respiratorio.' }] } })
    renderSession()

    fireEvent.change(await screen.findByLabelText('Risposta scritta'), { target: { value: 'Sotto 22' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }))
    expect(await screen.findByRole('button', { name: 'Valutazione della risposta' })).toBeInTheDocument()
    expect(screen.queryByText('Giusto.')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Valutazione della risposta' }))
    expect(await screen.findByText('Risposta parziale.')).toBeInTheDocument()
    expect(screen.getByText('Manca il compenso respiratorio.')).toBeInTheDocument()
    expect(mockSeenMutateAsync).toHaveBeenCalledWith('q200')
  })

  it('risposta aperta: con più risposte alla stessa domanda mostra la più recente (la cronologia è dalla più recente)', async () => {
    mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, id: 'q200', type: 'mirata', options: null, correct_index: null })
    mockAnswerMutateAsync.mockResolvedValue({ job: { job_id: 'j1' } })
    mockHistoryRefetch.mockResolvedValue({ data: { answers: [
      { question_id: 'q200', outcome: 'corretta', evaluation: 'Ora è completa.' },
      { question_id: 'q200', outcome: 'sbagliata', evaluation: 'Valutazione vecchia.' },
    ] } })
    renderSession()

    fireEvent.change(await screen.findByLabelText('Risposta scritta'), { target: { value: 'Sotto 22' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Valutazione della risposta' }))
    expect(await screen.findByText('Ora è completa.')).toBeInTheDocument()
    expect(screen.queryByText('Valutazione vecchia.')).not.toBeInTheDocument()
  })

  it('ricarica la risposta aperta dopo un errore di rete o uno storico vecchio e ripete solo la conferma fallita', async () => {
    const askedAt = '2026-12-10T10:00:00'
    const answer = { question_id: 'q200', answer_text: 'Sotto 22', outcome: 'corretta', evaluation: 'Risposta completa.', correttezza: 95 }
    const old = { ...answer, answered_at: '2026-12-09T10:00:00', evaluation: 'Valutazione precedente.', correttezza: 30 }
    const current = { ...answer, answered_at: '2026-12-10T10:01:00' }
    mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, id: 'q200', asked_at: askedAt, type: 'mirata' })
    mockAnswerMutateAsync.mockResolvedValue({ job: { job_id: 'j1' } })
    mockHistoryRefetch
      .mockResolvedValueOnce({ isError: true, error: new Error('Connessione interrotta.'), data: { answers: [current] } })
      .mockResolvedValueOnce({ data: { answers: [old] } })
      .mockResolvedValueOnce({ data: { answers: [current, old] } })
    mockSeenMutateAsync.mockRejectedValueOnce(new Error('Connessione interrotta.'))
    renderSession()

    fireEvent.change(await screen.findByLabelText('Risposta scritta'), { target: { value: 'Sotto 22' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Valutazione della risposta' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Connessione interrotta.')
    expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Sotto 22')
    expect(screen.getByRole('button', { name: 'Rispondi' })).toBeDisabled()
    expect(screen.queryByTestId('recall-result-card')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Ricarica la valutazione' }))
    expect(await screen.findByText('La valutazione aggiornata manca dalla cronologia.')).toBeVisible()
    expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Sotto 22')
    expect(screen.getByTestId('recall-question')).toHaveAttribute('data-question-id', 'q200')
    expect(mockSeenMutateAsync).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Ricarica la valutazione' }))
    expect(await screen.findByText('Correttezza 95%')).toBeVisible()
    expect(await screen.findByRole('alert')).toHaveTextContent('Impossibile confermare la lettura.')
    fireEvent.click(screen.getByRole('button', { name: 'Ricarica la valutazione' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByText('Correttezza 95%')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Prossima' })).toBeEnabled()
    expect(mockHistoryRefetch).toHaveBeenCalledTimes(3)
    expect(mockSeenMutateAsync.mock.calls).toEqual([['q200'], ['q200']])
    expect(mockAnswerMutateAsync).toHaveBeenCalledTimes(1)
  })

  it('quiz: il clic sull’alternativa è la risposta e l’esito è quello del server', async () => {
    // Il server rivela la risposta giusta e la spiegazione: /recall/next non le manda.
    mockAnswerMutateAsync.mockResolvedValue({ quiz: {
      correct: true,
      question: { ...sampleQuestion, correct_index: 0, explanation: 'Sotto 22 mEq/L.' },
    } })
    renderSession()

    await screen.findByText("Quale valore di bicarbonato definisce l'acidosi metabolica?")
    expect(screen.queryByRole('button', { name: 'Rispondi' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Sotto 22 mEq/L').closest('button')!)

    expect(mockAnswerMutateAsync).toHaveBeenCalledWith({
      questionId: 'q100',
      choice: 0,
    })

    // Mostra scheda esito
    expect(await screen.findByTestId('recall-result-card')).toBeInTheDocument()
    expect(screen.getByText('Giusto.')).toBeInTheDocument()
    expect(screen.getByText("Sotto 22 mEq/L.")).toBeInTheDocument()
    expect(screen.getByRole('link', { name: "Rileggi l'unità 1.2" })).toHaveAttribute('href', '/studio/lezione/1?unita=1.2')
  })

  it('rientrando mostra la valutazione salvata e rende la domanda risposta', async () => {
    mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, type: 'personalizzata', custom_type: 'query-sql', options: null,
      saved_evaluation: { answer_text: 'SELECT dati', evaluation: 'Manca il filtro.', outcome: 'parziale' } })
    renderSession()
    expect(await screen.findByText('Manca il filtro.')).toBeInTheDocument()
    expect(screen.getByText('Risposta parziale.')).toBeInTheDocument()
    expect(mockSeenMutateAsync).toHaveBeenCalledWith(sampleQuestion.id)
  })

  it('rientrando riaggancia una valutazione ancora in corso', async () => {
    mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, type: 'mirata', options: null, evaluation_job_id: 'job-in-corso' })
    renderSession()
    expect(await screen.findByRole('button', { name: 'Valutazione della risposta' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rispondi' })).not.toBeInTheDocument()
  })

  it('invia Non lo so quando cliccato', async () => {
    mockAnswerMutateAsync.mockResolvedValue({ correct: false })
    renderSession()

    await screen.findByText("Quale valore di bicarbonato definisce l'acidosi metabolica?")

    const dontKnowBtn = screen.getByRole('button', { name: 'Non lo so' })
    fireEvent.click(dontKnowBtn)

    expect(mockAnswerMutateAsync).toHaveBeenCalledWith({
      questionId: 'q100',
      dontKnow: true,
    })

    expect(await screen.findByTestId('recall-result-card')).toBeInTheDocument()
    expect(screen.getByText('Sbagliata.')).toBeInTheDocument()
  })

  it('apre la modale Domanda scartata per 👎 con motivi di scarto', async () => {
    renderSession()

    await screen.findByText("Quale valore di bicarbonato definisce l'acidosi metabolica?")

    const thumbsDownBtn = screen.getByRole('button', { name: 'Domanda da scartare' })
    fireEvent.click(thumbsDownBtn)

    // Modale aperta
    expect(screen.getByRole('dialog', { name: 'Domanda scartata' })).toBeInTheDocument()
    expect(screen.getByText('Sbagliata')).toBeInTheDocument()
    expect(screen.getByText('Troppi indizi')).toBeInTheDocument()

    // Seleziona motivo
    fireEvent.click(screen.getByText('Troppo facile'))

    // Invia con Prossima
    const prossimaBtn = screen.getAllByRole('button', { name: 'Prossima' }).pop()!
    fireEvent.click(prossimaBtn)

    expect(mockVoteMutate).toHaveBeenCalledWith({
      questionId: 'q100',
      vote: 'down',
      reasons: ['troppo_facile'],
    })
  })

  it('apre la modale Commenta e invia la rigenerazione', async () => {
    mockRegenerateMutateAsync.mockResolvedValue({ job_id: 'j1' })
    renderSession()

    await screen.findByText("Quale valore di bicarbonato definisce l'acidosi metabolica?")

    const commentBtn = screen.getByRole('button', { name: 'Commenta la domanda' })
    fireEvent.click(commentBtn)

    expect(screen.getByRole('dialog', { name: 'Commenta la domanda' })).toBeInTheDocument()

    const commentInput = screen.getByLabelText(/Cosa non va, o cosa vorresti invece/i)
    fireEvent.change(commentInput, { target: { value: 'Chiedi sui casi clinici' } })

    const sendBtn = screen.getByRole('button', { name: /Invia e rigenera/i })
    fireEvent.click(sendBtn)

    expect(mockRegenerateMutateAsync).toHaveBeenCalledWith({
      questionId: 'q100',
      comment: 'Chiedi sui casi clinici',
    })

    // Mostra l'avanzamento del job invece di passare subito alla prossima
    expect(await screen.findByRole('button', { name: 'Rigenerazione della domanda' })).toBeInTheDocument()
  })

})

it('mostra icona precedente con tooltip se la domanda è precedente', async () => {
  mockNextMutateAsync.mockResolvedValueOnce({ ...sampleQuestion, precedente: true })
  renderSession()
  expect(await screen.findByTestId('question-precedente-icon')).toBeInTheDocument()
})


it('nasconde i pulsanti di voto quando i voti sono spenti', async () => {
  mockNextMutateAsync.mockResolvedValue(sampleQuestion)
  mockVotesEnabled = false
  try {
    renderSession()
    await screen.findByText(sampleQuestion.question_text)
    expect(screen.queryByRole('button', { name: 'Buona domanda' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Domanda da scartare' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Commenta la domanda' })).toBeInTheDocument()
  } finally { mockVotesEnabled = true }
})

describe('scorciatoia di invio tastiera (⌘/Ctrl + Invio)', () => {
  it('risposta scritta: ⌘+Invio e Ctrl+Invio inviano la risposta, Invio da solo no, vuoto non invia', async () => {
    vi.clearAllMocks()
    mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, id: 'q200', type: 'mirata', options: null, correct_index: null })
    mockAnswerMutateAsync.mockResolvedValue({ job: { job_id: 'j1' } })
    renderSession()

    const textarea = await screen.findByLabelText('Risposta scritta')
    // Con testo vuoto, ⌘+Invio non invia
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(mockAnswerMutateAsync).not.toHaveBeenCalled()

    // Invio da solo non invia
    fireEvent.change(textarea, { target: { value: 'Risposta di prova' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(mockAnswerMutateAsync).not.toHaveBeenCalled()

    // ⌘+Invio invia
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(mockAnswerMutateAsync).toHaveBeenCalledTimes(1)
  })

  it('risposta scritta: Ctrl+Invio invia la risposta', async () => {
    vi.clearAllMocks()
    mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, id: 'q201', type: 'mirata', options: null, correct_index: null })
    mockAnswerMutateAsync.mockResolvedValue({ job: { job_id: 'j1' } })
    renderSession()

    const textarea = await screen.findByLabelText('Risposta scritta')
    fireEvent.change(textarea, { target: { value: 'Risposta con Ctrl' } })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })
    expect(mockAnswerMutateAsync).toHaveBeenCalledTimes(1)
  })

  it('commento domanda: ⌘+Invio e Ctrl+Invio inviano e rigenerano, Invio da solo no, vuoto non invia', async () => {
    vi.clearAllMocks()
    mockNextMutateAsync.mockResolvedValue(sampleQuestion)
    mockRegenerateMutateAsync.mockResolvedValue({ ...sampleQuestion, id: 'q101' })
    renderSession()

    await screen.findByText(sampleQuestion.question_text)
    fireEvent.click(screen.getByRole('button', { name: 'Commenta la domanda' }))

    const commentTextarea = await screen.findByPlaceholderText(/troppo facile/i)
    // Vuoto: non invia
    fireEvent.keyDown(commentTextarea, { key: 'Enter', metaKey: true })
    expect(mockRegenerateMutateAsync).not.toHaveBeenCalled()

    // Invio da solo non invia
    fireEvent.change(commentTextarea, { target: { value: 'Troppo facile' } })
    fireEvent.keyDown(commentTextarea, { key: 'Enter' })
    expect(mockRegenerateMutateAsync).not.toHaveBeenCalled()

    // ⌘+Invio invia
    fireEvent.keyDown(commentTextarea, { key: 'Enter', metaKey: true })
    expect(mockRegenerateMutateAsync).toHaveBeenCalledTimes(1)
  })

  it('commento domanda: Ctrl+Invio invia e rigenera', async () => {
    vi.clearAllMocks()
    mockNextMutateAsync.mockResolvedValue(sampleQuestion)
    mockRegenerateMutateAsync.mockResolvedValue({ ...sampleQuestion, id: 'q101' })
    renderSession()

    await screen.findByText(sampleQuestion.question_text)
    fireEvent.click(screen.getByRole('button', { name: 'Commenta la domanda' }))

    const commentTextarea = await screen.findByPlaceholderText(/troppo facile/i)
    fireEvent.change(commentTextarea, { target: { value: 'Troppo difficile' } })
    fireEvent.keyDown(commentTextarea, { key: 'Enter', ctrlKey: true })
    expect(mockRegenerateMutateAsync).toHaveBeenCalledTimes(1)
  })

  it('il suggerimento del pulsante Rispondi adatta la scorciatoia alla piattaforma', async () => {
    vi.clearAllMocks()
    mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, id: 'q202', type: 'mirata', options: null, correct_index: null })
    const platformSpy = vi.spyOn(navigator, 'platform', 'get')
    try {
      platformSpy.mockReturnValue('MacIntel')
      const { unmount } = renderSession()
      await screen.findByLabelText('Risposta scritta')
      expect(screen.getAllByRole('tooltip', { hidden: true }).some(el => el.textContent === '⌘ Invio')).toBe(true)
      unmount()

      platformSpy.mockReturnValue('Win32')
      renderSession()
      await screen.findByLabelText('Risposta scritta')
      expect(screen.getAllByRole('tooltip', { hidden: true }).some(el => el.textContent === 'Ctrl Invio')).toBe(true)
    } finally {
      platformSpy.mockRestore()
    }
  })
})

it('in caso di errore di next toglie il caricamento e mostra errore con Riprova', async () => {
  vi.clearAllMocks()
  mockNextMutateAsync
    .mockRejectedValueOnce(new Error('Errore di rete temporaneo'))
    .mockResolvedValueOnce({ ...sampleQuestion, id: 'q102', question_text: 'Domanda recuperata' })

  renderSession()

  const errBox = await screen.findByTestId('recall-next-error')
  expect(errBox).toHaveTextContent('Errore di rete temporaneo')
  expect(screen.queryByLabelText('Caricamento della prossima domanda')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Riprova' }))
  expect(await screen.findByText('Domanda recuperata')).toBeInTheDocument()
  expect(screen.queryByTestId('recall-next-error')).not.toBeInTheDocument()
})
