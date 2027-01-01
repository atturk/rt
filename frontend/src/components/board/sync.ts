import { CSRF_COOKIE, CSRF_HEADER, readCookie } from '@/api/client'
import { outbox } from './outbox'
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
/** Il computer si fa sentire ogni 3 s: dopo questo silenzio la connessione è persa, anche se il browser non lo dice. */
const SILENCE_MS = 8000
const SEND_TIMEOUT_MS = 10_000
const FILE_TIMEOUT_MS = 60_000
const KEEP_AFTER_MS = 300
/** Un invio senza risposta da così tanto può non arrivare: si mette da parte anche se la connessione sembra viva. */
const SLOW_MS = 1000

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
  const response = await fetch(`${boardUrl(lessonId)}/files/${id}`, { method: 'PUT', body, headers: csrf(), signal: AbortSignal.timeout(FILE_TIMEOUT_MS) })
  if (!response.ok) throw Object.assign(new Error('Immagine non salvata'), { status: response.status })
}

export async function sendBoardChanges(lessonId: number, body: Scene & { client: string }, keepalive = false): Promise<void> {
  const response = await fetch(boardUrl(lessonId), {
    method: 'POST', body: JSON.stringify(body), keepalive, signal: AbortSignal.timeout(SEND_TIMEOUT_MS), headers: { 'Content-Type': 'application/json', ...csrf() },
  })
  if (!response.ok) throw Object.assign(new Error('Lavagna non salvata'), { status: response.status })
}

/** true se `a` vince su `b` con la regola di Excalidraw (e del server). */
const newer = (a: { version: number; versionNonce: number }, b?: { version: number; versionNonce: number }) =>
  !b || a.version > b.version || (a.version === b.version && a.versionNonce < b.versionNonce)

