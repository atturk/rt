import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { vi } from 'vitest'

import { lessonKeys, queryKeys, reviewKeys } from './hooks'
import { unsavedStatuses } from './pageClient'
import { keysForEvent, useLiveUpdates, type LiveJobEvent } from './liveUpdates'

class FakeEventSource {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2
  static all: FakeEventSource[] = []
  readyState = FakeEventSource.CONNECTING
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners: Record<string, ((m: MessageEvent<string>) => void)[]> = {}
  closed = false
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.all.push(this)
  }
  addEventListener(type: string, fn: (m: MessageEvent<string>) => void) {
    ;(this.listeners[type] ??= []).push(fn)
  }
  close() {
    this.closed = true
    this.readyState = FakeEventSource.CLOSED
  }
  open() {
    this.readyState = FakeEventSource.OPEN
    this.onopen?.()
  }
  emit(event: LiveJobEvent) {
    for (const fn of this.listeners.job ?? []) fn({ data: JSON.stringify(event), lastEventId: String(event.id) } as MessageEvent<string>)
  }
  fail() {
    this.readyState = FakeEventSource.CLOSED
    this.onerror?.()
  }
}

const event = (over: Partial<LiveJobEvent>): LiveJobEvent => ({ id: 1, job_id: 'j1', job_type: 'run_phase', lesson_id: 7, type: 'phase_progress', ...over })
const has = (keys: unknown[], key: unknown[]) => keys.some((k) => JSON.stringify(k) === JSON.stringify(key))

describe('keysForEvent', () => {
  it("l'avanzamento rilegge il documento dai checkpoint senza ricalcolare tutta la lezione", () => {
    const keys = keysForEvent(event({}))
    expect(has(keys, ['jobs'])).toBe(true)
    expect(has(keys, ['job', 'j1'])).toBe(true)
    expect(has(keys, ['lesson', 7, 'jobs'])).toBe(true)
    expect(has(keys, ['lesson', 7, 'document'])).toBe(true)
    expect(has(keys, ['lessons'])).toBe(false)
    expect(has(keys, ['lesson', 7])).toBe(false)
  })

  it('costi e classificazione non ricaricano il documento a ogni passo', () => {
    expect(has(keysForEvent(event({ type: 'cost_updated' })), ['lesson', 7, 'document'])).toBe(false)
    expect(has(keysForEvent(event({ job_type: 'unit_relevance' })), ['lesson', 7, 'document'])).toBe(false)
  })

  it('la fine di un job rilegge la lezione, e recall e rilevanza per i loro job', () => {
    const keys = keysForEvent(event({ type: 'job_finished', job_type: 'unit_relevance' }))
    for (const key of [['lessons'], ['lesson', 7], ['outline', 7], ['relevance', 7], ['recall'], ['recall-subject'], ['costs']]) {
      expect(has(keys, key)).toBe(true)
    }
  })

  it("l'arricchimento si aggiorna a ogni evento dei suoi job", () => {
    expect(has(keysForEvent(event({ job_type: 'enrichment_generate' })), ['enrichment'])).toBe(true)
  })
})

