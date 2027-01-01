import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { archiveFilesApi } from '@/api/archive'
import { api } from '@/api/client'
import { ArchivePage } from './ArchivePage'
import type { BoardSummary } from './boards'

vi.mock('@/api/hooks', () => ({ useLessons: () => ({ data: [] }) }))
vi.mock('@/lib/preferences', () => ({
  usePreference: (_name: string, fallback: unknown) => useState(fallback),
}))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  api: { GET: vi.fn(async () => ({ data: { elements: [], background: null } })) },
  unwrap: async (p: Promise<{ data: unknown }>) => (await p).data,
}))
vi.mock('@/components/board/preview', () => ({ drawPreview: async () => 'data:image/png;base64,' }))
vi.mock('@/api/archive', async (original) => ({
  ...(await original<typeof import('@/api/archive')>()),
  archiveFilesApi: { list: vi.fn(), detail: vi.fn() },
}))
const boards = vi.fn<() => BoardSummary[]>()
vi.mock('./boards', () => ({
  useArchiveBoards: (materia: string) => ({
    boards: boards().filter((b) => !materia || b.materia === materia),
    isPending: false,
  }),
}))

const board = (id: number, titolo: string): BoardSummary => ({
  lesson_id: id, titolo, argomenti: titolo, materia: 'Cardiologia', data: '2026-11-26',
  is_sample: false, updated_at: '2026-12-30T10:00:00Z', element_count: 12, image_count: id === 1 ? 4 : 0,
})

function renderArchive() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/archivio']}>
        <ArchivePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(archiveFilesApi.list).mockResolvedValue([])
  boards.mockReturnValue([board(1, 'Valvulopatie'), board(2, 'Circuito LC'), board(3, 'Anemie'), board(4, 'Rene')])
})

it('mostra le ultime tre lavagne in cima e apre il dettaglio', async () => {
  renderArchive()
  const section = await screen.findByRole('region', { name: 'Lavagne' })
  const cards = within(section).getAllByTestId('archive-board')
  expect(cards).toHaveLength(3)
  expect(within(section).getByText('4 immagini', { exact: false })).toBeInTheDocument()
  fireEvent.click(cards[1])
  const detail = await screen.findByTestId('archive-board-detail')
  expect(within(detail).getByRole('heading', { name: 'Lavagna · Circuito LC' })).toBeInTheDocument()
  expect(within(detail).getByRole('link', { name: 'Apri la lavagna' })).toHaveAttribute('href', '/lavagna/2')
  expect(within(detail).getByRole('link', { name: 'Vai alla lezione' })).toHaveAttribute('href', '/lezioni/2')
})

it('il filtro «Lavagne» le mostra tutte', async () => {
  renderArchive()
  fireEvent.click(await screen.findByRole('button', { name: 'Lavagne 4' }))
  const grid = await screen.findByLabelText('Lavagne')
  expect(within(grid).getAllByTestId('archive-board')).toHaveLength(4)
  expect(screen.getByTestId('archive-board-detail')).toHaveTextContent('Valvulopatie')
})

it('senza lavagne non c’è la sezione', async () => {
  boards.mockReturnValue([])
  renderArchive()
  await screen.findByRole('button', { name: 'Lavagne 0' })
  expect(screen.queryByRole('region', { name: 'Lavagne' })).not.toBeInTheDocument()
})

it('mostra tutte le immagini della lavagna, anche oltre 12', async () => {
  const images = Array.from({ length: 13 }, (_, i) => ({
    id: `img${i}`, type: 'image', fileId: `f${i % 12}`, version: 1, isDeleted: false,
    customData: i === 12 ? undefined : { rt: { label: `Slide ${i}` } },
  }))
  vi.mocked(api.GET).mockResolvedValue({ data: { elements: images, background: null } } as never)
  boards.mockReturnValue([{ ...board(1, 'Ipertensione'), image_count: 13, element_count: 14 }])
  renderArchive()
  fireEvent.click(await screen.findByRole('button', { name: 'Lavagne 1' }))
  const detail = await screen.findByTestId('archive-board-detail')
  expect(within(detail).getByText('13 immagini · 14 elementi')).toBeInTheDocument()
  await waitFor(() => expect(detail.querySelectorAll('img[src*="/board/files/"]')).toHaveLength(13))
})
