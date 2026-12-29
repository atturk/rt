import type { ReactNode } from 'react'

/** Barra condivisa da Archivio e selezione dei media. */
export function SelectionBar({ count, children }: { count: string; children: ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label="Selezione"
      className="inline-flex max-w-full flex-wrap items-center justify-center gap-1 rounded-lg border bg-card px-1.5 py-1 shadow-sm"
    >
      <span className="px-2 text-xs text-muted-foreground">{count}</span>
      {children}
    </div>
  )
}
