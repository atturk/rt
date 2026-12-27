import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { api } from '@/api/client'
import { LessonUpdateBar, type LessonUpdateBarProps } from './LessonUpdateBar'
import type { SourcesView } from '@/api/sources'

let mockSourcesData: SourcesView | null = null
const mockUpdateMutate = vi.fn()
const mockUndoMutate = vi.fn()
const mockReorderMutate = vi.fn()
const mockPrimaryMutate = vi.fn()
const mockStartJob = vi.fn()
let mockJob: { running: boolean; percent: number | null; message: string | null; error: string | null; mode?: string | null } = { running: false, percent: null, message: null, error: null }
let mockUpdateError: Error | null = null
let mockLessonData: any = {
  phases: { prepare: 'VALID', outline: 'VALID' },
  unit_count: 5,
}

vi.mock('@/api/hooks', () => ({
  useLesson: () => ({ data: mockLessonData }),
}))

vi.mock('@/api/sources', () => ({
  useSources: () => ({ data: mockSourcesData }),
  useUpdateLesson: () => ({ mutate: mockUpdateMutate, isPending: false, error: mockUpdateError }),
  useUndoUpdate: () => ({ mutate: mockUndoMutate, isPending: false, error: null }),
  useResetSelection: () => ({ mutate: mockReorderMutate, isPending: false, error: null }),
  useSetPrimarySource: () => ({ mutate: mockPrimaryMutate, isPending: false, error: null }),
  useSourcesJob: () => ({ ...mockJob, start: mockStartJob }),
}))

function renderBar(lessonId = 1, props: Partial<LessonUpdateBarProps> = {}, queryClient?: QueryClient) {
  const client = queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <LessonUpdateBar lessonId={lessonId} {...props} />
    </QueryClientProvider>,
  )
}

