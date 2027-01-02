import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { api } from '@/api/client'
import { imageKeys } from '@/api/images'
import { GlobalFileDrop } from '@/components/shell/GlobalFileDrop'
import { EnrichmentPanel } from './EnrichmentPanel'

const mockNavigate = vi.fn()
vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>()
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  }
})

const ok = (data: unknown) => ({ data, error: undefined, response: new Response('{}', { status: 200 }) })

const sampleImages = [
  { name: 'img1.png', url: '/api/v1/lessons/5/img1.png', in_document: true, macro_ids: ['1'], descritta: true, in_assets: true },
  { name: 'img2.png', url: '/api/v1/lessons/5/img2.png', in_document: false, source: 'pdf', descritta: false, in_assets: true },
]

const sampleElements = [
  { id: 'el-1', kind: 'interactive', form: 'schema', unit_id: '1.3', title: 'Formula del gap', status: 'proposed' },
  { id: 'el-2', kind: 'interactive', unit_id: '2.2', title: 'Diagramma di flusso', status: 'dismissed' },
  {
    id: 'el-3',
    kind: 'interactive', form: 'schema',
    unit_id: '1.1',
    title: 'Infografica 1.1',
    description: 'Rappresentazione del gap anionico',
    mode: 'static',
    concept: 'Genera un diagramma del gap anionico',
    prompt: 'Genera un diagramma del gap anionico',
    status: 'ready',
    asset_image: 'assets/enrichment/gap.png',
  },
]

function mockApi(reads: Record<string, () => Promise<unknown>> = {}) {
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (reads[path]) return reads[path]()
    if (path === '/api/v1/lessons/{lesson_id}') return Promise.resolve(ok({ id: 5, materia: 'FISIOLOGIA' }))
    if (path === '/api/v1/archive/summary') return Promise.resolve(ok({ file: 124, da_continuare: 2 }))
    if (path === '/api/v1/lessons/{lesson_id}/sources') return Promise.resolve(ok({ sources: [] }))
    if (path === '/api/v1/lessons/{lesson_id}/images') return Promise.resolve(ok({ images: sampleImages }))
    if (path === '/api/v1/lessons/{lesson_id}/enrichment')
      return Promise.resolve(ok({ elements: sampleElements, units: [{ id: '1.3', title: 'Gap' }] }))
    if (path === '/api/v1/lessons/{lesson_id}/outline')
      return Promise.resolve(ok({ macro_sections: [{ id: '1', title: 'M1', units: [{ id: '1.3', title: 'U1.3' }] }] }))
    if (path === '/api/v1/lessons/{lesson_id}/document')
      return Promise.resolve(
        ok({
          markdown: '# Doc\n\n### 1.2 Continuità\n![img](assets/images/img1.png)\n',
          sections: [],
        }),
      )
    return Promise.resolve(ok({}))
  }) as never)
  return vi.spyOn(api, 'POST').mockResolvedValue(ok({ job_id: 'j1' }) as never)
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <EnrichmentPanel lessonId={5} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

afterEach(() => vi.restoreAllMocks())

