import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { archiveFilesApi, compressPages, type ArchiveDetail, type ArchiveRow } from '@/api/archive'
import { ArchivePage } from './ArchivePage'

const mockLessonsData = vi.fn()
vi.mock('@/api/hooks', () => ({
  useLessons: () => ({ data: mockLessonsData() }),
}))
vi.mock('@/lib/preferences', () => ({
  usePreference: (_name: string, fallback: unknown) => useState(fallback),
}))
vi.mock('@/api/archive', async (original) => ({
  ...(await original<typeof import('@/api/archive')>()),
  archiveFilesApi: {
    list: vi.fn(),
    detail: vi.fn(),
    ignore: vi.fn(),
    addToLesson: vi.fn(),
    addToMedia: vi.fn(),
    crop: vi.fn(),
    delete: vi.fn(),
    deletePages: vi.fn(),
  },
}))

const detail: ArchiveDetail = {
  impronta: 'a'.repeat(64),
  nome: 'Libro.pdf',
  tipo: 'slide',
  pagine_totali: 4,
  durata_s: null,
  dimensione: 1000,
  aggiunto_il: '2026-11-25T10:00:00Z',
  materie: ['Anatomia'],
  usi: 1,
  da_continuare: '3–4',
  versione: 1,
  trascrizione_inizio: '',
  pagine: [1, 2, 3, 4].map((numero) => ({ numero, ignorata: false, lezione_id: numero < 3 ? 7 : null })),
  lezioni: [{ id: 7, titolo: 'La lezione', data: '2026-10-12', materia: 'Anatomia', pagine: [1, 2] }],
}

function makeRow(overrides: Partial<ArchiveRow>): ArchiveRow {
  return {
    impronta: 'b'.repeat(64),
    nome: 'Altro.pdf',
    tipo: 'slide',
    pagine_totali: 10,
    durata_s: null,
    dimensione: 2048,
    aggiunto_il: '2026-11-30T10:00:00Z',
    materie: [],
    usi: 0,
    lezioni: [],
    da_continuare: null,
    versione: 1,
    ...overrides,
  }
}

function Location() {
  const location = useLocation()
  return (
    <span data-testid="location">
      {location.pathname}
      {location.search}
    </span>
  )
}

