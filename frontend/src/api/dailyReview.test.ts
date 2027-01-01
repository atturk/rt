import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'

import { api } from './client'
import { useAllQuestions } from './dailyReview'
import { createQueryClient } from './queryClient'

it('rilegge le scadenze anche se si torna subito dopo un quiz', async () => {
  const client = createQueryClient(vi.fn())
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children)
  const response = (items: unknown[]) => ({ data: { enabled: true, items }, response: new Response() })
  const get = vi.spyOn(api, 'GET')
    .mockResolvedValueOnce(response([{ lesson_id: 1, question_id: 'q1' }]) as never)
    .mockResolvedValueOnce(response([]) as never)
  try {
    const first = renderHook(() => useAllQuestions(false, true), { wrapper })
    await waitFor(() => expect(first.result.current.data?.items).toHaveLength(1))
    first.unmount()
    const back = renderHook(() => useAllQuestions(false, true), { wrapper })
    await waitFor(() => expect(back.result.current.data?.items).toHaveLength(0))
    back.unmount()
  } finally {
    get.mockRestore()
    client.clear()
  }
})
