import { useCallback, useEffect, useRef, useState } from 'react'

import { api, errorMessage, unwrap, type Schemas } from '@/api/client'
import type { PdfImages, PdfOptions } from '@/lib/pdfOptions'

export type PdfPreview = Schemas['PdfPreview']

const SETTLE_MS = 150

/** Indirizzo di una pagina dell'anteprima, larga `width` pixel. */
export function previewPageUrl(lessonId: number, previewId: string, page: number, width: number): string {
  return `/api/v1/lessons/${lessonId}/pdf-preview/${previewId}/${page}.png?width=${width}`
}

const PNG_WIDTHS = [800, 1200, 1600, 2400]
/** Pixel da chiedere per un foglio largo `width` sullo schermo. */
export const pagePixels = (width: number) =>
  PNG_WIDTHS.find((w) => w >= width * (window.devicePixelRatio || 1)) ?? PNG_WIDTHS[PNG_WIDTHS.length - 1]

/** Carica le pagine in vista prima di mostrarle: fogli e riquadri delle immagini cambiano insieme. */
export async function preloadPages(lessonId: number, preview: PdfPreview, pages: readonly number[], width: number): Promise<void> {
  await Promise.all(pages.filter((page) => page <= preview.pages.length).map((page) => {
    const image = new Image()
    image.src = previewPageUrl(lessonId, preview.id, page, pagePixels(width))
    return image.decode().catch(() => undefined)
  }))
}

/** `crypto.randomUUID` manca dagli altri dispositivi, che aprono RT in http. */
const newSession = () => Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('')

/**
 * Il PDF della lezione reimpaginato a ogni scelta. Una richiesta per volta: mentre una è in corso
 * conta solo l'ultima scelta. `extra` rifà l'anteprima quando cambia (es. il QR).
 */
export function usePdfPreview(lessonId: number, options: PdfOptions, images: PdfImages, extra: unknown) {
  const [preview, setPreview] = useState<PdfPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const wanted = useRef({ options, images })
  const running = useRef(false)
  const dirty = useRef(false)
  const alive = useRef(true)
  const session = useRef('')

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const run = useCallback(async () => {
    if (running.current) {
      dirty.current = true
      return
    }
    running.current = true
    setBusy(true)
    session.current ||= newSession()
    do {
      dirty.current = false
      try {
        const next = await unwrap(api.POST('/api/v1/lessons/{lesson_id}/pdf-preview', {
          params: { path: { lesson_id: lessonId } }, body: { session: session.current, ...wanted.current },
        }))
        if (!alive.current) return
        setPreview(next)
        setError(null)
      } catch (cause) {
        if (!alive.current) return
        setError(errorMessage(cause))
      }
    } while (dirty.current)
    running.current = false
    setBusy(false)
  }, [lessonId])

  const choices = JSON.stringify([options, images, extra])
  useEffect(() => {
    wanted.current = { options, images }
    const timer = setTimeout(() => void run(), SETTLE_MS)
    return () => clearTimeout(timer)
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [choices, run])

  return { preview, error, busy, refresh: useCallback(() => void run(), [run]) }
}
