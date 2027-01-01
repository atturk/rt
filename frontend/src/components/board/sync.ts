import { CSRF_COOKIE, CSRF_HEADER, readCookie } from '@/api/client'
import type { AppState, BinaryFileData, BinaryFiles, ExcalidrawElement, FileId } from './types'

export type BoardStatus = 'connecting' | 'online' | 'offline'
type Scene = { elements?: ExcalidrawElement[]; background?: string | null }

/** Quello che la sincronizzazione chiede alla lavagna aperta: nei test basta un oggetto finto. */
export type BoardHost = {
  elements: () => readonly ExcalidrawElement[]
  files: () => BinaryFiles
  background: () => string
  merge: (remote: ExcalidrawElement[], background?: string) => void
  addFiles: (files: BinaryFileData[]) => void
}

/** Si invia quando la mano si ferma un attimo, e comunque non oltre MAX_WAIT_MS mentre scrive. */
const SEND_AFTER_MS = 100
const MAX_WAIT_MS = 400
const RETRY_MS = [500, 1000, 2000, 5000]
const FILE_RETRIES = 6

export const boardUrl = (lessonId: number) => `/api/v1/lessons/${lessonId}/board`

const csrf = (): Record<string, string> => {
  const token = readCookie(CSRF_COOKIE)
  return token ? { [CSRF_HEADER]: token } : {}
}

