import { useSettings } from '@/api/settings'
import { isSetupIncomplete } from '@/lib/setup'
import { cn } from '@/lib/utils'
import { UPDATE_NOTICE_LABELS, useUpdateNotice } from './useAppUpdate'
import { useComponentNotice } from './useComponentNotice'

/** Pallino di avviso aggiornamento (verde pieno, visibile anche in modalità chiara). */
export function UpdateNoticeDot({ className }: { className?: string }) {
  const { notice } = useUpdateNotice()
  if (!notice) return null
  return (
    <span
      role="img"
      aria-label={UPDATE_NOTICE_LABELS[notice]}
      data-testid="update-notice-dot"
      className={cn('inline-block size-2.5 shrink-0 rounded-full bg-success', className)}
    />
  )
}

/** Pallino di avviso quando almeno un componente necessario non è pronto né in download. */
export function ComponentNoticeDot({ className }: { className?: string }) {
  const { missing, label } = useComponentNotice()
  if (missing.length === 0 || !label) return null
  return (
    <span
      role="img"
      aria-label={label}
      data-testid="component-notice-dot"
      className={cn('inline-block size-2.5 shrink-0 rounded-full bg-success', className)}
    />
  )
}

/** Pallino finché la configurazione guidata non è completa (chiave o modelli mancanti). */
export function SetupNoticeDot({ className }: { className?: string }) {
  const settings = useSettings()
  if (!isSetupIncomplete(settings.data)) return null
  return (
    <span
      role="img"
      aria-label="Configurazione da completare"
      data-testid="setup-notice-dot"
      className={cn('inline-block size-2.5 shrink-0 rounded-full bg-warning', className)}
    />
  )
}
