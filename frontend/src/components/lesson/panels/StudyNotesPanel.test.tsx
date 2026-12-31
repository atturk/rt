import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StudyNotesPanel } from './StudyNotesPanel'
import type { StudyNote } from '@/api/studyNotes'
import { EDITOR_SCROLL_EVENT } from '@/lib/lessonPanel'

const mockNotes: StudyNote[] = [
  {
    id: 1,
    lesson_id: 10,
    unit_id: '1.1',
    unit_fingerprint: 'fp1',
    kind: 'verifica',
    anchor: { quote: '93 mmHg', prefix: '', suffix: '', start: 0, end: 7 },
    anchor_state: 'trovata',
    current_quote: '93 mmHg',
    request: 'Controlla valore',
    response: {
      esito: 'errato',
      spiegazione: 'Il valore corretto è tra 70 e 105 mmHg.',
      correzione: 'tra 70 e 105 mmHg',
    },
    model: 'gpt-4o',
    cost: 0.003,
    created_at: '2026-10-11T10:00:00Z',
    applied_decision_id: null,
    precedente: true,
  },
  {
    id: 2,
    lesson_id: 10,
    unit_id: '1.1',
    unit_fingerprint: 'fp1',
    kind: 'chiedi',
    anchor: { quote: 'compensazione renale', prefix: '', suffix: '', start: 10, end: 30 },
    anchor_state: 'cambiata',
    current_quote: 'compensazione metabolica',
    request: 'Spiega in breve',
    response: {
      spiegazione: 'Il rene impiega 24-48 ore per modulare i bicarbonati.',
    },
    model: 'gpt-4o',
    cost: 0.002,
    created_at: '2026-10-11T10:05:00Z',
    applied_decision_id: null,
  },
  {
    id: 3,
    lesson_id: 10,
    unit_id: '1.2',
    unit_fingerprint: 'fp2',
    kind: 'verifica',
    anchor: { quote: 'acidosi metabolica', prefix: '', suffix: '', start: 0, end: 18 },
    anchor_state: 'trovata',
    current_quote: 'acidosi metabolica',
    request: '',
    response: {
      esito: 'corretto',
      spiegazione: 'La definizione è accurata.',
    },
    model: 'gpt-4o',
    cost: 0.001,
    created_at: '2026-10-11T10:10:00Z',
    applied_decision_id: null,
  },
  {
    id: 4,
    lesson_id: 10,
    unit_id: '1.2',
    unit_fingerprint: '',
    kind: 'chat',
    anchor: {},
    anchor_state: 'trovata',
    current_quote: null,
    request: 'Perché il bicarbonato scende subito?',
    // Le note della chat salvano { text } (lo schema descrive solo Verifica/Chiedi).
    response: {
      text: 'Perché **tampona** gli acidi non volatili con $H^+$.',
    } as never,
    spiegazione_html: '<p>Perché <strong>tampona</strong> gli acidi non volatili con $H^+$.</p>',
    model: 'gpt-4o',
    cost: 0.001,
    created_at: '2026-10-11T10:15:00Z',
    applied_decision_id: null,
  },
]

const mutateApply = vi.fn()
const mutateDelete = vi.fn()

vi.mock('@/api/studyNotes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/studyNotes')>()
  return {
    ...actual,
    useStudyNotes: () => ({
      data: mockNotes,
      isLoading: false,
    }),
    useApplyStudyNote: () => ({
      mutate: mutateApply,
      isPending: false,
    }),
    useDeleteStudyNote: () => ({
      mutate: mutateDelete,
      isPending: false,
    }),
  }
})

function renderPanel(props: Partial<Parameters<typeof StudyNotesPanel>[0]> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <StudyNotesPanel lessonId={10} {...props} />
    </QueryClientProvider>,
  )
}

