import type { Element as EnrichmentElement } from '@/api/enrichment'
import type { LessonImage } from '@/api/images'
import type { ImageItem } from '@/components/images/imageUtils'
import { assetUrl, elementCaption, kindLabel } from '@/lib/enrichment'

/** I media dell'Arricchimento includono i materiali non assegnati e gli elementi generati. */
export function lessonMediaLibrary(lessonId: number, images: LessonImage[], elements: EnrichmentElement[]) {
  const completed = elements.filter(el => el.status === 'ready' || Boolean(el.asset_image))
  const fileName = (el: EnrichmentElement) => el.asset_image?.split('/').pop() || el.id
  const enrichmentByName = new Map(completed.map(el => [fileName(el), el]))
  const enrichmentImages: LessonImage[] = completed
    .filter(el => !el.asset_image || !images.some(img => img.url.includes(fileName(el))))
    .map(el => {
      const isInteractive = Boolean(el.asset_html && (el.asset_mode ?? el.mode) === 'interactive')
      return {
        name: fileName(el),
        url: el.asset_image ? assetUrl(lessonId, el.asset_image) : '',
        source_name: 'Arricchimento',
        source: 'enrichment',
        alt_text: elementCaption(el) || `${kindLabel(el.kind)} ${el.unit_id}`,
        slide_title: el.title || '',
        caption: el.caption || '',
        caption_auto: el.title || '',
        units: [el.unit_id],
        in_document: el.status !== 'dismissed',
        in_assets: true,
        page: null,
        descritta: true,
        foreign_source: false,
        unplaced: false,
        text_excerpt: '',
        interactive: isInteractive,
        interactiveUrl: isInteractive && el.asset_html ? assetUrl(lessonId, el.asset_html) : undefined,
      }
    })
  return { images: [...images, ...enrichmentImages], enrichmentByName }
}

export function mediaViewerItems(
  lessonId: number,
  images: LessonImage[],
  enrichmentByName: Map<string, EnrichmentElement>,
  units: ReadonlyArray<{ id: string; title: string }> = [],
): ImageItem[] {
  const unitTitleById = new Map(units.map(unit => [unit.id, unit.title]))
  return images.map(img => {
    const element = enrichmentByName.get(img.name)
    const isInteractive = img.interactive || Boolean(element?.asset_html && (element.asset_mode ?? element.mode) === 'interactive')
    const title = element ? unitTitleById.get(element.unit_id) : undefined
    return {
      id: img.name,
      src: img.url,
      snapshotUrl: isInteractive ? img.url : undefined,
      alt: img.alt_text || img.name,
      text: img.text_excerpt || undefined,
      caption: (element && elementCaption(element)) || img.caption || img.slide_title || undefined,
      subtitle: element ? (title ? `${element.unit_id} · ${title}` : element.unit_id) : undefined,
      docName: img.source_name || img.source || 'Media',
      pageNumber: img.page ?? undefined,
      interactiveUrl: img.interactiveUrl || (isInteractive && element?.asset_html ? assetUrl(lessonId, element.asset_html) : undefined),
    }
  })
}
