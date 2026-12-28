import { useQuery } from '@tanstack/react-query'
import { api, CSRF_COOKIE, CSRF_HEADER, readCookie, toApiError, unwrap } from './client'
import { formData } from './jobStatus'

export type Extraction = 'testo' | 'immagini' | 'solo_immagini'
export type SourceOptions = {
  pagine?: string | number[] | null
  estrai?: Extraction
  uso?: 'guida' | 'contesto' | 'integra'
  affidabilita?: 'alta' | 'normale' | 'bassa' | null
  nota?: string | null
}
export type ArchiveUsage = {
  lezione_id: number | null
  titolo: string
  data: string
  pagine: number[] | null
  materia: string
}
export type ArchiveLookup = {
  impronta: string
  pagine_totali: number | null
  usate: ArchiveUsage[]
  da_continuare: string | null
  estrai?: Extraction
}
export type InspectedFile = { pagine_totali: number | null; estrai: Extraction; anteprima?: string | null; slide_pronte?: boolean }
export const archiveApi = {
  lookup: (sha: string[]): Promise<Record<string, ArchiveLookup | null>> =>
    unwrap(api.POST('/api/v1/archive/lookup', { body: { sha } })),
  /** Pagine, modalità predefinita ed eventuale anteprima testo di un file (un PDF orizzontale sono slide). */
  inspect: (file: File): Promise<InspectedFile> =>
    unwrap(api.POST('/api/v1/archive/inspect', { body: { file: '' }, bodySerializer: () => formData({ file }) })),
  /** Converte una presentazione nuova sul computer: un PDF di immagini, una pagina per slide. */
  slidesPreview: async (file: File): Promise<File> => {
    const csrf = readCookie(CSRF_COOKIE)
    let response: Response
    try {
      response = await fetch('/api/v1/archive/slides-preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: csrf ? { [CSRF_HEADER]: csrf } : {},
        body: formData({ file }),
      })
    } catch {
      throw toApiError(0, undefined)
    }
    if (!response.ok) {
      let body: unknown
      try {
        body = await response.json()
      } catch {
        body = undefined
      }
      throw toApiError(response.status, body)
    }
    const blob = await response.blob()
    return new File([blob], file.name.replace(/\.pptx$/i, '.pdf'), { type: 'application/pdf', lastModified: file.lastModified })
  },
}

export type FileFacts = {
  entry: ArchiveLookup | null
  pagine_totali: number | null
  estrai: Extraction | null
  anteprima?: string | null
  /** Presentazione già convertita per l'anteprima. */
  slide_pronte?: boolean
}
const NO_FACTS: FileFacts = { entry: null, pagine_totali: null, estrai: null, anteprima: null }

/** Cosa si sa di un file prima di caricarlo: dall'archivio se c'è, altrimenti (PDF, presentazioni, DOCX, TXT e MD) dal server. */
export async function fileFacts(file: File): Promise<FileFacts> {
  let entry: ArchiveLookup | null = null
  try {
    const sha = await fileSha(file)
    entry = (await archiveApi.lookup([sha]))[sha] ?? null
  } catch {
    /* Il riconoscimento non impedisce l'aggiunta di un file nuovo. */
  }
  const isDocx = /\.docx$/i.test(file.name)
  if (entry && !isDocx) {
    return { entry, pagine_totali: entry.pagine_totali, estrai: entry.estrai ?? null, anteprima: null }
  }
  if (!textOnly(file.name) && !/\.(pdf|pptx)$/i.test(file.name)) {
    return entry ? { entry, pagine_totali: entry.pagine_totali, estrai: entry.estrai ?? null, anteprima: null } : NO_FACTS
  }
  try {
    const inspected = await archiveApi.inspect(file)
    return {
      entry,
      pagine_totali: entry?.pagine_totali ?? inspected.pagine_totali,
      estrai: entry?.estrai ?? inspected.estrai,
      anteprima: inspected.anteprima ?? null,
      ...(inspected.slide_pronte ? { slide_pronte: true } : {}),
    }
  } catch {
    return entry
      ? { entry, pagine_totali: entry.pagine_totali, estrai: entry.estrai ?? null, anteprima: null }
      : NO_FACTS
  }
}

