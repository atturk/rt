import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { MemoryRouter } from 'react-router'

import type { StudyUnit } from '@/api/recall'
import type { StudyPrediction } from '@/api/studyPredictions'

import { RecallAfterUnit, StudyPredictions } from './StudyPredictions'

const state = vi.hoisted(() => ({
  units: {} as Record<string, StudyPrediction>,
  mutate: vi.fn(),
  forget: vi.fn(),
}))

const plan = vi.hoisted(() => ({ data: undefined as unknown, setSession: vi.fn(), setPause: vi.fn(), start: vi.fn(), skip: vi.fn(), clear: vi.fn(), seen: vi.fn() }))
vi.mock('@/api/studySessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/studySessions')>()
  const m = (fn: () => unknown) => ({ mutate: fn, isPending: false, error: null })
  return {
    ...actual,
    useStudyPlan: () => ({ data: plan.data, isFetched: true, isError: false, error: null }),
    useSetSession: () => m(plan.setSession), useSetPause: () => m(plan.setPause), useStartPause: () => m(plan.start),
    useSkipPause: () => m(plan.skip), useClearSession: () => m(plan.clear), useSummarySeen: () => m(plan.seen),
  }
})

vi.mock('@/api/studyPredictions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/studyPredictions')>()
  return {
    ...actual,
    useStudyPredictions: () => ({ data: { units: state.units, recalls: {} }, isError: false }),
    useSavePrediction: () => ({ mutate: state.mutate, reset: vi.fn(), isPending: false, isError: false }),
    useForgetPrediction: () => ({ mutate: state.forget, isPending: false }),
  }
})

const UNITS = [
  { id: '1.1', title: 'Continuità didattica', html: '', markdown: '', questions: 0, pending: {} },
  { id: '1.2', title: 'Acidosi metabolica', html: '', markdown: '', questions: 0, pending: {} },
] as unknown as StudyUnit[]

function prediction(unitId: string, scores: [number, number, number], text = 'Parlerà di acidi'): StudyPrediction {
  return {
    unit_id: unitId, text, is_voice: false, source: 'decision', created_at: '2026-12-27T10:00:00Z',
    scores: { copertura: scores[0], correttezza: scores[1], attinenza: scores[2] },
  } as StudyPrediction
}

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>)
}

beforeEach(() => {
  state.units = {}; state.mutate.mockReset(); plan.data = undefined
  ;[plan.setSession, plan.setPause, plan.start, plan.skip, plan.clear, plan.seen].forEach((fn) => fn.mockReset())
})

const THREE = [...UNITS, { id: '2.1', title: 'Alcalosi', html: '', markdown: '', questions: 0, pending: {} }] as unknown as StudyUnit[]
const basePlan = (extra: object = {}) => ({
  session: null, history: [], estimates: { '1.1': 4, '1.2': 9, '2.1': 7 },
  rate: { wpm: 180, source: 'impostata', speed: 180, lesson_samples: 0 }, lesson_complete: false, summary_seen: false,
  compass: 'normale', now: '2026-12-28T00:00:00Z', ...extra,
})
const openSession = (pause: object | null = null, extra: object = {}) => ({
  id: 's1', unit_ids: ['1.1', '1.2'], created_at: '2026-12-28T00:00:00Z', completed_at: pause ? '2026-12-28T00:30:00Z' : null,
  pause_minutes: 10, active_seconds: 0, estimate_minutes: 13, done_unit_ids: [], excluded_unit_ids: [], pause, ...extra,
})

