import { Trash2, Pencil } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { darkStampUrl, stampUrl, type Stamp } from '@/api/stamps'
import { IconButton } from '@/components/ui/icon-button'
import { sourceTextOf } from '@/lib/sourceText'
import { findAnchor, freeMargins, keepWhole, putAtOffset, sizeStamp, takeOut } from './textFloat'

export const STAMP_ALT = 'Stampa della lavagna'
const TOOL = 'size-8 min-w-8 border bg-card [&_svg]:size-4'

export type StampActions = {
  onOpen?: (src: string) => void
  /** Assente dove la lavagna flottante non ci sta. */
  onEdit?: (stamp: Stamp) => void
  onRemove?: (stamp: Stamp) => void
}

/** Le stampe della lavagna dentro il testo: ognuna sta nel suo punto e il testo le gira intorno. */
export function Stamps({ root, lessonId, stamps, onOpen, onEdit, onRemove }: { root: HTMLElement; lessonId: number; stamps: Stamp[] } & StampActions) {
  const placed = useRef(new Map<string, { host: HTMLElement; offset: number }>())
  const [hosts, setHosts] = useState<ReadonlyMap<string, HTMLElement>>(new Map())

  useLayoutEffect(() => {
    const known = placed.current
    for (const [id, { host }] of known) {
      if (stamps.some((stamp) => stamp.id === id)) continue
      takeOut(host)
      known.delete(id)
    }
    const text = sourceTextOf(root)
    for (const stamp of [...stamps].sort((a, b) => a.offset - b.offset)) {
      const old = known.get(stamp.id)
      if (old?.host.isConnected && old.offset === stamp.offset) continue
      const host = old?.host ?? document.createElement('span')
      host.className = 'rt-stamp'
      host.dataset.stamp = stamp.id
      takeOut(host)
      // Punto sparito dal testo: la stampa resta, in fondo all'unità.
      putAtOffset(root, host, findAnchor(text, stamp))
      known.set(stamp.id, { host, offset: stamp.offset })
    }
    // oxlint-disable-next-line react/set-state-in-effect
    setHosts(new Map([...known].map(([id, { host }]) => [id, host])))
    const layout = () => {
      const free = freeMargins(root)
      for (const stamp of [...stamps].sort((a, b) => a.offset - b.offset)) {
        const host = known.get(stamp.id)?.host
        if (host) sizeStamp(root, host, stamp, free)
      }
      keepWhole(root)
    }
    layout()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(layout)
    observer.observe(root)
    const pane = root.closest('.rt-study-text')
    if (pane) observer.observe(pane)
    return () => observer.disconnect()
  }, [root, stamps])
  // Il testo resta diviso dove stavano: chi lo sta leggendo (lettura veloce) tiene i suoi nodi.
  useLayoutEffect(() => {
    const known = placed.current
    return () => { for (const { host } of known.values()) host.remove(); known.clear() }
  }, [root])

  return stamps.map((stamp) => {
    const host = hosts.get(stamp.id)
    const src = stampUrl(lessonId, stamp)
    return host && createPortal(
      <span className="rt-stamp-frame" style={{ aspectRatio: `${stamp.width} / ${stamp.height}` }}>
        <button type="button" className="rt-stamp-image" aria-label={`Ingrandisci: ${STAMP_ALT}`} disabled={!onOpen} onClick={() => onOpen?.(src)}>
          <img src={src} alt={STAMP_ALT} loading="lazy" className="rt-stamp-light" />
          <img src={darkStampUrl(lessonId, stamp)} alt={STAMP_ALT} loading="lazy" className="rt-stamp-dark"
            // Versione scura persa (una RT più vecchia non la conosce e la pulisce): resta quella chiara.
            onError={({ currentTarget }) => { if (currentTarget.getAttribute('src') !== src) currentTarget.src = src }} />
        </button>
        {onRemove && <span className="rt-stamp-tools">
          {onEdit && <IconButton label="Modifica" icon={Pencil} className={TOOL} data-testid="stamp-edit" onClick={() => onEdit(stamp)} />}
          <IconButton label="Togli" icon={Trash2} className={TOOL} data-testid="stamp-remove" onClick={() => onRemove(stamp)} />
        </span>}
      </span>,
      host, stamp.id)
  })
}
