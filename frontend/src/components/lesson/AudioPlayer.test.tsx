import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { api } from '@/api/client'
import { PREFERENCES_KEY } from '@/lib/preferences'
import { vi } from 'vitest'

import { AudioPlayer } from './AudioPlayer'
import { AudioProvider } from './audio'

const play = vi.fn(() => Promise.resolve())
const pause = vi.fn()

beforeEach(() => {
  localStorage.clear()
  play.mockClear()
  pause.mockClear()
  vi.spyOn(api, 'GET').mockImplementation(() => Promise.resolve({ data: { 'audio.rate': JSON.parse(localStorage.getItem('rt-pref:audio.rate') ?? '1') }, response: new Response(null, { status: 200 }) }) as never)
  vi.spyOn(api, 'PUT').mockResolvedValue({ response: new Response(null, { status: 204 }) } as never)
})

afterEach(() => vi.restoreAllMocks())

function renderPlayer() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const cached = localStorage.getItem('rt-pref:audio.rate')
  client.setQueryData(PREFERENCES_KEY, { 'audio.rate': cached ? JSON.parse(cached) : 1 })
  render(
    <QueryClientProvider client={client}><AudioProvider>
      <AudioPlayer lessonId={4} sections={[{ unit_id: '1.1', start_seconds: 0 }, { unit_id: '1.2', start_seconds: 60 }, { unit_id: '1.3', start_seconds: 120 }]} />
    </AudioProvider></QueryClientProvider>,
  )
  const audio = screen.getByTestId('audio-player').querySelector('audio') as HTMLAudioElement
  Object.defineProperty(audio, 'readyState', { configurable: true, value: HTMLMediaElement.HAVE_METADATA })
  Object.defineProperty(audio, 'duration', { configurable: true, value: 300 })
  Object.defineProperty(audio, 'paused', { configurable: true, get: () => !play.mock.calls.length })
  audio.play = play
  audio.pause = pause
  return audio
}

