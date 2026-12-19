import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import { FeedbackSettingsPage } from './feedback'

const mockFetchExport = vi.fn()
const mockTrackFileExport = vi.fn()

vi.mock('@/lib/fileExport', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/fileExport')>()
  return {
    ...orig,
    fetchExport: (...args: unknown[]) => mockFetchExport(...args),
  }
})

vi.mock('@/lib/fileStatus', () => ({
  trackFileExport: (...args: unknown[]) => mockTrackFileExport(...args),
}))

const BUG_URL = 'https://tally.so/r/OQAMpk?scelta=Segnalare%20un%20Bug&versione=4.3.13b2'
const FEATURE_URL = 'https://tally.so/r/OQAMpk?scelta=Feature%20Request&versione=4.3.13b2'

const DISCORD_URL = 'https://discord.gg/caqnzNyXnE'

function renderFeedback(bugUrl = BUG_URL, featureUrl = FEATURE_URL, discordUrl = DISCORD_URL) {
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
          donazioni_url: '',
          feedback_bug_url: bugUrl,
          feedback_feature_url: featureUrl,
          community_discord_url: discordUrl,
        },
        error: undefined,
        response: new Response('{}', { status: 200 }),
      })
    }
    return Promise.resolve({ data: {}, error: undefined, response: new Response('{}', { status: 200 }) })
  }) as never)

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <FeedbackSettingsPage />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  mockFetchExport.mockReset()
  mockTrackFileExport.mockReset()
})

describe('FeedbackSettingsPage', () => {
  it('mostra la scelta iniziale: «Proponi una funzione» apre subito il modulo senza scaricare file', async () => {
    const user = userEvent.setup()
    renderFeedback()

    const bugBtn = await screen.findByTestId('feedback-choose-bug')
    const featureLink = await screen.findByTestId('feedback-choose-feature')
    expect(bugBtn).toHaveTextContent('Segnala un bug')
    expect(featureLink).toHaveTextContent('Proponi una funzione')
    expect(featureLink).toHaveAttribute('href', FEATURE_URL)
    expect(featureLink).toHaveAttribute('target', '_blank')
    expect(featureLink).toHaveAttribute('rel', 'noopener noreferrer')

    await user.click(featureLink)
    expect(mockTrackFileExport).not.toHaveBeenCalled()
    expect(mockFetchExport).not.toHaveBeenCalled()
  })

  it('«Segnala un bug» mostra i due passi, salva lo zip, evidenzia «Apri il modulo» e «Indietro» torna alla scelta', async () => {
    const user = userEvent.setup()
    const fakeFile = new File(['zip'], 'rt-segnalazione-20261215-0010.zip', { type: 'application/zip' })
    mockFetchExport.mockImplementation(async (_url: string, opts?: { onResponse?: (r: Response) => void }) => {
      opts?.onResponse?.(new Response(null, { status: 200, headers: { 'X-RT-Ore': '6' } }))
      return fakeFile
    })
    mockTrackFileExport.mockImplementation(async (fn: (signal: AbortSignal) => Promise<File>) => {
      const controller = new AbortController()
      return fn(controller.signal)
    })

    renderFeedback()

    await user.click(await screen.findByTestId('feedback-choose-bug'))

    const saveBtn = screen.getByTestId('feedback-save')
    const openBugLink = screen.getByTestId('feedback-open-bug')
    expect(saveBtn).toHaveTextContent('Salva il file')
    expect(saveBtn.className).toContain('bg-primary')
    expect(openBugLink).toHaveTextContent('Apri il modulo')
    expect(openBugLink).toHaveAttribute('href', BUG_URL)
    expect(openBugLink).toHaveAttribute('target', '_blank')
    expect(openBugLink).toHaveAttribute('rel', 'noopener noreferrer')
    expect(openBugLink.className).not.toContain('bg-primary')
    expect(screen.getByText('2. Apri il modulo e allega il file appena salvato.')).toBeInTheDocument()

    await user.click(saveBtn)
    await waitFor(() => expect(mockTrackFileExport).toHaveBeenCalledTimes(1))
    expect(mockFetchExport).toHaveBeenCalledWith(
      '/api/v1/system/feedback/bundle',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(mockTrackFileExport).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        busyMessage: 'Preparo il file per la segnalazione…',
        doneLabel: 'File per la segnalazione salvato',
        fileType: 'application/zip',
        url: '/api/v1/system/feedback/bundle',
        shareTitle: 'Segnalazione RT',
      }),
    )

    const status = await screen.findByTestId('feedback-saved-status')
    expect(status).toHaveTextContent('Salvato ✓')
    expect(status).toHaveTextContent('rt-segnalazione-20261215-0010.zip')
    expect(status).toHaveTextContent('(ultime 6 ore)')
    expect(openBugLink.className).toContain('bg-primary')
    expect(saveBtn.className).not.toContain('bg-primary')

    await user.click(screen.getByTestId('feedback-back'))
    expect(await screen.findByTestId('feedback-choose-bug')).toBeInTheDocument()
  })

  it('mostra il server Discord con link e QR, e lo nasconde senza URL', async () => {
    renderFeedback()
    const discord = await screen.findByTestId('feedback-discord')
    expect(discord).toHaveAttribute('href', DISCORD_URL)
    expect(discord).toHaveAttribute('target', '_blank')
    expect(discord).toHaveTextContent('Clicca o inquadra il codice con il telefono.')
    expect(screen.getByRole('img', { name: 'Codice QR per entrare nel server Discord dal telefono' })).toBeInTheDocument()

    cleanup()
    vi.restoreAllMocks()
    renderFeedback(BUG_URL, FEATURE_URL, '')
    expect(await screen.findByTestId('feedback-choose-bug')).toBeInTheDocument()
    expect(screen.queryByTestId('feedback-discord')).toBeNull()
  })

  it('non mostra nulla se entrambi gli URL sono vuoti', async () => {
    renderFeedback('', '')
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/system/info'))
    expect(screen.queryByTestId('feedback-choose-bug')).toBeNull()
    expect(screen.queryByTestId('feedback-choose-feature')).toBeNull()
  })

  it('mostra un errore se la preparazione del file fallisce', async () => {
    const user = userEvent.setup()
    mockTrackFileExport.mockRejectedValue(new Error('Errore nella raccolta'))
    renderFeedback()

    await user.click(await screen.findByTestId('feedback-choose-bug'))
    await user.click(screen.getByTestId('feedback-save'))
    expect(await screen.findByText('Errore nella raccolta')).toBeInTheDocument()
  })
})
