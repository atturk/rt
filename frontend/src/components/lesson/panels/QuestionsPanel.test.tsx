import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { QuestionsPanel } from './QuestionsPanel'

let mockSuggestions = false
let mockDeletedType = false
let mockMultiUnitQuestion = false
let resizeCallback: ResizeObserverCallback | null = null

const mockGenerateMutate = vi.fn()
const mockDeleteMutate = vi.fn()
const mockSelectUnitsMutate = vi.fn()
const mockStatusMutate = vi.fn()
const mockBatchStatusMutate = vi.fn()
const mockBatchStatusMutateAsync = vi.fn().mockResolvedValue({ updated: 2 })
const mockEditMutate = vi.fn()

vi.mock('@/api/recall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/recall')>()
  return {
    ...actual,
    useRecallTypes: () => ({
      data: [
        ...actual.BASE_RECALL_TYPES,
        { id: 'query-sql', nome: 'Query SQL', icona: 'Database', custom: true, available: true },
        { id: 'codice', nome: 'Codice', icona: 'Code', custom: true, available: true },
      ],
    }),
    useStudyLesson: () => ({
      data: {
        suggestions: mockSuggestions,
        units: [
          { id: '1.1', title: 'Introduzione', suggested_qtype: 'mirata' },
          { id: '1.2', title: 'Acidosi', suggested_qtype: 'mirata' },
          { id: '1.3', title: 'Gap anionico', suggested_qtype: 'query-sql' },
          { id: '2.1', title: 'Prelievo', suggested_qtype: 'quiz' },
        ],
      },
    }),
    useRecallOverview: vi.fn(() => ({
      data: {
        questions: {
          quiz: { pending: 2, asked: 1 },
          mirata: { pending: 1 },
        },
      },
    })),
    useRecallQuestions: vi.fn((_id: number, _reveal: boolean) => ({
      isPending: false,
      isError: false,
      data: {
        questions: [
          ...(mockDeletedType
            ? [
                {
                  id: 'q-deleted',
                  type: 'personalizzata',
                  custom_type: 'tipo-rimosso',
                  status: 'answered',
                  outcome: 'corretta',
                  esito: 'corretta',
                  punteggi: { correttezza: 92, completezza: 88 },
                  question_text: 'Domanda del tipo rimosso',
                  unit_ids: ['1.2'],
                },
              ]
            : []),
          ...(mockMultiUnitQuestion
            ? [
                {
                  id: 'q5',
                  type: 'personalizzata',
                  custom_type: 'query-sql',
                  status: 'pending',
                  outcome: null,
                  esito: null,
                  punteggi: null,
                  question_text: 'Domanda su due unità?',
                  unit_ids: ['1.2', '2.1'],
                },
              ]
            : []),
          {
            id: 'q1',
            type: 'quiz',
            status: 'pending',
            outcome: null,
            esito: null,
            punteggi: null,
            question_text: 'Quale valore definisce acidosi?',
            unit_ids: ['1.2'],
          },
          {
            id: 'q2',
            type: 'mirata',
            status: 'answered',
            outcome: 'corretta',
            esito: 'corretta',
            punteggi: { correttezza: 90, completezza: 95, attinenza: 92 },
            question_text: 'Come si calcola il gap anionico?',
            unit_ids: ['1.3'],
            precedente: true,
          },
          {
            id: 'q3',
            type: 'vasta',
            status: 'pending',
            outcome: null,
            esito: null,
            punteggi: null,
            question_text: 'Descrivi la compensazione.',
            unit_ids: ['2.1'],
          },
          {
            id: 'q4',
            type: 'mirata',
            status: 'answered',
            outcome: 'parziale',
            esito: 'sbagliata',
            punteggi: { correttezza: 70, completezza: 60, attinenza: 85 },
            question_text: 'Qual è la formula di Winter?',
            unit_ids: ['1.2'],
          },
        ],
        unit_titles: {
          '1.1': 'Introduzione',
          '1.2': 'Acidosi',
          '1.3': 'Gap anionico',
          '2.1': 'Prelievo',
        },
      },
    })),
    useRecallHistory: vi.fn(() => ({
      data: {
        answers: [
          {
            question_id: 'q2',
            type: 'quiz',
            outcome: 'corretta',
            answered_at: '2026-10-02T10:00:00Z',
          },
        ],
      },
    })),
    useRecallUnits: vi.fn(() => ({
      data: {
        units: [
          { unit_id: '1.1', title: 'Introduzione', selected: true },
          { unit_id: '1.2', title: 'Acidosi', selected: true },
          { unit_id: '1.3', title: 'Gap anionico', selected: false },
          { unit_id: '2.1', title: 'Prelievo', selected: true },
        ],
        selected: 3,
        custom: false,
      },
    })),
    useSelectRecallUnits: vi.fn(() => ({
      mutate: mockSelectUnitsMutate,
      isPending: false,
      isError: false,
    })),
    useGenerateRecall: vi.fn(() => ({
      mutate: mockGenerateMutate,
      isPending: false,
      isError: false,
    })),
    useDeleteQuestions: vi.fn(() => ({
      mutate: mockDeleteMutate,
      isPending: false,
      isError: false,
    })),
    useQuestionStatus: vi.fn(() => ({ mutate: mockStatusMutate, isPending: false, isError: false })),
    useBatchQuestionStatus: vi.fn(() => ({
      mutate: mockBatchStatusMutate,
      mutateAsync: mockBatchStatusMutateAsync,
      isPending: false,
      isError: false,
    })),
    useEditQuestion: vi.fn(() => ({ mutate: mockEditMutate, isPending: false, isError: false })),
    useRegenerateComment: vi.fn(() => ({ mutate: vi.fn(), isPending: false, isError: false })),
  }
})

