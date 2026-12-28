import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import type { Settings } from '@/api/settings'
import { MemoryRouter } from 'react-router'

import { ConnectionsSection, PhaseRows, PromptEditorSection, RoutesSection } from './models'
import { testSettings } from './testSettings'

let client: QueryClient

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

afterEach(() => {
  cleanup()
  client.clear()
  vi.restoreAllMocks()
})

it('richiede il catalogo per fase su enrichment_image e mantiene il modello scelto anche se filtrato', async () => {
  const settings: Settings = {
    ...testSettings,
    phases: [
      { job: 'outline', label: 'Scaletta', connection: 'locale', model: 'text/one', batch: false },
      { job: 'rewrite', label: 'Rielaborazione', connection: 'locale', model: 'text/one', batch: false },
      { job: 'enrichment_image', label: 'Generazione immagini IA', connection: 'locale', model: 'old/filtered-out', batch: false },
    ],
  }
  const getSpy = vi.spyOn(api, 'GET').mockImplementation(((path: string, opts?: { params?: { query?: { phase?: string } } }) => {
    if (path === '/api/v1/settings/connections/{name}/catalog') {
      if (opts?.params?.query?.phase === 'enrichment_image') {
        return Promise.resolve({
          data: [
            { id: 'meta/muse-image-2', name: 'Muse Image 2', recommended: true, recommended_rank: 0, input_modalities: ['text'], output_modalities: ['image'] },
            { id: 'bytedance-seed/seedream-5-5', name: 'Seedream 5.5', recommended: true, recommended_rank: 1, input_modalities: ['text'], output_modalities: ['image'] },
          ],
          response: new Response('[]', { status: 200 }),
        })
      }
      return Promise.resolve({
        data: [
          { id: 'mistralai/mistral-5-flash', name: 'Mistral 5 Flash', recommended: true, recommended_rank: 0, input_modalities: ['text'], output_modalities: ['text'] },
        ],
        response: new Response('[]', { status: 200 }),
      })
    }
    return Promise.resolve({ data: [], response: new Response('[]', { status: 200 }) })
  }) as never)

  render(
    <QueryClientProvider client={client}>
      <PhaseRows settings={settings} />
    </QueryClientProvider>,
  )

  await waitFor(() => {
    expect(getSpy).toHaveBeenCalledWith('/api/v1/settings/connections/{name}/catalog', {
      params: { path: { name: 'locale' }, query: { phase: 'enrichment_image' } },
    })
  })
  // Le fasi generiche condividono una sola richiesta senza parametro phase
  const genericCalls = getSpy.mock.calls.filter(
    (c) => c[0] === '/api/v1/settings/connections/{name}/catalog' && !(c[1] as { params?: { query?: { phase?: string } } })?.params?.query?.phase,
  )
  expect(genericCalls).toHaveLength(1)

  const imgRow = screen.getByRole('form', { name: 'Fase Generazione immagini IA' })
  fireEvent.focus(within(imgRow).getByLabelText('Modello'))
  await waitFor(() => {
    expect(within(imgRow).getAllByRole('option').some((o) => o.textContent?.includes('meta/muse-image-2'))).toBe(true)
  })
  const opts = within(imgRow).getAllByRole('option')
  expect(opts[0]).toHaveTextContent('meta/muse-image-2')
  expect(opts[0]).toHaveTextContent('Consigliato')
  expect(opts[1]).toHaveTextContent('bytedance-seed/seedream-5-5')
  expect(opts.some((o) => o.textContent?.includes('old/filtered-out') && !o.textContent.includes('Consigliato'))).toBe(true)
  expect(within(imgRow).getByLabelText('Modello')).toHaveValue('old/filtered-out')
})

it('mostra Chat dello Studio con opzione Come la Verifica', () => {
  const settings = {
    ...testSettings,
    phases: [
      ...testSettings.phases,
      { job: 'study_chat', label: 'Chat dello Studio', connection: null, model: null, batch: false },
    ],
  }
  render(
    <QueryClientProvider client={client}>
      <PhaseRows settings={settings} />
    </QueryClientProvider>,
  )
  const chatRow = screen.getByRole('form', { name: 'Fase Chat dello Studio' })
  expect(chatRow).toHaveTextContent('Come la Verifica')
  expect(chatRow).not.toHaveTextContent('Non assegnato')
})

