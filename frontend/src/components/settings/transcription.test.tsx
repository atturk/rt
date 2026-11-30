import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import type { ComponentStatus } from '@/api/components'
import type { Settings } from '@/api/settings'
import { TranscriptionSection } from './general'
import { testSettings } from './testSettings'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderSection(
  transcription: Partial<Settings['transcription']>,
  components: ComponentStatus[] = [],
) {
  vi.spyOn(api, 'GET').mockResolvedValue({
    data: components,
    error: undefined,
    response: new Response('[]', { status: 200 }),
  } as never)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TranscriptionSection settings={{ ...testSettings, transcription: { ...testSettings.transcription, ...transcription } }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function engineChoices() {
  await userEvent.setup().click(screen.getByRole('button', { name: 'Motore' }))
  return screen.getAllByRole('menuitemradio').map((item) => item.textContent)
}

describe('Trascrizione: motore RT e server personalizzato', () => {
  it('mostra due opzioni (RT · consigliato e Server personalizzato) senza nomi interni', async () => {
    renderSection({ engine: 'local', recommended: 'local', effective_engine: 'parakeet', parakeet_model_ready: false })
    expect(await engineChoices()).toEqual(['RT · consigliato', 'Server personalizzato'])
    const hint = screen.getByTestId('stt-engine-hint')
    expect(hint).toHaveTextContent('Basato su Parakeet di NVIDIA, adattato da RT per questo computer. Funziona senza internet.')
    expect(hint.textContent).not.toMatch(/macparakeet|Parakeet ONNX|Apple Silicon|Homebrew/i)
    expect(screen.getByTestId('stt-component-status')).toHaveTextContent('Da scaricare (~900 MB)')
    expect(screen.queryByLabelText('Base URL del server')).toBeNull()
    expect(screen.queryByLabelText('Modello')).toBeNull()
    expect(screen.queryByLabelText('Chiave API (facoltativa)')).toBeNull()
  })

  it('mostra lo stato del componente sotto la descrizione (pronto, ~500 MB su Mac, in download con %)', async () => {
    renderSection({
      engine: 'local',
      effective_engine: 'macparakeet',
      macparakeet_installed: false,
    })
    expect(screen.getByTestId('stt-component-status')).toHaveTextContent('Da scaricare (~500 MB)')

    cleanup()
    vi.restoreAllMocks()
    renderSection(
      { engine: 'local', effective_engine: 'macparakeet', macparakeet_installed: true },
      [{
        id: 'macparakeet',
        name: 'Motore di trascrizione RT',
        description: "necessario per trascrivere l'audio",
        detail: 'Parakeet v3 di NVIDIA tramite macparakeet (Neural Engine)',
        required: true,
        state: 'ready',
        downloaded_bytes: 500 * 1024 * 1024,
        total_bytes: 500 * 1024 * 1024,
        approx_bytes: 500 * 1024 * 1024,
        percent: 100,
        eta_seconds: null,
        eta_label: null,
        error: null,
        available: true,
        unavailable_reason: null,
      }],
    )
    expect(await screen.findByTestId('stt-component-status')).toHaveTextContent('Componente pronto')

    cleanup()
    vi.restoreAllMocks()
    renderSection(
      { engine: 'local', effective_engine: 'parakeet', parakeet_model_ready: false },
      [{
        id: 'transcription',
        name: 'Motore di trascrizione RT',
        description: "necessario per trascrivere l'audio",
        detail: 'Parakeet v3 di NVIDIA, ONNX int8 adattato da RT',
        required: true,
        state: 'downloading',
        downloaded_bytes: 380 * 1024 * 1024,
        total_bytes: 900 * 1024 * 1024,
        approx_bytes: 900 * 1024 * 1024,
        percent: 42,
        eta_seconds: 120,
        eta_label: 'circa 2 min',
        error: null,
        available: true,
        unavailable_reason: null,
      }],
    )
    await waitFor(() => {
      expect(screen.getByTestId('stt-component-status')).toHaveTextContent('In download (42%)')
    })
  })

  it('cambio su Server personalizzato salva subito e mostra i campi del server', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: testSettings, response: new Response('{}', { status: 200 }) } as never)
    renderSection({ engine: 'local', recommended: 'local', effective_engine: 'macparakeet', macparakeet_installed: false })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Motore' }))
    await userEvent.setup().click(screen.getByRole('menuitemradio', { name: 'Server personalizzato' }))
    expect(screen.getByTestId('stt-engine')).toHaveAttribute('data-value', 'custom')
    expect(put).toHaveBeenCalledWith('/api/v1/settings/transcription', {
      body: expect.objectContaining({ engine: 'custom' }),
    })

    const url = screen.getByLabelText('Base URL del server')
    fireEvent.change(url, { target: { value: 'http://127.0.0.1:9000/v1' } })
    fireEvent.blur(url)
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith('/api/v1/settings/transcription', {
        body: expect.objectContaining({ engine: 'custom', base_url: 'http://127.0.0.1:9000/v1' }),
      })
    })
    expect(screen.getByRole('button', { name: 'Salva chiave' })).toBeDisabled()
  })

  it('da Server personalizzato a RT su Mac mostra il componente del Mac prima del nuovo salvataggio', async () => {
    vi.spyOn(api, 'PUT').mockResolvedValue({ data: testSettings, response: new Response('{}', { status: 200 }) } as never)
    renderSection({
      engine: 'custom',
      effective_engine: 'custom',
      macparakeet_available: true,
      macparakeet_installed: false,
      parakeet_model_ready: false,
    })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Motore' }))
    await userEvent.setup().click(screen.getByRole('menuitemradio', { name: 'RT · consigliato' }))
    expect(screen.getByTestId('stt-component-status')).toHaveTextContent('Da scaricare (~500 MB)')
  })
})
