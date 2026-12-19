import { useSyncExternalStore } from 'react'

/** Stesso limite di Tailwind (max-md): sotto i 768 px è il layout del telefono. */
const PHONE_QUERY = '(max-width: 767.98px)'
/** Sotto i 900 px i pannelli laterali passano in sovrimpressione e il calendario usa la vista giorno. */
const NARROW_QUERY = '(max-width: 899.98px)'

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => undefined
      const media = window.matchMedia(query)
      media.addEventListener('change', onChange)
      return () => media.removeEventListener('change', onChange)
    },
    () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(query).matches,
    () => false,
  )
}

/**
 * true sul telefono. Serve dove i due layout hanno controlli diversi (barra a icone o schede in
 * basso, Raggruppa o Raggruppa e ordina): se ne monta uno solo, così i nomi accessibili non si
 * ripetono nel DOM.
 */
export function useIsPhone(): boolean {
  return useMediaQuery(PHONE_QUERY)
}

/** true sotto i 900 px: finestra stretta in cui i pannelli affiancati e la griglia settimanale non ci stanno. */
export function useIsNarrow(): boolean {
  return useMediaQuery(NARROW_QUERY)
}