describe('AudioPlayer', () => {
  it("carica l'audio della lezione e riprende la velocità salvata", () => {
    localStorage.setItem('rt-pref:audio.rate', '1.25')
    const audio = renderPlayer()
    expect(audio).toHaveAttribute('src', '/api/v1/lessons/4/audio')
    expect(screen.getByRole('button', { name: 'Velocità di riproduzione: 1,25×' })).toBeInTheDocument()
    expect(audio.playbackRate).toBe(1.25)
  })

  it('il pulsante velocità gira fra i valori fissi, applica e salva la scelta su RT', async () => {
    const audio = renderPlayer()
    const speed = screen.getByTestId('speed-button')
    expect(speed).toHaveTextContent('1×')
    for (const [label, rate] of [['1,25×', 1.25], ['1,5×', 1.5], ['1,75×', 1.75], ['2×', 2], ['1×', 1]] as const) {
      fireEvent.click(speed)
      await waitFor(() => expect(speed).toHaveTextContent(label))
      expect(audio.playbackRate).toBe(rate)
      expect(localStorage.getItem('rt-pref:audio.rate')).toBe(String(rate))
      await waitFor(() => expect(api.PUT).toHaveBeenLastCalledWith('/api/v1/preferences/{name}', { params: { path: { name: 'audio.rate' } }, body: rate }))
    }
  })

  it('la barra della posizione sposta l\'audio; le frecce di 5 secondi', () => {
    const audio = renderPlayer()
    fireEvent.loadedMetadata(audio)
    const seek = screen.getByRole('slider', { name: "Posizione nell'audio" })
    fireEvent.change(seek, { target: { value: '60' } })
    expect(audio.currentTime).toBe(60)
    expect(screen.getByTestId('audio-current')).toHaveTextContent('1:00')
    fireEvent.keyDown(seek, { key: 'ArrowRight' })
    expect(audio.currentTime).toBe(65)
    expect(play).not.toHaveBeenCalled()
  })

  it('con il mouse sul riquadro le frecce saltano di 5 secondi, fuori no', () => {
    const audio = renderPlayer()
    fireEvent.loadedMetadata(audio)
    audio.currentTime = 30
    const player = screen.getByTestId('audio-player')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(audio.currentTime).toBe(30)
    fireEvent.mouseEnter(player)
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(audio.currentTime).toBe(35)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(audio.currentTime).toBe(25)
    fireEvent.mouseLeave(player)
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(audio.currentTime).toBe(25)
  })

  // Regressione: il player leggeva l'elemento audio durante il render, quando al primo render è
  // ancora null, e finché qualcosa non lo ridisegnava Riproduci non faceva nulla.
  it('Riproduci avvia l\'audio appena montato il player', () => {
    renderPlayer()
    fireEvent.click(screen.getByRole('button', { name: 'Riproduci' }))
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('ricarica una sola volta e poi mostra l’errore', () => {
    const audio = renderPlayer()
    audio.currentTime = 37
    fireEvent.error(audio)
    const retrySource = audio.getAttribute('src')
    expect(retrySource).toMatch(/audio\?r=\d+$/)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    audio.currentTime = 0
    fireEvent.loadedMetadata(audio)
    expect(audio.currentTime).toBe(37)
    fireEvent.error(audio)
    expect(audio).toHaveAttribute('src', retrySource)
    expect(screen.getByText('Il browser non riesce a riprodurre questo audio.')).toBeInTheDocument()
  })

  it('sul computer le frecce saltano di 5 secondi in tutta la pagina, non mentre si scrive', () => {
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: query === '(hover: hover)', media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
    try {
      const audio = renderPlayer()
      fireEvent.loadedMetadata(audio)
      audio.currentTime = 30
      fireEvent.keyDown(document.body, { key: 'ArrowRight' })
      expect(audio.currentTime).toBe(35)
      const input = document.createElement('input')
      document.body.appendChild(input)
      fireEvent.keyDown(input, { key: 'ArrowLeft' })
      expect(audio.currentTime).toBe(35)
      input.remove()
    } finally {
      window.matchMedia = original
    }
  })

  describe('ancoraggio e spostamento (4.3.8b4 voce 6)', () => {
    it('trascinamento con rilascio vicino a un lato → ancorato a quel lato', () => {
      renderPlayer()
      const player = screen.getByTestId('audio-player')
      expect(player).toHaveAttribute('data-position', 'bottom')

      // Inizia drag su player
      fireEvent.pointerDown(player, { clientX: 600, clientY: 760 })
      expect(player).toHaveAttribute('data-dragging', 'true')
      expect(screen.getByTestId('audio-dock-bottom')).toBeInTheDocument()
      expect(screen.getByTestId('audio-dock-left')).toBeInTheDocument()
      expect(screen.getByTestId('audio-dock-right')).toBeInTheDocument()

      // Sposta verso sinistra (vicino a dock left a x=40, y=400)
      fireEvent.pointerMove(player, { clientX: 50, clientY: 400 })
      expect(screen.getByTestId('audio-dock-left')).toHaveAttribute('data-active', 'true')

      // Rilascia
      fireEvent.pointerUp(player, { clientX: 50, clientY: 400 })
      expect(player).not.toHaveAttribute('data-dragging')
      expect(player).toHaveAttribute('data-position', 'left')
      expect(screen.queryByTestId('audio-dock-left')).not.toBeInTheDocument()

      // Nel layout laterale ci sono i bottoni ±5s
      expect(screen.getByRole('button', { name: 'Indietro di 5 secondi' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Avanti di 5 secondi' })).toBeInTheDocument()
    })

    it('trascinare la barra del tempo non sposta il player', () => {
      renderPlayer()
      const player = screen.getByTestId('audio-player')
      const seek = screen.getByRole('slider', { name: "Posizione nell'audio" })

      // Pointer down sulla barra del tempo
      fireEvent.pointerDown(seek, { clientX: 600, clientY: 760 })
      expect(player).not.toHaveAttribute('data-dragging')
      expect(screen.queryByTestId('audio-dock-bottom')).not.toBeInTheDocument()

      fireEvent.pointerMove(seek, { clientX: 50, clientY: 400 })
      fireEvent.pointerUp(seek, { clientX: 50, clientY: 400 })
      expect(player).toHaveAttribute('data-position', 'bottom')
    })

    it('posizione ricordata per dispositivo', () => {
      localStorage.setItem('rt-device:audio-pos', 'right')
      renderPlayer()
      const player = screen.getByTestId('audio-player')
      expect(player).toHaveAttribute('data-position', 'right')
      expect(screen.getByRole('button', { name: 'Indietro di 5 secondi' })).toBeInTheDocument()
    })

    it('su schermo stretto solo «in basso»', () => {
      localStorage.setItem('rt-device:audio-pos', 'left')
      const originalInnerWidth = window.innerWidth
      window.innerWidth = 500
      try {
        renderPlayer()
        const player = screen.getByTestId('audio-player')
        // Anche con preferenza 'left', su schermo stretto resta 'bottom'
        expect(player).toHaveAttribute('data-position', 'bottom')

        // Provando a trascinare
        fireEvent.pointerDown(player, { clientX: 250, clientY: 760 })
        expect(screen.getByTestId('audio-dock-bottom')).toBeInTheDocument()
        expect(screen.queryByTestId('audio-dock-left')).not.toBeInTheDocument()

        fireEvent.pointerMove(player, { clientX: 20, clientY: 400 })
        fireEvent.pointerUp(player, { clientX: 20, clientY: 400 })
        expect(player).toHaveAttribute('data-position', 'bottom')
      } finally {
        window.innerWidth = originalInnerWidth
      }
    })

    it('ridimensionare sotto 900 px e poi tornare sopra 900 px non chiude il player', () => {
      localStorage.setItem('rt-device:audio-pos', 'left')
      const originalInnerWidth = window.innerWidth
      window.innerWidth = 1200
      try {
        renderPlayer()
        const player = screen.getByTestId('audio-player')
        expect(player).toHaveAttribute('data-position', 'left')

        window.innerWidth = 800
        fireEvent(window, new Event('resize'))
        expect(screen.getByTestId('audio-player')).toBe(player)
        expect(player).toHaveAttribute('data-position', 'bottom')

        window.innerWidth = 1200
        fireEvent(window, new Event('resize'))
        expect(screen.getByTestId('audio-player')).toBe(player)
        expect(player).toHaveAttribute('data-position', 'left')
      } finally {
        window.innerWidth = originalInnerWidth
      }
    })
  })
})
