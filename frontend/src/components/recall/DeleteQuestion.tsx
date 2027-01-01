import { useState, type ReactNode } from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/dialog'
import { CONFIRM_DELETE_PREFERENCE, usePreference } from '@/lib/preferences'

/**
 * Eliminazione di una o più domande con la stessa conferma ovunque. «Non chiedere più» la spegne:
 * si riaccende dal pannello della pagina Domande.
 */
export function useConfirmQuestionDelete(): {
  confirmDelete: (count: number, run: () => void) => void
  deleteDialog: ReactNode
} {
  const [confirm, setConfirm] = usePreference(CONFIRM_DELETE_PREFERENCE, true)
  const [pending, setPending] = useState<{ count: number; run: () => void } | null>(null)
  const [dontAsk, setDontAsk] = useState(false)
  const close = () => {
    setPending(null)
    setDontAsk(false)
  }
  return {
    confirmDelete: (count, run) => {
      if (confirm === false) run()
      else setPending({ count, run })
    },
    deleteDialog: (
      <ConfirmDialog
        open={pending !== null}
        title={pending && pending.count > 1 ? `Eliminare ${pending.count} domande?` : 'Eliminare la domanda?'}
        confirmLabel="Elimina"
        onCancel={close}
        onConfirm={() => {
          if (dontAsk) setConfirm(false)
          pending?.run()
          close()
        }}
      >
        <p>Si eliminano anche le risposte date.</p>
        <label className="mt-4 flex w-fit cursor-pointer items-center gap-2.5">
          <Checkbox label="Non chiedere più" checked={dontAsk} onChange={setDontAsk} />
          <span aria-hidden>Non chiedere più</span>
        </label>
      </ConfirmDialog>
    ),
  }
}
