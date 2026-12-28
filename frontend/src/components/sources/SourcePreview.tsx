import { ChevronDown, ChevronUp, Images, LayoutGrid, LoaderCircle, RectangleHorizontal, TriangleAlert } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import { archiveApi, type FileFacts } from '@/api/archive'
import { errorMessage } from '@/api/client'
import { useConverters } from '@/api/converters'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import type { PdfSession } from '@/lib/pdf'
import { usePreference } from '@/lib/preferences'
import { hasPages, isImageName } from '@/lib/sourceDefaults'
import { cn } from '@/lib/utils'
import { PdfPages, type PreviewView } from './PdfPages'
import { pageMarks, type PendingMark } from './pageMarks'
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

type SourcePreviewProps = {
  file: File
  selectedCount: number
  facts?: FileFacts
  factsLoading: boolean
  pdfSession: PdfSession
  pagine: string | number[] | null | undefined
  pending: PendingMark | null
  onChangeRange: (pagine: string | null, pending: PendingMark | null) => void
  archiveOnly?: boolean
  badges?: Record<number, ReactNode>
  className?: string
}

function SourcePreviewBody({
  file,
  selectedCount,
  facts,
  factsLoading,
  pdfSession,
  pagine,
  pending,
  onChangeRange,
  archiveOnly = false,
  badges,
  className,
  expanded,
  onToggleExpanded,
  view,
  onChangeView,
}: SourcePreviewProps & {
  expanded: boolean
  onToggleExpanded: () => void
  view: PreviewView
  onChangeView: (view: PreviewView) => void
}) {
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)
  const [pageChoice, setPageChoice] = useState<number | null>(null)
  const [scrollTarget, setScrollTarget] = useState<{ page: number; seq: number } | null>(null)
  const [pdfCount, setPdfCount] = useState<number | null>(null)
  const slides = useSlidesPreview(file, facts, archiveOnly)
  const pagesFile = slides.file ?? file

  const isImage = isImageName(file.name)
  const isPlainText = /\.(txt|md)$/i.test(file.name)
  const isDocx = /\.docx$/i.test(file.name)
  const isPaged = hasPages(file.name)
  const isPdf = !archiveOnly && /\.pdf$/i.test(file.name)

  useEffect(() => {
    if (!isPdf) return
    let active = true
    void pdfSession
      .getPageCount(file)
      .then((count) => {
        if (active) setPdfCount(count)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [file, isPdf, pdfSession])

  const marks = pageMarks(pagine, pending)
  const knownTotal = isPdf ? (pdfCount ?? facts?.pagine_totali ?? null) : (facts?.pagine_totali ?? null)
  const rawPage = pageChoice ?? marks.start ?? 1
  const currentPage = knownTotal ? Math.min(Math.max(1, rawPage), knownTotal) : Math.max(1, rawPage)

  const switchView = (nextView: PreviewView) => {
    if (nextView === view) return
    if (nextView === 'griglia') {
      setScrollTarget((prev) => ({ page: currentPage, seq: (prev?.seq ?? 0) + 1 }))
    } else {
      setPageChoice(null)
    }
    onChangeView(nextView)
  }

  return (
    <div
      data-testid="source-preview"
      className={cn('border-t bg-muted/20 px-3 py-2', className)}
      onKeyDown={(event) => {
        if (!expanded || !isPaged || view !== 'singola' || !knownTotal || knownTotal <= 1) return
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          setPageChoice(Math.max(1, currentPage - 1))
        } else if (event.key === 'ArrowRight') {
          event.preventDefault()
          setPageChoice(Math.min(knownTotal, currentPage + 1))
        }
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[11px] text-muted-foreground">
          {selectedCount > 1 ? `Anteprima: ${file.name}` : 'Anteprima'}
        </span>
        <div className="flex items-center gap-1">
          {slides.isNew && !slides.file && <NewPptxNotice slides={slides} />}
          {isPaged && (
            <div role="group" aria-label="Vista anteprima" className="flex items-center gap-0.5">
              <Tooltip content="Griglia" describe={false}>
                {(trigger) => (
                  <button
                    type="button"
                    aria-label="Griglia"
                    aria-pressed={view === 'griglia'}
                    {...trigger}
                    onClick={() => switchView('griglia')}
                    className={cn(
                      'inline-flex size-6 cursor-pointer items-center justify-center rounded border-0 transition-colors',
                      view === 'griglia' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <LayoutGrid className="size-3.5" aria-hidden />
                  </button>
                )}
              </Tooltip>
              <Tooltip content="Pagina singola" describe={false}>
                {(trigger) => (
                  <button
                    type="button"
                    aria-label="Pagina singola"
                    aria-pressed={view === 'singola'}
                    {...trigger}
                    onClick={() => switchView('singola')}
                    className={cn(
                      'inline-flex size-6 cursor-pointer items-center justify-center rounded border-0 transition-colors',
                      view === 'singola' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <RectangleHorizontal className="size-3.5" aria-hidden />
                  </button>
                )}
              </Tooltip>
            </div>
          )}
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? 'Comprimi anteprima' : 'Espandi anteprima'}
            onClick={onToggleExpanded}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {expanded ? <ChevronUp className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
          </button>
        </div>
      </div>
      {expanded && (
        <div
          ref={setScrollEl}
          className={isPaged && view === 'singola' ? 'mt-2' : 'mt-2 max-h-[320px] overflow-y-auto pr-1'}
        >
          {isImage && !archiveOnly && <ImagePreview file={file} />}
          {isPlainText && <BrowserTextPreview file={file} />}
          {isDocx && <DocxPreview facts={facts} loading={factsLoading} />}
          {isPaged && (
            <PdfPages
              file={pagesFile}
              total={facts?.pagine_totali ?? null}
              factsLoading={factsLoading}
              archiveSha={facts?.entry?.impronta ?? null}
              pdfSession={pdfSession}
              pagine={pagine}
              pending={pending}
              canSelectPages={selectedCount === 1}
              scrollRoot={scrollEl}
              view={view}
              currentPage={currentPage}
              onPageChange={(page) => setPageChoice(page)}
              scrollToPage={scrollTarget?.page ?? null}
              scrollSeq={scrollTarget?.seq ?? 0}
              onChangeRange={onChangeRange}
              archiveOnly={archiveOnly}
              badges={badges}
            />
          )}
        </div>
      )}
    </div>
  )
}

const PPTX_NEW_HINT =
  'Anteprime non ancora disponibili: la presentazione è nuova e RT la converte da sola quando crei la lezione. Se vuoi vedere subito le slide, usa il pulsante qui accanto.'

type SlidesPreview = {
  /** Presentazione mai vista dall'archivio: senza conversione non ha anteprime. */
  isNew: boolean
  file: File | null
  converting: boolean
  problem: string | null
  unavailable: string | null
  convert: () => void
}

/** Slide di una .pptx nuova convertite al volo per l'anteprima (stesse immagini della lezione). */
function useSlidesPreview(file: File, facts: FileFacts | undefined, archiveOnly: boolean): SlidesPreview {
  const isNew = !archiveOnly && /\.pptx$/i.test(file.name) && Boolean(facts) && !facts?.entry
  const converters = useConverters()
  const [state, setState] = useState<{ file: File; pdf: File | null; converting: boolean; problem: string | null }>({
    file,
    pdf: null,
    converting: false,
    problem: null,
  })
  const current = state.file === file ? state : { file, pdf: null, converting: false, problem: null }
  const convert = () => {
    if (current.converting) return
    setState({ file, pdf: null, converting: true, problem: null })
    archiveApi
      .slidesPreview(file)
      .then((pdf) => setState((prev) => (prev.file === file ? { file, pdf, converting: false, problem: null } : prev)))
      .catch((error: unknown) =>
        setState((prev) => (prev.file === file ? { file, pdf: null, converting: false, problem: errorMessage(error) } : prev)),
      )
  }
  const ready = isNew && Boolean(facts?.slide_pronte)
  useEffect(() => {
    // Già convertita in passato: le anteprime arrivano subito, senza chiedere.
    // oxlint-disable-next-line react/set-state-in-effect -- avvia la lettura del PDF già pronto nell'archivio
    if (ready && !current.pdf && !current.converting && !current.problem) convert()
  }, [ready, file]) // oxlint-disable-line react-hooks/exhaustive-deps -- una volta per file
  const pptx = converters.data?.pptx
  const unavailable = pptx && !pptx.available ? 'Il convertitore delle slide non è ancora pronto' : null
  return { isNew, file: current.pdf, converting: current.converting, problem: current.problem, unavailable, convert }
}

function NewPptxNotice({ slides }: { slides: SlidesPreview }) {
  return (
    <>
      <Tooltip content={slides.problem ?? PPTX_NEW_HINT} describe={false}>
        {(trigger) => (
          <span
            {...trigger}
            tabIndex={0}
            data-testid="pptx-new-notice"
            className="inline-flex h-6 items-center gap-1 rounded-md bg-warning-soft px-1.5 text-[11px] font-medium text-warning"
          >
            <TriangleAlert className="size-3.5" aria-hidden />
            PPTX nuovo
          </span>
        )}
      </Tooltip>
      <IconButton
        label={slides.converting ? 'Conversione in corso…' : 'Converti ora per vedere le slide'}
        icon={slides.converting ? Spinner : Images}
        unavailable={slides.unavailable}
        className="size-6 min-w-6 [&_svg]:size-3.5"
        onClick={slides.convert}
        data-testid="pptx-convert"
      />
    </>
  )
}

function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cn('animate-spin motion-reduce:animate-none', className)} aria-hidden />
}

export function SourcePreview(props: SourcePreviewProps) {
  const [expanded, setExpanded] = usePreference('sources.preview', true)
  const [view, setView] = usePreference<PreviewView>('sources.preview.view', 'griglia')
  const fileKey = `${props.file.name}:${props.file.size}:${props.file.lastModified}`
  return (
    <SourcePreviewBody
      key={fileKey}
      {...props}
      expanded={expanded}
      onToggleExpanded={() => setExpanded(!expanded)}
      view={view}
      onChangeView={setView}
    />
  )
}
