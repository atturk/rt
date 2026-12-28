import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/api/client'
import { recallApi } from '@/api/recall'

import { AnswerComposer } from './AnswerComposer'

class MockMediaRecorder {
  static isTypeSupported = vi.fn(() => true)
  static last: MockMediaRecorder | null = null

  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((e: Event) => void) | null = null
  stream: MediaStream
  private chunkSize: number

  constructor(stream: MediaStream, opts?: { mimeType?: string }) {
    this.stream = stream
    if (opts?.mimeType) this.mimeType = opts.mimeType
    this.chunkSize = 16
    MockMediaRecorder.last = this
  }

  setNextChunkSize(size: number) {
    this.chunkSize = size
  }

  start() {
    this.state = 'recording'
  }

  stop() {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    const data = this.chunkSize > 0 ? new Blob([new Uint8Array(this.chunkSize)], { type: this.mimeType }) : new Blob([], { type: this.mimeType })
    this.ondataavailable?.({ data })
    this.onstop?.()
  }
}

class MockAudioContext {
  state = 'running'
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() }
  }
  createAnalyser() {
    return {
      fftSize: 256,
      disconnect: vi.fn(),
      getByteTimeDomainData(arr: Uint8Array) {
        arr.fill(140)
      },
    }
  }
  close = vi.fn(() => Promise.resolve())
}

function Harness({
  initialValue = '',
  lessonId = 7,
  resetKey = 'q1:main:0',
  onSubmit = vi.fn(),
  onDontKnow = vi.fn(),
}: {
  initialValue?: string
  lessonId?: number
  resetKey?: string
  onSubmit?: () => void
  onDontKnow?: () => void
}) {
  const [val, setVal] = useState(initialValue)
  return (
    <AnswerComposer
      value={val}
      onChange={setVal}
      onSubmit={onSubmit}
      onDontKnow={onDontKnow}
      busy={false}
      placeholder="Scrivi qui la tua risposta…"
      ariaLabel="Risposta scritta"
      lessonId={lessonId}
      resetKey={resetKey}
      submitShortcut="⌘ Invio"
    />
  )
}

function renderComposer(props: Parameters<typeof Harness>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <Harness {...props} />
    </QueryClientProvider>,
  )
  return {
    ...view,
    rerenderWith(nextProps: Parameters<typeof Harness>[0]) {
      view.rerender(
        <QueryClientProvider client={client}>
          <Harness {...nextProps} />
        </QueryClientProvider>,
      )
    },
  }
}

