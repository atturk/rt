import { Flag, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import type { PdfSession } from '@/lib/pdf'
import { cn } from '@/lib/utils'
import { clickPage, pageMarks, removeMark, type PendingMark } from './pageMarks'

const BLOCKED_HINT = "Togli Inizio o Fine per cambiare l'intervallo"

type PdfPagesProps = {
  file: File
  total: number | null
  factsLoading?: boolean
  archiveSha?: string | null
  pdfSession: PdfSession
  pagine: string | number[] | null | undefined
  pending: PendingMark | null
  canSelectPages: boolean
  scrollRoot: HTMLElement | null
  onChangeRange: (pagine: string | null, pending: PendingMark | null) => void
}

function PageTileContent({
  file,
  pageNumber,
  isPdf,
  pdfFailed,
  archiveSha,
  pdfSession,
  scrollRoot,
}: {
  file: File
  pageNumber: number
  isPdf: boolean
  pdfFailed: boolean
  archiveSha?: string | null
  pdfSession: PdfSession
  scrollRoot: HTMLElement | null
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const [rendered, setRendered] = useState<{ key: string; url: string } | null>(null)
  const [imgFailed, setImgFailed] = useState<string | null>(null)

  const tileKey = `${file.name}:${file.size}:${file.lastModified}:${pageNumber}`

  useEffect(() => {
    if (visible || typeof IntersectionObserver === 'undefined') return
    const el = hostRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { root: scrollRoot, rootMargin: '100px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [visible, scrollRoot])

  useEffect(() => {
    if (!visible || !isPdf || pdfFailed) return
    let active = true
    void pdfSession
      .renderPage(file, pageNumber, 160)
      .then((url) => {
        if (active) setRendered({ key: tileKey, url })
      })
      .catch(() => {
        /* Se una pagina fallisce resta il riquadro numerato. */
      })
    return () => {
      active = false
    }
  }, [visible, isPdf, pdfFailed, pdfSession, file, pageNumber, tileKey])

  const pdfUrl = rendered && rendered.key === tileKey ? rendered.url : null
  const archiveImgUrl = !isPdf && archiveSha && imgFailed !== tileKey
    ? `/api/v1/archive/${archiveSha}/pages/${pageNumber}.png`
    : null

  return (
    <div
      ref={hostRef}
      className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded bg-muted/40"
    >
      {pdfUrl ? (
        <img src={pdfUrl} alt={`Pagina ${pageNumber}`} className="h-full w-full object-contain" />
      ) : archiveImgUrl ? (
        <img
          src={archiveImgUrl}
          alt={`Diapositiva ${pageNumber}`}
          className="h-full w-full object-contain"
          onError={() => setImgFailed(tileKey)}
        />
      ) : (
        <span className="px-1 text-center text-[11px] text-muted-foreground">
          {isPdf ? `Pagina ${pageNumber}` : `Diapositiva ${pageNumber}`}
        </span>
      )}
    </div>
  )
}

export function PdfPages({
  file,
  total,
  factsLoading = false,
  archiveSha,
  pdfSession,
  pagine,
  pending,
  canSelectPages,
  scrollRoot,
  onChangeRange,
}: PdfPagesProps) {
  const isPdf = /\.pdf$/i.test(file.name)
  const [pdfMeta, setPdfMeta] = useState<{ file: File; numPages: number | null; failed: boolean } | null>(null)
  const [blockedHint, setBlockedHint] = useState(false)
  const scrolledFileRef = useRef<File | null>(null)
  const startElRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!isPdf) return
    let active = true
    void pdfSession
      .getPageCount(file)
      .then((numPages) => {
        if (active) setPdfMeta({ file, numPages, failed: false })
      })
      .catch(() => {
        if (active) setPdfMeta({ file, numPages: null, failed: true })
      })
    return () => {
      active = false
    }
  }, [file, isPdf, pdfSession])

  const activePdfMeta = pdfMeta && pdfMeta.file === file ? pdfMeta : null
  const pdfFailed = isPdf && Boolean(activePdfMeta?.failed)
  const count = isPdf ? (activePdfMeta?.numPages ?? total) : total
  const marks = pageMarks(pagine, pending)
  const bothSet = marks.start !== null && marks.end !== null

  useEffect(() => {
    if (scrolledFileRef.current === file) return
    if (marks.start === null || !startElRef.current) return
    scrolledFileRef.current = file
    startElRef.current.scrollIntoView?.({ block: 'nearest' })
  }, [file, count, marks.start])

  if (count === null) {
    if ((isPdf && activePdfMeta === null) || (!isPdf && factsLoading)) {
      return (
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-5 md:grid-cols-6" data-testid="preview-skeleton">
          {Array.from({ length: 4 }, (_, idx) => (
            <div key={idx} className="aspect-[4/3] animate-pulse rounded border bg-muted/50" />
          ))}
        </div>
      )
    }
    return (
      <p className="text-meta text-muted-foreground">
        Anteprima non disponibile
      </p>
    )
  }

  const showSelection = canSelectPages && count > 1
  const pageNumbers = Array.from({ length: count }, (_, i) => i + 1)

  const handlePageClick = (pageNumber: number) => {
    if (!showSelection) return
    const next = clickPage(pagine, pending, pageNumber)
    if (next.blocked) {
      setBlockedHint(true)
      return
    }
    setBlockedHint(false)
    onChangeRange(next.pagine, next.pending)
  }

  const handleRemoveMark = (which: 'start' | 'end' | 'both') => {
    setBlockedHint(false)
    const next = removeMark(pagine, pending, which)
    onChangeRange(next.pagine, next.pending)
  }

  return (
    <div className="flex flex-col gap-2">
      {pdfFailed && (
        <p className="text-meta text-muted-foreground">Anteprima non disponibile</p>
      )}
      {blockedHint && bothSet && showSelection && (
        <p className="text-[11px] text-muted-foreground" role="status">
          {BLOCKED_HINT}
        </p>
      )}
      <div
        className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2"
        title={bothSet && showSelection ? BLOCKED_HINT : undefined}
        data-testid="pdf-pages-grid"
      >
        {pageNumbers.map((pageNumber) => {
          const isStart = showSelection && marks.start === pageNumber
          const isEnd = showSelection && marks.end === pageNumber
          const isBoth = isStart && isEnd
          const inRange =
            showSelection &&
            marks.start !== null &&
            marks.end !== null &&
            pageNumber >= marks.start &&
            pageNumber <= marks.end

          return (
            <div
              key={pageNumber}
              ref={isStart ? startElRef : undefined}
              data-testid={`preview-page-${pageNumber}`}
              className={cn(
                'relative flex flex-col rounded-md border p-1 transition-colors',
                isStart || isEnd ? 'border-2 border-link bg-link/25' : inRange ? 'border-link bg-link/15' : 'border-border bg-card',
              )}
            >
              {(isStart || isEnd) && (
                <span
                  className="absolute top-1.5 left-1.5 z-10 inline-flex items-center gap-1 rounded bg-link px-1.5 py-0.5 text-[10px] font-medium text-background shadow-xs"
                  data-testid={isBoth ? 'page-mark-both' : isStart ? 'page-mark-start' : 'page-mark-end'}
                >
                  <Flag className="size-2.5" aria-hidden />
                  <span>{isBoth ? 'Inizio · Fine' : isStart ? 'Inizio' : 'Fine'}</span>
                  <button
                    type="button"
                    aria-label={isBoth ? 'Rimuovi intervallo' : isStart ? 'Rimuovi Inizio' : 'Rimuovi Fine'}
                    onClick={(event) => {
                      event.stopPropagation()
                      handleRemoveMark(isBoth ? 'both' : isStart ? 'start' : 'end')
                    }}
                    className="rounded-xs p-0.5 hover:bg-background/20"
                  >
                    <X className="size-2.5" aria-hidden />
                  </button>
                </span>
              )}
              <button
                type="button"
                aria-label={`Pagina ${pageNumber}`}
                onClick={() => handlePageClick(pageNumber)}
                className={cn(
                  'flex w-full flex-col items-center gap-1 text-left',
                  showSelection ? 'cursor-pointer' : 'cursor-default',
                )}
              >
                <PageTileContent
                  file={file}
                  pageNumber={pageNumber}
                  isPdf={isPdf}
                  pdfFailed={pdfFailed}
                  archiveSha={archiveSha}
                  pdfSession={pdfSession}
                  scrollRoot={scrollRoot}
                />
                <span className="text-[11px] tabular-nums text-muted-foreground">{pageNumber}</span>
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
