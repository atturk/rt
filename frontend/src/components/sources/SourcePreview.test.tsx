import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { archiveApi } from '@/api/archive'
import { api } from '@/api/client'
import type { PdfSession } from '@/lib/pdf'
import { SourcePreview } from './SourcePreview'

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return { client, ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) }
}

function makePdfSession(pageCount = 5): PdfSession {
  return {
    getPageCount: vi.fn().mockResolvedValue(pageCount),
    renderPage: vi.fn().mockImplementation((_file: File, page: number) =>
      Promise.resolve(`data:image/png;base64,page-${page}`),
    ),
    releaseFile: vi.fn(),
    destroyAll: vi.fn(),
  }
}

describe('SourcePreview', () => {
  const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) }) as never
  let prefs: Record<string, unknown>

  beforeEach(() => {
    localStorage.clear()
    prefs = {}
    vi.spyOn(api, 'GET').mockImplementation((() => Promise.resolve(ok({ ...prefs }))) as never)
    vi.spyOn(api, 'PUT').mockImplementation(((_path: string, opts?: { params?: { path?: { name?: string } }; body?: unknown }) => {
      const name = opts?.params?.path?.name
      if (name) prefs[name] = opts.body
      return Promise.resolve(ok(undefined))
    }) as never)
  })

  it('PPTX nuovo: avviso con tooltip e «Converti ora» mostra le slide vere; se già convertita arrivano da sole', async () => {
    const pdfSession = makePdfSession(3)
    const converted = new File(['%PDF'], 'slide.pdf', { type: 'application/pdf' })
    const convert = vi.spyOn(archiveApi, 'slidesPreview').mockResolvedValue(converted)
    const pptx = new File(['pptx'], 'slide.pptx')
    const facts = { entry: null, pagine_totali: 3, estrai: 'immagini' as const, anteprima: null }
    const { unmount } = renderWithClient(
      <SourcePreview file={pptx} selectedCount={1} facts={facts} factsLoading={false} pdfSession={pdfSession}
        pagine={null} pending={null} onChangeRange={vi.fn()} />,
    )
    expect(screen.getByTestId('pptx-new-notice')).toHaveTextContent('PPTX nuovo')
    // Le miniature senza conversione mostrano solo il numero, non «Diapositiva».
    expect(screen.queryByText(/Diapositiva/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Converti ora per vedere le slide' }))
    expect(convert).toHaveBeenCalledWith(pptx)
    await waitFor(() => expect(screen.queryByTestId('pptx-new-notice')).toBeNull())
    await waitFor(() => expect(pdfSession.getPageCount).toHaveBeenCalledWith(converted))
    unmount()

    convert.mockClear()
    renderWithClient(
      <SourcePreview file={new File(['pptx2'], 'altre.pptx')} selectedCount={1} facts={{ ...facts, slide_pronte: true }}
        factsLoading={false} pdfSession={pdfSession} pagine={null} pending={null} onChangeRange={vi.fn()} />,
    )
    await waitFor(() => expect(convert).toHaveBeenCalledTimes(1))
  })

  it('mostra i pulsanti Griglia/Pagina singola solo per PDF e PPTX', () => {
    const pdfSession = makePdfSession()
    const { rerender } = renderWithClient(
      <SourcePreview
        file={new File(['ciao'], 'note.txt', { type: 'text/plain' })}
        selectedCount={1}
        factsLoading={false}
        pdfSession={pdfSession}
        pagine={null}
        pending={null}
        onChangeRange={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Griglia' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pagina singola' })).toBeNull()

    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SourcePreview
          file={new File(['pdf'], 'dispensa.pdf', { type: 'application/pdf' })}
          selectedCount={1}
          factsLoading={false}
          pdfSession={pdfSession}
          pagine={null}
          pending={null}
          onChangeRange={vi.fn()}
        />
      </QueryClientProvider>,
    )
    expect(screen.getByRole('button', { name: 'Griglia' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Pagina singola' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('naviga in Pagina singola con pulsanti e frecce, marca Inizio/Fine, e scorre la griglia al ritorno', async () => {
    const pdfSession = makePdfSession(6)
    const onChangeRange = vi.fn()
    const scrollIntoViewMock = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock

    const pdfFile = new File(['pdf'], 'dispensa.pdf', { type: 'application/pdf' })
    const { client, rerender } = renderWithClient(
      <SourcePreview
        file={pdfFile}
        selectedCount={1}
        facts={{ entry: null, pagine_totali: 6, estrai: 'immagini' }}
        factsLoading={false}
        pdfSession={pdfSession}
        pagine="2-5"
        pending={null}
        onChangeRange={onChangeRange}
      />,
    )

    // Passando a Pagina singola parte dall'Inizio (2)
    fireEvent.click(screen.getByRole('button', { name: 'Pagina singola' }))
    const single = await screen.findByTestId('pdf-single-page')
    expect(within(single).getByText('2 / 6')).toBeInTheDocument()
    expect(within(single).getByText('Intervallo 2–5')).toBeInTheDocument()
    expect(within(single).getByTestId('page-mark-start')).toHaveTextContent('Inizio')

    // Naviga con › e poi con freccia → fino a pagina 4
    fireEvent.click(within(single).getByRole('button', { name: 'Pagina successiva' }))
    expect(within(single).getByText('3 / 6')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('source-preview'), { key: 'ArrowRight' })
    expect(within(single).getByText('4 / 6')).toBeInTheDocument()

    // Freccia ← torna a 3
    fireEvent.keyDown(screen.getByTestId('source-preview'), { key: 'ArrowLeft' })
    expect(within(single).getByText('3 / 6')).toBeInTheDocument()

    // Verifica renderPage chiamato con larghezza quantizzata
    await waitFor(() => expect(pdfSession.renderPage).toHaveBeenCalledWith(pdfFile, 3, 600))

    // Torna in Griglia → scorre alla pagina corrente (3)
    scrollIntoViewMock.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Griglia' }))
    const grid = await screen.findByTestId('pdf-pages-grid')
    expect(grid).toBeInTheDocument()
    expect(scrollIntoViewMock).toHaveBeenCalled()

    // Togli l'intervallo e prova a marcare cliccando sulla pagina in vista singola
    rerender(
      <QueryClientProvider client={client}>
        <SourcePreview
          file={pdfFile}
          selectedCount={1}
          facts={{ entry: null, pagine_totali: 6, estrai: 'immagini' }}
          factsLoading={false}
          pdfSession={pdfSession}
          pagine={null}
          pending={null}
          onChangeRange={onChangeRange}
        />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Pagina singola' }))
    const singleEmpty = await screen.findByTestId('pdf-single-page')
    expect(within(singleEmpty).getByText('1 / 6')).toBeInTheDocument()
    fireEvent.click(within(singleEmpty).getByRole('button', { name: 'Pagina 1' }))
    expect(onChangeRange).toHaveBeenCalledWith(null, { kind: 'start', page: 1 })
  })

  it('mostra Diapositiva N per PPTX in vista singola e azzera la pagina corrente quando cambia file', async () => {
    prefs['sources.preview.view'] = 'singola'
    const pdfSession = makePdfSession(5)
    const pptxA = new File(['pptx'], 'a.pptx')
    const pptxB = new File(['pptx'], 'b.pptx')

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <SourcePreview
          file={pptxA}
          selectedCount={1}
          facts={{ entry: null, pagine_totali: 5, estrai: 'immagini' }}
          factsLoading={false}
          pdfSession={pdfSession}
          pagine={null}
          pending={null}
          onChangeRange={vi.fn()}
        />
      </QueryClientProvider>,
    )

    const singleA = await screen.findByTestId('pdf-single-page')
    expect(within(singleA).getByText('Diapositiva 1')).toBeInTheDocument()
    fireEvent.click(within(singleA).getByRole('button', { name: 'Pagina successiva' }))
    expect(within(singleA).getByText('Diapositiva 2')).toBeInTheDocument()
    expect(within(singleA).getByText('2 / 5')).toBeInTheDocument()

    // Cambia file → riparte da 1 (o dall'Inizio del nuovo file)
    rerender(
      <QueryClientProvider client={client}>
        <SourcePreview
          file={pptxB}
          selectedCount={1}
          facts={{ entry: null, pagine_totali: 8, estrai: 'immagini' }}
          factsLoading={false}
          pdfSession={pdfSession}
          pagine="4-6"
          pending={null}
          onChangeRange={vi.fn()}
        />
      </QueryClientProvider>,
    )
    const singleB = await screen.findByTestId('pdf-single-page')
    expect(within(singleB).getByText('Diapositiva 4')).toBeInTheDocument()
    expect(within(singleB).getByText('4 / 8')).toBeInTheDocument()
  })
})
