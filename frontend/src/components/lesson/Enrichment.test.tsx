import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { useRef, type ReactNode } from 'react'
import { PREFERENCES_KEY } from '@/lib/preferences'
import { EnrichmentCard, EnrichmentSlots, GeneratedElement, IdeaInline, type IdeaInlineVariant } from './Enrichment'
import type { Element } from '@/api/enrichment'
import { useMarkEnrichmentPanelOpen } from '@/lib/enrichmentPanelOpen'

const mocks = vi.hoisted(() => ({ generate: vi.fn(), action: vi.fn(), refresh: vi.fn(), elements: [] as unknown[] }))
vi.mock('@/api/enrichment', () => ({
  useEnrichment: () => ({ data: { elements: mocks.elements } }),
  useEnrichmentActions: () => ({ generate: { mutate: mocks.generate }, action: { mutate: mocks.action }, refresh: mocks.refresh }),
}))
vi.mock('@/components/JobProgress', () => ({
  JobProgress: ({ compact }: { compact?: boolean }) => <p data-compact={compact ? 'true' : 'false'}>Job in corso</p>,
}))

const idea: Element = { id: 'abc', unit_id: '1.1', kind: 'interactive', form: 'schema', title: 'Matrice dei vincoli', description: 'Esplora righe e variabili',
  concept: 'Rappresenta la matrice', mode: 'interactive', status: 'suggestion', source_hash: 'hash', utility: .95, stale: false,
  manual: false, edited: false, job_id: null, error: null, asset_image: null, asset_html: null, reason: '' }

function renderWithPrefs(ui: ReactNode, variant?: IdeaInlineVariant, extra: Record<string, unknown> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  client.setQueryData(PREFERENCES_KEY, { ...(variant ? { 'enrichment.idee-nel-testo': variant } : {}), ...extra })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); mocks.elements = [] })

