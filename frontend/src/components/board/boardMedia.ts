import { useMemo } from 'react'

import type { Element as EnrichmentElement } from '@/api/enrichment'
import { useLessonImages } from '@/api/images'
import { viewerItemKey, type ImageItem } from '@/components/images/imageUtils'
import { lessonMediaLibrary } from '@/components/lesson/mediaLibrary'
import type { BoardMedia } from './types'

export const boardKey = (lessonId: number) => ['board', lessonId] as const

/** Media di un'unità (nel testo, sotto la graffetta e generati): gli elementi interattivi valgono la loro immagine. */
export function unitBoardMedia(items: ImageItem[], unit?: string): BoardMedia[] {
  return items.flatMap((item) => {
    const url = item.snapshotUrl || item.src
    return url ? [{ key: viewerItemKey(item), url, unit, label: item.caption || item.alt || item.docName }] : []
  })
}

/** Tutti i media della lezione; null finché non si caricano. */
export function useLessonBoardMedia(lessonId: number, elements?: EnrichmentElement[], enabled = true): BoardMedia[] | null {
  const { data } = useLessonImages(lessonId, enabled)
  return useMemo(() => data ? lessonMediaLibrary(lessonId, data.images, elements ?? []).images
    .filter((image) => image.url)
    .map((image) => ({ key: image.name, url: image.url, label: image.caption || image.slide_title || image.alt_text || image.name, unit: image.units?.[0] })) : null,
  [lessonId, data, elements])
}
