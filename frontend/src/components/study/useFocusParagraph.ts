import { useEffect } from 'react'

/**
 * Zen, «Solo il paragrafo che leggi»: segna con `data-reading-now` il blocco alla riga di lettura.
 * La riga scende dall'alto al fondo della finestra insieme allo scorrimento, così il primo e
 * l'ultimo paragrafo si raggiungono sempre; col mouse vale il paragrafo sotto il puntatore.
 */
export function useFocusParagraph(root: HTMLElement | null, viewport: () => HTMLElement | Window) {
  useEffect(() => {
    if (!root) return
    let current: Element | null = null
    let frame = 0
    const mark = (block: Element | null) => {
      if (!block || block === current) return
      current?.removeAttribute('data-reading-now')
      block.setAttribute('data-reading-now', '')
      current = block
    }
    const fromScroll = () => {
      frame = 0
      const blocks = Array.from(root.children).filter(el => el.getClientRects().length > 0 && !el.matches('.rt-unit-meta'))
      if (!blocks.length) return
      const pane = viewport()
      const box = pane instanceof HTMLElement ? pane : document.documentElement
      const top = pane instanceof HTMLElement ? pane.getBoundingClientRect().top : 0
      const max = box.scrollHeight - box.clientHeight
      const line = top + box.clientHeight * (max > 1 ? 0.15 + 0.75 * Math.min(1, box.scrollTop / max) : 0.15)
      mark(blocks.find(el => el.getBoundingClientRect().bottom > line) ?? blocks[blocks.length - 1])
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(fromScroll) }
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      const target = event.target as Element
      if (!root.contains(target)) return
      mark(Array.from(root.children).find(el => el.contains(target)) ?? null)
    }
    root.setAttribute('data-focus-paragraph', '')
    fromScroll()
    window.addEventListener('scroll', schedule, { capture: true, passive: true })
    window.addEventListener('resize', schedule)
    root.addEventListener('pointermove', onPointer)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      root.removeEventListener('pointermove', onPointer)
      root.removeAttribute('data-focus-paragraph')
      current?.removeAttribute('data-reading-now')
    }
  }, [root, viewport])
}
