import { useCallback, useEffect, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router'

/** `?impostazioni=1`: la ricerca delle Impostazioni porta qui col pannello già aperto. */
export const SCREEN_PANEL_PARAM = 'impostazioni'

/** Pannello delle impostazioni di una schermata: chiuso all'ingresso, salvo arrivarci dalla ricerca. */
export function useScreenPanel(): [boolean, (open: boolean) => void] {
  const [params, setParams] = useSearchParams()
  const { state } = useLocation()
  const requested = params.has(SCREEN_PANEL_PARAM)
  const [open, setOpen] = useState(requested)
  useEffect(() => {
    if (!requested) return
    // oxlint-disable-next-line react/set-state-in-effect
    setOpen(true)
    setParams(previous => {
      const next = new URLSearchParams(previous)
      next.delete(SCREEN_PANEL_PARAM)
      return next
    }, { replace: true, state })
  }, [requested, setParams, state])
  return [open, useCallback((next: boolean) => setOpen(next), [])]
}
