import type { ComponentProps, ReactNode } from 'react'

import { Tooltip } from '@/components/ui/tooltip'

/** Pulsante a icona nello stile di Excalidraw, con il suggerimento di RT. */
export function BoardButton({ label, icon, ...props }: { label: string; icon: ReactNode } & Omit<ComponentProps<'button'>, 'aria-label' | 'children'>) {
  return (
    <Tooltip content={label} side="bottom" describe={false}>
      {(tip) => <button type="button" className="rt-board-icon" aria-label={label} {...props} {...tip}>{icon}</button>}
    </Tooltip>
  )
}