describe('EnrichmentPanel', () => {
  it('distingue le letture lente dagli errori e conserva media e selezione durante i tentativi', async () => {
    const unavailable = { response: new Response('{}', { status: 503 }) }
    let finishImages!: (result: unknown) => void
    const images = ok({ images: sampleImages })
    const readImages = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finishImages = resolve }))
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValue(images)
    const readIdeas = vi.fn()
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValue(ok({ elements: sampleElements.slice(0, 1), units: [] }))
    mockApi({
      '/api/v1/lessons/{lesson_id}/images': readImages,
      '/api/v1/lessons/{lesson_id}/enrichment': readIdeas,
    })

    const client = renderPanel()
    const ideasError = await screen.findByRole('alert')
    expect(ideasError).toHaveTextContent('Impossibile caricare le idee.')
    expect(screen.getByText('Caricamento dei media…')).toBeVisible()
    expect(screen.queryByText(/^Nessun medi[ao]/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^Nessuna idea\./)).not.toBeInTheDocument()
    await act(async () => finishImages(images))
    const tile = within(await screen.findByTestId('media-cell-img1.png')).getByRole('button', { pressed: false, name: /^Immagine/ })
    fireEvent.click(tile)

    fireEvent.click(within(ideasError).getByRole('button', { name: 'Riprova' }))
    expect(await screen.findByText('Formula del gap')).toBeVisible()
    expect(readIdeas).toHaveBeenCalledTimes(2)
    expect(tile).toHaveAttribute('aria-pressed', 'true')

    await act(async () => client.invalidateQueries({ queryKey: imageKeys.list(5) }))
    const imagesError = await screen.findByRole('alert')
    expect(imagesError).toHaveTextContent('Impossibile caricare le immagini.')
    expect(tile).toBeVisible()
    expect(tile).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(imagesError).getByRole('button', { name: 'Riprova' }))
    await waitFor(() => expect(imagesError).not.toBeInTheDocument())
    expect(readImages).toHaveBeenCalledTimes(3)
    expect(tile).toHaveAttribute('aria-pressed', 'true')
  })

  it('mostra lo stato vuoto dei media e l’azione per le idee se manca la bozza', async () => {
    const readIdeas = vi.fn()
    mockApi({
      '/api/v1/lessons/{lesson_id}': async () => ok({ id: 5, materia: 'FISIOLOGIA', phases: { rewrite: 'MISSING' } }),
      '/api/v1/lessons/{lesson_id}/images': async () => ok({ images: [] }),
      '/api/v1/lessons/{lesson_id}/enrichment': readIdeas,
    })
    renderPanel()
    expect(await screen.findByText('Nessun media presente nella lezione.')).toBeVisible()
    expect(screen.getByText('Rielabora la lezione per trovare idee.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Analizza la lezione' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByText('Caricamento delle idee…')).not.toBeInTheDocument()
    expect(readIdeas).not.toHaveBeenCalled()
  })

  it('mostra i media della lezione con anteprima reale e gestisce il clic', async () => {
    mockApi()
    const scrollHandler = vi.fn()
    window.addEventListener('rt-editor-scroll', scrollHandler)

    renderPanel()

    expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()
    // img1.png si trova sotto ### 1.2 Continuità nel markdown, quindi l'unità rilevata è 1.2
    expect(screen.getByLabelText(/Immagine 1.2: vai nel testo/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/Immagine da PDF: vai nel testo/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/Infografica 1.1: vai nel testo/i)).toBeInTheDocument()

    // Anteprima reale per l'elemento completato el-3
    const previewImg = screen.getByRole('img', { name: 'Infografica 1.1' })
    expect(previewImg).toHaveAttribute('src', '/api/v1/lessons/5/assets/enrichment/gap.png')

    // Clic su un'immagine invia l'evento rt-editor-scroll
    fireEvent.click(screen.getByLabelText(/Immagine 1.2: vai nel testo/i))
    expect(scrollHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { imageName: 'img1.png', unitId: '1.2' },
      }),
    )

    // Clic sull'infografica invia l'evento rt-editor-scroll
    fireEvent.click(screen.getByLabelText(/Infografica 1.1: vai nel testo/i))
    expect(scrollHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { unitId: '1.1', imageName: 'gap.png' },
      }),
    )

    window.removeEventListener('rt-editor-scroll', scrollHandler)
  })

  it('le idee già generate non mostrano "Genera" nella lista idee', async () => {
    mockApi()
    renderPanel()

    expect(await screen.findByText('Formula del gap')).toBeInTheDocument()
    // Formula del gap è proposta: mostra Genera
    expect(screen.getByRole('button', { name: /Genera/i })).toBeInTheDocument()
    // L'elemento completato Infografica 1.1 non è presente nella lista idee come proposta da generare
    expect(within(screen.getByRole('list', { name: 'Elenco idee' })).queryByText('Infografica 1.1')).not.toBeInTheDocument()
  })

  it('apre la scheda di caricamento; la ricerca web non c\'è più', async () => {
    mockApi()
    renderPanel()

    expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

    // Clicca Aggiungi
    fireEvent.click(screen.getByRole('button', { name: /Aggiungi immagini/i }))
    expect(screen.getByText('Aggiungi PDF o foto')).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: /Cerca immagini sul web/i })).not.toBeInTheDocument()
  })

  it('la "i" su un elemento dell\'arricchimento mostra i campi e non chiama /media/info', async () => {
    mockApi()
    renderPanel()

    expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

    // Seleziona l'infografica dell'arricchimento
    const item = screen.getByRole('button', { name: /Infografica 1\.1/i })
    fireEvent.click(item)

    // Clicca sul pulsante informazioni nella selection bar
    const infoBtn = screen.getByTestId('info-media-button')
    fireEvent.click(infoBtn)

    // Si apre la modale delle informazioni
    const modal = await screen.findByTestId('image-info-modal')
    expect(within(modal).getByTestId('enrichment-info')).toBeInTheDocument()

    // Mostra tipo, unità, titolo, descrizione, modalità e prompt
    expect(within(modal).getByText('Elemento interattivo')).toBeInTheDocument()
    expect(within(modal).getByText('Unità 1.1')).toBeInTheDocument()
    expect(within(modal).getByText('Statica')).toBeInTheDocument()
    expect(within(modal).getByText('Infografica 1.1')).toBeInTheDocument()
    expect(within(modal).getByText('Rappresentazione del gap anionico')).toBeInTheDocument()
    expect(within(modal).getByText('Genera un diagramma del gap anionico')).toBeInTheDocument()

    // Verifica che api.GET non sia mai stato chiamato con /media/info
    const getCalls = vi.mocked(api.GET).mock.calls as unknown[][]
    const calledMediaInfo = getCalls.some((args) => String(args[0]).includes('media/info'))
    expect(calledMediaInfo).toBe(false)
  })

  it('doppio clic su un elemento interattivo dell\'arricchimento apre il viewer con interactiveUrl', async () => {
    const interactiveElements = [
      {
        id: 'el-interactive',
        kind: 'interactive',
        unit_id: '1.1',
        title: 'Visualizzazione Vie apoptosi',
        description: 'Vie intrinseca ed estrinseca',
        mode: 'interactive',
        concept: 'Simulatore vie apoptosi',
        prompt: 'Simulatore vie apoptosi',
        status: 'ready',
        asset_image: 'assets/enrichment/apoptosi.png',
        asset_html: 'assets/enrichment/apoptosi.html',
      },
    ]

    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/lessons/{lesson_id}') return Promise.resolve(ok({ id: 5, materia: 'FISIOLOGIA' }))
      if (path === '/api/v1/archive/summary') return Promise.resolve(ok({ file: 124, da_continuare: 2 }))
      if (path === '/api/v1/lessons/{lesson_id}/sources') return Promise.resolve(ok({ sources: [] }))
      if (path === '/api/v1/lessons/{lesson_id}/images') return Promise.resolve(ok({ images: [] }))
      if (path === '/api/v1/lessons/{lesson_id}/enrichment')
        return Promise.resolve(ok({ elements: interactiveElements, units: [{ id: '1.1', title: 'Apoptosi' }] }))
      if (path === '/api/v1/lessons/{lesson_id}/outline')
        return Promise.resolve(ok({ macro_sections: [{ id: '1', title: 'M1', units: [{ id: '1.1', title: 'Apoptosi' }] }] }))
      if (path === '/api/v1/lessons/{lesson_id}/document')
        return Promise.resolve(ok({ markdown: '# Doc\n\n### 1.1 Apoptosi\n' }))
      return Promise.resolve(ok({}))
    }) as unknown as typeof api.GET)

    const viewerListener = vi.fn()
    window.addEventListener('rt-image-viewer-open', viewerListener)

    renderPanel()

    expect(await screen.findByText(/Media della lezione · 1/)).toBeInTheDocument()

    // C'è il badge «Interattiva»
    expect(screen.getByTestId('interactive-badge')).toBeInTheDocument()
    expect(screen.getByTestId('interactive-badge')).toHaveTextContent('Interattiva')

    // Doppio clic sulla cella della visualizzazione
    const btn = screen.getByRole('button', { name: /Visualizzazione Vie apoptosi/i })
    fireEvent.doubleClick(btn)

    expect(viewerListener).toHaveBeenCalledTimes(1)
    const customEvent = viewerListener.mock.calls[0][0] as CustomEvent
    expect(customEvent.detail.images[0].interactiveUrl).toBe('/api/v1/lessons/5/assets/enrichment/apoptosi.html?v=vista1')

    window.removeEventListener('rt-image-viewer-open', viewerListener)
  })

  it('mostra le idee e permette di generare o ignorare', async () => {
    const post = mockApi()
    renderPanel()

    expect(await screen.findByText('Formula del gap')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Genera/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ignora' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Genera/i }))
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/api/v1/lessons/{lesson_id}/enrichment/generate',
        expect.objectContaining({
          params: { path: { lesson_id: 5 } },
          body: expect.objectContaining({ element_id: 'el-1' }),
        }),
      ),
    )

    // Clicca ignora
    fireEvent.click(screen.getByRole('button', { name: 'Ignora' }))
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/api/v1/lessons/{lesson_id}/enrichment/{element_id}/action',
        expect.objectContaining({
          params: { path: { lesson_id: 5, element_id: 'el-1' } },
          body: { action: 'dismiss' },
        }),
      ),
    )

    // Mostra ignorate (ora IconButton nell'header)
    const toggleIgnored = screen.getByRole('button', { name: 'Mostra le 1 ignorate' })
    expect(toggleIgnored).toBeInTheDocument()
    fireEvent.click(toggleIgnored)
    expect(screen.getByText('Diagramma di flusso')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ripristina' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nascondi le 1 ignorate' })).toBeInTheDocument()
  })
})

