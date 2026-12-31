import { useQuery } from '@tanstack/react-query'
import { PenLine } from 'lucide-react'
import { Link } from 'react-router'

import { api, unwrap } from '@/api/client'
import { useTheme } from '@/lib/theme'
import { boardKey } from './boardMedia'
import type { ExcalidrawElement } from './types'

/** La lavagna in cima al pannello Arricchimento: anteprima se c'è qualcosa, altrimenti solo il pulsante. */
export function BoardPreview({ lessonId }: { lessonId: number }) {
  const [theme] = useTheme()
  const board = useQuery({
    queryKey: boardKey(lessonId), staleTime: 0,
    queryFn: () => unwrap(api.GET('/api/v1/lessons/{lesson_id}/board', { params: { path: { lesson_id: lessonId } } })),
  })
  const elements = (board.data?.elements ?? []).filter((e) => !e.isDeleted) as unknown as ExcalidrawElement[]
  const version = elements.reduce((sum, e) => sum + e.version, 0)
  const picture = useQuery({
    queryKey: [...boardKey(lessonId), 'anteprima', elements.length, version, board.data?.background ?? null, theme],
    enabled: elements.length > 0, staleTime: Infinity, gcTime: 60_000, retry: false,
    queryFn: async () => (await import('./preview')).drawPreview(lessonId, elements, board.data?.background ?? '#ffffff', theme === 'dark'),
  })
  return (
    <Link to={`/lavagna/${lessonId}`} data-testid="board-preview" className="group flex flex-col overflow-hidden rounded-md border hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      <span className="flex items-center gap-3 px-3 py-3">
        <PenLine size={18} className="shrink-0" aria-hidden />
        <span className="text-body font-medium">Lavagna</span>
      </span>
      {picture.data && <img src={picture.data} alt="Anteprima della lavagna" className="max-h-56 w-full border-t bg-white object-contain dark:bg-[#121212]" />}
    </Link>
  )
}
