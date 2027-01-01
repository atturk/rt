import { LoaderCircle, Mic, Square, Upload, X } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

import { ApiError } from '@/api/client'
import { useTranscribeRecallAudio } from '@/api/recall'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { recordingFormat } from '@/lib/recording'
import { cn } from '@/lib/utils'

const ACCEPT_AUDIO = 'audio/*,.m4a,.mp3,.wav,.ogg,.oga,.opus,.webm,.aac,.flac'
const MAX_RECORDING_MS = 10 * 60 * 1000
const MIN_RECORDING_MS = 500
const WAVE_SAMPLE_MS = 50
const BAR_WIDTH = 2
const BAR_GAP = 2
const BAR_PITCH = BAR_WIDTH + BAR_GAP

function formatElapsed(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

function mapTranscribeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'empty_file') return 'File audio vuoto.'
    if (err.status === 413) return 'File audio troppo grande (max 50 MB).'
    if (err.status === 422 || err.status === 415) return 'Formato audio non supportato.'
    if (err.status === 503 && err.code === 'stt_unavailable' && err.message) return err.message
  }
  return 'Trascrizione non riuscita. Riprova o scrivi la risposta.'
}

function RecordingWave({ stream }: { stream: MediaStream | null }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [elapsedSec, setElapsedSec] = useState(0)

  useEffect(() => {
    const start = Date.now()
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    if (!container || !canvas || !stream) return

    const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    let width = Math.max(container.clientWidth, 1)
    let height = Math.max(container.clientHeight, 1)
    let bars: number[] = []

    const resize = () => {
      const rect = container.getBoundingClientRect()
      width = Math.max(Math.floor(rect.width), 1)
      height = Math.max(Math.floor(rect.height), 1)
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      const maxBars = Math.max(1, Math.floor(width / BAR_PITCH))
      if (reducedMotion) {
        if (bars.length !== maxBars) bars = new Array(maxBars).fill(0)
      } else if (bars.length > maxBars) {
        bars = bars.slice(bars.length - maxBars)
      }
      draw()
    }

    const draw = () => {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const dpr = window.devicePixelRatio || 1
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)
      const color = getComputedStyle(canvas).color || 'currentColor'
      ctx.fillStyle = color
      const maxBars = Math.max(1, Math.floor(width / BAR_PITCH))
      const maxBarHeight = Math.max(2, height - 8)
      const count = bars.length
      const startX = reducedMotion
        ? Math.max(0, Math.floor((width - maxBars * BAR_PITCH + BAR_GAP) / 2))
        : Math.max(0, width - count * BAR_PITCH + BAR_GAP)
      for (let i = 0; i < count; i++) {
        const level = Math.max(0, Math.min(1, bars[i]))
        const barH = Math.max(2, level * maxBarHeight)
        const x = startX + i * BAR_PITCH
        const y = (height - barH) / 2
        ctx.fillRect(x, y, BAR_WIDTH, barH)
      }
    }

    resize()

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(resize)
      observer.observe(container)
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    let audioCtx: AudioContext | null = null
    let source: MediaStreamAudioSourceNode | null = null
    let analyser: AnalyserNode | null = null
    let samples: Uint8Array<ArrayBuffer> | null = null

    if (AudioCtx) {
      try {
        audioCtx = new AudioCtx()
        source = audioCtx.createMediaStreamSource(stream)
        analyser = audioCtx.createAnalyser()
        analyser.fftSize = 256
        source.connect(analyser)
        samples = new Uint8Array(new ArrayBuffer(analyser.fftSize))
        if (audioCtx.state === 'suspended') {
          void audioCtx.resume().catch(() => {})
        }
      } catch {
        // Fallback: canvas resta a barre minime se Web Audio non parte
      }
    }

    const interval = window.setInterval(() => {
      let level = 0
      if (analyser && samples) {
        analyser.getByteTimeDomainData(samples)
        let sum = 0
        for (let i = 0; i < samples.length; i++) {
          const v = (samples[i] - 128) / 128
          sum += v * v
        }
        const rms = Math.sqrt(sum / samples.length)
        level = Math.min(1, rms * 3.5)
      }
      const maxBars = Math.max(1, Math.floor(width / BAR_PITCH))
      if (reducedMotion) {
        bars = Array.from({ length: maxBars }, (_, i) => {
          const weight = 0.55 + 0.45 * Math.sin((i / Math.max(1, maxBars - 1)) * Math.PI)
          return level * weight
        })
      } else {
        bars.push(level)
        if (bars.length > maxBars) {
          bars.splice(0, bars.length - maxBars)
        }
      }
      draw()
    }, WAVE_SAMPLE_MS)

    return () => {
      window.clearInterval(interval)
      observer?.disconnect()
      try {
        source?.disconnect()
        analyser?.disconnect()
      } catch {
        // ignore disconnect errors
      }
      if (audioCtx) {
        void audioCtx.close().catch(() => {})
      }
    }
  }, [stream])

  return (
    <div
      className="flex h-(--control-size) min-w-0 flex-1 items-center gap-2.5 rounded-md bg-muted/40 px-2.5 text-foreground"
      data-testid="recording-wave"
      role="status"
      aria-label="Registrazione in corso"
    >
      <div ref={containerRef} className="relative h-full min-w-0 flex-1">
        <canvas ref={canvasRef} className="block h-full w-full" aria-hidden />
      </div>
      <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
        {formatElapsed(elapsedSec)}
      </span>
    </div>
  )
}

