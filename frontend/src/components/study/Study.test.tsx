import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { vi } from 'vitest'

import { StudyFlow, UnitText } from './Study'
import type { Lesson } from '@/lib/format'
import { reviewKeys } from '@/api/hooks'
import { api } from '@/api/client'
import { PREFERENCES_KEY } from '@/lib/preferences'
import type { Element as EnrichmentElement } from '@/api/enrichment'

const PREDICTIONS_FIRST = vi.hoisted(() => ({ on: false }))
const PLAN = vi.hoisted(() => ({ data: undefined as unknown }))
vi.mock('@/api/studySessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/studySessions')>()
  return { ...actual, useStudyPlan: () => ({ data: PLAN.data, isFetched: true, isError: false }) }
})
vi.mock('@/lib/preferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/preferences')>()
  return {
    ...actual,
    // Le lezioni dei test sono tutte «da imparare»: le previsioni si aprono solo dove il test lo chiede.
    usePreference: <T,>(name: string, fallback: T) => name === 'study.parti-da-previsioni'
      ? [PREDICTIONS_FIRST.on as T, () => {}] as const
      : actual.usePreference(name, fallback),
  }
})


const LESSON: Lesson = {
  id: 1,
  materia: 'FISIOLOGIA',
  titolo: 'Emogasanalisi e acidosi',
  ora: '',
  data: '2026-10-02',
  folder_name: 'a',
  phases: { build: 'VALID', rewrite: 'VALID' },
  argomenti: '',
  docente: 'Rossi',
  is_sample: false,
  path: '',
  duration_seconds: 3600,
  unit_count: 3,
  pending_issues: 0,
  recall_pending: 0,
  study_learned: 0,
  study_learning: 0, study_ignored: 0,
  recall_questions: 3,
  media_count: 0,
}

const UNITS = [
  {
    id: '1.1',
    title: 'Continuità didattica',
    html: '<p>Contenuto 1 con <strong>grassetto</strong> e formula <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">x = 1</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="base"><span class="mord mathnormal">x</span><span class="mspace" style="margin-right:0.27778em;"></span><span class="mrel">=</span><span class="mspace" style="margin-right:0.27778em;"></span><span class="mord">1</span></span></span></span></p>',
    markdown: 'Contenuto 1 con **grassetto** e formula $x = 1$.\n\n![figura](figura.png)\n<!-- commento interno -->\n[allegato](doc.pdf)',
    key_concepts: ['Continuità, didattica', 'Lezione frontale'],
    questions: 2,
    pending: {},
  },
  { id: '1.2', title: 'Acidosi metabolica', html: '<p>Contenuto 2</p>', markdown: 'Contenuto 2', questions: 1, pending: {} },
  { id: '2.1', title: 'Prelievo arterioso', html: '<p>Contenuto 3</p>', markdown: 'Contenuto 3', questions: 0, pending: {} },
]

let mockSuggestions = false
let mockEnrichmentElements: EnrichmentElement[] = []
let mockUnits: typeof UNITS = UNITS
const progress = vi.hoisted(() => ({ status: vi.fn(), read: vi.fn() }))
vi.mock('@/api/studyProgress', () => ({
  useStudyStatus: () => ({ mutate: progress.status, isPending: false }),
  useStudyRead: () => ({ mutate: progress.read }),
}))
const predictionsState = vi.hoisted(() => ({ units: {} as Record<string, unknown>, recalls: {} as Record<string, unknown> }))
vi.mock('@/api/studyPredictions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/studyPredictions')>()
  return {
    ...actual,
    useStudyPredictions: () => ({ data: predictionsState, isError: false }),
    useSavePrediction: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false }),
  }
})
vi.mock('@/api/enrichment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/enrichment')>()
  return {
    ...actual,
    useEnrichment: () => ({
      data: { elements: mockEnrichmentElements },
    }),
  }
})
beforeEach(() => { vi.clearAllMocks(); PREDICTIONS_FIRST.on = false; predictionsState.units = {}; predictionsState.recalls = {}; mockSuggestions = false; mockEnrichmentElements = []; mockUnits = UNITS })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

vi.mock('@/api/recall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/recall')>()
  return {
    ...actual,
    useRecallTypes: () => ({ data: [...actual.BASE_RECALL_TYPES, { id: 'query-sql', nome: 'Query SQL', icona: 'Database', custom: true, available: false }] }),
    useStudyLesson: () => ({
      data: { id: 1, units: mockUnits.map(u => ({ ...u, suggested_qtype: 'mirata' })), has_audio: false, suggestions: mockSuggestions },
      isPending: false,
      isError: false,
    }),
  }
})

function CurrentLocation() {
  const location = useLocation()
  return <output data-testid="study-location">{location.pathname + location.search + location.hash}</output>
}

function renderStudy(
  entry: string | { pathname: string; search: string; state: { enter: string } } = '/',
  lessons: Lesson[] = [LESSON],
  onlyUnits?: string[],
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const makeElement = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <CurrentLocation />
        <StudyFlow lessons={lessons} onlyUnits={onlyUnits} back={{ to: '/', label: 'Esci' }} />
      </MemoryRouter>
    </QueryClientProvider>
  )
  const result = render(makeElement())
  return Object.assign(client, { rerenderStudy: () => result.rerender(makeElement()) })
}

