import type { CSSProperties } from 'react'

import { usePreference } from '@/lib/preferences'
import { studyFontStack, useScreenText } from '@/lib/studyText'

export type LessonImages = 'intere' | 'ridotte' | 'nascoste'

export const useLessonMinutes = () => usePreference('lessons.minuto-sotto-titoli', true)
export const useLessonStatuses = () => usePreference('lessons.stato-sui-titoli', false)
export const useLessonImages = () => usePreference<LessonImages>('lessons.immagini', 'intere')

/** Attributi e variabili CSS del documento (index.css, `.rt-lesson-text`) secondo le impostazioni. */
export function useLessonTextProps() {
  const text = useScreenText('lezione')
  const [minutes] = useLessonMinutes()
  const [images] = useLessonImages()
  return {
    wide: text.margins !== null,
    margins: text.margins === null ? undefined : { '--lesson-margin': `${text.margins}%` } as CSSProperties,
    document: {
      className: 'rt-lesson-text',
      'data-minutes': minutes ? undefined : 'nascosti',
      'data-images': images === 'intere' ? undefined : images,
      style: { '--lesson-scale': text.scale, '--lesson-line': text.line, '--lesson-font': studyFontStack(text.font) } as CSSProperties,
    },
  }
}
