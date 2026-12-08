import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { api } from './client'
import { useSourcesJob } from './sources'

describe('useSourcesJob condiviso', () => {
  it('la riga in pagina e quella nel pannello seguono lo stesso aggiornamento', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue({ data: { id: 'j1', state: 'running', progress: null }, response: new Response(null, { status: 200 }) } as never)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => ({ page: useSourcesJob(7, 'update'), panel: useSourcesJob(7, 'update'), restore: useSourcesJob(7) }), { wrapper })
    act(() => result.current.page.start('j1'))
    await waitFor(() => expect(result.current.panel.running).toBe(true))
    expect(result.current.panel.jobId).toBe('j1')
    expect(result.current.restore.jobId).toBeNull()
  })
})
