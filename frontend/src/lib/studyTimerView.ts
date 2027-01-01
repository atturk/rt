import { useSliderPreference } from './preferences'

/** Aspetto del timer dell'unità: Studio (con lettura veloce e domande) e zen hanno ognuno il suo. */
export type TimerView = {
  /** Altezza della barra in % di quella di base; 0 = nessuna barra. */
  height: number
  /** Tempo rimasto in numeri. */
  digits: boolean
  place: 'bar' | 'button'
  /** Il pulsante si vede: si spegne solo in zen, dove resta il tasto T. */
  icon: boolean
  /** Il pulsante prende il colore della barra. */
  tint: boolean
}

export const TIMER_HEIGHT_MAX = 125
/** Sotto questa altezza i numeri non stanno nella barra. */
export const TIMER_DIGITS_MIN = 60
const BASE_PX = 20
const DEFAULT: TimerView = { height: 100, digits: true, place: 'bar', icon: true, tint: true }

export const timerFitsDigits = (view: TimerView) => view.height >= TIMER_DIGITS_MIN

/** Altezza in pixel; una barra visibile non scende sotto i 2. */
export const timerBarHeight = (view: TimerView) => view.height > 0 ? Math.max(2, Math.round(BASE_PX * view.height / 100)) : 0

/** Dove possono stare i numeri. */
export const timerPlaces = (view: TimerView): TimerView['place'][] => [...timerFitsDigits(view) ? ['bar' as const] : [], ...view.icon ? ['button' as const] : []]

/** Dove sono i numeri adesso. */
export function timerDigits(view: TimerView): TimerView['place'] | null {
  const places = timerPlaces(view)
  return !view.digits ? null : places.includes(view.place) ? view.place : places[0] ?? null
}

/** I numeri che perdono il posto passano all'altro e ci restano: rialzando la barra (o con l'icona di nuovo accesa) tornano solo se li si rimette. */
export function changeTimerView(view: TimerView, change: Partial<TimerView>): TimerView {
  const next = { ...view, ...change }
  return { ...next, place: timerDigits({ ...next, digits: true }) ?? next.place }
}

export function useTimerView(screen: 'studio' | 'zen'): [TimerView, (change: Partial<TimerView>) => void, () => void] {
  const [saved, save] = useSliderPreference<Partial<TimerView>>(`study.timer-${screen}`, {})
  const view = { ...DEFAULT, ...saved, ...screen === 'studio' && { icon: true } }
  return [view, change => save(changeTimerView(view, change)), () => save(DEFAULT)]
}
