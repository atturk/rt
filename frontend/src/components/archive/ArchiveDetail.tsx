import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronLeft,
  ChevronRight,
  Crop,
  FileAudio,
  FileText,
  Info,
  MoreHorizontal,
  Trash2,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  archiveFilesApi,
  audioUrl,
  compressPages,
  defaultExtraction,
  pageImageUrl,
  thumbUrl,
} from '@/api/archive'
import { errorMessage } from '@/api/client'
import { ImageInfoModal } from '@/components/images/ImageInfoModal'
import { MediaCropView } from '@/components/lesson/panels/MediaCropView'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { LinkMenuButton } from '@/components/ui/menu'
import { SelectionBar } from '@/components/ui/selection-bar'
import { formatBytes } from '@/lib/jobs'
import { cn } from '@/lib/utils'
import { AddPanel } from './AddPanel'
import {
  audioMinutes,
  clampAspectRatio,
  color,
  displayName,
  fileTypeLabel,
  formatShortDate,
  plural,
  type ArchivePhotoClusterItem,
} from './grouping'
import { PageGrid } from './PageGrid'
import { selectPage } from './selection'

export function ArchiveDetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Carico l'archivio" role="status" className="space-y-4">
      <div className="flex items-start gap-3">
        <div className="rt-shimmer h-20 w-24 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="rt-shimmer h-5 w-3/4 rounded" />
          <div className="rt-shimmer h-3 w-1/2 rounded" />
        </div>
      </div>
      <div className="rt-shimmer h-56 w-full rounded-lg" />
    </div>
  )
}

function DetailCover({
  sha,
  version,
  tipo,
}: {
  sha: string
  version: number
  tipo: string
}) {
  const [failed, setFailed] = useState(false)
  if (tipo === 'audio' || failed) {
    return (
      <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        {tipo === 'audio' ? (
          <FileAudio className="size-6" aria-hidden />
        ) : (
          <FileText className="size-6" aria-hidden />
        )}
      </div>
    )
  }
  return (
    <img
      src={thumbUrl(sha, 1, version)}
      alt=""
      onError={() => setFailed(true)}
      className="max-h-24 w-24 shrink-0 rounded-lg bg-muted object-cover"
    />
  )
}