it('aggiunge i file trascinati ai file scelti, ignora gli altri e impedisce il velo globale', async () => {
  const post = mockApi()
  const globalDrop = vi.fn()
  renderPanel()
  render(<GlobalFileDrop onDropFiles={globalDrop} />)
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi immagini (PDF o foto)' }))
  const selected = new File(['pdf'], 'slide.pdf', { type: 'application/pdf' })
  const photo = new File(['photo'], 'foto.HEIC', { type: '' })
  const ignored = new File(['audio'], 'audio.wav', { type: 'audio/wav' })
  fireEvent.change(screen.getByLabelText('PDF o foto'), { target: { files: [selected] } })
  const card = screen.getByTestId('enrichment-upload')
  const dataTransfer = { types: ['Files'], files: [photo, ignored] }
  fireEvent.dragEnter(card, { dataTransfer })
  fireEvent.dragOver(card, { dataTransfer })
  expect(card).toHaveClass('border-foreground', 'bg-muted')
  expect(screen.queryByTestId('global-drop-veil')).not.toBeInTheDocument()
  fireEvent.drop(card, { dataTransfer })
  expect(card).not.toHaveClass('border-foreground')
  expect(globalDrop).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('Formato non supportato: audio.wav')
  fireEvent.click(screen.getByRole('button', { name: 'Carica (2)' }))
  await vi.waitFor(() => expect(post).toHaveBeenCalled())
  const options = post.mock.calls[0][1] as { bodySerializer: () => FormData }
  const body = options.bodySerializer()
  expect(body.getAll('files').map((file) => (file as File).name)).toEqual(['slide.pdf', 'foto.HEIC'])
})

