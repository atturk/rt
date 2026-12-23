import type { LessonImage } from '@/api/images'

export type MediaGroup = {
  name: string
  images: LessonImage[]
  usedCount: number
  unplacedCount: number
  totalCount: number
  flatStartIndex: number
  hasForeignSource: boolean
}

export type MediaGrouping = 'file' | 'section'

export const PHOTOS_GROUP = 'Foto'
export const TO_PLACE_GROUP = 'Da collocare'
export const NOT_IN_TEXT_GROUP = 'Non nel testo'

const PHOTO_FILE = /\.(jpe?g|png|heic|heif|webp|gif|bmp|tiff?)$/i

/** Una foto aggiunta come materiale è una fonte di una sola pagina: da sola farebbe un gruppo per foto. */
export function isSinglePhoto(img: LessonImage): boolean {
  return (img.source ?? '').startsWith('material:') && PHOTO_FILE.test(img.source_name ?? '')
}

/** Didascalia corta di una foto: «WhatsApp Image … at 12.42.31 (1).jpeg» → «Foto 12.42.31 (1)», altrimenti il nome senza estensione. */
export function photoCaption(fileName: string): string {
  const wa = /at (\d{2}\.\d{2}\.\d{2})( \(\d+\))?\.[^.]+$/i.exec(fileName)
  if (wa) return `Foto ${wa[1]}${wa[2] ?? ''}`
  return fileName.replace(PHOTO_FILE, '')
}

export type DocUnit = { id: string; title: string }

/** Titoli delle macro sezioni dal Markdown della lezione: «## 2. Titolo» → { '2': 'Titolo' }. */
export function sectionTitlesFromMarkdown(markdown?: string): Record<string, string> {
  const titles: Record<string, string> = {}
  for (const line of (markdown ?? '').split('\n')) {
    const m = /^##\s+(\d+)\.?\s+(.+?)\s*$/.exec(line)
    if (m && !(m[1] in titles)) titles[m[1]] = m[2]
  }
  return titles
}

/** Tutte le unità del documento in ordine: sezioni «## N. Titolo» e sottounità «### N.M Titolo». */
export function unitsFromMarkdown(markdown?: string): DocUnit[] {
  const units: DocUnit[] = []
  const seen = new Set<string>()
  for (const rawLine of (markdown ?? '').split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    const sub = /^###\s+(\d+(?:\.\d+)+)\.?\s*(.*)$/.exec(line)
    const macro = sub ? null : /^##\s+(\d+)\.\s*(.*)$/.exec(line)
    const match = sub ?? macro
    if (!match) continue
    const id = match[1]
    if (seen.has(id)) continue
    seen.add(id)
    units.push({ id, title: match[2].trim() })
  }
  return units
}

function sectionKey(img: LessonImage, titles: Record<string, string>): { key: string; order: number } {
  if (img.in_document && img.units && img.units.length > 0) {
    const macro = img.units[0].split('.')[0]
    const n = Number.parseInt(macro, 10)
    return { key: titles[macro] ? `${macro}. ${titles[macro]}` : `Sezione ${macro}`, order: Number.isNaN(n) ? 9998 : n }
  }
  if (img.unplaced && !img.in_document) return { key: TO_PLACE_GROUP, order: -1 }
  return { key: NOT_IN_TEXT_GROUP, order: 9999 }
}

export function groupMediaImages(
  images: LessonImage[],
  grouping: MediaGrouping = 'file',
  sectionTitles: Record<string, string> = {},
): MediaGroup[] {
  const map = new Map<string, LessonImage[]>()
  const order = new Map<string, number>()
  for (const img of images) {
    if (grouping === 'section') {
      const { key, order: o } = sectionKey(img, sectionTitles)
      if (!map.has(key)) {
        map.set(key, [])
        order.set(key, o)
      }
      map.get(key)!.push(img)
      continue
    }
    const key = isSinglePhoto(img) ? PHOTOS_GROUP : img.source_name ||
      (img.source === 'web'
        ? 'Dal web'
        : img.source === 'editor' || img.source === 'upload'
          ? "Dall'editor"
          : img.source === 'enrichment'
            ? 'Arricchimento'
            : 'Altre immagini')
    if (!map.has(key)) {
      map.set(key, [])
    }
    map.get(key)!.push(img)
  }

  const entries = [...map.entries()]
  if (grouping === 'section') entries.sort((a, b) => (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0))
  const groups: MediaGroup[] = []
  let runningIndex = 0
  for (const [name, imgs] of entries) {
    const usedCount = imgs.filter((i) => i.in_document).length
    const unplacedCount = imgs.filter((i) => i.unplaced && !i.in_document).length
    const hasForeignSource = imgs.some((i) => Boolean(i.foreign_source))
    groups.push({
      name,
      images: imgs,
      usedCount,
      unplacedCount,
      totalCount: imgs.length,
      flatStartIndex: runningIndex,
      hasForeignSource,
    })
    runningIndex += imgs.length
  }
  return groups
}

export function flashAndScroll(el: HTMLElement | Element) {
  const htmlEl = el as HTMLElement
  let container: HTMLElement | null = htmlEl.closest<HTMLElement>('.rt-panel-container')
  if (!container) {
    let parent = htmlEl.parentElement
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const style = window.getComputedStyle(parent)
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
        container = parent
        break
      }
      parent = parent.parentElement
    }
  }

  if (container) {
    const containerRect = container.getBoundingClientRect()
    const elRect = htmlEl.getBoundingClientRect()
    const offset = (elRect.top + elRect.height / 2) - (containerRect.top + containerRect.height / 2)
    const target = Math.max(0, container.scrollTop + offset)
    if (typeof container.scrollTo === 'function') {
      container.scrollTo({ top: target, behavior: 'smooth' })
    } else {
      container.scrollTop = target
    }
  } else if (typeof htmlEl.scrollIntoView === 'function') {
    htmlEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  htmlEl.classList.add('rt-media-flash')
  const btn = htmlEl.querySelector('button')
  btn?.classList.add('rt-media-flash')
  const onEnd = () => {
    htmlEl.classList.remove('rt-media-flash')
    btn?.classList.remove('rt-media-flash')
    htmlEl.removeEventListener('animationend', onEnd)
    btn?.removeEventListener('animationend', onEnd)
  }
  htmlEl.addEventListener('animationend', onEnd)
  btn?.addEventListener('animationend', onEnd)
}
