import { ChevronDown, List } from 'lucide-react'
import { useRef, useState } from 'react'

import { cn } from '@/lib/utils'
import { PointsStepper } from './PointsStepper'

export function PointsBox({
  points,
  onFirstOpen,
}: {
  points: string[]
  onFirstOpen?: () => void
}) {
  const [open, setOpen] = useState(false)
  const openedRef = useRef(false)

  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next && !openedRef.current) {
      openedRef.current = true
      onFirstOpen?.()
    }
  }

  return (
    <div className="rounded-lg border bg-card" data-testid="points-box">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        data-testid="points-box-toggle"
        className="flex w-full items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 text-left text-meta font-medium text-foreground transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex items-center gap-2">
          <List className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>Punti da toccare · {points.length}</span>
        </span>
        <ChevronDown
          className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open && (
        <div className="border-t px-3.5 py-3" data-testid="points-box-content">
          <PointsStepper points={points} statuses={points.map(() => 'neutral')} />
        </div>
      )}
    </div>
  )
}
