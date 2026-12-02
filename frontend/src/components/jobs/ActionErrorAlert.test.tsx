import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/api/client'
import { ActionErrorAlert } from './ActionErrorAlert'

vi.mock('@/api/settings', () => ({
  useSettings: () => ({ data: { setup: { complete: true }, llm_routes: {} } }),
}))

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('ActionErrorAlert', () => {
  it('su 409 model_not_configured mostra Configura (/impostazioni/configurazione) e Annulla', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    wrap(
      <ActionErrorAlert
        error={new ApiError(409, 'model_not_configured', 'Per generare nuove domande serve un servizio di IA.', {
          path: '/impostazioni/configurazione',
        })}
        onDismiss={onDismiss}
      />,
    )
    expect(screen.getByText('Per generare nuove domande serve un servizio di IA.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Configura' })).toHaveAttribute('href', '/impostazioni/configurazione')
    await user.click(screen.getByRole('button', { name: 'Annulla' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('mostra messaggio leggibile con Dettagli richiudibili e Chiudi per gli errori normali', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    wrap(
      <ActionErrorAlert
        error={new Error('Servizio non raggiungibile')}
        detail="HTTP 502 Bad Gateway stack"
        onDismiss={onDismiss}
      />,
    )
    expect(screen.getByText('Servizio non raggiungibile')).toBeInTheDocument()
    expect(screen.getByText('Dettagli')).toBeInTheDocument()
    expect(screen.getByText('HTTP 502 Bad Gateway stack')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Chiudi' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