describe('Arricchimento', () => {
  it('mostra il segnaposto di default, genera dopo Genera e non ha più Modifica', () => {
    const { container } = renderWithPrefs(<EnrichmentCard element={idea} lessonId={7} />)
    expect(mocks.generate).not.toHaveBeenCalled()
    expect(container.querySelector('[data-idea-variant="segnaposto"]')).toBeInTheDocument()
    expect(container.querySelector('section')).toHaveClass('h-[160px]')
    expect(container.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Modifica' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Genera' }))
    expect(mocks.generate).toHaveBeenCalledWith({ element_id: 'abc' })
    fireEvent.click(screen.getByRole('button', { name: 'Ignora Matrice dei vincoli' }))
    expect(mocks.action).toHaveBeenCalledWith({ element: 'abc', action: 'dismiss' })
  })
  it('IdeaInline usa altezza 200 px per immagini e gestisce generating, error e stale', () => {
    const { container, rerender } = renderWithPrefs(
      <IdeaInline element={{ ...idea, kind: 'image', status: 'generating', job_id: 'job' }} lessonId={7} />,
      'segnaposto',
    )
    expect(container.querySelector('section')).toHaveClass('h-[200px]')
    expect(container.querySelector('.rt-idea-shimmer')).toBeInTheDocument()
    expect(screen.queryByText(/Creo il tuo elemento grafico/)).not.toBeInTheDocument()
    expect(screen.getByText('Job in corso')).toHaveAttribute('data-compact', 'true')
    expect(screen.queryByRole('button', { name: 'Genera' })).not.toBeInTheDocument()

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(PREFERENCES_KEY, { 'enrichment.idee-nel-testo': 'segnaposto' })
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <IdeaInline element={{ ...idea, status: 'error', error: 'Quota esaurita', stale: true }} lessonId={7} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(container.querySelector('section')).toHaveClass('border-danger')
    expect(screen.getByRole('img', { name: 'Quota esaurita' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Il testo dell'unità è cambiato/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Riprova' })).toBeInTheDocument()
  })
  it('IdeaInline usa concept nel tooltip del titolo se presente', () => {
    renderWithPrefs(
      <IdeaInline element={{ ...idea, concept: 'Relazione righe-vincoli' }} lessonId={7} />,
      'segnaposto',
    )
    const titleEl = screen.getByText(idea.title)
    const tooltipId = titleEl.getAttribute('aria-describedby')
    expect(tooltipId).toBeTruthy()
    expect(document.getElementById(tooltipId!)).toHaveTextContent('Relazione righe-vincoli')
  })
  it('IdeaInline con preferenza "riga" mostra la riga compatta nel bordo tratteggiato con azioni visibili', () => {
    const { container } = renderWithPrefs(<IdeaInline element={idea} lessonId={7} />, 'riga')
    expect(container.querySelector('[data-idea-variant="riga"]')).toBeInTheDocument()
    expect(container.querySelector('.rt-idea-actions')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Genera' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ignora' })).toBeInTheDocument()
    expect(screen.queryByText('1.1')).not.toBeInTheDocument()
  })
  it('mostra il frame in caricamento e conserva il contenuto durante la rigenerazione', () => {
    renderWithPrefs(<EnrichmentCard element={{ ...idea, status: 'generating', job_id: 'job', asset_image: 'assets/enrichment/previous.png' }} lessonId={7} />)
    expect(screen.getByRole('status')).toHaveTextContent('Rigenerazione in corso')
    expect(screen.getByAltText(idea.title)).toHaveAttribute('src', '/api/v1/lessons/7/assets/enrichment/previous.png')
    expect(screen.queryByRole('button', { name: 'Aggiungi' })).not.toBeInTheDocument()
  })
  it('isola la visualizzazione senza accesso same-origin', () => {
    render(<GeneratedElement lessonId={7} element={{ ...idea, asset_image: 'assets/enrichment/image.png', asset_html: 'assets/enrichment/view.html' }} />)
    const frame = screen.getByTitle(idea.title)
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    expect(frame).toHaveAttribute('src', '/api/v1/lessons/7/assets/enrichment/view.html?v=vista1')
    const iframe = frame as HTMLIFrameElement
    window.dispatchEvent(new MessageEvent('message', { source: window, data: { type: 'rt-enrichment-resize', height: 900 } }))
    expect(iframe.style.height).toBe('600px')
    fireEvent(window, new MessageEvent('message', { source: iframe.contentWindow, data: { type: 'rt-enrichment-resize', height: 900 } }))
    expect(iframe.style.height).toBe('900px')
    fireEvent(window, new MessageEvent('message', { source: iframe.contentWindow, data: { type: 'rt-enrichment-resize', height: 99999 } }))
    expect(iframe.style.height).toBe('4000px')
  })

  it('barra di InteractiveElement invia fit width, comandi vista e aggiorna la percentuale', () => {
    const onFullscreen = vi.fn()
    render(
      <GeneratedElement
        lessonId={7}
        onFullscreen={onFullscreen}
        element={{ ...idea, asset_image: 'assets/enrichment/image.png', asset_html: 'assets/enrichment/view.html' }}
      />,
    )
    const iframe = screen.getByTitle(idea.title) as HTMLIFrameElement
    const postMessage = vi.spyOn(iframe.contentWindow!, 'postMessage')

    // Al primo view-state invia fit width e aggiorna la percentuale.
    fireEvent(
      window,
      new MessageEvent('message', {
        source: iframe.contentWindow,
        data: {
          type: 'rt-enrichment-view-state',
          scale: 0.75,
          fitScale: 0.75,
          canPan: false,
          viewport: { x: 0, y: 0, w: 800, h: 600 },
          content: { w: 800, h: 600 },
        },
      }),
    )
    expect(postMessage).toHaveBeenCalledWith({ type: 'rt-enrichment-view', action: 'fit', mode: 'width' }, '*')
    expect(screen.getByRole('button', { name: 'Dimensione reale (75%)' })).toHaveTextContent('75%')

    postMessage.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Ingrandisci (+)' }))
    expect(postMessage).toHaveBeenCalledWith({ type: 'rt-enrichment-view', action: 'zoom', factor: 1.25 }, '*')

    fireEvent.click(screen.getByRole('button', { name: 'Riduci (−)' }))
    expect(postMessage).toHaveBeenCalledWith({ type: 'rt-enrichment-view', action: 'zoom', factor: 0.8 }, '*')

    fireEvent.click(screen.getByRole('button', { name: 'Dimensione reale (75%)' }))
    expect(postMessage).toHaveBeenCalledWith({ type: 'rt-enrichment-view', action: 'real' }, '*')

    fireEvent.click(screen.getByRole('button', { name: 'Adatta alla larghezza' }))
    expect(postMessage).toHaveBeenCalledWith({ type: 'rt-enrichment-view', action: 'fit', mode: 'width' }, '*')

    fireEvent.click(screen.getByRole('button', { name: 'Schermo intero' }))
    expect(onFullscreen).toHaveBeenCalledTimes(1)

    // Doppio clic inoltrato dal ponte apre lo schermo intero.
    fireEvent(
      window,
      new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { type: 'rt-enrichment-view-event', event: 'dblclick' },
      }),
    )
    expect(onFullscreen).toHaveBeenCalledTimes(2)
  })
  it('inserisce le idee dopo il testo della subunità e omette quelle ignorate', async () => {
    mocks.elements = [idea, { ...idea, id: 'dismissed', status: 'dismissed' }]
    function Document() {
      const ref = useRef<HTMLDivElement>(null)
      return <><div ref={ref} dangerouslySetInnerHTML={{ __html: '<h3 data-unit-id="1.1">1.1 Matrice</h3><p>Testo della fonte</p><h3 data-unit-id="1.2">1.2 Successiva</h3><p>Altro testo</p>' }} />
        <EnrichmentSlots root={ref} lessonId={7} documentKey="document" /></>
    }
    const { container } = renderWithPrefs(<Document />, undefined, { 'enrichment.idee-visibili': 'sempre' })
    await waitFor(() => expect(screen.getByText(idea.title)).toBeInTheDocument())
    expect(container.querySelector('p')?.nextElementSibling).toHaveClass('rt-enrichment-slot')
    expect(container.querySelector('[data-enrichment-id="dismissed"]')).toBeNull()
  })

  it('mostra le proposte nel testo solo col pannello Arricchimento aperto', async () => {
    mocks.elements = [idea]
    function Panel() { useMarkEnrichmentPanelOpen(); return null }
    function Document({ panel }: { panel: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      return <><div ref={ref} dangerouslySetInnerHTML={{ __html: '<h3 data-unit-id="1.1">1.1 Matrice</h3><p>Testo</p>' }} />
        <EnrichmentSlots root={ref} lessonId={7} documentKey="document" />{panel && <Panel />}</>
    }
    const { rerender } = renderWithPrefs(<Document panel={false} />)
    await waitFor(() => expect(document.querySelector('.rt-enrichment-slot')).not.toBeNull())
    expect(screen.queryByText(idea.title)).toBeNull()
    rerender(<QueryClientProvider client={new QueryClient()}><MemoryRouter><Document panel /></MemoryRouter></QueryClientProvider>)
    await waitFor(() => expect(screen.getByText(idea.title)).toBeInTheDocument())
  })
})
