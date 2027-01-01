import { useSyncExternalStore } from 'react'

import { usePreference, useSliderPreference } from './preferences'

/** Font del testo dello Studio: [valore, etichetta, stack CSS]. */
export const STUDY_FONTS = [
  ['sistema', 'Sistema', 'var(--font-sans)'],
  ['seravek', 'Seravek', "Seravek, 'Gill Sans Nova', 'Avenir Next', var(--font-sans)"],
  ['avenir', 'Avenir Next', "'Avenir Next', Avenir, var(--font-sans)"],
  ['georgia', 'Georgia', "Georgia, 'Iowan Old Style', serif"],
  ['dislessia', 'OpenDyslexic', "'OpenDyslexic', var(--font-sans)"],
] as const

export type StudyFont = typeof STUDY_FONTS[number][0]
export const STUDY_FONT_DEFAULT: StudyFont = 'sistema'

function isStudyFont(value: unknown): value is StudyFont {
  return STUDY_FONTS.some(([v]) => v === value)
}

export function studyFontStack(value: string): string {
  return (STUDY_FONTS.find(([v]) => v === value) ?? STUDY_FONTS[0])[2]
}

/** Font scelto per il testo dello Studio (pref condivisa `study.text-font`). */
export function useStudyFont(): [StudyFont, (value: StudyFont) => void] {
  const [value, set] = usePreference<string>('study.text-font', STUDY_FONT_DEFAULT)
  return [isStudyFont(value) ? value : STUDY_FONT_DEFAULT, set]
}

// Font di sistema da misurare: gli altri (stack generico, OpenDyslexic servito dall'app) ci sono sempre.
const MEASURED: Partial<Record<StudyFont, string>> = { seravek: 'Seravek', avenir: 'Avenir Next', georgia: 'Georgia' }

/** Confronta su un canvas la larghezza di un testo col font e col solo fallback; senza canvas risponde true. */
export function fontAvailable(name: string): boolean {
  try {
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx) return true
    const sample = 'mmmmmmmmmmlliWWQ@#0123456789'
    return ['monospace', 'serif', 'sans-serif'].some(base => {
      ctx.font = `72px ${base}`
      const fallback = ctx.measureText(sample).width
      ctx.font = `72px "${name}", ${base}`
      return ctx.measureText(sample).width !== fallback
    })
  } catch { return true }
}

export function studyFontAvailable(value: StudyFont): boolean {
  const name = MEASURED[value]
  return name === undefined || fontAvailable(name)
}

// Dimensione del testo: per dispositivo e per schermata; la cambiano i pannelli e i tasti + e −.
export const STUDY_TEXT_SCALE_KEY = 'rt-device:study-text-scale'
export const ZEN_TEXT_SCALE_KEY = 'rt-device:zen-text-scale'
export const LESSON_TEXT_SCALE_KEY = 'rt-device:lesson-text-scale'
export const STUDY_TEXT_SCALE_MIN = 0.8
export const STUDY_TEXT_SCALE_MAX = 2.0

export function clampStudyTextScale(v: number): number {
  if (!Number.isFinite(v)) return 1
  return Math.min(STUDY_TEXT_SCALE_MAX, Math.max(STUDY_TEXT_SCALE_MIN, Math.round(v * 10) / 10))
}

// Margini: per dispositivo e per schermata (% per lato, null = automatici da --reading-width).
export const ZEN_MARGINS_KEY = 'rt-device:zen-margins'
export const STUDY_MARGINS_KEY = 'rt-device:study-margins'
export const LESSON_MARGINS_KEY = 'rt-device:lesson-margins'
export const ZEN_MARGINS_MIN = 0
export const ZEN_MARGINS_MAX = 35
export type ZenMargins = number | null

export function clampZenMargins(v: number): number {
  if (!Number.isFinite(v)) return ZEN_MARGINS_MIN
  return Math.min(ZEN_MARGINS_MAX, Math.max(ZEN_MARGINS_MIN, Math.round(v)))
}

/** Numero salvato su questo dispositivo; null se manca o non è valido. */
function deviceNumber(key: string, min: number, max: number, format: (v: number) => string) {
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === key) listener() }
    window.addEventListener('storage', onStorage)
    return () => { listeners.delete(listener); window.removeEventListener('storage', onStorage) }
  }
  const read = (): number | null => {
    try {
      const raw = localStorage.getItem(key)
      const value = raw ? Number(raw) : NaN
      return Number.isFinite(value) && value >= min && value <= max ? value : null
    } catch { return null }
  }
  const save = (value: number | null) => {
    try {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, format(value))
    } catch { /* Continua se localStorage non è disponibile. */ }
    listeners.forEach(listener => listener())
  }
  return { subscribe, read, save }
}

