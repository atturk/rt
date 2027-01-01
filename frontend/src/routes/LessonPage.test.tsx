import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { api } from '@/api/client'
import { waitFor } from '@testing-library/react'
import type { Schemas } from '@/api/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { FileStatusBar } from '@/components/ui/file-status'
import { LessonPage } from './lessons'

const workflow = vi.hoisted(() => ({
  outline: undefined as Schemas['Outline'] | undefined,
  document: undefined as Schemas['LessonDocument'] | undefined,
  jobs: [] as Schemas['Job'][],
  ready: false,
  notices: [] as NonNullable<Schemas['LessonDetail']['notices']>,
  onSaveStatusChange: undefined as undefined | ((status: { kind: string; message?: string; fading?: boolean }) => void),
}))
const mockDeleteLesson = vi.fn()
const mockDismissNotice = vi.fn()
const mockRetryJob = vi.fn()

vi.mock('@/api/hooks', () => ({
  useLessons: () => ({ data: [] }),
  useLesson: () => ({ data: { id: 1, titolo: 'Acidosi', materia: 'FISIOLOGIA', data: '2026-10-02', docente: 'Rossi', unit_count: 9, duration_seconds: 4800, phases: { rewrite: workflow.ready ? 'VALID' : 'MISSING' }, has_audio: false, notices: workflow.notices, actions: { recall: { available: false, preview: false }, images: { available: false, preview: false }, export_markdown: { available: true, preview: false }, export_zip: { available: true, preview: false } } } }),
  useLessonDocument: () => ({ data: workflow.document }),
  useDeleteLesson: () => ({ mutate: mockDeleteLesson, isPending: false }),
  useDismissLessonNotice: () => ({ mutate: mockDismissNotice, isPending: false }),
}))
vi.mock('@/api/jobs', () => ({
  useJobs: () => ({ data: workflow.jobs }),
  useOutline: () => ({ data: workflow.outline }),
  useJob: () => ({ data: undefined }),
  useApproveOutline: () => ({}),
  useReviseOutline: () => ({}),
  useSuspendOutline: () => ({}),
  useRetryJob: () => ({ mutate: mockRetryJob, isPending: false }),
  useDismissJob: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/components/jobs/JobsIndicator', () => ({ LessonWaiting: () => null }))
vi.mock('@/components/jobs/PhaseProgress', () => ({ PhaseProgress: () => null }))
vi.mock('@/components/lesson/panels/QuestionsPanel', () => ({ QuestionsPanel: () => null }))
vi.mock('@/components/lesson/panels/EnrichmentPanel', () => ({ EnrichmentPanel: () => null }))
vi.mock('@/components/lesson/panels/ClassifierPanel', () => ({ ClassifierPanel: () => null }))
vi.mock('@/components/lesson/LessonEditor', () => ({ LessonEditor: ({ document, locked, unitTasks, onSaveStatusChange }: { document: Schemas['LessonDocument']; locked: boolean; unitTasks?: Record<string, string>; onSaveStatusChange?: (status: { kind: string; message?: string; fading?: boolean }) => void }) => { workflow.onSaveStatusChange = onSaveStatusChange; return <><textarea aria-label="Editor" value={document.markdown} readOnly={locked} onChange={() => undefined} /><output aria-label="Stati unità">{JSON.stringify(unitTasks)}</output></> } }))

// L'anno compare nelle date solo quando non è quello corrente: l'oggi dei test è fisso.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-05T10:00:00') }); localStorage.clear(); workflow.outline = undefined; workflow.document = undefined; workflow.jobs = []; workflow.ready = false; workflow.notices = []; workflow.onSaveStatusChange = undefined; mockDismissNotice.mockReset() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('la preferenza sul server controlla lo stato di studio nell esportazione ZIP', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  client.setQueryData(['preferences'], { 'export.study': true })
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: false, error: undefined, response: new Response('{}') } as never)
  vi.spyOn(api, 'GET').mockResolvedValue({ data: { 'export.study': false }, error: undefined, response: new Response('{}') } as never)
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    headers: new Headers({ 'content-disposition': 'attachment; filename="lezione.rt"' }),
    blob: async () => new Blob(['']),
  } as unknown as Response)
  URL.createObjectURL = vi.fn(() => 'blob:test')
  URL.revokeObjectURL = vi.fn()

  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/lezioni/1']}><Routes><Route path="/lezioni/:lessonId" element={<LessonPage />} /></Routes></MemoryRouter></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Esporta' }))
  const zip = screen.getByRole('menuitem', { name: 'Lezione (.rt)' })
  fireEvent.click(zip)
  expect(globalThis.fetch).toHaveBeenCalledWith('/api/v1/lessons/1/export?format=zip&scope=all&study=1', expect.anything())

  fireEvent.click(screen.getByRole('button', { name: 'Esporta' }))
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Includi lo stato di studio' }))
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/v1/preferences/{name}', { params: { path: { name: 'export.study' } }, body: false }))

  fireEvent.click(screen.getByRole('menuitem', { name: 'Lezione (.rt)' }))
  expect(globalThis.fetch).toHaveBeenCalledWith('/api/v1/lessons/1/export?format=zip&scope=all', expect.anything())

  fireEvent.click(screen.getByRole('button', { name: 'Esporta' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Debug (senza media)' }))
  expect(globalThis.fetch).toHaveBeenCalledWith('/api/v1/lessons/1/export?format=zip&scope=debug', expect.anything())
})

it('PDF: se il browser per la stampa manca mostra il motivo invece di scaricare un file', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'pdf_browser_missing', message: 'Il browser per il PDF si sta ancora scaricando. Riprova tra poco.' } }), { status: 409 }))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={['/lezioni/1']}><Routes><Route path="/lezioni/:lessonId" element={<><LessonPage /><FileStatusBar /></>} /></Routes></MemoryRouter></QueryClientProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Esporta' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'PDF' }))
  expect(await screen.findByText('Il browser per il PDF si sta ancora scaricando. Riprova tra poco.')).toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/lessons/1/export?format=pdf', expect.objectContaining({ credentials: 'same-origin' }))
})

