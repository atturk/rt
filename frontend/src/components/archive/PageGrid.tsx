import { EyeOff } from 'lucide-react'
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
  onSelect,
}: {
  sha: string
  version: number
  pages: ArchivePage[]
  selected: number[]
  aspectRatio: number
  onFirstPageRatio: (ratio: number) => void
  onSelect: (pageNumber: number, shiftKey: boolean, additiveKey: boolean) => void
}) {
  const firstPage = pages[0]?.numero
  const gridCols =
    aspectRatio > 1
      ? 'grid-cols-[repeat(auto-fill,minmax(150px,1fr))]'
      : 'grid-cols-[repeat(auto-fill,minmax(110px,1fr))]'

  return (
    <div
      className={cn('grid max-h-[440px] gap-3 overflow-auto p-1', gridCols)}
      aria-label="Pagine"
    >
      {pages.map((p) => (
        <button
          key={p.numero}
          type="button"
          aria-label={`Pagina ${p.numero}`}
          aria-pressed={selected.includes(p.numero)}
          onClick={(e) => onSelect(p.numero, e.shiftKey, e.metaKey || e.ctrlKey)}
          className={cn(
            'relative rounded-lg border p-1 text-left outline-offset-2',
            selected.includes(p.numero) && 'outline-2 outline-link',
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
