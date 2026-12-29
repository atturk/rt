import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import type { ComponentStatus } from '@/api/components'
import type { Settings } from '@/api/settings'
import { NewLessonContext } from '@/components/shell/newLesson'
import { testSettings } from './testSettings'
import { SetupWizard } from './wizard'

const ok = (data: unknown, headers?: Record<string, string>) =>
  ({ data, error: undefined, response: new Response(JSON.stringify(data), { status: 200, headers }) }) as never

const emptySettings: Settings = {
  ...testSettings,
  setup_required: true,
  connections: [],
  credentials: [],
  phases: testSettings.phases.map((p) => ({ ...p, connection: null, model: null })),
}

function renderWizard(entry: string, settings: Settings = emptySettings, onOpenNewLesson = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <NewLessonContext value={onOpenNewLesson}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/impostazioni/configurazione" element={<SetupWizard settings={settings} />} />
            <Route path="/impostazioni/telegram/collega" element={<p>Schermata Telegram</p>} />
            <Route path="/impostazioni/modelli" element={<p>Modelli</p>} />
            <Route path="/lezioni/:id" element={<p>Lezione di esempio aperta</p>} />
            <Route path="/" element={<p>Elenco lezioni</p>} />
          </Routes>
        </MemoryRouter>
      </NewLessonContext>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('SetupWizard: 3 passi e Connessione', () => {
  it('mostra 3 passi, reindirizza ?passo=4 a 3 e mostra Configura dopo solo sui primi due passi', () => {
    vi.spyOn(api, 'GET').mockResolvedValue(ok({ available: false }))
    renderWizard('/impostazioni/configurazione?passo=1')
    const nav = screen.getByRole('list', { name: 'Passi' })
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual(['1Connessione', '2Modello', '3Pronto'])
    expect(screen.getByRole('button', { name: 'Configura dopo' })).toBeVisible()
    cleanup()

    renderWizard('/impostazioni/configurazione?passo=4')
    expect(screen.getByRole('heading', { name: 'RT è pronto' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Configura dopo' })).toBeNull()
  })

  it('mostra il popup ? per OpenRouter, Google AI Studio e DeepSeek, ma non per Altro', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue(ok({ available: false }))
    renderWizard('/impostazioni/configurazione?passo=1')
    const user = userEvent.setup()

    // OpenRouter (default)
    await user.click(screen.getByRole('button', { name: 'Come ottenere una chiave API' }))
    const dialog1 = screen.getByRole('dialog')
    expect(dialog1).toHaveTextContent('Come ottenere una chiave OpenRouter')
    expect(within(dialog1).getByRole('link', { name: /openrouter\.ai\/keys/ })).toHaveAttribute('href', 'https://openrouter.ai/keys')
    await user.click(within(dialog1).getByRole('button', { name: 'Chiudi' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // Google AI Studio
    await user.click(screen.getByRole('radio', { name: 'Google AI Studio' }))
    await user.click(screen.getByRole('button', { name: 'Come ottenere una chiave API' }))
    const dialog2 = screen.getByRole('dialog')
    expect(dialog2).toHaveTextContent('Come ottenere una chiave Google AI Studio')
    fireEvent(dialog2, new Event('cancel', { cancelable: true }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // DeepSeek
    await user.click(screen.getByRole('radio', { name: 'DeepSeek' }))
    await user.click(screen.getByRole('button', { name: 'Come ottenere una chiave API' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Come ottenere una chiave DeepSeek')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Chiudi' }))

    // Altro -> niente ? e mostra Nome connessione / Base URL
    await user.click(screen.getByRole('radio', { name: /Altro/ }))
    expect(screen.queryByRole('button', { name: 'Come ottenere una chiave API' })).toBeNull()
    expect(screen.getByLabelText('Nome connessione')).toBeVisible()
    expect(screen.getByLabelText('Base URL')).toBeVisible()
  })

  it('verifica la chiave incollata senza salvare fino a Continua, mostra/nasconde con occhio e chiede conferma sul cestino pieno', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue(ok({ available: false }))
    const post = vi.spyOn(api, 'POST').mockImplementation(((path: string) => {
      if (path === '/api/v1/settings/connections/verify') {
        return Promise.resolve(ok({ ok: true, models_count: 10, message: 'Chiave valida · elenco dei modelli scaricato' }))
      }
      return Promise.resolve(ok(testSettings))
    }) as never)

    renderWizard('/impostazioni/configurazione?passo=1')
    const user = userEvent.setup()
    const keyInput = screen.getByLabelText('Chiave API')

    // Digitare non salva e non verifica
    await user.type(keyInput, 'sk-or-v1-abc')
    expect(post).not.toHaveBeenCalled()

    // Svuotare col cestino su campo pieno chiede conferma
    await user.click(screen.getByRole('button', { name: 'Svuota Chiave API' }))
    const confirmDialog = screen.getByRole('dialog', { name: 'Eliminare questa chiave?' })
    await user.click(within(confirmDialog).getByRole('button', { name: 'Elimina' }))
    expect(keyInput).toHaveValue('')

    // Incollare verifica senza salvare la connessione
    await user.click(keyInput)
    await user.paste('sk-or-v1-pasted-key')
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/settings/connections/verify', {
      body: { provider: 'openrouter', base_url: 'https://openrouter.ai/api/v1', api_key: 'sk-or-v1-pasted-key' },
    }))
    expect(await screen.findByTestId('key-verify-status')).toHaveTextContent('✓ Chiave valida · elenco dei modelli scaricato')
    expect(post).toHaveBeenCalledTimes(1)

    // Occhio mostra/nasconde
    const eye = screen.getByRole('button', { name: 'Mostra Chiave API' })
    expect(keyInput).toHaveAttribute('type', 'password')
    await user.click(eye)
    expect(keyInput).toHaveAttribute('type', 'text')

    // Continua salva la connessione
    await user.click(screen.getByRole('button', { name: 'Continua' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/settings/connections', {
      body: {
        name: 'OpenRouter',
        provider: 'openrouter',
        base_url: 'https://openrouter.ai/api/v1',
        api_keys: ['sk-or-v1-pasted-key'],
      },
    }))
  })

  it('riserva altezza stato chiave e su Continua attende la verifica in corso senza salvare se invalida', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue(ok({ available: false }))
    let resolveVerify!: (value: unknown) => void
    const post = vi.spyOn(api, 'POST').mockImplementation(((path: string) => {
      if (path === '/api/v1/settings/connections/verify') {
        return new Promise((resolve) => { resolveVerify = resolve })
      }
      return Promise.resolve(ok(testSettings))
    }) as never)

    renderWizard('/impostazioni/configurazione?passo=1')
    const user = userEvent.setup()

    expect(screen.getByTestId('key-verify-placeholder')).toBeInTheDocument()

    const keyInput = screen.getByLabelText('Chiave API')
    await user.click(keyInput)
    await user.paste('sk-or-v1-bad-key')
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/settings/connections/verify', expect.anything()))

    await user.click(screen.getByRole('button', { name: 'Continua' }))
    expect(screen.getByRole('button', { name: 'Verifico la chiave…' })).toBeDisabled()
    expect(post).toHaveBeenCalledTimes(1)

    resolveVerify(ok({ ok: false, models_count: 0, message: 'Chiave API non valida o non autorizzata.' }))
    expect(await screen.findByTestId('key-verify-status')).toHaveTextContent('Chiave API non valida o non autorizzata.')
    expect(post).toHaveBeenCalledTimes(1)
  })
})

const unassignedSettings: Settings = {
  ...testSettings,
  phases: [
    ...testSettings.phases.map((p) => ({ ...p, connection: null, model: null })),
    // il Controllo visivo non riceve il modello principale: si imposta solo da Impostazioni → Modelli
    { job: 'enrichment_judge', label: 'Controllo visivo', connection: null, model: null, batch: false },
  ],
}

const catalogModels = [
  { id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', prompt_price: 0.14, completion_price: 0.28, recommended: true },
  { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', prompt_price: 0.075, completion_price: 0.3, recommended: false },
  ...Array.from({ length: 55 }, (_, i) => ({
    id: `extra/model-${i + 1}`,
    name: `Extra Model ${i + 1}`,
    prompt_price: null,
    completion_price: null,
    recommended: false,
  })),
]

describe('SetupWizard: passo Modello e combobox', () => {
  it('combobox ARIA filtra, naviga da tastiera, ha autoComplete=off e non salva prima della scelta', async () => {
    const getSpy = vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/settings/connections/{name}/catalog') return Promise.resolve(ok(catalogModels))
      if (path === '/api/v1/settings/estimate') return Promise.resolve(ok({ cost_eur: 0.04, formatted: 'circa 0,04 € a lezione (stima)' }))
      return Promise.resolve(ok({}))
    }) as never)
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok(testSettings))

    renderWizard('/impostazioni/configurazione?passo=2', unassignedSettings)
    const user = userEvent.setup()

    const combo = await screen.findByRole('combobox')
    expect(combo).toHaveAttribute('autocomplete', 'off')
    const continueBtn = screen.getByRole('button', { name: 'Continua' })
    expect(continueBtn).toBeDisabled()

    // Apre l'elenco: max 50 voci, Consigliato e prezzo visibili
    await user.click(combo)
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getAllByRole('option')).toHaveLength(50)
    expect(within(listbox).getByText('Consigliato')).toBeVisible()
    expect(within(listbox).getByText('$0.14 / M token')).toBeVisible()

    // Digitare filtra senza salvare nulla
    await user.type(combo, 'gemini')
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1)
    expect(put).not.toHaveBeenCalled()
    expect(continueBtn).toBeDisabled()

    // Esc chiude, ArrowDown riapre e Invio sceglie
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(combo).toHaveValue('google/gemini-2.5-flash')
    expect(continueBtn).toBeEnabled()
    expect(await screen.findByTestId('wizard-cost-estimate')).toHaveTextContent('circa 0,04 € a lezione (stima)')
    expect(getSpy).toHaveBeenCalledWith('/api/v1/settings/estimate', {
      params: {
        query: {
          provider: 'openai_compatible',
          model: 'google/gemini-2.5-flash',
          prompt_price: 0.075,
          completion_price: 0.3,
        },
      },
    })

    // La freccia sposta la scelta provvisoria, Esc conserva il modello confermato.
    await user.keyboard('{ArrowUp}')
    const active = screen.getByRole('option', { selected: true })
    expect(combo).toHaveAttribute('aria-activedescendant', active.id)
    await user.keyboard('{Escape}')
    expect(combo).toHaveValue('google/gemini-2.5-flash')

    // Nessun salvataggio prima di Continua
    expect(put).not.toHaveBeenCalled()

    await user.click(continueBtn)
    await waitFor(() => expect(put).toHaveBeenCalledTimes(6))
    expect((put.mock.calls as unknown as [string, { params: { path: { job: string } } }][]).map(([, options]) => options.params.path.job)).toEqual([
      'outline', 'rewrite', 'review', 'recall', 'enrichment_writer', 'enrichment_visualizer',
    ])
  })

  it('nasconde la stima se il prezzo manca, e i facoltativi non bloccano Continua', async () => {
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/settings/connections/{name}/catalog') return Promise.resolve(ok(catalogModels.slice(0, 2)))
      if (path === '/api/v1/settings/estimate') return Promise.resolve(ok({ cost_eur: null, formatted: 'stima non disponibile' }))
      return Promise.resolve(ok({}))
    }) as never)
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok(testSettings))

    renderWizard('/impostazioni/configurazione?passo=2', unassignedSettings)
    const user = userEvent.setup()

    const combo = await screen.findByRole('combobox')
    await user.click(combo)
    await user.click(within(screen.getByRole('listbox')).getByText('DeepSeek V4 Flash'))

    expect(screen.getByRole('button', { name: 'Continua' })).toBeEnabled()
    expect(screen.queryByTestId('wizard-cost-estimate')).toBeNull()

    // Facoltativi presenti e non impostati, non bloccano
    const descRow = screen.getByTestId('optional-model-image_description')
    expect(descRow).toHaveTextContent('Non impostato')
    await user.click(within(descRow).getByRole('button', { name: 'Aggiungi' }))
    const optCombo = screen.getByRole('combobox', { name: 'Modello per Descrizione immagini' })
    await user.click(optCombo)
    await user.click(within(screen.getByRole('listbox')).getByText('Gemini 2.5 Flash'))

    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/v1/settings/phases/{job}', {
      params: { path: { job: 'image_description' } },
      body: { connection: 'locale', model: 'google/gemini-2.5-flash', batch: false },
    }))
  })

  it('per enrichment_image chiede il catalogo con la fase e mantiene visibile il modello già scelto anche se filtrato', async () => {
    const settingsWithImg: Settings = {
      ...unassignedSettings,
      phases: unassignedSettings.phases.map((p) =>
        p.job === 'enrichment_image'
          ? { ...p, connection: 'locale', model: 'legacy/text-only-model' }
          : p,
      ),
    }
    const imageModels = [
      { id: 'meta/muse-image-2', name: 'Muse Image 2', prompt_price: null, completion_price: null, recommended: true, recommended_rank: 0, input_modalities: ['text'], output_modalities: ['image'] },
      { id: 'bytedance-seed/seedream-5-5', name: 'Seedream 5.5', prompt_price: null, completion_price: null, recommended: true, recommended_rank: 1, input_modalities: ['text'], output_modalities: ['image'] },
    ]
    const getSpy = vi.spyOn(api, 'GET').mockImplementation(((path: string, opts?: { params?: { query?: { phase?: string } } }) => {
      if (path === '/api/v1/settings/connections/{name}/catalog') {
        if (opts?.params?.query?.phase === 'enrichment_image') {
          return Promise.resolve(ok(imageModels))
        }
        return Promise.resolve(ok(catalogModels.slice(0, 2)))
      }
      if (path === '/api/v1/settings/estimate') return Promise.resolve(ok({ cost_eur: null, formatted: 'stima non disponibile' }))
      return Promise.resolve(ok({}))
    }) as never)

    renderWizard('/impostazioni/configurazione?passo=2', settingsWithImg)
    const user = userEvent.setup()

    const imgRow = screen.getByTestId('optional-model-enrichment_image')
    expect(imgRow).toHaveTextContent('legacy/text-only-model')
    await user.click(within(imgRow).getByRole('button', { name: 'Cambia' }))

    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith('/api/v1/settings/connections/{name}/catalog', {
        params: { path: { name: 'locale' }, query: { phase: 'enrichment_image' } },
      }),
    )

    const optCombo = screen.getByRole('combobox', { name: 'Modello per Generazione immagini' })
    expect(optCombo).toHaveValue('legacy/text-only-model')
    await user.click(optCombo)
    const listbox = screen.getByRole('listbox')
    const options = within(listbox).getAllByRole('option')
    expect(options[0]).toHaveTextContent('Muse Image 2')
    expect(options[0]).toHaveTextContent('Consigliato')
    expect(options[1]).toHaveTextContent('Seedream 5.5')
    expect(options[1]).toHaveTextContent('Consigliato')
    expect(options[2]).toHaveTextContent('legacy/text-only-model')
    expect(options[2]).not.toHaveTextContent('Consigliato')
  })

  it('in fallback su catalogo offline accetta un modello scritto a mano', async () => {
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/settings/connections/{name}/catalog') {
        return Promise.resolve(ok([{ id: 'test', name: 'test', prompt_price: null, completion_price: null, recommended: false }], { 'X-Catalog-Fallback': '1' }))
      }
      return Promise.resolve(ok({ cost_eur: null, formatted: 'stima non disponibile' }))
    }) as never)
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok(testSettings))

    renderWizard('/impostazioni/configurazione?passo=2', unassignedSettings)
    const user = userEvent.setup()

    const combo = await screen.findByRole('combobox')
    await user.type(combo, 'custom/my-local-model')
    const continueBtn = screen.getByRole('button', { name: 'Continua' })
    expect(continueBtn).toBeEnabled()
    await user.click(continueBtn)
    await waitFor(() => expect(put).toHaveBeenCalledTimes(6))
  })
})

