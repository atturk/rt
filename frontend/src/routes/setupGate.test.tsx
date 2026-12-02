import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/api/client'
import { recallKeys, useNextQuestion, useRecallOverview, useRecallQuestions, type StudyLesson } from '@/api/recall'
import { useStudyRead } from '@/api/studyProgress'
import { SETUP_PATH, SetupGate } from './setupGate'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('A4: SetupGate blocca il disegno delle Lezioni finché settings carica', () => {
  it('mostra Carico… mentre settings è in corso, poi va subito alla guidata se setup_required', async () => {
    let resolveSettings!: (v: unknown) => void
    const pending = new Promise((resolve) => {
      resolveSettings = resolve
    })
    vi.spyOn(api, 'GET').mockReturnValue(pending as never)

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<SetupGate />}>
              <Route path="/" element={<p>Lezioni vuote</p>} />
              <Route path={SETUP_PATH} element={<p>Configurazione guidata</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(screen.getByText('Carico…')).toBeInTheDocument()
    expect(screen.queryByText('Lezioni vuote')).not.toBeInTheDocument()

    await act(async () => {
      resolveSettings({ data: { setup_required: true }, error: undefined, response: new Response('{}', { status: 200 }) })
    })

    expect(await screen.findByText('Configurazione guidata')).toBeInTheDocument()
    expect(screen.queryByText('Lezioni vuote')).not.toBeInTheDocument()
  })
})

describe('A6: Query Ripasso e Studio evitano chiamate ripetute o su id=0', () => {
  it('non interroga /recall o /recall/questions quando id=0 o enabled=false', () => {
    const getSpy = vi.spyOn(api, 'GET')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    function Probe() {
      useRecallOverview(0)
      useRecallQuestions(1, true, false)
      return <p>ok</p>
    }

    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    )
    expect(getSpy).not.toHaveBeenCalled()
  })

  it('useStudyRead aggiorna read_at in cache senza invalidare study; useNextQuestion non invalida study', async () => {
    vi.spyOn(api, 'POST').mockResolvedValue({ data: {}, error: undefined, response: new Response('{}', { status: 200 }) } as never)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    const studyKey = recallKeys.study(5)
    client.setQueryData(studyKey, {
      id: 5,
      ready: true,
      has_audio: false,
      units: [{ id: '1.1', title: 'U1', html: '<p>x</p>', questions: 0, pending: {}, status: 'da-imparare' }],
    } as StudyLesson)
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries')

    function Probe() {
      const read = useStudyRead(5)
      const next = useNextQuestion(5)
      return (
        <>
          <button type="button" onClick={() => read.mutate('1.1')}>read</button>
          <button type="button" onClick={() => next.mutate({ qtype: 'quiz' })}>next</button>
        </>
      )
    }

    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    )

    act(() => screen.getByRole('button', { name: 'read' }).click())
    await waitFor(() => {
      const updated = client.getQueryData<StudyLesson>(studyKey)
      expect(updated?.units[0].last_read_at).toBeTruthy()
    })
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: studyKey })

    invalidateSpy.mockClear()
    act(() => screen.getByRole('button', { name: 'next' }).click())
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: recallKeys.overview(5) }))
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: studyKey })
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: recallKeys.all(5) })
  })
})