it('mostra i metadati sotto il titolo e le azioni del wireframe Main', () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={['/lezioni/1']}><Routes><Route path="/lezioni/:lessonId" element={<LessonPage />} /></Routes></MemoryRouter></QueryClientProvider>)
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Acidosi')
  expect(screen.getByTestId('lesson-path')).toHaveTextContent('Fisiologia · 2 ott · Rossi')
  expect(screen.getByTestId('lesson-meta')).toHaveTextContent('9 unità · 1 h 20 min')
  expect(document.querySelector('header')).not.toHaveTextContent('Fisiologia')
  const actions = within(screen.getByTestId('lesson-actions'))
  expect(actions.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Domande', 'Studio', 'Arricchimento', 'Verifica', 'Dettagli', 'Esporta', 'Impostazioni della lezione'])
  fireEvent.click(actions.getByRole('button', { name: 'Domande' }))
  expect(screen.getByRole('complementary', { name: 'Domande' })).toBeInTheDocument()
  fireEvent.click(actions.getByRole('button', { name: 'Arricchimento' }))
  expect(screen.getAllByRole('complementary')).toHaveLength(1)
  expect(screen.getByRole('complementary', { name: 'Arricchimento' })).toBeInTheDocument()
})

it('tasti: D apre e chiude Domande, ma non mentre si scrive', () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={['/lezioni/1']}><Routes><Route path="/lezioni/:lessonId" element={<LessonPage />} /></Routes></MemoryRouter></QueryClientProvider>)
  fireEvent.keyDown(window, { key: 'd' })
  expect(screen.getByRole('complementary', { name: 'Domande' })).toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'd' })
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(screen.getByRole('button', { name: 'Verifica' })).toHaveAttribute('aria-keyshortcuts', 'V')
  expect(screen.getByRole('button', { name: 'Arricchimento' })).toHaveAttribute('aria-keyshortcuts', 'A')
  fireEvent.keyDown(window, { key: 'i', metaKey: true })
  expect(screen.queryByRole('complementary')).toBeNull()
  const field = document.createElement('textarea')
  document.body.append(field)
  fireEvent.keyDown(field, { key: 'i' })
  expect(screen.queryByRole('complementary')).toBeNull()
  field.remove()
})