describe('StudyFlow unit navigation', () => {
  it('unita apre la lettura richiesta e ripulisce solo i parametri di ingresso', () => {
    renderStudy('/studio/lezione/1?unita=1.2&filtro=si#ancora')
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.2')
    expect(screen.getByTestId('study-location')).toHaveTextContent('/studio/lezione/1?filtro=si#ancora')
    expect(screen.getByRole('link', { name: 'Esci' })).toHaveAttribute('href', '/lezioni/1#unit-1.2')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '2.1')
  })

  it('unita ha precedenza sull’ingresso dall’ultima unità', () => {
    renderStudy({ pathname: '/studio/lezione/1', search: '?unita=1.2', state: { enter: 'last' } })
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.2')
  })

  it('ripasso con domande apre la sessione dell’unità richiesta', () => {
    renderStudy('/studio/lezione/1?unita=1.2&azione=ripasso')
    expect(screen.getByTestId('recall-session-page')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Acidosi metabolica')
    expect(screen.getByTestId('study-location')).toHaveTextContent(/^\/studio\/lezione\/1$/)
    fireEvent.click(screen.getAllByRole('button', { name: 'Torna allo studio' })[0])
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.2')
  })

  it('ripasso senza domande porta alla schermata domande di quell’unità', () => {
    renderStudy('/studio/lezione/1?unita=2.1&azione=ripasso')
    expect(screen.getByTestId('recall-session-page')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Prelievo arterioso')
    expect(screen.getByTestId('study-location')).toHaveTextContent(/^\/studio\/lezione\/1$/)
    fireEvent.click(screen.getAllByRole('button', { name: 'Torna allo studio' })[0])
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '2.1')
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.2')
  })

  it('rilegge il job della stessa generazione e apre la Verifica per le unità selezionate', async () => {
    const accepted = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { job_id: 'generazione-42' }, response: new Response(null, { status: 202 }),
    } as never)
    const jobStatus = vi.fn()
      .mockResolvedValueOnce({ response: new Response(null, { status: 503 }) })
      .mockResolvedValueOnce({ data: { state: 'succeeded' }, response: new Response() })
    const issues = {
      pending: 1, total: 1, review_complete: false,
      items: [{ issue: { id: 'sci_1', unit_id: '2.1' }, decision: null, needs_reconfirmation: false }],
    }
    vi.spyOn(api, 'GET').mockImplementation((path, options) => {
      if (path === '/api/v1/jobs/{job_id}') return jobStatus(options)
      const data = path === '/api/v1/lessons/{lesson_id}/issues' ? issues : {}
      return Promise.resolve({ data, response: new Response() } as never)
    })

    renderStudy('/studio/lezione/1?parte=2.1', [LESSON], ['2.1'])
    fireEvent.click(screen.getByRole('button', { name: 'Genera le domande' }))
    const readAgain = await screen.findByRole('button', { name: 'Rileggi lo stato' })
    expect(screen.getByTestId('study-no-questions')).toHaveTextContent('(2.1)')
    expect(screen.queryByText('Genero le domande…')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Genera le domande' })).toBeNull()
    fireEvent.click(readAgain)

    expect(await screen.findByRole('link', { name: /^Verifica$/ })).toHaveAttribute('href', '/lezioni/1?panel=verifica&review_unit=2.1')
    expect(accepted).toHaveBeenCalledExactlyOnceWith('/api/v1/lessons/{lesson_id}/recall/generate', expect.objectContaining({
      body: expect.objectContaining({ unit_ids: ['2.1'] }),
    }))
    expect(jobStatus).toHaveBeenCalledTimes(2)
    for (const [options] of jobStatus.mock.calls) {
      expect(options).toEqual({ params: { path: { job_id: 'generazione-42' } } })
    }
  })

  it('un’unità inesistente ignora anche l’azione e conserva l’ingresso precedente', () => {
    renderStudy({ pathname: '/studio/lezione/1', search: '?unita=assente&azione=ripasso', state: { enter: 'last' } })
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '2.1')
    expect(screen.queryByTestId('recall-session-page')).not.toBeInTheDocument()
    expect(screen.getByTestId('study-location')).toHaveTextContent(/^\/studio\/lezione\/1$/)
  })

  it('le frecce ai limiti mostrano la fascia e annunciano il limite senza finire lo Studio', () => {
    localStorage.clear()
    renderStudy()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByTestId('study-edge-left')).toBeInTheDocument()
    expect(screen.getByText('Prima unità')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unità 3: Prelievo arterioso, Da imparare' }))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByTestId('study-edge-right')).toBeInTheDocument()
    expect(screen.getByText('Ultima unità')).toBeInTheDocument()
    expect(screen.queryByTestId('study-done')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('2.1 Prelievo arterioso')
  })

  it('Esci segue l’unità aperta e il link accanto al titolo non c’è', () => {
    renderStudy()
    expect(screen.getByRole('link', { name: 'Esci' })).toHaveAttribute('href', '/lezioni/1#unit-1.1')
    fireEvent.click(screen.getByRole('button', { name: 'Unità 2: Acidosi metabolica, Da imparare' }))
    expect(screen.getByRole('link', { name: 'Esci' })).toHaveAttribute('href', '/lezioni/1#unit-1.2')
    expect(screen.queryByRole('link', { name: /^Apri la lezione$/ })).not.toBeInTheDocument()
  })

  it('S e il pulsante cambiano stato; S non agisce nei campi o con i modificatori', () => {
    renderStudy()
    fireEvent.click(screen.getByRole('button', { name: "Stato: da imparare" }))
    expect(progress.status).toHaveBeenCalledWith({ unitId: '1.1', status: 'in-apprendimento' })
    fireEvent.keyDown(window, { key: 's' })
    expect(progress.status).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 's' })
    input.remove()
    expect(progress.status).toHaveBeenCalledTimes(2)
  })

  it('le barrette sono pulsanti accessibili e cambiano unità', () => {
    renderStudy()
    fireEvent.click(screen.getByRole('button', { name: 'Unità 2: Acidosi metabolica, Da imparare' }))
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('1.2 Acidosi metabolica')
    expect(screen.getByRole('button', { name: 'Unità 2: Acidosi metabolica, Da imparare' })).toHaveAttribute('aria-current', 'step')
  })

  it('segna una lettura dopo tre secondi, una volta sola; una visita breve non conta', () => {
    vi.useFakeTimers()
    renderStudy()
    act(() => vi.advanceTimersByTime(2999))
    expect(progress.read).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    act(() => vi.advanceTimersByTime(3000))
    expect(progress.read).toHaveBeenCalledExactlyOnceWith('1.2')
    act(() => vi.advanceTimersByTime(6000))
    expect(progress.read).toHaveBeenCalledOnce()
  })

  it('mostra il pulsante Unità 1 di 3 e apre l\'indice per navigare all\'unità 1.2', () => {
    renderStudy()
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()
    const toggle = screen.getByTestId('unit-index-toggle')
    expect(toggle).toHaveTextContent('Unità 1 di 3')

    // Apri l'indice
    fireEvent.click(toggle)
    const menu = screen.getByTestId('unit-index-menu')
    expect(menu).toBeInTheDocument()
    expect(menu).toHaveTextContent('Sezione 1')
    expect(menu).toHaveTextContent('Sezione 2')

    // Clicca sull'unità 1.2
    const unit12Btn = screen.getByRole('menuitem', { name: /1.2 Acidosi metabolica/ })
    fireEvent.click(unit12Btn)

    // L'unità mostrata passa a 1.2
    expect(screen.getByRole('heading', { level: 2, name: '1.2 Acidosi metabolica' })).toBeInTheDocument()
    expect(screen.getByTestId('unit-index-toggle')).toHaveTextContent('Unità 2 di 3')
  })

  it('titolo senza posizione, apre e chiude il popup dei dettagli', () => {
    renderStudy()
    // Titolo senza "· unità 1 di 3"
    const titleBtn = screen.getByTestId('study-title-button')
    expect(titleBtn).toHaveTextContent('Emogasanalisi e acidosi')
    expect(titleBtn).not.toHaveTextContent('unità 1 di 3')

    // Clic apre il popup dei dettagli
    fireEvent.click(titleBtn)
    const popup = screen.getByTestId('study-details-popup')
    expect(popup).toBeInTheDocument()
    expect(popup).toHaveTextContent(/fisiologia/i)
    expect(popup).toHaveTextContent('Rossi')
    expect(popup).toHaveTextContent('3 · stai leggendo la 1')
    expect(popup).toHaveTextContent('1 h')
    expect(screen.getByRole('link', { name: 'Apri la lezione ›' })).toHaveAttribute('href', '/lezioni/1#unit-1.1')

    // Esc chiude il popup
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('study-details-popup')).not.toBeInTheDocument()
  })

  it('frecce ← e → cambiano unità nella fase di lettura', () => {
    localStorage.clear()
    renderStudy()
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // Freccia destra passa a 1.2
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByRole('heading', { level: 2, name: '1.2 Acidosi metabolica' })).toBeInTheDocument()

    // Freccia destra passa a 2.1
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByRole('heading', { level: 2, name: '2.1 Prelievo arterioso' })).toBeInTheDocument()

    // Freccia sinistra torna a 1.2
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByRole('heading', { level: 2, name: '1.2 Acidosi metabolica' })).toBeInTheDocument()
  })

  it('nessun effetto delle frecce con tasti modificatori o con focus in un campo di testo', () => {
    localStorage.clear()
    renderStudy()
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // Con Cmd/Ctrl/Alt premuti non si muove
    fireEvent.keyDown(window, { key: 'ArrowRight', metaKey: true })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // Con focus in un input
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()
    document.body.removeChild(input)
  })

  it('nessun effetto delle frecce se disattivate nella preferenza', () => {
    localStorage.setItem('rt-pref:study.highlighter', JSON.stringify({ color: 0, arrows: false }))
    renderStudy()
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()
    localStorage.clear()
  })

  it('con il player aperto Alt+→ cambia unità e → sposta l’audio; rispetta scorciatoia personalizzata', () => {
    localStorage.setItem('rt-device:study-audio-open', 'true')
    renderStudy()
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // Con player aperto, freccia destra da sola non cambia unità (sposta l'audio)
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // Con player aperto, Alt+ArrowRight cambia unità
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
    expect(screen.getByRole('heading', { level: 2, name: '1.2 Acidosi metabolica' })).toBeInTheDocument()

    // Alt+ArrowLeft torna a 1.1
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // Fuori dallo studio o con focus in un input non si muove
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    fireEvent.keyDown(input, { key: 'ArrowRight', altKey: true })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()
    document.body.removeChild(input)

    // Con scorciatoia personalizzata
    cleanup()
    localStorage.setItem('rt-pref:editor.shortcuts', JSON.stringify({ 'study-next-unit': 'Mod-Shift-ArrowRight' }))
    renderStudy()
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // Alt+ArrowRight ora non è più la scorciatoia attiva
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // La nuova scorciatoia Mod+Shift+ArrowRight cambia unità
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
    fireEvent.keyDown(window, { key: 'ArrowRight', [isMac ? 'metaKey' : 'ctrlKey']: true, shiftKey: true })
    expect(screen.getByRole('heading', { level: 2, name: '1.2 Acidosi metabolica' })).toBeInTheDocument()

    localStorage.clear()
  })

  it('unità senza domande: il bottone cervello porta alla schermata domande dell’unità (4.3.8b4)', () => {
    localStorage.clear()
    renderStudy()
    // L'unità 2.1 non ha domande.
    fireEvent.click(screen.getByTestId('unit-index-toggle'))
    fireEvent.click(screen.getByRole('menuitem', { name: /2.1 Prelievo arterioso/ }))
    const questionsBtn = screen.getByTestId('study-unit-questions-btn')
    expect(questionsBtn).toBeInTheDocument()
    expect(screen.queryByTestId('study-generate')).not.toBeInTheDocument()
    expect(screen.queryByTestId('study-quiz')).not.toBeInTheDocument()

    fireEvent.click(questionsBtn)
    expect(screen.getByTestId('recall-session-page')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Prelievo arterioso')
  })

  it('con domande mostra il bottone cervello nella barra in alto (4.3.8b4)', () => {
    localStorage.clear()
    renderStudy()
    // L'unità 1.1 ha 2 domande
    const questionsBtn = screen.getByTestId('study-unit-questions-btn')
    expect(questionsBtn).toBeInTheDocument()
    expect(screen.queryByTestId('study-generate')).not.toBeInTheDocument()
    expect(screen.queryByTestId('study-quiz')).not.toBeInTheDocument()

    // Il bottone apre la sessione di ripasso
    fireEvent.click(questionsBtn)
    expect(screen.getByTestId('recall-session-page')).toBeInTheDocument()
  })

  it('nessun effetto delle frecce nella fase domande', () => {
    localStorage.clear()
    renderStudy()
    // Passa alla fase domande
    const quizBtn = screen.getByTestId('study-unit-questions-btn')
    fireEvent.click(quizBtn)
    expect(screen.getByTestId('recall-session-page')).toBeInTheDocument()

    // Premi freccia destra
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    // Resta nella fase domande
    expect(screen.getByTestId('recall-session-page')).toBeInTheDocument()
  })

  it('swipe touch cambia unità nella fase di lettura (4.2.2b4 F1)', () => {
    localStorage.clear()
    renderStudy()
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    const column = screen.getByTestId('study-reading-column')

    // Swipe destra -> sinistra: da x=200 a x=80 (|dx| = 120 >= 60, dy = 5)
    fireEvent.pointerDown(column, { pointerType: 'touch', pointerId: 1, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(column, { pointerType: 'touch', pointerId: 1, clientX: 80, clientY: 105 })

    expect(screen.getByRole('heading', { level: 2, name: '1.2 Acidosi metabolica' })).toBeInTheDocument()

    // Swipe sinistra -> destra: da x=80 a x=200 (|dx| = 120 >= 60, dy = 5)
    fireEvent.pointerDown(column, { pointerType: 'touch', pointerId: 2, clientX: 80, clientY: 100 })
    fireEvent.pointerUp(column, { pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 105 })

    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()
  })

  it('swipe touch ignorato con mouse o se disattivato da preferenza (4.2.2b4 F1)', () => {
    localStorage.clear()
    renderStudy()
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    const column = screen.getByTestId('study-reading-column')

    // Ignorato se pointerType === 'mouse'
    fireEvent.pointerDown(column, { pointerType: 'mouse', pointerId: 1, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(column, { pointerType: 'mouse', pointerId: 1, clientX: 80, clientY: 105 })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()

    // Ignorato se arrows disattivate
    localStorage.setItem('rt-pref:study.highlighter', JSON.stringify({ color: 0, arrows: false }))
    renderStudy()
    fireEvent.pointerDown(column, { pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(column, { pointerType: 'touch', pointerId: 2, clientX: 80, clientY: 105 })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Continuità didattica' })).toBeInTheDocument()
    localStorage.clear()
  })
})

it('zen: l\'altezza della pagina di prima si toglie dopo il ripristino, niente spazio vuoto in fondo', async () => {
  const height = vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(5000)
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })
  const study = screen.getByTestId('study')
  expect(study).toHaveAttribute('data-zen', 'true')
  await waitFor(() => expect(study.style.minHeight).toBe(''))
  height.mockRestore()
})

it('D apre il ripasso classico, Tornando allo Studio la zen resta accesa', () => {
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })
  fireEvent.keyDown(window, { key: 'd' })
  expect(screen.getByTestId('recall-session-page')).toBeInTheDocument()
  fireEvent.click(screen.getAllByRole('button', { name: 'Torna allo studio' })[0])
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.1')
})

it('tasto C apre e chiude la Chat dello Studio; tasto V è inerte', async () => {
  renderStudy()
  const btnC = screen.getByTestId('study-chat-btn')
  const text = screen.getByTestId('study-text')

  expect(btnC).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByTestId('study-chat-panel')).not.toBeInTheDocument()

  // Tasto V non fa nulla
  fireEvent.keyDown(window, { key: 'v' })
  expect(text).not.toHaveAttribute('data-hl-mode')
  expect(screen.queryByTestId('study-chat-panel')).not.toBeInTheDocument()

  // Tasto C apre Chat
  fireEvent.keyDown(window, { key: 'c' })
  expect(btnC).toHaveAttribute('aria-pressed', 'true')
  expect(await screen.findByTestId('study-chat-panel')).toBeInTheDocument()

  // Tasto C chiude Chat
  fireEvent.keyDown(window, { key: 'c' })
  expect(btnC).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByTestId('study-chat-panel')).not.toBeInTheDocument()
})