function renderArchive(params = '') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/archivio${params}`]}>
        <ArchivePage />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

function setup(params = '?da=7') {
  renderArchive(params)
  return screen.findByRole('button', { name: 'Aggiungi a una lezione…' }, { timeout: 5000 })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mockLessonsData.mockReturnValue([{ id: 7, titolo: 'La lezione', materia: 'Anatomia', data: '2026-10-12' }])
  vi.mocked(archiveFilesApi.list).mockResolvedValue([detail])
  vi.mocked(archiveFilesApi.detail).mockResolvedValue(detail)
})

it('selects pages with click, Shift, Cmd/Ctrl and clears with Escape', async () => {
  await setup()
  const one = await screen.findByRole('button', { name: 'Pagina 1' })
  const three = screen.getByRole('button', { name: 'Pagina 3' })
  fireEvent.click(one)
  expect(one).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(three, { shiftKey: true })
  expect(screen.getByRole('button', { name: 'Pagina 2' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(one, { metaKey: true })
  expect(one).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(screen.getByRole('button', { name: 'Pagina 4' }), { ctrlKey: true })
  expect(screen.getByText('3 pagine')).toBeInTheDocument()
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  fireEvent.click(three)
  fireEvent.click(three)
  expect(three).toHaveAttribute('aria-pressed', 'false')
})

it('keeps exact selected pages in the add panel and closes on Cancel', async () => {
  await setup()
  fireEvent.click(await screen.findByRole('button', { name: 'Pagina 1' }))
  fireEvent.click(screen.getByRole('button', { name: 'Pagina 4' }), { ctrlKey: true })
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi a una lezione…' }))
  expect(screen.getByText('1, 4')).toBeInTheDocument()
  expect(screen.queryByLabelText('Pagine scelte')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }))
  await waitFor(() =>
    expect(archiveFilesApi.addToLesson).toHaveBeenCalledWith(
      detail.impronta,
      7,
      [1, 4],
      'contesto',
      'immagini',
    ),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi a una lezione…' }))
  fireEvent.click(screen.getByText('Annulla', { selector: 'button' }))
  expect(screen.queryByLabelText('Lezione')).not.toBeInTheDocument()
})

it('uses continuation fields with no selection and navigates back to enrichment', async () => {
  await setup()
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi a una lezione…' }))
  expect(screen.getByTestId('pages-chip')).toHaveTextContent('3–4')
  // Più intervalli scritti a mano: si mandano tutte le loro pagine.
  fireEvent.click(screen.getByRole('button', { name: 'Togli pagine 3–4' }))
  const field = screen.getByLabelText('Pagine scelte')
  fireEvent.change(field, { target: { value: '1, 3-4' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(screen.getAllByTestId('pages-chip').map((chip) => chip.textContent)).toEqual(['1×', '3–4×'])
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }))
  await waitFor(() =>
    expect(archiveFilesApi.addToLesson).toHaveBeenCalledWith(detail.impronta, 7, [1, 3, 4], 'contesto', 'immagini'),
  )
  fireEvent.click(screen.getByLabelText('Indietro'))
  expect(screen.getByTestId('location')).toHaveTextContent('/lezioni/7?panel=arricchimento')
})

it('opens the requested page, handles arrows outside fields and resizes by keyboard', async () => {
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 960, 600))
  try {
    await setup(`?file=${detail.impronta}&pagina=3`)
  } finally {
    bounds.mockRestore()
  }
  expect(await screen.findByText('3 / 4')).toBeInTheDocument()
  fireEvent.keyDown(document.body, { key: 'ArrowRight' })
  expect(screen.getByText('4 / 4')).toBeInTheDocument()
  fireEvent.keyDown(screen.getByLabelText("Cerca nell'archivio"), { key: 'ArrowLeft' })
  expect(screen.getByText('4 / 4')).toBeInTheDocument()
  fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
  expect(screen.getByText('3 / 4')).toBeInTheDocument()
  const separator = screen.getByRole('separator')
  fireEvent.keyDown(separator, { key: 'ArrowLeft' })
  expect(separator).toHaveAttribute('aria-valuenow', '580')
  fireEvent.keyDown(separator, { key: 'ArrowRight', shiftKey: true })
  expect(separator).toHaveAttribute('aria-valuenow', '500')
  expect(localStorage.getItem('rt.archive.detailWidth')).toBe('500')
  expect(separator).toHaveAttribute('aria-valuemin', '380')
  expect(separator).toHaveAttribute('aria-valuemax', '644')
  fireEvent.keyDown(separator, { key: 'ArrowLeft', shiftKey: true })
  fireEvent.keyDown(separator, { key: 'ArrowLeft', shiftKey: true })
  expect(separator).toHaveAttribute('aria-valuenow', '644')
  expect(localStorage.getItem('rt.archive.detailWidth')).toBe('644')
})

it('compresses inclusive page runs', () => {
  expect(compressPages([10, 1, 3, 2, 10, 12])).toBe('1–3, 10, 12')
})

it('shows skeleton while loading files and disappears after', async () => {
  let resolveList: (value: ArchiveDetail[]) => void
  const listPromise = new Promise<ArchiveDetail[]>((resolve) => {
    resolveList = resolve
  })
  vi.mocked(archiveFilesApi.list).mockReturnValue(listPromise)

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/archivio']}>
        <ArchivePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  const skeleton = screen.getByRole('status', { name: "Carico l'archivio" })
  expect(skeleton).toBeInTheDocument()
  expect(skeleton).toHaveAttribute('aria-busy', 'true')

  resolveList!([detail])
  await waitFor(() => {
    expect(screen.queryByRole('status', { name: "Carico l'archivio" })).not.toBeInTheDocument()
  })
  expect(screen.getAllByText('Libro.pdf').length).toBeGreaterThan(0)
})

it('shows only the error when the first file request fails, then shows the empty state after success', async () => {
  vi.mocked(archiveFilesApi.list).mockRejectedValueOnce(new Error('Impossibile caricare i file.'))
  const client = renderArchive()

  expect(await screen.findByRole('alert')).toHaveTextContent('Impossibile caricare i file.')
  expect(screen.queryByText('Nessun file')).not.toBeInTheDocument()
  expect(screen.queryByRole('status', { name: "Carico l'archivio" })).not.toBeInTheDocument()

  vi.mocked(archiveFilesApi.list).mockResolvedValueOnce([])
  void client.invalidateQueries({ queryKey: ['archive', 'list'] })
  expect(await screen.findByText('Nessun file')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('keeps cached files visible when a later file request fails', async () => {
  const client = renderArchive()
  const list = within(screen.getByLabelText("File dell'archivio"))
  const row = await list.findByRole('button', { name: /Libro\.pdf/ })

  vi.mocked(archiveFilesApi.list).mockRejectedValueOnce(new Error('Impossibile caricare i file.'))
  void client.invalidateQueries({ queryKey: ['archive', 'list'] })

  expect(await screen.findByRole('alert')).toHaveTextContent('Impossibile caricare i file.')
  expect(row).toBeInTheDocument()
  expect(screen.queryByText('Nessun file')).not.toBeInTheDocument()
})

it('does not fetch files list with da until lessons have arrived and does not pass tipo', async () => {
  mockLessonsData.mockReturnValue(undefined)

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { rerender } = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/archivio?da=7']}>
        <ArchivePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  expect(archiveFilesApi.list).not.toHaveBeenCalled()

  mockLessonsData.mockReturnValue([{ id: 7, titolo: 'La lezione', materia: 'Anatomia', data: '2026-10-12' }])
  rerender(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/archivio?da=7']}>
        <ArchivePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  await waitFor(() => {
    expect(archiveFilesApi.list).toHaveBeenCalledWith({ materia: 'Anatomia', q: undefined })
  })
})

it('shows type chips with counts, filters client-side, and opens prefilled AddPanel on Continua', async () => {
  const audioRow = makeRow({
    impronta: 'c'.repeat(64),
    nome: 'Lezione.m4a',
    tipo: 'audio',
    pagine_totali: null,
    durata_s: 2520,
    aggiunto_il: '2026-11-29T10:00:00Z',
  })
  const textRow = makeRow({
    impronta: 'd'.repeat(64),
    nome: 'Appunti.docx',
    tipo: 'testo',
    pagine_totali: 5,
    aggiunto_il: '2026-11-28T10:00:00Z',
  })
  vi.mocked(archiveFilesApi.list).mockResolvedValue([detail, audioRow, textRow])

  await setup('')
  expect(await screen.findByRole('button', { name: 'Tutti 3' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'PDF e slide 1' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Foto 0' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Audio 1' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Testo 1' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Non usati 2' })).toBeInTheDocument()

  // Da continuare banner with Continua
  const continueRegion = screen.getByRole('region', { name: 'Da continuare' })
  expect(within(continueRegion).getByText('Usate pag. 1–2 di 4 · prossima: 3')).toBeInTheDocument()
  fireEvent.click(within(continueRegion).getByRole('button', { name: 'Continua' }))
  expect(await screen.findByTestId('pages-chip')).toHaveTextContent('3–4')

  // Client-side filter without extra list() query
  const listCallsBefore = vi.mocked(archiveFilesApi.list).mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Audio 1' }))
  expect(screen.getByRole('button', { name: 'Audio 1' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('Lezione.m4a')).toBeInTheDocument()
  expect(screen.queryByText('Appunti.docx')).not.toBeInTheDocument()
  expect(vi.mocked(archiveFilesApi.list).mock.calls.length).toBe(listCallsBefore)

  fireEvent.click(screen.getByRole('button', { name: 'Tutti 3' }))
  fireEvent.click(screen.getByRole('button', { name: 'Non usati 2' }))
  expect(screen.getByText('Lezione.m4a')).toBeInTheDocument()
  expect(screen.getByText('Appunti.docx')).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Da continuare' })).not.toBeInTheDocument()
})

it('disables file delete via ⋯ menu when the file is used', async () => {
  await setup('')
  fireEvent.click(await screen.findByRole('button', { name: 'Azioni sul file' }))
  const disabledDelete = screen.getByRole('menuitem', { name: /Elimina file/ })
  expect(disabledDelete).toHaveAttribute('aria-disabled', 'true')
})

it('deletes unused file via ⋯ menu with reassurance message', async () => {
  const unusedDetail: ArchiveDetail = {
    ...detail,
    impronta: 'e'.repeat(64),
    nome: 'SenzaUsi.pdf',
    usi: 0,
    da_continuare: null,
    lezioni: [],
    pagine: [{ numero: 1, ignorata: false, lezione_id: null }],
  }
  vi.mocked(archiveFilesApi.list).mockResolvedValue([unusedDetail])
  vi.mocked(archiveFilesApi.detail).mockResolvedValue(unusedDetail)
  vi.mocked(archiveFilesApi.delete).mockResolvedValue(undefined)

  await setup('')
  fireEvent.click(await screen.findByRole('button', { name: 'Azioni sul file' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Elimina file' }))
  expect(screen.getByText('Le lezioni che lo usano restano intatte.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Elimina' }))
  await waitFor(() => expect(archiveFilesApi.delete).toHaveBeenCalledWith(unusedDetail.impronta))
})

it('opens Vista Foto for clustered photos, supports selection, addToMedia, delete with used alert, and back navigation', async () => {
  const photoUsed = makeRow({
    impronta: '1'.repeat(64),
    nome: 'WhatsApp Image 2026-11-30 at 20.46.10.jpeg',
    tipo: 'immagine',
    pagine_totali: 1,
    aggiunto_il: '2026-11-30T20:46:10Z',
    materie: ['Anatomia'],
    usi: 1,
    lezioni: [{ id: 7, titolo: 'La lezione', data: '2026-10-12', materia: 'Anatomia', pagine: [1] }],
  })
  const photoUnused = makeRow({
    impronta: '2'.repeat(64),
    nome: 'Schema.png',
    tipo: 'immagine',
    pagine_totali: 1,
    aggiunto_il: '2026-11-30T20:45:00Z',
    materie: ['Anatomia'],
    usi: 1,
    lezioni: [{ id: 7, titolo: 'La lezione', data: '2026-10-12', materia: 'Anatomia', pagine: [1] }],
  })
  const photoReallyUnused = makeRow({
    impronta: '3'.repeat(64),
    nome: 'Libera.png',
    tipo: 'immagine',
    pagine_totali: 1,
    aggiunto_il: '2026-11-30T20:44:00Z',
    materie: ['Anatomia'],
    usi: 0,
    lezioni: [{ id: 7, titolo: 'La lezione', data: '2026-10-12', materia: 'Anatomia', pagine: [1] }],
  })

  vi.mocked(archiveFilesApi.list).mockResolvedValue([photoUsed, photoUnused, photoReallyUnused])
  vi.mocked(archiveFilesApi.detail).mockResolvedValue({
    ...photoUsed,
    pagine: [{ numero: 1, ignorata: false, lezione_id: 7 }],
    trascrizione_inizio: '',
  })
  vi.mocked(archiveFilesApi.addToMedia).mockResolvedValue([])
  vi.mocked(archiveFilesApi.delete).mockResolvedValue(undefined)

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/archivio?da=7']}>
        <ArchivePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  expect(await screen.findByRole('heading', { name: '3 foto' })).toBeInTheDocument()

  // Select two photos via Shift and addToMedia sequentially
  const firstPhotoBtn = screen.getByRole('button', { name: 'Foto WhatsApp · 30 nov, 20:46' })
  const lastPhotoBtn = screen.getByRole('button', { name: 'Libera.png' })
  fireEvent.click(firstPhotoBtn)
  expect(screen.getByText('1 foto selezionata')).toBeInTheDocument()
  fireEvent.click(lastPhotoBtn, { shiftKey: true })
  expect(screen.getByText('3 foto selezionate')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Usa come media' }))
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }))
  await waitFor(() => expect(archiveFilesApi.addToMedia).toHaveBeenCalledTimes(3))
  expect(archiveFilesApi.addToMedia).toHaveBeenNthCalledWith(1, photoUsed.impronta, 7, [1])
  expect(archiveFilesApi.addToMedia).toHaveBeenNthCalledWith(2, photoUnused.impronta, 7, [1])
  expect(archiveFilesApi.addToMedia).toHaveBeenNthCalledWith(3, photoReallyUnused.impronta, 7, [1])

  // Select all and delete -> only unused deleted, alert shown for used
  fireEvent.click(firstPhotoBtn)
  fireEvent.click(lastPhotoBtn, { shiftKey: true })
  fireEvent.click(screen.getByRole('button', { name: 'Elimina' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Elimina' }))
  await waitFor(() => expect(archiveFilesApi.delete).toHaveBeenCalledTimes(1))
  expect(archiveFilesApi.delete).toHaveBeenCalledWith(photoReallyUnused.impronta)
  expect(
    await screen.findByText("2 foto usate da una lezione sono rimaste nell'archivio."),
  ).toBeInTheDocument()

  // Double-click opens single photo detail and back button returns to Vista Foto
  fireEvent.doubleClick(firstPhotoBtn)
  expect(await screen.findByText('WhatsApp Image 2026-11-30 at 20.46.10.jpeg')).toBeInTheDocument()
  const backToCluster = screen.getByRole('button', { name: '‹ 3 foto' })
  fireEvent.click(backToCluster)
  expect(await screen.findByRole('heading', { name: '3 foto' })).toBeInTheDocument()
})
