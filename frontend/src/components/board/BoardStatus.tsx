import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { BoardStatusView } from './useBoardStatus'

/** Collegamento con il computer; quando ci sono più dispositivi sulla stessa lavagna dice quanti. */
export function BoardStatusDot({ status, devices, large }: BoardStatusView & { large?: boolean }) {
  const text = status === 'online' ? (devices > 1 ? `Collegata · ${devices} dispositivi` : 'Salvata')
    : status === 'connecting' ? 'Mi collego…' : 'Non collegata: le modifiche partono appena torna la connessione'
  return (
    <Tooltip content={text} side="bottom">{(trigger) => (
      <span {...trigger} role="status" tabIndex={0} aria-label={text} data-testid="board-status" data-status={status} data-devices={devices}
        className={cn('inline-flex items-center justify-center gap-1 rounded-md text-[11px] tabular-nums focus-visible:outline-2 focus-visible:outline-ring', large ? 'h-9 min-w-9 px-2 text-[13px]' : 'h-6 min-w-6 px-1')}>
        <i aria-hidden className={cn('size-2 rounded-full', status === 'online' ? 'bg-green-500' : status === 'connecting' ? 'bg-amber-500' : 'bg-red-500')} />
        {devices > 1 && devices}
      </span>
    )}</Tooltip>
  )
}