it('zoom testo: + porta --study-text-scale a 1.1, - torna a 1, in textarea o con Ctrl non cambia, con lettura veloce aperta non cambia, etichetta compare', async () => {
  localStorage.clear()
  renderStudy('/studio/lezione/1')
  const studyText = screen.getByTestId('study-text')
  expect(studyText.style.getPropertyValue('--study-text-scale')).toBe('1')

  // Con Ctrl premuto non cambia nulla
  fireEvent.keyDown(window, { key: '+', ctrlKey: true })
  expect(studyText.style.getPropertyValue('--study-text-scale')).toBe('1')

  // In una textarea o input non cambia nulla
  const textarea = document.createElement('textarea')
  document.body.appendChild(textarea)
  textarea.focus()
  fireEvent.keyDown(textarea, { key: '+' })
  expect(studyText.style.getPropertyValue('--study-text-scale')).toBe('1')
  document.body.removeChild(textarea)

  // Tasto + porta a 1.1 e compare l'etichetta "Testo 110%"
  fireEvent.keyDown(window, { key: '+' })
  expect(studyText.style.getPropertyValue('--study-text-scale')).toBe('1.1')
  const noticePlus = screen.getByTestId('study-scale-notice')
  expect(noticePlus).toHaveAttribute('role', 'status')
  expect(noticePlus).toHaveTextContent('Testo 110%')

  // Tasto - torna a 1
  fireEvent.keyDown(window, { key: '-' })
  expect(studyText.style.getPropertyValue('--study-text-scale')).toBe('1')
  const noticeMinus = screen.getByTestId('study-scale-notice')
  expect(noticeMinus).toHaveAttribute('role', 'status')
  expect(noticeMinus).toHaveTextContent('Testo 100%')

  // Con lettura veloce aperta non cambia nulla
  await waitFor(() => expect(screen.getByTestId('study-rsvp-btn')).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.keyDown(window, { key: 'l' })
  await waitFor(() => expect(screen.getByTestId('speed-reader')).toBeInTheDocument())
  fireEvent.keyDown(window, { key: '+' })
  expect(studyText.style.getPropertyValue('--study-text-scale')).toBe('1')
})

it('font del testo: con study.text-font = seravek la section dell’unità usa Seravek', () => {
  localStorage.clear()
  localStorage.setItem('rt-pref:study.text-font', JSON.stringify('seravek'))
  renderStudy('/studio/lezione/1')
  expect(screen.getByTestId('study-unit').style.fontFamily).toContain('Seravek')
  localStorage.clear()
})

describe('Segnalazioni aperte nello Studio', () => {
  it('la barra non compare quando ci sono 0 segnalazioni aperte', () => {
    renderStudy('/', [{ ...LESSON, pending_issues: 0 }])
    expect(screen.queryByTestId('study-pending-issues-banner')).not.toBeInTheDocument()
    expect(screen.queryByText(/punti da verificare/i)).not.toBeInTheDocument()
  })

  it('la barra compare quando ci sono segnalazioni aperte e rimanda alla Verifica', () => {
    renderStudy('/', [{ ...LESSON, pending_issues: 2 }])
    expect(screen.getByTestId('study-pending-issues-banner')).toBeInTheDocument()
    expect(screen.getByText('2 punti da verificare')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Apri Verifica' })
    expect(link).toHaveAttribute('href', '/lezioni/1?panel=verifica')
  })

  it('la X chiude la barra, che torna solo se i punti aperti aumentano', async () => {
    localStorage.clear()
    vi.spyOn(api, 'PUT').mockResolvedValue({ response: new Response(null, { status: 204 }) } as never)
    vi.spyOn(api, 'GET').mockImplementation((() => new Promise(() => {})) as never)
    const client = renderStudy('/', [{ ...LESSON, pending_issues: 2 }])
    act(() => { client.setQueryData(PREFERENCES_KEY, {}) })
    fireEvent.click(screen.getByTestId('study-pending-issues-dismiss'))
    await waitFor(() => expect(screen.queryByTestId('study-pending-issues-banner')).not.toBeInTheDocument())
    expect(api.PUT).toHaveBeenCalledWith('/api/v1/preferences/{name}', expect.objectContaining({ params: { path: { name: 'study.issues-banner-dismissed.1' } }, body: 2 }))
    act(() => { client.setQueryData(PREFERENCES_KEY, { 'study.issues-banner-dismissed.1': 1 }) })
    expect(await screen.findByTestId('study-pending-issues-banner')).toBeInTheDocument()
    localStorage.clear()
  })

  it('mostra il contrassegno sulle unità con segnalazioni aperte', async () => {
    const client = renderStudy('/', [{ ...LESSON, pending_issues: 1 }])
    act(() => {
      client.setQueryData(reviewKeys.issues(1), {
        pending: 1,
        total: 1,
        review_complete: false,
        items: [
          {
            issue: { id: 'sci_1', unit_id: '1.2' },
            decision: null,
            needs_reconfirmation: false,
          },
        ],
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('unit-pending-marker')).toBeInTheDocument()
    })
  })
})

describe('Elementi generati dell’arricchimento nello Studio', () => {
  it('un elemento pronto della 4.3 compare nella 4.3, uno ignorato o di altra unità no', async () => {
    mockEnrichmentElements = [
      {
        id: 'el-ready-43',
        unit_id: '4.3',
        kind: 'interactive',
        title: 'Infografica 4.3 Pronta',
        mode: 'static',
        status: 'ready',
        asset_image: 'assets/enrichment/info43.png',
      } as unknown as EnrichmentElement,
      {
        id: 'el-dismissed-43',
        unit_id: '4.3',
        kind: 'interactive',
        title: 'Visualizzazione 4.3 Ignorata',
        mode: 'interactive',
        status: 'dismissed',
        asset_image: 'assets/enrichment/vis43.png',
      } as unknown as EnrichmentElement,
      {
        id: 'el-other-unit',
        unit_id: '4.4',
        kind: 'interactive',
        title: 'Visualizzazione 4.4 Pronta',
        mode: 'interactive',
        status: 'ready',
        asset_image: 'assets/enrichment/vis44.png',
      } as unknown as EnrichmentElement,
    ]

    const onReady = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UnitText
          lessonId={1}
          unit={{
            id: '4.3',
            title: 'Unità 4.3',
            html: '<p>Testo unità 4.3</p>',
            questions: 0,
            pending: {},
            status: 'da_fare',
          }}
          highlightMode={null}
          onReady={onReady}
        />
      </QueryClientProvider>,
    )

    // Elemento pronto della 4.3 presente con titolo
    expect(screen.getByText('Infografica 4.3 Pronta')).toBeInTheDocument()
    expect(screen.getByTestId('study-enrichment-el-ready-43')).toBeInTheDocument()

    // Elemento ignorato e elemento di altra unità non presenti
    expect(screen.queryByText('Visualizzazione 4.3 Ignorata')).toBeNull()
    expect(screen.queryByText('Visualizzazione 4.4 Pronta')).toBeNull()

    // L'elemento generato non è dentro il contenitore del testo usato per lettura/evidenziazioni/note
    const studyText = screen.getByTestId('study-text')
    expect(studyText.querySelector('[data-testid="study-enrichment-el-ready-43"]')).toBeNull()
    await waitFor(() => {
      expect(onReady).toHaveBeenCalledWith(studyText)
    })
  })
})

describe('Copia dell’unità e selezione', () => {
  it('Cmd+A nella fase di lettura seleziona titolo e testo e non la barra', () => {
    renderStudy('/studio/lezione/1')
    const titleEl = document.getElementById('study-unit-title')!
    const textEl = screen.getByTestId('study-text')
    const headerTools = screen.getByTestId('study-header-tools')

    const sel = window.getSelection()!
    const setBaseAndExtentSpy = vi.spyOn(sel, 'setBaseAndExtent')

    fireEvent.keyDown(window, { key: 'a', metaKey: true })

    expect(setBaseAndExtentSpy).toHaveBeenCalledWith(titleEl, 0, textEl, textEl.childNodes.length)
    expect(headerTools.contains(titleEl)).toBe(false)
  })

  it('Cmd+A dentro un campo di testo non attiva la selezione globale dell’unità', () => {
    renderStudy('/studio/lezione/1')
    const sel = window.getSelection()!
    const setBaseAndExtentSpy = vi.spyOn(sel, 'setBaseAndExtent')

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()

    fireEvent.keyDown(input, { key: 'a', metaKey: true })

    expect(setBaseAndExtentSpy).not.toHaveBeenCalled()
    document.body.removeChild(input)
  })

  it('copia dell’unità intera include titolo in h2, testo formattato in HTML e testo semplice senza timestamp', () => {
    renderStudy('/studio/lezione/1')
    const unitSection = screen.getByTestId('study-unit')
    const titleEl = document.getElementById('study-unit-title')!
    const textEl = screen.getByTestId('study-text')

    // Inseriamo un timecode all'interno per verificare che venga omesso
    const timecode = document.createElement('button')
    timecode.className = 'rt-timecode'
    timecode.textContent = '05:40'
    textEl.prepend(timecode)

    const sel = window.getSelection()!
    const range = document.createRange()
    range.setStart(titleEl, 0)
    range.setEnd(textEl, textEl.childNodes.length)
    sel.removeAllRanges()
    sel.addRange(range)

    const setData = vi.fn()
    fireEvent.copy(unitSection, { clipboardData: { setData } })

    expect(setData).toHaveBeenCalledWith('text/plain', expect.stringContaining('1.1 Continuità didattica\n\n'))
    expect(setData).toHaveBeenCalledWith('text/plain', expect.not.stringMatching(/05:40/))
    expect(setData).toHaveBeenCalledWith('text/html', expect.stringContaining('<h2>1.1 Continuità didattica</h2>'))
    expect(setData).toHaveBeenCalledWith('text/html', expect.not.stringMatching(/05:40/))
  })

  it('Mod-Alt-c copia l’unità in Markdown grezzo negli appunti e mostra l’avviso', async () => {
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    renderStudy('/studio/lezione/1')

    fireEvent.keyDown(window, { key: 'c', [isMac ? 'metaKey' : 'ctrlKey']: true, altKey: true })

    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = writeText.mock.calls[0][0]
    expect(copied).toContain('## 1.1 Continuità didattica')
    expect(copied).toContain('**grassetto**')
    expect(copied).toContain('$x = 1$')
    expect(copied).not.toContain('![figura]')
    expect(copied).not.toContain('commento interno')
    expect(copied).not.toContain('allegato')

    expect(await screen.findByText('Unità copiata in Markdown')).toBeInTheDocument()
  })

  it('Mod-k copia le keywords dell’unità, una per riga, e mostra l’avviso', async () => {
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    renderStudy('/studio/lezione/1')
    fireEvent.keyDown(window, { key: 'k', [isMac ? 'metaKey' : 'ctrlKey']: true })
    expect(writeText).toHaveBeenCalledWith('Continuità, didattica\nLezione frontale')
    expect(await screen.findByText('Keywords copiate (2)')).toBeInTheDocument()
    // Un'unità senza keywords lo dice e non tocca gli appunti
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
    fireEvent.keyDown(window, { key: 'k', [isMac ? 'metaKey' : 'ctrlKey']: true })
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(await screen.findByText("L'unità non ha keywords")).toBeInTheDocument()
  })

  it('scorciatoia personalizzata per la copia in Markdown', async () => {
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
    localStorage.clear()
    localStorage.setItem('rt-pref:editor.shortcuts', JSON.stringify({ 'study-copy-unit-markdown': 'Mod-Shift-m' }))

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    renderStudy('/studio/lezione/1')

    // Scorciatoia di default ignorata
    fireEvent.keyDown(window, { key: 'c', [isMac ? 'metaKey' : 'ctrlKey']: true, altKey: true })
    expect(writeText).not.toHaveBeenCalled()

    // Nuova scorciatoia funziona
    fireEvent.keyDown(window, { key: 'm', [isMac ? 'metaKey' : 'ctrlKey']: true, shiftKey: true })
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0][0]).toContain('## 1.1 Continuità didattica')

    localStorage.clear()
  })
})

