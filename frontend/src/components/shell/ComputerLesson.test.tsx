import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { vi } from 'vitest'

import { api } from '@/api/client'
import ComputerLesson from './ComputerLesson'

type Answer = { here: boolean; lesson?: { id: number; title: string } | null }
const ok = (data: unknown) => ({ data, response: new Response() })
let answer: Answer
let sent: { lesson_id: number | null; active: boolean }[]

beforeEach(() => {
  sent = []
  vi.spyOn(api, 'GET').mockImplementation((() => Promise.resolve(ok(answer))) as never)
  vi.spyOn(api, 'PUT').mockImplementation(((_path: string, { body }: { body: (typeof sent)[number] }) => {
    sent.push(body)
    return Promise.resolve(ok(undefined))
  }) as never)
})
afterEach(() => vi.restoreAllMocks())

function open(path: string) {
  const client = new QueryClient()
  const router = createMemoryRouter([{ path: '*', element: <ComputerLesson /> }], { initialEntries: [path] })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return { client, router, go: (to: string) => act(() => router.navigate(to)), refresh: () => act(() => client.invalidateQueries({ queryKey: ['computer'] })) }
}
const card = () => screen.queryByTestId('computer-lesson')

it('sul computer dice quale lezione è aperta e non propone niente', async () => {
  answer = { here: true, lesson: null }
  const page = open('/lezioni/4')
  await waitFor(() => expect(sent.map((s) => s.lesson_id)).toEqual([4]))
  await page.go('/studio/lezione/5?unita=1.1')
  await page.go('/')
  await waitFor(() => expect(sent.map((s) => s.lesson_id)).toEqual([4, 5, null]))
  // RT è ripartito: il canale live si ricollega e la pagina ripete la sua lezione.
  await page.go('/lavagna/6')
  await page.refresh()
  await waitFor(() => expect(sent.slice(3).map((s) => s.lesson_id)).toEqual([6, 6]))
  act(() => void window.dispatchEvent(new Event('focus')))
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ lesson_id: 6, active: true }))
  act(() => void window.dispatchEvent(new Event('pagehide')))
  await waitFor(() => expect(sent.at(-1)?.lesson_id).toBeNull())
  expect(card()).toBeNull()
})

it('sul tablet apre la lavagna della lezione aperta sul computer', async () => {
  answer = { here: false, lesson: { id: 7, title: 'Il ciclo cardiaco' } }
  const page = open('/')
  expect(await screen.findByText('Il ciclo cardiaco')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Apri la lavagna' }))
  expect(page.router.state.location.pathname).toBe('/lavagna/7')
  expect(card()).toBeNull()
  await page.go('/studio/lezione/7')
  expect(card()).toBeNull()
  // Una lavagna rimasta aperta da prima, di un'altra lezione.
  await page.go('/lavagna/3')
  expect(screen.getByRole('button', { name: 'Cambia lavagna' })).toBeInTheDocument()
  // Sul computer si torna alla lezione di questa lavagna.
  answer = { here: false, lesson: { id: 3, title: 'Il rene' } }
  await page.refresh()
  await waitFor(() => expect(card()).toBeNull())
  expect(sent).toEqual([])
})

it('chiusa non torna finché sul computer resta quella lezione', async () => {
  answer = { here: false, lesson: { id: 7, title: 'Il ciclo cardiaco' } }
  const page = open('/')
  await userEvent.click(await screen.findByRole('button', { name: 'Chiudi' }))
  await page.go('/calendario')
  await page.refresh()
  expect(card()).toBeNull()
  answer = { here: false, lesson: { id: 8, title: 'Il rene' } }
  await page.refresh()
  expect(await screen.findByText('Il rene')).toBeInTheDocument()
  answer = { here: false, lesson: null }
  await page.refresh()
  await waitFor(() => expect(card()).toBeNull())
})
