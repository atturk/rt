import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { FileFacts } from '@/api/archive'
import type { PdfSession } from '@/lib/pdf'
import { usePreference } from '@/lib/preferences'
import { hasPages, isImageName } from '@/lib/sourceDefaults'
import { PdfPages } from './PdfPages'
import type { PendingMark } from './pageMarks'
import { SourceFileIcon } from './SourceControls'

const TEXT_PREVIEW_LIMIT = 20_000

function useObjectUrl(file: File | null, enabled: boolean) {
  const [created, setCreated] = useState<{ file: File; url: string } | null>(null)
  useEffect(() => {
    if (!enabled || !file || typeof URL.createObjectURL !== 'function') return
    let url: string
    try {
      url = URL.createObjectURL(file)
    } catch {
      return
    }
    // oxlint-disable-next-line react/set-state-in-effect -- sincronizza l'object URL col file montato e lo revoca allo smontaggio
    setCreated({ file, url })
    return () => {
      try {
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
      } catch {
        /* ignore */
      }
    }
  }, [file, enabled])
  return created && created.file === file ? created.url : null
}

/** Miniatura reale per immagini e prima pagina dei PDF; per gli altri (o su errore) l'icona attuale. */
export function MaterialThumbnail({
  file,
  pdfSession,
}: {
  file: File
  pdfSession: PdfSession
}) {
  const isImage = isImageName(file.name)
  const isPdf = /\.pdf$/i.test(file.name)
  const objectUrl = useObjectUrl(file, isImage)
  const [failedImageFile, setFailedImageFile] = useState<File | null>(null)
  const [pdfThumb, setPdfThumb] = useState<{ file: File; url: string } | null>(null)

  useEffect(() => {
    if (!isPdf) return
    let active = true
    void pdfSession
      .renderPage(file, 1, 64)
      .then((url) => {
        if (active) setPdfThumb({ file, url })
      })
      .catch(() => {
        /* Finché carica o se fallisce resta SourceFileIcon. */
      })
    return () => {
      active = false
    }
  }, [file, isPdf, pdfSession])

  if (isImage && objectUrl && failedImageFile !== file) {
    return (
      <img
        src={objectUrl}
        alt=""
        className="h-full w-full object-cover"
        onError={() => setFailedImageFile(file)}
      />
    )
  }

  if (isPdf && pdfThumb && pdfThumb.file === file) {
    return <img src={pdfThumb.url} alt="" className="h-full w-full object-cover" />
  }

  return <SourceFileIcon name={file.name} className="size-6 text-muted-foreground" />
}

async function readBrowserTextPreview(file: File): Promise<string> {
  if (typeof file.arrayBuffer === 'function') {
    const buffer = await file.arrayBuffer()
    const utf8 = new TextDecoder('utf-8').decode(buffer)
    const text = utf8.includes('\uFFFD') ? new TextDecoder('windows-1252').decode(buffer) : utf8
    return text.slice(0, TEXT_PREVIEW_LIMIT)
  }
  const text = await file.text()
  return text.slice(0, TEXT_PREVIEW_LIMIT)
}

function ImagePreview({ file }: { file: File }) {
  const objectUrl = useObjectUrl(file, true)
  const [failedFile, setFailedFile] = useState<File | null>(null)

  if (!objectUrl || failedFile === file) {
    return <p className="text-meta text-muted-foreground">Anteprima non disponibile per questo formato</p>
  }

  return (
    <img
      src={objectUrl}
      alt={file.name}
      className="mx-auto max-h-[300px] rounded object-contain"
      onError={() => setFailedFile(file)}
    />
  )
}

function BrowserTextPreview({ file }: { file: File }) {
  const [loaded, setLoaded] = useState<{ file: File; text: string } | null>(null)
  const [failedFile, setFailedFile] = useState<File | null>(null)

  useEffect(() => {
    let active = true
    void readBrowserTextPreview(file)
      .then((text) => {
        if (active) setLoaded({ file, text })
      })
      .catch(() => {
        if (active) setFailedFile(file)
      })
    return () => {
      active = false
    }
  }, [file])

  if (failedFile === file) {
    return <p className="text-meta text-muted-foreground">Anteprima non disponibile</p>
  }
  if (!loaded || loaded.file !== file) {
    return (
      <div className="space-y-2" data-testid="preview-skeleton">
        <div className="h-3 w-3/4 animate-pulse rounded bg-muted" />
        <div className="h-3 w-full animate-pulse rounded bg-muted" />
        <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
      </div>
    )
  }
  return <pre className="whitespace-pre-wrap break-words font-sans text-meta text-foreground">{loaded.text}</pre>
}

function DocxPreview({ facts, loading }: { facts?: FileFacts; loading: boolean }) {
  if (loading && facts?.anteprima === undefined) {
    return (
      <div className="space-y-2" data-testid="preview-skeleton">
        <div className="h-3 w-3/4 animate-pulse rounded bg-muted" />
        <div className="h-3 w-full animate-pulse rounded bg-muted" />
        <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
      </div>
    )
  }
  if (facts?.anteprima == null) {
    return <p className="text-meta text-muted-foreground">Anteprima non disponibile</p>
  }
  return <pre className="whitespace-pre-wrap break-words font-sans text-meta text-foreground">{facts.anteprima}</pre>
}

export function SourcePreview({
  file,
  selectedCount,
  facts,
  factsLoading,
  pdfSession,
  pagine,
  pending,
  onChangeRange,
}: {
  file: File
  selectedCount: number
  facts?: FileFacts
  factsLoading: boolean
  pdfSession: PdfSession
  pagine: string | number[] | null | undefined
  pending: PendingMark | null
  onChangeRange: (pagine: string | null, pending: PendingMark | null) => void
}) {
  const [expanded, setExpanded] = usePreference('sources.preview', true)
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)
  const isImage = isImageName(file.name)
  const isPlainText = /\.(txt|md)$/i.test(file.name)
  const isDocx = /\.docx$/i.test(file.name)
  const isPaged = hasPages(file.name)

  return (
    <div
      data-testid="source-preview"
      className="border-t bg-muted/20 px-3 py-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[11px] text-muted-foreground">
          {selectedCount > 1 ? `Anteprima: ${file.name}` : 'Anteprima'}
        </span>
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? 'Comprimi anteprima' : 'Espandi anteprima'}
          onClick={() => setExpanded(!expanded)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {expanded ? <ChevronUp className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
        </button>
      </div>
      {expanded && (
        <div ref={setScrollEl} className="mt-2 max-h-[320px] overflow-y-auto pr-1">
          {isImage && <ImagePreview file={file} />}
          {isPlainText && <BrowserTextPreview file={file} />}
          {isDocx && <DocxPreview facts={facts} loading={factsLoading} />}
          {isPaged && (
            <PdfPages
              file={file}
              total={facts?.pagine_totali ?? null}
              factsLoading={factsLoading}
              archiveSha={facts?.entry?.impronta ?? null}
              pdfSession={pdfSession}
              pagine={pagine}
              pending={pending}
              canSelectPages={selectedCount === 1}
              scrollRoot={scrollEl}
              onChangeRange={onChangeRange}
            />
          )}
        </div>
      )}
    </div>
  )
}
