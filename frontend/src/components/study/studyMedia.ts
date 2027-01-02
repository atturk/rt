import { parseImageAlt, type ImageItem } from '@/components/images/imageUtils'
import { darkStampUrl, stampUrl, type Stamp } from '@/api/stamps'
import { withImageUrls } from '@/lib/images'

/** Le immagini della lavagna seguono l'ordine del testo, comprese quelle fuori dalla striscia. */
export function studyImages(lessonId: number, html: string, attachments: string[] = [], stamps: Stamp[] = []): ImageItem[] {
  const template = document.createElement('template')
  template.innerHTML = withImageUrls(html, lessonId)
  const images = new Map<string, ImageItem>()
  for (const image of Array.from(template.content.querySelectorAll<HTMLImageElement>('img[src]'))) {
    const src = image.getAttribute('src')
    if (!src || images.has(src)) continue
    const alt = image.alt
    images.set(src, { src, alt, ...parseImageAlt(alt) })
  }
  for (const file of attachments) {
    const src = `/api/v1/lessons/${lessonId}/assets/images/${encodeURIComponent(file)}`
    if (!images.has(src)) images.set(src, { src, alt: file, docName: file })
  }
  for (const stamp of stamps) {
    const src = stampUrl(lessonId, stamp)
    if (!images.has(src)) images.set(src, { src, darkSrc: darkStampUrl(lessonId, stamp), alt: 'Stampa della lavagna', docName: 'Stampa della lavagna' })
  }
  return [...images.values()]
}
