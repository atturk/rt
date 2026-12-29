import { Wand2 } from 'lucide-react'
import { Link } from 'react-router'

import { useSettings } from '@/api/settings'
import { buttonVariants } from '@/components/ui/button-variants'
import { isSetupIncomplete } from '@/lib/setup'
import { cn } from '@/lib/utils'
import { SETUP_PATH } from '@/routes/setupGate'

/** Avviso con il pulsante che riapre la configurazione guidata finché mancano chiave o modelli
 * (dopo «Configura dopo» era raggiungibile solo da Impostazioni › Info e aggiornamenti). */
export function SetupIncompleteNotice({ text, className }: { text: string; className?: string }) {
  const settings = useSettings()
  if (!isSetupIncomplete(settings.data)) return null
  return (
    <div
      role="status"
      data-testid="setup-incomplete"
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-warning-soft px-3 py-2.5 text-sm text-warning', className)}
    >
      <p className="min-w-0 flex-1 basis-64">{text}</p>
      <Link to={SETUP_PATH} className={cn(buttonVariants({ size: 'sm' }), 'min-h-(--control-size) max-w-full whitespace-normal text-center')} data-testid="setup-incomplete-link">
        <Wand2 className="size-4" aria-hidden />
        Completa la configurazione
      </Link>
    </div>
  )
}
