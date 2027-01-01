import { useMemo } from 'react'

import { useSliderPreference } from './preferences'

export type ReviewOrder = 'scadenza' | 'mescolate' | 'lezione'
/** Come si svolge un ripasso (pannello della pagina Domande). */
export type ReviewOptions = {
  order: ReviewOrder
  /** Domande per ripasso; 0 = tutte. */
  limit: number
  /** Lezione e unità sopra la domanda. */
  origin: boolean
  /** Esiti tutti insieme, finite le risposte. */
  later: boolean
}
export const DEFAULT_REVIEW: ReviewOptions = { order: 'scadenza', limit: 0, origin: true, later: false }

export function useReviewOptions(): [ReviewOptions, (patch: Partial<ReviewOptions>) => void] {
  const [saved, setSaved] = useSliderPreference<Partial<ReviewOptions>>('recall.ripasso', {})
  const options = useMemo(() => ({ ...DEFAULT_REVIEW, ...saved }), [saved])
  return [options, patch => setSaved({ ...options, ...patch })]
}
