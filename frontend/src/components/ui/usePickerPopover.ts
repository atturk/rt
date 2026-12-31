import { useEffect, useId, useRef, useState } from 'react'
import { useMenuPosition } from '@/lib/useMenuPosition'

export function usePickerPopover(matchWidth = false, available = true) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [requested, setOpen] = useState(false)
  const open = requested && available
  const position = useMenuPosition(open, root, panel, 'bottom', { align: 'start', matchWidth })

  useEffect(() => {
    if (!open) return
    let pointerInside = false
    const contains = (target: EventTarget | null) =>
      target instanceof Node && (root.current?.contains(target) || panel.current?.contains(target))
    const onPointerDown = (event: PointerEvent) => {
      pointerInside = Boolean(contains(event.target))
      if (!pointerInside) setOpen(false)
    }
    const onPointerEnd = () => { pointerInside = false }
    // WebKit can move focus to the containing dialog before delivering a button click.
    const onFocus = (event: FocusEvent) => {
      if (!pointerInside && !contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerEnd, true)
    document.addEventListener('pointercancel', onPointerEnd, true)
    document.addEventListener('focusin', onFocus)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerEnd, true)
      document.removeEventListener('pointercancel', onPointerEnd, true)
      document.removeEventListener('focusin', onFocus)
    }
  }, [open])

  const close = (restoreFocus = false) => {
    setOpen(false)
    if (restoreFocus) root.current?.querySelector<HTMLElement>('[data-menu-anchor]')?.focus({ preventScroll: true })
  }

  return { id, root, panel, open, setOpen, close, ...position }
}

export const pickerPanelClass = 'fixed z-[75] max-h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-lg border bg-card p-1.5 text-foreground shadow-panel'
