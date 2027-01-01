import { Brain, History } from 'lucide-react'
import { Link } from 'react-router'

import { buttonVariants } from '@/components/ui/button-variants'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { lessonsReviewPath } from '@/lib/questionPool'
import { cn } from '@/lib/utils'
import { pluralTypeLabel, typeColorClass } from './questionsPanelUtils'

export function QuestionsOverview({
  lessonId,
  daPorre,
  lastRecallText,
  byType,
  types,
  answersCount,
  onOpenAnswers,
  wide,
}: {
  lessonId: number
  daPorre: number
  lastRecallText: string
  byType: Record<string, number>
  types: { id: string; label: string; plural: string }[]
  answersCount: number
  onOpenAnswers: () => void
  wide: boolean
}) {
  const allTypes = [
    ...types,
    ...(byType._deleted ? [{ id: '_deleted', label: 'Tipo eliminato', plural: 'Tipo eliminato' }] : []),
  ]
  let customIdx = 0
  const segments = allTypes
    .map((t) => {
      const count = byType[t.id] ?? 0
      const isCustom = !['quiz', 'mirata', 'vasta', '_deleted'].includes(t.id)
      const color = typeColorClass(t.id, isCustom ? customIdx++ : 0)
      return { id: t.id, count, color, text: `${count} ${pluralTypeLabel(t.id, count, allTypes)}` }
    })
    .filter((s) => s.count > 0)

  const totalQuestions = segments.reduce((acc, s) => acc + s.count, 0)
  const countLabel = daPorre === 1 ? '1 domanda da porre' : `${daPorre} domande da porre`

  const barAndLegend = segments.length > 0 && (
    <div className={cn('flex flex-col gap-1.5', wide && 'min-w-0 flex-1 max-w-md')}>
      <div
        className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={segments.map((s) => s.text).join(', ')}
        data-testid="questions-type-bar"
      >
        {segments.map((seg) => (
          <Tooltip key={seg.id} content={seg.text}>
            {(props) => (
              <div
                {...props}
                style={{ width: `${(seg.count / totalQuestions) * 100}%` }}
                className={cn('h-full border-r border-background/60 last:border-r-0', seg.color)}
              />
            )}
          </Tooltip>
        ))}
      </div>
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-meta text-muted-foreground"
        data-testid="questions-type-legend"
      >
        {segments.map((seg, idx) => (
          <span key={seg.id} className="inline-flex items-center gap-1.5">
            {idx > 0 && <span aria-hidden>·</span>}
            <span className={cn('size-2 shrink-0 rounded-full', seg.color)} aria-hidden />
            <span>{seg.text}</span>
          </span>
        ))}
      </div>
    </div>
  )

  const actions = (
    <div className="flex shrink-0 items-center gap-1.5">
      {answersCount > 0 && (
        <IconButton label="Risposte" icon={History} onClick={onOpenAnswers} />
      )}
      <Link to={lessonsReviewPath([lessonId])} className={cn(buttonVariants({ size: 'sm' }), 'shrink-0')}>
        <Brain aria-hidden />
        Ripassa
      </Link>
    </div>
  )

  if (wide) {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-4 rounded-lg border bg-muted/40 px-3.5 py-2.5"
        data-testid="questions-overview"
      >
        <div className="min-w-0">
          <p className="text-body font-semibold">{countLabel}</p>
          <p className="text-meta text-muted-foreground">{lastRecallText}</p>
        </div>
        {barAndLegend}
        {actions}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/40 p-3.5" data-testid="questions-overview">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-body font-semibold">{countLabel}</p>
          <p className="text-meta text-muted-foreground">{lastRecallText}</p>
        </div>
        {actions}
      </div>
      {barAndLegend}
    </div>
  )
}
