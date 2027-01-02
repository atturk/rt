const CLIENT_KEY = 'rt-pagina'

// crypto.randomUUID manca sul tablet in rete locale (http).
export const randomId = () => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)

/** Questa finestra, per distinguerla da quelle degli altri dispositivi: resta la stessa ricaricando la pagina. */
export function pageClient(): string {
  try {
    const saved = sessionStorage.getItem(CLIENT_KEY)
    if (saved) return saved
    const id = randomId()
    sessionStorage.setItem(CLIENT_KEY, id)
    return id
  } catch { return 'senza-memoria' }
}

/** Stati delle unità scelti qui e non ancora salvati: nel frattempo non si rileggono quelli del server. */
export const unsavedStatuses = { count: 0 }
