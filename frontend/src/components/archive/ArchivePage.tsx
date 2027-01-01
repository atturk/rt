import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { archiveFilesApi } from '@/api/archive'
import { errorMessage } from '@/api/client'
import { useLessons } from '@/api/hooks'
import { Alert } from '@/components/ui/alert'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { useIsPhone } from '@/lib/phone'
import { useScreenPanel } from '@/lib/screenPanel'
import { ScreenSettingsButton } from '@/components/shell/ScreenSettings'
import { ArchiveBoardDetail, ArchiveBoardsGrid, ArchiveBoardsSection } from './ArchiveBoards'
import { useArchiveBoards } from './boards'
import { ArchiveSettingsPanel } from './ArchiveSettings'
import { useArchiveView } from './archiveView'
import { usePreference } from '@/lib/preferences'
import { cn } from '@/lib/utils'
import { ArchiveDetailPanel, PhotoClusterView } from './ArchiveDetail'
import { ArchiveList, ArchiveListSkeleton } from './ArchiveList'
import {
  groupFiles,
  type ArchivePhotoClusterItem,
  type GroupMode,
} from './grouping'

const BOARDS = 'lavagna'
const TYPE_CHIPS = [
  ['', 'Tutti'],
  [BOARDS, 'Lavagne'],
  ['slide', 'PDF e slide'],
  ['immagine', 'Foto'],
  ['audio', 'Audio'],
  ['testo', 'Testo'],
] as const

const LIST_MIN_WIDTH = 300
const DETAIL_MIN_WIDTH = 380
const DIVIDER_WIDTH = 8
const DIVIDER_MARGIN = 4
const DETAIL_WIDTH_KEY = 'rt.archive.detailWidth'

