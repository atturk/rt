import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import { AvanzateSection } from './advanced'

const mockExportLessonsMultiple = vi.fn()
const mockTrackFileExport = vi.fn()
const mockFetchExport = vi.fn()
const mockSendLessonZips = vi.fn()

vi.mock('@/lib/fileExport', () => ({
  fetchExport: (...args: unknown[]) => mockFetchExport(...args),
}))

vi.mock('@/lib/fileStatus', () => ({
  exportLessonsMultiple: (...args: unknown[]) => mockExportLessonsMultiple(...args),
  trackFileExport: (...args: unknown[]) => mockTrackFileExport(...args),
}))

vi.mock('@/components/lessons/RecentExportsButton', () => ({ RecentExportsButton: () => null }))

vi.mock('@/api/jobs', () => ({
  sendLessonZips: (...args: unknown[]) => mockSendLessonZips(...args),
}))

vi.mock('@/api/hooks', () => ({
  useLessons: () => ({
    data: [
      { id: 1, titolo: 'Biochimica', phases: { rewrite: 'VALID' } },
      { id: 2, titolo: 'Bozza', phases: { rewrite: 'MISSING' } },
    ],
  }),
}))

function renderAvanzate() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AvanzateSection />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mockExportLessonsMultiple.mockReset()
  mockTrackFileExport.mockReset()
  mockFetchExport.mockReset()
  mockSendLessonZips.mockReset()
})

afterEach(() => {
  delete window.pywebview
  vi.restoreAllMocks()
})

