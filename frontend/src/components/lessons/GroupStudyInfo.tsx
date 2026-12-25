import { ChartColumn, Info } from 'lucide-react'
import { useMemo, useState } from 'react'

import { useStudySummary } from '@/api/studySummary'
import { studyDate } from '@/components/study/studyProgress'
import { IconButton } from '@/components/ui/icon-button'
import { Modal } from '@/components/ui/modal'
import type { Lesson } from '@/lib/format'
import { studyTotals } from '@/lib/studyOverview'
import { useClickExpand } from '@/lib/useClickExpand'
import { cn } from '@/lib/utils'

import { Stat, StudyActions, StudyDonut, StudyOverview, UnitsBar } from './StudyOverview'

/**
 * Pulsante «i» accanto al pin del gruppo: un pannello rapido con soli indicatori reali
 * (lezioni finite, unità, domande da fare, ultimo studio) e il riepilogo completo in un popup.
 */
export function GroupStudyInfo({ label, lessons, className }: { label: string; lessons: Lesson[]; className?: string }) {
  const { open, setOpen, ref } = useClickExpand<HTMLDivElement>({ closeOnOutside: true })
  const [full, setFull] = useState(false)
  const totals = useMemo(() => studyTotals(lessons), [lessons])
  // Il riepilogo (prossima unità) si chiede solo quando il pannello è aperto.
  const summary = useStudySummary(lessons.map(lesson => lesson.id), open || full)
  return (
    <div ref={ref} className="relative inline-flex items-center">
      <IconButton icon={Info} label={`Avanzamento di ${label}`} aria-expanded={open} data-testid="group-info"
        className={className} onClick={() => setOpen(value => !value)} />
      {open && (
        <div role="region" aria-label={`Avanzamento di ${label}`} data-testid="group-info-panel"
          className="absolute left-0 top-full z-50 mt-1 flex w-[min(400px,calc(100vw-32px))] flex-col gap-3 rounded-lg border bg-card p-4 normal-case tracking-normal text-foreground shadow-panel">
          <div className="flex items-center gap-3">
            <StudyDonut totals={totals} size={64} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-body font-semibold">{label}</div>
              <div className="text-meta text-muted-foreground">{lessons.length === 1 ? '1 lezione' : `${lessons.length} lezioni`}</div>
              {totals.lastStudy && <div className="text-meta text-muted-foreground">ultimo studio {studyDate(totals.lastStudy)}</div>}
            </div>
            <div className="flex shrink-0 items-center">
              <StudyActions lessons={lessons} summary={summary.data} />
              <IconButton icon={ChartColumn} label="Riepilogo completo" aria-haspopup="dialog" data-testid="group-info-full"
                onClick={() => { setOpen(false); setFull(true) }} />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Stat compact label="Lezioni finite" value={totals.finished} of={totals.lessons} />
            <Stat compact label="Unità apprese" value={totals.learned} of={totals.toStudy} />
            <Stat compact label="Domande" value={totals.pending} suffix="da fare" />
          </div>
          <div>
            <UnitsBar totals={totals} />
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-meta text-muted-foreground">
              <span>{totals.learning} in apprendimento</span>
              <span>{totals.toLearn} da imparare</span>
              {totals.ignored > 0 && <span>{totals.ignored} ignorate</span>}
            </div>
          </div>
        </div>
      )}
      {full && (
        <Modal open onClose={() => setFull(false)} title={label} testId="group-study-overview"
          actions={<div className={cn('flex items-center gap-0.5 rounded-lg bg-muted p-0.5')}><StudyActions lessons={lessons} summary={summary.data} /></div>}
          className="w-[min(720px,calc(100vw-32px))]">
          <div className="mt-4 normal-case tracking-normal"><StudyOverview lessons={lessons} /></div>
        </Modal>
      )}
    </div>
  )
}
