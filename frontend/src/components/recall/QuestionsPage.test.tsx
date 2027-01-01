import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { useSyncExternalStore } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { SharedReview } from '@/api/sharedReview'
import type { SavedReview } from '@/lib/questionPool'
import type { SessionProgress, SessionQueue } from './LightweightSession'
import { QuestionsPage, UnitQuestions } from './QuestionsPage'

type Item = Record<string, unknown> & { lesson_id: number; question_id: string }
const state = vi.hoisted(() => ({
  items: [] as Record<string, unknown>[], doneToday: 0, preferences: {} as Record<string, unknown>, action: vi.fn(), postpone: vi.fn(), saveRules: vi.fn(),
  queue: null as unknown,
}))

vi.mock('@/lib/preferences', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/preferences')>(),
  useSliderPreference: (name: string, fallback: unknown) => [state.preferences[name] ?? fallback, (value: unknown) => { state.preferences[name] = value }],
  usePreference: (name: string, fallback: unknown) => [state.preferences[name] ?? fallback, (value: unknown) => { state.preferences[name] = value }],
}))
vi.mock('@/api/hooks', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/hooks')>(),
  useLessons: () => ({
    data: [
      { id: 1, titolo: 'Acidi', materia: 'BIOCHIMICA', docente: 'Rossi', data: '2026-12-01' },
      { id: 2, titolo: 'Forze', materia: 'FISICA', docente: 'Bianchi', data: '2026-12-02' },
    ],
    isPending: false, isError: false, error: null, refetch: vi.fn(),
  }),
  useIssues: () => ({ data: { items: [] } }),
}))
vi.mock('@/api/questionSettings', () => ({ useQuestionSettings: () => ({ data: { types: [{ id: 'codice', nome: 'Codice' }] } }) }))
vi.mock('@/api/recall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/recall')>()
  return {
    ...actual,
    useRecallTypes: () => ({ data: actual.BASE_RECALL_TYPES, isPending: false }),
    useStudyLesson: (id: number | null) => ({ data: id ? { units: [{ id: '1.1', title: 'Il pH' }, { id: '1.2', title: 'I tamponi' }] } : undefined }),
    useRecallQuestions: () => ({ data: { questions: [] } }),
    useQuestionActions: () => ({ mutate: state.action, reset: vi.fn(), isPending: false, error: null }),
    useRecallHistory: () => ({ data: { answers: [{ question_id: 'seen', answer_text: 'La mia risposta', answered_at: '2026-12-02' }] }, isPending: false }),
  }
})
vi.mock('@/api/dailyReview', () => ({
  allQuestionsKey: ['daily-review'],
  useAllQuestions: () => ({
    data: { enabled: true, done_today: state.doneToday, items: state.items },
    isPending: false, isFetching: false, isFetchedAfterMount: true, isError: false, error: null,
    refetch: () => Promise.resolve({ data: { enabled: true, items: state.items } }),
  }),
  usePostponeDailyReview: () => ({ mutate: state.postpone, reset: vi.fn(), isPending: false, error: null }),
}))
vi.mock('@/api/recallRules', () => ({
  useRecallRules: () => ({ data: { votes_enabled: true, presave_check: true, auto_refill: false, correct_threshold: 85, groups: [] } }),
  useSaveRecallVotes: () => ({ mutate: state.saveRules, reset: vi.fn(), error: null }),
}))
// Il ripasso salvato in RT (rt/services/shared_review.py), senza rete.
const shared = vi.hoisted(() => ({
  rev: 0, value: { rev: 0, client: '', age_seconds: 0, review: null, accepted: true } as Record<string, unknown>, listeners: new Set<() => void>(),
  save(client: string, base: number, review: unknown) {
    const { value } = shared
    if (value.review && value.client !== client && value.rev !== base) return { ...value, accepted: false }
    shared.value = { rev: ++shared.rev, client, age_seconds: 0, review: JSON.parse(JSON.stringify(review)), accepted: true }
    return shared.value
  },
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/client')>(),
  api: { PUT: async (_path: string, { body }: { body: { client: string; base: number; review: unknown } }) => ({ data: shared.save(body.client, body.base, body.review), response: new Response() }) },
}))
vi.mock('@/api/sharedReview', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/sharedReview')>(),
  useSharedReview: () => ({
    data: useSyncExternalStore(listener => { shared.listeners.add(listener); return () => shared.listeners.delete(listener) }, () => shared.value) as unknown as SharedReview,
    isFetchedAfterMount: true,
  }),
}))
vi.mock('./EmptyGeneration', () => ({ EmptyGeneration: () => <div data-testid="generation" /> }))
vi.mock('./LightweightSession', async (importOriginal) => ({
  ...await importOriginal<typeof import('./LightweightSession')>(),
  LightweightSession: ({ lessonId, questionId, queue }: { lessonId: number; questionId: string; queue: SessionQueue }) => {
    state.queue = queue
    return <div data-testid="session">{`${lessonId}:${questionId} ${queue.position}/${queue.total}`}</div>
  },
}))

