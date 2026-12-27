import type { PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null

async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = workerUrl
      return lib
    })
  }
  return pdfjsPromise
}

export type PdfSession = {
  getPageCount: (file: File) => Promise<number>
  renderPage: (file: File, pageNumber: number, width: number) => Promise<string>
  releaseFile: (file: File) => void
  destroyAll: () => void
}

function fileId(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`
}

async function readArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
}

/**
 * Cache in memoria per documenti PDF aperti e miniature renderizzate delle pagine.
 * Un documento aperto per file, condiviso tra miniatura e griglia, chiuso con destroyAll().
 */
export function createPdfSession(maxConcurrent = 2): PdfSession {
  const docs = new Map<string, Promise<PDFDocumentProxy>>()
  const openedDocs = new Map<string, PDFDocumentProxy>()
  const pageImages = new Map<string, string>()
  const inflight = new Map<string, Promise<string>>()
  const disposedKeys = new Set<string>()
  let destroyed = false
  let activeRenders = 0
  const waitQueue: Array<() => void> = []

  async function withRenderSlot<T>(task: () => Promise<T>): Promise<T> {
    if (activeRenders >= maxConcurrent) {
      await new Promise<void>((resolve) => waitQueue.push(resolve))
    }
    activeRenders++
    try {
      return await task()
    } finally {
      activeRenders--
      waitQueue.shift()?.()
    }
  }

  function getDoc(file: File): Promise<PDFDocumentProxy> {
    const key = fileId(file)
    disposedKeys.delete(key)
    const existing = docs.get(key)
    if (existing) return existing

    const promise = (async () => {
      const lib = await loadPdfJs()
      const data = await readArrayBuffer(file)
      if (destroyed || disposedKeys.has(key)) {
        throw new Error('PDF session closed')
      }
      const task = lib.getDocument({ data })
      const doc = await task.promise
      if (destroyed || disposedKeys.has(key)) {
        void doc.loadingTask.destroy()
        throw new Error('PDF session closed')
      }
      openedDocs.set(key, doc)
      return doc
    })()

    docs.set(key, promise)
    promise.catch(() => {
      if (docs.get(key) === promise) docs.delete(key)
    })
    return promise
  }

  return {
    async getPageCount(file: File): Promise<number> {
      const doc = await getDoc(file)
      return doc.numPages
    },

    renderPage(file: File, pageNumber: number, width: number): Promise<string> {
      const key = fileId(file)
      const cacheKey = `${key}:${pageNumber}:${width}`
      const cached = pageImages.get(cacheKey)
      if (cached) return Promise.resolve(cached)

      const pending = inflight.get(cacheKey)
      if (pending) return pending

      const promise = withRenderSlot(async () => {
        if (destroyed || disposedKeys.has(key)) throw new Error('PDF session closed')
        const doc = await getDoc(file)
        if (destroyed || disposedKeys.has(key)) throw new Error('PDF session closed')
        const page = await doc.getPage(pageNumber)
        try {
          const base = page.getViewport({ scale: 1 })
          const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1
          const scale = (width / Math.max(base.width, 1)) * dpr
          const viewport = page.getViewport({ scale })
          const canvas = document.createElement('canvas')
          canvas.width = Math.max(1, Math.round(viewport.width))
          canvas.height = Math.max(1, Math.round(viewport.height))
          await page.render({ canvas, viewport }).promise
          const url = canvas.toDataURL('image/png')
          if (!destroyed && !disposedKeys.has(key)) {
            pageImages.set(cacheKey, url)
          }
          return url
        } finally {
          page.cleanup()
        }
      }).finally(() => {
        inflight.delete(cacheKey)
      })

      inflight.set(cacheKey, promise)
      return promise
    },

    releaseFile(file: File): void {
      const key = fileId(file)
      disposedKeys.add(key)
      docs.delete(key)
      const doc = openedDocs.get(key)
      if (doc) {
        openedDocs.delete(key)
        void doc.loadingTask.destroy()
      }
      for (const cacheKey of pageImages.keys()) {
        if (cacheKey.startsWith(`${key}:`)) pageImages.delete(cacheKey)
      }
    },

    destroyAll(): void {
      destroyed = true
      docs.clear()
      for (const doc of openedDocs.values()) {
        void doc.loadingTask.destroy()
      }
      openedDocs.clear()
      pageImages.clear()
      inflight.clear()
    },
  }
}
