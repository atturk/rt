import { useCallback, useMemo } from 'react'
import type { SourcesView } from '@/api/sources'
import { usePreference } from '@/lib/preferences'

export function unusedSourcesKey(sourcesView?: SourcesView | null): string {
  if (!sourcesView?.sources) return ''
  return sourcesView.sources
    .filter((s) => !s.usata)
    .map((s) => s.id)
    .sort()
    .join(',')
}

export function useUnusedSourcesDismissed(
  lessonId: number,
  sourcesView?: SourcesView | null,
): { dismissed: boolean; dismiss: () => void } {
  const [saved, setSaved] = usePreference<string | null>(`lesson.unused-dismissed.${lessonId}`, null)
  const key = useMemo(() => unusedSourcesKey(sourcesView), [sourcesView])
  const dismissed = Boolean(sourcesView?.has_unused_sources && key && saved === key)
  const dismiss = useCallback(() => {
    if (key) setSaved(key)
  }, [key, setSaved])
  return { dismissed, dismiss }
}