export function ArchiveDetailPanel({
  sha,
  origin,
  initialPage,
  initialCrop,
  initialAdd,
  fromCluster,
  onBackToCluster,
  onDeleted,
}: {
  sha: string
  origin: number | null
  initialPage: number | null
  initialCrop: boolean
  initialAdd?: 'source' | 'media' | null
  fromCluster?: ArchivePhotoClusterItem | null
  onBackToCluster?: () => void
  onDeleted: () => void
}) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['archive', 'detail', sha],
    queryFn: () => archiveFilesApi.detail(sha),
  })
  const detail = query.data
  const [selected, setSelected] = useState<number[]>([])
  const anchor = useRef<number | null>(null)
  const [single, setSingle] = useState(initialPage !== null)
  const [pageNumber, setPageNumber] = useState(initialPage ?? 1)
  const [cropping, setCropping] = useState(initialCrop)
  const [infoPage, setInfoPage] = useState<number | null>(null)
  const [add, setAdd] = useState<'source' | 'media' | null>(initialAdd ?? null)
  const [confirm, setConfirm] = useState<'file' | 'pages' | null>(null)
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [firstPageRatio, setFirstPageRatio] = useState<number | null>(null)
  // «Continua da pag. N»: il pannello propone l'intervallo da N e la vista si porta su N.
  const [continuing, setContinuing] = useState(initialAdd === 'source')
  const [focusPage, setFocusPage] = useState<{ page: number; seq: number } | null>(null)
  const pagesView = useRef<HTMLDivElement>(null)
  const [revealSeq, setRevealSeq] = useState(0)
  useEffect(() => {
    // Porta in vista griglia o pagina singola dentro il pannello (sotto il modulo «Aggiungi»).
    if (revealSeq) pagesView.current?.scrollIntoView?.({ block: 'nearest' })
  }, [revealSeq])
  const continueFrom = Number(query.data?.da_continuare?.split('–')[0]) || null
  const openedToContinue = useRef(initialAdd === 'source')
  useEffect(() => {
    // Arrivando da «Continua» nell'elenco, la griglia si centra sulla prima pagina da usare.
    if (openedToContinue.current && continueFrom) {
      openedToContinue.current = false
      setFocusPage({ page: continueFrom, seq: 1 })
      setRevealSeq((n) => n + 1)
    }
  }, [continueFrom])

  const numbers = useMemo(() => detail?.pagine.map((p) => p.numero) ?? [], [detail])
  const current = numbers.includes(pageNumber) ? pageNumber : numbers[0]
  const chosen = single && current ? [current] : selected

  const move = (delta: number) => {
    const index = numbers.indexOf(current)
    setPageNumber(numbers[Math.max(0, Math.min(numbers.length - 1, index + delta))] ?? 1)
  }

  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable=true]') || cropping) {
        return
      }
      if (e.key === 'Escape') setSelected([])
      if (
        single &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        !(e.target as HTMLElement).closest('[role=separator]')
      ) {
        e.preventDefault()
        const index = numbers.indexOf(current)
        setPageNumber(
          numbers[Math.max(0, Math.min(numbers.length - 1, index + (e.key === 'ArrowRight' ? 1 : -1)))] ?? 1,
        )
      }
    }
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [numbers, current, single, cropping])

  async function act(action: () => Promise<unknown>, after?: () => void) {
    setPending(true)
    setProblem(null)
    try {
      await action()
      after?.()
      await client.invalidateQueries({ queryKey: ['archive'] })
      await client.invalidateQueries({ queryKey: ['lessons'] })
    } catch (error) {
      setProblem(errorMessage(error))
      throw error
    } finally {
      setPending(false)
    }
  }

  const run = (action: () => Promise<unknown>, after?: () => void) => {
    void act(action, after).catch(() => {})
  }

  if (query.error) return <Alert tone="danger">{errorMessage(query.error)}</Alert>
  if (query.isPending || !detail) return <ArchiveDetailSkeleton />

  const isSinglePhoto = detail.tipo === 'immagine' && numbers.length === 1
  const shownName = detail.tipo === 'immagine' ? displayName(detail.nome) : detail.nome
  const isWhatsApp = shownName !== detail.nome
  const addedDate = formatShortDate(detail.aggiunto_il)
  const isLandscape = firstPageRatio !== null ? firstPageRatio > 1 : null
  const typeLabel = fileTypeLabel(detail, isLandscape)
  const countOrDuration =
    detail.tipo === 'audio'
      ? audioMinutes(detail.durata_s)
      : plural(detail.pagine_totali ?? 0, 'pagina', 'pagine')
  const subtitleParts = [
    typeLabel,
    countOrDuration,
    formatBytes(detail.dimensione),
    addedDate ? `aggiunto il ${addedDate}` : '',
  ].filter(Boolean)

  const unusedPages = detail.pagine
    .filter((p) => p.lezione_id === null && !p.ignorata)
    .map((p) => p.numero)

  const allIgnored = chosen.every((n) => detail.pagine.find((p) => p.numero === n)?.ignorata)
  const crop = () => {
    if (chosen.length === 1) {
      setSingle(true)
      setPageNumber(chosen[0])
      setCropping(true)
    }
  }
  const nextPage = detail.da_continuare?.split('–')[0]
  const showPage = (page: number) => {
    if (single) setPageNumber(page)
    else setFocusPage((prev) => ({ page, seq: (prev?.seq ?? 0) + 1 }))
    setRevealSeq((n) => n + 1)
  }

  return (
    <div className="flex flex-col gap-4">
      {fromCluster && onBackToCluster && (
        <Button variant="ghost" size="sm" className="w-fit px-2" onClick={onBackToCluster}>
          ‹ {plural(fromCluster.files.length, 'foto', 'foto')}
        </Button>
      )}

      <div className="flex items-start gap-3">
        <DetailCover sha={sha} version={detail.versione} tipo={detail.tipo} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold">{shownName}</h1>
          <span className="block text-meta text-muted-foreground">{subtitleParts.join(' · ')}</span>
          {isWhatsApp && (
            <span className="mt-0.5 block truncate text-meta text-muted-foreground">{detail.nome}</span>
          )}
        </div>
        <LinkMenuButton
          label="Azioni sul file"
          icon={MoreHorizontal}
          items={[
            {
              label: 'Elimina file',
              icon: Trash2,
              className: 'text-danger',
              unavailable: detail.usi ? `Usato da ${plural(detail.usi, 'lezione', 'lezioni')}` : undefined,
              onSelect: () => setConfirm('file'),
            },
          ]}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => {
            setContinuing(false)
            setAdd(add === 'source' ? null : 'source')
          }}
        >
          Aggiungi a una lezione…
        </Button>
        {detail.da_continuare && nextPage && (
          <Button
            variant="outline"
            onClick={() => {
              setSelected([])
              setAdd('source')
              setContinuing(true)
              showPage(Number(nextPage))
            }}
          >
            Continua da pag. {nextPage}
          </Button>
        )}
      </div>

      {problem && <Alert tone="danger">{problem}</Alert>}

      {add && (
        <AddPanel
          key={add}
          tipo={detail.tipo}
          pagineTotali={detail.pagine_totali}
          daContinuare={detail.da_continuare}
          materie={detail.materie}
          selected={continuing && add === 'source' ? [] : chosen}
          origin={origin}
          mode={add}
          pending={pending}
          onClose={() => {
            setAdd(null)
            setContinuing(false)
          }}
          onAdd={(lessonId, pages, uso) =>
            act(
              () =>
                add === 'media'
                  ? archiveFilesApi.addToMedia(sha, lessonId, pages ?? [])
                  : archiveFilesApi.addToLesson(
                      sha,
                      lessonId,
                      pages,
                      uso,
                      defaultExtraction(detail.nome),
                    ),
              () => {
                setAdd(null)
                setContinuing(false)
              },
            )
          }
        />
      )}

      {detail.tipo === 'audio' && (
        <audio
          controls
          preload="none"
          src={audioUrl(sha)}
          aria-label={`Ascolta ${shownName}`}
          className="w-full"
        />
      )}

      {(detail.lezioni.length > 0 || unusedPages.length > 0) && (
        <div className="flex flex-col gap-1.5">
          <span className="text-meta font-semibold text-muted-foreground">Usato in</span>
          {detail.lezioni.map((l, index) => (
            <div key={l.id ?? index} className="flex items-center gap-2 text-meta">
              <span className="size-2 shrink-0 rounded-full" style={{ background: color(l.id) }} />
              {l.id ? (
                <Link to={`/lezioni/${l.id}`} className="truncate hover:underline">
                  {l.titolo}
                </Link>
              ) : (
                <span className="truncate">{l.titolo}</span>
              )}
              <span className="ml-auto shrink-0 text-muted-foreground">
                {formatShortDate(l.data)}
                {l.pagine && l.pagine.length > 0 && ` · pag. ${compressPages(l.pagine)}`}
              </span>
            </div>
          ))}
          {unusedPages.length > 0 && (
            <div className="flex items-center gap-2 text-meta text-warning">
              <span className="size-2 shrink-0 rounded-full" style={{ background: color(null) }} />
              <span>Pagine non ancora usate · pag. {compressPages(unusedPages)}</span>
            </div>
          )}
        </div>
      )}

      {numbers.length > 0 && (
        <>
          {isSinglePhoto ? (
            cropping && current ? (
              <MediaCropView
                image={{
                  alt_text: detail.nome,
                  slide_title: '',
                  name: detail.nome,
                  url: pageImageUrl(sha, current, detail.versione || query.dataUpdatedAt),
                  source: `archive:${sha}:${current}`,
                  source_name: detail.nome,
                  page: current,
                  in_assets: false,
                  units: [],
                  in_document: false,
                  macro_ids: [],
                  descritta: true,
                  foreign_source: false,
                  unplaced: false,
                  text_excerpt: '',
                }}
                onClose={() => setCropping(false)}
                isPending={pending}
                onSave={(rect, replace) =>
                  run(
                    () => archiveFilesApi.crop(sha, current, rect, replace),
                    () => setCropping(false),
                  )
                }
              />
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex max-h-[420px] justify-center overflow-auto rounded-lg bg-muted/30">
                  <img
                    className="max-h-[420px] max-w-full object-contain"
                    src={pageImageUrl(sha, current, detail.versione || query.dataUpdatedAt)}
                    alt={shownName}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSingle(true)
                      setPageNumber(current)
                      setCropping(true)
                    }}
                  >
                    Ritaglia
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setInfoPage(current)}>
                    Informazioni
                  </Button>
                </div>
              </div>
            )
          ) : (
            <>
              <div className="flex items-center gap-2">
                <div
                  role="group"
                  aria-label="Vista pagine"
                  className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={!single}
                    onClick={() => setSingle(false)}
                    className={cn(
                      'cursor-pointer rounded-md px-2.5 py-1 text-meta font-medium transition-colors',
                      !single
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    Griglia
                  </button>
                  <button
                    type="button"
                    aria-pressed={single}
                    onClick={() => {
                      setSingle(true)
                      setPageNumber(
                        selected[0] ?? (continuing && nextPage ? Number(nextPage) : current),
                      )
                    }}
                    className={cn(
                      'cursor-pointer rounded-md px-2.5 py-1 text-meta font-medium transition-colors',
                      single
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    Una alla volta
                  </button>
                </div>
                {single && (
                  <div className="ml-auto flex items-center gap-1">
                    <IconButton
                      icon={ChevronLeft}
                      label="Pagina precedente (←)"
                      disabled={numbers.indexOf(current) === 0}
                      onClick={() => move(-1)}
                    />
                    <span className="text-meta tabular-nums">
                      {current} / {detail.pagine_totali}
                    </span>
                    <IconButton
                      icon={ChevronRight}
                      label="Pagina successiva (→)"
                      disabled={numbers.indexOf(current) === numbers.length - 1}
                      onClick={() => move(1)}
                    />
                  </div>
                )}
              </div>

              <div ref={pagesView} className="scroll-my-2">
                {cropping && current ? (
                  <MediaCropView
                    image={{
                      alt_text: detail.nome,
                      slide_title: '',
                      name: detail.nome,
                      url: pageImageUrl(sha, current, detail.versione || query.dataUpdatedAt),
                      source: `archive:${sha}:${current}`,
                      source_name: detail.nome,
                      page: current,
                      in_assets: false,
                      units: [],
                      in_document: false,
                      macro_ids: [],
                      descritta: true,
                      foreign_source: false,
                      unplaced: false,
                      text_excerpt: '',
                    }}
                    onClose={() => setCropping(false)}
                    isPending={pending}
                    onSave={(rect, replace) =>
                      run(
                        () => archiveFilesApi.crop(sha, current, rect, replace),
                        () => setCropping(false),
                      )
                    }
                  />
                ) : single ? (
                  <div className="flex max-h-[min(70vh,640px)] justify-center overflow-auto rounded-lg border bg-muted/30 p-2">
                    <img
                      className="max-h-[calc(min(70vh,640px)-1rem)] max-w-full object-contain"
                      src={pageImageUrl(sha, current, detail.versione || query.dataUpdatedAt)}
                      alt={`Pagina ${current}`}
                    />
                  </div>
                ) : (
                  <PageGrid
                    sha={sha}
                    version={detail.versione}
                    pages={detail.pagine}
                    selected={selected}
                    aspectRatio={firstPageRatio ?? 4 / 3}
                    onFirstPageRatio={setFirstPageRatio}
                    focusPage={focusPage}
                    onSelect={(pageNum, shift, additive) => {
                      setContinuing(false)
                      setSelected(
                        selectPage(selected, pageNum, numbers, anchor.current, shift, additive),
                      )
                      anchor.current = pageNum
                    }}
                  />
                )}

              </div>

              {!cropping && chosen.length > 0 && (
                <div className="flex justify-center">
                  <SelectionBar
                    count={single ? `pag. ${current}` : plural(chosen.length, 'pagina', 'pagine')}
                  >
                    <Button
                      variant={add === 'media' ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setAdd(add === 'media' ? null : 'media')}
                    >
                      Usa come media
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={() => run(() => archiveFilesApi.ignore(sha, chosen, !allIgnored))}
                    >
                      {allIgnored ? 'Non ignorare' : 'Ignora'}
                    </Button>
                    <LinkMenuButton
                      label="Altre azioni"
                      icon={MoreHorizontal}
                      side="top"
                      items={[
                        {
                          label: 'Informazioni',
                          icon: Info,
                          unavailable: chosen.length !== 1 ? 'Una pagina alla volta' : undefined,
                          onSelect: () => setInfoPage(chosen[0]),
                        },
                        {
                          label: 'Ritaglia',
                          icon: Crop,
                          unavailable: chosen.length !== 1 ? 'Una pagina alla volta' : undefined,
                          onSelect: crop,
                        },
                        {
                          label: 'Elimina per sempre',
                          icon: Trash2,
                          className: 'text-danger',
                          unavailable: pending ? 'Operazione in corso' : undefined,
                          onSelect: () => setConfirm('pages'),
                        },
                      ]}
                    />
                  </SelectionBar>
                </div>
              )}
            </>
          )}
        </>
      )}

      <ImageInfoModal
        target={infoPage ? { sha, page: infoPage } : null}
        onClose={() => setInfoPage(null)}
      />

      {detail.trascrizione_inizio && (
        <p className="max-h-40 overflow-auto whitespace-pre-line text-body text-muted-foreground">
          {detail.trascrizione_inizio}
        </p>
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={confirm === 'file' ? 'Eliminare il file?' : 'Eliminare le pagine per sempre?'}
        confirmLabel="Elimina"
        confirmDisabled={pending}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          run(
            () =>
              confirm === 'file'
                ? archiveFilesApi.delete(sha)
                : archiveFilesApi.deletePages(sha, chosen),
            () => {
              if (confirm === 'file') onDeleted()
              setConfirm(null)
              setSelected([])
            },
          )
        }
      >
        {confirm === 'file' && !detail.usi ? (
          <p>Le lezioni che lo usano restano intatte.</p>
        ) : (
          <></>
        )}
      </ConfirmDialog>
    </div>
  )
}

