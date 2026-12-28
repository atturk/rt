import { ChevronLeft, ChevronRight, Flag, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { PdfSession } from '@/lib/pdf'
import { cn } from '@/lib/utils'
import { clickPage, formatRanges, hoverRange, pageMarks, rangeLabel, removeMark, type PageMarks, type PendingMark } from './pageMarks'

const MULTI_KEY_HINT = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'
const blockedHint = () => `${MULTI_KEY_HINT} + clic per aggiungere un altro intervallo`

type RemoveWhich = 'start' | 'end' | 'both' | 'pending'

type TileState = {
  /** Estremo di un intervallo chiuso o in attesa: bordo pieno. */
  edge: boolean
  /** Dentro un intervallo chiuso. */
  inside: boolean
  /** Dentro l'intervallo che si sta piazzando col mouse. */
  preview: boolean
  tag: { label: string; ghost: boolean; which: RemoveWhich; rangeIndex: number; removeLabel: string } | null
  count: number | null
}

/** Cosa mostra una pagina: intervalli chiusi, estremo in attesa e anteprima on hover. */
function tileState(page: number, marks: PageMarks, hover: number | null): TileState {
  const rangeIndex = marks.ranges.findIndex(([a, b]) => page >= a && page <= b)
  const range = rangeIndex >= 0 ? marks.ranges[rangeIndex] : null
  const isStart = range?.[0] === page
  const isEnd = range?.[1] === page
  const pendingHere = marks.pending?.page === page
  const preview = hoverRange(marks.pending, hover)
  const inPreview = Boolean(preview && page >= preview[0] && page <= preview[1])
  const state: TileState = {
    edge: isStart || isEnd || pendingHere,
    inside: Boolean(range),
    preview: inPreview && !pendingHere,
    tag: null,
    count: null,
  }
  if (range && (isStart || isEnd)) {
    const both = isStart && isEnd
    state.tag = {
      label: both ? 'Inizio · Fine' : isStart ? 'Inizio' : 'Fine',
      ghost: false,
      which: both ? 'both' : isStart ? 'start' : 'end',
      rangeIndex,
      removeLabel: both ? 'Rimuovi intervallo' : isStart ? 'Rimuovi Inizio' : 'Rimuovi Fine',
    }
  }
  if (pendingHere && marks.pending) {
    const isPendingStart = marks.pending.kind === 'start'
    state.tag = {
      label: isPendingStart ? 'Inizio' : 'Fine',
      ghost: false,
      which: 'pending',
      rangeIndex: -1,
      removeLabel: isPendingStart ? 'Rimuovi Inizio' : 'Rimuovi Fine',
    }
  }
  if (preview && marks.pending && hover === page && !pendingHere) {
    state.tag = {
      label: page > marks.pending.page ? 'Fine' : 'Inizio',
      ghost: true,
      which: 'pending',
      rangeIndex: -1,
      removeLabel: '',
    }
    state.count = preview[1] - preview[0] + 1
  }
  return state
}

function tileClass(state: TileState): string {
  if (state.edge) return 'border-2 border-link bg-link/25'
  if (state.preview) return 'border border-dashed border-link bg-link/10'
  if (state.inside) return 'border-link bg-link/15'
  return 'border-border bg-card'
}

function MarkTag({
  tag,
  onRemove,
  className,
}: {
  tag: NonNullable<TileState['tag']>
  onRemove: (which: RemoveWhich, rangeIndex: number) => void
  className?: string
}) {
  return (
    <span
      className={cn(
        'absolute z-10 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium shadow-xs',
        tag.ghost
          ? 'pointer-events-none border border-dashed border-link bg-card text-link'
          : 'bg-link text-background',
        className,
      )}
      data-testid={
        tag.ghost
          ? 'page-mark-hover'
          : tag.which === 'both' ? 'page-mark-both' : tag.label === 'Inizio' ? 'page-mark-start' : 'page-mark-end'
      }
    >
      <Flag className="size-2.5" aria-hidden />
      <span>{tag.label}</span>
      {!tag.ghost && (
        <button
          type="button"
          aria-label={tag.removeLabel}
          onClick={(event) => {
            event.stopPropagation()
            onRemove(tag.which, tag.rangeIndex)
          }}
          className="rounded-xs p-0.5 hover:bg-background/20"
        >
          <X className="size-2.5" aria-hidden />
        </button>
      )}
    </span>
  )
}

function CountBadge({ count }: { count: number }) {
  return (
    <span
      className="pointer-events-none absolute top-1.5 right-1.5 z-10 rounded-full border border-link bg-card px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-link shadow-xs"
      data-testid="page-hover-count"
    >
      {count === 1 ? '1 pagina' : `${count} pagine`}
    </span>
  )
}

export type PreviewView = 'griglia' | 'singola'

function quantizeWidth(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 600
  return Math.max(100, Math.round(width / 100) * 100)
}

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
  view?: PreviewView
  currentPage?: number
  onPageChange?: (page: number) => void
  scrollToPage?: number | null
  scrollSeq?: number
  onChangeRange: (pagine: string | null, pending: PendingMark | null) => void
  /** Il file non è sul computer: le pagine vengono dall'archivio di RT. */
  archiveOnly?: boolean
  /** Segni sull'angolo delle pagine (es. unità in cui stava, «usata»). */
  badges?: Record<number, ReactNode>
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
    ? `/api/v1/archive/${archiveSha}/pages/${pageNumber}/thumb.webp`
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

function SinglePageView({
  file,
  pageNumber,
  total,
  isPdf,
  pdfFailed,
  archiveSha,
  pdfSession,
  marks,
  showSelection,
  blocked,
  onPageClick,
  onRemoveMark,
  onPageChange,
}: {
  file: File
  pageNumber: number
  total: number
  isPdf: boolean
  pdfFailed: boolean
  archiveSha?: string | null
  pdfSession: PdfSession
  marks: PageMarks
  showSelection: boolean
  blocked: boolean
  onPageClick: (page: number, multi: boolean) => void
  onRemoveMark: (which: RemoveWhich, rangeIndex: number) => void
  onPageChange: (page: number) => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [renderWidth, setRenderWidth] = useState<number | null>(null)
  const [rendered, setRendered] = useState<{ pageId: string; url: string } | null>(null)
  const [renderFailedKey, setRenderFailedKey] = useState<string | null>(null)
  const [imgFailedKey, setImgFailedKey] = useState<string | null>(null)

  const pageId = `${file.name}:${file.size}:${file.lastModified}:${pageNumber}`
  const renderKey = `${pageId}:${renderWidth ?? 0}`

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    let active = true
    queueMicrotask(() => {
      if (!active) return
      const width = el.clientWidth || el.getBoundingClientRect().width
      setRenderWidth(quantizeWidth(width))
    })
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        active = false
      }
    }
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0
      if (width > 0) setRenderWidth(quantizeWidth(width))
    })
    observer.observe(el)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    if (!isPdf || pdfFailed || renderWidth === null) return
    let active = true
    void pdfSession
      .renderPage(file, pageNumber, renderWidth)
      .then((url) => {
        if (active) setRendered({ pageId, url })
      })
      .catch(() => {
        if (active) setRenderFailedKey(renderKey)
      })
    return () => {
      active = false
    }
  }, [isPdf, pdfFailed, renderWidth, pdfSession, file, pageNumber, pageId, renderKey])

  const pdfUrl = rendered && rendered.pageId === pageId ? rendered.url : null
  const archiveImgUrl = !isPdf && archiveSha && imgFailedKey !== pageId
    ? `/api/v1/archive/${archiveSha}/pages/${pageNumber}.png`
    : null

  const state = showSelection ? tileState(pageNumber, marks, null) : null

  return (
    <div ref={boxRef} className="flex flex-col items-center gap-2" data-testid="pdf-single-page">
      <div
        data-testid={`preview-single-page-${pageNumber}`}
        title={blocked ? blockedHint() : undefined}
        className={cn(
          'relative flex w-full flex-col items-center justify-center rounded-md border p-1 transition-colors',
          state ? tileClass(state) : 'border-border bg-card',
        )}
      >
        {state?.tag && <MarkTag tag={state.tag} onRemove={onRemoveMark} className="top-2 left-2" />}
        <button
          type="button"
          aria-label={`Pagina ${pageNumber}`}
          onClick={(event) => onPageClick(pageNumber, event.metaKey || event.ctrlKey)}
          className={cn(
            'flex w-full items-center justify-center overflow-hidden rounded bg-muted/40',
            showSelection ? 'cursor-pointer' : 'cursor-default',
          )}
        >
          {pdfUrl ? (
            <img src={pdfUrl} alt={`Pagina ${pageNumber}`} className="max-h-[420px] w-full object-contain" />
          ) : archiveImgUrl ? (
            <img
              src={archiveImgUrl}
              alt={`Diapositiva ${pageNumber}`}
              className="max-h-[420px] w-full object-contain"
              onError={() => setImgFailedKey(pageId)}
            />
          ) : (
            <div className="flex h-[260px] max-h-[420px] w-full items-center justify-center px-3 text-meta text-muted-foreground">
              {isPdf
                ? (pdfFailed || renderFailedKey === renderKey ? `Pagina ${pageNumber}` : `Caricamento pagina ${pageNumber}…`)
                : `Diapositiva ${pageNumber}`}
            </div>
          )}
        </button>
      </div>
      <div className="flex flex-col items-center gap-0.5">
        <div className="flex items-center justify-center gap-2">
          <button
            type="button"
            aria-label="Pagina precedente"
            disabled={pageNumber <= 1}
            onClick={() => onPageChange(Math.max(1, pageNumber - 1))}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <span className="min-w-14 text-center text-meta tabular-nums text-foreground">
            {pageNumber} / {total}
          </span>
          <button
            type="button"
            aria-label="Pagina successiva"
            disabled={pageNumber >= total}
            onClick={() => onPageChange(Math.min(total, pageNumber + 1))}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
        {marks.ranges.length > 0 && (
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {marks.ranges.length === 1 ? 'Intervallo' : 'Intervalli'} {marks.ranges.map(rangeLabel).join(', ')}
          </span>
        )}
      </div>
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
  view = 'griglia',
  currentPage = 1,
  onPageChange,
  scrollToPage,
  scrollSeq = 0,
  onChangeRange,
  archiveOnly = false,
  badges,
}: PdfPagesProps) {
  const isPdf = !archiveOnly && /\.pdf$/i.test(file.name)
  const [pdfMeta, setPdfMeta] = useState<{ file: File; numPages: number | null; failed: boolean } | null>(null)
  const [showBlocked, setShowBlocked] = useState(false)
  const [hoverPage, setHoverPage] = useState<number | null>(null)
  const tileRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const initialScrolledFileRef = useRef<File | null>(null)
  const lastScrollSeqRef = useRef(0)
  const userMarkedRef = useRef(false)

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
  const closed = marks.ranges.length > 0 && !marks.pending

  useEffect(() => {
    if (view !== 'griglia' || count === null) return
    if (scrollSeq > 0 && scrollSeq !== lastScrollSeqRef.current && scrollToPage) {
      lastScrollSeqRef.current = scrollSeq
      initialScrolledFileRef.current = file
      tileRefs.current.get(scrollToPage)?.scrollIntoView?.({ block: 'nearest' })
      return
    }
    if (initialScrolledFileRef.current === file) return
    if (marks.start === null || userMarkedRef.current) return
    const el = tileRefs.current.get(marks.start)
    if (el) {
      initialScrolledFileRef.current = file
      el.scrollIntoView?.({ block: 'nearest' })
    }
  }, [view, file, count, marks.start, scrollToPage, scrollSeq])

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
  const activePage = Math.min(Math.max(1, currentPage), count)

  const handlePageClick = (pageNumber: number, multi: boolean) => {
    if (!showSelection) return
    userMarkedRef.current = true
    const next = clickPage(pagine, pending, pageNumber, { multi })
    if (next.blocked) {
      setShowBlocked(true)
      return
    }
    setShowBlocked(false)
    onChangeRange(next.pagine, next.pending)
  }

  const handleRemoveMark = (which: RemoveWhich, rangeIndex: number) => {
    userMarkedRef.current = true
    setShowBlocked(false)
    if (which === 'pending') {
      onChangeRange(formatRanges(marks.ranges), null)
      return
    }
    const next = removeMark(pagine, pending, which, rangeIndex)
    onChangeRange(next.pagine, next.pending)
  }

  return (
    <div className="flex flex-col gap-2">
      {pdfFailed && (
        <p className="text-meta text-muted-foreground">Anteprima non disponibile</p>
      )}
      {showBlocked && closed && showSelection && (
        <p className="text-[11px] text-muted-foreground" role="status">
          {blockedHint()}
        </p>
      )}
      {view === 'singola' ? (
        <SinglePageView
          file={file}
          pageNumber={activePage}
          total={count}
          isPdf={isPdf}
          pdfFailed={pdfFailed}
          archiveSha={archiveSha}
          pdfSession={pdfSession}
          marks={marks}
          showSelection={showSelection}
          blocked={closed && showSelection}
          onPageClick={handlePageClick}
          onRemoveMark={handleRemoveMark}
          onPageChange={(next) => onPageChange?.(next)}
        />
      ) : (
        <div
          className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2"
          title={closed && showSelection ? blockedHint() : undefined}
          data-testid="pdf-pages-grid"
          onMouseLeave={() => setHoverPage(null)}
        >
          {pageNumbers.map((pageNumber) => {
            const state = showSelection ? tileState(pageNumber, marks, hoverPage) : null
            return (
              <div
                key={pageNumber}
                ref={(el) => {
                  if (el) tileRefs.current.set(pageNumber, el)
                  else tileRefs.current.delete(pageNumber)
                }}
                data-testid={`preview-page-${pageNumber}`}
                data-preview={state?.preview ? 'true' : undefined}
                onMouseEnter={() => setHoverPage(pageNumber)}
                className={cn(
                  'relative flex flex-col rounded-md border p-1 transition-colors motion-reduce:transition-none',
                  state ? tileClass(state) : 'border-border bg-card',
                )}
              >
                {state?.tag && <MarkTag tag={state.tag} onRemove={handleRemoveMark} className="top-1.5 left-1.5" />}
                {state?.count != null ? (
                  <CountBadge count={state.count} />
                ) : badges?.[pageNumber] ? (
                  <span className="absolute top-1.5 right-1.5 z-10">{badges[pageNumber]}</span>
                ) : null}
                <button
                  type="button"
                  aria-label={`Pagina ${pageNumber}`}
                  onClick={(event) => handlePageClick(pageNumber, event.metaKey || event.ctrlKey)}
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
      )}
    </div>
  )
}
