import { useSyncExternalStore } from 'react'
import { api, CSRF_COOKIE, CSRF_HEADER, readCookie } from '@/api/client'
import { canShareFiles, exportIdOf, fetchExport, recentExportUrl, saveFile, shareFile } from '@/lib/fileExport'
import type { RecentExport } from '@/api/exports'

/** Toglie dal server i file di un'esportazione multipla (con il token CSRF come le altre scritture). */
async function deleteExport(jobId: string): Promise<void> {
  const csrf = readCookie(CSRF_COOKIE)
  try {
    await fetch(`/api/v1/lesson-exports/${encodeURIComponent(jobId)}`, {
      method: 'DELETE', credentials: 'same-origin', headers: csrf ? { [CSRF_HEADER]: csrf } : {},
    })
  } catch {
    // I file restano fino alla pulizia automatica delle esportazioni vecchie
  }
}

export type ExportFileInfo = {
  name: string
  size?: number
}

export type FileStatusState =
  | { kind: 'idle' }
  | {
      kind: 'busy'
      message: string
      onCancel?: () => void
    }
  | {
      kind: 'ready'
      label: string
      filename?: string
      file?: File
      files?: ExportFileInfo[]
      skippedMessage?: string
      canShare?: boolean
      isShare?: boolean
      shareTitle?: string
      onSave: () => Promise<void> | void
      onShare?: ((file: File) => Promise<void>) | (() => Promise<void>)
      onClose?: () => void
    }
  /** Popup chiuso con il file pronto: per qualche secondo si può riaprire. */
  | { kind: 'closed'; onReopen: () => void }
  | { kind: 'done'; label: string; filename: string }
  | { kind: 'error'; message: string; onReopen?: () => void }

type ReadyState = Extract<FileStatusState, { kind: 'ready' }>

type Listener = () => void
let listeners: Listener[] = []
let currentState: FileStatusState = { kind: 'idle' }
let autoCloseTimer: ReturnType<typeof setTimeout> | null = null

function emit() {
  for (const listener of listeners) listener()
}

export function getFileStatusSnapshot(): FileStatusState {
  return currentState
}

export function subscribeFileStatus(listener: Listener): () => void {
  listeners.push(listener)
  return () => {
    listeners = listeners.filter((l) => l !== listener)
  }
}

export function setFileStatus(state: FileStatusState): void {
  if (autoCloseTimer) {
    clearTimeout(autoCloseTimer)
    autoCloseTimer = null
  }
  currentState = state
  emit()
  if (state.kind === 'done' || state.kind === 'closed') {
    autoCloseTimer = setTimeout(() => {
      currentState = { kind: 'idle' }
      emit()
    }, state.kind === 'done' ? 4000 : 8000)
  }
}

/** Ultimo popup pronto non ancora usato: riaprirlo non richiede di riscaricare il file. */
let lastReady: { id: string; show: () => void } | null = null

/** Mostra il popup «Salva / Condividi». Chiuderlo non butta il file: resta «Riapri», poi il menu Esporta. */
function showReady(state: ReadyState, exportId?: string): () => void {
  const show = () => setFileStatus({ ...state, onClose: () => setFileStatus({ kind: 'closed', onReopen: show }) })
  lastReady = exportId ? { id: exportId, show } : null
  show()
  return show
}

export function clearFileStatus(): void {
  if (autoCloseTimer) {
    clearTimeout(autoCloseTimer)
    autoCloseTimer = null
  }
  currentState = { kind: 'idle' }
  emit()
}

export function useFileStatus(): FileStatusState {
  return useSyncExternalStore(subscribeFileStatus, getFileStatusSnapshot, () => ({ kind: 'idle' }))
}

