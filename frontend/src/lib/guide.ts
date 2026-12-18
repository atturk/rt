import type { NavigateFunction } from 'react-router'

/** Costruisce il percorso React Router per la guida, nella rotta /guida o /aiuto. */
export function guidePath(percorso = '', base: '/guida' | '/aiuto' = '/guida'): string {
  const clean = percorso.replace(/^\/+/, '')
  if (!clean) return base
  if (clean.startsWith('?') || clean.startsWith('#')) return `${base}${clean}`
  return `${base}/${clean}`
}

/** Apre la guida nella finestra separata su desktop (pywebview), o naviga a /guida nel browser. */
export function openGuide(percorso = '', navigate?: NavigateFunction): void {
  const apriGuida = typeof window !== 'undefined' ? window.pywebview?.api?.apri_guida : undefined
  if (apriGuida) {
    void Promise.resolve(apriGuida(percorso)).catch(() => {})
    return
  }
  const target = guidePath(percorso, '/guida')
  if (navigate) {
    navigate(target)
  } else if (typeof window !== 'undefined' && window.rtNavigate) {
    window.rtNavigate(target)
  }
}
