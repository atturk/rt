import type { RecentExport } from '@/api/exports'
import type { LinkMenuItem } from '@/components/ui/menu'
import { reopenExport } from '@/lib/fileStatus'
import { formatBytes } from '@/lib/jobs'

const SINGLE = { pdf: 'PDF', zip: '.rt', sources: 'fonti', markdown: 'Markdown' }

/** Voci di menu che riaprono le esportazioni già pronte: «Riapri PDF delle 22:14». */
export function recentExportItems(items: RecentExport[] | undefined, now = new Date()): LinkMenuItem[] {
  return (items ?? []).map((item) => {
    const date = new Date(item.created_at)
    const time = date.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
    const what = item.lesson_id != null ? SINGLE[item.format]
      : item.format === 'pdf' ? `${item.files} PDF`
        : item.format === 'markdown' ? `${item.files} Markdown`
          : item.format === 'sources' ? 'fonti'
        : item.files === 1 ? '1 lezione' : `${item.files} lezioni`
    return {
      label: `Riapri ${what} ${date.toDateString() === now.toDateString() ? 'delle' : 'di ieri,'} ${time}`,
      title: `${item.name} · ${formatBytes(item.size)}`,
      testId: `recent-export-${item.id}`,
      onSelect: () => void reopenExport(item),
    }
  })
}