it('passa dalla scaletta ai checkpoint nell’editor, poi al testo completo bloccato fino alla fine dei job', async () => {
  workflow.outline = { lesson_title: 'Acidosi', approved: false, timer_suspended: true, macro_sections: [{ id: '1', title: 'Sezione', units: ['1.1', '1.2'].map((id) => ({ id, title: `Unità ${id}`, key_concepts: [], start_segment_id: 's1', end_segment_id: 's2' })) }] }
  workflow.jobs = [{ id: 'j', type: 'run_pipeline', payload: {}, state: 'waiting_for_decision', decision: { kind: 'outline_approval' }, attempts: 1, cancel_requested: false, dismissed: false }]
  const client = new QueryClient()
  const component = () => <QueryClientProvider client={client}><MemoryRouter initialEntries={['/lezioni/1']}><Routes><Route path="/lezioni/:lessonId" element={<LessonPage />} /></Routes></MemoryRouter></QueryClientProvider>
  const view = render(component())
  expect(screen.getByTestId('outline-approval')).toBeInTheDocument()
  expect(screen.queryByLabelText('Editor')).toBeNull()
  workflow.outline = { ...workflow.outline, approved: true }
  workflow.jobs = [{ ...workflow.jobs[0], state: 'running', progress: { phase: 'rewrite', unit_id: '1.2' } }]
  workflow.document = { markdown: '## 1. Sezione\n### 1.1 Unità\n00:00\nTesto dal checkpoint.', html: '', final: false, pending: false, sections: [{ unit_id: '1.1', title: 'Unità', start_segment_id: 's1', end_segment_id: 's2' }] }
  view.rerender(component())
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Editor')).value).toContain('Testo dal checkpoint.')
  expect(screen.getByLabelText('Stati unità')).toHaveTextContent('"1.1":"done","1.2":"working"')
  workflow.ready = true
  workflow.document = { ...workflow.document, markdown: 'Documento completo' }
  workflow.jobs = [{ ...workflow.jobs[0], type: 'unit_relevance', progress: { phase: 'unit_relevance' } }]
  view.rerender(component())
  expect(screen.getByLabelText('Editor')).toHaveValue('Documento completo')
  expect(screen.getByLabelText('Editor')).toHaveAttribute('readonly')
  expect(screen.getByLabelText('Stati unità')).toBeEmptyDOMElement()
  workflow.jobs = []
  view.rerender(component())
  expect(screen.getByLabelText('Editor')).not.toHaveAttribute('readonly')
})

it('una lezione già rielaborata resta leggibile anche senza approvazione della scaletta persistita', async () => {
  workflow.ready = true
  workflow.outline = { lesson_title: 'Acidosi', approved: false, timer_suspended: false, macro_sections: [] }
  workflow.document = { markdown: 'Lezione importata', html: '', sections: [], final: true, pending: false }
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={['/lezioni/1']}><Routes><Route path="/lezioni/:lessonId" element={<LessonPage />} /></Routes></MemoryRouter></QueryClientProvider>)
  expect(await screen.findByLabelText('Editor')).toHaveValue('Lezione importata')
  expect(screen.queryByTestId('outline-approval')).toBeNull()
})

