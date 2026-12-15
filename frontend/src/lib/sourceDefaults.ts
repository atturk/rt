import { FileImage, GitMerge, Image, Layers, Navigation, Type, type LucideIcon } from 'lucide-react'

import { textOnly, type Extraction, type SourceOptions } from '@/api/archive'
import { usePreference } from './preferences'

export type SourceKind = 'slide' | 'testo' | 'immagine'
export type SourceDefault = { estrai: Extraction; uso: 'contesto' | 'integra' }
export type SourceDefaults = Record<SourceKind, SourceDefault>

/** Slide e immagini: testo e immagini; testi (PDF verticali, Word, TXT, MD): solo testo. Sempre Contesto. */
export const SOURCE_DEFAULTS: SourceDefaults = {
  slide: { estrai: 'immagini', uso: 'contesto' },
  testo: { estrai: 'testo', uso: 'contesto' },
  immagine: { estrai: 'immagini', uso: 'contesto' },
}

export const isImageName = (name: string) => /\.(png|jpe?g|heic|webp|gif)$/i.test(name)
export const hasPages = (name: string) => /\.(pdf|pptx)$/i.test(name)

/** Che tipo di fonte è: per i PDF decide l'orientamento (estrai predefinito dal server). */
export function sourceKind(name: string, inspected?: Extraction | null): SourceKind {
  if (textOnly(name)) return 'testo'
  if (isImageName(name)) return 'immagine'
  if (/\.pdf$/i.test(name)) return inspected === 'testo' ? 'testo' : 'slide'
  return 'slide'
}

export function defaultOptions(name: string, defaults: SourceDefaults, inspected?: Extraction | null): SourceOptions {
  const chosen = defaults[sourceKind(name, inspected)]
  const estrai = textOnly(name) ? 'testo' : chosen.estrai
  return { estrai, uso: estrai === 'solo_immagini' ? 'contesto' : chosen.uso, pagine: null }
}

export function useSourceDefaults(): [SourceDefaults, (value: SourceDefaults) => void] {
  const [stored, set] = usePreference<Partial<SourceDefaults>>('sources.defaults', SOURCE_DEFAULTS)
  return [{ ...SOURCE_DEFAULTS, ...stored }, set]
}

export type Uso = NonNullable<SourceOptions['uso']>
export type Reasons<T extends string> = Partial<Record<T, string | null>>

export const EXTRACTIONS: [Extraction, LucideIcon, string][] = [
  ['testo', Type, 'Testo'],
  ['immagini', FileImage, 'Testo e immagini'],
  ['solo_immagini', Image, 'Solo immagini'],
]
export const USES: [Uso, LucideIcon, string][] = [
  ['guida', Navigation, 'Guida'],
  ['contesto', Layers, 'Contesto'],
  ['integra', GitMerge, 'Integra'],
]
/** "1-10" → [1, 10]; null = tutte. */
export function pageRange(value: string | number[] | null | undefined): [number, number] | null {
  if (value == null || value === '') return null
  const numbers = Array.isArray(value) ? value : value.split(/[^0-9]+/).filter(Boolean).map(Number)
  return numbers.length ? [Math.min(...numbers), Math.max(...numbers)] : null
}

export type GuideCandidate = {
  name: string
  size?: number
  estrai?: Extraction | null
  pagine_totali?: number | null
}

function pickLongestGuide(candidates: GuideCandidate[]): GuideCandidate | null {
  if (candidates.length === 0) return null
  let best = candidates[0]
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i]
    const bestPages = best.pagine_totali ?? null
    const curPages = candidate.pagine_totali ?? null
    if (bestPages !== null && curPages !== null) {
      if (curPages > bestPages) best = candidate
    } else if (curPages !== null && bestPages === null) {
      best = candidate
    } else if (bestPages === null && curPages === null) {
      if ((candidate.size ?? 0) > (best.size ?? 0)) best = candidate
    }
  }
  return best
}