export function ArchivePage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const origin = Number(params.get('da')) || null
  const lessons = useLessons()
  const [subject, setSubject] = useState<string | null>(null)
  const originLesson = lessons.data?.find((l) => l.id === origin)
  const materia = subject ?? (originLesson?.is_sample ? '' : originLesson?.materia) ?? ''
  const isMateriaReady = !origin || subject !== null || Boolean(lessons.data)

  const [kind, setKind] = useState('')
  const [onlyUnused, setOnlyUnused] = useState(false)
  const [groupMode, setGroupMode] = usePreference<GroupMode>('archive.group', 'lezione')
  const [settingsOpen, setSettingsOpen] = useScreenPanel()
  const [view] = useArchiveView()
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQuery(query), 250)
    return () => clearTimeout(handle)
  }, [query])

  const [chosen, setChosen] = useState<string | null>(params.get('file'))
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null)
  const [fromClusterId, setFromClusterId] = useState<string | null>(null)
  const [continueTarget, setContinueTarget] = useState<{ sha: string; seq: number } | null>(null)
  const [chosenBoard, setChosenBoard] = useState<number | null>(null)
  const { boards } = useArchiveBoards(materia, debouncedQuery)
  const showBoards = kind === BOARDS

  const files = useQuery({
    queryKey: ['archive', 'list', materia, debouncedQuery],
    queryFn: () =>
      archiveFilesApi.list({
        materia: materia || undefined,
        q: debouncedQuery || undefined,
      }),
    enabled: isMateriaReady,
  })

  const subjects = [
    ...new Set(
      (lessons.data ?? [])
        .filter((l) => !l.is_sample)
        .map((l) => l.materia)
        .filter(Boolean),
    ),
  ].sort()

  const allFiles = useMemo(() => files.data ?? [], [files.data])

  const counts = useMemo(() => {
    const map: Record<string, number> = {
      '': allFiles.length,
      slide: 0,
      immagine: 0,
      audio: 0,
      testo: 0,
      unused: 0,
      [BOARDS]: boards.length,
    }
    for (const f of allFiles) {
      if (f.tipo in map) map[f.tipo] += 1
      if (f.lezioni.length === 0) map.unused += 1
    }
    return map
  }, [allFiles, boards.length])

  const filteredFiles = useMemo(() => {
    return allFiles.filter((f) => {
      if (kind && f.tipo !== kind) return false
      if (onlyUnused && f.lezioni.length > 0) return false
      return true
    })
  }, [allFiles, kind, onlyUnused])

  const groups = useMemo(() => groupFiles(filteredFiles, groupMode, undefined, view.sort), [filteredFiles, groupMode, view.sort])
  const continueFiles = useMemo(
    () => view.continueFiles ? filteredFiles.filter((f) => Boolean(f.da_continuare)) : [],
    [filteredFiles, view.continueFiles],
  )

  const clustersById = useMemo(() => {
    const map = new Map<string, ArchivePhotoClusterItem>()
    for (const group of groups) {
      for (const item of group.items) {
        if (item.kind === 'photos') map.set(item.id, item)
      }
    }
    return map
  }, [groups])

  const activeCluster = selectedClusterId ? clustersById.get(selectedClusterId) ?? null : null
  const backCluster = fromClusterId ? clustersById.get(fromClusterId) ?? null : null

  const firstItem = groups[0]?.items[0]
  const sha =
    activeCluster
      ? undefined
      : chosen ??
        (firstItem?.kind === 'file'
          ? firstItem.file.impronta
          : firstItem?.kind === 'photos'
            ? undefined
            : filteredFiles[0]?.impronta)
  const effectiveCluster =
    activeCluster ??
    (!chosen && firstItem?.kind === 'photos' ? firstItem : null)

  const board = showBoards
    ? (boards.find((b) => b.lesson_id === chosenBoard) ?? boards[0] ?? null)
    : (boards.find((b) => b.lesson_id === chosenBoard) ?? null)
  const selectBoard = (lessonId: number) => {
    setChosen(null)
    setSelectedClusterId(null)
    setFromClusterId(null)
    setContinueTarget(null)
    setChosenBoard(lessonId)
  }

  const resetSelection = () => {
    setChosenBoard(null)
    setChosen(null)
    setSelectedClusterId(null)
    setFromClusterId(null)
    setContinueTarget(null)
  }

  const root = useRef<HTMLDivElement>(null)
  const phone = useIsPhone()
  const [availableWidth, setAvailableWidth] = useState(0)
  const [preferredWidth, setPreferredWidth] = useState(() => {
    const saved = Number(localStorage.getItem(DETAIL_WIDTH_KEY))
    return Number.isFinite(saved) && saved >= DETAIL_MIN_WIDTH ? Math.floor(saved) : 560
  })
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    setAvailableWidth(Math.floor(element.getBoundingClientRect().width))
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setAvailableWidth(Math.floor(entry.contentRect.width)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const maxWidth = availableWidth - LIST_MIN_WIDTH - DIVIDER_WIDTH - 2 * DIVIDER_MARGIN
  const sideBySide = !phone && maxWidth >= DETAIL_MIN_WIDTH
  const clampWidth = (value: number) => Math.max(DETAIL_MIN_WIDTH, Math.min(maxWidth, Math.round(value)))
  const width = clampWidth(preferredWidth)
  const drag = useRef<{ x: number; width: number } | null>(null)
  const resize = (next: number) => {
    const value = clampWidth(next)
    setPreferredWidth(value)
    localStorage.setItem(DETAIL_WIDTH_KEY, String(value))
  }

  const showDetailPane = board ? true : !showBoards && Boolean(sha || effectiveCluster)

  return (
    // Quando sono affiancati, elenco e dettaglio scorrono ciascuno per conto suo.
    <div className={cn('rt-screen-body flex min-h-0 flex-1 flex-col bg-background p-5', sideBySide && 'h-dvh max-h-dvh')} data-testid="archive-page">
      {settingsOpen && <ArchiveSettingsPanel group={groupMode} onGroup={(next) => { setGroupMode(next); resetSelection() }} onClose={() => setSettingsOpen(false)} />}
      <header className="mb-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3 max-md:gap-2">
          <IconButton
            icon={ArrowLeft}
            label="Indietro"
            onClick={() => (origin ? navigate(`/lezioni/${origin}?panel=arricchimento`) : navigate(-1))}
          />
          <Input
            aria-label="Cerca nell'archivio"
            placeholder="Cerca per nome, lezione o testo"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              resetSelection()
            }}
            className="h-(--control-size) min-w-32 flex-1 text-body placeholder:text-muted-foreground focus-visible:border-foreground max-md:basis-[calc(100%-var(--control-size)-0.5rem)]"
          />
          <Select
            aria-label="Materia"
            value={materia}
            onChange={(e) => {
              setSubject(e.target.value)
              resetSelection()
            }}
            className="h-(--control-size) w-auto min-w-0 max-w-64 text-body max-md:flex-1 max-md:max-w-none max-md:text-sm"
          >
            <option value="">Tutte le materie</option>
            {subjects.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
          <ScreenSettingsButton label="Impostazioni dell'archivio" open={settingsOpen} onToggle={() => setSettingsOpen(!settingsOpen)} testId="archive-settings-btn" />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {TYPE_CHIPS.map(([value, label]) => {
            const active = kind === value
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setKind(value)
                  resetSelection()
                }}
                className={cn(
                  'min-h-(--control-size) cursor-pointer rounded-full border px-3 py-1 text-meta font-medium transition-colors',
                  active
                    ? 'border-transparent bg-accent text-accent-foreground'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {label} {counts[value] ?? 0}
              </button>
            )
          })}
          <button
            type="button"
            aria-pressed={onlyUnused}
            onClick={() => {
              setOnlyUnused(!onlyUnused)
              resetSelection()
            }}
            className={cn(
              'ml-auto min-h-(--control-size) cursor-pointer rounded-full border px-3 py-1 text-meta font-medium transition-colors',
              onlyUnused
                ? 'border-transparent bg-accent text-accent-foreground'
                : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            Non usati {counts.unused}
          </button>
        </div>
      </header>

      {files.error && <Alert tone="danger">{errorMessage(files.error)}</Alert>}

      <div ref={root} className={cn('flex min-h-0 flex-1', sideBySide ? 'flex-row' : 'flex-col')}>
        <div
          style={{ minWidth: sideBySide ? LIST_MIN_WIDTH : 0 }}
          className="flex-1 overflow-auto pr-3"
          aria-label="File dell'archivio"
        >
          {showBoards ? (
            <ArchiveBoardsGrid boards={boards} selected={board?.lesson_id ?? null} onSelect={selectBoard} />
          ) : files.isPending ? (
            <ArchiveListSkeleton />
          ) : (files.isSuccess || groups.length > 0) && (
            <>
            {view.boards && !onlyUnused && (
              <ArchiveBoardsSection
                boards={boards}
                selected={board?.lesson_id ?? null}
                onSelect={selectBoard}
                onShowAll={() => {
                  setKind(BOARDS)
                  setChosenBoard(board?.lesson_id ?? null)
                }}
              />
            )}
            <ArchiveList
              view={view}
              groups={groups}
              continueFiles={continueFiles}
              selectedFileSha={board ? undefined : sha}
              selectedClusterId={board ? null : effectiveCluster?.id ?? null}
              onSelectFile={(fileSha) => {
                setChosenBoard(null)
                setSelectedClusterId(null)
                setFromClusterId(null)
                setContinueTarget(null)
                setChosen(fileSha)
              }}
              onSelectCluster={(clusterId) => {
                setChosenBoard(null)
                setChosen(null)
                setFromClusterId(null)
                setContinueTarget(null)
                setSelectedClusterId(clusterId)
              }}
              onContinue={(fileSha) => {
                setChosenBoard(null)
                setSelectedClusterId(null)
                setFromClusterId(null)
                setChosen(fileSha)
                setContinueTarget((prev) => ({ sha: fileSha, seq: (prev?.seq ?? 0) + 1 }))
              }}
            />
            </>
          )}
        </div>

        {showDetailPane && (
          <>
            {sideBySide && (
              <div
                role="separator"
                aria-label="Larghezza del dettaglio"
                aria-orientation="vertical"
                aria-valuenow={width}
                aria-valuemin={DETAIL_MIN_WIDTH}
                aria-valuemax={maxWidth}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    e.preventDefault()
                    resize(width + (e.key === 'ArrowLeft' ? 1 : -1) * (e.shiftKey ? 80 : 20))
                  }
                }}
                onPointerDown={(e) => {
                  drag.current = { x: e.clientX, width }
                  e.currentTarget.setPointerCapture(e.pointerId)
                }}
                onPointerMove={(e) => {
                  if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
                    resize(drag.current.width + drag.current.x - e.clientX)
                  }
                }}
                onLostPointerCapture={() => {
                  drag.current = null
                }}
                style={{ width: DIVIDER_WIDTH, marginInline: DIVIDER_MARGIN }}
                className="shrink-0 cursor-col-resize touch-none rounded hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              />
            )}
            <aside
              style={{ width: sideBySide ? width : undefined }}
              className={cn('min-w-0 shrink-0 rounded-xl border bg-card p-4', sideBySide && 'overflow-y-auto overscroll-contain')}
            >
              {board ? (
                <ArchiveBoardDetail key={board.lesson_id} board={board} />
              ) : effectiveCluster ? (
                <PhotoClusterView
                  key={effectiveCluster.id}
                  cluster={effectiveCluster}
                  origin={origin}
                  onOpenPhoto={(photoSha) => {
                    setFromClusterId(effectiveCluster.id)
                    setSelectedClusterId(null)
                    setContinueTarget(null)
                    setChosen(photoSha)
                  }}
                />
              ) : sha ? (
                <ArchiveDetailPanel
                  key={`${sha}:${continueTarget?.sha === sha ? continueTarget.seq : 0}`}
                  sha={sha}
                  origin={origin}
                  initialPage={params.get('file') === sha ? Number(params.get('pagina')) || null : null}
                  initialCrop={params.get('file') === sha && params.get('ritaglia') === '1'}
                  initialAdd={continueTarget?.sha === sha ? 'source' : null}
                  fromCluster={backCluster}
                  onBackToCluster={() => {
                    if (backCluster) {
                      setSelectedClusterId(backCluster.id)
                      setChosen(null)
                      setFromClusterId(null)
                    }
                  }}
                  onDeleted={() => {
                    if (backCluster) {
                      setSelectedClusterId(backCluster.id)
                      setFromClusterId(null)
                    }
                    setChosen(null)
                  }}
                />
              ) : null}
            </aside>
          </>
        )}
      </div>
    </div>
  )
}
