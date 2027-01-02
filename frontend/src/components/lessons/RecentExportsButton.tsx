import { History } from 'lucide-react'
import { useEffect } from 'react'

import { useRecentExports } from '@/api/exports'
import { LinkMenuButton } from '@/components/ui/menu'
import { useFileStatus } from '@/lib/fileStatus'
import { recentExportItems } from '@/lib/recentExports'

/** Esportazioni di più lezioni già pronte: compare solo se ce n'è almeno una. */
export function RecentExportsButton({ side }: { side?: 'top' | 'bottom' }) {
  const { kind } = useFileStatus()
  const { data, refetch } = useRecentExports(null)
  useEffect(() => {
    if (kind === 'ready' || kind === 'idle') void refetch()
  }, [kind, refetch])
  if (!data?.length) return null
  return <LinkMenuButton label="Ultime esportazioni" icon={History} side={side} testId="recent-exports" items={recentExportItems(data)} />
}
