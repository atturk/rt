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

it('mostra i prezzi automatici OpenRouter come placeholder senza salvarli, per_image come «per img» e fa vincere il valore utente', async () => {
  const settings = {
    ...testSettings,
    connections: [
      {
        name: 'OR',
        provider: 'openrouter',
        base_url: 'https://openrouter.ai/api/v1',
        models: ['openai/gpt-6-luna', 'meta/muse-image'],
        supports_batch: false,
        batch_models: [],
        credentials: [{ name: 'or_1', set: true }],
      },
    ],
    credentials: [{ name: 'or_1', provider: 'openrouter', env_var: 'RT_OR_1', set: true }],
    phases: [],
    pricing: {},
    auto_pricing: {
      openrouter: {
        'openai/gpt-6-luna': {
          input_per_million: 0.123456,
          output_per_million: 0.4,
          reasoning_per_million: null,
          cached_input_per_million: null,
          per_image: false,
          source: 'openrouter',
        },
        'meta/muse-image': {
          input_per_million: null,
          output_per_million: null,
          reasoning_per_million: null,
          cached_input_per_million: null,
          per_image: true,
          source: 'openrouter',
        },
      },
    },
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['settings'], settings)
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: settings, response: new Response('{}', { status: 200 }) } as never)
  render(
    <QueryClientProvider client={client}>
      <PricingSection settings={settings} connection={settings.connections[0]} />
    </QueryClientProvider>,
  )

  const in1 = screen.getByLabelText('IN 1') as HTMLInputElement
  const out1 = screen.getByLabelText('OUT 1') as HTMLInputElement
  const r1 = screen.getByLabelText('R 1') as HTMLInputElement
  expect(in1.value).toBe('')
  expect(in1.placeholder).toBe('0.1235')
  expect(out1.value).toBe('')
  expect(out1.placeholder).toBe('0.4')
  expect(r1.placeholder).toBe('R')

  const in2 = screen.getByLabelText('IN 2') as HTMLInputElement
  const out2 = screen.getByLabelText('OUT 2') as HTMLInputElement
  const r2 = screen.getByLabelText('R 2') as HTMLInputElement
  expect(in2.placeholder).toBe('per img')
  expect(out2.placeholder).toBe('per img')
  expect(r2.placeholder).toBe('per img')

  // Un blur sui campi vuoti con placeholder non deve salvare nulla
  fireEvent.blur(in1)
  await new Promise((r) => setTimeout(r, 700))
  expect(put).not.toHaveBeenCalled()

  // Se l'utente scrive valori propri, vincono sui placeholder e vengono salvati
  await userEvent.type(in1, '1.5')
  await userEvent.type(out1, '6')
  fireEvent.blur(out1)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/v1/settings/pricing', {
      body: { openrouter: { 'openai/gpt-6-luna': { input_per_million: 1.5, output_per_million: 6 } } },
    }),
  )
})
