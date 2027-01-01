import { AppWindow, Columns2, FileImage, Images, Maximize2, Minimize2, PenLine, PictureInPicture2, Rows2, TabletSmartphone, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import type { Element as EnrichmentElement } from '@/api/enrichment'
import { useLessonImages } from '@/api/images'
import { unitBoardMedia, useLessonBoardMedia } from '@/components/board/boardMedia'
import { BoardQrDialog } from '@/components/board/BoardQr'
import { BoardStatusDot } from '@/components/board/BoardStatus'
import { openBoardWindow } from '@/components/board/boardWindow'
import { LazyBoard } from '@/components/board/LazyBoard'
import { useBoardStatus } from '@/components/board/useBoardStatus'
import { ImageViewer } from '@/components/images/ImageViewer'
import { viewerItemKey, type BoardLayout, type ImageItem } from '@/components/images/imageUtils'
import { lessonMediaLibrary, mediaViewerItems } from '@/components/lesson/mediaLibrary'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'
import type { BoardScope } from './boardScope'

const BAR_BUTTON = 'size-8 min-w-8'
const SCOPES = [
  { value: 'unit', label: 'Media dell\'unità', icon: FileImage },
  { value: 'lesson', label: 'Media della lezione', icon: Images },
  { value: 'board', label: 'Lavagna', icon: PenLine },
] as const

function ScopeButtons({ scope, onScope, side, unitEmpty }: { unitEmpty: boolean; scope: BoardScope; onScope: (scope: BoardScope) => void; side: 'top' | 'bottom' }) {
  return (
    <div role="group" aria-label="Cosa mostrare" className="flex items-center gap-0.5">
      {SCOPES.map(({ value, label, icon }) => (
        <IconButton key={value} data-testid={`study-scope-${value}`} label={label} icon={icon} side={side}
          unavailable={value === 'unit' && unitEmpty ? 'questa unità non ne ha' : undefined} aria-pressed={scope === value} active={scope === value}
          className={BAR_BUTTON} onClick={() => onScope(value)} />
      ))}
    </div>
  )
}

type Props = {
  lessonId: number
  unitId: string
  unitItems: ImageItem[]
  elements?: EnrichmentElement[]
  units?: ReadonlyArray<{ id: string; title: string }>
  selected?: string
  onSelect: (key: string) => void
  layout: BoardLayout
  minimal: boolean
  scope: BoardScope
  onScope: (scope: BoardScope) => void
  onOpenUnit: (unitId: string) => void
  onCycleLayout: () => void
  /** Stacca la lavagna e la mette accanto al testo; assente dove non c'è posto. */
  onFloat?: () => void
  onClose: () => void
}

export function StudyBoard(props: Props) {
  return props.scope === 'board' ? <Whiteboard {...props} /> : <MediaPane {...props} scope={props.scope} />
}

/** La lavagna della lezione accanto al testo. */
function Whiteboard({ lessonId, unitId, unitItems, elements, layout, minimal, scope, onScope, onOpenUnit, onCycleLayout, onFloat, onClose }: Props) {
  const [theme] = useTheme()
  const [full, setFull] = useState(false)
  const [qr, setQr] = useState(false)
  const [status, onStatus] = useBoardStatus()
  const unitMedia = useMemo(() => unitBoardMedia(unitItems, unitId), [unitItems, unitId])
  const lessonMedia = useLessonBoardMedia(lessonId, elements)
  // A tutto schermo Esc riduce, invece di chiudere la vista divisa. Dentro la lavagna Esc è di Excalidraw.
  useEffect(() => {
    if (!full) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target instanceof Element && event.target.closest('.rt-board'))) return
      event.preventDefault()
      event.stopPropagation()
      setFull(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [full])
  // In zen niente barra in alto: lì ci sono già stato dell'unità, timer e barra zen. A tutto schermo la lavagna li copre.
  const floating = minimal && !full
  const side = floating ? 'top' : 'bottom'
  return (
    <section aria-label="Lavagna" data-testid="study-whiteboard" data-floating={floating || undefined}
      className={cn('relative flex h-full min-h-0 flex-col bg-background', full && 'fixed inset-0 z-50')}>
      <header data-testid="study-whiteboard-bar" className={cn('flex shrink-0 items-center gap-1 bg-background text-foreground',
        floating ? 'rt-board-zen-bar absolute z-20 rounded-lg border p-0.5 shadow-panel' : '@container h-10 w-full border-b px-2')}>
        <div className={cn('flex min-w-0 items-center gap-1', !floating && 'flex-1')}>
          {!floating && <span className="truncate text-[13px] font-medium @max-xs:hidden">Lavagna</span>}
          <BoardStatusDot {...status} />
        </div>
        <ScopeButtons unitEmpty={!unitItems.length} scope={scope} onScope={onScope} side={side} />
        <span aria-hidden="true" className={cn('h-5 w-px bg-border', !floating && 'mx-1.5')} />
        {!floating && <IconButton data-testid="board-qr" label="Apri su un altro dispositivo" icon={TabletSmartphone} className={BAR_BUTTON} onClick={() => setQr(true)} />}
        {onFloat && !full && <IconButton data-testid="board-float" label="Lavagna flottante" icon={PictureInPicture2} side={side} className={BAR_BUTTON} onClick={onFloat} />}
        <IconButton data-testid="board-window" label="Apri in una finestra" icon={AppWindow} side={side} className={BAR_BUTTON}
          onClick={() => { openBoardWindow(lessonId); onClose() }} />
        <IconButton data-testid="board-full" label={full ? 'Riduci' : 'Schermo intero'} icon={full ? Minimize2 : Maximize2} side={side} className={BAR_BUTTON} onClick={() => setFull(!full)} />
        {!full && <IconButton data-testid="image-viewer-split" label={layout === 'vertical' ? 'Lavagna a destra' : 'Lavagna sopra'}
          icon={layout === 'vertical' ? Columns2 : Rows2} side={side} className={BAR_BUTTON} onClick={onCycleLayout} />}
        <IconButton label="Chiudi vista divisa" icon={X} side={side} className={BAR_BUTTON} onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1">
        <LazyBoard lessonId={lessonId} theme={theme} mode="pane" unitMedia={unitMedia} lessonMedia={lessonMedia} onStatus={onStatus}
          onOpenUnit={(unit) => { setFull(false); onOpenUnit(unit) }} />
      </div>
      {qr && <BoardQrDialog lessonId={lessonId} onClose={() => setQr(false)} />}
    </section>
  )
}

function MediaPane({
  lessonId, unitItems, elements, units, selected, onSelect, layout, minimal,
  scope, onScope, onCycleLayout, onClose,
}: Omit<Props, 'scope'> & { scope: 'unit' | 'lesson' }) {
  const showAll = scope === 'lesson'
  const catalog = useLessonImages(lessonId)
  const allItems = useMemo(() => {
    if (!showAll) return []
    const library = lessonMediaLibrary(lessonId, catalog.data?.images ?? [], elements ?? [])
    return mediaViewerItems(lessonId, library.images, library.enrichmentByName, units)
  }, [showAll, lessonId, catalog.data, elements, units])
  const items = showAll ? allItems : unitItems
  const index = Math.max(0, items.findIndex(item => viewerItemKey(item) === selected))
  const catalogError = showAll && catalog.isError
  const changeScope = (next: BoardScope) => {
    // La slide in vista resta quella anche passando da un elenco all'altro.
    if (next !== 'board' && !selected && items[index]) onSelect(viewerItemKey(items[index]))
    onScope(next)
  }

  return <ImageViewer pane={{
    state: { images: items, index },
    layout,
    minimal,
    onSelect: (next) => {
      if (items[next]) onSelect(viewerItemKey(items[next]))
    },
    onCycleLayout,
    onClose,
    scope: { current: scope, control: <ScopeButtons unitEmpty={!unitItems.length} scope={scope} onScope={changeScope} side={minimal ? 'top' : 'bottom'} /> },
    emptyMessage: showAll
      ? catalog.isPending ? 'Caricamento delle slide…' : catalogError ? 'Impossibile caricare le slide.' : 'Nessuna slide nella lezione.'
      : 'Nessuna slide assegnata a questa unità.',
    notice: catalogError && (
      <Button type="button" size="sm" variant="outline" className="h-auto min-h-7 whitespace-normal" disabled={catalog.isFetching}
        onClick={() => void catalog.refetch()}>
        Riprova a caricare le slide
      </Button>
    ),
  }} />
}
