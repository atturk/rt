import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import { useStudyTimer } from './useStudyTimer'

function mount(unitId = '1.1', lessonId = 7) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(({ unit, lesson }) => useStudyTimer(lesson, unit, 120), { wrapper, initialProps: { unit: unitId, lesson: lessonId } })
}

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  vi.useFakeTimers({ now: new Date('2026-12-31T10:00:00') })
  vi.spyOn(api, 'GET').mockResolvedValue({ data: {}, response: new Response() } as never)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('il timer riprende dopo un ricaricamento, ma non se è scaduto o in un’altra lezione', () => {
  const first = mount()
  act(() => first.result.current.start())
  const endsAt = first.result.current.run!.endsAt
  first.unmount()

  vi.advanceTimersByTime(60_000)
  const second = mount()
  expect(second.result.current.run).toMatchObject({ unitId: '1.1', endsAt })
  second.unmount()

  expect(mount('1.1', 8).result.current.run).toBeNull()
  const third = mount()
  act(() => third.result.current.start())
  third.unmount()
  vi.advanceTimersByTime(121_000)
  expect(mount().result.current.run).toBeNull()
})

it('le opzioni si salvano una volta sola, a scelta finita', async () => {
  const put = vi.spyOn(api, 'PUT').mockResolvedValue({ data: undefined, response: new Response(null, { status: 204 }) } as never)
  const { result } = mount()
  act(() => { result.current.setEstimated(false) })
  act(() => { result.current.setCustomSeconds(90) })
  act(() => { result.current.setCustomSeconds(95) })
  expect(result.current.duration).toBe(95)
  await act(() => vi.advanceTimersByTimeAsync(500))
  expect(put.mock.calls.filter(call => call[0] === '/api/v1/preferences/{name}')).toHaveLength(1)
  expect(put).toHaveBeenCalledWith('/api/v1/preferences/{name}', {
    params: { path: { name: 'study.timer' } }, body: { estimated: false, customSeconds: 95, keep: false, restart: true },
  })
})

it('+ e − ritoccano la stima solo per l’unità aperta', () => {
  const { result, rerender } = mount()
  act(() => result.current.adjust(15))
  act(() => result.current.adjust(15))
  expect(result.current.duration).toBe(150)
  act(() => result.current.start())
  expect(result.current.run!.totalMs).toBe(150_000)
  rerender({ unit: '1.2', lesson: 7 })
  expect(result.current.run!.totalMs).toBe(120_000)
  rerender({ unit: '1.1', lesson: 7 })
  expect(result.current.duration).toBe(120)
  for (let i = 0; i < 10; i++) act(() => result.current.adjust(-15))
  expect(result.current.duration).toBe(15)
  expect(result.current.canAdjust(-15)).toBe(false)
})
