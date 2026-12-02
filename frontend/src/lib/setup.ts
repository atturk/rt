import type { Settings } from '@/api/settings'

/** Fasi senza le quali una lezione nuova non arriva al testo rielaborato. */
const CORE_PHASES = ['outline', 'rewrite', 'review'] as const

/** Vero se manca la chiave (nessuna connessione con una chiave salvata) o il modello di una fase
 * principale: dopo «Configura dopo» l'utente resta qui finché non completa la configurazione. */
export function isSetupIncomplete(settings: Pick<Settings, 'connections' | 'phases'> | undefined): boolean {
  if (!settings) return false
  // Una connessione senza chiavi (es. un server locale compatibile OpenAI) vale come pronta.
  const hasKey = (settings.connections ?? []).some((c) => (c.credentials ?? []).length === 0 || c.credentials.some((k) => k.set))
  if (!hasKey) return true
  const phases = settings.phases ?? []
  return CORE_PHASES.some((job) => {
    const phase = phases.find((p) => p.job === job)
    return !phase || !phase.model || !phase.connection
  })
}