describe('Selezione multipla delle unità', () => {
  const FOUR_UNITS = [
    ...UNITS,
    { id: '2.2', title: 'Compenso respiratorio', html: '<p>Contenuto 4</p>', markdown: 'Contenuto 4', key_concepts: ['lezione frontale', 'Compenso'], questions: 0, pending: {} },
  ]

  function dotButtons() {
    return Array.from(screen.getByTestId('study-dots').querySelectorAll('button'))
  }

  function barThick(button: HTMLButtonElement) {
    return button.querySelector('span[data-status]')?.classList.contains('h-[7px]') ?? false
  }

  it('Shift+→ due volte da 1 seleziona barre 1–3, lascia il testo sull’unità 1 e aria-current sull’1', () => {
    localStorage.clear()
    renderStudy()
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })

    const buttons = dotButtons()
    expect(buttons.map(barThick)).toEqual([true, true, true])
    expect(buttons[0]).toHaveAttribute('aria-current', 'step')
    expect(buttons[0]).not.toHaveAttribute('data-selected')
    expect(buttons[1]).not.toHaveAttribute('aria-current')
    expect(buttons[1]).toHaveAttribute('data-selected', 'true')
    expect(buttons[1].getAttribute('aria-label')).toMatch(/, selezionata$/)
    expect(buttons[2]).not.toHaveAttribute('aria-current')
    expect(buttons[2]).toHaveAttribute('data-selected', 'true')
    expect(buttons[2].getAttribute('aria-label')).toMatch(/, selezionata$/)
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.1')
    expect(screen.getByText('3 unità selezionate').closest('[aria-live="polite"]')).toBeInTheDocument()
  })

  it('Shift+→ poi Shift+← restringe la selezione; Shift+← dall’àncora estende a sinistra', () => {
    localStorage.clear()
    renderStudy('/studio/lezione/1?unita=1.2')

    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([false, true, true])
    expect(screen.getByText('2 unità selezionate')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([false, true, false])
    expect(screen.queryByText(/unità selezionate/)).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, true, false])
    expect(dotButtons()[1]).toHaveAttribute('aria-current', 'step')
    expect(dotButtons()[0]).toHaveAttribute('data-selected', 'true')
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.2')
  })

  it('freccia senza Shift naviga dagli estremi della selezione e la azzera', () => {
    localStorage.clear()
    mockUnits = FOUR_UNITS
    renderStudy()

    // Selezione 1–3, → apre la 4
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, true, true, false])
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '2.2')
    expect(dotButtons().map(barThick)).toEqual([false, false, false, true])

    // Selezione 2–3, ← apre la 1
    fireEvent.click(dotButtons()[1])
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([false, true, true, false])
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.1')
    expect(dotButtons().map(barThick)).toEqual([true, false, false, false])
  })

  it('Shift+clic su una barra estende la selezione senza cambiare il testo', () => {
    localStorage.clear()
    renderStudy()
    fireEvent.click(dotButtons()[2], { shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, true, true])
    expect(dotButtons()[0]).toHaveAttribute('aria-current', 'step')
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.1')
    expect(screen.getByText('3 unità selezionate')).toBeInTheDocument()
  })

  it('S con stati diversi uniforma allo stato dell’àncora e il secondo S avanza tutte', () => {
    localStorage.clear()
    mockUnits = UNITS.map((u, i) => ({
      ...u,
      status: i === 0 ? 'in-apprendimento' : 'da-imparare',
    })) as typeof UNITS
    progress.status.mockImplementation(({ unitId, status }: { unitId: string; status: string }) => {
      mockUnits = mockUnits.map(u => (u.id === unitId ? { ...u, status } : u)) as typeof UNITS
    })

    const client = renderStudy()
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, true, false])

    // Primo S: porta entrambe a in-apprendimento (stato dell'àncora)
    fireEvent.keyDown(window, { key: 's' })
    expect(progress.status).toHaveBeenNthCalledWith(1, { unitId: '1.1', status: 'in-apprendimento' })
    expect(progress.status).toHaveBeenNthCalledWith(2, { unitId: '1.2', status: 'in-apprendimento' })
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.1')
    expect(dotButtons().map(barThick)).toEqual([true, true, false])

    // Aggiorna i dati della query mockata e premi S una seconda volta
    client.rerenderStudy()
    progress.status.mockClear()
    fireEvent.keyDown(window, { key: 's' })
    expect(progress.status).toHaveBeenNthCalledWith(1, { unitId: '1.1', status: 'appreso' })
    expect(progress.status).toHaveBeenNthCalledWith(2, { unitId: '1.2', status: 'appreso' })
  })

  it('⌘K con selezione copia le keywords unite senza doppioni e mostra l’avviso corretto', async () => {
    localStorage.clear()
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    mockUnits = FOUR_UNITS

    renderStudy()
    fireEvent.click(dotButtons()[3], { shiftKey: true })
    fireEvent.keyDown(window, { key: 'k', [isMac ? 'metaKey' : 'ctrlKey']: true })

    expect(writeText).toHaveBeenCalledWith('Continuità, didattica\nLezione frontale\nCompenso')
    expect(await screen.findByText('Keywords copiate (3 da 4 unità)')).toBeInTheDocument()

    // Selezione di sole unità senza keywords
    cleanup()
    writeText.mockClear()
    renderStudy('/studio/lezione/1?unita=1.2')
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(window, { key: 'k', [isMac ? 'metaKey' : 'ctrlKey']: true })
    expect(writeText).not.toHaveBeenCalled()
    expect(await screen.findByText('Le unità non hanno keywords')).toBeInTheDocument()
  })

  it('⌥⌘C con selezione copia il Markdown di tutte le unità separate da riga vuota', async () => {
    localStorage.clear()
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    renderStudy()
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(window, { key: 'c', [isMac ? 'metaKey' : 'ctrlKey']: true, altKey: true })

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0][0]).toContain('## 1.1 Continuità didattica')
    expect(writeText.mock.calls[0][0]).toContain('\n\n## 1.2 Acidosi metabolica\n\nContenuto 2')
    expect(await screen.findByText('Unità copiate in Markdown (2)')).toBeInTheDocument()
  })

  it('mousedown sul testo, Esc e clic senza Shift su una barra azzerano la selezione', () => {
    localStorage.clear()
    renderStudy()

    // mousedown sul testo
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, true, false])
    fireEvent.mouseDown(screen.getByTestId('study-text'))
    expect(dotButtons().map(barThick)).toEqual([true, false, false])

    // Esc
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, true, false])
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(dotButtons().map(barThick)).toEqual([true, false, false])

    // clic senza Shift su una barra
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, true, false])
    fireEvent.click(dotButtons()[2])
    expect(dotButtons().map(barThick)).toEqual([false, false, true])
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '2.1')
  })

  it('bordo della lezione e zen: Shift+→ non seleziona e non mostra il salto lezione', () => {
    localStorage.clear()
    renderStudy('/studio/lezione/1?unita=2.1')
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([false, false, true])
    expect(screen.queryByTestId('study-edge-right')).not.toBeInTheDocument()

    // Zen: Shift+→ non seleziona
    fireEvent.click(dotButtons()[0])
    fireEvent.keyDown(window, { key: 'z' })
    expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, false, false])
    expect(screen.queryByText(/unità selezionate/)).not.toBeInTheDocument()
  })

  it('con il player audio aperto Shift+→ seleziona mentre → non cambia unità', () => {
    localStorage.setItem('rt-device:study-audio-open', 'true')
    renderStudy()
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
    expect(dotButtons().map(barThick)).toEqual([true, true, false])
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.1')
    localStorage.clear()
  })
})