it('mostra il riquadro di errore se l’ultimo job è fallito, con Riprova ed Elimina', () => {
  workflow.jobs = [
    {
      id: 'job-fail-1',
      type: 'ingest_audio',
      state: 'failed',
      error: 'Il file audio non è leggibile o è danneggiato.',
      attempts: 1,
      cancel_requested: false,
      dismissed: false,
      payload: {},
    } as Schemas['Job'],
  ]
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/lezioni/1']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )

  const banner = screen.getByTestId('failed-lesson-banner')
  expect(banner).toBeInTheDocument()
  expect(banner).toHaveTextContent('Il file audio non è leggibile o è danneggiato.')

  const retryBtn = within(banner).getByRole('button', { name: 'Riprova' })
  expect(retryBtn).toBeInTheDocument()
  fireEvent.click(retryBtn)
  expect(mockRetryJob).toHaveBeenCalledWith('job-fail-1', expect.anything())

  const deleteBtn = within(banner).getByRole('button', { name: 'Elimina' })
  expect(deleteBtn).toBeInTheDocument()
  fireEvent.click(deleteBtn)

  expect(screen.getByRole('dialog', { name: 'Elimina «Acidosi»' })).toBeInTheDocument()
  const confirmDeleteBtn = within(screen.getByRole('dialog', { name: 'Elimina «Acidosi»' })).getByRole('button', { name: 'Elimina' })
  fireEvent.click(confirmDeleteBtn)
  expect(mockDeleteLesson).toHaveBeenCalled()
})

it('mostra il messaggio leggibile error_message invece del testo tecnico nel riquadro di errore', () => {
  workflow.jobs = [
    {
      id: 'job-fail-2',
      type: 'ingest_audio',
      state: 'failed',
      error: "SetupError: Trascrizione macparakeet-cli JSON fallita per 'finto-audio.mp3' (codice uscita: 1). Dettagli errore:",
      error_message: "Non riesco a leggere l'audio «finto-audio.mp3».",
      attempts: 1,
      cancel_requested: false,
      dismissed: false,
      payload: {},
    } as Schemas['Job'],
  ]
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/lezioni/1']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )

  const banner = screen.getByTestId('failed-lesson-banner')
  expect(banner).toBeInTheDocument()
  expect(banner).toHaveTextContent("Non riesco a leggere l'audio «finto-audio.mp3».")
  expect(banner.querySelector('p')).not.toHaveTextContent('SetupError')
  const details = banner.querySelector('details')
  expect(details).not.toBeNull()
  expect(details).not.toHaveAttribute('open')
  expect(details).toHaveTextContent('SetupError')
})

it('se la trascrizione è fallita e manca il documento, non mostra la bozza dell editor sotto al banner di errore', () => {
  workflow.document = {
    markdown: 'Questa lezione non è ancora pronta.',
    html: '',
    final: false,
    pending: true,
    sections: [],
  }
  workflow.jobs = [
    {
      id: 'job-fail-empty',
      type: 'run_pipeline',
      state: 'failed',
      error: 'SetupError: macparakeet-cli non trovato.',
      error_message: 'macparakeet-cli non trovato.',
      attempts: 1,
      cancel_requested: false,
      dismissed: false,
      payload: {},
    } as Schemas['Job'],
  ]
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/lezioni/1']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const banner = screen.getByTestId('failed-lesson-banner')
  expect(banner).toHaveTextContent('macparakeet-cli non trovato.')
  expect(within(banner).getByRole('button', { name: 'Riprova' })).toBeInTheDocument()
  expect(screen.queryByTestId('document-preview-note')).toBeNull()
  expect(screen.queryByLabelText('Editor')).toBeNull()
})

it('se la lezione ha contenuto e fallisce un job secondario, mostra un piccolo avviso chiudibile senza Elimina', () => {
  workflow.ready = true
  workflow.document = { markdown: 'Lezione completa', html: '', sections: [], final: true, pending: false }
  workflow.jobs = [
    {
      id: 'j-recall-err',
      type: 'recall_generate',
      payload: {},
      state: 'failed',
      error: 'Traceback technical error',
      error_message: 'Generazione domande interrotta.',
      attempts: 1,
      cancel_requested: false,
      dismissed: false,
    },
  ]
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/lezioni/1']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  expect(screen.queryByTestId('failed-lesson-banner')).toBeNull()
  const notice = screen.getByTestId('failed-job-notice')
  expect(notice).toHaveTextContent('Generazione domande interrotta.')
  expect(within(notice).getByText('Dettagli')).toBeInTheDocument()
  expect(within(notice).getByRole('button', { name: 'Chiudi' })).toBeInTheDocument()
  expect(within(notice).queryByRole('button', { name: 'Elimina' })).toBeNull()
})

