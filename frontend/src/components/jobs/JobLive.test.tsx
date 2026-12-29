import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { PhaseProgress } from './PhaseProgress'
import { JobLive } from './JobLive'

const state = vi.hoisted(() => ({
  job: { isPending: false, isError: false, data: undefined as unknown },
  events: [] as unknown[],
  status: 'open',
  cancel: vi.fn(),
  close: vi.fn(),
  confirmSpend: vi.fn(),
  settings: undefined as unknown,
}))

vi.mock('@/api/jobs', () => ({
  useJob: () => state.job,
  useJobEvents: () => ({ events: state.events, status: state.status }),
  useCancelJob: () => ({ mutate: state.cancel, isPending: false, isError: false }),
  useCloseJob: () => ({ mutate: state.close, reset: vi.fn(), isPending: false, isError: false }),
  useConfirmJobSpend: () => ({ mutate: state.confirmSpend, isPending: false, isError: false }),
  useRetryJob: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useDismissJob: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
}))
vi.mock('@/components/lessons/NewLessonDialog', () => ({ NewLessonDialog: ({ initialJob }: { initialJob: { payload: unknown } }) => <div data-testid="correct-lesson">{JSON.stringify(initialJob.payload)}</div> }))
vi.mock('@/api/settings', () => ({ useSettings: () => ({ data: state.settings }) }))
vi.mock('@/api/hooks', () => ({
  useLessons: () => ({ data: [{ id: 3, titolo: 'Il rene', materia: 'FISIOLOGIA', data: '2026-09-20' }] }),
}))

function renderJob(job: Record<string, unknown>, compact = false) {
  state.job = { isPending: false, isError: false, data: { id: 'j1', type: 'run_pipeline', payload: {}, lesson_id: 3, cancel_requested: false, dismissed: false, ...job } }
  render(
    <MemoryRouter>
      <JobLive jobId="j1" compact={compact} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  state.events = []
  state.status = 'open'
  state.cancel.mockReset()
  state.close.mockReset()
  state.confirmSpend.mockReset()
  state.settings = undefined
})

