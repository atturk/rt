import { usePreference } from './preferences'

/** Preferenze della lettura veloce (pref `study.rsvp`, anche in Impostazioni › Aspetto e lettura). */
export type RsvpPreference = {
  wpm: number; orp: 'prima' | 'bilanciata' | 'dopo'; pauseMs: number; comma: boolean
  highlights: boolean; slowHighlights: boolean
  formulaPause: 'adattiva' | 'standard' | 'personalizzata'; formulaMs: number
  step: number; size: number; sound: boolean; clickSound: 'legno' | 'tick' | 'classico'; pitch: number; dyslexic: boolean
  irlen: null | 'pesca' | 'menta' | 'pergamena'; noise: null | 'bianco' | 'rosa' | 'marrone'; noiseVolume: number
  countdown: number
  irlenHighlightWarning: boolean
  zenStatusPinned: boolean
  /** Aperta su una parola selezionata, la lettura parte subito (col conto alla rovescia). */
  autoStartSelection: boolean
  /** In pausa: righe sopra e sotto la parola (0 = fino al bordo). */
  pauseLines: number
  /** Righe nitide prima della sfumatura (PAUSE_SHARP_ALL = nessuna sfumatura). */
  pauseSharp: number
  /** Margine delle righe, in % per lato (0 = automatico, al massimo 640 px di riga). */
  pauseMargin: number
  /** Muro di testo mentre la lettura scorre: opacità in % (0 = nascosto, solo in pausa come prima). */
  liveWall: number
}
export const PAUSE_SHARP_ALL = 7
export const RSVP_DEFAULT: RsvpPreference = { wpm: 300, orp: 'bilanciata', pauseMs: 400, comma: false,
  highlights: true, slowHighlights: false, formulaPause: 'adattiva', formulaMs: 2000, step: 5, size: 60, sound: true, clickSound: 'legno', pitch: 1, dyslexic: false, irlen: null, noise: null, noiseVolume: 0.25, countdown: 3, irlenHighlightWarning: true, zenStatusPinned: true, autoStartSelection: true, pauseLines: 4, pauseSharp: 1, pauseMargin: 0, liveWall: 35 }

/** Evidenziatore dello Studio (pref `study.highlighter`): ultimo colore usato e frecce ← →. */
export type HighlighterPreference = { color: number; arrows: boolean }
export const HIGHLIGHTER_DEFAULT: HighlighterPreference = { color: 0, arrows: true }

/** Valori salvati da una versione precedente possono non avere tutti i campi. */
function usePartial<T extends object>(name: string, fallback: T): [T, (value: T) => void] {
  const [value, set] = usePreference<Partial<T>>(name, fallback)
  return [{ ...fallback, ...value }, set]
}

export const useRsvpPrefs = () => usePartial('study.rsvp', RSVP_DEFAULT)
export const useHighlighterPrefs = () => usePartial('study.highlighter', HIGHLIGHTER_DEFAULT)

/** Modalità zen: valori suoi, separati da Studio e lettura veloce (pref `study.zen`). */
export type ZenPreference = {
  irlen: RsvpPreference['irlen']
  /** Attenua tutto tranne il paragrafo che si sta leggendo. */
  focusParagraph: boolean
  /** Con la barra chiusa spariscono anche stato, bandierina e timer. */
  hideBar: boolean
  mediaOpen: boolean
  board: 'vertical' | 'horizontal'
}
const ZEN_DEFAULT: ZenPreference = { irlen: null, focusParagraph: false, hideBar: false, mediaOpen: false, board: 'vertical' }

/** Irlen e media partono dai valori che prima erano in comune, finché la zen non ha i suoi. */
export function useZenPrefs(): [ZenPreference, (change: Partial<ZenPreference>) => void, () => void] {
  const [saved, set] = usePreference<Partial<ZenPreference>>('study.zen', {})
  const [rsvp] = useRsvpPrefs()
  const [mediaOpen] = usePreference('study.media-aperti', false)
  const value = { ...ZEN_DEFAULT, irlen: rsvp.irlen, mediaOpen, ...saved }
  return [value, (change) => set({ irlen: value.irlen, mediaOpen: value.mediaOpen, ...saved, ...change }), () => set(ZEN_DEFAULT)]
}
