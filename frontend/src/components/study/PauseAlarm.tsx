import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { planKeys } from '@/api/studySessions'
import { PAUSE_EVENT, playPauseEnd, rememberPause, runningPause } from '@/lib/pauseAlarm'
import { usePreference } from '@/lib/preferences'

/** Suono di fine pausa in qualunque pagina di RT (Impostazioni › Studio › Sessioni e pause). */
export function PauseAlarm() {
  const [sound] = usePreference('study.pausa-suono', true)
  const [pause, setPause] = useState(runningPause)
  const client = useQueryClient()
  useEffect(() => {
    const sync = () => setPause(runningPause())
    window.addEventListener(PAUSE_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener(PAUSE_EVENT, sync); window.removeEventListener('storage', sync) }
  }, [])
  useEffect(() => {
    if (!pause) return
    const wait = new Date(pause.endsAt).getTime() - Date.now()
    const ring = () => {
      // Una pausa finita da più di un minuto (RT chiuso o Mac in stop): niente suono in ritardo.
      if (sound && Date.now() - new Date(pause.endsAt).getTime() < 60_000) playPauseEnd()
      rememberPause(null)
      void client.invalidateQueries({ queryKey: planKeys.lesson(pause.lessonId) })
    }
    if (wait <= 0) { ring(); return }
    const timer = setTimeout(ring, Math.min(wait, 2_147_000_000))
    return () => clearTimeout(timer)
  }, [pause, sound, client])
  return null
}
