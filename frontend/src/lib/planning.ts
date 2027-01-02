import { useQueryClient } from '@tanstack/react-query'

import { usePreference } from './preferences'

/** «Abilita pianificazione»: le lezioni da oggi in poi, non finite, stanno nel gruppo «In programma»
 *  e nel calendario le ore future con la lezione non risultano già seguite. */
export function usePlanning(): [boolean, (on: boolean) => void] {
  const client = useQueryClient()
  const [on, setOn] = usePreference('lessons.pianificazione', false)
  // Lo stato delle ore lo calcola RT: si rilegge dopo il salvataggio.
  return [on === true, next => setOn(next, { onSuccess: () => void client.invalidateQueries({ queryKey: ['calendar'] }) })]
}
