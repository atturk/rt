export const isPageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

export function onVisibilityChange(fn: (hidden: boolean) => void): () => void {
  if (typeof document === 'undefined') return () => {}
  const handler = () => fn(isPageHidden())
  document.addEventListener('visibilitychange', handler)
  return () => document.removeEventListener('visibilitychange', handler)
}
