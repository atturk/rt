import { Navigate, Outlet, useLocation } from 'react-router'

import { useSettings } from '@/api/settings'

export const SETUP_PATH = '/impostazioni/configurazione'

/** Se il backend segnala un passo obbligatorio mancante (setup_required) ogni pagina porta alla
 * configurazione guidata (le impostazioni restano raggiungibili). Finché le impostazioni stanno
 * caricando mostra il caricamento invece di disegnare le Lezioni vuote.
 * Sta fuori da settings.tsx perché avvolge ogni pagina: le impostazioni si caricano a parte. */
export function SetupGate() {
  const settings = useSettings()
  const location = useLocation()
  const bypass = location.pathname.startsWith('/impostazioni') || location.pathname.endsWith('/stampa')
  if (!bypass && settings.isLoading) {
    return (
      <p className="p-8 text-sm text-muted-foreground" role="status" aria-busy="true">
        Carico…
      </p>
    )
  }
  if (settings.data?.setup_required && !bypass) {
    return <Navigate to={SETUP_PATH} replace />
  }
  return <Outlet />
}