it('Controllo visivo: Spento senza modello e la scelta Spento toglie il modello', async () => {
  const settings = {
    ...testSettings,
    phases: [
      ...testSettings.phases,
      { job: 'enrichment_judge', label: 'Controllo visivo', connection: 'locale', model: 'vision/model', batch: false },
    ],
  }
  const del = vi.spyOn(api, 'DELETE').mockResolvedValue({ data: testSettings, response: new Response('{}', { status: 200 }) } as never)
  vi.spyOn(api, 'GET').mockResolvedValue({ data: [], response: new Response('[]', { status: 200 }) } as never)
  render(
    <QueryClientProvider client={client}>
      <PhaseRows settings={settings} />
    </QueryClientProvider>,
  )
  const row = screen.getByRole('form', { name: 'Fase Controllo visivo' })
  await userEvent.click(within(row).getByRole('button', { name: 'Connessione' }))
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Spento' }))
  await waitFor(() => expect(del).toHaveBeenCalledWith('/api/v1/settings/phases/{job}', { params: { path: { job: 'enrichment_judge' } } }))

  cleanup()
  render(
    <QueryClientProvider client={client}>
      <PhaseRows settings={{ ...settings, phases: [{ job: 'enrichment_judge', label: 'Controllo visivo', connection: null, model: null, batch: false }] }} />
    </QueryClientProvider>,
  )
  const off = screen.getByRole('form', { name: 'Fase Controllo visivo' })
  expect(off).toHaveTextContent('Spento')
  expect(off).not.toHaveTextContent('Non assegnato')
})

it('la configurazione guidata può nascondere fasi (Controllo visivo)', () => {
  const settings = {
    ...testSettings,
    phases: [...testSettings.phases, { job: 'enrichment_judge', label: 'Controllo visivo', connection: null, model: null, batch: false }],
  }
  render(
    <QueryClientProvider client={client}>
      <PhaseRows settings={settings} hideJobs={new Set(['enrichment_judge'])} />
    </QueryClientProvider>,
  )
  expect(screen.queryByRole('form', { name: 'Fase Controllo visivo' })).toBeNull()
  expect(screen.getByRole('form', { name: 'Fase outline' })).toBeInTheDocument()
})

it('mostra varianti batch e nota di background solo sulle fasi idonee e salva batch=true in automatico', async () => {
  const openrouterSettings: Settings = {
    ...testSettings,
    connections: [
      {
        name: 'openrouter_main',
        provider: 'openrouter',
        base_url: 'https://openrouter.ai/api/v1',
        models: ['google/gemini-2.5-flash'],
        supports_batch: true,
        batch_models: ['google/gemini-2.5-flash'],
        credentials: [{ name: 'or_1', set: true }],
      },
    ],
    phases: [
      { job: 'outline', label: 'Scaletta', connection: 'openrouter_main', model: 'google/gemini-2.5-flash', batch: false },
      { job: 'rewrite', label: 'Rielaborazione', connection: 'openrouter_main', model: 'google/gemini-2.5-flash', batch: false },
      { job: 'image_description', label: 'Descrizione immagini', connection: 'openrouter_main', model: 'google/gemini-2.5-flash', batch: false },
    ],
  }
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: openrouterSettings, response: new Response('{}', { status: 200 }) } as never)

  render(
    <QueryClientProvider client={client}>
      <PhaseRows settings={openrouterSettings} />
    </QueryClientProvider>,
  )

  const outlineRow = screen.getByRole('form', { name: 'Fase Scaletta' })
  fireEvent.focus(within(outlineRow).getByLabelText('Modello'))
  const outlineBatchOption = within(outlineRow).getAllByRole('option').find((o) => o.textContent?.includes('batch −50%'))
  expect(outlineBatchOption).toBeDefined()
  expect(outlineBatchOption).toHaveTextContent('entro 24 h')

  const imageRow = screen.getByRole('form', { name: 'Fase Descrizione immagini' })
  fireEvent.focus(within(imageRow).getByLabelText('Modello'))
  expect(within(imageRow).queryAllByRole('option').some((o) => o.textContent?.includes('batch −50%'))).toBe(false)

  const outlineInput = within(outlineRow).getByLabelText('Modello')
  fireEvent.change(outlineInput, { target: { value: 'google/gemini-2.5-flash:batch' } })

  expect(within(outlineRow).getByTestId('phase-batch-hint')).toHaveTextContent(
    'Impostazioni → Aspetto e lettura → Chiudendo la finestra con la X',
  )

  fireEvent.blur(outlineInput)

  await waitFor(() => {
    expect(put).toHaveBeenCalledWith('/api/v1/settings/phases/{job}', {
      params: { path: { job: 'outline' } },
      body: { connection: 'openrouter_main', model: 'google/gemini-2.5-flash', batch: true },
    })
  })
})

