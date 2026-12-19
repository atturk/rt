import { AUDIO_EXTENSIONS, MATERIAL_EXTENSIONS } from '@/lib/jobs'

export const ACCEPTED_EXTENSIONS = new Set([
  ...AUDIO_EXTENSIONS,
  ...MATERIAL_EXTENSIONS,
  '.rt',
  '.zip',
])

export const OPENED_ONLY_EXTENSIONS = new Set(['.rtdb', '.rtcal'])

export const MEDIA_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.heic',
  '.gif',
])

export const ENRICHMENT_MEDIA_DRAG_EVENT = 'rt-enrichment-media-drag'
export const ENRICHMENT_MEDIA_DROP_EVENT = 'rt-enrichment-media-drop'
export const LESSON_SOURCES_DROP_EVENT = 'rt-lesson-sources-drop'

export function fileExtension(file: File): string {
  const dot = file.name.lastIndexOf('.')
  return dot !== -1 ? file.name.slice(dot).toLowerCase() : ''
}

export function isLessonSourceFile(file: File): boolean {
  const ext = fileExtension(file)
  return AUDIO_EXTENSIONS.includes(ext) || MATERIAL_EXTENSIONS.includes(ext)
}

export function isOpenedOnlyFile(file: File): boolean {
  return OPENED_ONLY_EXTENSIONS.has(fileExtension(file))
}

export function isLessonDropZoneActive(): boolean {
  if (typeof document === 'undefined') return false
  return !!document.querySelector('[data-lesson-drop-zone]')
}

export function isMediaFile(file: File): boolean {
  const dot = file.name.lastIndexOf('.')
  const ext = dot !== -1 ? file.name.slice(dot).toLowerCase() : ''
  if (MEDIA_EXTENSIONS.has(ext)) return true
  if (file.type === 'application/pdf') return true
  if (file.type.startsWith('image/')) return true
  return false
}

export function isEnrichmentPanelOpen(): boolean {
  if (typeof document === 'undefined') return false
  return !!document.querySelector('[data-testid="enrichment-panel"]')
}

export function isAcceptedFile(file: File): boolean {
  const ext = fileExtension(file)
  return ACCEPTED_EXTENSIONS.has(ext) || OPENED_ONLY_EXTENSIONS.has(ext)
}

export function isMediaOnlyDrag(dt: DataTransfer): boolean {
  const types = Array.from(dt.types ?? [])
  if (!types.includes('Files')) return false

  // Se i file sono già accessibili (es. evento sintetico o Playwright)
  if (dt.files && dt.files.length > 0) {
    const files = Array.from(dt.files)
    return files.length > 0 && files.every(isMediaFile)
  }

  // Altrimenti controlla items
  if (dt.items && dt.items.length > 0) {
    let hasMedia = false
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i]
      if (item.kind !== 'file') return false
      if (item.type) {
        const t = item.type.toLowerCase()
        const isPdf = t === 'application/pdf'
        const isImg = t.startsWith('image/')
        if (isPdf || isImg) {
          hasMedia = true
        } else {
          return false
        }
      }
    }
    return hasMedia
  }

  return false
}

export function hasAcceptedDrag(dt: DataTransfer): boolean {
  const types = Array.from(dt.types ?? [])
  if (!types.includes('Files')) return false

  // Se i file sono già accessibili (es. evento sintetico o Playwright)
  if (dt.files && dt.files.length > 0) {
    return Array.from(dt.files).some(isAcceptedFile)
  }

  // Altrimenti controlla items
  if (dt.items && dt.items.length > 0) {
    let hasFile = false
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i]
      if (item.kind !== 'file') return false
      hasFile = true
      if (item.type) {
        const t = item.type.toLowerCase()
        const isAudio = t.startsWith('audio/')
        const isImage =
          t.startsWith('image/png') ||
          t.startsWith('image/jpeg') ||
          t.startsWith('image/heic')
        const isDoc =
          t === 'application/pdf' ||
          t.includes('wordprocessingml') ||
          t.includes('presentationml') ||
          t === 'text/plain'
        const isZip = t === 'application/zip' || t.includes('zip')
        if (!isAudio && !isImage && !isDoc && !isZip) {
          return false
        }
      }
    }
    return hasFile
  }

  return true
}

export function isExcludedTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element)) return false
  return !!target.closest(
    '[data-file-drop-target], .cm-editor, .cm-content, [data-testid="drop-zone"], [data-testid="chosen-files"]',
  )
}