const item = (lesson_id: number, question_id: string, extra: Record<string, unknown> = {}): Item => ({
  lesson_id, question_id, question_text: `Domanda ${question_id}`, type: 'quiz', unit_ids: ['1.1'], seen: false, due: false, due_on: null,
  open: false, outcome: null, answers: 0, excluded: false, ...extra,
})
const queue = () => state.queue as SessionQueue
const session = () => screen.getByTestId('session').textContent
const rows = () => within(screen.getByTestId('question-results')).getAllByRole('listitem').map(row => row.dataset.question)
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

function open(path = '/domande') {
  const router = createMemoryRouter([
    { path: '/domande', element: <QuestionsPage /> }, { path: '*', element: <p>altrove</p> },
  ], { initialEntries: [path] })
  const view = render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>)
  return { ...view, router }
}

/** Quello che fa il tablet: parte dall'ultimo ripasso salvato e lo manda avanti. */
const tablet = (change: (review: SavedReview) => Partial<SavedReview>, announce = true) => act(async () => {
  const review = shared.value.review as SavedReview
  shared.save('tablet', shared.value.rev as number, { ...review, ...change(review) })
  if (announce) shared.listeners.forEach(listener => listener())
})
const savedKeys = () => (shared.value.review as SavedReview).pool.queue.map(entry => entry.questionId)
const progress = (change: Partial<SessionProgress>) => act(async () => queue().onProgress({ taken: false, evaluating: false, engaged: false, rounds: 0, ...change }))
const resetShared = () => { shared.value = { rev: 0, client: '', age_seconds: 0, review: null, accepted: true } }

beforeEach(() => {
  sessionStorage.clear()
  resetShared()
  state.preferences = {}
  state.doneToday = 0
  state.action.mockReset()
  state.items = [
    item(1, 'due1', { due: true, seen: true, outcome: 'sbagliata', answers: 2 }), item(1, 'due2', { due: true, seen: true, outcome: 'corretta', answers: 1 }),
    item(1, 'new', { unit_ids: ['1.2'] }), item(1, 'seen', { seen: true, outcome: 'corretta', answers: 1 }), item(2, 'other', { type: 'vasta' }),
  ]
})