export function dataUrlToBlob(dataURL: string): Blob {
  const [head, body] = [dataURL.slice(0, dataURL.indexOf(',')), dataURL.slice(dataURL.indexOf(',') + 1)]
  const type = /^data:([^;,]+)/.exec(head)?.[1] ?? 'application/octet-stream'
  if (!head.endsWith(';base64')) return new Blob([decodeURIComponent(body)], { type })
  const raw = atob(body)
  return new Blob([Uint8Array.from(raw, (char) => char.charCodeAt(0))], { type })
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export async function uploadBoardFile(lessonId: number, id: string, blob: Blob): Promise<void> {
  const body = new FormData()
  body.append('file', blob, id)
  const response = await fetch(`${boardUrl(lessonId)}/files/${id}`, { method: 'PUT', body, headers: csrf() })
  if (!response.ok) throw Object.assign(new Error('Immagine non salvata'), { status: response.status })
}

export async function sendBoardChanges(lessonId: number, body: Scene & { client: string }, keepalive = false): Promise<void> {
  const response = await fetch(boardUrl(lessonId), {
    method: 'POST', body: JSON.stringify(body), keepalive, headers: { 'Content-Type': 'application/json', ...csrf() },
  })
  if (!response.ok) throw Object.assign(new Error('Lavagna non salvata'), { status: response.status })
}

/** true se `a` vince su `b` con la regola di Excalidraw (e del server). */
const newer = (a: { version: number; versionNonce: number }, b?: { version: number; versionNonce: number }) =>
  !b || a.version > b.version || (a.version === b.version && a.versionNonce < b.versionNonce)

/**
 * Tiene uguali la lavagna aperta qui e quella salvata sul computer: riceve la scena intera
 * all'apertura (e a ogni ricollegamento), poi solo i cambiamenti; invia gli elementi che il
 * computer non ha ancora. Quello che non parte resta in coda e si ritenta.
 */
export class BoardSync {
  readonly client = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  private known = new Map<string, { version: number; versionNonce: number }>()
  private knownBackground: string | null = null
  private uploaded = new Set<string>()
  private loading = new Map<string, number>()
  private source: EventSource | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private reconnect: ReturnType<typeof setTimeout> | undefined
  private waitingSince = 0
  private failures = 0
  private sending = false
  private ready = false
  private closed = false
  private lessonId: number
  private host: BoardHost
  private on: { status?: (status: BoardStatus) => void; devices?: (count: number) => void; scene?: () => void; fileError?: () => void }

  constructor(lessonId: number, host: BoardHost, on: BoardSync['on'] = {}) {
    this.lessonId = lessonId
    this.host = host
    this.on = on
  }

  start(): void {
    this.connect()
    window.addEventListener('pagehide', this.flushNow)
    document.addEventListener('visibilitychange', this.onVisibility)
    window.addEventListener('online', this.connect)
  }

  stop(): void {
    this.flushNow()
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.reconnect)
    this.source?.close()
    window.removeEventListener('pagehide', this.flushNow)
    document.removeEventListener('visibilitychange', this.onVisibility)
    window.removeEventListener('online', this.connect)
  }

  private connect = () => {
    if (this.closed) return
    clearTimeout(this.reconnect)
    this.source?.close()
    const source = new EventSource(`${boardUrl(this.lessonId)}/events?client=${this.client}`, { withCredentials: true })
    this.source = source
    source.addEventListener('scene', (event) => {
      this.failures = 0
      this.receive(JSON.parse((event as MessageEvent<string>).data) as Scene, true)
      this.on.status?.('online')
    })
    source.addEventListener('changes', (event) => this.receive(JSON.parse((event as MessageEvent<string>).data) as Scene))
    source.addEventListener('devices', (event) => this.on.devices?.((JSON.parse((event as MessageEvent<string>).data) as { count: number }).count))
    source.onerror = () => {
      this.on.status?.('offline')
      // CLOSED: il browser non riprova da solo (API ferma, 401…).
      if (source.readyState === EventSource.CLOSED && source === this.source) {
        this.reconnect = setTimeout(this.connect, RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)])
      }
    }
  }

  private onVisibility = () => {
    if (document.visibilityState === 'hidden') this.flushNow()
    // iPad sbloccato: la connessione può essere morta senza che il browser lo sappia.
    else this.connect()
  }

  private receive(scene: Scene, full = false) {
    const elements = scene.elements ?? []
    if (full) {
      this.known.clear()
      this.loading.clear()
    }
    for (const e of elements) if (newer(e, this.known.get(e.id))) this.known.set(e.id, { version: e.version, versionNonce: e.versionNonce })
    if (scene.background) this.knownBackground = scene.background
    const first = full && !this.ready
    this.ready = true
    this.host.merge(elements, scene.background ?? undefined)
    if (first) this.on.scene?.()
    this.loadFiles(elements)
    if (full) this.changed()
  }

  /** Da chiamare a ogni modifica della lavagna. */
  changed(): void {
    if (this.closed || !this.ready) return
    this.loadFiles(this.host.elements())
    if (this.sending || !this.pending().length && !this.backgroundChanged()) return
    const now = Date.now()
    this.waitingSince ||= now
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.send(), Math.max(0, Math.min(SEND_AFTER_MS, this.waitingSince + MAX_WAIT_MS - now)))
  }

  private backgroundChanged() {
    const current = this.host.background()
    return current !== (this.knownBackground ?? '#ffffff')
  }

  private pending(): ExcalidrawElement[] {
    const files = this.host.files()
    return this.host.elements().filter((e) => newer(e, this.known.get(e.id))
      // Un'immagine parte solo quando il suo file c'è: gli altri dispositivi non vedono mai un riquadro vuoto.
      && (e.type !== 'image' || e.isDeleted || Boolean(e.fileId && (this.uploaded.has(e.fileId) || files[e.fileId]))))
  }

  private async send(): Promise<void> {
    if (this.sending || this.closed) return
    this.sending = true
    this.waitingSince = 0
    try {
      const elements = this.pending()
      const background = this.backgroundChanged() ? this.host.background() : undefined
      if (!elements.length && background === undefined) return
      const files = this.host.files()
      for (const e of elements) {
        if (e.type !== 'image' || !e.fileId || e.isDeleted || this.uploaded.has(e.fileId) || !files[e.fileId]) continue
        try {
          await uploadBoardFile(this.lessonId, e.fileId, dataUrlToBlob(files[e.fileId].dataURL))
        } catch (error) {
          const status = (error as { status?: number }).status
          if (!status || status >= 500 || status === 401) throw error
          this.on.fileError?.() // immagine rifiutata: ritentare non serve
        }
        this.uploaded.add(e.fileId)
      }
      // Copia: mentre la richiesta viaggia l'elemento può cambiare ancora.
      const sent = elements.map((e) => ({ id: e.id, version: e.version, versionNonce: e.versionNonce }))
      await sendBoardChanges(this.lessonId, { elements, background, client: this.client })
      for (const e of sent) if (newer(e, this.known.get(e.id))) this.known.set(e.id, e)
      if (background !== undefined) this.knownBackground = background
      if (this.failures) this.on.status?.('online')
      this.failures = 0
    } catch {
      this.on.status?.('offline')
      this.timer = setTimeout(() => void this.send(), RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)])
      return
    } finally {
      this.sending = false
    }
    this.changed()
  }

  /** La pagina sta per sparire: parte subito quello che manca (le richieste keepalive reggono 64 kB). */
  private flushNow = () => {
    if (this.closed || !this.ready) return
    clearTimeout(this.timer)
    const elements = this.pending().filter((e) => e.type !== 'image' || e.isDeleted || (e.fileId && this.uploaded.has(e.fileId)))
    if (!elements.length) return
    const small = JSON.stringify(elements).length < 50_000
    void sendBoardChanges(this.lessonId, { elements, client: this.client }, small).then(() => {
      for (const e of elements) this.known.set(e.id, { version: e.version, versionNonce: e.versionNonce })
    }, () => undefined)
  }

  private loadFiles(elements: readonly ExcalidrawElement[]) {
    const files = this.host.files()
    for (const e of elements) {
      if (e.type === 'image' && e.fileId && !e.isDeleted && !files[e.fileId] && !this.loading.has(e.fileId)) void this.loadFile(e.fileId)
    }
  }

  private async loadFile(id: FileId): Promise<void> {
    for (let attempt = 0; attempt < FILE_RETRIES && !this.closed; attempt++) {
      this.loading.set(id, attempt)
      try {
        const response = await fetch(`${boardUrl(this.lessonId)}/files/${id}`)
        if (response.ok) {
          const blob = await response.blob()
          const dataURL = await blobToDataUrl(blob) as BinaryFileData['dataURL']
          if (this.closed) return
          this.uploaded.add(id)
          this.host.addFiles([{ id, dataURL, mimeType: blob.type as BinaryFileData['mimeType'], created: Date.now() }])
          this.loading.delete(id)
          return
        }
      } catch {
        // rete assente: si ritenta sotto
      }
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt))
    }
  }
}

/** Vista (posizione e zoom) per lezione, solo su questo dispositivo. */
const viewKey = (lessonId: number) => `rt-device:lavagna-vista:${lessonId}`
export type BoardView = Pick<AppState, 'scrollX' | 'scrollY'> & { zoom: number; width?: number; height?: number }

export function readView(lessonId: number): BoardView | null {
  try {
    const view = JSON.parse(localStorage.getItem(viewKey(lessonId)) ?? 'null') as BoardView | null
    return view && [view.scrollX, view.scrollY, view.zoom].every(Number.isFinite) ? view : null
  } catch {
    return null
  }
}

export function saveView(lessonId: number, view: BoardView): void {
  try {
    localStorage.setItem(viewKey(lessonId), JSON.stringify(view))
  } catch {
    // Senza localStorage si riparte dal contenuto.
  }
}
