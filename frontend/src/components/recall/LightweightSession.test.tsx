import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api, ApiError } from '@/api/client'

import { LightweightSession } from './LightweightSession'

let mockVotesEnabled = true
vi.mock('@/api/recallRules', () => ({ useRecallRules: () => ({ data: { votes_enabled: mockVotesEnabled } }) }))

let mockSuggestions = false
const mockGenerateMutate = vi.fn()
const mockNextMutateAsync = vi.fn()
const mockSubjectNextMutateAsync = vi.fn()
const mockAnswerMutateAsync = vi.fn()
const mockVoteMutate = vi.fn()
const mockRegenerateMutateAsync = vi.fn()
const mockSkipMutateAsync = vi.fn()
const mockEndMutateAsync = vi.fn()
const mockSeenMutateAsync = vi.fn().mockResolvedValue({})
const mockHistoryRefetch = vi.fn()
const mockRestoreMutate = vi.fn()
let mockRestorableData = { asked: 0, wrong: 0 }
let mockOverviewData: { questions: Record<string, { pending: number }> } = {
  questions: {
    quiz: { pending: 15 },
    mirata: { pending: 8 },
  },
}
let mockRecallQuestions: { questions: any[] } = { questions: [] }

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

vi.mock('@/api/recall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/recall')>()
  return {
  ...actual,
  useRecallTypes: () => ({ data: [...actual.BASE_RECALL_TYPES,
    { id: 'query-sql', nome: 'Query SQL', icona: 'Database', custom: true, available: true },
    { id: 'codice', nome: 'Codice', icona: 'Code', custom: true, available: true }] }),
  recallKeys: { all: (id: number) => ['recall', id] },
  useStudyLesson: () => ({ data: { suggestions: mockSuggestions } }),
  useGenerateRecall: () => ({ mutate: mockGenerateMutate, isPending: false }),
  useRecallOverview: vi.fn(() => ({
    data: mockOverviewData,
  })),
  useRecallQuestions: vi.fn(() => ({
    data: mockRecallQuestions,
  })),
  useRecallHistory: vi.fn(() => ({
    data: { answers: [] },
    refetch: mockHistoryRefetch,
  })),
  useSubjectRecall: vi.fn(() => ({
    data: { lessons: [] },
  })),
  useNextQuestion: vi.fn(() => ({
    mutateAsync: mockNextMutateAsync,
    isPending: false,
  })),
  useSubjectNext: vi.fn(() => ({
    mutateAsync: mockSubjectNextMutateAsync,
    isPending: false,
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
  useEndSession: vi.fn(() => ({
    mutateAsync: mockEndMutateAsync,
    isPending: false,
  })),
  useSubjectEnd: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useRestorable: vi.fn(() => ({
    data: mockRestorableData,
  })),
  useRestoreQuestions: vi.fn(() => ({
    mutate: mockRestoreMutate,
    isPending: false,
    isError: false,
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

/** La sessione nel modo "unità" dello Studio (4.2.2b3). */
function renderUnitSession(onBack = vi.fn(), onDone = vi.fn(), pending: Record<string, number> = { quiz: 2, mirata: 1 }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (pending: Record<string, number>) => (
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <LightweightSession
          lessonId={1}
          unit={{ id: '1.2', title: 'Acidosi metabolica', pending, onBack, onDone, doneLabel: 'Unità successiva' }}
        />
      </BrowserRouter>
    </QueryClientProvider>
  )
  const view = render(tree(pending))
  return { onBack, onDone, updatePending: (next: Record<string, number>) => view.rerender(tree(next)) }
}

function renderSession(lessonId: number | undefined = 1, selectionIds?: number[], dailyQuestionId?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <LightweightSession lessonId={lessonId} selectionIds={selectionIds} dailyQuestionId={dailyQuestionId} />
      </BrowserRouter>
    </QueryClientProvider>,
  )
}

describe('LightweightSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSuggestions = false
    mockVotesEnabled = true
    mockRestorableData = { asked: 0, wrong: 0 }
    mockOverviewData = {
      questions: {
        quiz: { pending: 15 },
        mirata: { pending: 8 },
      },
    }
    mockNextMutateAsync.mockResolvedValue(sampleQuestion)
  })

  it('mostra intestazione, chips del tipo e carica la prima domanda', async () => {
    renderSession()

    expect(screen.getByText(/Esci/i)).toBeInTheDocument()
    expect(screen.getByText(/23 da porre/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mista' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Quiz' })).toBeInTheDocument()

    // Domanda caricata
    expect(await screen.findByText("Quale valore di bicarbonato definisce l'acidosi metabolica?")).toBeInTheDocument()
    expect(screen.getByText('A.')).toBeInTheDocument()
    expect(screen.getByText('Sotto 22 mEq/L')).toBeInTheDocument()
  })

  it('apre solo la domanda del calendario e torna alla lista giornaliera', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { ...sampleQuestion, status: 'asked', correct_index: null, explanation: null },
      response: new Response(null, { status: 200 }),
    } as never)
    try {
      renderSession(1, undefined, sampleQuestion.id)
      expect(await screen.findByText(sampleQuestion.question_text)).toBeVisible()
      expect(post).toHaveBeenCalledWith('/api/v1/lessons/{lesson_id}/recall/daily/{question_id}/start', {
        params: { path: { lesson_id: 1, question_id: sampleQuestion.id } },
      })
      expect(mockNextMutateAsync).not.toHaveBeenCalled()
      expect(screen.queryByRole('group', { name: 'Tipo di domanda' })).toBeNull()
      expect(screen.getByRole('link', { name: 'Esci' })).toHaveAttribute('href', '/recall/oggi')
      expect(screen.getByRole('button', { name: 'Torna al ripasso di oggi' })).toBeVisible()
    } finally {
      post.mockRestore()
    }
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

  it('salta la domanda al clic su Salta', async () => {
    mockSkipMutateAsync.mockResolvedValue({ message: 'ok' })
    renderSession()

    await screen.findByText("Quale valore di bicarbonato definisce l'acidosi metabolica?")

    const saltaBtn = screen.getByRole('button', { name: 'Salta la domanda' })
    fireEvent.click(saltaBtn)

    expect(mockSkipMutateAsync).toHaveBeenCalledWith('q100')
    // la prossima esclude quella appena saltata
    await waitFor(() => expect(mockNextMutateAsync).toHaveBeenLastCalledWith({ qtype: 'quiz', excludeId: 'q100' }))
  })

  it('modo unità: chip coi conteggi, le vaste non ci sono e "Termina" torna allo studio', async () => {
    const { onBack } = renderUnitSession()
    await screen.findByText("Quale valore di bicarbonato definisce l'acidosi metabolica?")

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Acidosi metabolica')
    const types = screen.getByRole('group', { name: 'Tipo di domanda' })
    expect(types).not.toHaveTextContent('Vasta')
    expect(types.querySelector('[aria-pressed=true]')).toHaveTextContent('Mista 3')
    expect(screen.getByRole('button', { name: 'Quiz 2' })).toBeEnabled()
    // I tipi senza domande da porre restano spenti.
    expect(screen.getByRole('button', { name: 'Query SQL' })).toBeDisabled()

    // Prima della risposta si salta, "Prossima" non c'è ancora.
    expect(screen.getByRole('button', { name: 'Salta la domanda' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Prossima' })).not.toBeInTheDocument()

    // Termina conserva la domanda posta per riprenderla al rientro.
    fireEvent.click(screen.getByRole('button', { name: 'Termina' }))
    await waitFor(() => expect(onBack).toHaveBeenCalled())
    expect(mockSkipMutateAsync).not.toHaveBeenCalled()
  })

  it('modo unità: finite le domande si va avanti nello Studio', async () => {
    mockNextMutateAsync.mockRejectedValue(new ApiError(404, 'no_questions', 'Non ci sono domande da porre.'))
    const { onDone } = renderUnitSession()
    const done = await screen.findByTestId('recall-unit-done')
    expect(done).toHaveTextContent('Unità successiva')
    fireEvent.click(done)
    expect(onDone).toHaveBeenCalled()
  })

  it('pool vuoto: tipo già mista non mostra "Prova mista" (4.2.2b4 F3)', async () => {
    localStorage.setItem('rt-recall-last-type', 'mista')
    mockNextMutateAsync.mockRejectedValue(new ApiError(404, 'no_questions', 'Non ci sono domande da porre.'))
    renderSession(1)

    expect(await screen.findByTestId('recall-empty')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Prova mista' })).not.toBeInTheDocument()
    localStorage.clear()
  })

  it('pool vuoto: tipo diverso da mista e domande da porre > 0 mostra "Prova mista" (4.2.2b4 F3)', async () => {
    localStorage.setItem('rt-recall-last-type', 'quiz')
    mockNextMutateAsync.mockRejectedValue(new ApiError(404, 'no_questions', 'Non ci sono domande da porre.'))
    renderSession(1)

    expect(await screen.findByTestId('recall-empty')).toBeInTheDocument()
    const provalink = screen.getByRole('button', { name: 'Prova mista' })
    expect(provalink).toBeInTheDocument()
    fireEvent.click(provalink)
    expect(mockNextMutateAsync).toHaveBeenCalledWith({ qtype: 'mista', excludeId: undefined, unitId: undefined })
    localStorage.clear()
  })

  it('pool vuoto con una lezione e zero da porre: Genera domande e ripescaggio che riparte (4.2.2b4 F3)', async () => {
    mockOverviewData = { questions: {} }
    mockRestorableData = { asked: 4, wrong: 2 }
    mockNextMutateAsync.mockRejectedValue(new ApiError(404, 'no_questions', 'Non ci sono domande da porre.'))
    renderSession(1)

    expect(await screen.findByTestId('recall-empty')).toBeInTheDocument()
    // Nessun "Prova mista" perché zero da porre
    expect(screen.queryByRole('button', { name: 'Prova mista' })).not.toBeInTheDocument()

    // Nessun link/pulsante Genera domande
    expect(screen.queryByRole('link', { name: 'Genera domande' })).not.toBeInTheDocument()

    // Pulsanti ripescaggio con conteggio
    const wrongBtn = screen.getByRole('button', { name: 'Riproponi le sbagliate (2)' })
    const askedBtn = screen.getByRole('button', { name: 'Riproponi le risposte (4)' })
    expect(wrongBtn).toBeInTheDocument()
    expect(askedBtn).toBeInTheDocument()

    // Clic sul ripescaggio: chiama restore.mutate e riparte la sessione
    fireEvent.click(wrongBtn)
    expect(mockRestoreMutate).toHaveBeenCalledWith('wrong', expect.objectContaining({ onSuccess: expect.any(Function) }))

    // Callback onSuccess chiama askNext
    const { onSuccess } = mockRestoreMutate.mock.calls[0][1]
    mockNextMutateAsync.mockResolvedValueOnce(sampleQuestion)
    onSuccess()
    expect(mockNextMutateAsync).toHaveBeenCalled()
  })

  it('pool vuoto con domande in attesa di verifica: mostra avviso con link ad Apri Verifica', async () => {
    const hooksApi = await import('@/api/hooks')
    vi.mocked(hooksApi.useIssues).mockReturnValue({
      data: {
        items: [{ issue: { unit_id: '1.2' }, decision: null }],
        pending: 1,
      },
    } as never)
    mockRecallQuestions = {
      questions: [
        { id: 'q1', type: 'quiz', status: 'pending', unit_ids: ['1.2'], question_text: 'Test question' },
      ],
    }
    mockNextMutateAsync.mockRejectedValue(new ApiError(404, 'no_questions', 'Non ci sono domande da porre.'))
    renderSession(1)

    expect(await screen.findByTestId('recall-empty')).toBeInTheDocument()
    const note = await screen.findByTestId('pending-review-note')
    expect(note).toHaveTextContent('1 domanda in attesa della Verifica')
    const link = screen.getByRole('link', { name: 'Apri Verifica' })
    expect(link).toHaveAttribute('href', '/lezioni/1?panel=verifica')
  })

  it('selezione su più lezioni con pool vuoto: nessun pulsante genera né ripescaggio, solo testo (4.2.2b4 F3)', async () => {
    mockSubjectNextMutateAsync.mockRejectedValue(new ApiError(404, 'no_questions', 'Non ci sono domande da porre.'))
    renderSession(undefined, [1, 2])

    expect(await screen.findByTestId('recall-empty')).toBeInTheDocument()
    // Nessun link/pulsante Genera domande
    expect(screen.queryByRole('link', { name: 'Genera domande' })).not.toBeInTheDocument()
    // Nessun ripescaggio
    expect(screen.queryByRole('button', { name: /Riproponi/ })).not.toBeInTheDocument()
    // Testo che dice di generare dai rispettivi pannelli
    expect(screen.getByText(/Non ci sono domande da porre\. Puoi generare nuove domande dai pannelli delle rispettive lezioni\./)).toBeInTheDocument()
  })
})

it.each([false, true])('all’ultima domanda Fine mostra il finale senza next (unità: %s)', async (unit) => {
  vi.clearAllMocks()
  mockRestorableData = { asked: 1, wrong: 0 }
  mockNextMutateAsync.mockResolvedValue({ ...sampleQuestion, remaining: 0 })
  mockAnswerMutateAsync.mockResolvedValue({ quiz: { correct: true, question: sampleQuestion } })
  if (unit) renderUnitSession()
  else renderSession()
  fireEvent.click((await screen.findByText('Sotto 22 mEq/L')).closest('button')!)
  const finish = await screen.findByRole('button', { name: 'Fine' })
  expect(screen.queryByRole('button', { name: 'Prossima' })).not.toBeInTheDocument()
  fireEvent.click(finish)
  expect(await screen.findByTestId('recall-empty')).toBeVisible()
  if (unit) expect(screen.getByText('Hai finito le domande di questa unità')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Riproponi le risposte (1)' })).toBeVisible()
  expect(mockNextMutateAsync).toHaveBeenCalledTimes(1)
})

it('il cambio tipo usa remaining della nuova domanda', async () => {
  vi.clearAllMocks()
  mockNextMutateAsync.mockResolvedValueOnce({ ...sampleQuestion, remaining: 0 })
    .mockResolvedValueOnce({ ...sampleQuestion, id: 'q101', remaining: 2 })
  mockAnswerMutateAsync.mockResolvedValue({ quiz: { correct: true, question: sampleQuestion } })
  renderUnitSession()
  await screen.findByText('Sotto 22 mEq/L')
  fireEvent.click(screen.getByRole('button', { name: /^Quiz/  }))
  await waitFor(() => expect(screen.getByTestId('recall-question')).toHaveAttribute('data-question-id', 'q101'))
  fireEvent.click(screen.getByText('Sotto 22 mEq/L').closest('button')!)
  expect(await screen.findByRole('button', { name: 'Prossima' })).toBeVisible()
})

it('finite le domande dell’unità: Genera consigliato riprende da solo', async () => {
  mockSuggestions = true
  mockNextMutateAsync.mockRejectedValueOnce(new ApiError(404, 'no_questions', 'Finite'))
  mockNextMutateAsync.mockResolvedValue(sampleQuestion)
  mockGenerateMutate.mockImplementation((_payload, options) => options.onSuccess({ job_id: 'new-job' }))
  const { updatePending } = renderUnitSession(undefined, undefined, {})
  expect(await screen.findByTestId('recall-empty-generation')).toBeVisible()
  expect(screen.queryByLabelText('Fino a')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Genera' }))
  expect(mockGenerateMutate).toHaveBeenCalledWith({ qtype: 'quiz', unit_ids: ['1.2'] }, expect.anything())
  // Gli eventi live aggiornano le domande prima dell’effetto di completamento del job.
  updatePending({ quiz: 2 })
  fireEvent.click(screen.getByRole('button', { name: 'Genero le domande…' }))
  expect(await screen.findByTestId('recall-question')).toHaveAttribute('data-question-id', 'q100')
  expect(mockNextMutateAsync).toHaveBeenLastCalledWith(expect.objectContaining({ qtype: 'mista', unitId: '1.2' }))
})

it('mostra icona precedente con tooltip se la domanda è precedente', async () => {
  mockNextMutateAsync.mockResolvedValueOnce({ ...sampleQuestion, precedente: true })
  renderUnitSession()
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

it('mostra subito il box di caricamento al clic su Prossima e nasconde la domanda precedente', async () => {
  vi.clearAllMocks()
  let resolveSecond!: (value: typeof sampleQuestion) => void
  const secondPromise = new Promise<typeof sampleQuestion>((resolve) => {
    resolveSecond = resolve
  })
  mockNextMutateAsync
    .mockResolvedValueOnce({ ...sampleQuestion, id: 'q100', question_text: 'Domanda iniziale di test' })
    .mockReturnValueOnce(secondPromise)
  mockAnswerMutateAsync.mockResolvedValue({
    quiz: { correct: true, question: { ...sampleQuestion, correct_index: 0, explanation: 'OK.' } },
  })

  renderSession()

  expect(await screen.findByText('Domanda iniziale di test')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Sotto 22 mEq/L').closest('button')!)

  const nextBtn = await screen.findByRole('button', { name: 'Prossima' })
  fireEvent.click(nextBtn)

  await waitFor(() => {
    expect(screen.getByLabelText('Caricamento della prossima domanda')).toHaveAttribute('aria-busy', 'true')
  })
  expect(screen.queryByText('Domanda iniziale di test')).not.toBeInTheDocument()
  expect(screen.getByTestId('recall-loading').querySelectorAll('.rt-unit-pending > div')).toHaveLength(3)
  expect(screen.getByRole('button', { name: 'Termina' })).toBeDisabled()

  resolveSecond({ ...sampleQuestion, id: 'q101', question_text: 'Nuova domanda caricata' })

  expect(await screen.findByText('Nuova domanda caricata')).toBeInTheDocument()
  expect(screen.queryByLabelText('Caricamento della prossima domanda')).not.toBeInTheDocument()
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

it('passa questionIds a /next quando arriva ?domande=q1,q2 e parte da mista', async () => {
  vi.clearAllMocks()
  window.history.replaceState({}, '', '/lezioni/1/sessione?domande=q10,q20')
  mockNextMutateAsync
    .mockResolvedValueOnce({ ...sampleQuestion, id: 'q10', question_text: 'Prima selezionata' })
    .mockRejectedValueOnce(new ApiError(404, 'no_questions', 'Finite'))
  mockAnswerMutateAsync.mockResolvedValue({ quiz: { correct: true, question: { ...sampleQuestion, id: 'q10' } } })

  try {
    renderSession()
    expect(await screen.findByText('Prima selezionata')).toBeInTheDocument()
    expect(mockNextMutateAsync).toHaveBeenCalledWith({
      qtype: 'mista',
      excludeId: undefined,
      unitId: undefined,
      questionIds: ['q10', 'q20'],
    })

    expect(screen.getByText('2 da porre')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Sotto 22 mEq/L').closest('button')!)
    expect(await screen.findByText('1 da porre')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Prossima' }))
    expect(await screen.findByTestId('recall-empty')).toBeVisible()
    expect(screen.getByText('Hai ripassato tutte le sbagliate')).toBeVisible()
    expect(screen.queryByTestId('recall-empty-generation')).not.toBeInTheDocument()
  } finally {
    window.history.replaceState({}, '', '/')
  }
})

it('in mista con 404 no_questions mostra lo stato vuoto con genera invece dell’errore anche se overview ha da porre', async () => {
  vi.clearAllMocks()
  localStorage.setItem('rt-recall-last-type', 'mista')
  mockOverviewData = { questions: { quiz: { pending: 2 } } }
  mockNextMutateAsync.mockRejectedValue(new ApiError(404, 'no_questions', 'Nessuna domanda pendente di questo tipo: generane altre.'))
  try {
    renderSession(1)
    expect(await screen.findByTestId('recall-empty')).toBeVisible()
    expect(screen.queryByTestId('recall-next-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('recall-empty-generation')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Genera' })).toBeVisible()
  } finally {
    localStorage.clear()
  }
})
