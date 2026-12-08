import { fireEvent, render, screen } from '@testing-library/react'

import { SecretInput } from './secret-input'

describe('SecretInput', () => {
  it('usa type="password" con pulsante occhio per mostrare e nascondere senza autocompletamento', () => {
    render(<SecretInput id="stt-key" aria-label="Chiave" />)
    const input = screen.getByLabelText('Chiave')
    expect(input).toHaveAttribute('type', 'password')
    expect(input).toHaveAttribute('autocomplete', 'new-password')
    expect(input).toHaveAttribute('data-1p-ignore')
    expect(input).toHaveAttribute('data-lpignore', 'true')
    expect(input).toHaveAttribute('name', 'stt-key')
    expect(input.getAttribute('name')).not.toMatch(/password/i)

    const toggle = screen.getByRole('button', { name: 'Mostra chiave' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggle)
    expect(input).toHaveAttribute('type', 'text')
    expect(screen.getByRole('button', { name: 'Nascondi chiave' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Nascondi chiave' }))
    expect(input).toHaveAttribute('type', 'password')
  })
})
