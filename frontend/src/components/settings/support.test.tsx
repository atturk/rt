import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import { PREFERENCES_KEY } from '@/lib/preferences'
import { SupportSettingsPage } from './support'

const TELEGRAM_URL = 'https://t.me/+6isfKTAFLc9jMGI0'
const DISCORD_URL = 'https://discord.gg/caqnzNyXnE'
const DONAZIONI_URL = 'https://ko-fi.com/example/donate'

let client: QueryClient

function renderSupport({
  donazioniUrl = DONAZIONI_URL,
  telegramUrl = TELEGRAM_URL,
  discordUrl = DISCORD_URL,
  preferences = {},
}: {
  donazioniUrl?: string
  telegramUrl?: string
  discordUrl?: string
  preferences?: Record<string, unknown>
} = {}) {
  const stored: Record<string, unknown> = { ...preferences }
  client.setQueryData(PREFERENCES_KEY, stored)
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
    if (path === '/api/v1/system/info') {
      return Promise.resolve({
        data: {
          version: '4.3.13b2',
          prerelease: true,
          update_channel: 'beta',
          install_dir: '/app',
          data_dir: '/data',
          config_dir: '/config',
          python_version: '3.12.3',
          platform: 'Darwin 24.1.0 (arm64)',
          donazioni_url: donazioniUrl,
          community_telegram_url: telegramUrl,
          community_discord_url: discordUrl,
          feedback_bug_url: '',
          feedback_feature_url: '',
        },
        error: undefined,
        response: new Response('{}', { status: 200 }),
      })
    }
    if (path === '/api/v1/preferences') {
      return Promise.resolve({
        data: { ...stored },
        error: undefined,
        response: new Response('{}', { status: 200 }),
      })
    }
    return Promise.resolve({ data: {}, error: undefined, response: new Response('{}', { status: 200 }) })
  }) as never)

  render(
    <QueryClientProvider client={client}>
      <SupportSettingsPage />
    </QueryClientProvider>,
  )
  return stored
}

beforeEach(() => {
  localStorage.clear()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

afterEach(() => {
  cleanup()
  client.clear()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('SupportSettingsPage', () => {
  it('mostra le tre schede nell’ordine A, B, C con intestazione e link community corretti', async () => {
    renderSupport()

    expect(await screen.findByRole('heading', { name: 'RT è fatto da uno studente, per gli studenti' })).toBeInTheDocument()
    expect(screen.getByText('È gratuito e senza abbonamenti. Puoi aiutarlo in tre modi.')).toBeInTheDocument()

    const share = await screen.findByTestId('support-share')
    const community = await screen.findByTestId('support-community')
    const donate = await screen.findByTestId('support-donate')

    expect(share.compareDocumentPosition(community) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(community.compareDocumentPosition(donate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const telegram = screen.getByTestId('support-telegram')
    expect(telegram).toHaveAttribute('href', TELEGRAM_URL)
    expect(telegram).toHaveAttribute('target', '_blank')
    expect(telegram).toHaveAttribute('rel', 'noopener noreferrer')

    const discord = screen.getByTestId('support-discord')
    expect(discord).toHaveAttribute('href', DISCORD_URL)
    expect(discord).toHaveAttribute('target', '_blank')
    expect(discord).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('scheda A: legge pdf.qr-sito, mostra il segno verde Attivo e salva PUT al clic', async () => {
    const user = userEvent.setup()
    const stored = renderSupport()
    const put = vi.spyOn(api, 'PUT').mockImplementation(((_path: string, { params, body }: { params: { path: { name: string } }; body: unknown }) => {
      stored[params.path.name] = body
      return Promise.resolve({ data: body, response: new Response('{}', { status: 200 }) })
    }) as never)

    const sw = await screen.findByRole('switch', { name: 'Logo e QR di RT nei PDF' })
    expect(sw).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('img', { name: 'Attivo' })).toBeInTheDocument()

    await user.click(sw)

    expect(put).toHaveBeenCalledWith('/api/v1/preferences/{name}', {
      params: { path: { name: 'pdf.qr-sito' } },
      body: false,
    })
    expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByRole('img', { name: 'Attivo' })).toBeNull()
  })

  it('scheda A: rispetta pdf.qr-sito=false iniziale senza mostrare il segno Attivo', async () => {
    renderSupport({ preferences: { 'pdf.qr-sito': false } })

    const sw = await screen.findByRole('switch', { name: 'Logo e QR di RT nei PDF' })
    expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByRole('img', { name: 'Attivo' })).toBeNull()
  })

  it('senza donazioni_url nasconde solo la scheda C e mantiene A e B', async () => {
    renderSupport({ donazioniUrl: '' })

    expect(await screen.findByTestId('support-share')).toBeInTheDocument()
    expect(await screen.findByTestId('support-community')).toBeInTheDocument()
    expect(screen.queryByTestId('support-donate')).toBeNull()
  })

  it('senza URL community nasconde la scheda B; con un solo URL mostra solo quel pulsante', async () => {
    renderSupport({ telegramUrl: '', discordUrl: '' })
    expect(await screen.findByTestId('support-share')).toBeInTheDocument()
    expect(await screen.findByTestId('support-donate')).toBeInTheDocument()
    expect(screen.queryByTestId('support-community')).toBeNull()

    cleanup()
    client.clear()
    vi.restoreAllMocks()

    renderSupport({ telegramUrl: TELEGRAM_URL, discordUrl: '' })
    expect(await screen.findByTestId('support-community')).toBeInTheDocument()
    expect(screen.getByTestId('support-telegram')).toBeInTheDocument()
    expect(screen.queryByTestId('support-discord')).toBeNull()
  })

  it('scheda C: Ko-fi invia donated e «Ho già donato» invia already_donated mostrando Grazie!', async () => {
    const user = userEvent.setup()
    const postSpy = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { visible: false, url: DONAZIONI_URL },
      error: undefined,
      response: new Response('{}', { status: 200 }),
    } as never)

    renderSupport()

    const donate = await screen.findByRole('link', { name: 'Dona con Ko-fi' })
    expect(donate).toHaveAttribute('href', DONAZIONI_URL)
    expect(donate).toHaveAttribute('target', '_blank')
    await user.click(donate)
    expect(postSpy).toHaveBeenCalledWith('/api/v1/system/support-prompt', { body: { event: 'donated' } })

    await user.click(screen.getByTestId('support-already-donated'))
    expect(postSpy).toHaveBeenCalledWith('/api/v1/system/support-prompt', { body: { event: 'already_donated' } })
    expect(screen.getByTestId('support-thanks')).toHaveTextContent('Grazie!')
  })
})
