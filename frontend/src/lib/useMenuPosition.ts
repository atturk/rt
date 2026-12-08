import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'

/** Il menu segue il pulsante anche nei pannelli scorrevoli, fuori dai loro ritagli. */
export function useMenuPosition(open: boolean, root: RefObject<HTMLDivElement | null>, menu: RefObject<HTMLDivElement | null>, side: 'top' | 'bottom' = 'bottom') {
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  const [host, setHost] = useState<Element>(document.body)
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      setHost(root.current?.closest('dialog') ?? document.body)
      const button = root.current?.querySelector('button[aria-haspopup]')
      const bubble = menu.current
      if (!button || !bubble) return
      const anchor = button.getBoundingClientRect()
      const margin = 8
      // Dentro un pannello marcato data-menu-bounds il menu non ne esce (non copre il testo accanto).
      const box = root.current?.closest('[data-menu-bounds]')?.getBoundingClientRect()
      const minLeft = box ? Math.max(margin, box.left + margin) : margin
      const maxRight = box ? Math.min(window.innerWidth - margin, box.right - margin) : window.innerWidth - margin
      const maxWidth = box ? Math.max(0, maxRight - minLeft) : undefined
      const width = maxWidth === undefined ? bubble.offsetWidth : Math.min(bubble.offsetWidth, maxWidth)
      const height = bubble.offsetHeight
      const above = anchor.top - 6 - height
      const below = anchor.bottom + 6
      const fitsAbove = above >= margin
      const fitsBelow = below + height <= window.innerHeight - margin
      const top = side === 'top' ? (fitsAbove || !fitsBelow ? above : below) : (fitsBelow || !fitsAbove ? below : above)
      setStyle({
        top: Math.max(margin, Math.min(top, window.innerHeight - height - margin)),
        left: Math.max(minLeft, Math.min(anchor.right - width, maxRight - width)),
        ...(maxWidth === undefined ? {} : { maxWidth }),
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
  }, [open, root, menu, side, host])
  return { style, host }
}