export async function fileSha(file: File): Promise<string> {
  const data =
    typeof file.arrayBuffer === 'function'
      ? await file.arrayBuffer()
      : await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result as ArrayBuffer)
          reader.onerror = () => reject(reader.error)
          reader.readAsArrayBuffer(file)
        })
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
}

export function compressPages(pages: number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b)
  const runs: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const first = sorted[i]
    let last = first
    while (sorted[i + 1] === last + 1) last = sorted[++i]
    runs.push(first === last ? String(first) : `${first}–${last}`)
  }
  return runs.join(', ')
}
/** Word, TXT e Markdown si leggono solo come testo. */
export const textOnly = (name: string) => /\.(docx|txt|md)$/i.test(name)
/** Default prima di guardare il file; per i PDF lo decide l'orientamento (archiveApi.inspect). */
export const defaultExtraction = (name: string): Extraction => (textOnly(name) ? 'testo' : 'immagini')

export type ArchiveLesson = {
  id: number | null
  titolo: string
  data: string
  materia: string
  pagine: number[] | null
}
export type ArchiveRow = {
  impronta: string
  nome: string
  tipo: string
  pagine_totali: number | null
  durata_s: number | null
  dimensione: number
  aggiunto_il: string
  materie: string[]
  usi: number
  lezioni: ArchiveLesson[]
  da_continuare: string | null
  versione: number
}
export type ArchivePage = { numero: number; ignorata: boolean; lezione_id: number | null }
export type ArchiveDetail = ArchiveRow & {
  pagine: ArchivePage[]
  trascrizione_inizio: string
}
export const thumbUrl = (sha: string, n: number, versione = 0) =>
  `/api/v1/archive/${sha}/pages/${n}/thumb.webp?v=${versione}`
export const audioUrl = (sha: string) => `/api/v1/archive/${sha}/audio`
export const pageImageUrl = (sha: string, n: number, versione = 0) =>
  `/api/v1/archive/${sha}/pages/${n}.png?v=${versione}`
export const archiveFilesApi = {
  list: (filters: { materia?: string; tipo?: string; q?: string }): Promise<ArchiveRow[]> =>
    unwrap(api.GET('/api/v1/archive', { params: { query: filters } })),
  detail: (sha: string): Promise<ArchiveDetail> =>
    unwrap(api.GET('/api/v1/archive/{sha}', { params: { path: { sha } } })),
  ignore: (sha: string, pagine: number[], ignorata: boolean) =>
    unwrap(
      api.PUT('/api/v1/archive/{sha}/ignored', { params: { path: { sha } }, body: { pagine, ignorata } }),
    ),
  deletePages: (sha: string, pagine: number[]) =>
    unwrap(api.POST('/api/v1/archive/{sha}/pages/delete', { params: { path: { sha } }, body: { pagine } })),
  crop: (sha: string, n: number, rect: [number, number, number, number], sostituisci: boolean) =>
    unwrap(
      api.POST('/api/v1/archive/{sha}/pages/{n}/crop', {
        params: { path: { sha, n } },
        body: { rect, sostituisci },
      }),
    ),
  delete: (sha: string) => unwrap(api.DELETE('/api/v1/archive/{sha}', { params: { path: { sha } } })),
  addToLesson: (
    sha: string,
    lesson_id: number,
    pagine: number[] | null,
    uso: NonNullable<SourceOptions['uso']>,
    estrai: Extraction,
  ) =>
    unwrap(
      api.POST('/api/v1/archive/{sha}/add-to-lesson', {
        params: { path: { sha } },
        body: { lesson_id, pagine, uso, estrai },
      }),
    ),
  addToMedia: (sha: string, lesson_id: number, pagine: number[]) =>
    unwrap(
      api.POST('/api/v1/archive/{sha}/add-to-media', {
        params: { path: { sha } },
        body: { lesson_id, pagine },
      }),
    ),
  summary: (materia?: string | null): Promise<ArchiveSummary> =>
    unwrap(api.GET('/api/v1/archive/summary', { params: { query: { materia: materia || undefined } } })),
}

export type ArchiveSummary = { file: number; da_continuare: number }

export function useArchiveSummary(materia?: string | null) {
  return useQuery({
    queryKey: ['archive', 'summary', materia ?? ''],
    queryFn: () => archiveFilesApi.summary(materia),
  })
}