export function PhotoClusterView({
  cluster,
  origin,
  onOpenPhoto,
}: {
  cluster: ArchivePhotoClusterItem
  origin: number | null
  onOpenPhoto: (sha: string) => void
}) {
  const client = useQueryClient()
  const [selectedIndexes, setSelectedIndexes] = useState<number[]>([])
  const anchor = useRef<number | null>(null)
  const [ratios, setRatios] = useState<Record<string, number>>({})
  const [addingMedia, setAddingMedia] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [keptUsedNotice, setKeptUsedNotice] = useState<string | null>(null)

  const indices = useMemo(
    () => cluster.files.map((_, idx) => idx + 1),
    [cluster.files],
  )
  const selectedFiles = useMemo(
    () => selectedIndexes.map((idx) => cluster.files[idx - 1]).filter(Boolean),
    [selectedIndexes, cluster.files],
  )
  const materie = useMemo(
    () => [...new Set(cluster.files.flatMap((f) => f.materie))],
    [cluster.files],
  )

  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable=true]')) return
      if (e.key === 'Escape') setSelectedIndexes([])
    }
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [])

  const shortDate = formatShortDate(cluster.date)
  const subtitle = [
    shortDate ? `aggiunte il ${shortDate}` : '',
    cluster.lessonTitle ? `in ${cluster.lessonTitle}` : '',
  ]
    .filter(Boolean)
    .join(' · ')

  async function addSelectedToMedia(lessonId: number) {
    setPending(true)
    setProblem(null)
    try {
      for (const photo of selectedFiles) {
        await archiveFilesApi.addToMedia(photo.impronta, lessonId, [1])
      }
      setAddingMedia(false)
      setSelectedIndexes([])
      await client.invalidateQueries({ queryKey: ['archive'] })
      await client.invalidateQueries({ queryKey: ['lessons'] })
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  async function deleteSelectedPhotos() {
    setPending(true)
    setProblem(null)
    setKeptUsedNotice(null)
    let usedCount = 0
    try {
      for (const photo of selectedFiles) {
        if (photo.usi > 0) {
          usedCount += 1
          continue
        }
        try {
          await archiveFilesApi.delete(photo.impronta)
        } catch (error) {
          const msg = errorMessage(error)
          if (msg.toLowerCase().includes('usat')) {
            usedCount += 1
          } else {
            throw error
          }
        }
      }
      if (usedCount > 0) {
        setKeptUsedNotice(
          `${plural(usedCount, 'foto usata', 'foto usate')} da una lezione ${usedCount === 1 ? 'è rimasta' : 'sono rimaste'} nell'archivio.`,
        )
      }
      setConfirmDelete(false)
      setSelectedIndexes([])
      await client.invalidateQueries({ queryKey: ['archive'] })
      await client.invalidateQueries({ queryKey: ['lessons'] })
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-base font-semibold">{plural(cluster.files.length, 'foto', 'foto')}</h1>
        {subtitle && <span className="text-meta text-muted-foreground">{subtitle}</span>}
      </div>

      {problem && <Alert tone="danger">{problem}</Alert>}
      {keptUsedNotice && <Alert tone="warning">{keptUsedNotice}</Alert>}

      {addingMedia && (
        <AddPanel
          materie={materie}
          selected={[1]}
          origin={origin}
          defaultLessonId={cluster.lessonId}
          mode="media"
          pending={pending}
          onClose={() => setAddingMedia(false)}
          onAdd={(lessonId) => addSelectedToMedia(lessonId)}
        />
      )}

      <div
        className="grid max-h-[480px] grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3 overflow-auto p-1"
        aria-label="Foto"
      >
        {cluster.files.map((photo, index) => {
          const idx = index + 1
          const shownName = displayName(photo.nome)
          const active = selectedIndexes.includes(idx)
          return (
            <button
              key={photo.impronta}
              type="button"
              aria-label={shownName}
              aria-pressed={active}
              onClick={(e) => {
                setSelectedIndexes(
                  selectPage(
                    selectedIndexes,
                    idx,
                    indices,
                    anchor.current,
                    e.shiftKey,
                    e.metaKey || e.ctrlKey,
                  ),
                )
                anchor.current = idx
              }}
              onDoubleClick={() => onOpenPhoto(photo.impronta)}
              className={cn(
                'relative cursor-pointer rounded-lg border p-1 text-left outline-offset-2',
                active && 'outline-2 outline-link',
              )}
            >
              <img
                loading="lazy"
                style={{ aspectRatio: ratios[photo.impronta] ?? 4 / 3 }}
                className="w-full rounded bg-muted/40 object-contain"
                src={thumbUrl(photo.impronta, 1, photo.versione)}
                alt=""
                onLoad={(e) => {
                  const { naturalWidth, naturalHeight } = e.currentTarget
                  if (naturalWidth > 0 && naturalHeight > 0) {
                    const ratio = clampAspectRatio(naturalWidth, naturalHeight)
                    setRatios((prev) =>
                      prev[photo.impronta] === ratio ? prev : { ...prev, [photo.impronta]: ratio },
                    )
                  }
                }}
              />
              <div className="mt-1 flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">{shownName.replace(/^Foto WhatsApp · /, '')}</span>
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: color(photo.lezioni[0]?.id ?? null) }}
                />
              </div>
            </button>
          )
        })}
      </div>

      {selectedFiles.length > 0 && (
        <div className="flex justify-center">
          <SelectionBar
            count={`${selectedFiles.length} foto ${selectedFiles.length === 1 ? 'selezionata' : 'selezionate'}`}
          >
            <Button
              variant={addingMedia ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setAddingMedia(!addingMedia)}
            >
              Usa come media
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-danger"
              disabled={pending}
              onClick={() => setConfirmDelete(true)}
            >
              Elimina
            </Button>
          </SelectionBar>
        </div>
      )}

      <ConfirmDialog
        open={confirmDelete}
        title={`Eliminare ${plural(selectedFiles.length, 'foto', 'foto')}?`}
        confirmLabel="Elimina"
        confirmDisabled={pending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void deleteSelectedPhotos()}
      >
        <p>Le foto usate da una lezione non vengono eliminate.</p>
      </ConfirmDialog>
    </div>
  )
}
