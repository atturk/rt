import { History } from 'lucide-react'
import { useEffect } from 'react'

import { useRecentExports } from '@/api/exports'
import { LinkMenuButton } from '@/components/ui/menu'
import { useFileStatus } from '@/lib/fileStatus'
import { recentExportItems } from '@/lib/recentExports'

/** Esportazioni già pronte, di gruppo e delle lezioni indicate: compare solo se ce n'è almeno una. */
export function RecentExportsButton({ side, lessonIds }: { side?: 'top' | 'bottom'; lessonIds?: readonly number[] }) {
  const { kind } = useFileStatus()
  const { data, refetch } = useRecentExports(lessonIds)
  useEffect(() => {
    if (kind === 'ready' || kind === 'idle' || kind === 'done') void refetch()
  }, [kind, refetch])
  if (!data?.length) return null
  return <LinkMenuButton label="Ultime esportazioni" icon={History} side={side} testId="recent-exports" items={recentExportItems(data)} />
}