/** Traccia lo stato di esportazione/preparazione di un file con la barra di stato. */
export async function trackFileExport(
  promiseOrFn: Promise<File> | ((signal: AbortSignal) => Promise<File>),
  options: {
    busyMessage: string
    doneLabel: string
    fileType?: string
    url?: string
    isShare?: boolean
    shareTitle?: string
    onShare?: (file: File) => Promise<void>
    /** Salva appena pronto, senza il popup «Salva / Condividi». */
    direct?: boolean
  },
): Promise<File | null> {
  const controller = new AbortController()
  const cancel = () => {
    controller.abort()
    const pywebview = (window as unknown as { pywebview?: { api?: { pulisci_condivisione?: () => void } } }).pywebview
    pywebview?.api?.pulisci_condivisione?.()
    clearFileStatus()
  }

  setFileStatus({
    kind: 'busy',
    message: options.busyMessage,
    onCancel: cancel,
  })

  try {
    const promise = typeof promiseOrFn === 'function' ? promiseOrFn(controller.signal) : promiseOrFn
    const file = await promise
    if (controller.signal.aborted) {
      clearFileStatus()
      return null
    }

    if (options.direct) {
      saveFile(file)
      setFileStatus({ kind: 'done', label: options.doneLabel, filename: file.name })
      return file
    }

    const canShare = Boolean(options.isShare || options.onShare || canShareFiles(options.fileType || file.type || 'application/pdf'))
    const pywebview = (window as unknown as { pywebview?: { api?: { condividi?: (path: string) => Promise<{ ok?: boolean; errore?: string }>; pulisci_condivisione?: () => void } } }).pywebview

    const exportId = exportIdOf(file)
    // Il file già pronto sul computer, se c'è: il menu del Mac lo prende da lì senza rifarlo.
    const url = exportId ? recentExportUrl(exportId) : options.url

    const onSave = () => {
      saveFile(file)
      lastReady = null
      pywebview?.api?.pulisci_condivisione?.()
      setFileStatus({ kind: 'done', label: options.doneLabel, filename: file.name })
    }

    const onShare = canShare
      ? async () => {
          try {
            if (options.onShare) {
              await options.onShare(file)
            } else if (pywebview?.api?.condividi && url) {
              const res = await pywebview.api.condividi(url)
              if (res?.errore) {
                setFileStatus({ kind: 'error', message: res.errore, onReopen: show })
                return
              }
            } else if (!(await shareFile(file, { title: options.shareTitle }))) {
              return // menu chiuso senza scegliere: il popup resta
            }
            lastReady = null
            // Niente pulizia qui: il menu di condivisione del Mac legge il file dopo; la cartella temporanea
            // si toglie alla condivisione successiva o all'uscita.
            setFileStatus({ kind: 'done', label: options.doneLabel, filename: file.name })
          } catch (err: unknown) {
            const error = err as { name?: string; message?: string }
            if (error?.name === 'AbortError') {
              return
            }
            setFileStatus({ kind: 'error', message: error?.message ?? 'Condivisione non riuscita', onReopen: show })
          }
        }
      : undefined

    const show = showReady({
      kind: 'ready',
      label: options.doneLabel,
      filename: file.name,
      file,
      canShare,
      isShare: canShare,
      shareTitle: options.shareTitle,
      onSave,
      onShare,
    }, exportId)
    return file
  } catch (error) {
    if (controller.signal.aborted || (error as { name?: string })?.name === 'AbortError') {
      clearFileStatus()
      return null
    }
    const msg = error instanceof Error ? error.message : String(error)
    setFileStatus({ kind: 'error', message: msg })
    return null
  }
}

export type ExportFormat = RecentExport['format']

const BUSY: Record<ExportFormat, string> = {
  pdf: 'Preparo i PDF…', zip: 'Preparo le lezioni…', sources: 'Preparo le fonti…', markdown: 'Preparo i Markdown…',
}

