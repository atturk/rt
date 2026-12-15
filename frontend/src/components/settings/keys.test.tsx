import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { PricingSection, SecretsSection } from './keys'
import { testSettings } from './testSettings'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('salva in automatico i costi della connessione conservando quelli degli altri modelli e provider', async () => {
  const settings = { ...testSettings, pricing: { openai_compatible: { test: { input_per_million: 1, output_per_million: 2 }, altro: { input_per_million: 3, output_per_million: 4 } }, openrouter: { remoto: { input_per_million: 5, output_per_million: 6 } } },
    connections: [...testSettings.connections, { ...testSettings.connections[0], name: 'seconda', models: ['altro'] }] }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['settings'], settings)
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: settings, response: new Response('{}', { status: 200 }) } as never)
  render(<QueryClientProvider client={client}><PricingSection settings={settings} connection={settings.connections[0]} /></QueryClientProvider>)
  expect(screen.getAllByTestId('pricing-row')).toHaveLength(1)
  const inInput = screen.getByLabelText('IN 1')
  await userEvent.clear(inInput)
  await userEvent.type(inInput, '0,15')
  fireEvent.blur(inInput)
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/v1/settings/pricing', { body: { ...settings.pricing, openai_compatible: { altro: settings.pricing.openai_compatible.altro, test: { input_per_million: 0.15, output_per_million: 2 } } } }))
})

it('mostra le chip delle fasi, disattiva il cestino se il modello è in uso e rimuove senza dialog se libero', async () => {
  const settings = {
    ...testSettings,
    connections: [{ ...testSettings.connections[0], models: ['usato/a', 'libero/b'] }],
    phases: [{ job: 'outline', label: 'Scaletta', connection: 'locale', model: 'usato/a', batch: false }],
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const del = vi.spyOn(api, 'DELETE').mockResolvedValue({ data: settings, response: new Response('{}', { status: 200 }) } as never)
  render(<QueryClientProvider client={client}><PricingSection settings={settings} connection={settings.connections[0]} /></QueryClientProvider>)

  expect(screen.getByText('Scaletta')).toBeInTheDocument()
  const usedTrash = screen.getByRole('button', { name: 'Rimuovi il modello usato/a' })
  expect(usedTrash).toBeDisabled()
  const freeTrash = screen.getByRole('button', { name: 'Rimuovi il modello libero/b' })
  expect(freeTrash).toBeEnabled()
  await userEvent.click(freeTrash)
  expect(del).toHaveBeenCalledWith('/api/v1/settings/connections/{name}/models/{model}', {
    params: { path: { name: 'locale', model: 'libero/b' } },
  })
})

it('aggiunge una nuova chiave tramite endpoint dedicato', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const post = vi.spyOn(api, 'POST').mockResolvedValue({ data: testSettings, response: new Response('{}', { status: 200 }) } as never)
  render(<QueryClientProvider client={client}><SecretsSection settings={testSettings} connection={testSettings.connections[0]} /></QueryClientProvider>)

  const input = screen.getByLabelText("Aggiungi un'altra chiave per locale")
  await userEvent.type(input, 'sk-nuova-chiave-999999')
  await userEvent.click(screen.getByRole('button', { name: 'Aggiungi' }))
  expect(post).toHaveBeenCalledWith('/api/v1/settings/connections/{name}/credentials', {
    params: { path: { name: 'locale' } },
    body: { api_key: 'sk-nuova-chiave-999999' },
  })
})
