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
})
