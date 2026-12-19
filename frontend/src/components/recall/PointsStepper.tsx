import { Check, Minus } from 'lucide-react'

import { cn } from '@/lib/utils'

export type PointStatus = 'neutral' | 'covered' | 'missing' | 'unknown'

function PointCircle({ index, status, compact }: { index: number; status: PointStatus; compact?: boolean }) {
  const size = compact ? 'size-5 text-[11px]' : 'size-6 text-xs'
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full border',
        size,
        status === 'neutral' && 'border-border bg-card text-muted-foreground',
        status === 'covered' && 'border-success bg-success text-background',
        status === 'missing' && 'border-warning bg-card font-semibold text-warning',
        status === 'unknown' && 'border-dashed border-muted-foreground/60 bg-card text-muted-foreground',
      )}
    >
      {status === 'covered' ? (
        <Check className={compact ? 'size-3' : 'size-3.5'} aria-hidden />
      ) : status === 'unknown' ? (
        <Minus className={compact ? 'size-3' : 'size-3.5'} aria-hidden />
      ) : (
        index + 1
      )}
    </span>
  )
}

export function PointsStepper({
  points,
  statuses,
  variant = 'default',
  className,
}: {
  points: string[]
  statuses: PointStatus[]
  variant?: 'default' | 'compact'
  className?: string
}) {
  if (variant === 'compact') {
    return (
      <ol
        className={cn('grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2', className)}
        data-testid="points-stepper"
        data-variant="compact"
      >
        {points.map((point, idx) => {
          const status = statuses[idx] ?? 'neutral'
          return (
            <li
              key={idx}
              className="flex items-start gap-2"
              data-point-index={idx}
              data-point-status={status}
            >
              <PointCircle index={idx} status={status} compact />
              <span
                className={cn(
                  'min-w-0 text-meta leading-snug',
                  status === 'missing' && 'font-semibold text-warning',
                  status === 'unknown' && 'text-muted-foreground',
                  (status === 'covered' || status === 'neutral') && 'text-foreground',
                )}
              >
                {point}
              </span>
            </li>
          )
        })}
      </ol>
    )
  }

  return (
    <ol className={cn('flex flex-col', className)} data-testid="points-stepper" data-variant="default">
      {points.map((point, idx) => {
        const status = statuses[idx] ?? 'neutral'
        const isLast = idx === points.length - 1
        return (
          <li
            key={idx}
            className="flex items-stretch gap-3"
            data-point-index={idx}
            data-point-status={status}
          >
            <div className="flex flex-col items-center">
              <PointCircle index={idx} status={status} />
              {!isLast && <span aria-hidden className="my-1 w-px flex-1 bg-border min-h-3" />}
            </div>
            <span
              className={cn(
                'min-w-0 flex-1 pt-0.5 text-body leading-snug',
                !isLast && 'pb-2.5',
                status === 'missing' && 'font-semibold text-warning',
                status === 'unknown' && 'text-muted-foreground',
                (status === 'covered' || status === 'neutral') && 'text-foreground',
              )}
            >
              {point}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
