import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import type { Settings } from '@/api/settings'
import { PhaseRows, PromptEditorSection } from './models'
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

it('mostra Chat dello Studio con opzione Come la Revisione', () => {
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
  expect(chatRow).toHaveTextContent('Come la Revisione')
  expect(chatRow).not.toHaveTextContent('Non assegnato')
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
  const outlineBatchOption = outlineRow.querySelector(
    'option[value="google/gemini-2.5-flash:batch"]',
  ) as HTMLOptionElement | null
  expect(outlineBatchOption).not.toBeNull()
  expect(outlineBatchOption?.label).toContain('batch (−50%, risposte entro 24 h)')

  const imageRow = screen.getByRole('form', { name: 'Fase Descrizione immagini' })
  expect(imageRow.querySelector('option[value="google/gemini-2.5-flash:batch"]')).toBeNull()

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