vi.mock('@/api/relevance', () => ({
  useRelevance: () => ({ data: { mode: 'active', summary: { missing: 0, stale: 0, errors: 0 }, units: [] } }),
}))
vi.mock('@/api/jobs', () => ({
  useJobs: vi.fn(() => ({ data: [] })),
  useOutline: vi.fn(() => ({
    data: {
      macro_sections: [
        { id: '1', title: 'Equilibrio acido-base', units: [] },
        { id: '2', title: 'Analisi clinica', units: [] },
      ],
    },
  })),
}))

let mockIssuesItems: any[] = []
vi.mock('@/api/hooks', () => ({
  useIssues: vi.fn(() => ({
    data: { items: mockIssuesItems, pending: mockIssuesItems.length },
  })),
}))

function renderPanel(props: React.ComponentProps<typeof QuestionsPanel> = { lessonId: 1 }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/lezioni/1?panel=domande']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<QuestionsPanel {...props} />} />
          <Route path="/lezioni/:lessonId/sessione" element={<div data-testid="session-route">Sessione</div>} />
          <Route path="/lezioni/:lessonId/risposte" element={<div data-testid="answers-route">Risposte</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function triggerResize(width: number) {
  const panel = screen.getByTestId('questions-panel')
  if (resizeCallback) {
    act(() => {
      resizeCallback!(
        [{ target: panel, contentRect: { width } as DOMRectReadOnly } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      )
    })
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockSuggestions = false
  mockDeletedType = false
  mockIssuesItems = []
  resizeCallback = null
  vi.stubGlobal(
    'ResizeObserver',
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('QuestionsPanel', () => {
  it('mostra il riepilogo con barra sottile e legenda solo per i tipi con domande e link al ripasso', () => {
    renderPanel()

    expect(screen.getByText(/2 domande da porre/i)).toBeInTheDocument()
    expect(screen.getByText(/Ultimo ripasso/i)).toHaveTextContent(/Ultimo ripasso: .+ · Mirata/)
    expect(screen.getByRole('link', { name: /Ripassa/i })).toHaveAttribute('href', '/lezioni/1/sessione')

    expect(screen.queryByRole('button', { name: /Mostra solo quiz/i })).not.toBeInTheDocument()
    expect(screen.queryByTestId('questions-restore')).not.toBeInTheDocument()

    const legend = screen.getByTestId('questions-type-legend')
    expect(legend).toHaveTextContent('1 quiz')
    expect(legend).toHaveTextContent('2 mirate')
    expect(legend).toHaveTextContent('1 vasta')
    expect(legend).not.toHaveTextContent('Query SQL')
    expect(screen.getByTestId('questions-type-bar')).toBeInTheDocument()

    // Punteggi visibili per mirate, non per quiz
    expect(screen.getByText('Correttezza 90 · Completezza 95 · Attinenza 92')).toBeInTheDocument()
    expect(screen.getByText('Correttezza 70 · Completezza 60 · Attinenza 85')).toBeInTheDocument()
  })

  it('invia la generazione globale con tipo e istruzioni, senza count', () => {
    renderPanel()

    expect(screen.queryByLabelText('Fino a')).not.toBeInTheDocument()

    const instructionsInput = screen.getByLabelText('Direttive (facoltative)')
    fireEvent.change(instructionsInput, { target: { value: 'Focalizzati sui valori' } })

    const generaBtn = screen.getByRole('button', { name: 'Genera' })
    fireEvent.click(generaBtn)

    expect(mockGenerateMutate).toHaveBeenCalledWith(
      {
        qtype: 'quiz',
        instructions: 'Focalizzati sui valori',
      },
      expect.any(Object),
    )
  })

  it('permette di scegliere le unità con striscia interattiva (clic, ⇧ clic, trascinamento) e popover con sezioni', () => {
    renderPanel()

    const scopeGroup = screen.getByRole('group', { name: 'Su' })
    expect(within(scopeGroup).getByRole('button', { name: 'Tutta la lezione' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(scopeGroup).getByRole('button', { name: 'Scegli le unità' }))

    expect(screen.queryByText(/Per i tipi personalizzati le unità scelte/)).not.toBeInTheDocument()

    const generaBtn = screen.getByRole('button', { name: 'Genera' })
    expect(generaBtn).toBeDisabled()

    const strip = screen.getByTestId('generate-unit-strip')
    const ticks = within(strip).getAllByRole('button')
    expect(ticks).toHaveLength(4)

    // Clic sulla prima tacca, poi ⇧ clic sulla terza (intervallo 1.1..1.3)
    fireEvent.click(ticks[0])
    expect(screen.getByTestId('generate-unit-count')).toHaveTextContent('1/4')
    fireEvent.click(ticks[2], { shiftKey: true })
    expect(screen.getByTestId('generate-unit-count')).toHaveTextContent('3/4')

    // Trascinamento dalla seconda alla quarta tacca
    fireEvent.pointerDown(ticks[1], { button: 0 })
    fireEvent.pointerEnter(ticks[3])
    fireEvent.pointerUp(window)
    expect(screen.getByTestId('generate-unit-count')).toHaveTextContent('3/4')

    // Popover dal conteggio con casella di sezione
    fireEvent.click(screen.getByTestId('generate-unit-count'))
    const popover = screen.getByTestId('generate-unit-count-popover')
    fireEvent.click(within(popover).getByRole('button', { name: 'Nessuna' }))
    expect(generaBtn).toBeDisabled()

    const sectionCheckbox = within(popover).getByRole('checkbox', { name: 'Sezione 1: Equilibrio acido-base' })
    fireEvent.click(sectionCheckbox)
    expect(screen.getByTestId('generate-unit-count')).toHaveTextContent('3/4')
    expect(generaBtn).toBeEnabled()

    fireEvent.click(generaBtn)
    expect(mockGenerateMutate).toHaveBeenCalledWith(
      {
        qtype: 'quiz',
        unit_ids: ['1.1', '1.2', '1.3'],
        instructions: null,
      },
      expect.any(Object),
    )
  })

  it('filtra per stato, esito e unità (layout A)', () => {
    renderPanel()

    // Stato: Da porre
    fireEvent.click(within(screen.getByRole('group', { name: 'Filtra per stato' })).getByRole('button', { name: 'Da porre' }))
    expect(screen.getByTestId('questions-list')).toHaveTextContent('Quale valore definisce acidosi?')
    expect(screen.getByTestId('questions-list')).not.toHaveTextContent('Come si calcola il gap anionico?')

    // Torna a Tutte
    fireEvent.click(within(screen.getByRole('group', { name: 'Filtra per stato' })).getByRole('button', { name: 'Tutte' }))

    // Esito: Solo corrette / Solo sbagliate (alternativi)
    const outcomeGroup = screen.getByRole('group', { name: 'Filtra per esito' })
    fireEvent.click(within(outcomeGroup).getByRole('button', { name: 'Solo corrette' }))
    expect(screen.getByTestId('questions-list')).toHaveTextContent('Come si calcola il gap anionico?')
    expect(screen.getByTestId('questions-list')).not.toHaveTextContent('Qual è la formula di Winter?')

    fireEvent.click(within(outcomeGroup).getByRole('button', { name: 'Solo sbagliate' }))
    expect(screen.getByTestId('questions-list')).toHaveTextContent('Qual è la formula di Winter?')
    expect(screen.getByTestId('questions-list')).not.toHaveTextContent('Come si calcola il gap anionico?')

    // Disattiva esito
    fireEvent.click(within(outcomeGroup).getByRole('button', { name: 'Solo sbagliate' }))

    // Filtro unità dal chip popover
    fireEvent.click(screen.getByTestId('unit-filter-chip'))
    const popover = screen.getByTestId('unit-filter-chip-popover')
    fireEvent.click(within(popover).getByRole('checkbox', { name: '2.1 Prelievo' }))
    expect(screen.getByTestId('unit-filter-chip')).toHaveTextContent('Unità: 2.1')
    expect(screen.getByTestId('questions-list')).toHaveTextContent('Descrivi la compensazione.')
    expect(screen.getByTestId('questions-list')).not.toHaveTextContent('Quale valore definisce acidosi?')
  })

  it('raggruppa per unità, espande il testo al clic, gestisce selezione rapida, casella unità, ⇧ clic ed Esc', () => {
    renderPanel()

    expect(screen.getByTestId('unit-group-1.2')).toBeInTheDocument()
    expect(screen.getByTestId('unit-group-1.3')).toBeInTheDocument()
    expect(screen.getByTestId('unit-group-2.1')).toBeInTheDocument()

    // Espande testo troncato al clic
    const questionBtn = screen.getByRole('button', { name: /Quale valore definisce acidosi\?/ })
    expect(questionBtn).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(questionBtn)
    expect(questionBtn).toHaveAttribute('aria-expanded', 'true')

    // Menu Seleziona
    fireEvent.click(screen.getByTestId('questions-select-btn'))
    const selectMenu = screen.getByTestId('questions-select-menu')
    expect(within(selectMenu).getByRole('menuitem', { name: 'Tutte le domande (4)' })).toBeInTheDocument()
    expect(within(selectMenu).getByRole('menuitem', { name: 'Tutte quelle filtrate (4)' })).toBeInTheDocument()
    expect(within(selectMenu).getByRole('menuitem', { name: 'Tutte le sbagliate (1)' })).toBeInTheDocument()
    expect(within(selectMenu).getByRole('menuitem', { name: 'Tutte quelle da porre (2)' })).toBeInTheDocument()

    // Seleziona tutte le sbagliate
    fireEvent.click(within(selectMenu).getByRole('menuitem', { name: 'Tutte le sbagliate (1)' }))
    expect(screen.getByTestId('questions-batch-bar')).toHaveTextContent('1 selezionata')

    // Casella dell'unità 1.2 (ha q1 e q4)
    const unit12Checkbox = screen.getByRole('checkbox', { name: "Seleziona tutte le domande dell'unità 1.2" })
    fireEvent.click(unit12Checkbox)
    expect(screen.getByTestId('questions-batch-bar')).toHaveTextContent('2 selezionate')

    // Esc esce dalla selezione
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('questions-batch-bar')).not.toBeInTheDocument()

    // Entra in selezione e usa ⇧ clic su q1 -> q3
    fireEvent.click(screen.getByTestId('questions-select-btn'))
    fireEvent.click(within(screen.getByTestId('questions-select-menu')).getByRole('menuitem', { name: 'Nessuna' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleziona domanda q1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleziona domanda q3' }), { shiftKey: true })
    expect(screen.getByTestId('questions-batch-bar')).toHaveTextContent('4 selezionate')
  })

  it('barra azioni: Segna da porre, Segna come poste, Ripassa solo queste, Elimina con conferma e Annulla', async () => {
    renderPanel()

    fireEvent.click(screen.getByTestId('questions-select-btn'))
    fireEvent.click(within(screen.getByTestId('questions-select-menu')).getByRole('menuitem', { name: 'Tutte quelle da porre (2)' }))
    expect(screen.getByTestId('questions-batch-bar')).toHaveTextContent('2 selezionate')

    fireEvent.click(screen.getByTestId('batch-mark-asked'))
    expect(mockBatchStatusMutate).toHaveBeenCalledWith({ questionIds: ['q1', 'q3'], status: 'asked' }, expect.any(Object))

    fireEvent.click(screen.getByTestId('batch-mark-pending'))
    expect(mockBatchStatusMutate).toHaveBeenCalledWith({ questionIds: ['q1', 'q3'], status: 'pending' }, expect.any(Object))

    // Conferma eliminazione con conteggio
    fireEvent.click(screen.getByTestId('batch-delete'))
    const dialog = screen.getByRole('dialog', { name: 'Eliminare 2 domande?' })
    expect(dialog).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Elimina' }))
    expect(mockDeleteMutate).toHaveBeenCalledWith(['q1', 'q3'], expect.any(Object))

    // Ripassa solo queste: segna da porre e naviga con ?domande=
    fireEvent.click(screen.getByTestId('batch-review-selected'))
    await waitFor(() =>
      expect(mockBatchStatusMutateAsync).toHaveBeenCalledWith({ questionIds: ['q1', 'q3'], status: 'pending' }),
    )
    expect(await screen.findByTestId('session-route')).toBeInTheDocument()
  })

  it('cambia layout sopra la soglia di 700 px (tabella, filtri laterali, chip rimovibili)', () => {
    renderPanel()
    expect(screen.getByTestId('questions-panel')).toHaveAttribute('data-layout', 'compact')
    expect(screen.queryByTestId('questions-filters-sidebar')).not.toBeInTheDocument()

    triggerResize(760)
    expect(screen.getByTestId('questions-panel')).toHaveAttribute('data-layout', 'wide')

    const sidebar = screen.getByTestId('questions-filters-sidebar')
    expect(sidebar).toBeInTheDocument()
    expect(within(sidebar).getByRole('button', { name: 'Tutte (4)' })).toBeInTheDocument()
    expect(within(sidebar).getByRole('button', { name: 'Da porre (2)' })).toBeInTheDocument()

    // Filtro per tipo in B e chip rimovibile sopra la tabella
    const quizCheckbox = within(sidebar).getByRole('checkbox', { name: 'Quiz' })
    fireEvent.click(quizCheckbox)

    const chipsBar = screen.getByTestId('active-filter-chips')
    expect(chipsBar).toHaveTextContent('Quiz')

    const table = screen.getByRole('table')
    expect(within(table).getByText('Quale valore definisce acidosi?')).toBeInTheDocument()
    expect(within(table).queryByText('Descrivi la compensazione.')).not.toBeInTheDocument()

    // Rimuove il chip attivo
    fireEvent.click(within(chipsBar).getByRole('button', { name: 'Rimuovi filtro Quiz' }))
    expect(within(table).getByText('Descrivi la compensazione.')).toBeInTheDocument()

    // Barra azioni inline sopra la tabella in B
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Seleziona domanda q1' }))
    expect(screen.getByTestId('questions-batch-bar')).toHaveTextContent('1 selezionata')
  })

  it('elimina una domanda dal menu contestuale della riga', () => {
    renderPanel()

    const menuBtns = screen.getAllByRole('button', { name: 'Azioni sulla domanda' })
    fireEvent.click(menuBtns[0])

    const deleteBtn = screen.getByRole('menuitem', { name: /Elimina/i })
    fireEvent.click(deleteBtn)

    expect(mockDeleteMutate).toHaveBeenCalledWith(['q1'])
  })

  it('filtra per stato e contrae l’elenco delle domande della lezione (4.2.2b3)', () => {
    renderPanel()
    const toggle = screen.getByTestId('questions-list-toggle')
    expect(toggle).toHaveTextContent('Domande della lezione (4)')
    expect(screen.getByTestId('questions-list')).toBeInTheDocument()

    fireEvent.click(within(screen.getByRole('group', { name: 'Filtra per stato' })).getByRole('button', { name: 'Poste' }))
    expect(screen.getByTestId('questions-list')).toHaveTextContent('Come si calcola il gap anionico?')
    expect(screen.getByTestId('questions-list')).not.toHaveTextContent('Quale valore definisce acidosi?')
    expect(toggle).toHaveTextContent('Domande della lezione (2)')

    fireEvent.click(toggle)
    expect(screen.getByTestId('questions-list-body')).not.toBeVisible()
  })

  it('segna una domanda come posta dal menu della riga (4.2.2b3)', () => {
    renderPanel()
    fireEvent.click(screen.getAllByRole('button', { name: 'Azioni sulla domanda' })[0])
    fireEvent.click(screen.getByRole('menuitem', { name: /Segna come posta/ }))
    expect(mockStatusMutate).toHaveBeenCalledWith({ questionId: 'q1', status: 'asked' })

    fireEvent.click(screen.getAllByRole('button', { name: 'Azioni sulla domanda' })[2])
    fireEvent.click(screen.getByRole('menuitem', { name: /Segna da porre/ }))
    expect(mockStatusMutate).toHaveBeenCalledWith({ questionId: 'q2', status: 'pending' })
  })

  it('gestisce la variante su selezione (Domande-Parte)', () => {
    const onClearSelection = vi.fn()
    renderPanel({
      lessonId: 1,
      selectedUnits: ['1.2', '1.3'],
      selectedText: 'Testo di esempio',
      onClearSelection,
    })

    expect(screen.getByText('Quale valore definisce acidosi?')).toBeInTheDocument()
    expect(screen.getByText('Come si calcola il gap anionico?')).toBeInTheDocument()
    expect(screen.queryByText('Descrivi la compensazione.')).toBeNull()

    expect(screen.getByText('Nuove domande su 1.2 e 1.3')).toBeInTheDocument()
    expect(screen.queryByLabelText('Fino a')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Genera' }))

    expect(mockGenerateMutate).toHaveBeenCalledWith(
      {
        unit_ids: ['1.2', '1.3'],
        selection: 'Testo di esempio',
        qtype: 'mirata',
        instructions: null,
      },
      expect.any(Object),
    )

    fireEvent.click(screen.getByText('Mostra tutte le domande'))
    expect(onClearSelection).toHaveBeenCalledTimes(1)
  })

  it('apre la modale per scegliere le unità del recaller e ne salva la selezione', () => {
    const onSwitchToClassifier = vi.fn()
    renderPanel({ lessonId: 1, onSwitchToClassifier })

    fireEvent.click(screen.getByRole('button', { name: 'Al recaller vanno le unità rilevanti' }))
    expect(screen.getByRole('dialog', { name: 'Unità per il recaller' })).toBeInTheDocument()

    const checkboxes = within(screen.getByRole('dialog', { name: 'Unità per il recaller' })).getAllByRole('checkbox')
    fireEvent.click(checkboxes[2])
    expect(mockSelectUnitsMutate).toHaveBeenCalledWith(['1.1', '1.2', '1.3', '2.1'])

    fireEvent.click(within(screen.getByRole('dialog', { name: 'Unità per il recaller' })).getByRole('button', { name: 'Tutte' }))
    expect(mockSelectUnitsMutate).toHaveBeenCalledWith(['1.1', '1.2', '1.3', '2.1'])

    fireEvent.click(screen.getByRole('button', { name: 'Fine' }))

    fireEvent.click(screen.getByRole('button', { name: /Rivedi le etichette/ }))
    expect(onSwitchToClassifier).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('Genera altre domande: voce consigliata solo con Jev (%s)', (suggestions) => {
    mockSuggestions = suggestions
    renderPanel()
    const type = within(screen.getByRole('group', { name: 'Tipo di domanda' })).getByRole('button', {
      name: suggestions ? 'Mirata' : 'Quiz',
    })
    expect(type).toHaveAttribute('aria-pressed', 'true')
    if (suggestions) {
      expect(screen.getByTestId('question-type-advice')).toHaveAttribute('aria-label', 'Consigliato per 2 unità su 3')
    }
    expect(screen.queryByRole('button', { name: /Consigliato per ogni unità/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Genera' }))
    expect(mockGenerateMutate).toHaveBeenCalledWith(
      { qtype: suggestions ? 'mirata' : 'quiz', instructions: null },
      expect.anything(),
    )
  })

  it('chip Consigliato seleziona qtype consigliato senza frase di dettaglio sotto i chip', () => {
    mockSuggestions = true
    renderPanel()
    const consigliatoChip = within(screen.getByRole('group', { name: 'Tipo di domanda' })).getByRole('button', {
      name: 'Consigliato',
    })
    expect(consigliatoChip).toBeInTheDocument()
    fireEvent.click(consigliatoChip)
    expect(consigliatoChip).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('question-type-hint')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Genera' }))
    expect(mockGenerateMutate).toHaveBeenCalledWith(expect.objectContaining({ qtype: 'consigliato' }), expect.anything())
  })

  it('il footer Domande usa la striscia al posto delle righe di testo', () => {
    renderPanel()
    expect(screen.getByTestId('unit-strip-recaller')).toHaveTextContent('3/4')
    expect(screen.queryByText(/^Unità per il recaller:/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^Classificatore:/)).not.toBeInTheDocument()
  })

  it('conserva le domande di un tipo eliminato e permette di filtrarle in layout B', () => {
    mockDeletedType = true
    renderPanel()
    expect(screen.getByText('Domanda del tipo rimosso')).toBeInTheDocument()
    triggerResize(760)
    const sidebar = screen.getByTestId('questions-filters-sidebar')
    fireEvent.click(within(sidebar).getByRole('checkbox', { name: 'Tipo eliminato' }))
    expect(screen.getByText('Domanda del tipo rimosso')).toBeInTheDocument()
    expect(screen.queryByText('Quale valore definisce acidosi?')).not.toBeInTheDocument()
  })

  it('mostra icona precedente con tooltip per le domande precedenti', () => {
    renderPanel()
    expect(screen.getByTestId('question-precedente-icon')).toBeInTheDocument()
  })

  it('mostra il pulsante Risposte con almeno una risposta e non lo mostra senza', async () => {
    const recallApi = await import('@/api/recall')
    vi.mocked(recallApi.useRecallHistory).mockReturnValue({
      data: { answers: [{ question_id: 'q1', answered_at: '2026-10-01' }] },
    } as never)
    const { unmount } = renderPanel()
    expect(screen.getByRole('button', { name: 'Risposte' })).toBeInTheDocument()

    unmount()

    vi.mocked(recallApi.useRecallHistory).mockReturnValue({
      data: { answers: [] },
    } as never)
    renderPanel()
    expect(screen.queryByRole('button', { name: 'Risposte' })).not.toBeInTheDocument()
  })

  it('contrassegna le domande di unità con segnalazioni aperte e le esclude dal conteggio da porre', () => {
    mockIssuesItems = [{ issue: { unit_id: '1.2' }, decision: null }]
    renderPanel()
    // q1 (pending, 1.2) esclusa, q2 (answered, 1.3) posta, q3 (pending, 2.1) -> 1 domanda da porre
    expect(screen.getByText(/1 domanda da porre/i)).toBeInTheDocument()
    const markers = screen.getAllByTestId('unit-pending-marker')
    expect(markers).toHaveLength(2)
    expect(markers[0]).toHaveAttribute('title', 'Punto da verificare')
  })

  it('mostra nella zona Genera altre domande errore 401 con link, altro errore con tooltip e 0 domande nuove', async () => {
    const jobsApi = await import('@/api/jobs')
    try {
      vi.mocked(jobsApi.useJobs).mockReturnValue({
        data: [
          {
            id: 'j-401',
            type: 'recall_generate',
            state: 'failed',
            lesson_id: 1,
            error: '{"error":{"message":"API key expired","code":401}}',
            error_message: 'La chiave API del servizio di IA manca o non è valida: controllala in Impostazioni › Modelli.',
            dismissed: false,
            payload: {},
          },
        ],
      } as never)
      const { rerender } = renderPanel()
      const genBox = screen.getByTestId('questions-generate')
      const fb401 = within(genBox).getByTestId('questions-generate-feedback')
      expect(fb401).toHaveTextContent('Chiave API scaduta o non valida')
      expect(within(fb401).getByRole('link', { name: 'Impostazioni > Modelli e connessioni' })).toHaveAttribute(
        'href',
        '/impostazioni/modelli-connessioni',
      )

      vi.mocked(jobsApi.useJobs).mockReturnValue({
        data: [
          {
            id: 'j-other',
            type: 'recall_batch',
            state: 'failed',
            lesson_id: 1,
            error: 'TimeoutFailure: 30s',
            error_message: 'Il modello non ha risposto in tempo.',
            dismissed: false,
            payload: {},
          },
        ],
      } as never)
      rerender(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={['/lezioni/1?panel=domande']}>
            <Routes>
              <Route path="/lezioni/:lessonId" element={<QuestionsPanel lessonId={1} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      const fbOther = within(screen.getByTestId('questions-generate')).getByTestId('questions-generate-feedback')
      expect(fbOther).toHaveTextContent('Il modello non ha risposto in tempo.')
      expect(within(fbOther).getByRole('button', { name: "Dettagli dell'errore" })).toBeInTheDocument()

      vi.mocked(jobsApi.useJobs).mockReturnValue({
        data: [
          {
            id: 'j-empty',
            type: 'recall_generate',
            state: 'succeeded',
            lesson_id: 1,
            result: { questions: 4, generated: 0 },
            dismissed: false,
            payload: {},
          },
        ],
      } as never)
      rerender(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={['/lezioni/1?panel=domande']}>
            <Routes>
              <Route path="/lezioni/:lessonId" element={<QuestionsPanel lessonId={1} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      const fbEmpty = within(screen.getByTestId('questions-generate')).getByTestId('questions-generate-feedback')
      expect(fbEmpty).toHaveTextContent('Nessuna domanda nuova')
      expect(within(fbEmpty).getByRole('button', { name: 'Informazioni su nessuna domanda nuova' })).toBeInTheDocument()
    } finally {
      vi.mocked(jobsApi.useJobs).mockReturnValue({ data: [] } as never)
    }
  })

  it('nel layout largo la domanda usa line-clamp-3 e i conteggi di Tipo, Unità e Stato sono faccette', () => {
    renderPanel()
    triggerResize(760)
    const sidebar = screen.getByTestId('questions-filters-sidebar')
    expect(sidebar.className).toContain('w-40')

    const table = screen.getByRole('table')
    const qTextSpan = within(table).getByText('Quale valore definisce acidosi?').closest('button')!.firstElementChild!
    expect(qTextSpan).toHaveClass('line-clamp-3')
    expect(qTextSpan).not.toHaveClass('truncate')

    // Prima del filtro: Quiz 1, Mirata 2, Vasta 1; Unità 1.2 ha 2 domande, 1.3 ha 1, 2.1 ha 1
    const tipoGroup = within(sidebar).getByRole('group', { name: 'Filtra per tipo' })
    const unitaGroup = within(sidebar).getByRole('group', { name: 'Filtra per unità' })
    expect(within(tipoGroup).getByText('Quiz').closest('label')).toHaveTextContent('1')
    expect(within(tipoGroup).getByText('Mirata').closest('label')).toHaveTextContent('2')
    expect(within(unitaGroup).getByText('Acidosi').closest('label')).toHaveTextContent('2')

    // Stato "Poste": q2 (mirata, 1.3) e q4 (mirata, 1.2)
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Poste (2)' }))
    expect(within(tipoGroup).getByText('Quiz').closest('label')).toHaveTextContent('0')
    expect(within(tipoGroup).getByText('Mirata').closest('label')).toHaveTextContent('2')
    expect(within(tipoGroup).getByText('Vasta').closest('label')).toHaveTextContent('0')
    expect(within(unitaGroup).getByText('Acidosi').closest('label')).toHaveTextContent('1')
    expect(within(unitaGroup).getByText('Gap anionico').closest('label')).toHaveTextContent('1')
    expect(within(unitaGroup).getByText('Prelievo').closest('label')).toHaveTextContent('0')
    // Il gruppo Stato ignora il proprio filtro
    expect(within(sidebar).getByRole('button', { name: 'Da porre (2)' })).toBeInTheDocument()

    // Ripristina Tutte e seleziona Tipo "Quiz" (q1, pending, 1.2)
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Tutte (4)' }))
    fireEvent.click(within(tipoGroup).getByRole('checkbox', { name: 'Quiz' }))
    // Unità e Stato si aggiornano, mentre Tipo conserva i conteggi delle altre scelte
    expect(within(unitaGroup).getByText('Acidosi').closest('label')).toHaveTextContent('1')
    expect(within(unitaGroup).getByText('Gap anionico').closest('label')).toHaveTextContent('0')
    expect(within(sidebar).getByRole('button', { name: 'Tutte (1)' })).toBeInTheDocument()
    expect(within(sidebar).getByRole('button', { name: 'Da porre (1)' })).toBeInTheDocument()
    expect(within(sidebar).getByRole('button', { name: 'Poste (0)' })).toBeInTheDocument()
    expect(within(tipoGroup).getByText('Mirata').closest('label')).toHaveTextContent('2')
  })

  it('conta e filtra le domande su più unità in ogni unità citata', () => {
    mockMultiUnitQuestion = true
    try {
      renderPanel()
      triggerResize(760)
      const sidebar = screen.getByTestId('questions-filters-sidebar')
      const unitaGroup = within(sidebar).getByRole('group', { name: 'Filtra per unità' })
      expect(within(unitaGroup).getByText('Acidosi').closest('label')).toHaveTextContent('3')
      expect(within(unitaGroup).getByText('Prelievo').closest('label')).toHaveTextContent('2')

      fireEvent.click(within(unitaGroup).getByRole('checkbox', { name: '2.1 Prelievo' }))
      expect(screen.getByTestId('questions-list')).toHaveTextContent('Domanda su due unità?')
      expect(screen.getByTestId('questions-list')).toHaveTextContent('Descrivi la compensazione.')
    } finally {
      mockMultiUnitQuestion = false
    }
  })

  it('ignora le segnalazioni ERR_ASR* nel conteggio da porre', () => {
    mockIssuesItems = [
      { issue: { unit_id: '1.2', type: 'ERR_ASR_ST' }, decision: null, needs_reconfirmation: false },
      { issue: { unit_id: '1.2', type: 'ERR_ASR_LLM' }, decision: null, needs_reconfirmation: false },
    ]
    const { unmount } = renderPanel()
    expect(screen.getByTestId('questions-panel')).toHaveTextContent('2 domande da porre')
    unmount()

    mockIssuesItems = [
      { issue: { unit_id: '1.2', type: 'ERR_CONCETTUALE' }, decision: null, needs_reconfirmation: false },
    ]
    renderPanel()
    expect(screen.getByTestId('questions-panel')).toHaveTextContent('1 domanda da porre')
  })
})
