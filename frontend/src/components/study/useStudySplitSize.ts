import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

import type { BoardLayout } from '@/components/images/imageUtils'

const DIVIDER_PX = 10
const MIN_PANE_PX = 152
const KEY_STEP = 5

export function useStudySplitSize(layout?: BoardLayout | null) {
  const gridRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ handle: HTMLDivElement; pointerId: number; start: number; size: number; extent: number } | null>(null)
  const [resizing, setResizing] = useState<BoardLayout | null>(null)
  const [sizes, setSizes] = useState<Record<BoardLayout, number>>({ vertical: 50, horizontal: 50 })
  const [extent, setExtent] = useState(0)
  const vertical = layout === 'vertical'

  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!layout || !grid) return
    const measure = () => setExtent(Math.max(0, (vertical ? grid.clientHeight : grid.clientWidth) - DIVIDER_PX))
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(grid)
    if (!observer) window.addEventListener('resize', measure)
    return () => {
      const current = drag.current
      drag.current = null
      if (current?.handle.hasPointerCapture?.(current.pointerId)) current.handle.releasePointerCapture(current.pointerId)
      setResizing(null)
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [layout, vertical])

  // Sulle finestre piccole il minimo in pixel si riduce per lasciare comunque margine di regolazione.
  const min = extent > 0 ? Math.max(30, Math.min(40, Math.ceil(MIN_PANE_PX / extent * 100))) : 30
  const max = 100 - min
  const clamp = (value: number) => Math.min(max, Math.max(min, value))
  const size = clamp(layout ? sizes[layout] : 50)
  const tracks = vertical
    ? `minmax(0, ${size}fr) ${DIVIDER_PX}px minmax(0, ${100 - size}fr)`
    : `minmax(0, ${100 - size}fr) ${DIVIDER_PX}px minmax(0, ${size}fr)`

  const resize = (value: number) => {
    if (!layout) return
    const next = clamp(value)
    setSizes(previous => previous[layout] === next ? previous : { ...previous, [layout]: next })
  }

  const pointerPosition = (event: PointerEvent<HTMLDivElement>) => vertical ? event.clientY : event.clientX
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!layout || !extent || event.button !== 0 || drag.current) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { handle: event.currentTarget, pointerId: event.pointerId, start: pointerPosition(event), size, extent }
    setResizing(layout)
  }
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    const distance = pointerPosition(event) - current.start
    resize(current.size + distance / current.extent * (vertical ? 100 : -100))
  }
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return
    drag.current = null
    setResizing(null)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const increase = vertical ? 'ArrowDown' : 'ArrowLeft'
    const decrease = vertical ? 'ArrowUp' : 'ArrowRight'
    let next: number
    if (event.key === increase) next = size + KEY_STEP
    else if (event.key === decrease) next = size - KEY_STEP
    else if (event.key === 'Home') next = min
    else if (event.key === 'End') next = max
    else return
    event.preventDefault()
    event.stopPropagation()
    resize(next)
  }

  return {
    gridRef,
    style: layout ? (vertical ? { gridTemplateRows: tracks } : { gridTemplateColumns: tracks }) : undefined,
    resizing: Boolean(layout && resizing === layout),
    dividerProps: {
      'aria-orientation': (vertical ? 'horizontal' : 'vertical') as 'horizontal' | 'vertical',
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': Math.round(size),
      onPointerDown: startDrag,
      onPointerMove: moveDrag,
      onPointerUp: endDrag,
      onLostPointerCapture: endDrag,
      onPointerCancel: endDrag,
      onDoubleClick: () => resize(50),
      onKeyDown,
    },
  }
}