describe('ripasso', () => {
  it('dalla barra pone le domande in scadenza e alla fine lo dice', () => {
    open()
    expect(session()).toBe('1:due1 1/2')
    expect(queue()).toMatchObject({ practice: false, seen: true, refill: false, lessonTitle: 'Acidi' })
    expect(queue().onPostpone).toBeTypeOf('function')
    act(() => queue().onAdvance())
    expect(session()).toBe('1:due2 2/2')
    act(() => queue().onAdvance())
    expect(screen.getByRole('status')).toHaveTextContent('Hai finito queste domande.')
  })

  it('«Salta» rimette la domanda in fondo, «Elimina» la toglie dopo la conferma', () => {
    open()
    act(() => queue().onSkip())
    expect(session()).toBe('1:due2 1/2')
    act(() => queue().onDelete())
    expect(state.action).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Non chiedere più' }))
    click('Elimina')
    expect(state.action.mock.calls[0][0]).toEqual({ lessonId: 1, questionId: 'due2', action: 'delete' })
    act(() => state.action.mock.calls[0][1].onSuccess())
    expect(session()).toBe('1:due1 1/1')
    // La conferma è spenta: la prossima si elimina subito.
    act(() => queue().onDelete())
    expect(state.action).toHaveBeenCalledTimes(2)
  })

  it('senza scadenze avvisa e il pulsante apre i filtri su tutte le domande', () => {
    state.items = state.items.filter(entry => !entry.due)
    open()
    expect(screen.getByRole('status')).toHaveTextContent('Nessuna domanda in scadenza oggi.')
    click('Scegli le domande')
    expect(rows()).toEqual(['1:new', '1:seen', '2:other'])
  })

  it('dalla lezione pone le domande da porre, rifornisce il pool e torna alla lezione', async () => {
    const { router } = open('/domande?lezioni=1')
    expect(session()).toBe('1:new 1/1')
    expect(queue()).toMatchObject({ practice: true, seen: false, refill: true })
    act(() => queue().onAdvance())
    expect(screen.getByTestId('generation')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ripassa le sbagliate (1)' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/domande')
    click('Ripassa le sbagliate (1)')
    expect(session()).toBe('1:due1 1/1')
    act(() => queue().onEnd())
    await waitFor(() => expect(router.state.location.pathname).toBe('/lezioni/1'))
  })

  it('dall’unità le vaste restano fuori e alla fine si va avanti nello Studio', () => {
    state.items.push(item(1, 'wide', { type: 'vasta', unit_ids: ['1.1', '1.2'] }))
    const onDone = vi.fn()
    const router = createMemoryRouter([{ path: '/', element: <UnitQuestions lessonId={1} unitId="1.2" title="I tamponi" onBack={vi.fn()} onDone={onDone} doneLabel="Unità successiva" /> }])
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>)
    expect(session()).toBe('1:new 1/1')
    act(() => queue().onAdvance())
    click('Unità successiva')
    expect(onDone).toHaveBeenCalledOnce()
  })
})

describe('impostazioni della pagina', () => {
  it('col limite fa poche domande alla volta e poi continua con le altre', async () => {
    state.preferences['recall.ripasso'] = { limit: 1 }
    open()
    expect(session()).toBe('1:due1 1/1')
    act(() => queue().onReviewed())
    act(() => queue().onAdvance())
    fireEvent.click(screen.getByRole('button', { name: 'Continua con 1' }))
    await waitFor(() => expect(screen.getByTestId('session')).toBeInTheDocument())
  })

  it('il massimo al giorno conta le domande già fatte oggi e vale solo per quelle in scadenza', () => {
    state.preferences['recall.ripasso'] = { daily: 5 }
    state.doneToday = 4
    const { unmount } = open()
    expect(session()).toBe('1:due1 1/1')
    click('Filtri e impostazioni')
    expect(screen.getByRole('button', { name: 'Ripassa 1' })).toBeInTheDocument()
    unmount()
    resetShared()

    state.doneToday = 5
    const capped = open()
    expect(screen.getByRole('status')).toHaveTextContent('Hai finito le domande di oggi.')
    expect(screen.getByTestId('daily-capped')).toHaveTextContent('Ne restano 2 in scadenza.')
    // Scegliendole dai filtri si va avanti lo stesso.
    click('Scegli le domande')
    click('Ripassa 2')
    expect(session()).toBe('1:due1 1/2')
    capped.unmount()
    resetShared()

    open('/domande?lezioni=1')
    expect(session()).toBe('1:new 1/1')
  })

  it('valutazione alla fine: le risposte avanzano e gli esiti arrivano in fondo', () => {
    state.preferences['recall.ripasso'] = { later: true }
    open()
    const held = { question: { id: 'due1' }, choice: 1, correct: false }
    act(() => queue().onHold!(held))
    expect(session()).toBe('1:due2 2/2')
    // Saltando, la domanda resta prima degli esiti.
    act(() => queue().onSkip())
    expect(session()).toBe('1:due2 2/2')
    act(() => queue().onHold!())
    expect(session()).toMatch(/^1:due1/)
    expect(queue()).toMatchObject({ resultsLeft: 2, held })
    expect(queue().onHold).toBeUndefined()
    expect(screen.getByTestId('questions-count')).toHaveTextContent('2 esiti')
    act(() => queue().onAdvance())
    act(() => queue().onAdvance())
    expect(screen.getByRole('status')).toHaveTextContent('Hai finito queste domande.')
  })

  it('la soglia si salva per tutta l’app, anche chiudendo subito', () => {
    open()
    click('Filtri e impostazioni')
    fireEvent.change(screen.getByRole('slider', { name: 'Corretta da' }), { target: { value: '70' } })
    expect(screen.getByTestId('correct-threshold-value')).toHaveTextContent('70%')
    click('Chiudi e applica')
    expect(state.saveRules.mock.calls[0][0]).toEqual({ votes_enabled: true, presave_check: true, auto_refill: false, correct_threshold: 70 })
  })
})