/** Esporta più lezioni come job asincrono tracciato nel popup file-status; true se i file sono pronti. */
export async function exportLessonsMultiple(params: {
  ids: number[]
  format: ExportFormat
  name?: string
  study?: boolean
  /** PDF: impostazioni predefinite; un file solo con tutte le lezioni. */
  defaults?: boolean
  merge?: boolean
}): Promise<boolean> {
  const { ids, format, name = 'Lezioni selezionate', study = false, defaults = false, merge = false } = params
  if (ids.length === 0) return false

  let jobId: string | null = null
  let cancelled = false

  const cancelJob = async () => {
    cancelled = true
    if (jobId) {
      try {
        await api.POST('/api/v1/jobs/{job_id}/cancel', { params: { path: { job_id: jobId } } })
      } catch {}
      try {
        await deleteExport(jobId)
      } catch {}
    }
    const pywebview = (window as unknown as { pywebview?: { api?: { pulisci_condivisione?: () => void } } }).pywebview
    pywebview?.api?.pulisci_condivisione?.()
    clearFileStatus()
  }

  setFileStatus({
    kind: 'busy',
    message: BUSY[format],
    onCancel: cancelJob,
  })

  try {
    const postRes = await api.POST('/api/v1/lesson-exports', {
      body: { ids, format, name, study, defaults, merge },
    })
    if (postRes.error || !postRes.data) {
      const err = postRes.error as { message?: string }
      setFileStatus({ kind: 'error', message: err?.message || 'Esportazione non riuscita' })
      return false
    }
    jobId = postRes.data.job_id

    // Attendi il completamento
    while (!cancelled) {
      await new Promise((r) => setTimeout(r, 400))
      if (cancelled) return false

      const jobRes = await api.GET('/api/v1/jobs/{job_id}', { params: { path: { job_id: jobId } } })
      if (!jobRes.data) continue

      const job = jobRes.data
      if (job.state === 'running' || job.state === 'queued') {
        const msg = (job.progress?.message as string | undefined) || BUSY[format]
        setFileStatus({ kind: 'busy', message: msg, onCancel: cancelJob })
      } else if (job.state === 'failed') {
        setFileStatus({ kind: 'error', message: job.error || 'Nessuna lezione del gruppo ha un documento finale aggiornato.' })
        return false
      } else if (job.state === 'succeeded') {
        break
      }
    }

    if (cancelled || !jobId) return false

    const currentJobId = jobId
    let files: ExportFileInfo[] = []
    try {
      const filesRes = await fetch(`/api/v1/lesson-exports/${currentJobId}/files`)
      if (filesRes.ok) {
        files = (await filesRes.json()) as ExportFileInfo[]
      }
    } catch {}

    const jobInfoRes = await api.GET('/api/v1/jobs/{job_id}', { params: { path: { job_id: currentJobId } } })
    const res = (jobInfoRes.data?.result as { files?: string[]; included?: number; skipped?: number } | undefined)
    const included = res?.included ?? files.length
    const skipped = res?.skipped ?? (ids.length - included)

    if (files.length === 0 && res?.files) {
      files = res.files.map((f) => ({ name: f }))
    }

    showGroup(currentJobId, format, files, skipped)
    return true
  } catch (err: unknown) {
    const error = err as { message?: string }
    setFileStatus({ kind: 'error', message: error?.message || 'Esportazione non riuscita' })
  }
  return false
}

type GroupBridge = {
  salva_esportazione?: (id: string) => Promise<{ ok?: boolean; annullato?: boolean; errore?: string }>
  condividi_esportazione?: (id: string) => Promise<{ ok?: boolean; errore?: string }>
}

