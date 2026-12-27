import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import type { Settings } from '@/api/settings'

import { PhaseTemperature } from './phase-temperature'

type Phase = Settings['phases'][number]
const base: Phase = { job: 'rewrite', label: 'Rielaborazione', connection: 'or', model: 'x/y', batch: false }

function mount(phase: Phase) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><PhaseTemperature phase={phase} /></QueryClientProvider>)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('mostra il numero solo se la temperatura è stata scelta', () => {
  mount({ ...base, temperature: null, recommended_temperature: 0.3, temperature_supported: true })
  expect(screen.getByRole('button', { name: 'Temperatura: consigliata 0.3' })).toHaveTextContent('')
  cleanup()
  mount({ ...base, temperature: 0.2, recommended_temperature: 0.3, temperature_supported: true })
  expect(screen.getByRole('button', { name: 'Temperatura 0.2' })).toHaveTextContent('0.2')
})

it('modello che non la usa: niente pulsante', () => {
  mount({ ...base, temperature: null, recommended_temperature: null, temperature_supported: false })
  expect(screen.queryByTestId('phase-temperature')).toBeNull()
  expect(screen.getByTestId('phase-temperature-off')).toBeInTheDocument()
})

it('Ripristina manda null', async () => {
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: {}, response: new Response() } as never)
  mount({ ...base, temperature: 0.2, recommended_temperature: 0.3, temperature_supported: true })
  await userEvent.click(screen.getByTestId('phase-temperature'))
  await userEvent.click(screen.getByRole('button', { name: 'Ripristina consigliata (0.3)' }))
  await waitFor(() => expect(put).toHaveBeenCalledWith('/api/v1/settings/phases/{job}/temperature',
    expect.objectContaining({ body: { temperature: null } })))
})
