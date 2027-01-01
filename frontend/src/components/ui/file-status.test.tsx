import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearFileStatus,
  setFileStatus,
  reopenExport,
  trackFileExport,
} from '@/lib/fileStatus'
import { FileStatusBar } from './file-status'
import * as fileExport from '@/lib/fileExport'

describe('FileStatusBar & trackFileExport', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearFileStatus()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    clearFileStatus()
  })

  it('busy: mostra lo spinner, messaggio e pulsante Annulla', () => {
    const onCancel = vi.fn()
    render(<FileStatusBar />)
    act(() => {
      setFileStatus({ kind: 'busy', message: 'Preparo il PDF…', onCancel })
    })

    const bar = screen.getByRole('status')
    expect(bar).toBeInTheDocument()
    expect(bar).toHaveTextContent('Preparo il PDF…')

    const cancelBtn = screen.getByRole('button', { name: 'Annulla' })
    expect(cancelBtn).toBeInTheDocument()
    act(() => {
      fireEvent.click(cancelBtn)
    })
    expect(onCancel).toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('nessun salvataggio automatico: anche con file veloce mostra Salva, Condividi e Chiudi', async () => {
    const saveSpy = vi.spyOn(fileExport, 'saveFile').mockImplementation(() => {})
    vi.spyOn(fileExport, 'canShareFiles').mockReturnValue(true)
    render(<FileStatusBar />)

    const file = new File(['pdf-data'], 'lezione.pdf', { type: 'application/pdf' })
    const promise = Promise.resolve(file)

    await act(async () => {
      await trackFileExport(promise, {
        busyMessage: 'Preparo il PDF…',
        doneLabel: 'PDF pronto',
      })
    })

    // Non salva in automatico!
    expect(saveSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('PDF pronto: lezione.pdf')
    expect(screen.getByRole('button', { name: 'Salva' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Condividi' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Chiudi' })).toBeInTheDocument()

    // Clic su Salva
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Salva' }))
    })
    expect(saveSpy).toHaveBeenCalledWith(file)

    // Dopo done si chiude dopo 4s
    act(() => {
      vi.advanceTimersByTime(4000)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('file multipli: mostra etichetta, elenco espandibile, Salva e Condividi', () => {
    const onSave = vi.fn()
    const onShare = vi.fn()
    const onClose = vi.fn()
    render(<FileStatusBar />)

    act(() => {
      setFileStatus({
        kind: 'ready',
        label: '3 PDF pronti',
        files: [{ name: 'Lezione 1.pdf' }, { name: 'Lezione 2.pdf' }, { name: 'Lezione 3.pdf' }],
        skippedMessage: '(1 senza documento finale saltata)',
        canShare: true,
        onSave,
        onShare,
        onClose,
      })
    })

    const bar = screen.getByRole('status')
    expect(bar).toHaveTextContent('3 PDF pronti (1 senza documento finale saltata)')

    const listBtn = screen.getByRole('button', { name: 'Elenco' })
    expect(screen.queryByTestId('file-status-list')).not.toBeInTheDocument()

    // Mostra l'elenco dei nomi
    act(() => {
      fireEvent.click(listBtn)
    })
    expect(screen.getByTestId('file-status-list')).toBeInTheDocument()
    expect(screen.getByText('Lezione 1.pdf')).toBeInTheDocument()
    expect(screen.getByText('Lezione 2.pdf')).toBeInTheDocument()

    // Salva
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Salva' }))
    })
    expect(onSave).toHaveBeenCalled()
  })

  it('Esc chiude il popup e chiama onClose', () => {
    const onClose = vi.fn()
    render(<FileStatusBar />)

    act(() => {
      setFileStatus({
        kind: 'ready',
        label: 'PDF pronto',
        filename: 'lezione.pdf',
        canShare: false,
        onSave: vi.fn(),
        onClose,
      })
    })

    expect(screen.getByRole('status')).toBeInTheDocument()
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    expect(onClose).toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('errore: mostra il messaggio in rosso e resta finché non si tocca la ×', async () => {
    render(<FileStatusBar />)

    const promise = Promise.reject(new Error('Errore generazione PDF'))
    await act(async () => {
      await trackFileExport(promise, {
        busyMessage: 'Preparo il PDF…',
        doneLabel: 'PDF pronto',
      })
    })

    const bar = screen.getByRole('status')
    expect(bar).toHaveTextContent('Errore generazione PDF')

    // Non si chiude da solo dopo 4s
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(screen.getByRole('status')).toBeInTheDocument()

    // Clic sulla × per chiudere
    const closeBtn = screen.getByRole('button', { name: 'Chiudi' })
    act(() => {
      fireEvent.click(closeBtn)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  describe('popup chiuso per sbaglio', () => {
    const pdf = new File(['pdf'], 'lezione.pdf', { type: 'application/pdf' })
    const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const button = (name: string) => screen.getByRole('button', { name })
    const response = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers })

    async function exportPdf(file = pdf) {
      await act(async () => { await trackFileExport(Promise.resolve(file), { busyMessage: 'Preparo il PDF…', doneLabel: 'PDF pronto' }) })
    }

    it('«Riapri» riporta lo stesso file, poi sparisce da solo', async () => {
      const save = vi.spyOn(fileExport, 'saveFile').mockImplementation(() => {})
      render(<FileStatusBar />)
      await exportPdf()
      fireEvent.click(button('Chiudi'))
      expect(screen.getByRole('status')).toHaveTextContent('Esportazione chiusa')
      fireEvent.click(button('Riapri'))
      fireEvent.keyDown(window, { key: 'Escape' })
      fireEvent.click(button('Riapri'))
      fireEvent.click(button('Salva'))
      expect(save).toHaveBeenCalledWith(pdf)

      await exportPdf()
      fireEvent.click(button('Chiudi'))
      act(() => { vi.advanceTimersByTime(8000) })
      expect(screen.queryByRole('status')).toBeNull()
    })

    it('se si chiude il menu di condivisione il popup resta', async () => {
      const share = vi.fn().mockRejectedValueOnce(Object.assign(new Error('chiuso'), { name: 'AbortError' })).mockResolvedValue(undefined)
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share, canShare: () => true }))
      render(<FileStatusBar />)
      await exportPdf()
      fireEvent.click(button('Condividi'))
      await flush()
      expect(button('Salva')).toBeInTheDocument()
      fireEvent.click(button('Condividi'))
      await flush()
      expect(screen.getByRole('status')).toHaveTextContent('PDF pronto: lezione.pdf')
      expect(screen.queryByRole('button')).toBeNull()
      vi.unstubAllGlobals()
    })

    it('dal menu Esporta: subito se il file è ancora qui, altrimenti lo riscarica senza rifarlo', async () => {
      vi.spyOn(fileExport, 'saveFile').mockImplementation(() => {})
      const fetchMock = vi.fn(async (_url: string) => response('pdf', {
        'x-rt-export-id': 'lezione-1', 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="lezione.pdf"',
      }))
      vi.stubGlobal('fetch', fetchMock)
      const item = { id: 'lezione-1', lesson_id: 1, format: 'pdf' as const, name: 'lezione.pdf', files: 1, skipped: 0, size: 3, created_at: '2027-01-01T21:00:00Z' }
      render(<FileStatusBar />)
      await exportPdf(await fileExport.fetchExport('/api/v1/lessons/1/export?format=pdf'))
      fireEvent.click(button('Chiudi'))
      await act(() => reopenExport(item))
      expect(screen.getByRole('status')).toHaveTextContent('PDF pronto: lezione.pdf')
      expect(fetchMock).toHaveBeenCalledTimes(1)

      fireEvent.click(button('Salva'))
      await act(() => reopenExport(item))
      expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/lesson-exports/recent/lezione-1/file', expect.anything())
      expect(button('Salva')).toBeInTheDocument()
      vi.unstubAllGlobals()
    })

    it('gruppo: chiudere non cancella i file, e uno scaricamento lungo chiede solo un altro tocco', async () => {
      const share = vi.fn().mockRejectedValueOnce(Object.assign(new Error('tocco scaduto'), { name: 'NotAllowedError' })).mockResolvedValue(undefined)
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share, canShare: () => true }))
      const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/files')
        ? response(JSON.stringify([{ name: 'a.rt' }, { name: 'b.rt' }])) : response('dati'))
      vi.stubGlobal('fetch', fetchMock)
      render(<FileStatusBar />)
      await act(() => reopenExport({ id: 'job-1', lesson_id: null, format: 'zip', name: 'Lezioni.zip', files: 2, skipped: 0, size: 8, created_at: '2027-01-01T21:00:00Z' }))
      fireEvent.click(button('Chiudi'))
      fireEvent.click(button('Riapri'))
      fireEvent.click(button('Condividi'))
      await flush()
      expect(screen.getByRole('status')).toHaveTextContent('2 lezioni pronte (.rt)')
      const downloads = fetchMock.mock.calls.length
      fireEvent.click(button('Condividi'))
      await flush()
      expect(share).toHaveBeenCalledTimes(2)
      expect(fetchMock).toHaveBeenCalledTimes(downloads)
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
      expect(screen.queryByRole('status')).toBeNull()
      vi.unstubAllGlobals()
    })
  })
})