it('su errore di modello mancante mostra Configura invece di Riprova e nasconde l avviso se dismissed', () => {
  workflow.ready = false
  workflow.jobs = [
    {
      id: 'j-missing',
      type: 'run_pipeline',
      payload: {},
      state: 'failed',
      error: 'RouteNotConfiguredError: outline',
      error_message: 'Per scrivere la lezione manca il modello per Scaletta: completa la configurazione in Impostazioni › Modelli.',
      result: { code: 'missing_model', details: { path: '/impostazioni/modelli' } },
      attempts: 1,
      cancel_requested: false,
      dismissed: false,
    },
  ]
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/lezioni/1']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const banner = screen.getByTestId('failed-lesson-banner')
  expect(within(banner).queryByRole('button', { name: 'Riprova' })).toBeNull()
  expect(within(banner).getByRole('link', { name: 'Configura' })).toBeInTheDocument()
})


it('mostra l avviso persistente sulle slide fallite con link a Componenti di RT e pulsante Chiudi', () => {
  workflow.notices = [
    {
      id: 'slide_render_failed',
      message: 'Non sono riuscito a convertire le slide in immagini: RT ha usato solo il testo. Controlla Componenti di RT.',
      link: '/impostazioni/lavorazione#componenti',
      link_label: 'Componenti di RT',
    },
  ]
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={['/lezioni/1']}><Routes><Route path="/lezioni/:lessonId" element={<LessonPage />} /></Routes></MemoryRouter></QueryClientProvider>)
  const banner = screen.getByTestId('lesson-notice-slide_render_failed')
  expect(banner).toHaveTextContent('Non sono riuscito a convertire le slide in immagini')
  const link = within(banner).getByRole('link', { name: 'Componenti di RT' })
  expect(link).toHaveAttribute('href', '/impostazioni/lavorazione#componenti')
  fireEvent.click(within(banner).getByRole('button', { name: 'Chiudi' }))
  expect(mockDismissNotice).toHaveBeenCalledWith('slide_render_failed')
})

it('con il pannello Domande aperto non duplica nella colonna lezione l errore di recall_generate', () => {
  workflow.ready = true
  workflow.document = { markdown: 'Lezione completa', html: '', sections: [], final: true, pending: false }
  workflow.jobs = [
    {
      id: 'j-recall-err',
      type: 'recall_generate',
      payload: {},
      state: 'failed',
      error: '{"error":{"message":"API key expired","code":401}}',
      error_message: 'La chiave API del servizio di IA manca o non è valida: controllala in Impostazioni › Modelli.',
      attempts: 1,
      cancel_requested: false,
      dismissed: false,
    },
  ]
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/lezioni/1?panel=domande']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  expect(screen.queryByTestId('failed-job-notice')).toBeNull()
})

