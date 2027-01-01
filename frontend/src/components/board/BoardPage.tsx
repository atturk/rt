import { BookOpenText, FileText, Maximize, Minimize } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useParams } from 'react-router'

import { ApiError } from '@/api/client'
import { useEnrichment } from '@/api/enrichment'
import { useLesson } from '@/api/hooks'
import { useStudyLesson } from '@/api/recall'
import { buildEnrichmentViewerItems } from '@/components/lesson/enrichmentView'
import { studyImages } from '@/components/study/studyMedia'
import { IconButton } from '@/components/ui/icon-button'
import { useTheme } from '@/lib/theme'
import { unitBoardMedia, useLessonBoardMedia } from './boardMedia'
import { BoardStatusDot } from './BoardStatus'
import { LazyBoard } from './LazyBoard'
import { useBoardStatus } from './useBoardStatus'

/** Il cambio di unità arriva dalla lavagna; questo serve solo se quel messaggio si perde. */
const UNIT_POLL_MS = 60_000

/** La lavagna a tutto schermo: la pagina aperta dal QR su un altro dispositivo. */
export function BoardPage() {
  const id = Number(useParams().lessonId)
  const navigate = useNavigate()
  // Nella finestra separata la lavagna resta dov'è: Studio e lezione si aprono nella finestra principale.
  const open = (path: string) => void (window.pywebview?.api?.apri_in_rt?.(path) ?? navigate(path))
  const [theme] = useTheme()
  const lesson = useLesson(id)
  const study = useStudyLesson(id, 'always')
  const refetch = study.refetch
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refetch() }, UNIT_POLL_MS)
    return () => clearInterval(timer)
  }, [refetch])
  const enrichment = useEnrichment(id)
  const elements = enrichment.data?.elements
  // L'unità letta per ultima nello Studio, di solito quella aperta sul computer.
  const unit = study.data?.units.reduce<(typeof study.data.units)[number] | undefined>(
    (last, current) => ((current.last_read_at ?? '') > (last?.last_read_at ?? '') ? current : last), undefined) ?? study.data?.units[0]
  const unitMedia = useMemo(() => unit ? unitBoardMedia([
    ...studyImages(id, unit.html ?? '', unit.immagini_sezione),
    ...buildEnrichmentViewerItems(id, (elements ?? []).filter((el) => el.unit_id === unit.id)).items,
  ], unit.id) : [], [id, unit, elements])
  const lessonMedia = useLessonBoardMedia(id, elements)
  const [status, onStatus] = useBoardStatus()
  const [full, setFull] = useState(false)
  useEffect(() => {
    const changed = () => setFull(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])

  // Solo se RT risponde che non c'è: con il computer spento la lavagna aperta resta, con le sue modifiche.
  if (lesson.error instanceof ApiError && lesson.error.status === 404) return <main className="p-8 text-body">Lezione non trovata. <a className="underline" href="/">Torna alle lezioni</a></main>
  // Fuori dal layout: sul telefono la barra in basso coprirebbe gli strumenti.
  return createPortal(
    <main className="fixed inset-0 z-50 overscroll-none pb-[env(safe-area-inset-bottom)]" data-testid="board-page">
      <LazyBoard lessonId={id} theme={theme} mode="page" unitMedia={unitMedia} lessonMedia={lessonMedia} onStatus={onStatus} onUnit={() => void refetch()}
        onOpenUnit={(unitId) => open(`/studio/lezione/${id}?unita=${encodeURIComponent(unitId)}`)}
        topRight={<>
          <BoardStatusDot {...status} large />
          {document.fullscreenEnabled && <IconButton label={full ? 'Esci da schermo intero' : 'Schermo intero'} icon={full ? Minimize : Maximize}
            onClick={() => void (full ? document.exitFullscreen() : document.documentElement.requestFullscreen())} />}
          <IconButton label="Apri lo Studio" icon={BookOpenText} onClick={() => open(`/studio/lezione/${id}`)} />
          <IconButton label="Apri la lezione" icon={FileText} onClick={() => open(`/lezioni/${id}`)} />
        </>} />
    </main>,
    document.body,
  )
}