describe('JobLive', () => {
  it('mentre carica lo dice', () => {
    state.job = { isPending: true, isError: false, data: undefined }
    render(
      <MemoryRouter>
        <JobLive jobId="j1" />
      </MemoryRouter>,
    )
    expect(screen.getByText('Carico il job…')).toBeInTheDocument()
  })

  it('un job in corso mostra fase, avanzamento ed eventi, e si annulla', () => {
    state.events = [
      { id: 1, type: 'phase_started', payload: { phase: 'review', step: 4, total_steps: 5 }, created_at: '2026-09-20T10:00:00Z' },
      { id: 2, type: 'notice', payload: { message: 'Quota quasi finita', level: 'warning' }, created_at: '2026-09-20T10:00:01Z' },
    ]
    renderJob({ state: 'running', progress: { phase: 'review', current: 8, total: 32, unit_id: '2.1' } })
    expect(screen.getByTestId('phase-progress-title')).toHaveTextContent('Verifica · unità 8 di 32')
    expect(screen.getByRole('progressbar', { name: 'Avanzamento totale' })).toHaveAttribute('aria-valuenow', '25')
    expect(screen.getByText('2.1')).toBeInTheDocument()
    const log = screen.getByRole('log', { name: 'Eventi del job' })
    expect(log).toHaveTextContent('Verifica: avviata (4/5)')
    expect(log).toHaveTextContent('Quota quasi finita')
    expect(screen.getByTestId('stream-status')).toHaveTextContent('Eventi dal vivo')
    expect(screen.getByRole('link', { name: /Il rene/ })).toHaveAttribute('href', '/lezioni/3')
    fireEvent.click(screen.getByRole('button', { name: 'Annulla job' }))
    expect(state.cancel).toHaveBeenCalledWith('j1')
  })

  it('in coda aspetta il worker; con annullamento già chiesto non offre di nuovo Annulla', () => {
    renderJob({ state: 'queued', cancel_requested: true })
    expect(screen.getByTestId('phase-progress-title')).toHaveTextContent('In coda · in attesa del worker')
    expect(screen.getByText(/annullamento richiesto/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Annulla job' })).toBeNull()
    expect(screen.getByText('Nessun evento per ora.')).toBeInTheDocument()
  })

  it("in attesa dell'approvazione della scaletta porta alla pagina della scaletta", () => {
    renderJob({ state: 'waiting_for_decision', decision: { kind: 'outline_approval' } })
    expect(screen.getByTestId('job-decision')).toHaveTextContent('devi approvare la scaletta')
    expect(screen.getByRole('link', { name: 'Rivedi la scaletta' })).toHaveAttribute('href', '/lezioni/3')
  })

  it('mostra stime, costi sconosciuti e lotti in corso prima della conferma', () => {
    renderJob({
      state: 'waiting_for_decision',
      decision: {
        kind: 'lesson_spend_limit',
        payload: { limit_usd: 0.1, next_unknown_calls: 2, submitted_batches: 1, submitted_requests: 3 },
      },
    })
    expect(screen.getByTestId('job-decision')).toHaveTextContent('Soglia 0,10 $')
    expect(screen.getByTestId('job-decision')).toHaveTextContent('Senza stima (2)')
    expect(screen.getByTestId('job-decision')).toHaveTextContent('Lotti già inviati (1) · Richieste (3)')
    expect(state.confirmSpend).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Conferma e riprendi' }))
    expect(state.confirmSpend).toHaveBeenCalledWith('j1')
  })

  it('l\'avanzamento in lezione e nell\'elenco dei job offre Annulla; il dettaglio del job non lo ripete', () => {
    renderJob({ state: 'running' })
    expect(screen.getAllByRole('button', { name: /^Annulla/ })).toHaveLength(1)
    cleanup()
    render(<MemoryRouter><PhaseProgress jobId="j1" /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }))
    expect(state.cancel).toHaveBeenCalledWith('j1')
  })

  it('in attesa del provider mostra stato con orologio e messaggio informativo sulle 24 ore', () => {
    renderJob({ state: 'waiting_for_provider' })
    expect(screen.getByText('In attesa del fornitore')).toBeInTheDocument()
    expect(screen.getByTestId('job-waiting-provider')).toHaveTextContent('Le risposte arrivano entro 24 ore, a costo ridotto. RT le riceve anche con la finestra chiusa.')
    expect(screen.getByRole('button', { name: 'Annulla job' })).toBeInTheDocument()
    cleanup()
    render(<MemoryRouter><PhaseProgress jobId="j1" /></MemoryRouter>)
    expect(screen.getByTestId('phase-progress-title')).toHaveTextContent('In attesa del fornitore')
    expect(screen.getByTestId('phase-waiting-provider')).toHaveTextContent('Le risposte arrivano entro 24 ore, a costo ridotto.')
  })

  it('un job fallito già riprovato mostra errore e nuovo tentativo, senza Riprova né Annulla', () => {
    renderJob({ state: 'failed', error: 'Chiave API non valida', retried_by: 'j2' })
    expect(screen.getByTestId('job-error')).toHaveTextContent('Chiave API non valida')
    expect(screen.getByRole('link', { name: 'Segui il nuovo tentativo' })).toHaveAttribute('href', '/job/j2')
    expect(screen.queryByRole('button', { name: 'Riprova' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Annulla job' })).toBeNull()
  })

  it('un job fallito per modello immagini mancante mostra il link a /impostazioni/modelli', () => {
    renderJob({
      state: 'failed',
      error: 'Per leggere le immagini serve un modello di descrizione immagini. Sceglilo in Impostazioni › Modelli.',
      result: { code: 'missing_model', details: { phase: 'image_description', path: '/impostazioni/modelli' } },
    })
    expect(screen.getByTestId('job-error')).toHaveTextContent('Per leggere le immagini serve un modello di descrizione immagini.')
    expect(screen.getByTestId('missing-model-link')).toHaveAttribute('href', '/impostazioni/modelli')
  })

  it('senza chiave né modelli (dopo «Configura dopo») il job fallito riapre la configurazione guidata', () => {
    state.settings = { connections: [], phases: [] }
    renderJob({
      state: 'failed',
      error: 'Manca il modello per questa fase: completa la configurazione guidata o sceglilo in Impostazioni › Modelli. Poi usa Riprova.',
    })
    expect(screen.getByTestId('missing-model-setup-link')).toHaveAttribute('href', '/impostazioni/configurazione')
    expect(screen.queryByTestId('missing-model-link')).toBeNull()
  })

  it('un job completato porta alla lezione, tranne nella vista compatta', () => {
    renderJob({ state: 'succeeded' })
    expect(screen.getByRole('link', { name: 'Apri la lezione' })).toHaveAttribute('href', '/lezioni/3')
    cleanup()
    renderJob({ state: 'succeeded' }, true)
    expect(screen.queryByRole('link', { name: 'Apri la lezione' })).toBeNull()
  })

  it('un job fermo sulle issue si chiude (con conferma) senza annullarlo', () => {
    renderJob({ state: 'waiting_for_decision', decision: { kind: 'science_issue' } })
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi e decidi dopo' }))
    expect(screen.getByText(/Le segnalazioni restano da valutare nel pannello Verifica/)).toBeInTheDocument()
    expect(state.close).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi il job' }))
    expect(state.close.mock.calls[0][0]).toBe('j1')
    expect(state.cancel).not.toHaveBeenCalled()
  })

  it('senza una lezione (dati mancanti) il job in attesa si può solo annullare', () => {
    renderJob({ state: 'waiting_for_decision', decision: { kind: 'setup_metadata' }, lesson_id: null })
    expect(screen.queryByRole('button', { name: 'Chiudi e decidi dopo' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Annulla job' })).toBeInTheDocument()
  })

  it('un job chiuso dice dove decidere invece di "Job completato"', () => {
    renderJob({ state: 'succeeded', result: { closed: { kind: 'science_issue', message: 'Chiuso: le segnalazioni restano da valutare nel pannello Verifica' } } })
    expect(screen.getByTestId('job-closed')).toHaveTextContent('Chiuso: le segnalazioni restano da valutare nel pannello Verifica')
    expect(screen.getByRole('link', { name: 'Apri la Verifica' })).toHaveAttribute('href', '/lezioni/3/revisione')
    expect(screen.queryByText(/Job completato/)).toBeNull()
  })
})

it('un conflitto offre la correzione con le fonti e le opzioni del job', async () => {
  renderJob({ state: 'failed', result: { code: 'lesson_exists' }, payload: { audio: ['/uploads/audio.wav'], options: { materia: 'PATOLOGIA', date: '2026-10-21' } } })
  fireEvent.mouseEnter(screen.getByRole('button', { name: 'Riprova' }))
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Esiste già una lezione con questi dati')
  fireEvent.click(screen.getByRole('button', { name: 'Cambia i dati' }))
  expect(await screen.findByTestId('correct-lesson')).toHaveTextContent('/uploads/audio.wav')
  expect(screen.getByTestId('correct-lesson')).toHaveTextContent('PATOLOGIA')
})


it('la scheda della nuova lezione offre la stessa correzione del dettaglio job', async () => {
  state.job = { isPending: false, isError: false, data: { id: 'new-job', type: 'ingest_sources', state: 'failed', result: { code: 'lesson_exists' }, payload: { audio: ['/uploads/audio.wav'], options: { materia: 'PATOLOGIA', date: '2026-10-21' } } } }
  render(<MemoryRouter><PhaseProgress jobId="new-job" /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'Cambia i dati' }))
  expect(await screen.findByTestId('correct-lesson')).toHaveTextContent('/uploads/audio.wav')
  expect(screen.getByTestId('correct-lesson')).toHaveTextContent('PATOLOGIA')
})

it('con 3 tracce mostra una riga per processo, barra indeterminata senza total e registro chiuso di default ricordato in localStorage', () => {
  state.events = [
    { id: 1, type: 'phase_started', payload: { phase: 'outline', step: 2, total_steps: 5 }, created_at: '2026-09-20T10:00:00Z' },
  ]
  state.job = {
    isPending: false,
    isError: false,
    data: {
      id: 'j-tracks',
      type: 'run_pipeline',
      state: 'running',
      payload: { inputs: ['lezione.m4a'], options: {} },
      cancel_requested: false,
      dismissed: false,
      progress: {
        phase: 'outline',
        tracks: {
          transcription: { label: 'Trascrizione', current: 100, total: 100, state: 'done' },
          materials: { label: 'Foto e materiali', current: 3, total: 7, state: 'running', message: 'Lettura di foto.jpg: pagina 1 di 1' },
          outline: { label: 'Scaletta', current: null, total: null, state: 'running' },
        },
      },
    },
  }
  const view = render(<MemoryRouter><PhaseProgress jobId="j-tracks" /></MemoryRouter>)
  expect(screen.getByRole('progressbar', { name: 'Avanzamento totale' })).toBeInTheDocument()
  const list = screen.getByTestId('phase-tracks')
  expect(list.children).toHaveLength(3)
  expect(screen.getByTestId('phase-track-transcription')).toHaveAttribute('data-track-state', 'done')
  expect(screen.getByTestId('phase-track-materials')).toHaveAttribute('data-track-state', 'running')
  expect(screen.getByTestId('phase-track-detail-materials')).toHaveTextContent('3 di 7')
  expect(screen.getByTestId('phase-track-percent-materials')).toHaveTextContent('43%')
  expect(screen.getByTestId('phase-track-outline')).toHaveAttribute('data-track-state', 'running')
  expect(screen.getByTestId('phase-track-indeterminate-outline')).toBeInTheDocument()

  expect(screen.queryByRole('log', { name: 'Eventi dal vivo' })).toBeNull()
  expect(document.querySelector('[role="log"]')).toHaveAttribute('hidden')
  const toggle = screen.getByRole('button', { name: 'Mostra eventi' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')

  fireEvent.click(toggle)
  expect(screen.getByRole('log', { name: 'Eventi dal vivo' })).not.toHaveAttribute('hidden')
  expect(localStorage.getItem('rt-device:phase-progress-events-open')).toBe('true')

  view.unmount()
  render(<MemoryRouter><PhaseProgress jobId="j-tracks" /></MemoryRouter>)
  expect(screen.getByRole('log', { name: 'Eventi dal vivo' })).not.toHaveAttribute('hidden')
})