describe('SetupWizard: passo Pronto', () => {
  const readySettings: Settings = {
    ...testSettings,
    connections: [{
      name: 'OpenRouter',
      provider: 'openrouter',
      base_url: 'https://openrouter.ai/api/v1',
      models: ['deepseek/deepseek-v4-flash'],
      credentials: [{ name: 'or_1', set: true }],
      supports_batch: false,
    }],
    phases: testSettings.phases.map((p) =>
      ['image_description', 'enrichment_image'].includes(p.job)
        ? { ...p, connection: null, model: null }
        : { ...p, connection: 'OpenRouter', model: 'deepseek/deepseek-v4-flash' },
    ),
  }

  it('mostra le due schede, il collegamento a Telegram, il riepilogo e segna la guida completata su ogni uscita', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok(readySettings))
    const post = vi.spyOn(api, 'POST').mockResolvedValue(ok({ lesson_id: 42, materia: 'ESEMPIO', titolo: 'Introduzione a RT' }))
    const openNewLesson = vi.fn()

    renderWizard('/impostazioni/configurazione?passo=3', readySettings, openNewLesson)
    const user = userEvent.setup()

    expect(screen.getByRole('heading', { name: 'RT è pronto' })).toBeVisible()
    expect(screen.getByRole('button', { name: /Prova la lezione di esempio/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /Crea la tua prima lezione/ })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Collega Telegram →' })).toHaveAttribute('href', '/impostazioni/telegram/collega')

    const summary = screen.getByTestId('wizard-summary')
    expect(summary).toHaveTextContent('✓ Connessione — OpenRouter · 1 chiave')
    expect(summary).toHaveTextContent('✓ Modello — deepseek/deepseek-v4-flash')
    expect(summary).toHaveTextContent('– Immagini (facoltativo) — Aggiungi')
    expect(summary).toHaveTextContent('– Modello decisionale (facoltativo) — non impostato')
    expect(within(summary).getByRole('link', { name: 'Aggiungi' })).toHaveAttribute('href', '/impostazioni/modelli')

    // Uscita 1: Prova la lezione di esempio
    await user.click(screen.getByRole('button', { name: /Prova la lezione di esempio/ }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/lessons/sample'))
    expect(put).toHaveBeenCalledWith('/api/v1/settings/notices', { body: { notice: 'setup_wizard', dismissed: true } })
    expect(await screen.findByText('Lezione di esempio aperta')).toBeVisible()

    // Uscita 2: Crea la tua prima lezione
    cleanup()
    put.mockClear()
    renderWizard('/impostazioni/configurazione?passo=3', readySettings, openNewLesson)
    await user.click(screen.getByRole('button', { name: /Crea la tua prima lezione/ }))
    expect(put).toHaveBeenCalledWith('/api/v1/settings/notices', { body: { notice: 'setup_wizard', dismissed: true } })
    expect(openNewLesson).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Elenco lezioni')).toBeVisible()

    // Uscita 3: Vai alle lezioni
    cleanup()
    put.mockClear()
    renderWizard('/impostazioni/configurazione?passo=3', readySettings, openNewLesson)
    await user.click(screen.getByRole('button', { name: 'Vai alle lezioni' }))
    expect(put).toHaveBeenCalledWith('/api/v1/settings/notices', { body: { notice: 'setup_wizard', dismissed: true } })
    expect(await screen.findByText('Elenco lezioni')).toBeVisible()
  })

  it.each([
    { entry: 'prima configurazione', dismissed: [], autoDownload: true },
    { entry: 'riapertura dopo Configura dopo', dismissed: ['setup_wizard'], autoDownload: false },
  ])('gestisce il download del motore RT alla $entry', async ({ dismissed, autoDownload }) => {
    let comp: ComponentStatus = {
      id: 'transcription',
      name: 'Motore di trascrizione RT',
      description: "necessario per trascrivere l'audio",
      detail: 'Parakeet v3 di NVIDIA, adattato da RT',
      required: true,
      state: 'not_downloaded',
      downloaded_bytes: 0,
      total_bytes: null,
      approx_bytes: 900 * 1024 * 1024,
      percent: null,
      eta_seconds: null,
      eta_label: null,
      error: null,
      available: true,
      unavailable_reason: null,
    }
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/components') return Promise.resolve(ok([comp]))
      if (path === '/api/v1/settings/connections/{name}/catalog') return Promise.resolve(ok(catalogModels.slice(0, 2)))
      return Promise.resolve(ok({}))
    }) as never)
    const downloading: ComponentStatus = { ...comp, state: 'downloading', percent: 25 }
    const post = vi.spyOn(api, 'POST').mockImplementation(async () => {
      comp = downloading
      return ok(downloading)
    })

    renderWizard('/impostazioni/configurazione?passo=2', { ...unassignedSettings, notices: { dismissed } })
    const card = await screen.findByTestId('wizard-transcription-download')
    if (!autoDownload) {
      expect(card).toHaveTextContent('Non scaricato')
      expect(card).toHaveTextContent('~900.0 MB')
      expect(post).not.toHaveBeenCalled()
      fireEvent.click(within(card).getByRole('button', { name: 'Scarica' }))
    }
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/components/{component_id}/download', {
        params: { path: { component_id: 'transcription' } },
      }),
    )
    expect(await within(card).findByText('25%')).toBeVisible()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('sul Mac scheda Trascrizione avvia il motore locale e «Usa un server personalizzato» apre le due scelte', async () => {
    const macSettings: Settings = {
      ...unassignedSettings,
      transcription: {
        ...unassignedSettings.transcription,
        engine: 'local',
        recommended: 'local',
        effective_engine: 'macparakeet',
        macparakeet_available: true,
      },
    }
    const macComp = {
      id: 'macparakeet',
      name: 'Motore di trascrizione RT',
      description: "necessario per trascrivere l'audio",
      detail: 'Parakeet v3 di NVIDIA, ottimizzato per Apple Silicon',
      required: true,
      state: 'not_downloaded',
      downloaded_bytes: 0,
      total_bytes: null,
      approx_bytes: 500 * 1024 * 1024,
      percent: null,
      eta_seconds: null,
      eta_label: null,
      error: null,
      available: true,
      unavailable_reason: null,
    }
    const onnxComp = {
      id: 'transcription',
      name: 'Motore di trascrizione RT',
      description: 'non più usato: puoi eliminarlo per liberare spazio',
      detail: 'Parakeet v3 di NVIDIA, adattato da RT',
      required: false,
      state: 'not_downloaded',
      downloaded_bytes: 0,
      total_bytes: null,
      approx_bytes: 900 * 1024 * 1024,
      percent: null,
      eta_seconds: null,
      eta_label: null,
      error: null,
      available: true,
      unavailable_reason: null,
    }
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/components') return Promise.resolve(ok([macComp, onnxComp]))
      if (path === '/api/v1/settings/connections/{name}/catalog') return Promise.resolve(ok(catalogModels.slice(0, 2)))
      return Promise.resolve(ok({}))
    }) as never)
    const post = vi.spyOn(api, 'POST').mockResolvedValue(ok({ ...macComp, state: 'downloading', percent: 25, eta_label: 'circa 2 min' }))
    vi.spyOn(api, 'PUT').mockResolvedValue(ok(macSettings))

    renderWizard('/impostazioni/configurazione?passo=2', macSettings)
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/components/{component_id}/download', {
        params: { path: { component_id: 'macparakeet' } },
      }),
    )
    const card = await screen.findByTestId('wizard-transcription-download')
    expect(card).toHaveTextContent('Trascrizione')
    expect(card).toHaveTextContent('Motore di trascrizione RT')

    const user = userEvent.setup()
    await user.click(within(card).getByRole('button', { name: 'Usa un server personalizzato' }))
    expect(within(card).getByRole('radio', { name: /RT · consigliato/ })).toBeChecked()
    expect(within(card).getByRole('radio', { name: 'Server personalizzato' })).toBeVisible()
    expect(within(card).queryByRole('radio', { name: /macparakeet/i })).toBeNull()
    expect(within(card).queryByRole('radio', { name: /Parakeet ONNX/i })).toBeNull()

    await user.click(within(card).getByRole('radio', { name: 'Server personalizzato' }))
    expect(within(card).getByLabelText('Base URL del server')).toBeVisible()
    expect(within(card).getByRole('button', { name: 'Salva server' })).toBeDisabled()
  })

  it('avvia il download della trascrizione già al passo 1, mostra componenti facoltativi e segnala trascrizione non disponibile in Pronto', async () => {
    const transComp = {
      id: 'transcription',
      name: 'Motore di trascrizione RT',
      description: "necessario per trascrivere l'audio",
      detail: 'Parakeet v3 di NVIDIA, adattato da RT',
      required: true,
      state: 'not_downloaded',
      downloaded_bytes: 0,
      total_bytes: null,
      approx_bytes: 900 * 1024 * 1024,
      percent: null,
      eta_seconds: null,
      eta_label: null,
      error: null,
      available: true,
      unavailable_reason: null,
    }
    const loComp = {
      id: 'libreoffice',
      name: 'Convertitore delle presentazioni',
      description: 'Serve per trasformare le presentazioni (.pptx) in slide: scaricalo',
      detail: 'LibreOffice 26.8.3 (MPL-2.0)',
      required: true,
      state: 'not_downloaded',
      downloaded_bytes: 0,
      total_bytes: null,
      approx_bytes: 300 * 1024 * 1024,
      percent: null,
      eta_seconds: null,
      eta_label: null,
      error: null,
      available: true,
      unavailable_reason: null,
    }
    const browserComp = {
      id: 'browser',
      name: 'Browser per PDF e catture',
      description: 'Serve per esportare in PDF e per le visualizzazioni: scaricalo',
      detail: 'Chrome Headless Shell',
      required: true,
      state: 'not_downloaded',
      downloaded_bytes: 0,
      total_bytes: null,
      approx_bytes: 110 * 1024 * 1024,
      percent: null,
      eta_seconds: null,
      eta_label: null,
      error: null,
      available: true,
      unavailable_reason: null,
    }

    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/components') return Promise.resolve(ok([transComp, loComp, browserComp]))
      if (path === '/api/v1/cloud/status') return Promise.resolve(ok({ available: false }))
      return Promise.resolve(ok({}))
    }) as never)
    const post = vi.spyOn(api, 'POST').mockResolvedValue(ok({ ...transComp, state: 'downloading', percent: 15 }))

    renderWizard('/impostazioni/configurazione?passo=1', emptySettings)
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/components/{component_id}/download', {
        params: { path: { component_id: 'transcription' } },
      }),
    )
    // Solo trascrizione si avvia in automatico al passo 1, mai LibreOffice o browser
    expect(post).toHaveBeenCalledTimes(1)
    expect(await screen.findByTestId('wizard-transcription-download')).toBeVisible()

    // Passo 3 (Pronto): mostra componenti facoltativi con Scarica e segnala trascrizione non disponibile
    cleanup()
    vi.restoreAllMocks()
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/components') {
        return Promise.resolve(ok([
          { ...transComp, available: false, unavailable_reason: 'Pacchetto onnxruntime non avviabile.' },
          loComp,
          browserComp,
        ]))
      }
      return Promise.resolve(ok({}))
    }) as never)

    renderWizard('/impostazioni/configurazione?passo=3', readySettings)
    const warn = await screen.findByTestId('wizard-transcription-unavailable')
    expect(warn).toHaveTextContent('Trascrizione audio non disponibile')
    expect(warn).toHaveTextContent('Pacchetto onnxruntime non avviabile.')
    expect(screen.getByTestId('wizard-summary')).toHaveTextContent('Trascrizione — Non disponibile')

    const opt = screen.getByTestId('wizard-optional-components')
    expect(opt).toHaveTextContent('Altri componenti')
    expect(opt).not.toHaveTextContent('FACOLTATIVO')
    expect(within(opt).getByTestId('wizard-optional-libreoffice')).toHaveTextContent('Convertitore delle presentazioni')
    expect(within(opt).getByTestId('wizard-optional-browser')).toHaveTextContent('Browser per PDF e catture')
    expect(within(opt).getAllByRole('button', { name: 'Scarica' })).toHaveLength(2)
  })
})

