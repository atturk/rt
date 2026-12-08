import { useCallback, useEffect, useRef, useState } from 'react'

export interface UseClickExpandOptions<T extends HTMLElement = HTMLElement> {
  /** Stato iniziale di apertura (default: false). */
  initialOpen?: boolean
  /** Callback chiamata quando lo stato di apertura cambia. */
  onOpenChange?: (open: boolean) => void
  /** Se true, il clic o tocco fuori dal gruppo lo chiude (default: false). */
  closeOnOutside?: boolean
  /** Ref esterno opzionale; se non passato, l'hook crea e restituisce il proprio. */
  ref?: React.RefObject<T | null>
}

export interface UseClickExpandResult<T extends HTMLElement = HTMLElement> {
  open: boolean
  setOpen: React.Dispatch<React.SetStateAction<boolean>>
  closeImmediately: () => void
  ref: React.RefObject<T | null>
}

/**
 * Gestisce apertura e chiusura di gruppi espandibili o popup aperti col clic:
 * - si apre e si chiude solo col clic (niente passaggio del mouse, focus o timer)
 * - Esc lo chiude subito
 * - con `closeOnOutside`, clic/tocco fuori da `ref` lo chiude subito
 */
export function useClickExpand<T extends HTMLElement = HTMLElement>(
  options: UseClickExpandOptions<T> = {},
): UseClickExpandResult<T> {
  const { initialOpen = false, onOpenChange, closeOnOutside = false } = options
  const [open, setOpenState] = useState(initialOpen)
  const localRef = useRef<T | null>(null)
  const ref = options.ref ?? localRef

  const setOpen = useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      setOpenState((prev) => {
        const next = typeof value === 'function' ? value(prev) : value
        if (next !== prev) {
          onOpenChange?.(next)
        }
        return next
      })
    },
    [onOpenChange],
  )

  const closeImmediately = useCallback(() => {
    setOpen(false)
  }, [setOpen])

  useEffect(() => {
    if (!open) return

    const handleOutside = (e: Event) => {
      const target = e.target as Node | null
      if (!target) return
      if (ref.current && !ref.current.contains(target)) {
        closeImmediately()
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeImmediately()
      }
    }

    if (closeOnOutside) {
      document.addEventListener('pointerdown', handleOutside)
      document.addEventListener('mousedown', handleOutside)
      document.addEventListener('touchstart', handleOutside)
    }
    window.addEventListener('keydown', handleKeyDown)

    return () => {
      if (closeOnOutside) {
        document.removeEventListener('pointerdown', handleOutside)
        document.removeEventListener('mousedown', handleOutside)
        document.removeEventListener('touchstart', handleOutside)
      }
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [closeImmediately, closeOnOutside, open, ref])

  return { open, setOpen, closeImmediately, ref }
}