it('AR5: illumina il pannello al trascinamento di media e apre il riquadro di caricamento al rilascio', () => {
  renderPanel()
  expect(screen.queryByTestId('enrichment-drop-veil')).not.toBeInTheDocument()
  expect(screen.queryByTestId('enrichment-upload')).not.toBeInTheDocument()

  // Drag attivo
  act(() => {
    window.dispatchEvent(
      new CustomEvent('rt-enrichment-media-drag', { detail: { active: true } }),
    )
  })
  expect(screen.getByTestId('enrichment-drop-veil')).toBeInTheDocument()
  expect(screen.getByText('Rilascia per aggiungere ai media della lezione')).toBeInTheDocument()

  // Rilascio di un PDF
  const pdf = new File(['slide content'], 'lezione-slide.pdf', { type: 'application/pdf' })
  act(() => {
    window.dispatchEvent(
      new CustomEvent('rt-enrichment-media-drop', { detail: { files: [pdf] } }),
    )
  })

  // Il velo scompare e la scheda di caricamento si apre con il file
  expect(screen.queryByTestId('enrichment-drop-veil')).not.toBeInTheDocument()
  expect(screen.getByTestId('enrichment-upload')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Carica (1)' })).toBeInTheDocument()
})

it('mostra i file scelti nella lista, permette di rimuoverli e Annulla li scarta', () => {
  mockApi()
  renderPanel()
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi immagini (PDF o foto)' }))

  const input = screen.getByLabelText('PDF o foto')
  const file1 = new File(['pdf1'], 'appunti.pdf', { type: 'application/pdf' })
  const file2 = new File(['img2'], 'foto.jpg', { type: 'image/jpeg' })

  // Scegliendo un file, compare nella lista "File scelti" e il pulsante dice "Carica (1)"
  fireEvent.change(input, { target: { files: [file1] } })
  const list = screen.getByRole('list', { name: 'File scelti' })
  expect(within(list).getByText('appunti.pdf')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Carica (1)' })).toBeEnabled()

  // Scegliendo un secondo file
  fireEvent.change(input, { target: { files: [file2] } })
  expect(within(list).getByText('foto.jpg')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Carica (2)' })).toBeEnabled()

  // Rimuovi toglie il file
  fireEvent.click(screen.getByRole('button', { name: 'Rimuovi appunti.pdf' }))
  expect(within(list).queryByText('appunti.pdf')).not.toBeInTheDocument()
  expect(within(list).getByText('foto.jpg')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Carica (1)' })).toBeEnabled()

  // Rimuovendo anche il secondo, il pulsante torna a "Carica" disabilitato
  fireEvent.click(screen.getByRole('button', { name: 'Rimuovi foto.jpg' }))
  expect(screen.queryByRole('list', { name: 'File scelti' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Carica' })).toBeDisabled()

  // File trascinato sulla scheda compare nella lista
  const card = screen.getByTestId('enrichment-upload')
  const dropFile = new File(['drop'], 'slide.pdf', { type: 'application/pdf' })
  fireEvent.drop(card, { dataTransfer: { types: ['Files'], files: [dropFile] } })
  const updatedList = screen.getByRole('list', { name: 'File scelti' })
  expect(within(updatedList).getByText('slide.pdf')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Carica (1)' })).toBeEnabled()

  // Premere Annulla e riaprire la scheda: lista vuota, Carica disabilitato
  fireEvent.click(screen.getByRole('button', { name: 'Annulla' }))
  expect(screen.queryByTestId('enrichment-upload')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi immagini (PDF o foto)' }))
  expect(screen.getByTestId('enrichment-upload')).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'File scelti' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Carica' })).toBeDisabled()
})

it('di base la vista dei media è a righe, il pulsante passa a griglia e salva in localStorage', async () => {
  localStorage.removeItem('rt.media.view')
  mockApi()
  renderPanel()

  expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

  // Di base la vista è a righe: c'è il pulsante per passare a griglia
  const toggleBtn = screen.getByRole('button', { name: 'Vista a griglia' })
  expect(toggleBtn).toBeInTheDocument()

  // Clic passa a griglia
  fireEvent.click(toggleBtn)
  expect(localStorage.getItem('rt.media.view')).toBe('grid')
  expect(screen.getByRole('button', { name: 'Una pagina per riga' })).toBeInTheDocument()

  // Clic torna a righe
  fireEvent.click(screen.getByRole('button', { name: 'Una pagina per riga' }))
  expect(localStorage.getItem('rt.media.view')).toBe('rows')
  expect(screen.getByRole('button', { name: 'Vista a griglia' })).toBeInTheDocument()
})

it('la galleria seleziona e scrolla all’evento rt-media-select con animazione rt-media-flash', async () => {
  mockApi()
  renderPanel()
  expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

  const cell = await screen.findByTestId('media-cell-img1.png')
  const scrollMock = vi.fn()
  cell.scrollIntoView = scrollMock

  act(() => {
    window.dispatchEvent(
      new CustomEvent('rt-media-select', { detail: { name: 'img1.png' } }),
    )
  })

  expect(scrollMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
  const btn = cell.querySelector('button')
  expect(btn).toHaveAttribute('aria-pressed', 'true')
  expect(cell).toHaveClass('rt-media-flash')

  act(() => {
    fireEvent.animationEnd(cell)
  })
  expect(cell).not.toHaveClass('rt-media-flash')
})

it('rt-media-select su immagine in un gruppo chiuso apre il gruppo, scorre al centro e aggiunge rt-media-flash', async () => {
  localStorage.setItem('rt.media.grouping', 'file')
  mockApi()
  renderPanel()
  expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

  // Chiudi il gruppo cliccando sull'header del gruppo
  const groupHeader = screen.getByText('Altre immagini')
  fireEvent.click(groupHeader)

  // Ora la cella non è più nel DOM
  expect(screen.queryByTestId('media-cell-img1.png')).toBeNull()

  // Invia rt-media-select
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('rt-media-select', { detail: { name: 'img1.png' } }),
    )
    await new Promise((r) => setTimeout(r, 10))
  })

  // Il gruppo si è riaperto e la cella è visibile
  const cell = await screen.findByTestId('media-cell-img1.png')
  expect(cell).toBeInTheDocument()
  expect(cell).toHaveClass('rt-media-flash')
})

it('mostra il pulsante Archivio in cima con i conteggi e porta ad archivio con da', async () => {
  mockApi()
  renderPanel()

  const archiveBtn = await screen.findByTestId('open-archive-button')
  expect(archiveBtn).toBeInTheDocument()
  expect(within(archiveBtn).getByText('Archivio')).toBeInTheDocument()
  expect(await within(archiveBtn).findByText('124 file · 2 PDF da continuare')).toBeInTheDocument()

  fireEvent.click(archiveBtn)
  expect(mockNavigate).toHaveBeenCalledWith('/archivio?da=5')
})

it('filtro Da descrivere mostra il numero e il puntino arancione sulle non descritte', async () => {
  mockApi()
  renderPanel()

  expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

  // Bottone Da descrivere con badge conteggio (1 non descritta)
  const undescribedFilter = screen.getByTestId('filter-undescribed')
  expect(undescribedFilter).toBeInTheDocument()
  expect(within(undescribedFilter).getByText('1')).toBeInTheDocument()

  // Puntino arancione su img2.png
  const dot = screen.getByTestId('undescribed-dot')
  expect(dot).toBeInTheDocument()
  expect(dot).toHaveClass('bg-warning')

  // Clic su Da descrivere filtra la galleria
  fireEvent.click(undescribedFilter)
  expect(screen.queryByTestId('media-cell-img1.png')).not.toBeInTheDocument()
  expect(screen.getByTestId('media-cell-img2.png')).toBeInTheDocument()

  // Clic su Tutti mostra di nuovo tutte le immagini
  fireEvent.click(screen.getByTestId('filter-all'))
  expect(screen.getByTestId('media-cell-img1.png')).toBeInTheDocument()
  expect(screen.getByTestId('media-cell-img2.png')).toBeInTheDocument()
})

it('barra di selezione: Descrivi, Ritaglia e Elimina con conferma', async () => {
  const post = mockApi()
  renderPanel()

  expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

  // 1. Seleziona img1.png (già descritta)
  fireEvent.click(screen.getByTestId('media-cell-img1.png').querySelector('button')!)
  expect(await screen.findByTestId('media-selection-bar')).toBeInTheDocument()
  expect(screen.getByText('1 scelto')).toBeInTheDocument()

  // Descrivi disattivato perché è già descritta
  const descBtn = screen.getByTestId('describe-media-button')
  expect(descBtn).toHaveAttribute('aria-disabled', 'true')

  // Ritaglia attivo con 1 immagine selezionata
  const cropBtn = screen.getByTestId('crop-media-button')
  expect(cropBtn).not.toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(cropBtn)
  expect(mockNavigate).toHaveBeenCalledWith('/archivio?da=5&file=img1&pagina=1&ritaglia=1')

  // 2. Seleziona anche img2.png (non descritta)
  fireEvent.click(screen.getByTestId('media-cell-img2.png').querySelector('button')!)
  expect(screen.getByText('2 scelti')).toBeInTheDocument()

  // Descrivi ora attivo (c'è img2 non descritta)
  expect(descBtn).not.toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(descBtn)
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/api/v1/lessons/{lesson_id}/media/describe',
      expect.objectContaining({
        params: { path: { lesson_id: 5 } },
        body: expect.objectContaining({ names: ['img2.png'] }),
      }),
    ),
  )

  // Dopo la descrizione la selezione viene azzerata
  await vi.waitFor(() => expect(screen.queryByTestId('media-selection-bar')).not.toBeInTheDocument())

  // 3. Elimina con conferma
  // Seleziona img1 per testare elimina
  fireEvent.click(screen.getByTestId('media-cell-img1.png').querySelector('button')!)
  const deleteBtn = await screen.findByTestId('delete-media-button')
  fireEvent.click(deleteBtn)

  const confirmDialog = await screen.findByRole('dialog')
  expect(within(confirmDialog).getByText('Eliminare dalla lezione?')).toBeInTheDocument()
  fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Elimina' }))

  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/api/v1/lessons/{lesson_id}/media/delete',
      expect.objectContaining({
        params: { path: { lesson_id: 5 } },
      }),
    ),
  )
})

it('nessun pulsante forbici Scissors sulle miniature della galleria', async () => {
  mockApi()
  renderPanel()
  expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

  // Nessun pulsante ritaglia o forbici nelle miniature
  const gallery = screen.getByTestId('media-gallery')
  expect(within(gallery).queryByLabelText(/Ritaglia/i)).not.toBeInTheDocument()
})

it('trascinamento di una miniatura di unità sul pannello mostra il velo di rimozione e al drop notifica l’editor', async () => {
  mockApi()
  renderPanel()
  const panel = screen.getByTestId('enrichment-panel')

  expect(screen.queryByTestId('enrichment-remove-veil')).not.toBeInTheDocument()

  // Drag over con RT_SECTION_IMAGE_DRAG_TYPE
  const dataTransfer = {
    types: ['application/x-rt-section-image'],
    getData: (t: string) =>
      t === 'application/x-rt-section-image'
        ? JSON.stringify({ name: 'foto.png', fromText: 42 })
        : '',
  }

  fireEvent.dragOver(panel, { dataTransfer })
  expect(screen.getByTestId('enrichment-remove-veil')).toBeInTheDocument()
  expect(screen.getByText("Rilascia per togliere dall'unità")).toBeInTheDocument()

  // Listener sull'evento editor
  const occurrenceListener = vi.fn()
  window.addEventListener('rt-editor-remove-image-occurrence', occurrenceListener)

  fireEvent.drop(panel, { dataTransfer })
  expect(screen.queryByTestId('enrichment-remove-veil')).not.toBeInTheDocument()
  expect(occurrenceListener).toHaveBeenCalledTimes(1)
  expect(occurrenceListener.mock.calls[0][0].detail).toEqual({ name: 'foto.png', fromText: 42 })

  window.removeEventListener('rt-editor-remove-image-occurrence', occurrenceListener)
})

it('filtro placed/unplaced, combinazione AND con Da descrivere, badge unplaced-count e riga di aiuto', async () => {
  const mixedImages = [
    { name: 'placed-desc.png', url: '/u/1.png', source_name: 'Slide.pdf', source: 'material:s1:1', page: 1, in_document: true, units: ['1.1'], descritta: true, in_assets: true, unplaced: false, text_excerpt: '' },
    { name: 'unplaced-desc.png', url: '/u/2.png', source_name: 'Slide.pdf', source: 'material:s1:2', page: 2, in_document: false, units: [], descritta: true, in_assets: true, unplaced: true, suggested_macro: '2', text_excerpt: '' },
    { name: 'unplaced-undesc.png', url: '/u/3.png', source_name: 'Slide.pdf', source: 'material:s1:3', page: 3, in_document: false, units: [], descritta: false, in_assets: false, unplaced: true, text_excerpt: '' },
    { name: 'editor-undesc.png', url: '/u/4.png', source_name: "Dall'editor", source: 'editor:x.png', page: null, in_document: false, units: [], descritta: false, in_assets: true, unplaced: false, text_excerpt: '' },
    // Pagina introduttiva o fuori tema: non è «da collocare», ma compare in «Non nel testo»
    { name: 'intro.png', url: '/u/5.png', source_name: 'Slide.pdf', source: 'material:s1:4', page: 4, in_document: false, units: [], descritta: true, in_assets: true, unplaced: false, text_excerpt: '' },
  ]

  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (path === '/api/v1/lessons/{lesson_id}') return Promise.resolve(ok({ id: 5, materia: 'FISIOLOGIA' }))
    if (path === '/api/v1/archive/summary') return Promise.resolve(ok({ file: 10, da_continuare: 0 }))
    if (path === '/api/v1/lessons/{lesson_id}/sources') return Promise.resolve(ok({ sources: [] }))
    if (path === '/api/v1/lessons/{lesson_id}/images') return Promise.resolve(ok({ images: mixedImages }))
    if (path === '/api/v1/lessons/{lesson_id}/enrichment') return Promise.resolve(ok({ elements: [], units: [] }))
    if (path === '/api/v1/lessons/{lesson_id}/document') return Promise.resolve(ok({ markdown: '# Doc\n### 1.1 U\n![x](assets/images/placed-desc.png)\n', sections: [] }))
    return Promise.resolve(ok({}))
  }) as never)

  renderPanel()

  expect(await screen.findByText(/Media della lezione · 5/)).toBeInTheDocument()

  // Badge unplaced-count = 2 (unplaced-desc + unplaced-undesc, esclusa editor-undesc)
  const badge = screen.getByTestId('unplaced-count')
  expect(badge).toHaveTextContent('2')

  // Helper non visibile quando filtro è Tutti
  expect(screen.queryByTestId('unplaced-helper')).not.toBeInTheDocument()

  // Apri menu collocazione e scegli «Da collocare»
  fireEvent.click(screen.getByTestId('filter-placement'))
  fireEvent.click(screen.getByTestId('filter-placement-unplaced'))

  expect(screen.queryByTestId('media-cell-placed-desc.png')).not.toBeInTheDocument()
  expect(screen.getByTestId('media-cell-unplaced-desc.png')).toBeInTheDocument()
  expect(screen.getByTestId('media-cell-unplaced-undesc.png')).toBeInTheDocument()
  expect(screen.queryByTestId('media-cell-editor-undesc.png')).not.toBeInTheDocument()
  expect(screen.getByTestId('unplaced-helper')).toHaveTextContent(
    'RT non era abbastanza sicuro di dove metterle: trascinale nel punto giusto del testo.',
  )
  expect(screen.getByText('Da collocare · forse sez. 2')).toBeInTheDocument()

  // Combina con Da descrivere (AND) -> resta solo unplaced-undesc.png
  fireEvent.click(screen.getByTestId('filter-undescribed'))
  expect(screen.queryByTestId('media-cell-unplaced-desc.png')).not.toBeInTheDocument()
  expect(screen.getByTestId('media-cell-unplaced-undesc.png')).toBeInTheDocument()
  expect(screen.queryByTestId('media-cell-editor-undesc.png')).not.toBeInTheDocument()

  // Scegli «Nel testo» (combinato con Da descrivere attivo -> 0 risultati)
  fireEvent.click(screen.getByTestId('filter-placement'))
  fireEvent.click(screen.getByTestId('filter-placement-placed'))
  expect(screen.queryByTestId('media-cell-placed-desc.png')).not.toBeInTheDocument()
  expect(screen.getByText('Nessun media corrisponde ai filtri.')).toBeVisible()

  // Tutti (LayoutGrid) azzera entrambi i filtri
  fireEvent.click(screen.getByTestId('filter-all'))
  expect(screen.getByTestId('media-cell-placed-desc.png')).toBeInTheDocument()
  expect(screen.getByTestId('media-cell-unplaced-desc.png')).toBeInTheDocument()
  expect(screen.getByTestId('media-cell-unplaced-undesc.png')).toBeInTheDocument()
  expect(screen.getByTestId('media-cell-editor-undesc.png')).toBeInTheDocument()

  // Ora solo «Nel testo»
  fireEvent.click(screen.getByTestId('filter-placement'))
  fireEvent.click(screen.getByTestId('filter-placement-placed'))
  expect(screen.getByTestId('media-cell-placed-desc.png')).toBeInTheDocument()
  expect(screen.queryByTestId('media-cell-unplaced-desc.png')).not.toBeInTheDocument()
  expect(screen.queryByTestId('unplaced-helper')).not.toBeInTheDocument()

  // «Non nel testo»: tutto ciò che non è nel documento, comprese le pagine introduttive
  fireEvent.click(screen.getByTestId('filter-placement'))
  fireEvent.click(screen.getByTestId('filter-placement-unused'))
  expect(screen.queryByTestId('media-cell-placed-desc.png')).not.toBeInTheDocument()
  expect(screen.getByTestId('media-cell-intro.png')).toBeInTheDocument()
  expect(screen.getByTestId('media-cell-unplaced-desc.png')).toBeInTheDocument()
})

