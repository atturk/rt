import { useMemo } from 'react'

import { usePreference } from '@/lib/preferences'
import type { ArchiveSort } from './grouping'

/** Come si vedono i file nell'Archivio. */
export type ArchiveView = { layout: 'elenco' | 'griglia'; thumbs: 'piccole' | 'medie' | 'grandi'; meta: boolean; sort: ArchiveSort; continueFiles: boolean; boards: boolean }
export const DEFAULT_ARCHIVE_VIEW: ArchiveView = { layout: 'elenco', thumbs: 'piccole', meta: true, sort: 'data', continueFiles: true, boards: true }

export function useArchiveView(): [ArchiveView, (patch: Partial<ArchiveView>) => void, () => void] {
  const [saved, setSaved] = usePreference<Partial<ArchiveView> | undefined>('archive.vista', undefined)
  const view = useMemo(() => ({ ...DEFAULT_ARCHIVE_VIEW, ...saved }), [saved])
  return [view, patch => setSaved({ ...view, ...patch }), () => setSaved(undefined)]
}
