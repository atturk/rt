import { useQuery } from '@tanstack/react-query'
import { PenLine } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'

import { api, unwrap } from '@/api/client'
import { boardKey } from '@/components/board/boardMedia'
import type { ExcalidrawElement, ImageOrigin } from '@/components/board/types'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'
import type { BoardSummary } from './boards'
import { formatShortDate, plural } from './grouping'

function useBoardScene(lessonId: number, enabled = true) {
  return useQuery({
    queryKey: boardKey(lessonId),
    enabled,
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/board', { params: { path: { lesson_id: lessonId } } })),
  })
}

/** Anteprima disegnata come in Arricchimento; si calcola solo quando la scheda entra in vista. */
function useBoardPicture(lessonId: number, enabled: boolean) {
  const [theme] = useTheme()
  const scene = useBoardScene(lessonId, enabled)
  const elements = useMemo(
    () => ((scene.data?.elements ?? []).filter((e) => !e.isDeleted) as unknown as ExcalidrawElement[]),
    [scene.data],
  )
  const version = elements.reduce((sum, e) => sum + e.version, 0)
  const picture = useQuery({
    queryKey: [...boardKey(lessonId), 'anteprima', elements.length, version, scene.data?.background ?? null, theme],
    enabled: enabled && elements.length > 0,
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
    queryFn: async () =>
      (await import('@/components/board/preview')).drawPreview(
        lessonId,
        elements,
        scene.data?.background ?? '#ffffff',
        theme === 'dark',
      ),
  })
  return { picture: picture.data, elements }
}

function useInView<T extends Element>(eager: boolean) {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(eager || typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (seen || !ref.current) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setSeen(true)
    }, { rootMargin: '200px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [seen])
  return [ref, seen] as const
}

const boardTitle = (board: BoardSummary) => board.titolo || board.argomenti || 'Lezione'

function boardMeta(board: BoardSummary) {
  const when = formatShortDate(board.updated_at)
  const what = board.image_count
    ? plural(board.image_count, 'immagine', 'immagini')
    : plural(board.element_count, 'elemento', 'elementi')
  return [when, what].filter(Boolean).join(' · ')
}

function BoardCard({ board, selected, eager, onSelect }: { board: BoardSummary; selected: boolean; eager: boolean; onSelect: () => void }) {
  const [ref, seen] = useInView<HTMLButtonElement>(eager)
  const { picture } = useBoardPicture(board.lesson_id, seen)
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={selected}
      aria-label={`Lavagna: ${boardTitle(board)}`}
      data-testid="archive-board"
      onClick={onSelect}
      className={cn(
        'flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-lg border bg-card text-left outline-offset-2 transition-colors hover:bg-muted/60',
        selected && 'outline-2 outline-link',
      )}
    >
      <span className="flex aspect-[16/9] w-full items-center justify-center border-b bg-white dark:bg-[#121212]">
        {picture ? (
          <img src={picture} alt="" className="size-full object-contain" />
        ) : (
          <PenLine className="size-5 text-muted-foreground" aria-hidden />
        )}
      </span>
      <span className="block px-2.5 py-2">
        <span className="block truncate text-body font-medium">{boardTitle(board)}</span>
        <span className="block truncate text-meta text-muted-foreground">{boardMeta(board)}</span>
      </span>
    </button>
  )
}

/** In cima all'elenco: le ultime lavagne; «Tutte» apre il filtro Lavagne. */
export function ArchiveBoardsSection({
  boards,
  selected,
  onSelect,
  onShowAll,
}: {
  boards: BoardSummary[]
  selected: number | null
  onSelect: (lessonId: number) => void
  onShowAll: () => void
}) {
  if (boards.length === 0) return null
  return (
    <section aria-label="Lavagne" className="mb-5 flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-[13px] font-medium text-muted-foreground">Lavagne</h2>
        {boards.length > 3 && (
          <Button variant="ghost" size="sm" className="ml-auto h-7 px-2 text-meta" onClick={onShowAll}>
            Tutte {boards.length}
          </Button>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5 p-1">
        {boards.slice(0, 3).map((b) => (
          <BoardCard key={b.lesson_id} board={b} eager selected={selected === b.lesson_id} onSelect={() => onSelect(b.lesson_id)} />
        ))}
      </div>
    </section>
  )
}

/** Filtro «Lavagne»: tutte, in griglia; le anteprime si disegnano quando entrano in vista. */
export function ArchiveBoardsGrid({
  boards,
  selected,
  onSelect,
}: {
  boards: BoardSummary[]
  selected: number | null
  onSelect: (lessonId: number) => void
}) {
  if (boards.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 p-12 text-muted-foreground">
        <PenLine className="size-8" aria-hidden />
        <span>Nessuna lavagna</span>
      </div>
    )
  }
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-1" aria-label="Lavagne">
      {boards.map((b, i) => (
        <BoardCard key={b.lesson_id} board={b} eager={i < 6} selected={selected === b.lesson_id} onSelect={() => onSelect(b.lesson_id)} />
      ))}
    </div>
  )
}

type RtImage = ExcalidrawElement & { fileId?: string; customData?: { rt?: ImageOrigin } }

export function ArchiveBoardDetail({ board }: { board: BoardSummary }) {
  const { picture, elements } = useBoardPicture(board.lesson_id, true)
  const fromLesson = useMemo(() => {
    const seen = new Set<string>()
    return (elements as RtImage[]).filter((e) => {
      if (e.type !== 'image' || !e.customData?.rt || !e.fileId || seen.has(e.fileId)) return false
      seen.add(e.fileId)
      return true
    })
  }, [elements])
  const modified = formatShortDate(board.updated_at)
  const lessonDate = formatShortDate(board.data)
  const meta = [board.materia, lessonDate && `lezione del ${lessonDate}`, modified && `modificata il ${modified}`]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="flex flex-col gap-4" data-testid="archive-board-detail">
      <div className="min-w-0">
        <h1 className="truncate text-base font-semibold">Lavagna · {boardTitle(board)}</h1>
        <span className="block text-meta text-muted-foreground">{meta}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Link to={`/lavagna/${board.lesson_id}`} className={buttonVariants()}>
          Apri la lavagna
        </Link>
        <Link to={`/lezioni/${board.lesson_id}`} className={buttonVariants({ variant: 'outline' })}>
          Vai alla lezione
        </Link>
      </div>
      <div className="flex min-h-40 items-center justify-center overflow-hidden rounded-lg border bg-white dark:bg-[#121212]">
        {picture ? (
          <img src={picture} alt="Anteprima della lavagna" className="max-h-[min(60vh,520px)] w-full object-contain" />
        ) : (
          <span className="rt-shimmer h-56 w-full" />
        )}
      </div>
      <div className="flex flex-col gap-1 text-meta">
        <span className="font-semibold text-muted-foreground">Contiene</span>
        <span>
          {[
            board.image_count ? plural(board.image_count, 'immagine', 'immagini') : '',
            plural(board.element_count, 'elemento', 'elementi'),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {fromLesson.length > 0 && (
        <div className="flex flex-col gap-1.5 text-meta">
          <span className="font-semibold text-muted-foreground">Immagini dalla lezione</span>
          <div className="flex flex-wrap gap-1.5">
            {fromLesson.slice(0, 12).map((e) => (
              <img
                key={e.fileId}
                src={`/api/v1/lessons/${board.lesson_id}/board/files/${e.fileId}`}
                alt={e.customData?.rt?.label ?? ''}
                loading="lazy"
                className="h-12 w-16 rounded border bg-muted object-cover"
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
