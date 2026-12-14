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

function renderFeedback(feedbackUrl: string) {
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
          feedback_url: feedbackUrl,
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
  it('il pulsante principale ha href=feedback_url, target=_blank e avvia il salvataggio dello zip', async () => {
    const user = userEvent.setup()
    const feedbackUrl = 'https://tally.so/r/PR64W1?versione=4.3.13b2&sistema=macOS'
    const fakeFile = new File(['zip'], 'rt-segnalazione-20261215-0000.zip', { type: 'application/zip' })
    mockFetchExport.mockResolvedValue(fakeFile)
    mockTrackFileExport.mockImplementation(async (fn: (signal: AbortSignal) => Promise<File>) => {
      const controller = new AbortController()
      return fn(controller.signal)
    })

    renderFeedback(feedbackUrl)

    const reportLink = await screen.findByTestId('feedback-report')
    expect(reportLink).toHaveAttribute('href', feedbackUrl)
    expect(reportLink).toHaveAttribute('target', '_blank')
    expect(reportLink).toHaveAttribute('rel', 'noopener noreferrer')
    expect(reportLink).toHaveTextContent('Segnala un problema')

    await user.click(reportLink)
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
  })

  it('«Apri solo il modulo» ha href=feedback_url, target=_blank e non scarica il bundle', async () => {
    const user = userEvent.setup()
    const feedbackUrl = 'https://tally.so/r/PR64W1?versione=4.3.13b2'
    renderFeedback(feedbackUrl)

    const formOnly = await screen.findByTestId('feedback-form-only')
    expect(formOnly).toHaveAttribute('href', feedbackUrl)
    expect(formOnly).toHaveAttribute('target', '_blank')
    expect(formOnly).toHaveAttribute('rel', 'noopener noreferrer')

    await user.click(formOnly)
    expect(mockTrackFileExport).not.toHaveBeenCalled()
    expect(mockFetchExport).not.toHaveBeenCalled()
  })

  it('non mostra nulla se feedback_url è vuoto', async () => {
    renderFeedback('')
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith('/api/v1/system/info'))
    expect(screen.queryByTestId('feedback-report')).toBeNull()
    expect(screen.queryByTestId('feedback-form-only')).toBeNull()
  })

  it('mostra un errore se la preparazione del file fallisce', async () => {
    const user = userEvent.setup()
    mockTrackFileExport.mockRejectedValue(new Error('Errore nella raccolta'))
    renderFeedback('https://tally.so/r/PR64W1?versione=4.3.13b2')

    const reportLink = await screen.findByTestId('feedback-report')
    await user.click(reportLink)
    expect(await screen.findByText('Errore nella raccolta')).toBeInTheDocument()
  })
})