/**
 * Tiene uguali la lavagna aperta qui e quella salvata sul computer: riceve la scena intera
 * all'apertura (e a ogni ricollegamento), poi solo i cambiamenti; invia gli elementi che il
 * computer non ha ancora. Quello che non parte si ritenta e intanto resta su questo dispositivo
 * (outbox.ts), anche se la pagina si chiude.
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
  private online = false
  private reported: boolean | null = null
  /** Un invio è fallito e il prossimo tentativo è già fissato. */
  private retrying = false
  private slow = false
  private silence: ReturnType<typeof setTimeout> | undefined
  private keeping: ReturnType<typeof setTimeout> | undefined
  /** Voci dell'outbox da togliere quando il computer ha tutto: la nostra e quelle di pagine chiuse. */
  private kept = new Set<string>()
  private closed = false
  private lessonId: number
  private host: BoardHost
  private on: { status?: (status: BoardStatus) => void; devices?: (count: number) => void; unit?: () => void; scene?: () => void; fileError?: () => void }

  constructor(lessonId: number, host: BoardHost, on: BoardSync['on'] = {}) {
    this.lessonId = lessonId
    this.host = host
    this.on = on
  }

  start(): void {
    this.connect()
    void this.restore()
    window.addEventListener('offline', this.lost)
    window.addEventListener('pagehide', this.flushNow)
    document.addEventListener('visibilitychange', this.onVisibility)
    window.addEventListener('online', this.connect)
  }

  stop(): void {
    this.flushNow()
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.reconnect)
    clearTimeout(this.silence)
    clearTimeout(this.keeping)
    this.source?.close()
    window.removeEventListener('offline', this.lost)
    window.removeEventListener('pagehide', this.flushNow)
    document.removeEventListener('visibilitychange', this.onVisibility)
    window.removeEventListener('online', this.connect)
  }

  private report(online: boolean) {
    this.online = online
    // Ogni avviso ridisegna la lavagna, che richiama changed(): solo quando cambia davvero.
    if (this.reported === online) return
    this.reported = online
    this.on.status?.(online ? 'online' : 'offline')
  }

  private heard() {
    clearTimeout(this.silence)
    this.silence = setTimeout(() => { this.lost(); this.connect() }, SILENCE_MS)
  }

  private lost = () => {
    if (this.closed) return
    this.report(false)
    this.keepSoon()
  }

  /** Anche dal pulsante «Riprova» dell'avviso. */
  connect = () => {
    if (this.closed) return
    clearTimeout(this.reconnect)
    this.source?.close()
    const source = new EventSource(`${boardUrl(this.lessonId)}/events?client=${this.client}`, { withCredentials: true })
    this.source = source
    this.heard()
    source.addEventListener('ping', () => this.heard())
    source.addEventListener('scene', (event) => {
      this.heard()
      this.failures = 0
      this.report(true)
      this.receive(JSON.parse((event as MessageEvent<string>).data) as Scene, true)
    })
    source.addEventListener('changes', (event) => { this.heard(); this.receive(JSON.parse((event as MessageEvent<string>).data) as Scene) })
    source.addEventListener('devices', (event) => this.on.devices?.((JSON.parse((event as MessageEvent<string>).data) as { count: number }).count))
    source.addEventListener('unit', () => this.on.unit?.())
    source.onerror = () => {
      if (source !== this.source) return
      this.lost()
      // CLOSED: il browser non riprova da solo (API ferma, 401…).
      if (source.readyState === EventSource.CLOSED) {
        this.reconnect = setTimeout(this.connect, RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)])
      }
    }
  }

  private onVisibility = () => {
    if (document.visibilityState === 'hidden') this.flushNow()
    // Tablet sbloccato: la connessione può essere morta senza che il browser lo sappia.
    else this.connect()
  }

  private receive(scene: Scene, full = false) {
    const elements = scene.elements ?? []
    // Sfondo cambiato qui senza connessione: vale questo, e riparte sotto.
    const keepBackground = full && this.ready && this.backgroundChanged()
    if (full) {
      this.known.clear()
      this.loading.clear()
    }
    for (const e of elements) if (newer(e, this.known.get(e.id))) this.known.set(e.id, { version: e.version, versionNonce: e.versionNonce })
    if (scene.background) this.knownBackground = scene.background
    const first = full && !this.ready
    this.ready = true
    this.host.merge(elements, keepBackground ? undefined : scene.background ?? undefined)
    if (first) this.on.scene?.()
    this.loadFiles(elements)
    if (full) {
      // Il computer è tornato: si invia subito, senza aspettare il prossimo tentativo.
      this.retrying = false
      this.changed()
      this.settle()
    }
  }

  /** Da chiamare a ogni modifica della lavagna. */
  changed(): void {
    if (this.closed || !this.ready) return
    this.loadFiles(this.host.elements())
    if (!this.online || this.slow) this.keepSoon()
    if (this.sending || this.retrying || !this.pending().length && !this.backgroundChanged()) return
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
    this.retrying = false
    this.waitingSince = 0
    const slow = setTimeout(() => { this.slow = true; this.keepSoon() }, SLOW_MS)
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
      this.slow = false
      if (this.failures) this.report(true)
      this.failures = 0
      this.settle()
    } catch {
      this.retrying = true
      this.lost()
      clearTimeout(this.timer)
      this.timer = setTimeout(() => void this.send(), RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)])
      return
    } finally {
      clearTimeout(slow)
      this.sending = false
    }
    this.changed()
  }

  /** La pagina sta per sparire: parte subito quello che manca (le richieste keepalive reggono 64 kB). */
  private flushNow = () => {
    if (this.closed || !this.ready) return
    clearTimeout(this.timer)
    void this.keep()
    const elements = this.pending().filter((e) => e.type !== 'image' || e.isDeleted || (e.fileId && this.uploaded.has(e.fileId)))
    if (!elements.length) return
    const small = JSON.stringify(elements).length < 50_000
    void sendBoardChanges(this.lessonId, { elements, client: this.client }, small).then(() => {
      for (const e of elements) this.known.set(e.id, { version: e.version, versionNonce: e.versionNonce })
      this.settle()
    }, () => undefined)
  }

  private keepSoon() {
    // Non riparte da capo: mentre si disegna le modifiche non si fermano mai.
    this.keeping ??= setTimeout(() => { this.keeping = undefined; void this.keep() }, KEEP_AFTER_MS)
  }

  /** Mette da parte su questo dispositivo quello che il computer non ha. */
  private async keep(): Promise<void> {
    const elements = this.ready ? this.pending() : []
    if (!elements.length) return
    const files = this.host.files()
    const ids = new Set(elements.flatMap((e) => e.type === 'image' && e.fileId && !this.uploaded.has(e.fileId) ? [e.fileId] : []))
    this.kept.add(this.client)
    try {
      await outbox.put(this.lessonId, this.client, { elements, files: [...ids].flatMap((id) => files[id] ?? []) })
      // Nel frattempo può essere arrivato tutto.
      this.settle()
    } catch {
      // Memoria del browser piena o assente: le modifiche restano nella pagina aperta.
    }
  }

  /** Riprende le modifiche di una pagina chiusa prima di riuscire a inviarle. */
  private async restore(): Promise<void> {
    try {
      const entries = await outbox.load(this.lessonId)
      if (this.closed) return
      for (const { client, waiting } of entries) {
        this.kept.add(client)
        this.host.addFiles(waiting.files)
        this.host.merge(waiting.elements)
      }
      if (!entries.length) return
      this.changed()
      this.settle()
    } catch {
      // Senza IndexedDB non c'è niente da riprendere.
    }
  }

  private settle() {
    if (!this.ready || !this.kept.size || this.pending().length) return
    for (const client of this.kept) void outbox.remove(this.lessonId, client).catch(() => undefined)
    this.kept.clear()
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
