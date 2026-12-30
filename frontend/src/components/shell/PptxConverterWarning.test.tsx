import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as archive from '@/api/archive'
import { componentsKeys } from '@/api/components'
import { convertersKeys, useConverters } from '@/api/converters'
import { api } from '@/api/client'
import { SourcesSection } from '@/components/lesson/panels/SourcesSection'
import { NewLessonDialog } from '@/components/lessons/NewLessonDialog'
import { usePptxConverterGuard } from './PptxConverterWarning'

function GuardHarness({ onProceed }: { onProceed: (files: File[]) => void }) {
  const { data } = useConverters()
  const { guardPptxFiles, warningDialog } = usePptxConverterGuard()
  return (
    <div data-converters-ready={data ? 'yes' : 'no'}>
      <button
        type="button"
        onClick={() => void guardPptxFiles([new File(['pdf'], 'slide.pdf')], () => onProceed([]))}
      >
        Aggiungi PDF
      </button>
      <button
        type="button"
        onClick={() => {
          const f = new File(['pptx'], 'presentazione.pptx')
          void guardPptxFiles([f], () => onProceed([f]))
        }}
      >
        Aggiungi PPTX
      </button>
      {warningDialog}
    </div>
  )
}

function wrap(ui: React.ReactElement, client?: QueryClient) {
  const qc =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
  return {
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>,
    ),
    client: qc,
  }
}

