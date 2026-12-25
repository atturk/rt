import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { trackChunk, useSlowChunk } from './chunkLoading'

function Probe() {
  return <p>{useSlowChunk() ? 'lento' : 'fermo'}</p>
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('segnala un pezzo di pagina che tarda e smette quando arriva', async () => {
  render(<Probe />)
  let resolve!: (v: string) => void
  let chunk!: Promise<string>
  act(() => { chunk = trackChunk(new Promise<string>((r) => { resolve = r })) })
  expect(screen.getByText('fermo')).toBeInTheDocument()
  act(() => { vi.advanceTimersByTime(450) })
  expect(screen.getByText('lento')).toBeInTheDocument()
  await act(async () => { resolve('ok'); await chunk })
  expect(screen.getByText('fermo')).toBeInTheDocument()
})
