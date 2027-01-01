import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import { calendarHours } from '@/lib/calendarDays'
import { CalendarSettingsPanel } from './CalendarSettings'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

it('pannello del calendario: orari, docente, ore annullate e scambio dell’orario', async () => {
  const stored: Record<string, unknown> = {}
  vi.spyOn(api, 'GET').mockImplementation((() => Promise.resolve({ data: { ...stored }, response: new Response('{}') })) as never)
  vi.spyOn(api, 'PUT').mockImplementation(((_: string, o: { params: { path: { name: string } }; body: unknown }) => {
    stored[o.params.path.name] = o.body
    return Promise.resolve({ response: new Response('{}') })
  }) as never)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CalendarSettingsPanel onClose={() => {}} />
    </QueryClientProvider>,
  )
  fireEvent.change(screen.getByRole('slider', { name: 'Inizia alle' }), { target: { value: '7' } })
  expect(await screen.findByText('07:00')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('switch', { name: 'Docente' }))
  await waitFor(() => expect(stored['calendar.vista']).toEqual({ start: 7, end: 18.5, teacher: false, cancelled: true }))
  expect(screen.getByRole('group', { name: 'Giorni nel calendario' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Importa un orario' })).toBeInTheDocument()
})

it('le lezioni fuori dalle ore scelte allungano la giornata', () => {
  expect(calendarHours({ start: 8.5, end: 18.5 }, [])).toEqual({ start: 8.5, count: 10 })
  expect(calendarHours({ start: 9, end: 17 }, [{ start_hour: 7.5, end_hour: 18.25 }])).toEqual({ start: 7, count: 12 })
})