describe('filtri e selezione', () => {
  it('chiudere senza cambiare niente lascia il ripasso; cambiare filtro e chiudere lo applica tenendo la domanda aperta', () => {
    open()
    act(() => queue().onSkip())
    click('Filtri e impostazioni')
    click('Chiudi e applica')
    expect(session()).toBe('1:due2 1/2')

    click('Filtri e impostazioni')
    expect(rows()).toEqual(['1:due1', '1:due2'])
    fireEvent.click(screen.getByText('Corrette', { exact: true }))
    expect(rows()).toEqual(['1:due2'])
    click('Ripassa 1')
    expect(session()).toBe('1:due2 1/1')
    expect(queue().practice).toBe(false)
  })

  it('la selezione si accumula fra filtri diversi e si ripassa solo quella', () => {
    open('/domande?lezioni=1')
    click('Filtri e impostazioni')
    expect(screen.queryByRole('checkbox')).toBeNull()
    click('Seleziona domande')
    expect(screen.getByRole('button', { name: 'Ripassa 0' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleziona: Domanda new' }))
    click('Togli la lezione')
    fireEvent.change(screen.getByLabelText('Cerca lezione'), { target: { value: 'forze' } })
    expect(rows()).toEqual(['2:other'])
    click('Seleziona tutte le filtrate')
    expect(screen.getByTestId('question-pool-count')).toHaveTextContent('2 scelte')
    click('Ripassa 2')
    expect(session()).toBe('1:new 1/2')
    // Riaprendo restano spuntate; togliendo tutte le filtrate resta l'altra.
    click('Filtri e impostazioni')
    click('Togli tutte le filtrate')
    expect(screen.getByTestId('question-pool-count')).toHaveTextContent('1 scelta')
  })

  it('l’unità si sceglie solo con una lezione precisa e si azzera cambiandola', () => {
    open()
    click('Filtri e impostazioni')
    expect(screen.getByLabelText('Unità')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Cerca lezione'), { target: { value: 'acidi' } })
    fireEvent.click(screen.getAllByText('Tutte', { exact: true })[1])
    fireEvent.change(screen.getByLabelText('Unità'), { target: { value: '1.2' } })
    expect(rows()).toEqual(['1:new'])
    fireEvent.change(screen.getByLabelText('Cerca lezione'), { target: { value: '' } })
    expect(screen.getByLabelText('Unità')).toBeDisabled()
    expect(rows()).toHaveLength(5)
  })

  it('ogni riga apre le risposte date e cambia lo stato', () => {
    open('/domande?lezioni=1&mostra=risposte')
    expect(rows()).toEqual(['1:due1', '1:due2', '1:seen'])
    const row = screen.getAllByRole('listitem').find(entry => entry.dataset.question === '1:seen')!
    fireEvent.click(within(row).getByRole('button', { name: 'Risposte date: 1' }))
    expect(within(row).getByText('La mia risposta')).toBeInTheDocument()
    fireEvent.click(within(row).getByRole('button', { name: 'Azioni sulla domanda' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Segna da porre' }))
    expect(state.action).toHaveBeenCalledWith({ lessonId: 1, questionId: 'seen', action: 'pending' })
  })

  it('due indirizzi aperti a mano non si scambiano il ripasso', () => {
    open('/domande?lezioni=1').unmount()
    open('/domande?lezioni=1&mostra=risposte')
    expect(rows()).toEqual(['1:due1', '1:due2', '1:seen'])
  })

  it('le domande scelte restano uscendo e tornando dalla barra, quelle della lezione no', async () => {
    const first = open('/domande?domande=1:new,2:other')
    await act(async () => queue().onAdvance())
    const left = session()
    first.unmount()
    const second = open()
    expect(session()).toBe(left)
    await act(async () => queue().onAdvance())
    second.unmount()
    const third = open('/domande?lezioni=1')
    third.unmount()
    open()
    expect(session()).toBe('1:due1 1/2')
  })
})

describe('su due dispositivi', () => {
  const chosen = '/domande?domande=1:new,1:seen,2:other'
  const advanceOne = (review: SavedReview) => ({ pool: { ...review.pool, queue: review.pool.queue.slice(1), position: review.pool.position + 1 } })

  it('il tablet va avanti e questa pagina lo segue', async () => {
    open(chosen)
    await act(async () => {})
    const keys = savedKeys()
    await tablet(advanceOne)
    expect(session()).toBe(`${keys[1] === 'other' ? 2 : 1}:${keys[1]} 2/3`)
    await tablet(review => ({ pool: { ...review.pool, queue: [], position: 4 } }))
    expect(screen.getByRole('status')).toHaveTextContent('Hai finito queste domande.')
  })

  it('appena risposta, per gli altri la domanda è finita; qui resta l’esito', async () => {
    open(chosen)
    await act(async () => {})
    const [first, second, third] = savedKeys()
    await progress({ taken: true, engaged: true, evaluating: true })
    expect(savedKeys()).toEqual([second, third])
    expect((shared.value.review as SavedReview).evaluating?.questionId).toBe(first)
    await progress({ taken: true, engaged: true })
    await tablet(advanceOne)
    expect(session()).toContain(`:${first} `)
    await act(async () => queue().onAdvance())
    expect(session()).toContain(`:${third} 3/3`)
    expect(savedKeys()).toEqual([third])
  })

  it('una risposta cominciata qui non si perde e la domanda non torna in coda', async () => {
    open(chosen)
    await act(async () => {})
    const [first, , third] = savedKeys()
    await progress({ engaged: true })
    await tablet(review => ({ pool: { ...review.pool, queue: review.pool.queue.slice(2), position: 3 } }))
    expect(session()).toContain(`:${first} `)
    expect(savedKeys()).toEqual([third])
    await act(async () => queue().onAdvance())
    expect(session()).toContain(`:${third} 3/3`)
  })

  it('avanti tutti e due nello stesso momento: nessuna domanda fatta si ripete', async () => {
    open(chosen)
    await act(async () => {})
    const [, second, third] = savedKeys()
    // Il tablet salta la prima mentre qui le si risponde, e l'avviso non è ancora arrivato.
    await tablet(review => ({ pool: { ...review.pool, queue: [...review.pool.queue.slice(1), review.pool.queue[0]] } }), false)
    await act(async () => queue().onAdvance())
    expect(session()).toContain(`:${second} `)
    await waitFor(() => expect(savedKeys()).toEqual([second, third]))
  })

  it('le domande scelte qui prendono il posto di quelle del tablet', async () => {
    open()
    await act(async () => {})
    await tablet(advanceOne, false)
    click('Filtri e impostazioni')
    fireEvent.click(screen.getByRole('button', { name: 'Azzera i filtri' }))
    await act(async () => click('Ripassa 5'))
    await waitFor(() => expect(savedKeys()).toHaveLength(5))
  })

  it('una vasta a metà si ricarica quando altrove arriva una risposta', async () => {
    open(chosen)
    await act(async () => {})
    const before = session()
    const mounted = screen.getByTestId('session')
    await tablet(review => ({ rounds: { key: `${review.pool.queue[0].lessonId}:${review.pool.queue[0].questionId}`, count: 1 } }))
    expect(session()).toBe(before)
    expect(screen.getByTestId('session')).not.toBe(mounted)
    expect((shared.value.review as SavedReview).rounds?.count).toBe(1)
    expect(shared.value.client).toBe('tablet')
  })

  it('«Termina» sul tablet non chiude il ripasso aperto qui', async () => {
    open(chosen)
    await act(async () => {})
    const before = session()
    await act(async () => { shared.save('tablet', shared.value.rev as number, null); shared.listeners.forEach(listener => listener()) })
    expect(session()).toBe(before)
  })
})