describe('Sessione nella bussola', () => {
  it('due clic sui mirini fissano inizio e fine; il tooltip dice la fine e i minuti', () => {
    plan.data = basePlan()
    wrap(<StudyPredictions lessonId={1} title="L" units={THREE} onStart={vi.fn()} />)
    const targets = screen.getAllByTestId('session-target')
    expect(targets[0]).toHaveAccessibleName('Inizio della sessione')
    fireEvent.click(targets[0])
    expect(screen.getByTestId('study-session-text')).toHaveTextContent('Scegli l’ultima unità della sessione')
    expect(targets[1]).toHaveAccessibleName(/^Fine della sessione · ~\d+ min · 2 selezionate · 1 rimanenti$/)
    expect(targets[2]).toHaveAccessibleName('Fine della sessione · ~20 min · 3 selezionate · 0 rimanenti')
    fireEvent.click(targets[2])
    expect(plan.setSession).toHaveBeenCalledWith({ first: '1.1', last: '2.1', pauseMinutes: 10 })
  })

  it('l’icona della sessione veloce prende le unità fino a ~45 min; con la sessione un clic sposta il bordo più vicino', () => {
    plan.data = basePlan()
    const { unmount } = wrap(<StudyPredictions lessonId={1} title="L" units={THREE} onStart={vi.fn()} />)
    fireEvent.click(screen.getByTestId('study-session-quick'))
    expect(plan.setSession).toHaveBeenCalledWith({ first: '1.1', last: '2.1', pauseMinutes: 10 })
    unmount()
    plan.data = basePlan({ session: openSession() })
    wrap(<StudyPredictions lessonId={1} title="L" units={THREE} onStart={vi.fn()} />)
    const rows = screen.getAllByTestId('prediction-row')
    // Previsioni solo sulle unità della sessione.
    expect(within(rows[2]).queryByTestId('prediction-voice')).not.toBeInTheDocument()
    expect(within(rows[0]).getByTestId('prediction-voice')).toBeInTheDocument()
    fireEvent.click(screen.getAllByTestId('session-target')[2])
    expect(plan.setSession).toHaveBeenLastCalledWith({ first: '1.1', last: '2.1', pauseMinutes: null })
    expect(screen.getByTestId('session-pause')).toHaveAttribute('data-state', 'waiting')
    const duration = screen.getByRole('button', { name: 'Durata della pausa, 10 minuti e 0 secondi' })
    fireEvent.click(duration)
    const durationPicker = screen.getByRole('dialog', { name: 'Durata della pausa' })
    fireEvent.change(within(durationPicker).getByRole('slider', { name: 'Minuti' }), { target: { value: '8' } })
    fireEvent.click(within(durationPicker).getByRole('button', { name: 'Applica' }))
    expect(plan.setPause).toHaveBeenLastCalledWith(8)
    fireEvent.click(duration)
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('slider', { name: 'Secondi' }), { target: { value: '15' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Applica' }))
    expect(screen.getByRole('button', { name: 'Durata della pausa, 10 minuti e 15 secondi' })).toBeVisible()
    expect(plan.setPause).toHaveBeenCalledTimes(1)
  })

  it('pausa pronta: icone per mettersi alla prova, iniziare e togliere; in corso: conto alla rovescia e salta', () => {
    plan.data = basePlan({ compass: 'pausa', session: openSession({ state: 'ready', ready_at: '2026-12-28T00:30:00Z' }) })
    const { unmount } = wrap(<StudyPredictions lessonId={1} title="L" units={THREE} onStart={vi.fn()} />)
    const pause = screen.getByTestId('session-pause')
    expect(pause).toHaveAttribute('data-state', 'ready')
    expect(within(pause).getByTestId('session-test')).toHaveAccessibleName('Mettimi alla prova sulla sessione')
    fireEvent.click(within(pause).getByTestId('session-pause-start'))
    expect(plan.start).toHaveBeenCalled()
    fireEvent.click(within(pause).getByTestId('session-pause-remove'))
    expect(plan.setPause).toHaveBeenCalledWith(0)
    unmount()
    const ends = new Date(Date.now() + 5 * 60_000 + 500).toISOString()
    plan.data = basePlan({ compass: 'pausa', session: openSession({ state: 'running', ends_at: ends }) })
    wrap(<StudyPredictions lessonId={1} title="L" units={THREE} onStart={vi.fn()} />)
    expect(screen.getByTestId('session-pause-countdown')).toHaveTextContent(/^0[45]:\d\d$/)
    fireEvent.click(screen.getByTestId('session-pause-skip'))
    expect(plan.skip).toHaveBeenCalled()
  })

  it('lezione finita: riepilogo con le sessioni, e la bussola verde si spegne aprendolo', () => {
    plan.data = basePlan({ lesson_complete: true, compass: 'riepilogo', history: [
      { id: 'a', unit_ids: ['1.1', '1.2'], active_seconds: 2460, estimate_minutes: 13, pause_minutes: 10, pause_done: true, completed_at: '2026-12-27T20:00:00Z' },
    ] })
    wrap(<StudyPredictions lessonId={1} title="L" units={THREE} onStart={vi.fn()} />)
    const summary = screen.getByTestId('study-lesson-summary')
    expect(summary).toHaveTextContent('Sessione 1 · 1.1–1.2')
    expect(summary).toHaveTextContent('41 min')
    expect(within(summary).getByTestId('study-summary-review')).toHaveAccessibleName('Ripassa la lezione')
    expect(plan.seen).toHaveBeenCalledTimes(1)
  })
})

describe('Pagina delle previsioni', () => {
  it('ha il titolo della lezione, la spiegazione nella bussola e un microfono e un testo per ogni unità', () => {
    const onStart = vi.fn()
    wrap(<StudyPredictions lessonId={1} title="Equilibrio acido-base" units={UNITS} onStart={onStart} />)
    expect(screen.getByRole('heading', { name: 'Equilibrio acido-base' })).toBeInTheDocument()
    expect(screen.queryByText(/bussola/i)).not.toBeInTheDocument()
    expect(screen.getByTestId('study-predictions-help')).toHaveAccessibleName('Cos’è questa pagina')
    const rows = screen.getAllByTestId('prediction-row')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByTestId('prediction-voice')).toBeInTheDocument()
    expect(within(rows[0]).getByTestId('prediction-write')).toBeInTheDocument()
    expect(screen.queryByTestId('study-predictions-summary')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('study-predictions-start'))
    expect(onStart).toHaveBeenCalled()
  })

  it('scrivi la previsione e confronta manda il testo al server', () => {
    plan.data = basePlan()
    wrap(<StudyPredictions lessonId={1} title="Lezione" units={UNITS} onStart={() => {}} />)
    const row = screen.getAllByTestId('prediction-row')[1]
    fireEvent.click(within(row).getByTestId('prediction-write'))
    expect(within(row).getByTestId('prediction-actions')).toHaveTextContent('~9 min')
    expect(within(row).queryByTestId('prediction-write')).not.toBeInTheDocument()
    fireEvent.change(within(row).getByTestId('prediction-input'), { target: { value: 'pH, bicarbonati' } })
    fireEvent.click(within(row).getByTestId('prediction-submit'))
    expect(state.mutate).toHaveBeenCalledWith({ unitId: '1.2', text: 'pH, bicarbonati', isVoice: false }, expect.anything())
  })

  it('con la previsione salvata mostra i tre punteggi, la media, vedi e rifai', () => {
    state.units = { '1.1': prediction('1.1', [60, 90, 75]) }
    wrap(<StudyPredictions lessonId={1} title="Lezione" units={UNITS} onStart={() => {}} />)
    expect(screen.getByTestId('study-predictions-summary')).toHaveTextContent('1 di 2 previste · media 75')
    const [row, withoutPrediction] = screen.getAllByTestId('prediction-row')
    expect(within(withoutPrediction).queryByTestId('prediction-score')).not.toBeInTheDocument()
    expect(within(row).getAllByTestId('prediction-score').map(s => s.getAttribute('aria-label'))).toEqual(['Copertura 60', 'Correttezza 90', 'Attinenza 75'])
    expect(screen.queryByTestId('prediction-text')).not.toBeInTheDocument()
    fireEvent.click(within(row).getByTestId('prediction-show'))
    expect(screen.getByTestId('prediction-text')).toHaveTextContent('Parlerà di acidi')
    fireEvent.click(within(row).getByTestId('prediction-redo'))
    expect(within(row).getByTestId('prediction-input')).toHaveValue('')
  })

  it('rifacendo la previsione il cestino accanto ai minuti la dimentica', () => {
    state.units = { '1.1': prediction('1.1', [60, 90, 75]) }
    wrap(<StudyPredictions lessonId={1} title="Lezione" units={UNITS} onStart={() => {}} />)
    const row = screen.getAllByTestId('prediction-row')[0]
    expect(within(row).queryByTestId('prediction-forget')).not.toBeInTheDocument()
    fireEvent.click(within(row).getByTestId('prediction-redo'))
    expect(within(row).getByTestId('prediction-forget')).toHaveAccessibleName('Dimentica la previsione')
    fireEvent.click(within(row).getByTestId('prediction-forget'))
    expect(state.forget).toHaveBeenCalledWith('1.1', expect.anything())
    expect(within(screen.getAllByTestId('prediction-row')[1]).queryByTestId('prediction-forget')).not.toBeInTheDocument()
  })
})

describe('Ora dillo tu', () => {
  it('senza previsione mostra solo i punteggi, senza differenza', () => {
    wrap(<RecallAfterUnit lessonId={1} unitId="1.1" recall={prediction('1.1', [80, 85, 90])} />)
    const scores = screen.getByTestId('recall-after-scores')
    expect(scores).toHaveTextContent('Copertura 80')
    expect(scores).not.toHaveTextContent('rispetto alla previsione')
    expect(scores.textContent).not.toMatch(/[+−]\d/)
  })

  it('con la previsione mostra quanto è cambiato ogni punteggio', () => {
    wrap(<RecallAfterUnit lessonId={1} unitId="1.1" prediction={prediction('1.1', [50, 90, 80])} recall={prediction('1.1', [80, 85, 90])} />)
    const scores = screen.getByTestId('recall-after-scores')
    expect(scores).toHaveTextContent('+30')
    expect(scores).toHaveTextContent('−5')
    expect(scores).toHaveTextContent('+10')
    expect(scores).toHaveTextContent('rispetto alla previsione')
  })

  it('il racconto si salva come richiamo, separato dalla previsione', () => {
    wrap(<RecallAfterUnit lessonId={1} unitId="1.1" />)
    fireEvent.click(screen.getByTestId('recall-after-write'))
    fireEvent.change(screen.getByTestId('recall-after-input'), { target: { value: 'Ricordo il pH' } })
    fireEvent.click(screen.getByTestId('recall-after-submit'))
    expect(state.mutate).toHaveBeenCalledWith({ unitId: '1.1', text: 'Ricordo il pH', isVoice: false, kind: 'richiamo' }, expect.anything())
  })
})