it('raggruppa per sezione (Da collocare in cima) o per file (foto singole in «Foto») e salva la scelta', async () => {
  localStorage.removeItem('rt.media.grouping')
  const images = [
    { name: 'a.png', url: '/u/a.png', source_name: 'WhatsApp Image 2026-11-30 at 20.46.08 (3).jpeg', source: 'material:s1:1', page: 1, in_document: true, units: ['2.1'], descritta: true, in_assets: true, unplaced: false, text_excerpt: '' },
    { name: 'b.png', url: '/u/b.png', source_name: 'WhatsApp Image 2026-11-30 at 20.46.09.jpeg', source: 'material:s2:1', page: 1, in_document: false, units: [], descritta: true, in_assets: true, unplaced: true, suggested_macro: '1', text_excerpt: '' },
    { name: 'c.png', url: '/u/c.png', source_name: 'Slide.pdf', source: 'material:s3:4', page: 4, in_document: true, units: ['1.2'], descritta: true, in_assets: true, unplaced: false, text_excerpt: '' },
  ]
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (path === '/api/v1/lessons/{lesson_id}') return Promise.resolve(ok({ id: 5, materia: 'FISIOLOGIA' }))
    if (path === '/api/v1/archive/summary') return Promise.resolve(ok({ file: 10, da_continuare: 0 }))
    if (path === '/api/v1/lessons/{lesson_id}/sources') return Promise.resolve(ok({ sources: [] }))
    if (path === '/api/v1/lessons/{lesson_id}/images') return Promise.resolve(ok({ images }))
    if (path === '/api/v1/lessons/{lesson_id}/enrichment') return Promise.resolve(ok({ elements: [], units: [] }))
    if (path === '/api/v1/lessons/{lesson_id}/document') return Promise.resolve(ok({ markdown: '# Doc\n## 1. Vasi\n### 1.2 U\n![x](assets/images/c.png)\n## 2. Aorta\n### 2.1 V\n![x](assets/images/a.png)\n', sections: [] }))
    return Promise.resolve(ok({}))
  }) as never)

  renderPanel()
  expect(await screen.findByText(/Media della lezione · 3/)).toBeInTheDocument()

  // Di base per sezione: Da collocare, poi le sezioni in ordine
  const sectionNames = ['Da collocare', '1. Vasi', '2. Aorta']
  const positions = sectionNames.map((n) => document.body.innerHTML.indexOf(`>${n}<`))
  expect(positions.every((p) => p >= 0)).toBe(true)
  expect([...positions].sort((x, y) => x - y)).toEqual(positions)
  expect(screen.getAllByText('Foto 20.46.08 (3)').length).toBeGreaterThan(0)

  // Per file: le due foto nello stesso gruppo «Foto», il PDF nel suo
  fireEvent.click(screen.getByTestId('toggle-media-grouping'))
  expect(localStorage.getItem('rt.media.grouping')).toBe('file')
  expect(screen.getByText('Foto')).toBeInTheDocument()
  expect(screen.getByText('Slide.pdf')).toBeInTheDocument()
  expect(screen.queryByText('1. Vasi')).not.toBeInTheDocument()
  localStorage.removeItem('rt.media.grouping')
})

