import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ sent: [] as number[], ago: 0, idle: 5 as number | null }))
vi.mock('@/api/studySessions', () => ({
  sendStudyTime: (_l: number, _u: string, seconds: number, _k?: boolean, ago = 0) => { calls.sent.push(seconds); calls.ago = ago; return Promise.resolve() },
  getSystemIdle: () => Promise.resolve(calls.idle),
}))

import { useActiveReading } from './useActiveReading'

describe('tempo attivo con un’altra app in primo piano', () => {
  beforeEach(() => { vi.useFakeTimers(); calls.sent = []; vi.spyOn(document, 'hasFocus').mockReturnValue(false) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('conta mentre il computer riceve input (Anki accanto a RT)', async () => {
    calls.idle = 5
    const { unmount } = renderHook(() => useActiveReading(1, '1.1', true, false))
    await vi.advanceTimersByTimeAsync(20_000)
    unmount()
    expect(calls.sent.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(18)
  })

  it('non conta se il computer è fermo o non sa dirlo', async () => {
    for (const idle of [200, null]) {
      calls.sent = []
      calls.idle = idle
      const { unmount } = renderHook(() => useActiveReading(1, '1.1', true, false))
      await vi.advanceTimersByTimeAsync(20_000)
      unmount()
      expect(calls.sent).toEqual([])
    }
  })

  it('nascosto (altra scrivania) conta solo i primi 90 s', async () => {
    calls.idle = 5
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const { unmount } = renderHook(() => useActiveReading(1, '1.1', true, false))
    await vi.advanceTimersByTimeAsync(300_000)
    unmount()
    const total = calls.sent.reduce((a, b) => a + b, 0)
    expect(total).toBeGreaterThanOrEqual(85)
    expect(total).toBeLessThanOrEqual(90)
    // L'ultimo pezzo dice quando è finito, non quando parte.
    expect(calls.ago).toBeGreaterThanOrEqual(200)
  })
})
