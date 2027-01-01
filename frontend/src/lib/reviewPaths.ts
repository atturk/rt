/** Indirizzi della pagina Domande. A parte: gli indirizzi vecchi li usano nel codice iniziale, che non deve caricare anche filtri e ricerca. */
export const lessonsReviewPath = (ids: readonly number[]) => `/domande?lezioni=${[...new Set(ids)].sort((a, b) => a - b).join(',')}`
export const lessonAnswersPath = (id: number) => `${lessonsReviewPath([id])}&mostra=risposte`
export const chosenReviewPath = (keys: readonly string[]) => `/domande?domande=${encodeURIComponent(keys.join(','))}`