describe('LessonUpdateBar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockSourcesData = null
    mockJob = { running: false, percent: null, message: null, error: null }
    mockUpdateError = null
    mockLessonData = {
      phases: { prepare: 'VALID', outline: 'VALID' },
      unit_count: 5,
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('non mostra nulla se non ci sono fonti non usate né ricostruzione necessaria', () => {
    mockSourcesData = {
      sources: [
        {
          id: 's1',
          tipo: 'audio',
          file: 'p1.mp3',
          impronta: 'fp1',
          aggiunta_il: '2026-10-10',
          ordine: 1,
          nome: 'Parte 1',
          usata: true,
        },
      ],
      has_unused_sources: false,
      can_undo: false,
      ultimo_aggiornamento: null,
      principale: 's1',
      ordine_usato: ['s1'],
      principale_usato: 's1',
      solo_ricostruzione: false,
    }

    const { container } = renderBar()
    expect(container.firstChild).toBeNull()
  })

  it('mostra riga fonti nuove con pulsante Aggiorna, Estendi e Ricostruisci', () => {
    mockSourcesData = {
      sources: [
        {
          id: 's1',
          tipo: 'audio',
          file: 'p1.mp3',
          impronta: 'fp1',
          aggiunta_il: '2026-10-10',
          ordine: 1,
          nome: 'Parte 1',
          usata: true,
        },
        {
          id: 's2',
          tipo: 'audio',
          file: 'p2.mp3',
          impronta: 'fp2',
          aggiunta_il: '2026-10-10',
          ordine: 2,
          nome: 'Parte 2',
          usata: false,
        },
      ],
      has_unused_sources: true,
      can_undo: false,
      ultimo_aggiornamento: null,
      principale: 's1',
      ordine_usato: ['s1'],
      principale_usato: 's1',
      solo_ricostruzione: false,
    }

    renderBar()

    expect(screen.getByTestId('lesson-update-bar')).toHaveAttribute('data-state', 'new')
    expect(screen.getByText(/Fonti nuove non ancora usate: Parte 2/i)).toBeInTheDocument()

    // Clic (o tocco) su Aggiorna: apre Estendi e Ricostruisci, non avvia niente
    expect(screen.getByTestId('bar-split')).toHaveClass('hidden')
    fireEvent.click(screen.getByTestId('bar-update-main-btn'))
    expect(mockUpdateMutate).not.toHaveBeenCalled()
    expect(screen.getByTestId('bar-split')).toHaveClass('flex')
    expect(screen.getByTestId('bar-update-main-btn')).toHaveAttribute('aria-expanded', 'true')

    // Clic su Estendi esplicito: a job accettato si segue il job
    fireEvent.click(screen.getByTestId('bar-extend-btn'))
    expect(mockUpdateMutate).toHaveBeenCalledWith('extend', expect.anything())
    mockUpdateMutate.mock.calls[0][1].onSuccess({ job_id: 'job-7' })
    expect(mockStartJob).toHaveBeenCalledWith('job-7')

    // Clic su Ricostruisci: apre modale di conferma
    fireEvent.click(screen.getByTestId('bar-rebuild-btn'))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ricostruisci' }))
    expect(mockUpdateMutate).toHaveBeenCalledWith('rebuild', expect.anything())
  })

  it('il gruppo di Aggiorna non si apre al passaggio del mouse, resta aperto dopo Ricostruisci e si chiude solo con Fatto', () => {
    vi.useFakeTimers()
    mockSourcesData = {
      sources: [
        { id: 's1', tipo: 'audio', file: 'p1.mp3', impronta: 'fp1', aggiunta_il: '2026-10-10', ordine: 1, nome: 'Parte 1', usata: false },
      ],
      has_unused_sources: true,
      can_undo: false,
      ultimo_aggiornamento: null,
      principale: 's1',
      ordine_usato: [],
      principale_usato: 's1',
      solo_ricostruzione: false,
    }
    renderBar()

    const mainBtn = screen.getByTestId('bar-update-main-btn')
    const split = screen.getByTestId('bar-split')
    fireEvent.pointerEnter(split.parentElement!)
    expect(split).toHaveClass('hidden')

    fireEvent.click(mainBtn)
    expect(split).toHaveClass('flex')
    const buttons = Array.from(split.querySelectorAll('button'))
    const doneBtn = screen.getByRole('button', { name: 'Fatto' })
    expect(buttons[buttons.length - 1]).toBe(doneBtn)

    fireEvent.click(screen.getByTestId('bar-rebuild-btn'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(split).toHaveClass('flex')
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }))
    expect(split).toHaveClass('flex')

    fireEvent.pointerLeave(split.parentElement!)
    vi.advanceTimersByTime(5000)
    fireEvent.pointerDown(document.body)
    expect(split).toHaveClass('flex')

    fireEvent.click(doneBtn)
    expect(split).toHaveClass('hidden')
    vi.useRealTimers()
  })

  it('mostra opzione Rendi principale l audio se la lezione ha come principale un documento', () => {
    mockSourcesData = {
      sources: [
        {
          id: 'doc1',
          tipo: 'materiale',
          file: 'slide.pdf',
          impronta: 'fp1',
          aggiunta_il: '2026-10-10',
          ordine: 1,
          nome: 'Slide.pdf',
          usata: true,
        },
        {
          id: 's1',
          tipo: 'audio',
          file: 'p1.mp3',
          impronta: 'fp2',
          aggiunta_il: '2026-10-11',
          ordine: 2,
          nome: 'Registrazione',
          usata: false,
        },
      ],
      has_unused_sources: true,
      can_undo: false,
      ultimo_aggiornamento: null,
      principale: 'doc1',
      ordine_usato: ['doc1'],
      principale_usato: 'doc1',
      solo_ricostruzione: false,
    }

    renderBar()

    const primBtn = screen.getByTestId('bar-set-audio-primary-btn')
    expect(primBtn).toBeInTheDocument()

    fireEvent.click(primBtn)
    expect(screen.getByText('Usare la registrazione come fonte principale?')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Usa come principale' }))
    expect(mockPrimaryMutate).toHaveBeenCalledWith('s1')
  })

  it('gestisce solo_ricostruzione con Rimetti com era e Ricostruisci', () => {
    mockSourcesData = {
      sources: [
        {
          id: 's2',
          tipo: 'audio',
          file: 'p2.mp3',
          impronta: 'fp2',
          aggiunta_il: '2026-10-10',
          ordine: 1,
          nome: 'Parte 2',
          usata: true,
        },
        {
          id: 's1',
          tipo: 'audio',
          file: 'p1.mp3',
          impronta: 'fp1',
          aggiunta_il: '2026-10-10',
          ordine: 2,
          nome: 'Parte 1',
          usata: true,
        },
      ],
      has_unused_sources: false,
      can_undo: false,
      ultimo_aggiornamento: null,
      principale: 's2',
      ordine_usato: ['s1', 's2'],
      principale_usato: 's1',
      solo_ricostruzione: true,
    }

    renderBar()

    expect(screen.getByTestId('lesson-update-bar')).toHaveAttribute('data-state', 'rebuild')
    expect(screen.getByText(/Ordine delle registrazioni cambiato: la lezione va ricostruita/i)).toBeInTheDocument()

    // Rimetti com'era: una sola mutazione che rimanda ordine e principale in sequenza
    fireEvent.click(screen.getByTestId('bar-reset-btn'))
    expect(mockReorderMutate).toHaveBeenCalledWith(mockSourcesData)
    expect(mockPrimaryMutate).not.toHaveBeenCalled()

    // Ricostruisci con conferma
    fireEvent.click(screen.getByTestId('bar-solo-rebuild-btn'))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ricostruisci' }))
    expect(mockUpdateMutate).toHaveBeenCalledWith('rebuild', expect.anything())
  })

  it('mostra stato Lezione aggiornata con Annulla e pulsante Chiudi', () => {
    mockSourcesData = {
      sources: [],
      has_unused_sources: false,
      can_undo: true,
      ultimo_aggiornamento: {
        modo: 'extend',
        unita_nuove: 2,
        unita_cambiate: 1,
        il: '2026-10-12T18:00:00Z',
      },
      principale: 's1',
      ordine_usato: ['s1'],
      principale_usato: 's1',
      solo_ricostruzione: false,
    }

    renderBar()

    expect(screen.getByTestId('lesson-update-bar')).toHaveAttribute('data-state', 'done')
    expect(screen.getByText(/Lezione aggiornata · 2 unità nuove, 1 cambiata/i)).toBeInTheDocument()

    // Clic su Annulla aggiornamento
    fireEvent.click(screen.getByTestId('bar-undo-btn'))
    expect(mockUndoMutate).toHaveBeenCalled()

    // Clic su Chiudi (X): nasconde la barra nel client
    fireEvent.click(screen.getByTestId('bar-close-btn'))
    expect(screen.queryByTestId('lesson-update-bar')).not.toBeInTheDocument()
  })

  it("durante il job mostra l'avanzamento e niente Aggiorna", () => {
    mockSourcesData = {
      sources: [], has_unused_sources: true, can_undo: false, ultimo_aggiornamento: null,
      principale: '', ordine_usato: [], principale_usato: null, solo_ricostruzione: false,
    }
    mockJob = { running: true, percent: 40, message: 'Scaletta', error: null }
    renderBar()
    expect(screen.getByTestId('lesson-update-bar')).toHaveAttribute('data-state', 'run')
    expect(screen.getByText(/Aggiornamento in corso · Estendi · Scaletta/)).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40')
    expect(screen.queryByTestId('bar-update-main-btn')).toBeNull()
  })

  it('durante il job mostra la modalità vera del job, anche se il clic era in un\'altra riga', () => {
    mockSourcesData = {
      sources: [], has_unused_sources: true, can_undo: false, ultimo_aggiornamento: null,
      principale: '', ordine_usato: [], principale_usato: null, solo_ricostruzione: false,
    }
    mockJob = { running: true, percent: 10, message: 'Scaletta', error: null, mode: 'rebuild' }
    renderBar()
    expect(screen.getByText(/Aggiornamento in corso · Ricostruisci · Scaletta/)).toBeInTheDocument()
  })

  it("mostra l'errore dell'aggiornamento (409)", () => {
    mockSourcesData = {
      sources: [], has_unused_sources: true, can_undo: false, ultimo_aggiornamento: null,
      principale: '', ordine_usato: [], principale_usato: null, solo_ricostruzione: false,
    }
    mockUpdateError = new Error('La lezione è occupata.')
    renderBar()
    expect(screen.getByRole('alert')).toHaveTextContent('La lezione è occupata.')
  })

  it('la riga torna con un nuovo aggiornamento dopo la ×', () => {
    const view = (il: string): SourcesView => ({
      sources: [], has_unused_sources: false, can_undo: true,
      ultimo_aggiornamento: { modo: 'extend', unita_nuove: 1, unita_cambiate: 0, il },
      principale: '', ordine_usato: [], principale_usato: null, solo_ricostruzione: false,
    })
    mockSourcesData = view('2026-10-12T18:00:00Z')
    const queryClient = new QueryClient()
    const ui = () => <QueryClientProvider client={queryClient}><LessonUpdateBar lessonId={1} /></QueryClientProvider>
    const { rerender } = render(ui())
    fireEvent.click(screen.getByTestId('bar-close-btn'))
    expect(screen.queryByTestId('lesson-update-bar')).toBeNull()
    rerender(ui())
    expect(screen.queryByTestId('lesson-update-bar')).toBeNull()
    // Uscendo e rientrando nella lezione resta chiusa.
    cleanup()
    render(ui())
    expect(screen.queryByTestId('lesson-update-bar')).toBeNull()
    mockSourcesData = view('2026-10-13T09:00:00Z')
    cleanup()
    render(ui())
    expect(screen.getByTestId('lesson-update-bar')).toHaveAttribute('data-state', 'done')
  })
})