const samplePrompts = [
  {
    name: 'outline',
    label: 'Scaletta',
    group: 'Lezione',
    default: 'Testo predefinito scaletta.',
    text: 'Testo predefinito scaletta.',
    customized: false,
    default_changed: false,
  },
  {
    name: 'review',
    label: 'Revisione',
    group: 'Lezione',
    default: 'Testo predefinito revisione.',
    text: 'Testo personalizzato revisione.',
    customized: true,
    default_changed: false,
  },
  {
    name: 'rewrite',
    label: 'Rielaborazione',
    group: 'Lezione',
    default: 'Testo predefinito rielaborazione.',
    text: 'Testo personalizzato rielaborazione.',
    customized: true,
    default_changed: true,
  },
  {
    name: 'recall_quiz',
    label: 'Quiz',
    group: 'Recall, generazione',
    default: 'Testo predefinito quiz.',
    text: 'Testo predefinito quiz.',
    customized: false,
    default_changed: false,
  },
  {
    name: 'decision_question_type',
    label: 'Tipo di domanda (quiz o mirata)',
    group: 'Modello decisionale',
    default: 'Testo predefinito decision.',
    text: 'Testo predefinito decision.',
    customized: false,
    default_changed: false,
  },
]

it('mostra optgroup in ordine, testo reale in value, link decisionale, Confronta e ripristino', async () => {
  vi.spyOn(api, 'GET').mockResolvedValue({
    data: samplePrompts,
    response: new Response('{}', { status: 200 }),
  } as never)
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({
    data: { ...samplePrompts[0], text: 'Nuova scaletta', customized: true },
    response: new Response('{}', { status: 200 }),
  } as never)
  const del = vi.spyOn(api, 'DELETE').mockImplementation(((_url: string, opts?: { params?: { path?: { name?: string } } }) => {
    const name = opts?.params?.path?.name
    const found = samplePrompts.find((p) => p.name === name) ?? samplePrompts[0]
    return Promise.resolve({
      data: { ...found, text: found.default, customized: false, default_changed: false },
      response: new Response('{}', { status: 200 }),
    })
  }) as never)

  const { container } = render(
    <QueryClientProvider client={client}>
      <PromptEditorSection />
    </QueryClientProvider>,
  )

  const select = (await screen.findByLabelText('Prompt')) as HTMLSelectElement
  await waitFor(() => {
    expect(container.querySelectorAll('optgroup')).toHaveLength(3)
  })
  const optgroups = Array.from(container.querySelectorAll('optgroup'))
  expect(optgroups.map((g) => g.label)).toEqual(['Lezione', 'Recall, generazione', 'Modello decisionale'])

  const textarea = screen.getByLabelText(/Istruzioni/) as HTMLTextAreaElement
  expect(textarea.value).toBe('Testo predefinito scaletta.')
  expect(textarea.getAttribute('placeholder')).toBeNull()
  expect(screen.getByText('Predefinito')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Ripristina predefinito' })).toBeNull()

  fireEvent.change(textarea, { target: { value: 'Nuova scaletta' } })
  fireEvent.blur(textarea)
  await waitFor(() => {
    expect(put).toHaveBeenCalledWith('/api/v1/settings/prompts/{name}', {
      params: { path: { name: 'outline' } },
      body: { text: 'Nuova scaletta' },
    })
  })

  // Passa a review (personalizzato): badge Personalizzato e Ripristina predefinito via ConfirmDialog.
  fireEvent.change(select, { target: { value: 'review' } })
  expect(textarea.value).toBe('Testo personalizzato revisione.')
  expect(screen.getByText('Personalizzato')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Ripristina predefinito' }))
  fireEvent.click(screen.getByRole('button', { name: 'Ripristina' }))
  await waitFor(() => {
    expect(del).toHaveBeenCalledWith('/api/v1/settings/prompts/{name}', {
      params: { path: { name: 'review' } },
    })
  })

  // Passa a rewrite (personalizzato + default_changed): Alert + Modal Confronta + Usa il nuovo predefinito.
  fireEvent.change(select, { target: { value: 'rewrite' } })
  expect(textarea.value).toBe('Testo personalizzato rielaborazione.')
  expect(
    screen.getByText(
      'Il testo predefinito di questo prompt è cambiato in un aggiornamento di RT. Il tuo testo personalizzato resta in uso.',
    ),
  ).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Confronta' }))
  const compareArea = screen.getByLabelText('Nuovo testo predefinito') as HTMLTextAreaElement
  expect(compareArea).toHaveAttribute('readonly')
  expect(compareArea.value).toBe('Testo predefinito rielaborazione.')
  fireEvent.click(screen.getByRole('button', { name: 'Usa il nuovo predefinito' }))
  await waitFor(() => {
    expect(del).toHaveBeenCalledWith('/api/v1/settings/prompts/{name}', {
      params: { path: { name: 'rewrite' } },
    })
  })

  // Gruppo Modello decisionale mostra la riga col link #modelli-decisionali.
  fireEvent.change(select, { target: { value: 'decision_question_type' } })
  const link = screen.getByRole('link', { name: 'Modelli decisionali' })
  expect(link).toHaveAttribute('href', '#modelli-decisionali')
})

it('connessioni: chiuse di default se sono più di una, aperta se unica, chiavi aperte e modelli chiusi', async () => {
  const multiSettings: Settings = {
    ...testSettings,
    connections: [
      { name: 'OR', provider: 'openrouter', base_url: 'https://openrouter.ai/api/v1', models: ['m/1'], supports_batch: false, batch_models: [], credentials: [{ name: 'or_1', set: true }] },
      { name: 'DS', provider: 'deepseek', base_url: 'https://api.deepseek.com', models: [], supports_batch: false, batch_models: [], credentials: [] },
    ],
    credentials: [{ name: 'or_1', provider: 'openrouter', env_var: 'RT_OR_1', set: true }],
    phases: [{ job: 'outline', label: 'Scaletta', connection: 'OR', model: 'm/1', batch: false }],
    pricing: { google: { 'gemini-2.5': { input_per_million: 1, output_per_million: 2 } } },
  }
  const user = userEvent.setup()

  // Con 2 connessioni sono entrambe chiuse di default
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <ConnectionsSection settings={multiSettings} />
    </QueryClientProvider>,
  )
  const orCard = screen.getByRole('group', { name: 'Connessione OR' })
  const dsCard = screen.getByRole('group', { name: 'Connessione DS' })
  expect(within(orCard).queryByTestId('secret-row')).toBeNull()
  expect(within(dsCard).getByText('nessuna chiave')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Costi senza connessione/ })).toHaveAttribute('aria-expanded', 'false')

  // Clic sull'intestazione apre OR: Chiavi aperta, Modelli e costi chiusa
  await user.click(within(orCard).getByRole('button', { name: /OpenRouter/ }))
  expect(within(orCard).getByTestId('secret-row')).toBeInTheDocument()
  expect(within(orCard).getByRole('button', { name: 'Modelli e costi' })).toHaveAttribute('aria-expanded', 'false')
  await user.click(within(orCard).getByRole('button', { name: 'Modelli e costi' }))
  expect(within(orCard).getByTestId('pricing-row')).toBeInTheDocument()
  expect(within(orCard).getByRole('button', { name: 'Rimuovi il modello m/1' })).toBeDisabled()

  // Clic sul cestino di OR (usata da Scaletta): mostra la conferma inline con Vai a Modelli per fase
  await user.click(within(orCard).getByRole('button', { name: 'Elimina la connessione OR' }))
  const confirm = within(orCard).getByTestId('connection-delete-confirm')
  expect(confirm).toHaveTextContent('"OR" è ancora usata da: Scaletta.')
  expect(within(confirm).getByRole('button', { name: 'Vai a Modelli per fase' })).toBeInTheDocument()
  unmount()

  // Con una sola connessione è aperta di default
  render(
    <QueryClientProvider client={client}>
      <ConnectionsSection settings={testSettings} />
    </QueryClientProvider>,
  )
  const soleCard = screen.getByRole('group', { name: 'Connessione locale' })
  expect(within(soleCard).getByTestId('secret-row')).toBeInTheDocument()
})