describe('AvanzateSection', () => {
  it('in app desktop chiama azioni_avanzate e invoca azione_avanzata(nome)', async () => {
    const user = userEvent.setup()
    const azioniMock = vi.fn().mockResolvedValue([
      'apri_cartella_dati',
      'mostra_registri',
      'backup',
      'esporta_tutto',
      'importa',
      'ripristina_pre_aggiornamento',
      'diagnostica',
      'controlla_permessi',
      'copia_token',
      'scollega_dispositivi',
      'apri_nel_browser',
      'esci',
    ])
    const azioneMock = vi.fn().mockResolvedValue({ ok: true, messaggio: 'Diagnostica ok' })
    window.pywebview = {
      api: {
        salva_copia_backup: vi.fn(),
        azioni_avanzate: azioniMock,
        azione_avanzata: azioneMock,
      },
    }

    renderAvanzate()

    await waitFor(() => expect(azioniMock).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('advanced-action-apri_cartella_dati')).toBeInTheDocument()
    expect(screen.getByTestId('advanced-action-mostra_registri')).toBeInTheDocument()
    expect(screen.getByTestId('advanced-action-backup')).toBeInTheDocument()
    expect(screen.getByTestId('advanced-action-diagnostica')).toBeInTheDocument()
    expect(screen.getByTestId('advanced-action-controlla_permessi')).toBeInTheDocument()
    expect(screen.getByTestId('advanced-action-copia_token')).toBeInTheDocument()
    expect(screen.getByText('Per script e strumenti per sviluppatori.')).toBeInTheDocument()
    expect(screen.getByTestId('advanced-action-scollega_dispositivi')).toBeInTheDocument()
    expect(screen.queryByTestId('advanced-action-rigenera_token')).toBeNull()
    expect(screen.getByTestId('advanced-action-apri_nel_browser')).toBeInTheDocument()

    // Scollega gli altri dispositivi chiama l'endpoint API (non il bridge) dopo la conferma
    const postSpy = vi.spyOn(api, 'POST')
      .mockResolvedValueOnce({ data: { scollegati: 2 }, response: new Response(null, { status: 200 }) } as never)
      .mockResolvedValueOnce({ data: { scollegati: 0 }, response: new Response(null, { status: 200 }) } as never)
    await user.click(screen.getByTestId('advanced-action-scollega_dispositivi'))
    const disconnectDialog = screen.getByRole('dialog', { name: 'Scollegare gli altri dispositivi?' })
    expect(disconnectDialog).toHaveTextContent('Telefoni e browser collegati dovranno inquadrare un nuovo QR.')
    await user.click(within(disconnectDialog).getByRole('button', { name: 'Scollega' }))
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/v1/auth/sessions/scollega-altri'))
    expect(azioneMock).not.toHaveBeenCalledWith('scollega_dispositivi')
    expect(await screen.findByText('Dispositivi scollegati: 2.')).toBeInTheDocument()

    await user.click(screen.getByTestId('advanced-action-scollega_dispositivi'))
    await user.click(within(screen.getByRole('dialog', { name: 'Scollegare gli altri dispositivi?' })).getByRole('button', { name: 'Scollega' }))
    expect(await screen.findByText('Nessun altro dispositivo collegato.')).toBeInTheDocument()

    await user.click(screen.getByTestId('advanced-action-diagnostica'))
    await waitFor(() => expect(azioneMock).toHaveBeenCalledWith('diagnostica'))
    expect(await screen.findByText('Diagnostica ok')).toBeInTheDocument()

    // Esci richiede conferma prima di chiamare il bridge
    await user.click(screen.getByTestId('advanced-action-esci'))
    expect(azioneMock).not.toHaveBeenCalledWith('esci')
    const dialog = screen.getByRole('dialog', { name: 'Chiudere RT?' })
    await user.click(dialog.querySelector('button.bg-destructive, button:last-child') as HTMLElement)
    await waitFor(() => expect(azioneMock).toHaveBeenCalledWith('esci'))
  })

  it('mostra Copiato ✓, diagnostica strutturata, conferma in-app e motivo di apri_nel_browser disabilitato', async () => {
    const user = userEvent.setup()
    const confermaMock = vi.fn().mockResolvedValue({ ok: true, messaggio: 'Esportazione avviata.' })
    const azioneMock = vi.fn(async (nome: string) => {
      if (nome === 'copia_token') return { ok: true, copiato: true }
      if (nome === 'diagnostica') {
        return {
          ok: true,
          diagnostica: {
            status: 'warn' as const,
            riassunto: '1 problema: Microfono: controlla i permessi',
            percorso: '/tmp/diagnostica.txt',
            controlli: [{ name: 'Microfono', status: 'warn' as const, message: 'controlla i permessi', fix: 'Apri Impostazioni' }],
          },
        }
      }
      if (nome === 'esporta_tutto') {
        return {
          ok: true,
          conferma: {
            azione: 'esporta_tutto' as const,
            percorso: '/tmp/export.zip',
            titolo: 'Confermare l’esportazione?',
            messaggio: 'Sto per scrivere /tmp/export.zip',
          },
        }
      }
      return { ok: true }
    })
    window.pywebview = {
      api: {
        salva_copia_backup: vi.fn(),
        azioni_avanzate: vi.fn().mockResolvedValue(['copia_token', 'diagnostica', 'esporta_tutto']),
        azione_avanzata: azioneMock,
        conferma_azione: confermaMock,
      },
    }

    renderAvanzate()

    const browserBtn = await screen.findByTestId('advanced-action-apri_nel_browser')
    expect(browserBtn).toBeDisabled()
    expect(screen.getByTestId('browser-disabled-reason')).toHaveTextContent('Accesso da altri dispositivi')

    await user.click(screen.getByTestId('advanced-action-copia_token'))
    expect(await screen.findByTestId('advanced-action-copia_token')).toHaveTextContent('Copiato ✓')

    await user.click(screen.getByTestId('advanced-action-diagnostica'))
    const summary = await screen.findByTestId('diagnostics-summary')
    expect(summary).toHaveTextContent('1 problema: Microfono: controlla i permessi')

    await user.click(screen.getByTestId('advanced-action-esporta_tutto'))
    const confirmDialog = await screen.findByRole('dialog', { name: 'Confermare l’esportazione?' })
    await user.click(within(confirmDialog).getByRole('button', { name: 'Continua' }))
    await waitFor(() => expect(confermaMock).toHaveBeenCalledWith('esporta_tutto', '/tmp/export.zip'))
    expect(await screen.findByText('Esportazione avviata.')).toBeInTheDocument()
  })

  it('in browser nasconde le azioni solo desktop e usa gli endpoint API per esporta/importa/esci', async () => {
    const user = userEvent.setup()
    const postSpy = vi.spyOn(api, 'POST')
      .mockResolvedValueOnce({ data: { scollegati: 1 }, response: new Response(null, { status: 200 }) } as never)
      .mockResolvedValueOnce({ data: undefined, response: new Response(null, { status: 204 }) } as never)
    mockSendLessonZips.mockResolvedValue({ job_id: 'imp-1' })

    renderAvanzate()

    expect(screen.queryByTestId('advanced-action-apri_cartella_dati')).toBeNull()
    expect(screen.queryByTestId('advanced-action-mostra_registri')).toBeNull()
    expect(screen.queryByTestId('advanced-action-backup')).toBeNull()
    expect(screen.queryByTestId('advanced-action-diagnostica')).toBeNull()
    expect(screen.queryByTestId('advanced-action-controlla_permessi')).toBeNull()
    expect(screen.queryByTestId('advanced-action-copia_token')).toBeNull()
    expect(screen.queryByTestId('advanced-action-apri_nel_browser')).toBeNull()
    expect(screen.getByTestId('advanced-action-scollega_dispositivi')).toBeInTheDocument()

    await user.click(screen.getByTestId('advanced-action-scollega_dispositivi'))
    await user.click(within(screen.getByRole('dialog', { name: 'Scollegare gli altri dispositivi?' })).getByRole('button', { name: 'Scollega' }))
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/v1/auth/sessions/scollega-altri'))
    expect(await screen.findByText('Dispositivi scollegati: 1.')).toBeInTheDocument()

    await user.click(screen.getByTestId('advanced-action-esporta_tutto'))
    expect(mockExportLessonsMultiple).toHaveBeenCalledWith({ ids: [1], format: 'zip', name: 'Tutte le lezioni' })

    const input = screen.getByTestId('advanced-import-input') as HTMLInputElement
    const zip = new File(['zip'], 'lezioni.zip', { type: 'application/zip' })
    fireEvent.change(input, { target: { files: [zip] } })
    await waitFor(() => expect(mockSendLessonZips).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Importazione avviata.')).toBeInTheDocument()

    await user.click(screen.getByTestId('advanced-action-esci'))
    await user.click(screen.getByRole('dialog', { name: 'Chiudere RT?' }).querySelector('button:last-child') as HTMLElement)
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith('/api/v1/system/quit'))
  })

  it('fuori dal computer locale nasconde scollega_dispositivi', () => {
    const origLocation = window.location
    vi.stubGlobal('location', { ...origLocation, origin: 'https://rt.tailnet.ts.net' })
    try {
      renderAvanzate()
      expect(screen.queryByTestId('advanced-action-scollega_dispositivi')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('mostra Copia registri anche senza pywebview e copia i log dall endpoint', async () => {
    const user = userEvent.setup()
    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    })
    const getSpy = vi.spyOn(api, 'GET')
      .mockResolvedValueOnce({
        data: { testo: 'registri completi', bytes: 640 * 1024, troncato: false },
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { testo: 'registri ridotti', bytes: 1024 * 1024, troncato: true },
        response: new Response(null, { status: 200 }),
      } as never)

    renderAvanzate()

    const btn = screen.getByTestId('copy-logs')
    expect(btn).toHaveTextContent('Copia')
    expect(screen.getByText('Copia registri')).toBeInTheDocument()

    await user.click(btn)
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/system/logs/debug'))
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith('registri completi'))
    expect(await screen.findByText('Registri copiati (640 KB).')).toBeInTheDocument()

    await user.click(btn)
    expect(await screen.findByText('Registri copiati (1.0 MB, ridotti alle righe più recenti).')).toBeInTheDocument()
  })

  it('mostra Salva registri e avvia il download tramite trackFileExport + fetchExport', async () => {
    const user = userEvent.setup()
    const fakeFile = new File(['contenuto'], 'rt-registri-20261210-1200.txt', { type: 'text/plain' })
    mockFetchExport.mockResolvedValue(fakeFile)
    mockTrackFileExport.mockImplementation(async (fn: (signal: AbortSignal) => Promise<File>) => {
      const controller = new AbortController()
      return fn(controller.signal)
    })

    renderAvanzate()

    const saveBtn = screen.getByTestId('save-logs')
    expect(saveBtn).toHaveTextContent('Salva')
    expect(screen.getByText('Salva registri')).toBeInTheDocument()

    await user.click(saveBtn)
    await waitFor(() => expect(mockTrackFileExport).toHaveBeenCalledTimes(1))
    expect(mockFetchExport).toHaveBeenCalledWith(
      '/api/v1/system/logs/debug/download',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(mockTrackFileExport).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        busyMessage: 'Preparo i registri…',
        doneLabel: 'Registri salvati',
        fileType: 'text/plain',
        url: '/api/v1/system/logs/debug/download',
      }),
    )
  })
})
