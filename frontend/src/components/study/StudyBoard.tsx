import { useMemo } from 'react'

import type { Element as EnrichmentElement } from '@/api/enrichment'
import { useLessonImages } from '@/api/images'
import { ImageViewer } from '@/components/images/ImageViewer'
import { viewerItemKey, type BoardLayout, type ImageItem } from '@/components/images/imageUtils'
import { lessonMediaLibrary, mediaViewerItems } from '@/components/lesson/mediaLibrary'
import { Button } from '@/components/ui/button'

export function StudyBoard({
  lessonId, unitItems, elements, units, selected, onSelect, layout, minimal,
  showAll, onToggleScope, onCycleLayout, onClose,
}: {
  lessonId: number
  unitItems: ImageItem[]
  elements?: EnrichmentElement[]
  units?: ReadonlyArray<{ id: string; title: string }>
  selected?: string
  onSelect: (key: string) => void
  layout: BoardLayout
  minimal: boolean
  showAll: boolean
  onToggleScope: () => void
  onCycleLayout: () => void
  onClose: () => void
}) {
  const catalog = useLessonImages(lessonId)
  const allItems = useMemo(() => {
    if (!showAll) return []
    const library = lessonMediaLibrary(lessonId, catalog.data?.images ?? [], elements ?? [])
    return mediaViewerItems(lessonId, library.images, library.enrichmentByName, units)
  }, [showAll, lessonId, catalog.data, elements, units])
  const items = showAll ? allItems : unitItems
  const index = Math.max(0, items.findIndex(item => viewerItemKey(item) === selected))
  const catalogError = showAll && catalog.isError
  const toggleScope = () => {
    if (!selected && items[index]) onSelect(viewerItemKey(items[index]))
    onToggleScope()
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
    scope: { showAll, onToggle: toggleScope },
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
