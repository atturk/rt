import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * Riquadro sopra la parola a cui si torna dalla lettura veloce: non tocca il testo
 * (evidenziazioni e lettura veloce lo osservano), sfuma e poi si toglie.
 */
export function ReturnMark({ range, onDone }: { range: Range; onDone: () => void }) {
  const [box, setBox] = useState<{ top: number; left: number; width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    // Dopo lo scorrimento dello Studio (stesso commit): coordinate nel documento.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      const rect = range.getBoundingClientRect?.()
      if (!rect || (!rect.width && !rect.height)) { onDone(); return }
      setBox({ top: rect.top + window.scrollY, left: rect.left + window.scrollX, width: rect.width, height: rect.height })
    }) })
    const timer = setTimeout(onDone, 2200)
    return () => { cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [range]) // oxlint-disable-line react-hooks/exhaustive-deps
  if (!box) return null
  return createPortal(
    <div
      aria-hidden
      data-testid="study-return-mark"
      className="rt-return-mark pointer-events-none absolute z-30 rounded-[3px]"
      style={{ top: box.top - 2, left: box.left - 3, width: box.width + 6, height: box.height + 4 }}
    />,
    document.body,
  )
}