describe('SetupWizard: riga Modello decisionale', () => {
  const openRouterSettings: Settings = {
    ...unassignedSettings,
    connections: [{
      name: 'OpenRouter',
      provider: 'openrouter',
      base_url: 'https://openrouter.ai/api/v1',
      models: ['deepseek/deepseek-v4-flash'],
      credentials: [{ name: 'or_1', set: true }],
      supports_batch: false,
    }],
  }

  const savedClassifier = {
    model: 'typesafe/jev-1.13',
    credential: 'OpenRouter',
    base_url: 'https://openrouter.ai/api/v1',
    timeout_seconds: 30,
    images_reader: 'decision' as const,
    material_pages_reader: 'description' as const,
    jobs: {
      relevance: { mode: 'observe' as const },
      images: { mode: 'manual' as const, threshold: 0.7 },
    },
  }

  const decisionModels = [
    { id: 'typesafe/jev-1.13', name: 'Jev 1.13', prompt_price: null, completion_price: null, recommended: true, recommended_rank: 0, input_modalities: ['text', 'image'], output_modalities: ['decisions'] },
    { id: 'typesafe/jev-1.14', name: 'Jev 1.14', prompt_price: null, completion_price: null, recommended: true, recommended_rank: 1, input_modalities: ['text', 'image'], output_modalities: ['decisions'] },
    { id: 'vendor/custom-decision', name: 'Custom Decision', prompt_price: null, completion_price: null, recommended: false, recommended_rank: null, input_modalities: ['text'], output_modalities: ['decisions'] },
    { id: 'other/text-only', name: 'Text Only', prompt_price: null, completion_price: null, recommended: false, recommended_rank: null, input_modalities: ['text'], output_modalities: ['text'] },
  ]

  it('mostra la riga dopo Generazione immagini e la disattiva con tooltip se la connessione non è OpenRouter', async () => {
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/settings/connections/{name}/catalog') return Promise.resolve(ok(catalogModels.slice(0, 2)))
      return Promise.resolve(ok({}))
    }) as never)

    renderWizard('/impostazioni/configurazione?passo=2', unassignedSettings)
    const section = await screen.findByRole('region', { name: 'Modelli facoltativi' })
    const rows = Array.from(section.querySelectorAll('[data-testid^="optional-model-"]')).map((el) => el.getAttribute('data-testid'))
    expect(rows).toEqual([
      'optional-model-image_description',
      'optional-model-enrichment_image',
      'optional-model-classifier',
    ])

    const row = screen.getByTestId('optional-model-classifier')
    expect(row).toHaveAttribute('data-disabled', 'true')
    const btn = within(row).getByRole('button', { name: 'Aggiungi' })
    expect(btn).toBeDisabled()
    const described = btn.closest('[aria-describedby]')
    expect(described).not.toBeNull()
    const tooltipId = described!.getAttribute('aria-describedby')!
    expect(document.getElementById(tooltipId)).toHaveTextContent('Serve una connessione OpenRouter')
  })

  it('blocca Continua durante prova e salvataggio, poi avanza se il modello è salvato', async () => {
    const order: string[] = []
    let resolveProbe!: (value: unknown) => void
    let resolveSave!: (value: unknown) => void
    let classifier = savedClassifier
    vi.spyOn(api, 'GET').mockImplementation(((path: string, opts?: { params?: { query?: { phase?: string } } }) => {
      if (path === '/api/v1/settings/classifier') return Promise.resolve(ok(classifier))
      if (path === '/api/v1/settings/connections/{name}/catalog') {
        if (opts?.params?.query?.phase === 'classifier') return Promise.resolve(ok(decisionModels))
        return Promise.resolve(ok(catalogModels.slice(0, 2)))
      }
      return Promise.resolve(ok({}))
    }) as never)
    const post = vi.spyOn(api, 'POST').mockImplementation(((path: string) => {
      order.push(`POST ${path}`)
      return new Promise((resolve) => { resolveProbe = resolve })
    }) as never)
    const put = vi.spyOn(api, 'PUT').mockImplementation(((path: string, opts?: { body?: unknown }) => {
      order.push(`PUT ${path}`)
      if (path === '/api/v1/settings/classifier') return new Promise((resolve) => { resolveSave = resolve })
      return Promise.resolve(ok(opts?.body ?? savedClassifier))
    }) as never)

    renderWizard('/impostazioni/configurazione?passo=2', openRouterSettings)
    const user = userEvent.setup()

    const row = await screen.findByTestId('optional-model-classifier')
    await waitFor(() => expect(row).toHaveTextContent('typesafe/jev-1.13'))
    await user.click(screen.getByRole('combobox', { name: /Modello principale/ }))
    await user.click(within(screen.getByRole('listbox')).getByText('DeepSeek V4 Flash'))
    const continueButton = screen.getByRole('button', { name: 'Continua' })
    expect(continueButton).toBeEnabled()
    await user.click(within(row).getByRole('button', { name: 'Cambia' }))

    const combo = screen.getByRole('combobox', { name: 'Modello per Modello decisionale' })
    await user.click(combo)
    const listbox = screen.getByRole('listbox')
    const optionTexts = within(listbox).getAllByRole('option').map((el) => el.textContent)
    expect(optionTexts.some((t) => t?.includes('Jev 1.13'))).toBe(true)
    expect(optionTexts.some((t) => t?.includes('Jev 1.14'))).toBe(true)
    expect(optionTexts.some((t) => t?.includes('Custom Decision'))).toBe(true)
    expect(optionTexts.some((t) => t?.includes('Text Only'))).toBe(false)

    await user.click(within(listbox).getByText('Jev 1.14'))
    expect(within(row).getByRole('status')).toHaveTextContent('Verifico il modello…')
    expect(continueButton).toBeDisabled()
    await user.click(continueButton)
    expect(put).not.toHaveBeenCalled()
    resolveProbe(ok({ ok: true, choice: 'banana', confidence: 0.99, request_type: 'choice' }))

    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/api/v1/settings/classifier', {
        body: {
          ...savedClassifier,
          model: 'typesafe/jev-1.14',
          credential: 'or_1',
        },
      }),
    )
    expect(post).toHaveBeenCalledWith('/api/v1/settings/classifier/probe', {
      body: {
        mode: 'manual',
        model: 'typesafe/jev-1.14',
        credential: 'or_1',
        base_url: 'https://openrouter.ai/api/v1',
        timeout_seconds: 30,
        request_type: 'choice',
        threshold: 0.8,
        with_image: false,
      },
    })
    expect(order).toEqual([
      'POST /api/v1/settings/classifier/probe',
      'PUT /api/v1/settings/classifier',
    ])
    expect(continueButton).toBeDisabled()
    await user.click(continueButton)
    expect(screen.queryByTestId('wizard-summary')).not.toBeInTheDocument()
    expect(put).toHaveBeenCalledTimes(1)

    classifier = { ...savedClassifier, model: 'typesafe/jev-1.14', credential: 'or_1' }
    resolveSave(ok(classifier))
    await waitFor(() => expect(continueButton).toBeEnabled())
    await user.click(continueButton)
    expect(await screen.findByTestId('wizard-summary')).toHaveTextContent('typesafe/jev-1.14')
    expect(order.filter((call) => call === 'PUT /api/v1/settings/classifier')).toHaveLength(1)
    expect(order.filter((call) => call === 'PUT /api/v1/settings/phases/{job}')).toHaveLength(6)
  })

  it.each(['prova', 'salvataggio'])('mostra l’errore dopo %s, conserva la scelta e permette di mantenere il modello salvato', async (step) => {
    vi.spyOn(api, 'GET').mockImplementation(((path: string, opts?: { params?: { query?: { phase?: string } } }) => {
      if (path === '/api/v1/settings/classifier') return Promise.resolve(ok(savedClassifier))
      if (path === '/api/v1/settings/connections/{name}/catalog') {
        if (opts?.params?.query?.phase === 'classifier') return Promise.resolve(ok(decisionModels))
        return Promise.resolve(ok(catalogModels.slice(0, 2)))
      }
      return Promise.resolve(ok({}))
    }) as never)
    const failure = {
      data: undefined,
      error: { error: { code: 'decision_protocol_failed', message: 'Il classificatore non ha superato la verifica' } },
      response: new Response(JSON.stringify({ error: { code: 'decision_protocol_failed', message: 'Il classificatore non ha superato la verifica' } }), { status: 422 }),
    } as never
    vi.spyOn(api, 'POST').mockResolvedValue(step === 'prova' ? failure : ok({ ok: true }))
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(failure)

    renderWizard('/impostazioni/configurazione?passo=2', openRouterSettings)
    const user = userEvent.setup()

    const row = await screen.findByTestId('optional-model-classifier')
    await waitFor(() => expect(row).toHaveTextContent('typesafe/jev-1.13'))
    await user.click(screen.getByRole('combobox', { name: /Modello principale/ }))
    await user.click(within(screen.getByRole('listbox')).getByText('DeepSeek V4 Flash'))
    const continueButton = screen.getByRole('button', { name: 'Continua' })
    expect(continueButton).toBeEnabled()
    await user.click(within(row).getByRole('button', { name: 'Cambia' }))

    const combo = screen.getByRole('combobox', { name: 'Modello per Modello decisionale' })
    await user.click(combo)
    await user.click(within(screen.getByRole('listbox')).getByText('Jev 1.14'))

    expect(await within(row).findByRole('alert')).toHaveTextContent('Il classificatore non ha superato la verifica')
    expect(put).toHaveBeenCalledTimes(step === 'prova' ? 0 : 1)
    expect(combo).toHaveValue('typesafe/jev-1.14')
    expect(continueButton).toBeDisabled()
    await user.click(within(row).getByRole('button', { name: 'Mantieni il modello salvato' }))
    expect(within(row).queryByRole('alert')).not.toBeInTheDocument()
    expect(row).toHaveTextContent('typesafe/jev-1.13')
    expect(continueButton).toBeEnabled()
  })

  it('nel passo Pronto mostra il modello decisionale salvato nel riepilogo', async () => {
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/settings/classifier') return Promise.resolve(ok({ ...savedClassifier, model: 'typesafe/jev-1.14' }))
      return Promise.resolve(ok([]))
    }) as never)

    renderWizard('/impostazioni/configurazione?passo=3', openRouterSettings)
    const summary = await screen.findByTestId('wizard-summary')
    await waitFor(() =>
      expect(summary).toHaveTextContent('✓ Modello decisionale (facoltativo) — typesafe/jev-1.14'),
    )
  })
})
