import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { StudyUnit } from '@/api/recall'
import type { StudyPrediction } from '@/api/studyPredictions'

import { RecallAfterUnit, StudyPredictions } from './StudyPredictions'

const state = vi.hoisted(() => ({
  units: {} as Record<string, StudyPrediction>,
  mutate: vi.fn(),
}))

vi.mock('@/api/studyPredictions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/studyPredictions')>()
  return {
    ...actual,
    useStudyPredictions: () => ({ data: { units: state.units, recalls: {} }, isError: false }),
    useSavePrediction: () => ({ mutate: state.mutate, reset: vi.fn(), isPending: false, isError: false }),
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
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

beforeEach(() => { state.units = {}; state.mutate.mockReset() })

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
    wrap(<StudyPredictions lessonId={1} title="Lezione" units={UNITS} onStart={() => {}} />)
    const row = screen.getAllByTestId('prediction-row')[1]
    fireEvent.click(within(row).getByTestId('prediction-write'))
    fireEvent.change(within(row).getByTestId('prediction-input'), { target: { value: 'pH, bicarbonati' } })
    fireEvent.click(within(row).getByTestId('prediction-submit'))
    expect(state.mutate).toHaveBeenCalledWith({ unitId: '1.2', text: 'pH, bicarbonati', isVoice: false }, expect.anything())
  })

  it('con la previsione salvata mostra i tre punteggi, la media, vedi e rifai', () => {
    state.units = { '1.1': prediction('1.1', [60, 90, 75]) }
    wrap(<StudyPredictions lessonId={1} title="Lezione" units={UNITS} onStart={() => {}} />)
    expect(screen.getByTestId('study-predictions-summary')).toHaveTextContent('1 di 2 previste · media 75')
    const row = screen.getAllByTestId('prediction-row')[0]
    expect(within(row).getAllByTestId('prediction-score').map(s => s.textContent)).toEqual(['Copertura 60', 'Correttezza 90', 'Attinenza 75'])
    expect(screen.queryByTestId('prediction-text')).not.toBeInTheDocument()
    fireEvent.click(within(row).getByTestId('prediction-show'))
    expect(screen.getByTestId('prediction-text')).toHaveTextContent('Parlerà di acidi')
    fireEvent.click(within(row).getByTestId('prediction-redo'))
    expect(within(row).getByTestId('prediction-input')).toHaveValue('')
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
