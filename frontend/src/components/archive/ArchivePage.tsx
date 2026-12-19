import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { archiveFilesApi } from '@/api/archive'
import { errorMessage } from '@/api/client'
import { useLessons } from '@/api/hooks'
import { Alert } from '@/components/ui/alert'
import { IconButton } from '@/components/ui/icon-button'
import { usePreference } from '@/lib/preferences'
import { cn } from '@/lib/utils'
import { ArchiveDetailPanel, PhotoClusterView } from './ArchiveDetail'
import { ArchiveList, ArchiveListSkeleton } from './ArchiveList'
import {
  groupFiles,
  type ArchivePhotoClusterItem,
  type GroupMode,
} from './grouping'

const TYPE_CHIPS = [
  ['', 'Tutti'],
  ['slide', 'PDF e slide'],
  ['immagine', 'Foto'],
  ['audio', 'Audio'],
  ['testo', 'Testo'],
] as const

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
    }
    for (const f of allFiles) {
      if (f.tipo in map) map[f.tipo] += 1
      if (f.lezioni.length === 0) map.unused += 1
    }
    return map
  }, [allFiles])

  const filteredFiles = useMemo(() => {
    return allFiles.filter((f) => {
      if (kind && f.tipo !== kind) return false
      if (onlyUnused && f.lezioni.length > 0) return false
      return true
    })
  }, [allFiles, kind, onlyUnused])

  const groups = useMemo(() => groupFiles(filteredFiles, groupMode), [filteredFiles, groupMode])
  const continueFiles = useMemo(
    () => filteredFiles.filter((f) => Boolean(f.da_continuare)),
    [filteredFiles],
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

  const resetSelection = () => {
    setChosen(null)
    setSelectedClusterId(null)
    setFromClusterId(null)
    setContinueTarget(null)
  }

  const root = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem('rt.archive.detailWidth'))
    return Number.isFinite(saved) && saved >= 380 ? saved : 560
  })
  useEffect(() => {
    const clamp = () =>
      setWidth((previous) =>
        Math.max(
          380,
          Math.min(previous, Math.max(380, (root.current?.clientWidth || window.innerWidth) - 300)),
        ),
      )
    clamp()
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [])
  const drag = useRef<{ x: number; width: number } | null>(null)
  const resize = (next: number) => {
    const max = Math.max(380, (root.current?.clientWidth || window.innerWidth) - 300)
    const value = Math.max(380, Math.min(max, next))
    setWidth(value)
    localStorage.setItem('rt.archive.detailWidth', String(value))
  }

  const showDetailPane = Boolean(sha || effectiveCluster)

  return (
    // Da tablet in su la pagina è alta quanto la finestra: elenco e dettaglio scorrono ciascuno per conto suo.
    <div className="flex min-h-0 flex-1 flex-col bg-background p-5 md:h-dvh md:max-h-dvh" data-testid="archive-page">
      <header className="mb-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <IconButton
            icon={ArrowLeft}
            label="Indietro"
            onClick={() => (origin ? navigate(`/lezioni/${origin}?panel=arricchimento`) : navigate(-1))}
          />
          <input
            aria-label="Cerca nell'archivio"
            placeholder="Cerca per nome, lezione o testo"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              resetSelection()
            }}
            className="min-w-32 flex-1 rounded-lg border bg-card px-3 py-2 text-body"
          />
          <select
            aria-label="Materia"
            value={materia}
            onChange={(e) => {
              setSubject(e.target.value)
              resetSelection()
            }}
            className="rounded-lg border bg-card p-2 text-body"
          >
            <option value="">Tutte le materie</option>
            {subjects.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select
            aria-label="Raggruppa"
            value={groupMode}
            onChange={(e) => {
              setGroupMode(e.target.value as GroupMode)
              resetSelection()
            }}
            className="rounded-lg border bg-card p-2 text-body"
          >
            <option value="lezione">Raggruppa: lezione</option>
            <option value="tipo">Raggruppa: tipo</option>
            <option value="nessuno">Raggruppa: nessuno</option>
          </select>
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
                  'cursor-pointer rounded-full border px-3 py-1 text-meta font-medium transition-colors',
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
              'ml-auto cursor-pointer rounded-full border px-3 py-1 text-meta font-medium transition-colors',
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

      <div ref={root} className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div
          className="min-w-0 flex-1 overflow-auto pr-3 md:min-w-[300px]"
          aria-label="File dell'archivio"
        >
          {files.isPending ? (
            <ArchiveListSkeleton />
          ) : (
            <ArchiveList
              groups={groups}
              continueFiles={continueFiles}
              selectedFileSha={sha}
              selectedClusterId={effectiveCluster?.id ?? null}
              onSelectFile={(fileSha) => {
                setSelectedClusterId(null)
                setFromClusterId(null)
                setContinueTarget(null)
                setChosen(fileSha)
              }}
              onSelectCluster={(clusterId) => {
                setChosen(null)
                setFromClusterId(null)
                setContinueTarget(null)
                setSelectedClusterId(clusterId)
              }}
              onContinue={(fileSha) => {
                setSelectedClusterId(null)
                setFromClusterId(null)
                setChosen(fileSha)
                setContinueTarget((prev) => ({ sha: fileSha, seq: (prev?.seq ?? 0) + 1 }))
              }}
            />
          )}
        </div>

        {showDetailPane && (
          <>
            <div
              role="separator"
              aria-label="Larghezza del dettaglio"
              aria-orientation="vertical"
              aria-valuenow={width}
              aria-valuemin={380}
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
                if (drag.current) resize(drag.current.width + drag.current.x - e.clientX)
              }}
              onPointerUp={(e) => {
                drag.current = null
                e.currentTarget.releasePointerCapture(e.pointerId)
              }}
              onPointerCancel={() => {
                drag.current = null
              }}
              className="mx-1 hidden w-2 shrink-0 cursor-col-resize rounded hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring md:block"
            />
            <aside
              style={{ width, maxWidth: '100%' }}
              className="min-w-0 shrink-0 rounded-xl border bg-card p-4 md:overflow-y-auto md:overscroll-contain"
            >
              {effectiveCluster ? (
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