it('elimina il modello secondario: il campo resta vuoto anche tornando alla secondaria', async () => {
  const settings: Settings = {
    ...testSettings,
    phases: [{ job: 'review', label: 'Revisione', connection: 'locale', model: 'text/one', batch: false }],
    credentials: [{ name: 'or_1', provider: 'openrouter', env_var: 'RT_OR_1_API_KEY', set: true }],
  }
  const saved = { job: 'review', role: 'secondary', provider: 'openrouter', credential: 'or_1', model: 'old/secondary', base_url: 'https://openrouter.ai/api/v1', round_robin: false, batch: false }
  let current = saved
  vi.spyOn(api, 'GET').mockImplementation((() => Promise.resolve({ data: current, response: new Response(null, { status: 200 }) })) as never)
  const put = vi.spyOn(api, 'PUT')
  const del = vi.spyOn(api, 'DELETE').mockImplementation((() => {
    current = { ...saved, credential: '', model: '' }
    return Promise.resolve({ data: current, response: new Response(null, { status: 200 }) })
  }) as never)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/?fase=review&ruolo=secondary']}>
        <RoutesSection settings={settings} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  expect(await screen.findByLabelText('Modello della route')).toHaveValue('old/secondary')
  await userEvent.click(screen.getByRole('button', { name: 'Elimina il modello secondario' }))
  await waitFor(() => expect(del).toHaveBeenCalledWith('/api/v1/settings/routes/{job}/{role}', { params: { path: { job: 'review', role: 'secondary' } } }))
  await waitFor(() => expect(screen.getByLabelText('Modello della route')).toHaveValue(''))
  expect(screen.queryByRole('button', { name: 'Elimina il modello secondario' })).toBeNull()
  expect(put).not.toHaveBeenCalled()
})