describe('Lettura veloce dalla parola selezionata', () => {
  async function openFromSelection() {
    renderStudy('/studio/lezione/1')
    await waitFor(() => expect(screen.getByTestId('study-rsvp-btn')).not.toHaveAttribute('aria-disabled', 'true'))
    const text = screen.getByTestId('study-text')
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent ?? '').trim().length > 3 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP })
    const node = walker.nextNode()!
    const range = document.createRange()
    range.setStart(node, 0)
    range.setEnd(node, 3)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    fireEvent.keyDown(window, { key: 'l' })
    await waitFor(() => expect(screen.getByTestId('speed-reader')).toBeInTheDocument())
  }

  it('di base parte subito, col conto alla rovescia', async () => {
    localStorage.clear()
    await openFromSelection()
    await waitFor(() => expect(screen.getByTestId('speed-reader-countdown')).toBeInTheDocument())
  })

  it('con l’opzione spenta si apre in pausa', async () => {
    localStorage.clear()
    localStorage.setItem('rt-pref:study.rsvp', JSON.stringify({ autoStartSelection: false }))
    await openFromSelection()
    await new Promise(r => setTimeout(r, 50))
    expect(screen.queryByTestId('speed-reader-countdown')).not.toBeInTheDocument()
    localStorage.clear()
  })
})