it('le fonti usate tolte offrono solo Ricostruisci e Rimetti come era', () => {
  mockSourcesData = { sources: [], has_unused_sources: false, can_undo: false, principale: '', ordine_usato: ['s1'], principale_usato: 's1', solo_ricostruzione: true, fonti_tolte_usate: ['s1'] }
  renderBar()
  expect(screen.getByText('Hai tolto una fonte già usata')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Ricostruisci' })).toBeInTheDocument()
  expect(screen.queryByTestId('bar-extend-btn')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: "Rimetti com'era" }))
  expect(mockReorderMutate).toHaveBeenCalledWith(mockSourcesData)
})

it('con prepare VALID e outline MISSING si vede Continua e non Estendi, e il clic chiama update con rebuild', () => {
  mockLessonData = {
    phases: { prepare: 'VALID', outline: 'MISSING' },
    unit_count: null,
  }
  mockSourcesData = {
    sources: [
      {
        id: 's1',
        tipo: 'audio',
        file: 'lecture.m4a',
        impronta: 'fp1',
        aggiunta_il: '2026-10-10',
        ordine: 1,
        nome: 'lecture.m4a',
        usata: true,
      },
    ],
    has_unused_sources: false,
    can_undo: false,
    ultimo_aggiornamento: null,
    principale: 's1',
    ordine_usato: ['s1'],
    principale_usato: 's1',
    solo_ricostruzione: false,
  }
  renderBar()

  expect(screen.getByTestId('bar-continue-btn')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Continua/ })).toBeInTheDocument()
  expect(screen.queryByTestId('bar-extend-btn')).toBeNull()
  expect(screen.queryByText(/Fonti nuove non ancora usate/)).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /Continua/ }))
  expect(mockUpdateMutate).toHaveBeenCalledWith('rebuild', expect.anything())
})