/** Popup di un'esportazione di più lezioni già pronta sul computer: i file si scaricano premendo Salva o Condividi. */
function showGroup(jobId: string, format: ExportFormat, files: ExportFileInfo[], skipped: number): void {
  const one = files.length === 1
  const label = {
    pdf: one ? '1 PDF pronto' : `${files.length} PDF pronti`,
    zip: one ? '1 lezione pronta (.rt)' : `${files.length} lezioni pronte (.rt)`,
    sources: 'Fonti pronte',
    markdown: one ? '1 Markdown pronto' : `${files.length} Markdown pronti`,
  }[format]

  const missing = format === 'sources' ? 'senza fonti' : 'senza documento finale'
  const skippedMessage = skipped > 0
    ? (skipped === 1 ? `(1 ${missing} saltata)` : `(${skipped} ${missing} saltate)`)
    : undefined

  const bridge = (window as unknown as { pywebview?: { api?: GroupBridge } }).pywebview?.api
  const isWindowsApp = 'pywebview' in window && /Win/i.test(navigator.platform || navigator.userAgent)
  let canShare = false
  if (!isWindowsApp) {
    if (bridge?.condividi_esportazione) {
      canShare = true
    } else if (typeof navigator.canShare === 'function') {
      try {
        const dummies = files.map((f) => new File([''], f.name, { type: FILE_TYPES[format] }))
        canShare = navigator.canShare({ files: dummies })
      } catch {
        canShare = false
      }
    }
  }

  /** Scarica con «Annulla», che riporta al popup; null se annullato. */
  const download = async <T,>(run: (signal: AbortSignal) => Promise<T>): Promise<T | null> => {
    const controller = new AbortController()
    setFileStatus({
      kind: 'busy',
      message: 'Scarico dal computer…',
      onCancel: () => {
        controller.abort()
        show()
      },
    })
    try {
      const result = await run(controller.signal)
      return controller.signal.aborted ? null : result
    } catch (error) {
      if (controller.signal.aborted) return null
      throw error
    }
  }
  const fail = (error: unknown, fallback: string) => {
    setFileStatus({ kind: 'error', message: (error as { message?: string })?.message || fallback, onReopen: show })
  }

  const onSave = async () => {
    try {
      if (bridge?.salva_esportazione) {
        const result = await bridge.salva_esportazione(jobId)
        if (result?.annullato) return
        if (result?.errore) throw new Error(result.errore)
      } else {
        // I file restano sul computer fino alla scadenza: il browser non dice se il salvataggio è andato a buon fine.
        const file = await download((signal) => fetchExport(`/api/v1/lesson-exports/${jobId}/file`, { signal }))
        if (!file) return
        saveFile(file)
      }
      lastReady = null
      clearFileStatus()
    } catch (error) {
      fail(error, 'Salvataggio non riuscito')
    }
  }

  let downloaded: File[] | null = null
  const onShare = async () => {
    try {
      if (bridge?.condividi_esportazione) {
        const result = await bridge.condividi_esportazione(jobId)
        if (result?.errore) throw new Error(result.errore)
        // I file sono già copiati nella cartella temporanea della condivisione: quelli del job si tolgono.
        await deleteExport(jobId)
      } else {
        downloaded ??= await download((signal) => Promise.all(
          files.map((f) => fetchExport(`/api/v1/lesson-exports/${jobId}/files/${encodeURIComponent(f.name)}`, { signal })),
        ))
        if (!downloaded) return
        show()
        await navigator.share({ files: downloaded })
      }
      lastReady = null
      clearFileStatus()
    } catch (error) {
      const name = (error as { name?: string })?.name
      // Menu chiuso senza scegliere, o scaricamento così lungo che il browser vuole un nuovo tocco
      // (i file ci sono già, e il menu si apre subito): il popup resta.
      if (name === 'AbortError' || (name === 'NotAllowedError' && downloaded)) return
      fail(error, 'Condivisione non riuscita')
    }
  }

  const show = showReady({
    kind: 'ready', label, files, skippedMessage, canShare, isShare: canShare, onSave, onShare: canShare ? onShare : undefined,
  }, jobId)
}

export const READY_LABELS: Record<ExportFormat, string> = { pdf: 'PDF pronto', zip: 'Lezione pronta (.rt)', sources: 'Fonti pronte', markdown: 'Markdown pronto' }

export const FILE_TYPES: Record<ExportFormat, string> = { pdf: 'application/pdf', zip: 'application/zip', sources: 'application/zip', markdown: 'text/markdown' }

/** Riapre il popup di un'esportazione recente: subito se il file è ancora qui, altrimenti riscaricandolo dal computer. */
export async function reopenExport(item: RecentExport): Promise<void> {
  if (lastReady?.id === item.id) {
    lastReady.show()
    return
  }
  if (item.lesson_id == null) {
    try {
      const response = await fetch(`/api/v1/lesson-exports/${item.id}/files`)
      if (!response.ok) throw new Error('I file non sono più disponibili: esporta di nuovo le lezioni.')
      showGroup(item.id, item.format, (await response.json()) as ExportFileInfo[], item.skipped ?? 0)
    } catch (error) {
      setFileStatus({ kind: 'error', message: (error as Error).message })
    }
    return
  }
  await trackFileExport((signal) => fetchExport(recentExportUrl(item.id), { signal }), {
    busyMessage: 'Scarico dal computer…',
    doneLabel: READY_LABELS[item.format],
    fileType: FILE_TYPES[item.format],
  })
}