describe('StudyNotesPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders list grouped by unit and shows counts', () => {
    renderPanel()

    expect(screen.getByTestId('study-notes-panel')).toBeInTheDocument()
    expect(screen.getByTestId('notes-unit-1.1')).toBeInTheDocument()
    expect(screen.getByTestId('notes-unit-1.2')).toBeInTheDocument()

    expect(screen.getByText('93 mmHg')).toBeInTheDocument()
    expect(screen.getByText('compensazione metabolica')).toBeInTheDocument()
    expect(screen.getByText('acidosi metabolica')).toBeInTheDocument()
  })

  it('mostra tutte le voci in una lista sola, senza filtri', () => {
    renderPanel()
    expect(screen.queryByTestId('filter-tutte')).not.toBeInTheDocument()
    expect(screen.getByText('93 mmHg')).toBeInTheDocument()
    expect(screen.getByText('compensazione metabolica')).toBeInTheDocument()
  })

  it('navigates to detail view when clicking an item and can go back', () => {
    const onSelectNote = vi.fn()
    renderPanel({ onSelectNote })

    fireEvent.click(screen.getByTestId('note-item-1'))
    expect(onSelectNote).toHaveBeenCalledWith(1)
    expect(screen.getByTestId('study-notes-detail')).toBeInTheDocument()
    expect(screen.getByTestId('detail-quote')).toHaveTextContent('93 mmHg')
    expect(screen.getByTestId('detail-verdict')).toHaveTextContent('Errato')
    expect(screen.getByTestId('detail-answer')).toHaveTextContent('Il valore corretto è tra 70 e 105 mmHg.')
    expect(screen.getByTestId('detail-fix')).toHaveTextContent('tra 70 e 105 mmHg')

    // Go back
    fireEvent.click(screen.getByTestId('study-notes-back'))
    expect(onSelectNote).toHaveBeenCalledWith(null)
  })

  it('la risposta nel dettaglio è Markdown resa con le formule, come nel popup dello Studio', async () => {
    const note = mockNotes[0]
    const saved = note.spiegazione_html
    note.spiegazione_html = '<p>Il vettore <strong>R</strong> vale $\\underline{R}_{12}$.</p>'
    try {
      renderPanel()
      fireEvent.click(screen.getByTestId('note-item-1'))
      const answer = screen.getByTestId('detail-answer')
      expect(answer.querySelector('strong')).toHaveTextContent('R')
      await waitFor(() => expect(answer.querySelector('math')).not.toBeNull())
      expect(answer).not.toHaveTextContent('$')
    } finally {
      note.spiegazione_html = saved
    }
  })

  it('nella risposta salvata della chat «[1.2]» porta all\'unità nell\'editor; un\'unità sparita resta testo', async () => {
    const hooks = await import('@/api/hooks')
    const spy = vi.spyOn(hooks, 'useLessonDocument').mockReturnValue({
      data: { sections: [{ unit_id: '1.1' }, { unit_id: '1.2' }] },
    } as unknown as ReturnType<typeof hooks.useLessonDocument>)
    const note = mockNotes[0]
    const saved = note.spiegazione_html
    note.spiegazione_html = '<p>Vedi [1.2] e [4.4].</p>'
    const handler = vi.fn()
    window.addEventListener(EDITOR_SCROLL_EVENT, handler)
    try {
      renderPanel({ selectedNoteId: 1 })
      const answer = screen.getByTestId('detail-answer')
      const cite = await waitFor(() => {
        const button = answer.querySelector<HTMLButtonElement>('button[data-unit-cite="1.2"]')
        expect(button).not.toBeNull()
        return button!
      })
      expect(answer.querySelector('[data-missing]')).toHaveTextContent('4.4')
      fireEvent.click(cite)
      expect((handler.mock.calls[0][0] as CustomEvent).detail).toEqual({ unitId: '1.2' })
    } finally {
      note.spiegazione_html = saved
      window.removeEventListener(EDITOR_SCROLL_EVENT, handler)
      spy.mockRestore()
    }
  })

  it('applies correction in detail view', () => {
    renderPanel({ selectedNoteId: 1 })

    expect(screen.getByTestId('study-notes-detail')).toBeInTheDocument()
    const applyBtn = screen.getByTestId('detail-apply')
    expect(applyBtn).toBeEnabled()
    fireEvent.click(applyBtn)

    expect(mutateApply).toHaveBeenCalledWith(1)
  })

  it('dispatches EDITOR_SCROLL_EVENT on "Vai all\'unità"', () => {
    const handler = vi.fn()
    window.addEventListener(EDITOR_SCROLL_EVENT, handler)

    renderPanel({ selectedNoteId: 1 })
    fireEvent.click(screen.getByTestId('detail-goto'))

    expect(handler).toHaveBeenCalled()
    window.removeEventListener(EDITOR_SCROLL_EVENT, handler)
  })

  it('copies answer to clipboard on "Copia la risposta"', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    renderPanel({ selectedNoteId: 1 })
    fireEvent.click(screen.getByTestId('detail-copy'))

    expect(writeText).toHaveBeenCalledWith('Il valore corretto è tra 70 e 105 mmHg.')
  })

  it('shows warning when text has changed', () => {
    renderPanel({ selectedNoteId: 2 })

    expect(screen.getByText(/Il testo è cambiato dopo la domanda/i)).toBeInTheDocument()
  })

  it('mostra icona precedente con tooltip nelle note precedenti', () => {
    const { unmount } = renderPanel()
    expect(screen.getByTestId('note-precedente-icon')).toBeInTheDocument()
    unmount()

    renderPanel({ selectedNoteId: 1 })
    expect(screen.getByTestId('note-precedente-icon')).toBeInTheDocument()
  })

  it('mostra sezione Fonti con link esterni se presenti nella risposta', () => {
    mockNotes[0] = {
      ...mockNotes[0],
      response: {
        ...mockNotes[0].response,
        sources: [
          { title: 'Manuale MSD', url: 'https://msd.it/ph' },
        ],
      },
    }
    renderPanel({ selectedNoteId: 1 })
    expect(screen.getByTestId('detail-sources')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /Manuale MSD/i })
    expect(link).toHaveAttribute('href', 'https://msd.it/ph')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('mostra le note chat con domanda dell’utente, risposta in Markdown, e nessuna citazione vuota', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    renderPanel()
    // Conteggio unità 1.2 include verifica (3) + chat (4)
    expect(screen.getByTestId('notes-unit-1.2')).toHaveTextContent('2')
    expect(screen.getByText('Perché il bicarbonato scende subito?')).toBeInTheDocument()


    // Dettaglio nota chat
    fireEvent.click(screen.getByTestId('note-item-4'))
    expect(screen.getByTestId('study-notes-detail')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-quote')).not.toBeInTheDocument()
    expect(screen.getByTestId('detail-request')).toHaveTextContent('Perché il bicarbonato scende subito?')
    const answer = screen.getByTestId('detail-answer')
    expect(answer.querySelector('strong')).toHaveTextContent('tampona')
    await waitFor(() => expect(answer.querySelector('math')).not.toBeNull())

    // Copia risposta della nota chat
    fireEvent.click(screen.getByTestId('detail-copy'))
    expect(writeText).toHaveBeenCalledWith('Perché **tampona** gli acidi non volatili con $H^+$.')

    // Elimina nota chat
    fireEvent.click(screen.getByTestId('detail-delete'))
    fireEvent.click(screen.getByRole('button', { name: 'Elimina' }))
    expect(mutateDelete).toHaveBeenCalledWith(4, expect.anything())
  })
})
