import { useQuery } from '@tanstack/react-query'
import { Monitor, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { api, unwrap } from '@/api/client'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { isPageHidden, onVisibilityChange } from '@/lib/visibility'
import { cn } from '@/lib/utils'

const CLIENT = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)

/** La lezione mostrata da una pagina: testo, Studio o lavagna. */
const lessonIn = (path: string) => Number(/^\/(?:lezioni|studio\/lezione|lavagna)\/(\d+)/.exec(path)?.[1]) || null

/** Il numero cresce a ogni avviso: uno che arriva dopo quello di uscita non conta più. */
let seq = 0
const report = (lessonId: number | null, active = false, open = true) => void api.PUT('/api/v1/computer/lesson', {
  body: { client: CLIENT, lesson_id: lessonId, seq: ++seq, active, open }, keepalive: !open, signal: AbortSignal.timeout(5000),
}).catch(() => {})

/**
 * Sul computer dice a RT quale lezione è aperta; sugli altri dispositivi propone la lavagna di quella
 * lezione. Chi è il computer lo decide il server. Gli avvisi arrivano dal canale live (liveUpdates.ts),
 * che a ogni ricollegamento fa anche ripetere al computer la sua lezione.
 */
export default function ComputerLesson() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ['computer'],
    queryFn: () => unwrap(api.GET('/api/v1/computer/lesson')),
    retry: false,
  })
  const here = data?.here
  const shown = lessonIn(pathname)

  useEffect(() => {
    if (here) report(shown)
  }, [here, shown, dataUpdatedAt])
  useEffect(() => {
    if (!here) return
    const again = () => { if (!isPageHidden()) report(shown, true) }
    const leave = () => report(null, false, false)
    const stop = onVisibilityChange(again)
    window.addEventListener('focus', again)
    window.addEventListener('pagehide', leave)
    return () => {
      stop()
      window.removeEventListener('focus', again)
      window.removeEventListener('pagehide', leave)
    }
  }, [here, shown])

  const lesson = data?.lesson
  const [closed, setClosed] = useState<number | null>(null)
  // Chiusa vale finché sul computer resta quella lezione.
  if (data && closed !== null && closed !== lesson?.id) setClosed(null)
  const change = pathname.startsWith('/lavagna/')
  // Nella lavagna o nello Studio di quella lezione non c'è niente da proporre.
  if (!lesson || closed === lesson.id || (shown === lesson.id && !pathname.startsWith('/lezioni/'))) return null
  return (
    <aside aria-label="Lezione aperta sul computer" data-testid="computer-lesson"
      className={cn('fixed left-1/2 z-[60] flex w-max max-w-[min(560px,calc(100vw-24px))] -translate-x-1/2 items-center gap-3 rounded-xl border bg-card py-2 pl-3.5 pr-2 text-foreground shadow-panel',
        // In basso al centro, sopra la navigazione del telefono; sulla lavagna stretta sopra menu e annulla.
        'bottom-[calc(16px+env(safe-area-inset-bottom))] max-md:bottom-[calc(76px+env(safe-area-inset-bottom))]',
        change && 'max-lg:bottom-[calc(76px+env(safe-area-inset-bottom))]')}>
      <Monitor className="size-[18px] shrink-0 stroke-[1.7] text-muted-foreground" aria-hidden />
      <div role="status" className="min-w-0 flex-1">
        <p className="text-meta text-muted-foreground">{change ? 'Ora sul computer' : 'Aperta sul computer'}</p>
        <p className="truncate text-[13px] font-medium">{lesson.title}</p>
      </div>
      <Button size="sm" className="shrink-0" onClick={() => navigate(`/lavagna/${lesson.id}`)}>{change ? 'Cambia lavagna' : 'Apri la lavagna'}</Button>
      <IconButton label="Chiudi" icon={X} side="top" onClick={() => setClosed(lesson.id)} />
    </aside>
  )
}