describe('useLiveUpdates', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    FakeEventSource.all = []
    vi.stubGlobal('EventSource', FakeEventSource)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function setVisibility(value: DocumentVisibilityState) {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(value)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  }

  function setup(enabled = true) {
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const view = renderHook(({ on }) => useLiveUpdates(on), { wrapper, initialProps: { on: enabled } })
    const invalidated = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey).filter(Boolean)
    return { view, client, invalidate, invalidated }
  }

  it('apre un solo stream e invalida le query degli eventi a raffica', () => {
    const { invalidate, invalidated } = setup()
    expect(FakeEventSource.all).toHaveLength(1)
    expect(FakeEventSource.all[0].url).toBe('/api/v1/events')
    act(() => FakeEventSource.all[0].open())
    invalidate.mockClear()
    act(() => {
      FakeEventSource.all[0].emit(event({ id: 5 }))
      FakeEventSource.all[0].emit(event({ id: 6 }))
    })
    expect(invalidate).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(300))
    // stesse chiavi una volta sola
    expect(invalidated().filter((k) => JSON.stringify(k) === '["jobs"]')).toHaveLength(1)
    expect(has(invalidated(), ['job', 'j1'])).toBe(true)
  })

  it('uno stato cambiato altrove rilegge lo Studio, ma non mentre se ne sta salvando uno qui', () => {
    const { client, invalidated, invalidate } = setup()
    const changed = () => act(() => FakeEventSource.all[0].listeners.study.forEach(fn => fn({} as MessageEvent<string>)))
    client.setQueryData(['recall', 7, 'study'], {})
    unsavedStatuses.count = 1
    changed()
    expect(invalidate).not.toHaveBeenCalled()
    unsavedStatuses.count = 0
    changed()
    expect(has(invalidated(), ['study-plan'])).toBe(true)
    expect(has(invalidated(), ['lessons'])).toBe(true)
    expect(client.getQueryState(['recall', 7, 'study'])?.isInvalidated).toBe(true)
  })

  it('dopo un errore che chiude lo stream riapre con attesa crescente, da dopo l\'ultimo evento', () => {
    setup()
    const first = FakeEventSource.all[0]
    act(() => {
      first.open()
      first.emit(event({ id: 42 }))
      first.fail()
    })
    expect(first.closed).toBe(true)
    act(() => void vi.advanceTimersByTime(999))
    expect(FakeEventSource.all).toHaveLength(1)
    act(() => void vi.advanceTimersByTime(1))
    expect(FakeEventSource.all).toHaveLength(2)
    expect(FakeEventSource.all[1].url).toBe('/api/v1/events?after=42')
    act(() => FakeEventSource.all[1].fail())
    act(() => void vi.advanceTimersByTime(1999))
    expect(FakeEventSource.all).toHaveLength(2)
    act(() => void vi.advanceTimersByTime(1))
    expect(FakeEventSource.all).toHaveLength(3)
  })

  it('mentre lo stream è giù rilegge comunque i job ogni tanto', () => {
    const { invalidate, invalidated } = setup()
    act(() => FakeEventSource.all[0].fail())
    invalidate.mockClear()
    act(() => void vi.advanceTimersByTime(10_000))
    expect(has(invalidated(), ['jobs'])).toBe(true)
  })

  it('riallinea una volta conteggi, fasi e ripasso se la scheda torna visibile prima di avere un cursore', async () => {
    const { client } = setup()
    const first = FakeEventSource.all[0]
    first.open()
    const queryKeysInView = [
      queryKeys.lessons({}), queryKeys.lesson(7), lessonKeys.phases(7),
      reviewKeys.issues(7), reviewKeys.units(7), reviewKeys.decisions(7), ['recall', 7, 'study'],
    ]
    const before = { phase: 'in corso', count: 0 }
    const after = { phase: 'completata', count: 3 }
    const reads = vi.fn().mockResolvedValue(after)
    const observers = queryKeysInView.map((queryKey) => {
      client.setQueryData(queryKey, before)
      return new QueryObserver(client, { queryKey, queryFn: reads, staleTime: Infinity })
    })
    const unsubscribes = observers.map((observer) => observer.subscribe(() => {}))
    const offlineLesson = reviewKeys.issues(8)
    client.setQueryData(offlineLesson, before)

    setVisibility('hidden')
    expect(first.closed).toBe(true)
    expect(reads).not.toHaveBeenCalled()

    setVisibility('visible')
    expect(FakeEventSource.all).toHaveLength(2)
    const resumed = FakeEventSource.all[1]
    expect(resumed.url).toBe('/api/v1/events')
    await act(async () => resumed.open())
    expect(observers.map((observer) => observer.getCurrentResult().data)).toEqual(queryKeysInView.map(() => after))
    expect(reads).toHaveBeenCalledTimes(queryKeysInView.length)
    expect(client.getQueryState(offlineLesson)?.isInvalidated).toBe(false)

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(reads).toHaveBeenCalledTimes(queryKeysInView.length)
    unsubscribes.forEach((unsubscribe) => unsubscribe())
  })

  it('riprende da after al ritorno con un cursore e aggiorna la verifica con gli eventi mancanti', () => {
    const { invalidate, invalidated } = setup()
    const first = FakeEventSource.all[0]
    act(() => {
      first.open()
      first.emit(event({ id: 12 }))
      vi.advanceTimersByTime(300)
    })
    setVisibility('hidden')
    expect(first.closed).toBe(true)
    setVisibility('visible')
    const resumed = FakeEventSource.all[1]
    expect(resumed.url).toBe('/api/v1/events?after=12')
    resumed.open()
    invalidate.mockClear()
    act(() => {
      resumed.emit(event({ id: 13, type: 'review_unit_done' }))
      resumed.emit(event({ id: 14, type: 'phase_completed' }))
      vi.advanceTimersByTime(300)
    })
    expect(invalidated()).toContainEqual(reviewKeys.issues(7))
    expect(invalidated()).toContainEqual(lessonKeys.phases(7))
  })

  it("senza accesso non apre nulla e all'uscita chiude lo stream", () => {
    const { view } = setup(false)
    expect(FakeEventSource.all).toHaveLength(0)
    view.rerender({ on: true })
    expect(FakeEventSource.all).toHaveLength(1)
    view.unmount()
    expect(FakeEventSource.all[0].closed).toBe(true)
  })
})

it('i documenti automatici aggiornano testo e fasi senza ricaricare costi, review o classificatore', () => {
  const keys = keysForEvent(event({ job_type: 'documents', type: 'job_finished' }))
  for (const key of [['lessons'], ['lesson', 7, 'detail'], ['lesson', 7, 'phases'], ['lesson', 7, 'document']]) {
    expect(has(keys, key)).toBe(true)
  }
  for (const key of [['costs'], ['outline', 7], ['relevance', 7], ['review', 7], ['enrichment']]) {
    expect(has(keys, key)).toBe(false)
  }
})
