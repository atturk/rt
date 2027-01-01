import { useEffect, useRef, useState } from 'react'

import { BoardButton } from './BoardButton'
import { CheckIcon, CloseIcon, DeviceIcon, LessonIcon, UnitIcon } from './icons'
import type { BoardMedia } from './types'

/** HEIC non c'è apposta: così Safari converte da sé le foto dell'iPad in JPEG. */
const DEVICE_TYPES = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml'

const thumb = (url: string) => (url.includes('/assets/images/') ? `${url}${url.includes('?') ? '&' : '?'}max=320` : url)

/** Menu del pulsante immagine: media dell'unità, della lezione o dal dispositivo. */
export function ImageMenu({ anchor, unitCount, lessonCount, onPick, onFiles, onClose }: {
  anchor: { left: number; top: number; up: boolean }
  unitCount: number
  lessonCount: number | null
  onPick: (scope: 'unit' | 'lesson') => void
  onFiles: (files: File[]) => void
  onClose: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    root.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [onClose])
  const move = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const next = items.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1)
    items[(next + items.length) % items.length]?.focus()
  }
  return (
    <div ref={root} role="menu" aria-label="Aggiungi immagini" className="rt-board-island rt-board-menu" data-testid="board-image-menu"
      style={{ left: anchor.left, [anchor.up ? 'bottom' : 'top']: anchor.top }} onKeyDown={move}>
      <button type="button" role="menuitem" disabled={!unitCount} onClick={() => onPick('unit')}>
        {UnitIcon}<span>Media dell'unità</span>{unitCount > 0 && <small>{unitCount}</small>}
      </button>
      <button type="button" role="menuitem" disabled={lessonCount === 0} onClick={() => onPick('lesson')}>
        {LessonIcon}<span>Media della lezione</span>{lessonCount ? <small>{lessonCount}</small> : null}
      </button>
      <button type="button" role="menuitem" onClick={() => input.current?.click()}>{DeviceIcon}<span>Dal dispositivo</span></button>
      <input ref={input} type="file" multiple hidden accept={DEVICE_TYPES} data-testid="board-image-input"
        onChange={(event) => { onFiles(Array.from(event.target.files ?? [])); onClose() }} />
    </div>
  )
}

/** Miniature con selezione multipla. */
export function MediaPicker({ title, items, loading, busy, onAdd, onClose }: {
  title: string
  items: BoardMedia[]
  loading?: boolean
  busy: boolean
  onAdd: (items: BoardMedia[]) => void
  onClose: () => void
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => root.current?.focus({ preventScroll: true }), [])
  const toggle = (key: string) => setPicked((current) => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    return next
  })
  const all = items.length > 0 && picked.size === items.length
  return (
    <div className="rt-board-veil" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div ref={root} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="rt-board-island rt-board-picker" data-testid="board-media-picker"
        onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="rt-board-text" disabled={!items.length} onClick={() => setPicked(all ? new Set() : new Set(items.map((i) => i.key)))}>
            {all ? 'Deseleziona tutte' : 'Seleziona tutte'}
          </button>
          <BoardButton label="Chiudi" icon={CloseIcon} onClick={onClose} />
        </header>
        <div className="rt-board-thumbs">
          {items.map((item) => (
            <button key={item.key} type="button" aria-pressed={picked.has(item.key)} aria-label={item.label} onClick={() => toggle(item.key)}>
              <img src={thumb(item.url)} alt="" loading="lazy" draggable={false} />
              {picked.has(item.key) && <i>{CheckIcon}</i>}
            </button>
          ))}
          {!items.length && <p>{loading ? 'Carico…' : 'Nessuna immagine.'}</p>}
        </div>
        <footer>
          <button type="button" className="rt-board-primary" disabled={!picked.size || busy} data-testid="board-media-add"
            onClick={() => onAdd(items.filter((item) => picked.has(item.key)))}>
            {busy ? 'Aggiungo…' : picked.size ? `Aggiungi ${picked.size}` : 'Aggiungi'}
          </button>
        </footer>
      </div>
    </div>
  )
}