describe('Previsioni prima dello studio', () => {
  const PRED = {
    unit_id: '1.1', text: 'Parlerà di lezioni e didattica', is_voice: true, source: 'decision', created_at: '2026-12-27T10:00:00Z',
    scores: { copertura: 64, correttezza: 88, attinenza: 92 },
  }

  it('alla prima entrata in una lezione mai studiata si apre la pagina delle previsioni', () => {
    PREDICTIONS_FIRST.on = true
    renderStudy()
    expect(screen.getByTestId('study-predictions')).toBeInTheDocument()
    expect(screen.getByTestId('study-predictions-dot')).toHaveAttribute('aria-current', 'step')
    expect(progress.read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('study-predictions-start'))
    expect(screen.getByRole('heading', { name: /1\.1 Continuità didattica/ })).toBeInTheDocument()
    expect(screen.queryByTestId('study-predictions')).not.toBeInTheDocument()
  })

  it('conta solo lo stato: unità già aperte ma tutte da imparare aprono le previsioni', () => {
    PREDICTIONS_FIRST.on = true
    mockUnits = UNITS.map(u => ({ ...u, last_read_at: '2026-12-01T10:00:00Z' }))
    renderStudy()
    expect(screen.getByTestId('study-predictions')).toBeInTheDocument()
  })

  it('con un’unità già segnata parte dal testo, e la bussola in alto riapre le previsioni', () => {
    PREDICTIONS_FIRST.on = true
    mockUnits = UNITS.map((u, i) => (i === 1 ? { ...u, status: 'in-apprendimento' } : u))
    renderStudy()
    expect(screen.queryByTestId('study-predictions')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('study-predictions-dot'))
    expect(screen.getByTestId('study-predictions')).toBeInTheDocument()
    expect(screen.getAllByTestId('prediction-row')).toHaveLength(3)
  })

  it('la bandierina segna la fine della sessione e segue il colore della bussola', () => {
    const session = { id: 's1', unit_ids: ['1.1', '1.2'], completed_at: null, pause_minutes: 10, pause_seconds: 600, active_seconds: 0, estimate_minutes: 5,
      done_unit_ids: [], excluded_unit_ids: [], pause: null }
    PLAN.data = { compass: 'normale', session, history: [], estimates: {}, rate: { source: 'generale', wpm: 180 } }
    try {
      renderStudy()
      const flag = screen.getByTestId('study-session-flag')
      expect(flag).toHaveAccessibleName('10 min di pausa')
      const dots = screen.getByTestId('study-dots')
      expect(Array.from(dots.children).indexOf(flag)).toBe(2)
      expect(flag).not.toHaveAttribute('data-pause')
      cleanup()
      PLAN.data = { compass: 'pausa', session: { ...session, completed_at: '2026-12-28T09:00:00Z' }, history: [], estimates: {}, rate: { source: 'generale', wpm: 180 } }
      renderStudy()
      expect(screen.getByTestId('study-session-flag')).toHaveAttribute('data-pause', 'true')
    } finally {
      PLAN.data = undefined
    }
  })

  it('ferma il timer dell’unità quando inizia la pausa e lo lascia spento alla fine', () => {
    const session = { id: 's1', unit_ids: ['1.1'], completed_at: '2026-12-28T09:00:00Z', pause_minutes: 10, pause_seconds: 600,
      done_unit_ids: ['1.1'], excluded_unit_ids: [], pause: { state: 'ready' } }
    const plan = { compass: 'pausa', session, history: [], estimates: { '1.1': 2 }, rate: { source: 'generale', wpm: 180 } }
    PLAN.data = plan
    try {
      const { rerenderStudy } = renderStudy('/studio/lezione/1?unita=1.1')
      const timer = screen.getByTestId('study-timer-toggle')
      fireEvent.click(timer)
      fireEvent.click(timer)
      expect(screen.getByTestId('study-timer-bar')).toBeVisible()
      // Partito il conto il riquadro si chiude; un clic sul timer lo riapre in pausa.
      expect(screen.queryByTestId('study-timer-popup')).not.toBeInTheDocument()
      fireEvent.click(timer)
      expect(screen.getByTestId('study-timer-popup')).toHaveTextContent('In pausa')
      fireEvent.click(timer)

      fireEvent.click(screen.getByTestId('study-predictions-dot'))
      expect(screen.getByTestId('session-pause')).toHaveAttribute('data-state', 'ready')
      expect(screen.getByTestId('study-timer-bar')).toBeVisible()

      PLAN.data = { ...plan, session: { ...session, pause: { state: 'running' } } }
      rerenderStudy()
      expect(screen.getByTestId('session-pause')).toHaveAttribute('data-state', 'running')
      expect(screen.queryByTestId('study-timer-bar')).not.toBeInTheDocument()
      expect(screen.queryByTestId('study-timer-toggle')).not.toBeInTheDocument()

      PLAN.data = { ...plan, compass: 'normale', session: null }
      rerenderStudy()
      fireEvent.click(screen.getByRole('button', { name: /^Unità 1:/ }))
      expect(screen.getByTestId('study-timer-toggle')).toBeVisible()
      expect(screen.queryByTestId('study-timer-bar')).not.toBeInTheDocument()
    } finally {
      PLAN.data = undefined
    }
  })

  it('in zen: unità che mancano alla pausa, poi la bandierina gialla che apre la bussola', () => {
    const session = { id: 's1', unit_ids: ['1.1', '1.2'], completed_at: null, pause_minutes: 10, pause_seconds: 600, active_seconds: 0, estimate_minutes: 5,
      done_unit_ids: ['1.1'], excluded_unit_ids: [], pause: null }
    PLAN.data = { compass: 'normale', session, history: [], estimates: {}, rate: { source: 'generale', wpm: 180 } }
    try {
      renderStudy()
      fireEvent.click(screen.getByRole('button', { name: /^Unità 1:/ }))
      expect(screen.queryByTestId('zen-pause-flag')).not.toBeInTheDocument()
      fireEvent.keyDown(window, { key: 'z' })
      expect(screen.getByTestId('zen-pause-flag')).toHaveAccessibleName('Manca 1 unità alla pausa di 10 minuti')
      expect(screen.getByTestId('zen-pause-flag')).not.toHaveAttribute('data-pause')
      cleanup()
      PLAN.data = { compass: 'pausa', session: { ...session, done_unit_ids: ['1.1', '1.2'], completed_at: '2026-12-28T09:00:00Z' }, history: [], estimates: {}, rate: { source: 'generale', wpm: 180 } }
      renderStudy()
      fireEvent.click(screen.getByRole('button', { name: /^Unità 1:/ }))
      fireEvent.keyDown(window, { key: 'z' })
      expect(screen.getByTestId('zen-pause-flag')).toHaveAttribute('data-pause', 'true')
      fireEvent.click(screen.getByTestId('zen-pause-flag'))
      expect(screen.getByTestId('study')).not.toHaveAttribute('data-zen')
      expect(screen.getByTestId('study-predictions')).toBeInTheDocument()
    } finally {
      PLAN.data = undefined
    }
  })

  it('nell’unità la previsione è in sola lettura: testo e punteggi, niente rifai', () => {
    predictionsState.units = { '1.1': PRED }
    renderStudy()
    fireEvent.click(screen.getByTestId('unit-prediction-chip'))
    const popup = screen.getByTestId('unit-prediction-popup')
    expect(popup).toHaveTextContent('Parlerà di lezioni e didattica')
    expect(popup).toHaveTextContent('a voce')
    expect(popup).toHaveTextContent('88')
    expect(popup.querySelector('button')).toBeNull()
    expect(screen.queryByText(/rifai/i)).not.toBeInTheDocument()
  })

  it('B apre le previsioni e B di nuovo torna all’unità', () => {
    renderStudy()
    fireEvent.keyDown(window, { key: 'b' })
    expect(screen.getByTestId('study-predictions')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'b' })
    expect(screen.queryByTestId('study-predictions')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /1\.1 Continuità didattica/ })).toBeInTheDocument()
  })

  it('«Ora dillo tu» non c’è finché non si accende nelle impostazioni', () => {
    renderStudy()
    expect(screen.queryByTestId('recall-after-unit')).not.toBeInTheDocument()
  })
})
