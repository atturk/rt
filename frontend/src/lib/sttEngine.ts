import type { Settings } from '@/api/settings'

/** Implementazione del motore «RT» su questo computer, anche se il motore salvato è ancora «custom». */
export function localImpl(t: Settings['transcription']): 'macparakeet' | 'parakeet' {
  if (t.effective_engine === 'macparakeet' || t.effective_engine === 'parakeet') return t.effective_engine
  return t.macparakeet_available ? 'macparakeet' : 'parakeet'
}
