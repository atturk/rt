import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import { clearFileStatus, getFileStatusSnapshot } from '@/lib/fileStatus'
import type { Lesson } from '@/lib/format'

import { ExportPage } from './ExportPage'

vi.mock('@/api/pdfPreview', () => ({ usePdfPreview: () => ({ preview: null, error: null, busy: true, refresh: () => undefined }), preloadPages: () => Promise.resolve() }))

const lesson = (id: number, titolo: string, phases: Record<string, string>) => ({ id, titolo, phases, folder_name: titolo, materia: 'FISIOLOGIA', data: '2026-10-02' }) as unknown as Lesson
const LESSONS = [
  lesson(1, 'Acidosi', { build: 'VALID', rewrite: 'VALID' }),
  lesson(2, 'Lipidi', { build: 'VALID', rewrite: 'VALID' }),
  lesson(3, 'Cellula', { build: 'STALE', rewrite: 'VALID' }),
  lesson(4, 'Tessuti', { build: 'MISSING', rewrite: 'MISSING' }),
]
const ok = (data: unknown) => Promise.resolve({ data, error: undefined, response: new Response('{}') }) as never
let post: ReturnType<typeof vi.spyOn>
let put: ReturnType<typeof vi.spyOn>
let preferences: Record<string, unknown>
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  localStorage.clear()
  clearFileStatus()
  preferences = {}
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (path === '/api/v1/lessons') return ok(LESSONS)
    if (path === '/api/v1/preferences') return ok({ ...preferences })
    if (path === '/api/v1/jobs/{job_id}') return ok({ id: 'e1', state: 'succeeded', result: { included: 2, skipped: 0, files: ['a.pdf', 'b.pdf'] } })
    return ok([])
  }) as never)
  put = vi.spyOn(api, 'PUT').mockImplementation(((_path: string, { params, body }: { params: { path: { name: string } }; body: unknown }) => {
    preferences[params.path.name] = body
    return ok(body)
  }) as never)
  post = vi.spyOn(api, 'POST').mockImplementation((() => ok({ job_id: 'e1', state: 'queued', queued: [], skipped: [] })) as never)
  fetchMock = vi.fn(() => Promise.resolve(new Response('x', { headers: { 'content-disposition': 'attachment; filename="a.pdf"' } })))
  vi.stubGlobal('fetch', fetchMock)
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as never
  URL.createObjectURL = vi.fn(() => 'blob:x')
  URL.revokeObjectURL = vi.fn()
  HTMLAnchorElement.prototype.click = vi.fn()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function open(query: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/esporta?${query}`]}><ExportPage /></MemoryRouter></QueryClientProvider>)
  return within(await screen.findByTestId('export-actions'))
}

it('«Salva e passa al successivo» salva le scelte, scarica il PDF e apre la lezione dopo', async () => {
  const actions = await open('lezioni=1,2')
  fireEvent.click(actions.getByRole('button', { name: 'Salva e passa al successivo' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/v1/lessons/1/export?format=pdf', expect.anything()))
  expect(put).toHaveBeenCalledWith('/api/v1/preferences/{name}', expect.objectContaining({ params: { path: { name: 'pdf.opzioni' } } }))
  expect(actions.getByText('2 di 2')).toBeInTheDocument()
  // Salvato subito, senza il popup; l'ultima lezione chiude il giro.
  await waitFor(() => expect(getFileStatusSnapshot().kind).toBe('done'))
  expect(screen.getByLabelText('Salvata')).toBeInTheDocument()
  expect(await actions.findByRole('button', { name: 'Salva questo PDF' })).toBeEnabled()
  expect(actions.getByRole('button', { name: "Salva l'altro con impostazioni predefinite" })).toBeInTheDocument()
})

it('«Salva tutti con impostazioni predefinite» e il PDF unico passano al job le loro scelte', async () => {
  const actions = await open('lezioni=1,2')
  fireEvent.click(actions.getByRole('button', { name: 'Salva tutti con impostazioni predefinite' }))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/lesson-exports', { body: { ids: [1, 2], format: 'pdf', name: 'Lezioni selezionate', study: false, defaults: true, merge: false } }))
  await waitFor(() => expect(getFileStatusSnapshot()).toMatchObject({ kind: 'ready', label: '2 PDF pronti' }))

  fireEvent.click(screen.getByRole('switch', { name: 'Unisci in un solo PDF' }))
  fireEvent.click(await actions.findByRole('button', { name: 'Esporta il PDF unico' }))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/lesson-exports', { body: expect.objectContaining({ defaults: false, merge: true }) }))
})

it('il fallimento del job si legge nel riquadro', async () => {
  vi.mocked(api.GET).mockImplementation(((path: string) => path === '/api/v1/lessons' ? ok(LESSONS) : path === '/api/v1/jobs/{job_id}' ? ok({ id: 'e1', state: 'failed', error: 'Disco pieno' }) : ok(path === '/api/v1/preferences' ? {} : [])) as never)
  const actions = await open('lezioni=1,2&tipo=zip')
  fireEvent.click(actions.getByRole('button', { name: 'Esporta le lezioni' }))
  await waitFor(() => expect(getFileStatusSnapshot()).toEqual({ kind: 'error', message: 'Disco pieno' }))
})

it('lezione .rt: lo stato di studio segue la preferenza', async () => {
  const actions = await open('lezioni=1&tipo=zip')
  fireEvent.click(actions.getByRole('button', { name: 'Esporta la lezione' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/v1/lessons/1/export?format=zip&scope=all&study=1', expect.anything()))
  fireEvent.click(screen.getByRole('switch', { name: 'Includi lo stato di studio' }))
  await waitFor(() => expect(actions.getByRole('button', { name: 'Esporta la lezione' })).toBeEnabled())
  fireEvent.click(actions.getByRole('button', { name: 'Esporta la lezione' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/v1/lessons/1/export?format=zip&scope=all', expect.anything()))
})

it('senza documento finale: la sola fase Documento dove basta, altrimenti le fasi mancanti', async () => {
  const actions = await open('lezioni=3')
  expect(actions.getByRole('button', { name: 'Esporta PDF' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Crea il documento finale' }))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/lessons/{lesson_id}/jobs', { params: { path: { lesson_id: 3 } }, body: { type: 'run_phase', phase: 'build' } }))
})

it('più lezioni da preparare si avviano insieme', async () => {
  await open('lezioni=1,3,4')
  fireEvent.click(screen.getByRole('button', { name: 'Prepara le 2 senza documento finale' }))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/lessons/batch/pipeline', { body: { lesson_ids: [4], mode: 'run', with_review: false } }))
  expect(post).toHaveBeenCalledWith('/api/v1/lessons/{lesson_id}/jobs', expect.objectContaining({ params: { path: { lesson_id: 3 } } }))
})

it('lezioni eliminate nel frattempo: lo dice', async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={['/esporta?lezioni=99']}><ExportPage /></MemoryRouter></QueryClientProvider>)
  expect(await screen.findByText('Le lezioni da esportare non ci sono più.')).toBeInTheDocument()
})

it('lavorazione ferma su una scelta: porta alla lezione invece di ripartire', async () => {
  const get = vi.mocked(api.GET).getMockImplementation() as unknown as (path: string, init: unknown) => never
  vi.mocked(api.GET).mockImplementation(((path: string, init: { params?: { query?: { state?: string } } }) => path === '/api/v1/jobs' && init.params?.query?.state === 'waiting_for_decision'
    ? ok([{ id: 'j', type: 'run_pipeline', state: 'waiting_for_decision', lesson_id: 4 }]) : get(path, init)) as never)
  await open('lezioni=4')
  expect(await screen.findByText('Serve la tua approvazione')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Completa la lezione' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Apri la lezione' })).toHaveAttribute('href', '/lezioni/4')
})
