import { EyeOff } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { thumbUrl, type ArchivePage } from '@/api/archive'
import { cn } from '@/lib/utils'
import { clampAspectRatio, color } from './grouping'

export function PageGrid({
  sha,
  version,
  pages,
  selected,
  aspectRatio,
  onFirstPageRatio,
  focusPage,
  onSelect,
}: {
  sha: string
  version: number
  pages: ArchivePage[]
  selected: number[]
  aspectRatio: number
  onFirstPageRatio: (ratio: number) => void
  /** Pagina da portare al centro della griglia (seq cambia a ogni richiesta). */
  focusPage?: { page: number; seq: number } | null
  onSelect: (pageNumber: number, shiftKey: boolean, additiveKey: boolean) => void
}) {
  const firstPage = pages[0]?.numero
  const grid = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focusPage) return
    const target = grid.current?.querySelector<HTMLElement>(`[data-page="${focusPage.page}"]`)
    const container = grid.current
    if (!target || !container) return
    // Centra la pagina nella griglia; il pannello la porta in vista a parte.
    container.scrollTop =
      target.offsetTop - (container.clientHeight - target.offsetHeight) / 2
  }, [focusPage])
  const gridCols =
    aspectRatio > 1
      ? 'grid-cols-[repeat(auto-fill,minmax(150px,1fr))]'
      : 'grid-cols-[repeat(auto-fill,minmax(110px,1fr))]'

  return (
    <div
      ref={grid}
      className={cn(
        'relative grid max-h-[min(70vh,640px)] gap-3 overflow-auto rounded-lg border p-2',
        gridCols,
      )}
      aria-label="Pagine"
    >
      {pages.map((p) => (
        <button
          key={p.numero}
          data-page={p.numero}
          type="button"
          aria-label={`Pagina ${p.numero}`}
          aria-pressed={selected.includes(p.numero)}
          onClick={(e) => onSelect(p.numero, e.shiftKey, e.metaKey || e.ctrlKey)}
          className={cn(
            'relative rounded-lg border p-1 text-left outline-offset-2',
            selected.includes(p.numero) && 'outline-2 outline-link',
            focusPage?.page === p.numero && 'border-warning',
            p.ignorata && 'border-dashed opacity-45',
          )}
        >
          <img
            loading="lazy"
            style={{ aspectRatio }}
            className="w-full rounded bg-muted/40 object-contain"
            src={thumbUrl(sha, p.numero, version)}
            alt=""
            onLoad={
              p.numero === firstPage
                ? (e) => {
                    const { naturalWidth, naturalHeight } = e.currentTarget
                    if (naturalWidth > 0 && naturalHeight > 0) {
                      onFirstPageRatio(clampAspectRatio(naturalWidth, naturalHeight))
                    }
                  }
                : undefined
            }
          />
          <div className="mt-1 flex items-center justify-between px-1 text-xs text-muted-foreground">
            <span>{p.numero}</span>
            {p.ignorata && <EyeOff className="size-3" />}
          </div>
          <div className="mt-1 h-1 rounded-full" style={{ background: color(p.lezione_id) }} />
        </button>
      ))}
    </div>
  )
}