it('nasconde il badge unplaced-count quando tutte le voci sono collocate', async () => {
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (path === '/api/v1/lessons/{lesson_id}') return Promise.resolve(ok({ id: 5, materia: 'FISIOLOGIA' }))
    if (path === '/api/v1/archive/summary') return Promise.resolve(ok({ file: 10, da_continuare: 0 }))
    if (path === '/api/v1/lessons/{lesson_id}/sources') return Promise.resolve(ok({ sources: [] }))
    if (path === '/api/v1/lessons/{lesson_id}/images')
      return Promise.resolve(
        ok({
          images: [
            { name: 'img1.png', url: '/u/1.png', in_document: true, units: ['1.1'], descritta: true, in_assets: true, unplaced: false, text_excerpt: '' },
          ],
        }),
      )
    if (path === '/api/v1/lessons/{lesson_id}/enrichment') return Promise.resolve(ok({ elements: [], units: [] }))
    if (path === '/api/v1/lessons/{lesson_id}/document') return Promise.resolve(ok({ markdown: '# Doc\n### 1.1 U\n![x](assets/images/img1.png)\n', sections: [] }))
    return Promise.resolve(ok({}))
  }) as never)

  renderPanel()
  expect(await screen.findByText(/Media della lezione · 1/)).toBeInTheDocument()
  expect(screen.queryByTestId('unplaced-count')).not.toBeInTheDocument()
})



