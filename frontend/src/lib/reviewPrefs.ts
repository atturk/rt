import { useMemo } from 'react'

import { useSliderPreference } from './preferences'

export type ReviewOrder = 'scadenza' | 'mescolate' | 'lezione'
/** Come si svolge un ripasso (pannello della pagina Domande). */
export type ReviewOptions = {
  order: ReviewOrder
  /** Domande per ripasso; 0 = tutte. */
  limit: number
  /** Domande in scadenza al giorno; 0 = tutte. Non vale per lezioni, unità e domande scelte a mano. */
  daily: number
  /** Lezione e unità sopra la domanda. */
  origin: boolean
  /** Esiti tutti insieme, finite le risposte. */
  later: boolean
}
export const DEFAULT_REVIEW: ReviewOptions = { order: 'scadenza', limit: 0, daily: 20, origin: true, later: false }

/** Quante domande in scadenza si possono ancora porre oggi. */
export const dailyLeft = (daily: number, doneToday: number) => daily ? Math.max(0, daily - doneToday) : Infinity

export function useReviewOptions(): [ReviewOptions, (patch: Partial<ReviewOptions>) => void] {
  const [saved, setSaved] = useSliderPreference<Partial<ReviewOptions>>('recall.ripasso', {})
  const options = useMemo(() => ({ ...DEFAULT_REVIEW, ...saved }), [saved])
  return [options, patch => setSaved({ ...options, ...patch })]
}