const scaleStore = (key: string) => deviceNumber(key, STUDY_TEXT_SCALE_MIN, STUDY_TEXT_SCALE_MAX, v => clampStudyTextScale(v).toFixed(1))
const marginStore = (key: string) => deviceNumber(key, ZEN_MARGINS_MIN, ZEN_MARGINS_MAX, v => String(clampZenMargins(v)))
const studyScale = scaleStore(STUDY_TEXT_SCALE_KEY), zenScale = scaleStore(ZEN_TEXT_SCALE_KEY), lessonScale = scaleStore(LESSON_TEXT_SCALE_KEY)
const studyMargins = marginStore(STUDY_MARGINS_KEY), zenMargins = marginStore(ZEN_MARGINS_KEY), lessonMargins = marginStore(LESSON_MARGINS_KEY)

function useDeviceNumber(store: ReturnType<typeof deviceNumber>): number | null {
  return useSyncExternalStore(store.subscribe, store.read, () => null)
}

export const getSavedStudyTextScale = () => studyScale.read() ?? 1
export const getSavedZenMargins = (): ZenMargins => zenMargins.read()
export const saveZenMargins = (v: ZenMargins) => zenMargins.save(v)

/** La zen parte dai valori dello Studio: quando lo Studio cambia, quelli di prima restano alla zen. */
export function saveStudyTextScale(v: number): void {
  if (zenScale.read() === null) zenScale.save(getSavedStudyTextScale())
  studyScale.save(v)
}

export function useStudyTextScale(): [number, (v: number) => void] {
  return [useDeviceNumber(studyScale) ?? 1, saveStudyTextScale]
}

export function useZenMargins(): [ZenMargins, (v: ZenMargins) => void] {
  return [useDeviceNumber(zenMargins), saveZenMargins]
}

// Interlinea di sempre: 1,75 nello Studio e in zen, 1,7 nella pagina della lezione.
export const LINE_HEIGHT_DEFAULT = 1.75
export const LESSON_LINE_HEIGHT_DEFAULT = 1.7
export const LINE_HEIGHT_MIN = 1.3
export const LINE_HEIGHT_MAX = 2.4

export type TextScreen = 'studio' | 'zen' | 'lezione'
export type ScreenText = {
  scale: number; setScale: (v: number) => void
  margins: ZenMargins; setMargins: (v: ZenMargins) => void
  line: number; setLine: (v: number) => void
  font: StudyFont; setFont: (v: StudyFont) => void
  reset: () => void
}

/**
 * Testo di una schermata: dimensione e margini restano sul dispositivo, interlinea e font
 * seguono l'utente. Finché la zen non ha un valore suo usa quello dello Studio.
 */
export function useScreenText(screen: TextScreen): ScreenText {
  const studioScale = useDeviceNumber(studyScale) ?? 1
  const ownScale = useDeviceNumber(screen === 'lezione' ? lessonScale : zenScale)
  const margins = useDeviceNumber(screen === 'studio' ? studyMargins : screen === 'zen' ? zenMargins : lessonMargins)
  const [studyFont, setStudyFont] = useStudyFont()
  const [zenFont, setZenFont] = usePreference<string | null>('study.zen-font', null)
  const [lessonFont, setLessonFont] = usePreference<string>('lessons.text-font', STUDY_FONT_DEFAULT)
  const lineDefault = screen === 'lezione' ? LESSON_LINE_HEIGHT_DEFAULT : LINE_HEIGHT_DEFAULT
  const [line, setLine] = useSliderPreference<number>(screen === 'studio' ? 'study.text-line' : screen === 'zen' ? 'study.zen-line' : 'lessons.text-line', lineDefault)
  const own = screen === 'zen' ? zenFont ?? studyFont : screen === 'studio' ? studyFont : lessonFont
  const font: StudyFont = isStudyFont(own) ? own : STUDY_FONT_DEFAULT
  const setScale = (v: number) => screen === 'studio' ? saveStudyTextScale(v) : (screen === 'zen' ? zenScale : lessonScale).save(v)
  const setMargins = (v: ZenMargins) => (screen === 'studio' ? studyMargins : screen === 'zen' ? zenMargins : lessonMargins).save(v)
  const setFont = (v: StudyFont) => {
    if (screen === 'zen') setZenFont(v)
    else if (screen === 'lezione') setLessonFont(v)
    else {
      if (zenFont === null) setZenFont(studyFont)
      setStudyFont(v)
    }
  }
  return {
    scale: screen === 'studio' ? studioScale : ownScale ?? (screen === 'zen' ? studioScale : 1),
    setScale, margins, setMargins,
    line: typeof line === 'number' && line >= LINE_HEIGHT_MIN && line <= LINE_HEIGHT_MAX ? line : lineDefault,
    setLine, font, setFont,
    reset: () => { setScale(1); setMargins(null); setLine(lineDefault); setFont(STUDY_FONT_DEFAULT) },
  }
}
