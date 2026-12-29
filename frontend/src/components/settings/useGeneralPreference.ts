import { useMutation, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '@/api/client'
import { type Settings } from '@/api/settings'

type Preferences = NonNullable<Settings['preferences']>

/** Salva solo il controllo cambiato. */
export function useGeneralPreference() {
  const client = useQueryClient()
  return useMutation({
    scope: { id: 'general-preferences' },
    mutationFn: (change: Partial<Preferences>) =>
      // I valori predefiniti risultano obbligatori nel tipo generato. Il server salva i campi ricevuti.
      unwrap(api.PUT('/api/v1/settings/preferences', { body: change as Preferences })),
    onSuccess: settings => { client.setQueryData(['settings'], settings) },
  })
}