it('un nome di modello scritto a metà non si salva: all\'uscita dal campo torna quello salvato', async () => {
  const settings: Settings = {
    ...testSettings,
    connections: [
      { name: 'openrouter_main', provider: 'openrouter', base_url: 'https://openrouter.ai/api/v1', models: ['openai/gpt-6-luna'], supports_batch: false, credentials: [{ name: 'or_1', set: true }] },
    ],
    phases: [{ job: 'recall', label: 'Domande', connection: 'openrouter_main', model: 'openai/gpt-6-luna', batch: false }],
  }
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: settings, response: new Response('{}', { status: 200 }) } as never)
  render(
    <QueryClientProvider client={client}>
      <PhaseRows settings={settings} />
    </QueryClientProvider>,
  )
  const row = screen.getByRole('form', { name: 'Fase Domande' })
  const input = within(row).getByLabelText('Modello')
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: 'gpt-6-lu' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  fireEvent.blur(input)
  await waitFor(() => expect(input).toHaveValue('openai/gpt-6-luna'))
  expect(put).not.toHaveBeenCalled()
})

it('archivio cifrato che non si apre: icona di avviso con suggerimento accanto a Connessioni', () => {
  const client = new QueryClient()
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <ConnectionsSection settings={{ ...testSettings, secrets_unreadable: true }} />
    </QueryClientProvider>,
  )
  expect(screen.getByTestId('secrets-unreadable')).toHaveAccessibleName(/le chiavi nuove vanno nel file \.env, non cifrate/)
  unmount()
  render(
    <QueryClientProvider client={client}>
      <ConnectionsSection settings={testSettings} />
    </QueryClientProvider>,
  )
  expect(screen.queryByTestId('secrets-unreadable')).toBeNull()
})
