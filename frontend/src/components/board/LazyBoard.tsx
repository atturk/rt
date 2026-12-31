import { lazy, Suspense } from 'react'

import { trackChunk } from '@/lib/chunkLoading'
import type { BoardProps } from './Board'

/** Excalidraw pesa più di tutto il resto di RT: si scarica solo aprendo una lavagna. */
const Board = lazy(async () => {
  const module = await trackChunk(import('./Board'))
  // Pezzo non arrivato: main.tsx sta ricaricando la pagina.
  return module ?? new Promise<never>(() => {})
})

export function LazyBoard(props: BoardProps) {
  return (
    <Suspense fallback={<p role="status" className="grid h-full place-items-center text-body text-muted-foreground">Carico la lavagna…</p>}>
      <Board key={props.lessonId} {...props} />
    </Suspense>
  )
}
