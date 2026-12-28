import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import type { Settings } from '@/api/settings'
import { InfoSection } from './info'
import { SecretsSection } from './keys'
import { ConnectionsSection } from './models'

const SETTINGS = {
  connections: [
    { name: 'openrouter', provider: 'openrouter', base_url: 'https://openrouter.ai/api/v1', models: ['m/a'], credentials: [{ name: 'openrouter', set: true }] },
    { name: 'google_1', provider: 'google', base_url: 'https://g', models: [], credentials: [{ name: 'google_1', set: false }] },
  ],
  credentials: [
    { name: 'openrouter', provider: 'openrouter', env_var: 'OPENROUTER_API_KEY', set: true },
    { name: 'google_1', provider: 'google', env_var: 'RT_GOOGLE_1_API_KEY', set: false },
  ],
  phases: [],
  telegram: { bot_token_set: true },
  transcription: { api_key_set: false },
  pricing: {},
  secrets_encrypted: true, secrets_unreadable: false,
} as unknown as Settings

function renderWith(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const ok = (data: unknown) => ({ data, error: undefined, response: new Response('{}', { status: 200 }) }) as never

afterEach(() => vi.restoreAllMocks())

describe('Connessioni: elimina diretta senza Option', () => {
  it('il cestino è sempre visibile, apre la conferma inline e mostra il 409 della connessione in uso', async () => {
    const del = vi.spyOn(api, 'DELETE').mockResolvedValue({
      data: undefined,
      error: { error: { code: 'connection_in_use', message: 'La connessione «openrouter» è ancora usata da: Review (primaria).', details: { usages: ['Review (primaria)'] } } },
      response: new Response('{}', { status: 409 }),
    } as never)
    renderWith(<ConnectionsSection settings={SETTINGS} />)
    const user = userEvent.setup()
    const card = screen.getByRole('group', { name: 'Connessione openrouter' })
    const trash = within(card).getByRole('button', { name: 'Elimina la connessione openrouter' })
    expect(trash.className).not.toMatch(/md:opacity-0/)
    expect(within(card).queryByTestId('connection-delete-confirm')).toBeNull()

    await user.click(trash)
    const confirm = within(card).getByTestId('connection-delete-confirm')
    expect(confirm).toHaveTextContent('Eliminare "openrouter" con 1 modello e 1 chiave?')
    await user.click(within(confirm).getByRole('button', { name: 'Elimina' }))
    expect(del).toHaveBeenCalledWith('/api/v1/settings/connections/{name}', { params: { path: { name: 'openrouter' } } })
    expect(await within(card).findByTestId('connection-delete-confirm')).toHaveTextContent('Review (primaria)')
    expect(within(card).getByRole('button', { name: 'Vai a Modelli per fase' })).toBeInTheDocument()
  })
})

describe('Chiavi: Prova, Sostituisci ed Elimina sempre visibili senza Option', () => {
  it('consente di sostituire una chiave ed eliminarla tramite ConfirmDialog ed endpoint connessione', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(ok({ name: 'OPENROUTER_API_KEY', set: true, stored_in: 'store' }))
    const del = vi.spyOn(api, 'DELETE').mockResolvedValue(ok(SETTINGS))
    vi.spyOn(api, 'GET').mockResolvedValue(ok(SETTINGS))
    renderWith(<><SecretsSection settings={SETTINGS} connection={SETTINGS.connections[0]} /><SecretsSection settings={SETTINGS} connection={SETTINGS.connections[1]} /></>)
    const user = userEvent.setup()
    const row = (name: string) => screen.getAllByTestId('secret-row').find((r) => r.dataset.name === name)!

    const orRow = row('OPENROUTER_API_KEY')
    const googleRow = row('RT_GOOGLE_1_API_KEY')
    expect(within(orRow).getByRole('button', { name: 'Prova Chiave 1 di openrouter' })).toBeEnabled()
    expect(within(googleRow).getByRole('button', { name: 'Prova Chiave 1 di google_1' })).toBeDisabled()
    expect(within(orRow).getByRole('button', { name: 'Elimina Chiave 1 di openrouter' })).toBeInTheDocument()

    // Sostituisci apre il campo e salva solo al clic su Salva
    await user.click(within(orRow).getByRole('button', { name: 'Sostituisci Chiave 1 di openrouter' }))
    const replaceInput = within(orRow).getByLabelText('Nuova chiave per Chiave 1 di openrouter')
    await user.type(replaceInput, 'sk-or-v1-nuova-chiave-123456')
    expect(put).not.toHaveBeenCalled()
    await user.click(within(orRow).getByRole('button', { name: 'Salva' }))
    expect(put).toHaveBeenCalledWith('/api/v1/secrets/{name}', {
      params: { path: { name: 'OPENROUTER_API_KEY' } },
      body: { value: 'sk-or-v1-nuova-chiave-123456' },
    })

    // Elimina chiede conferma e usa l'endpoint DELETE /connections/{name}/credentials/{credential}
    await user.click(within(orRow).getByRole('button', { name: 'Elimina Chiave 1 di openrouter' }))
    const dialog = screen.getByText(/Eliminare la chiave «Chiave 1» di «openrouter»/).closest('dialog')!
    await user.click(within(dialog).getByRole('button', { name: 'Elimina' }))
    expect(del).toHaveBeenCalledWith('/api/v1/settings/connections/{name}/credentials/{credential}', {
      params: { path: { name: 'openrouter', credential: 'openrouter' } },
    })
  })
})

describe('Info', () => {
  it('mostra versione, canale e cartelle', async () => {
    // La scheda Info monta anche la sezione della cache: ogni rotta ha la sua risposta.
    const cache = { entries: 0, bytes: 0 }
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => Promise.resolve(
      path === '/api/v1/system/cache'
        ? ok({ audio: cache, waveform: cache, total: cache })
        : ok({
          version: '4.1.0b3', prerelease: true, update_channel: 'beta', install_dir: '/opt/rt',
          data_dir: '/Users/a/.rt', config_dir: '/Users/a/.rt/config', python_version: '3.11.9', platform: 'Darwin 24.0 (arm64)',
        }),
    )) as never)
    renderWith(<InfoSection />)
    const info = await screen.findByTestId('system-info')
    expect(info).toHaveTextContent('4.1.0b3')
    expect(info).toHaveTextContent('Beta (anche le versioni di prova)')
    expect(info).toHaveTextContent('/Users/a/.rt')
    expect(info).toHaveTextContent('3.11.9')
  })
})