export interface AnswerComposerProps {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  /** Senza, il pulsante «Non lo so» non c'è. */
  onDontKnow?: () => void
  busy: boolean
  placeholder: string
  ariaLabel: string
  rows?: number
  submitShortcut?: string
  lessonId: number
  resetKey: string | number
  extraLeft?: ReactNode
  textareaTestId?: string
  textareaClassName?: string
  submitTestId?: string
  submitSize?: 'default' | 'sm'
  submitLabel?: string
  /** Comincia subito a registrare (chi ha scelto il microfono prima di aprire il campo). */
  autoRecord?: boolean
  /** Accanto al pulsante di invio, per esempio «Annulla». */
  extraRight?: ReactNode
  /** Chiamata quando una trascrizione (microfono o file) entra nel campo. */
  onTranscribed?: () => void
  /** Registrazione o trascrizione in corso. */
  onRecording?: (active: boolean) => void
}

export function AnswerComposer({
  value,
  onChange,
  onSubmit,
  onDontKnow,
  busy,
  placeholder,
  ariaLabel,
  rows = 4,
  submitShortcut,
  lessonId,
  resetKey,
  extraLeft,
  textareaTestId,
  textareaClassName,
  submitTestId,
  submitSize = 'default',
  submitLabel = 'Rispondi',
  autoRecord = false,
  extraRight,
  onTranscribed,
  onRecording,
}: AnswerComposerProps) {
  const transcribeMutation = useTranscribeRecallAudio(lessonId)
  const [recording, setRecording] = useState(false)
  const [stream, setStream] = useState<MediaStream | null>(null)
  // Microfono e file possono trascrivere insieme: ognuno ha il suo stato (il server li mette in coda).
  const [micTranscribing, setMicTranscribing] = useState(false)
  const [uploadTranscribing, setUploadTranscribing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = recording || micTranscribing || uploadTranscribing
  useEffect(() => {
    if (!active) return
    onRecording?.(true)
    return () => onRecording?.(false)
  }, [active, onRecording])

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const maxTimerRef = useRef<number | null>(null)
  const startTimeRef = useRef<number>(0)
  const cancelledRef = useRef(false)
  const failedRef = useRef(false)
  // Cresce a ogni cambio di domanda/giro e all'uscita: le trascrizioni partite prima vengono ignorate.
  const generationRef = useRef(0)
  const valueRef = useRef(value)
  // Ultima posizione del cursore scelta dall'utente nel campo, valida solo per quel testo.
  const caretRef = useRef<{ pos: number; value: string } | null>(null)
  const onChangeRef = useRef(onChange)
  const onTranscribedRef = useRef(onTranscribed)
  const prevResetKeyRef = useRef(resetKey)
  const transcribeMutateRef = useRef(transcribeMutation.mutateAsync)

  useEffect(() => {
    valueRef.current = value
  }, [value])
  useEffect(() => {
    onChangeRef.current = onChange
    onTranscribedRef.current = onTranscribed
  }, [onChange, onTranscribed])
  useEffect(() => {
    transcribeMutateRef.current = transcribeMutation.mutateAsync
  }, [transcribeMutation.mutateAsync])

  const supported =
    typeof window !== 'undefined' &&
    'MediaRecorder' in window &&
    Boolean(navigator.mediaDevices?.getUserMedia)

  const clearMaxTimer = useCallback(() => {
    if (maxTimerRef.current !== null) {
      window.clearTimeout(maxTimerRef.current)
      maxTimerRef.current = null
    }
  }, [])

  const stopTracks = useCallback((s: MediaStream | null) => {
    if (!s) return
    s.getTracks().forEach((t) => t.stop())
  }, [])

  const cancelActive = useCallback(() => {
    generationRef.current += 1
    cancelledRef.current = true
    clearMaxTimer()
    const rec = recorderRef.current
    recorderRef.current = null
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop()
      } catch {
        // ignore stop errors on teardown
      }
    }
    stopTracks(streamRef.current)
    streamRef.current = null
  }, [clearMaxTimer, stopTracks])

  useEffect(() => {
    return () => {
      cancelActive()
    }
  }, [cancelActive])

  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) return
    prevResetKeyRef.current = resetKey
    cancelActive()
    setRecording(false)
    setStream(null)
    setMicTranscribing(false)
    setUploadTranscribing(false)
    setError(null)
  }, [resetKey, cancelActive])

  /** Inserisce il trascritto dov'è il cursore nel campo (in fondo se non è stato spostato). */
  const insertTranscript = useCallback((transcribed: string) => {
    const current = valueRef.current
    const saved = caretRef.current
    const pos = saved && saved.value === current ? Math.min(saved.pos, current.length) : current.length
    const before = current.slice(0, pos)
    const after = current.slice(pos)
    const lead = before && !/\s$/.test(before) ? ' ' : ''
    const trail = after && !/^\s/.test(after) ? ' ' : ''
    const next = `${before}${lead}${transcribed}${trail}${after}`
    const caretAfter = before.length + lead.length + transcribed.length
    valueRef.current = next
    caretRef.current = { pos: caretAfter, value: next }
    onChangeRef.current(next)
    onTranscribedRef.current?.()
    requestAnimationFrame(() => {
      const node = textareaRef.current
      if (node) {
        node.focus()
        node.setSelectionRange(caretAfter, caretAfter)
      }
    })
  }, [])

  const runTranscribe = useCallback(async (file: File, source: 'mic' | 'upload') => {
    const generation = generationRef.current
    const setPending = source === 'mic' ? setMicTranscribing : setUploadTranscribing
    setError(null)
    setPending(true)
    try {
      const res = await transcribeMutateRef.current(file)
      if (generation !== generationRef.current) return
      const transcribed = (res.text ?? '').trim()
      if (!transcribed) {
        setError('Non ho sentito niente. Riprova.')
        return
      }
      insertTranscript(transcribed)
      if (source === 'mic' && submitAfterRef.current) setSubmitAfter(true)
    } catch (err) {
      if (generation !== generationRef.current) return
      setError(mapTranscribeError(err))
    } finally {
      if (source === 'mic') submitAfterRef.current = false
      if (generation === generationRef.current) setPending(false)
    }
  }, [insertTranscript])

  // ⌘Invio mentre registri: ferma, trascrive e invia. Il quadratino ferma e lascia il testo nel campo.
  const submitAfterRef = useRef(false)
  const [submitAfter, setSubmitAfter] = useState(false)
  useEffect(() => {
    if (!submitAfter) return
    setSubmitAfter(false)
    if (value.trim()) onSubmit()
  }, [submitAfter, value, onSubmit])

  const stopRecording = useCallback(() => {
    clearMaxTimer()
    const rec = recorderRef.current
    recorderRef.current = null
    if (rec && rec.state !== 'inactive') {
      rec.stop()
    } else {
      stopTracks(streamRef.current)
      streamRef.current = null
      setStream(null)
    }
    setRecording(false)
  }, [clearMaxTimer, stopTracks])

  const startRecording = async () => {
    setError(null)
    submitAfterRef.current = false
    cancelledRef.current = false
    failedRef.current = false
    let localStream: MediaStream | null = null
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (cancelledRef.current) {
        stopTracks(localStream)
        return
      }
      const format = recordingFormat((t) => MediaRecorder.isTypeSupported(t))
      const rec = new MediaRecorder(localStream, format.mimeType ? { mimeType: format.mimeType } : undefined)
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data)
      }
      rec.onerror = () => {
        failedRef.current = true
        clearMaxTimer()
        recorderRef.current = null
        setRecording(false)
        setStream(null)
        stopTracks(localStream)
        streamRef.current = null
        if (rec.state !== 'inactive') {
          try {
            rec.stop()
          } catch {
            // ignore
          }
        }
        setError('Registrazione interrotta.')
      }
      rec.onstop = () => {
        clearMaxTimer()
        stopTracks(localStream)
        if (streamRef.current === localStream) {
          streamRef.current = null
        }
        setStream(null)
        setRecording(false)
        if (cancelledRef.current || failedRef.current) return
        const duration = Date.now() - startTimeRef.current
        const type = rec.mimeType || format.mimeType || 'audio/webm'
        const file = new File(chunks, `risposta.${format.extension}`, { type })
        if (file.size === 0 || duration < MIN_RECORDING_MS) {
          setError('Registrazione troppo breve.')
          return
        }
        void runTranscribe(file, 'mic')
      }
      streamRef.current = localStream
      recorderRef.current = rec
      startTimeRef.current = Date.now()
      rec.start()
      setStream(localStream)
      setRecording(true)
      maxTimerRef.current = window.setTimeout(() => {
        stopRecording()
      }, MAX_RECORDING_MS)
    } catch (err) {
      stopTracks(localStream)
      const denied =
        err instanceof Error &&
        (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
      const inApp = 'pywebview' in window
      setError(
        denied
          ? inApp
            ? 'Microfono non consentito. Impostazioni › Avanzate › Controlla permessi.'
            : 'Il browser non ha il permesso di usare il microfono.'
          : 'Microfono non disponibile.',
      )
    }
  }

  const stopAndSubmit = () => {
    submitAfterRef.current = true
    stopRecording()
  }
  useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      submitAfterRef.current = true
      stopRecording()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, stopRecording])

  const autoRecorded = useRef(false)
  useEffect(() => {
    if (!autoRecord || autoRecorded.current || !supported) return
    autoRecorded.current = true
    void startRecording()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- una volta sola, all'apertura
  }, [autoRecord, supported])

  const isMicBusy = micTranscribing
  const isUploadBusy = uploadTranscribing
  const controlsDisabled = busy || recording || isMicBusy || isUploadBusy

  return (
    <div className="flex flex-col gap-2">
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onSelect={(e) => {
          const el = e.currentTarget
          if (document.activeElement === el && el.selectionStart === el.selectionEnd) {
            caretRef.current = { pos: el.selectionStart, value: el.value }
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault()
            e.stopPropagation()
            if (recording) stopAndSubmit()
            else if (value.trim() && !controlsDisabled) {
              onSubmit()
            }
          }
        }}
        placeholder={placeholder}
        rows={rows}
        aria-label={ariaLabel}
        disabled={busy}
        data-testid={textareaTestId}
        className={cn(
          'block w-full resize-y rounded-md border bg-card p-3 text-body placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring',
          textareaClassName,
        )}
      />

      <div className="flex items-center gap-2">
        <div className="flex shrink-0 items-center gap-1">
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPT_AUDIO}
            className="sr-only"
            disabled={busy || isUploadBusy}
            data-testid="answer-composer-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void runTranscribe(file, 'upload')
            }}
          />

          <IconButton
            label={
              isMicBusy
                ? 'Trascrizione…'
                : recording
                  ? 'Ferma e trascrivi · ⌘Invio trascrive e invia'
                  : 'Rispondi a voce'
            }
            icon={isMicBusy ? LoaderCircle : recording ? Square : Mic}
            side="top"
            active={recording}
            unavailable={!recording && !isMicBusy && !supported ? 'Microfono non disponibile' : undefined}
            disabled={isMicBusy || (!recording && busy)}
            className={cn(
              recording && 'text-danger dark:text-danger [&_svg]:fill-current',
              isMicBusy && '[&_svg]:animate-spin',
            )}
            onClick={() => {
              if (recording) stopRecording()
              else void startRecording()
            }}
            data-testid="answer-composer-mic"
          />

          <IconButton
            label={isUploadBusy ? 'Trascrizione…' : 'Carica un audio'}
            icon={isUploadBusy ? LoaderCircle : Upload}
            side="top"
            disabled={busy || isUploadBusy}
            className={cn(isUploadBusy && '[&_svg]:animate-spin')}
            onClick={() => fileInputRef.current?.click()}
            data-testid="answer-composer-upload"
          />

          {extraLeft}
        </div>

        <div className="flex min-w-0 flex-1 items-center">
          {recording && <RecordingWave stream={stream} />}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {extraRight}
          {onDontKnow && <Button
            variant="ghost"
            size="sm"
            disabled={controlsDisabled}
            onClick={onDontKnow}
            className="text-muted-foreground hover:text-foreground"
          >
            Non lo so
          </Button>}
          <Button
            variant="default"
            size={submitSize}
            disabled={!value.trim() || controlsDisabled}
            onClick={onSubmit}
            title={submitShortcut}
            data-testid={submitTestId}
          >
            {submitLabel}
          </Button>
        </div>
      </div>

      {error && (
        <Alert tone="danger" className="flex items-start justify-between gap-2 py-1.5 text-xs">
          <span className="min-w-0 flex-1">{error}</span>
          <IconButton
            label="Chiudi errore"
            icon={X}
            side="top"
            className="size-6 min-w-6 [&_svg]:size-3.5"
            onClick={() => setError(null)}
          />
        </Alert>
      )}
    </div>
  )
}
