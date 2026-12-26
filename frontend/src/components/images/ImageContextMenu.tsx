import { Check, Copy } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

import { copyImageToClipboard } from '@/lib/copyImage'

/** Dove il clic destro su un'immagine offre la copia: Studio (anche zen) e visore. */
const SURFACES = '[data-testid="study"], .rt-viewer-overlay'

type Menu = { src: string; x: number; y: number; image: Element; top: number; left: number }

/** Clic destro su un'immagine dello Studio o del visore: «Copia immagine» a risoluzione piena. */
export function ImageContextMenu() {
  const [menu, setMenu] = useState<Menu | null>(null)
  const [done, setDone] = useState<{ x: number; y: number; ok: boolean } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented || event.altKey) return
      const target = event.target as Element | null
      // Anche sul numero di pagina sopra la miniatura.
      const image = target?.closest?.('.thumb')?.querySelector('img') ?? target?.closest?.('img')
      if (!image || !image.closest(SURFACES)) return
      const src = image.getAttribute('src')
      if (!src) return
      event.preventDefault()
      event.stopPropagation()
      setDone(null)
      const rect = image.getBoundingClientRect()
      setMenu({ src, x: event.clientX, y: event.clientY, image, top: rect.top, left: rect.left })
    }
    document.addEventListener('contextmenu', onContextMenu, true)
    return () => document.removeEventListener('contextmenu', onContextMenu, true)
  }, [])

  useLayoutEffect(() => {
    const el = ref.current
    if (!menu || !el) { setPos(null); return }
    const { width, height } = el.getBoundingClientRect()
    setPos({
      x: Math.max(8, Math.min(menu.x, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(menu.y, window.innerHeight - height - 8)),
    })
    el.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true })
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const onPointer = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setMenu(null)
    }
    const close = () => setMenu(null)
    // Si chiude solo se l'immagine si sposta: il clic destro può far scorrere di poco la striscia.
    const onScroll = () => {
      const rect = menu.image.getBoundingClientRect()
      if (Math.abs(rect.top - menu.top) > 4 || Math.abs(rect.left - menu.left) > 4) close()
    }
    document.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(null), 1400)
    return () => window.clearTimeout(timer)
  }, [done])

  const copy = () => {
    if (!menu) return
    const { src, x, y } = menu
    setMenu(null)
    copyImageToClipboard(src).then(
      () => setDone({ x, y, ok: true }),
      () => setDone({ x, y, ok: false }),
    )
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      setMenu(null)
    }
  }

  return createPortal(
    <>
      {menu && (
        <div
          ref={ref}
          role="menu"
          aria-label="Azioni sull'immagine"
          data-testid="image-context-menu"
          onKeyDown={onKeyDown}
          style={{ left: (pos ?? menu).x, top: (pos ?? menu).y }}
          className="fixed z-[70] w-[220px] rounded-lg border bg-card p-1.5 text-body text-foreground shadow-panel"
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={copy}
            className="flex min-h-10 w-full items-center gap-2.5 rounded-md px-2.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&_svg]:size-[18px] [&_svg]:shrink-0 [&_svg]:stroke-[1.7]"
          >
            <Copy aria-hidden />
            Copia immagine
          </button>
        </div>
      )}
      {done && (
        <div
          role="status"
          data-testid="image-copied"
          style={{ left: done.x + 12, top: done.y + 12 }}
          className="pointer-events-none fixed z-[70] flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 text-meta text-foreground shadow-panel"
        >
          {done.ok ? <><Check className="size-3.5" aria-hidden />Immagine copiata</> : 'Copia non riuscita'}
        </div>
      )}
    </>,
    document.body,
  )
}