it('avviso di ricostruisci non cita perdita di decisioni e studio se la lezione non ha unità', () => {
  mockLessonData = {
    phases: { prepare: 'VALID', outline: 'VALID' },
    unit_count: 0,
  }
  mockSourcesData = {
    sources: [
      { id: 's1', tipo: 'audio', file: 'p1.mp3', impronta: 'fp1', aggiunta_il: '2026-10-10', ordine: 1, nome: 'Parte 1', usata: false },
    ],
    has_unused_sources: true,
    can_undo: false,
    ultimo_aggiornamento: null,
    principale: 's1',
    ordine_usato: [],
    principale_usato: 's1',
    solo_ricostruzione: false,
  }
  renderBar()

  fireEvent.click(screen.getByTestId('bar-update-main-btn'))
  fireEvent.click(screen.getByTestId('bar-rebuild-btn'))

  expect(screen.getByText('Ricostruire la lezione?')).toBeInTheDocument()
  expect(screen.queryByText(/perdono decisioni e stato di studio/)).toBeNull()
  expect(screen.getByText(/La scaletta si rifà da zero\./)).toBeInTheDocument()
})

it('chiude l avviso fonti nuove con la X e salva la preferenza con la chiave delle fonti non usate', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  client.setQueryData(['preferences'], {})
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: 's2', error: undefined, response: new Response('{}') } as never)
  vi.spyOn(api, 'GET').mockResolvedValue({ data: { 'lesson.unused-dismissed.1': 's2' }, error: undefined, response: new Response('{}') } as never)
  mockSourcesData = {
    sources: [
      { id: 's1', tipo: 'audio', file: 'p1.mp3', impronta: 'fp1', aggiunta_il: '2026-10-10', ordine: 1, nome: 'Parte 1', usata: true },
      { id: 's2', tipo: 'materiale', file: 'slide.pdf', impronta: 'fp2', aggiunta_il: '2026-10-11', ordine: 2, nome: 'Slide.pdf', usata: false },
    ],
    has_unused_sources: true,
    can_undo: true,
    ultimo_aggiornamento: { modo: 'extend', unita_nuove: 1, unita_cambiate: 0, il: '2026-10-10T10:00:00Z' },
    principale: 's1',
    ordine_usato: ['s1'],
    principale_usato: 's1',
    solo_ricostruzione: false,
  }

  renderBar(1, {}, client)

  const dismissBtn = screen.getByTestId('bar-dismiss-unused-btn')
  expect(dismissBtn).toBeInTheDocument()
  fireEvent.click(dismissBtn)

  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/v1/preferences/{name}', {
      params: { path: { name: 'lesson.unused-dismissed.1' } },
      body: 's2',
    }),
  )
  // Chiusa l'unica segnalazione: non deve mostrare nemmeno lo stato done al suo posto
  expect(screen.queryByTestId('lesson-update-bar')).toBeNull()
})