describe('PptxConverterWarning', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('mostra il dialogo solo per .pptx quando available è false e interroga l’API una sola volta per sessione', async () => {
    const getSpy = vi.spyOn(api, 'GET').mockImplementation((path: string) => {
      if (path === '/api/v1/system/converters') {
        return Promise.resolve({
          data: { pptx: { available: false, methods: [], platform: 'darwin' } },
          error: undefined,
          response: new Response('{}', { status: 200 }),
        } as never)
      }
      return Promise.resolve({ data: {}, response: new Response('{}', { status: 200 }) } as never)
    })

    const onProceed = vi.fn()
    const { container } = wrap(<GuardHarness onProceed={onProceed} />)

    await waitFor(() => expect(container.querySelector('[data-converters-ready="yes"]')).not.toBeNull())
    expect(getSpy.mock.calls.filter((call) => (call as unknown[])[0] === '/api/v1/system/converters')).toHaveLength(1)

    // Un .pdf non apre l'avviso
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi PDF' }))
    expect(onProceed).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Per vedere le slide come immagini RT ha bisogno di/i)).not.toBeInTheDocument()

    // Un .pptx apre l'avviso su macOS (LibreOffice o Keynote + link)
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi PPTX' }))
    expect(screen.getByText(/LibreOffice \(gratuito\) o Keynote/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /LibreOffice/i })).toHaveAttribute(
      'href',
      'https://www.libreoffice.org/download/',
    )
    expect(onProceed).toHaveBeenCalledTimes(1)

    // Annulla non aggiunge i file
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }))
    expect(screen.queryByText(/Per vedere le slide come immagini RT ha bisogno di/i)).not.toBeInTheDocument()
    expect(onProceed).toHaveBeenCalledTimes(1)

    // Riaprendo e cliccando "Continua comunque" procede senza interrogare nuovamente /converters
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi PPTX' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continua comunque' }))
    expect(onProceed).toHaveBeenCalledTimes(2)
    expect(getSpy.mock.calls.filter((call) => (call as unknown[])[0] === '/api/v1/system/converters')).toHaveLength(1)
  })

  it('non mostra l’avviso se available è true e su Windows cita PowerPoint quando manca', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue({
      data: { pptx: { available: true, methods: ['LibreOffice'], platform: 'darwin' } },
      error: undefined,
      response: new Response('{}', { status: 200 }),
    } as never)

    const onProceed = vi.fn()
    const first = wrap(<GuardHarness onProceed={onProceed} />)
    await waitFor(() => expect(first.container.querySelector('[data-converters-ready="yes"]')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi PPTX' }))
    expect(onProceed).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Per vedere le slide come immagini/i)).not.toBeInTheDocument()
    first.unmount()

    vi.spyOn(api, 'GET').mockResolvedValue({
      data: { pptx: { available: false, methods: [], platform: 'win32' } },
      error: undefined,
      response: new Response('{}', { status: 200 }),
    } as never)
    const second = wrap(<GuardHarness onProceed={onProceed} />)
    await waitFor(() => expect(second.container.querySelector('[data-converters-ready="yes"]')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi PPTX' }))
    expect(screen.getByText(/LibreOffice \(gratuito\) o PowerPoint/i)).toBeInTheDocument()
  })

  it('mostra l’avviso in Nuova lezione e in Aggiungi materiale per .pptx non supportato', async () => {
    vi.spyOn(api, 'GET').mockImplementation((path: string) => {
      if (path === '/api/v1/system/converters') {
        return Promise.resolve({
          data: { pptx: { available: false, methods: [], platform: 'darwin' } },
          error: undefined,
          response: new Response('{}', { status: 200 }),
        } as never)
      }
      if (path === '/api/v1/lessons/42/sources') {
        return Promise.resolve({
          data: { sources: [], has_unused_sources: false, can_undo: false, ultimo_aggiornamento: null },
          error: undefined,
          response: new Response('{}', { status: 200 }),
        } as never)
      }
      return Promise.resolve({ data: [], error: undefined, response: new Response('[]', { status: 200 }) } as never)
    })

    let finishDigest!: (sha: string) => void
    const digest = new Promise<string>((resolve) => { finishDigest = resolve })
    const facts = vi.spyOn(archive, 'fileFacts').mockImplementation(async () => {
      await digest
      return { entry: null, pagine_totali: null, estrai: null }
    })
    const { client, unmount } = wrap(<NewLessonDialog open onClose={vi.fn()} />)
    await waitFor(() => expect(client.getQueryState(convertersKeys.all)?.status).toBe('success'))
    const pptx = new File(['slide'], 'lezione.pptx')
    fireEvent.change(screen.getByLabelText('Audio o pacchetto della lezione'), { target: { files: [pptx] } })
    expect(screen.getByRole('button', { name: 'Continua comunque' })).toBeInTheDocument()
    expect(screen.queryByText('lezione.pptx')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Continua comunque' }))
    expect(screen.getByTestId('materials-list')).toHaveTextContent('lezione.pptx')
    await waitFor(() => expect(facts).toHaveBeenCalledTimes(1))
    expect(facts.mock.calls[0][0]).toBe(pptx)
    unmount()
    await act(async () => {
      finishDigest('impronta-di-prova')
      await facts.mock.results[0].value
    })

    wrap(<SourcesSection lessonId={42} />, client)
    const input = document.querySelector('input[accept*=".pptx"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['slide'], 'altro.pptx')] } })
    expect(screen.getByRole('button', { name: 'Continua comunque' })).toBeInTheDocument()
  })

  it('con il convertitore di RT in download avvisa che arriva a breve e rimanda alle Impostazioni', async () => {
    vi.spyOn(api, 'GET').mockImplementation((path: string) => {
      if (path === '/api/v1/system/converters') {
        return Promise.resolve({
          data: { pptx: { available: false, methods: [], platform: 'win32' } },
          error: undefined,
          response: new Response('{}', { status: 200 }),
        } as never)
      }
      if (path === '/api/v1/components') {
        return Promise.resolve({
          data: [{ id: 'libreoffice', available: true, state: 'downloading', percent: 37 }],
          error: undefined,
          response: new Response('{}', { status: 200 }),
        } as never)
      }
      return Promise.resolve({ data: {}, response: new Response('{}', { status: 200 }) } as never)
    })
    const post = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { id: 'libreoffice', state: 'downloading', percent: 37 },
      response: new Response('{}', { status: 202 }),
    } as never)
    const onProceed = vi.fn()
    const { client, container } = wrap(<GuardHarness onProceed={onProceed} />)
    await waitFor(() => expect(container.querySelector('[data-converters-ready="yes"]')).not.toBeNull())
    await waitFor(() => expect(client.getQueryState(componentsKeys.all)?.status).toBe('success'))
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi PPTX' }))
    expect(await screen.findByTestId('pptx-converter-coming')).toHaveTextContent('(37%): sarà pronto a breve')
    expect(screen.getByTestId('pptx-converter-coming')).toHaveTextContent('Impostazioni › Lavorazione delle lezioni › Componenti')
    expect(screen.queryByText(/LibreOffice \(gratuito\)/i)).not.toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continua' })) })
    expect(onProceed).toHaveBeenCalledTimes(1)
    expect(post).not.toHaveBeenCalledWith('/api/v1/components/{component_id}/download', expect.objectContaining({
      params: expect.objectContaining({ path: expect.objectContaining({ component_id: 'libreoffice' }) }),
    }))
  })
})
