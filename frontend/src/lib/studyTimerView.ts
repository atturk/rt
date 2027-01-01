import { useSliderPreference } from './preferences'

/** Aspetto del timer dell'unità: Studio (con lettura veloce e domande) e zen hanno ognuno il suo. */
export type TimerView = {
  /** Altezza della barra in % di quella di base; 0 = nessuna barra. */
  height: number
  /** Tempo rimasto in numeri. */
  digits: boolean
  place: 'bar' | 'button'
}

export const TIMER_HEIGHT_MAX = 125
/** Sotto questa altezza i numeri non stanno nella barra. */
export const TIMER_DIGITS_MIN = 60
const BASE_PX = 20
const DEFAULT: TimerView = { height: 100, digits: true, place: 'bar' }

export const timerFitsDigits = (view: TimerView) => view.height >= TIMER_DIGITS_MIN

/** Altezza in pixel; una barra visibile non scende sotto i 2. */
export const timerBarHeight = (view: TimerView) => view.height > 0 ? Math.max(2, Math.round(BASE_PX * view.height / 100)) : 0

/** Dove sono i numeri adesso. */
export const timerDigits = (view: TimerView): TimerView['place'] | null =>
  !view.digits ? null : view.place === 'bar' && timerFitsDigits(view) ? 'bar' : 'button'

/** Abbassando la barra i numeri passano al pulsante e ci restano: rialzandola tornano solo se li si rimette. */
export function changeTimerView(view: TimerView, change: Partial<TimerView>): TimerView {
  const next = { ...view, ...change }
  return timerFitsDigits(next) ? next : { ...next, place: 'button' }
}

export function useTimerView(screen: 'studio' | 'zen'): [TimerView, (change: Partial<TimerView>) => void, () => void] {
  const [saved, save] = useSliderPreference<Partial<TimerView>>(`study.timer-${screen}`, {})
  const view = { ...DEFAULT, ...saved }
  return [view, change => save(changeTimerView(view, change)), () => save(DEFAULT)]
}