/** Guida predefinita senza audio: testi (DOCX/TXT/MD) più lunghi, poi PDF/PPTX più lunghi, poi prima immagine. */
export function defaultGuide(items: GuideCandidate[]): string | null {
  const eligible = items.filter((item) => item.estrai !== 'solo_immagini')
  if (eligible.length === 0) return null
  const texts = eligible.filter((item) => textOnly(item.name))
  if (texts.length > 0) return pickLongestGuide(texts)?.name ?? null
  const paged = eligible.filter((item) => hasPages(item.name))
  if (paged.length > 0) return pickLongestGuide(paged)?.name ?? null
  return eligible[0]?.name ?? null
}

/** Perché un pulsante delle fonti non è disponibile. */
export function sourceReasons({ name, options, hasAudio, isGuide }: { name: string; options: SourceOptions; hasAudio: boolean; isGuide: boolean }) {
  const onlyText = textOnly(name) ? 'Solo testo per Word, TXT e MD' : null
  const keepGuide = isGuide ? 'Serve una guida: scegline un’altra' : null
  return {
    extract: { immagini: onlyText, solo_immagini: onlyText || (isGuide ? 'La guida ha bisogno del testo' : null) } as Reasons<Extraction>,
    use: { guida: hasAudio ? 'Con una registrazione la guida è l’audio' : null, contesto: keepGuide, integra: keepGuide } as Reasons<Uso>,
    off: options.estrai === 'solo_immagini' ? 'Solo immagini: nessun testo da usare' : null,
  }
}

export type SelectionItem = { name: string; options: SourceOptions }
export type SelectionContext = { hasAudio: boolean; primaryMaterialName: string | null }

/** Unisce i motivi di indisponibilità su uno o più materiali selezionati. */
export function selectionReasons(items: SelectionItem[], ctx: SelectionContext) {
  if (items.length === 1) {
    const only = items[0]
    const reasons = sourceReasons({
      name: only.name,
      options: only.options,
      hasAudio: ctx.hasAudio,
      isGuide: only.name === ctx.primaryMaterialName,
    })
    return {
      ...reasons,
      extractGroup: null as string | null,
      showPages: hasPages(only.name) && !textOnly(only.name),
    }
  }

  const hasText = items.some((item) => textOnly(item.name))
  const hasNonText = items.some((item) => !textOnly(item.name))
  const extractGroup = hasText && hasNonText ? 'Word, TXT e MD hanno solo testo: selezionali a parte' : null

  const extract: Reasons<Extraction> = {}
  if (extractGroup) {
    extract.testo = extractGroup
    extract.immagini = extractGroup
    extract.solo_immagini = extractGroup
  } else {
    for (const item of items) {
      const itemReasons = sourceReasons({
        name: item.name,
        options: item.options,
        hasAudio: ctx.hasAudio,
        isGuide: item.name === ctx.primaryMaterialName,
      }).extract
      for (const key of ['testo', 'immagini', 'solo_immagini'] as const) {
        if (!extract[key] && itemReasons[key]) extract[key] = itemReasons[key]
      }
    }
  }

  const hasGuide = ctx.primaryMaterialName != null && items.some((item) => item.name === ctx.primaryMaterialName)
  const keepGuide = hasGuide ? 'C’è la guida nella selezione: scegline un’altra prima' : null
  const use: Reasons<Uso> = {
    guida: ctx.hasAudio
      ? 'Con una registrazione la guida è l’audio'
      : items.length > 1
        ? 'La guida è una sola: seleziona un solo file'
        : null,
    contesto: keepGuide,
    integra: keepGuide,
  }
  const off = items.length > 0 && items.every((item) => item.options.estrai === 'solo_immagini')
    ? 'Solo immagini: nessun testo da usare'
    : null

  return {
    extract,
    extractGroup,
    use,
    off,
    showPages: false,
  }
}
