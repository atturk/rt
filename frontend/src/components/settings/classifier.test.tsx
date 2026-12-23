import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { ClassifierSettingsSection } from './classifier'
const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) }) as never
afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('salva in automatico modalità indipendenti e modello proprio', async () => {
  const initial = { model: 'shared', credential: 'openrouter', timeout_seconds: 30, jobs: { relevance: { mode: 'off' }, question_types: { mode: 'pipeline' } } }
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => Promise.resolve(ok(path.endsWith('/classifier') ? initial : { credentials: [{ name: 'openrouter', set: true }] }))) as never)
  const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok(initial))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><ClassifierSettingsSection /></QueryClientProvider>)
  await screen.findByLabelText('Modello condiviso')
  await userEvent.click(screen.getByRole('button', { name: 'Modalità Tipo di domanda' }))
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Manuale' }))
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/v1/settings/classifier', { body: { ...initial, jobs: { relevance: { mode: 'off' }, question_types: { mode: 'manual' } } } }))

  await userEvent.click(screen.getByRole('button', { name: 'Modello proprio Tipo di domanda' }))
  const ownInput = screen.getByLabelText('Modello proprio')
  await userEvent.type(ownInput, 'own')
  fireEvent.blur(ownInput)
  await waitFor(() => expect(put).toHaveBeenLastCalledWith('/api/v1/settings/classifier', { body: { ...initial, jobs: { relevance: { mode: 'off' }, question_types: { mode: 'manual', model: 'own' } } } }))
})

it.each([undefined, 0.65])('mostra il default immagini 0,7 e conserva la soglia scelta: %s', async (threshold) => {
  const initial = { model: 'shared', credential: 'openrouter', timeout_seconds: 30, jobs: { images: { mode: 'manual', threshold } } }
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => Promise.resolve(ok(path.endsWith('/classifier') ? initial : { credentials: [] }))) as never)
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ClassifierSettingsSection /></QueryClientProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Modello proprio Immagini' }))
  expect(screen.getByLabelText('Soglia assegnazione')).toHaveValue(threshold ?? 0.7)
})

it('con le immagini accese sceglie la lettura e la salva subito', async () => {
  const initial = { model: 'shared', credential: 'openrouter', timeout_seconds: 30, images_reader: 'decision', jobs: { images: { mode: 'manual' } } }
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => Promise.resolve(ok(path.endsWith('/classifier') ? initial : { credentials: [] }))) as never)
  const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok(initial))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ClassifierSettingsSection /></QueryClientProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Lettura immagini' }))
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Descrittore' }))
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/v1/settings/classifier', { body: expect.objectContaining({ images_reader: 'description' }) }))
  await userEvent.click(screen.getByRole('button', { name: 'Modalità Immagini' }))
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Spento' }))
  expect(screen.queryByRole('button', { name: 'Lettura immagini' })).toBeNull()
})

it('salva subito la lettura delle pagine delle fonti come immagine', async () => {
  const initial = { model: 'shared', credential: 'openrouter', timeout_seconds: 30, material_pages_reader: 'description', jobs: { images: { mode: 'manual' } } }
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => Promise.resolve(ok(path.endsWith('/classifier') ? initial : { credentials: [] }))) as never)
  const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok(initial))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ClassifierSettingsSection /></QueryClientProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Lettura pagine delle fonti' }))
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Immagine' }))
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/v1/settings/classifier', { body: expect.objectContaining({ material_pages_reader: 'image' }) }))
})

it('propone il modello decisionale consigliato nel campo condiviso tramite datalist', async () => {
  const initial = { model: 'typesafe/jev-1.13', credential: 'OpenRouter', timeout_seconds: 30, jobs: { images: { mode: 'manual' } } }
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (path.endsWith('/classifier')) return Promise.resolve(ok(initial))
    if (path === '/api/v1/settings/connections/{name}/catalog') {
      return Promise.resolve(ok([
        { id: 'typesafe/jev-1.13', name: 'Jev 1.13', recommended: true, recommended_rank: 0, output_modalities: ['decisions'] },
        { id: 'typesafe/jev-1.14', name: 'Jev 1.14', recommended: true, recommended_rank: 1, output_modalities: ['decisions'] },
      ]))
    }
    return Promise.resolve(ok({
      credentials: [{ name: 'OpenRouter', set: true }],
      connections: [{ name: 'OpenRouter', provider: 'openrouter', base_url: 'https://openrouter.ai/api/v1', models: [], credentials: [{ name: 'OpenRouter', set: true }], supports_batch: false }],
    }))
  }) as never)
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ClassifierSettingsSection /></QueryClientProvider>)
  const input = await screen.findByLabelText('Modello condiviso')
  const listId = input.getAttribute('list')
  expect(listId).toBeTruthy()
  const datalist = document.getElementById(listId!)
  await waitFor(() => {
    const values = Array.from(datalist!.querySelectorAll('option')).map(opt => opt.getAttribute('value'))
    expect(values).toEqual(['typesafe/jev-1.13', 'typesafe/jev-1.14'])
  })
})