it('details-dot presente con fonti nuove, sparisce alla X e resta con solo_ricostruzione anche se chiusa', async () => {
  workflow.ready = true
  workflow.document = { markdown: 'Lezione completa', html: '', sections: [], final: true, pending: false }
  const sourcesPayload = {
    sources: [
      { id: 's1', tipo: 'audio', file: 'p1.mp3', impronta: 'fp1', aggiunta_il: '2026-10-10', ordine: 1, nome: 'Parte 1', usata: true },
      { id: 's2', tipo: 'materiale', file: 'slide.pdf', impronta: 'fp2', aggiunta_il: '2026-10-11', ordine: 2, nome: 'Slide.pdf', usata: false },
    ],
    has_unused_sources: true,
    can_undo: false,
    ultimo_aggiornamento: null,
    principale: 's1',
    ordine_usato: ['s1'],
    principale_usato: 's1',
    solo_ricostruzione: false,
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  client.setQueryData(['preferences'], {})
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/v1/lessons/1/sources') return { data: sourcesPayload, error: undefined, response: new Response('{}') }
    if (path === '/api/v1/preferences') return { data: client.getQueryData(['preferences']) ?? {}, error: undefined, response: new Response('{}') }
    return { data: [], error: undefined, response: new Response('[]') }
  }) as never)
  vi.spyOn(api, 'PUT').mockResolvedValue({ data: 's2', error: undefined, response: new Response('{}') } as never)

  const { unmount } = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/lezioni/1']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )

  expect(await screen.findByTestId('details-dot')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Dettagli · fonti nuove' })).toBeInTheDocument()

  fireEvent.click(screen.getByTestId('bar-dismiss-unused-btn'))
  await waitFor(() => expect(screen.queryByTestId('details-dot')).toBeNull())
  expect(screen.getByRole('button', { name: 'Dettagli' })).toBeInTheDocument()
  unmount()

  // Con solo_ricostruzione anche se fonti nuove chiuse: pallino presente
  const clientRebuild = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  clientRebuild.setQueryData(['preferences'], { 'lesson.unused-dismissed.1': 's2' })
  vi.spyOn(api, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/v1/lessons/1/sources') {
      return { data: { ...sourcesPayload, solo_ricostruzione: true }, error: undefined, response: new Response('{}') }
    }
    if (path === '/api/v1/preferences') return { data: { 'lesson.unused-dismissed.1': 's2' }, error: undefined, response: new Response('{}') }
    return { data: [], error: undefined, response: new Response('[]') }
  }) as never)

  render(
    <QueryClientProvider client={clientRebuild}>
      <MemoryRouter initialEntries={['/lezioni/1']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )

  expect(await screen.findByTestId('details-dot')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Dettagli · fonti nuove' })).toBeInTheDocument()
})

it('mostra lo stato del salvataggio come icona fissa nella barra senza nota Bozza sopra il testo', async () => {
  const { act } = await import('@testing-library/react')
  workflow.ready = true
  workflow.document = { markdown: 'Testo iniziale', html: '', sections: [], final: false, pending: false }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/lezioni/1']}>
        <Routes>
          <Route path="/lezioni/:lessonId" element={<LessonPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(tree())
  const header = document.querySelector('header')!
  const editor = screen.getByLabelText('Editor')
  const aboveContainer = editor.parentElement!

  // Nessun paragrafo "Bozza" né quando final è false né quando diventa true
  expect(screen.queryByTestId('document-preview-note')).toBeNull()
  const initialChildrenCount = aboveContainer.children.length

  const statusSlot = within(header).getByTestId('editor-status')
  expect(statusSlot).toHaveAttribute('data-status', 'idle')
  expect(statusSlot.className).toContain('size-(--control-size)')

  for (const [kind, label] of [
    ['pending', 'Modifiche da salvare'],
    ['saving', 'Salvo…'],
    ['saved', 'Salvato'],
  ] as const) {
    act(() => { workflow.onSaveStatusChange?.({ kind }) })
    const icon = within(header).getByTestId('editor-status')
    expect(icon).toHaveAttribute('data-status', kind)
    expect(icon).toHaveAttribute('aria-label', label)
    expect(icon.parentElement!.className).toContain('size-(--control-size)')
    expect(aboveContainer.children.length).toBe(initialChildrenCount)
  }

  workflow.document = { markdown: 'Testo iniziale', html: '', sections: [], final: true, pending: false }
  view.rerender(tree())
  expect(screen.queryByTestId('document-preview-note')).toBeNull()
  expect(aboveContainer.children.length).toBe(initialChildrenCount)
})
