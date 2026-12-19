import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { Modal } from './modal'

describe('Modal', () => {
  it('si chiude con un clic fuori e con Esc', () => {
    const onClose = vi.fn()
    render(<Modal open onClose={onClose} title="Prova" testId="m">contenuto</Modal>)
    fireEvent.click(screen.getByTestId('m'))
    fireEvent(screen.getByTestId('m'), new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('con dismissable={false} si chiude solo con la X', () => {
    const onClose = vi.fn()
    render(<Modal open onClose={onClose} title="Prova" testId="m" dismissable={false}>contenuto</Modal>)
    fireEvent.click(screen.getByTestId('m'))
    fireEvent(screen.getByTestId('m'), new Event('cancel', { cancelable: true }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('in zen e in lettura veloce lo sfondo del modale parte da left: 0', () => {
    const nodeFs = (globalThis as unknown as { process?: { getBuiltinModule?: (id: string) => { readFileSync: (path: string, encoding: string) => string } } }).process?.getBuiltinModule?.('node:fs')
    const css = nodeFs ? nodeFs.readFileSync('src/index.css', 'utf-8') : ''
    expect(css).toMatch(/\.rt-layout:is\(\[data-rsvp\],\s*\[data-zen\]\)\s+dialog::backdrop,\s*body:has\(\.rt-layout:is\(\[data-rsvp\],\s*\[data-zen\]\)\)\s+dialog::backdrop\s*\{\s*left:\s*0;\s*\}/)

    const { container, rerender } = render(
      <div className="rt-layout" data-zen="true">
        <Modal open onClose={vi.fn()} title="Impostazioni zen" testId="m">contenuto</Modal>
      </div>,
    )
    const dialog = screen.getByTestId('m')
    expect(dialog).toHaveClass('md:backdrop:left-(--rail-width)')
    expect(container.querySelector('.rt-layout[data-zen] dialog')).toBe(dialog)

    rerender(
      <div className="rt-layout" data-rsvp="true">
        <Modal open onClose={vi.fn()} title="Lettura veloce" testId="m">contenuto</Modal>
      </div>,
    )
    expect(container.querySelector('.rt-layout[data-rsvp] dialog')).toBe(dialog)
  })
})