describe('AnswerComposer', () => {
  let trackStop: ReturnType<typeof vi.fn>
  let getUserMediaMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    trackStop = vi.fn()
    getUserMediaMock = vi.fn(() =>
      Promise.resolve({
        getTracks: () => [{ stop: trackStop }],
      } as unknown as MediaStream),
    )
    Object.defineProperty(globalThis, 'MediaRecorder', {
      configurable: true,
      writable: true,
      value: MockMediaRecorder,
    })
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: MockAudioContext,
    })
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: { getUserMedia: getUserMediaMock },
    })
    MockMediaRecorder.last = null
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('registrazione → stop → spinner → trascrizione accodata al testo esistente', async () => {
    let resolveTranscribe!: (v: { text: string }) => void
    const transcribeSpy = vi.spyOn(recallApi, 'transcribe').mockReturnValue(
      new Promise((resolve) => {
        resolveTranscribe = resolve
      }),
    )
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    renderComposer({ initialValue: 'Testo iniziale.' })

    fireEvent.click(screen.getByRole('button', { name: 'Rispondi a voce' }))
    await waitFor(() => expect(screen.getByTestId('recording-wave')).toBeInTheDocument())
    expect(screen.getByLabelText('Risposta scritta')).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Carica un audio' })).not.toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Non lo so' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rispondi' })).toBeDisabled()

    now = 3000
    fireEvent.click(screen.getByRole('button', { name: /^Ferma e trascrivi/ }))

    expect(screen.queryByTestId('recording-wave')).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Trascrizione…' })).toHaveAttribute('aria-disabled', 'true')
    expect(transcribeSpy).toHaveBeenCalledTimes(1)
    expect(transcribeSpy).toHaveBeenCalledWith(7, expect.any(File))
    expect(trackStop).toHaveBeenCalled()

    resolveTranscribe({ text: 'Parte trascritta.' })

    await waitFor(() => {
      expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Testo iniziale. Parte trascritta.')
    })
  })

  it('⌘Invio mentre registri: ferma, trascrive e invia con il testo trascritto', async () => {
    vi.spyOn(recallApi, 'transcribe').mockResolvedValue({ text: 'Parte trascritta.' } as never)
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const seen: string[] = []
    const onSubmit = vi.fn(() => { seen.push((screen.getByLabelText('Risposta scritta') as HTMLTextAreaElement).value) })
    renderComposer({ onSubmit })
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi a voce' }))
    await waitFor(() => expect(screen.getByTestId('recording-wave')).toBeInTheDocument())
    now = 3000
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(seen).toEqual(['Parte trascritta.'])
  })

  it('il quadratino trascrive senza inviare', async () => {
    vi.spyOn(recallApi, 'transcribe').mockResolvedValue({ text: 'Solo nel campo.' } as never)
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const onSubmit = vi.fn()
    renderComposer({ onSubmit })
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi a voce' }))
    await waitFor(() => expect(screen.getByTestId('recording-wave')).toBeInTheDocument())
    now = 3000
    fireEvent.click(screen.getByRole('button', { name: /^Ferma e trascrivi/ }))
    await waitFor(() => expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Solo nel campo.'))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('upload file → spinner sul bottone carica → testo accodato', async () => {
    let resolveTranscribe!: (v: { text: string }) => void
    const transcribeSpy = vi.spyOn(recallApi, 'transcribe').mockReturnValue(
      new Promise((resolve) => {
        resolveTranscribe = resolve
      }),
    )

    renderComposer({ initialValue: 'Prefisso' })

    const input = screen.getByTestId('answer-composer-file-input')
    const file = new File([new Uint8Array([1, 2, 3])], 'nota.mp3', { type: 'audio/mpeg' })
    fireEvent.change(input, { target: { files: [file] } })

    expect(await screen.findByRole('button', { name: 'Trascrizione…' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rispondi a voce' })).not.toHaveAttribute('aria-disabled', 'true')
    expect(transcribeSpy).toHaveBeenCalledWith(7, file)

    resolveTranscribe({ text: 'da file audio' })

    await waitFor(() => {
      expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Prefisso da file audio')
    })
  })

  it('mostra errore 503 stt_unavailable dal server e conserva il testo preesistente', async () => {
    vi.spyOn(recallApi, 'transcribe').mockRejectedValue(
      new ApiError(503, 'stt_unavailable', 'Il motore di trascrizione di RT non è pronto. Scaricalo da Impostazioni → Componenti.'),
    )

    renderComposer({ initialValue: 'Risposta salvata' })
    const file = new File([new Uint8Array([1, 2])], 'a.webm', { type: 'audio/webm' })
    fireEvent.change(screen.getByTestId('answer-composer-file-input'), { target: { files: [file] } })

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Il motore di trascrizione di RT non è pronto.')
    expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Risposta salvata')
  })

  it('mostra errore 413 per file troppo grande e conserva il testo', async () => {
    vi.spyOn(recallApi, 'transcribe').mockRejectedValue(
      new ApiError(413, 'payload_too_large', 'File audio troppo grande.'),
    )

    renderComposer({ initialValue: 'Bozza' })
    const file = new File([new Uint8Array([1, 2])], 'big.wav', { type: 'audio/wav' })
    fireEvent.change(screen.getByTestId('answer-composer-file-input'), { target: { files: [file] } })

    expect(await screen.findByRole('alert')).toHaveTextContent('File audio troppo grande (max 50 MB).')
    expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Bozza')
  })

  it('mostra errore per trascrizione vuota', async () => {
    vi.spyOn(recallApi, 'transcribe').mockResolvedValue({ text: '   ' })

    renderComposer({ initialValue: 'Gia presente' })
    const file = new File([new Uint8Array([1, 2])], 'silenzio.webm', { type: 'audio/webm' })
    fireEvent.change(screen.getByTestId('answer-composer-file-input'), { target: { files: [file] } })

    expect(await screen.findByRole('alert')).toHaveTextContent('Non ho sentito niente. Riprova.')
    expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Gia presente')
  })

  it('mostra errore quando il microfono è negato', async () => {
    const denied = new Error('Permission denied')
    denied.name = 'NotAllowedError'
    getUserMediaMock.mockRejectedValue(denied)

    renderComposer({ initialValue: 'Non perdere questo' })
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi a voce' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Il browser non ha il permesso di usare il microfono.')
    expect(screen.getByLabelText('Risposta scritta')).toHaveValue('Non perdere questo')
  })

  it('registrazione troppo breve mostra errore senza chiamare API', async () => {
    const transcribeSpy = vi.spyOn(recallApi, 'transcribe')
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    renderComposer()
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi a voce' }))
    await waitFor(() => expect(screen.getByTestId('recording-wave')).toBeInTheDocument())

    now = 1200 // < 500 ms
    fireEvent.click(screen.getByRole('button', { name: /^Ferma e trascrivi/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Registrazione troppo breve.')
    expect(transcribeSpy).not.toHaveBeenCalled()
  })

  it('cambio resetKey ignora la risposta tardiva della trascrizione precedente', async () => {
    let resolveTranscribe!: (v: { text: string }) => void
    vi.spyOn(recallApi, 'transcribe').mockReturnValue(
      new Promise((resolve) => {
        resolveTranscribe = resolve
      }),
    )

    const { rerenderWith } = renderComposer({ initialValue: '', resetKey: 'q1:main:0' })
    const file = new File([new Uint8Array([1, 2])], 'q1.webm', { type: 'audio/webm' })
    fireEvent.change(screen.getByTestId('answer-composer-file-input'), { target: { files: [file] } })

    expect(await screen.findByRole('button', { name: 'Trascrizione…' })).toBeInTheDocument()

    rerenderWith({ initialValue: '', resetKey: 'q2:main:0' })
    resolveTranscribe({ text: 'Risposta vecchia q1' })

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Trascrizione…' })).not.toBeInTheDocument()
    })
    expect(screen.getByLabelText('Risposta scritta')).toHaveValue('')
  })

  it('inserisce il trascritto dove è stato spostato il cursore', async () => {
    vi.spyOn(recallApi, 'transcribe').mockResolvedValue({ text: 'in mezzo' })
    renderComposer({ initialValue: 'Inizio fine.' })
    const area = screen.getByLabelText('Risposta scritta') as HTMLTextAreaElement
    area.focus()
    area.setSelectionRange(7, 7)
    fireEvent.select(area)
    const file = new File([new Uint8Array([1])], 'a.mp3', { type: 'audio/mpeg' })
    fireEvent.change(screen.getByTestId('answer-composer-file-input'), { target: { files: [file] } })
    await waitFor(() => expect(area).toHaveValue('Inizio in mezzo fine.'))
  })

  it('registra di nuovo dopo una trascrizione e accoda; si può poi scrivere', async () => {
    const spy = vi.spyOn(recallApi, 'transcribe')
      .mockResolvedValueOnce({ text: 'uno' })
      .mockResolvedValueOnce({ text: 'due' })
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    renderComposer()
    const area = screen.getByLabelText('Risposta scritta')
    for (const expected of ['uno', 'uno due']) {
      fireEvent.click(await screen.findByRole('button', { name: 'Rispondi a voce' }))
      await waitFor(() => expect(screen.getByTestId('recording-wave')).toBeInTheDocument())
      now += 2000
      fireEvent.click(screen.getByRole('button', { name: /^Ferma e trascrivi/ }))
      await waitFor(() => expect(area).toHaveValue(expected))
    }
    expect(spy).toHaveBeenCalledTimes(2)
    fireEvent.change(area, { target: { value: 'uno due tre' } })
    expect(area).toHaveValue('uno due tre')
    expect(screen.getByRole('button', { name: 'Rispondi' })).not.toBeDisabled()
  })

  it('registrazione e caricamento insieme: due trascrizioni, entrambe nel testo', async () => {
    const resolvers: ((v: { text: string }) => void)[] = []
    const spy = vi.spyOn(recallApi, 'transcribe').mockImplementation(
      () => new Promise((resolve) => resolvers.push(resolve)),
    )
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    renderComposer()
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi a voce' }))
    await waitFor(() => expect(screen.getByTestId('recording-wave')).toBeInTheDocument())
    const file = new File([new Uint8Array([1])], 'a.mp3', { type: 'audio/mpeg' })
    fireEvent.change(screen.getByTestId('answer-composer-file-input'), { target: { files: [file] } })
    now += 2000
    fireEvent.click(screen.getByRole('button', { name: /^Ferma e trascrivi/ }))
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2))
    expect(screen.getAllByRole('button', { name: 'Trascrizione…' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Rispondi' })).toBeDisabled()
    resolvers[0]({ text: 'dal file' })
    resolvers[1]({ text: 'dal microfono' })
    const area = screen.getByLabelText('Risposta scritta')
    await waitFor(() => expect(area).toHaveValue('dal file dal microfono'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Trascrizione…' })).not.toBeInTheDocument())
  })
})