it('modifica la didascalia di un’immagine e di un elemento generato; con l’editor aperto il testo lo cambia l’editor', async () => {
  mockApi()
  const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok({ name: 'img1.png', path: 'assets/images/img1.png', url: '', alt_text: 'Aorta — img1.png' }) as never)
  const replaced = vi.fn()
  window.addEventListener('rt-editor-replace-image', replaced)
  renderPanel()
  const edit = async (cell: string, text: string) => {
    fireEvent.click((await screen.findByTestId(cell)).querySelector('button')!)
    fireEvent.click(await screen.findByTestId('caption-media-button'))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Didascalia' }), { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Salva' }))
    await waitFor(() => expect(screen.queryByTestId('media-selection-bar')).not.toBeInTheDocument())
  }

  await edit('media-cell-img1.png', 'Aorta')
  expect(put).toHaveBeenLastCalledWith('/api/v1/lessons/{lesson_id}/media/caption', expect.objectContaining({
    body: { name: 'img1.png', caption: 'Aorta', update_document: true },
  }))
  expect(replaced).not.toHaveBeenCalled()

  act(() => { window.dispatchEvent(new CustomEvent('rt-editor-cursor-state', { detail: { hasCursor: true, editable: true } })) })
  await edit('media-cell-img1.png', 'Aorta')
  expect(put).toHaveBeenLastCalledWith('/api/v1/lessons/{lesson_id}/media/caption', expect.objectContaining({
    body: { name: 'img1.png', caption: 'Aorta', update_document: false },
  }))
  expect((replaced.mock.calls[0][0] as CustomEvent).detail).toEqual({ originalName: 'img1.png', newName: 'img1.png', newAltText: 'Aorta — img1.png' })

  await edit('media-cell-gap.png', 'Gap anionico')
  expect(put).toHaveBeenLastCalledWith('/api/v1/lessons/{lesson_id}/enrichment/{element_id}/caption', {
    params: { path: { lesson_id: 5, element_id: 'el-3' } }, body: { caption: 'Gap anionico' },
  })
  window.removeEventListener('rt-editor-replace-image', replaced)
})
