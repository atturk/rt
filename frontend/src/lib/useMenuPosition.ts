import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'

/** Il menu segue il pulsante anche nei pannelli scorrevoli, fuori dai loro ritagli. */
export function useMenuPosition(
  open: boolean,
  root: RefObject<HTMLDivElement | null>,
  menu: RefObject<HTMLDivElement | null>,
  side: 'top' | 'bottom' = 'bottom',
  { align = 'end', matchWidth = false }: { align?: 'start' | 'end'; matchWidth?: boolean } = {},
) {
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  const [host, setHost] = useState<Element>(document.body)
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      setHost(root.current?.closest('dialog, [data-picker-host]') ?? document.body)
      const button = root.current?.querySelector('[data-menu-anchor], button[aria-haspopup]')
      const bubble = menu.current
      if (!button || !bubble) return
      const anchor = button.getBoundingClientRect()
      const margin = 8
      // Dentro un pannello marcato data-menu-bounds il menu non ne esce (non copre il testo accanto).
      const box = root.current?.closest('[data-menu-bounds]')?.getBoundingClientRect()
      const minLeft = box ? Math.max(margin, box.left + margin) : margin
      const maxRight = box ? Math.min(window.innerWidth - margin, box.right - margin) : window.innerWidth - margin
      const maxWidth = Math.max(0, maxRight - minLeft)
      const minWidth = matchWidth ? Math.min(anchor.width, maxWidth) : 0
      const width = Math.min(maxWidth, Math.max(minWidth, bubble.offsetWidth))
      const height = bubble.offsetHeight
      const above = anchor.top - 6 - height
      const below = anchor.bottom + 6
      const fitsAbove = above >= margin
      const fitsBelow = below + height <= window.innerHeight - margin
      const top = side === 'top' ? (fitsAbove || !fitsBelow ? above : below) : (fitsBelow || !fitsAbove ? below : above)
      setStyle({
        top: Math.max(margin, Math.min(top, window.innerHeight - height - margin)),
        left: Math.max(minLeft, Math.min(align === 'start' ? anchor.left : anchor.right - width, maxRight - width)),
        ...(box || matchWidth ? { maxWidth } : {}),
        ...(matchWidth ? { minWidth } : {}),
      })
    }
    place()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    if (menu.current) observer?.observe(menu.current)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [open, root, menu, side, host, align, matchWidth])
  return { style, host }
}