it('con preferenza salvata uguale alla chiave sparisce in pagina ma resta inPanel senza X', () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['preferences'], { 'lesson.unused-dismissed.1': 's2' })
  vi.spyOn(api, 'GET').mockResolvedValue({ data: { 'lesson.unused-dismissed.1': 's2' }, error: undefined, response: new Response('{}') } as never)
  mockSourcesData = {
    sources: [
      { id: 's1', tipo: 'audio', file: 'p1.mp3', impronta: 'fp1', aggiunta_il: '2026-10-10', ordine: 1, nome: 'Parte 1', usata: true },
      { id: 's2', tipo: 'materiale', file: 'slide.pdf', impronta: 'fp2', aggiunta_il: '2026-10-11', ordine: 2, nome: 'Slide.pdf', usata: false },
    ],
    has_unused_sources: true,
    can_undo: true,
    ultimo_aggiornamento: { modo: 'extend', unita_nuove: 1, unita_cambiate: 0, il: '2026-10-10T10:00:00Z' },
    principale: 's1',
    ordine_usato: ['s1'],
    principale_usato: 's1',
    solo_ricostruzione: false,
  }

  const { unmount } = renderBar(1, {}, client)
  expect(screen.queryByTestId('lesson-update-bar')).toBeNull()
  unmount()

  renderBar(1, { inPanel: true }, client)
  const panelBar = screen.getByTestId('lesson-update-bar')
  expect(panelBar).toHaveAttribute('data-state', 'new')
  expect(panelBar).toHaveClass('mb-0')
  expect(screen.getByTestId('bar-update-main-btn')).toBeInTheDocument()
  expect(screen.queryByTestId('bar-dismiss-unused-btn')).toBeNull()
})

it('con preferenza salvata diversa dalla chiave (nuova fonte aggiunta) l avviso torna in pagina', () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['preferences'], { 'lesson.unused-dismissed.1': 's2' })
  vi.spyOn(api, 'GET').mockResolvedValue({ data: { 'lesson.unused-dismissed.1': 's2' }, error: undefined, response: new Response('{}') } as never)
  mockSourcesData = {
    sources: [
      { id: 's1', tipo: 'audio', file: 'p1.mp3', impronta: 'fp1', aggiunta_il: '2026-10-10', ordine: 1, nome: 'Parte 1', usata: true },
      { id: 's2', tipo: 'materiale', file: 'slide.pdf', impronta: 'fp2', aggiunta_il: '2026-10-11', ordine: 2, nome: 'Slide.pdf', usata: false },
      { id: 's3', tipo: 'appunti', file: 'note.txt', impronta: 'fp3', aggiunta_il: '2026-10-12', ordine: 3, nome: 'Appunti.txt', usata: false },
    ],
    has_unused_sources: true,
    can_undo: false,
    ultimo_aggiornamento: null,
    principale: 's1',
    ordine_usato: ['s1'],
    principale_usato: 's1',
    solo_ricostruzione: false,
  }

  renderBar(1, {}, client)
  expect(screen.getByTestId('lesson-update-bar')).toHaveAttribute('data-state', 'new')
  expect(screen.getByTestId('bar-dismiss-unused-btn')).toBeInTheDocument()
})

it('dopo l aggiornamento stato done con Annulla in pagina e nessuna riga nel pannello', () => {
  localStorage.clear()
  mockLessonData = { phases: { prepare: 'VALID', outline: 'VALID' }, unit_count: 5 }
  mockSourcesData = {
    sources: [
      { id: 's1', tipo: 'audio', file: 'p1.mp3', impronta: 'fp1', aggiunta_il: '2026-10-10', ordine: 1, nome: 'Parte 1', usata: true },
    ],
    has_unused_sources: false,
    can_undo: true,
    ultimo_aggiornamento: { modo: 'extend', unita_nuove: 2, unita_cambiate: 0, il: '2026-10-12T18:00:00Z' },
    principale: 's1',
    ordine_usato: ['s1'],
    principale_usato: 's1',
    solo_ricostruzione: false,
  }

  const { unmount } = renderBar(1, { inPanel: true })
  expect(screen.queryByTestId('lesson-update-bar')).toBeNull()
  unmount()

  renderBar(1)
  expect(screen.getByTestId('lesson-update-bar')).toHaveAttribute('data-state', 'done')
  fireEvent.click(screen.getByTestId('bar-undo-btn'))
  expect(mockUndoMutate).toHaveBeenCalled()
})

describe('LessonUpdateBar · aggiornamento interrotto', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mockJob = { running: false, percent: null, message: null, error: null }
    mockUpdateError = null
    mockLessonData = { phases: { prepare: 'VALID', outline: 'VALID' }, unit_count: 21 }
    mockSourcesData = {
      sources: [
        { id: 's1', tipo: 'audio', file: 'p1.mp3', impronta: 'fp1', aggiunta_il: '2026-10-10', ordine: 1, nome: 'Parte 1', usata: true },
        { id: 's2', tipo: 'materiale', file: 'shock.pdf', impronta: 'fp2', aggiunta_il: '2026-12-25', ordine: 2, nome: 'shock.pdf', usata: false },
      ],
      has_unused_sources: true,
      can_undo: false,
      ultimo_aggiornamento: null,
      principale: 's1',
      ordine_usato: ['s1'],
      principale_usato: 's1',
      solo_ricostruzione: false,
      ripresa: { modo: 'rebuild', unita_fatte: 24, unita_totali: 25 },
    }
  })

  it('mostra Riprendi con le unità già fatte e riprende senza ricominciare', () => {
    renderBar(1)
    const bar = screen.getByTestId('lesson-update-bar')
    expect(bar).toHaveAttribute('data-state', 'resume')
    expect(bar).toHaveTextContent('24 di 25 unità già fatte')
    fireEvent.click(screen.getByTestId('bar-resume-btn'))
    expect(mockUpdateMutate).toHaveBeenCalledWith('resume', expect.anything())
  })

  it('Ricomincia da capo chiede conferma e rilancia la stessa modalità', async () => {
    renderBar(1)
    fireEvent.click(screen.getByTestId('bar-restart-btn'))
    fireEvent.click(await screen.findByRole('button', { name: 'Ricostruisci' }))
    expect(mockUpdateMutate).toHaveBeenCalledWith('rebuild', expect.anything())
  })
})
