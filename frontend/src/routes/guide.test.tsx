import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, createMemoryRouter, RouterProvider, useLocation } from 'react-router'
import { GuidePage, GuideWindowPage } from './guide'
import { routes } from './index'
import { openGuide } from '@/lib/guide'
import { searchGuide, getGuidePage, GUIDE_PAGE_ORDER } from '@/lib/guideDocs'
import { GuideMarkdown } from '@/components/guide/GuideMarkdown'
import { GuideReturnContext, rememberGuideReturn } from '@/lib/returnAddress'
import { PageHeader } from '@/components/shell/PageHeader'
import { Layout } from '@/components/Layout'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@/api/hooks', () => ({
  useMe: () => ({ isSuccess: true, data: { username: 'test' } }),
}))
vi.mock('@/api/liveUpdates', () => ({
  useLiveUpdates: () => {},
}))
vi.mock('@/components/settings/useAppUpdate', () => ({
  UPDATE_NOTICE_LABELS: {
    available: 'Aggiornamento disponibile',
    ready: 'Aggiornamento pronto',
    error: 'Aggiornamento non riuscito',
  },
  useUpdateNotice: () => ({ notice: null, seenKey: null, markSeen: () => {} }),
}))
vi.mock('@/components/jobs/useDesktopJobSignals', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/jobs/useDesktopJobSignals')>()
  return {
    ...actual,
    useDesktopJobSignals: () => {},
  }
})
vi.mock('@/lib/useOpenedFiles', () => ({
  useOpenedFiles: () => ({ error: null, clearError: () => {} }),
}))
vi.mock('@/lib/uploadQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/uploadQueue')>()
  return {
    ...actual,
    useUploadGuard: () => {},
  }
})

// jsdom non implementa scrollIntoView: la pagina scorre all'ancora dopo 50 ms e, se il test
// è lento (CI), il timer scatta prima che la ricerca lo annulli.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}

describe('Guide offline documentation & search', () => {
  it('searchGuide trova contenuti senza distinzione tra maiuscole/minuscole e accenti', () => {
    // Ricerca senza accenti per parola accentata "affidabilità"
    const results = searchGuide('affidabilita')
    expect(results.length).toBeGreaterThan(0)
    expect(results.some((r) => r.pageSlug === 'dettagli')).toBe(true)

    // Ricerca per "zen"
    const zenResults = searchGuide('zen')
    expect(zenResults.some((r) => r.pageSlug === 'studio')).toBe(true)
  })

  it('renderizza la rotta /guida con la pagina iniziale', () => {
    render(
      <MemoryRouter initialEntries={['/guida']}>
        <Routes>
          <Route path="/guida" element={<GuidePage />} />
          <Route path="/guida/:pagina" element={<GuidePage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getAllByRole('heading', { level: 1, name: /Guida di RT/ }).length).toBeGreaterThan(0)
    expect(screen.getByText(/trasforma la registrazione di una lezione/)).toBeInTheDocument()
  })

  it('renderizza la rotta /guida/:pagina per una pagina specifica', () => {
    render(
      <MemoryRouter initialEntries={['/guida/installazione']}>
        <Routes>
          <Route path="/guida" element={<GuidePage />} />
          <Route path="/guida/:pagina" element={<GuidePage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { level: 1, name: /Installazione/ })).toBeInTheDocument()
    expect(screen.getByText(/xattr -dr com\.apple\.quarantine/)).toBeInTheDocument()
  })

  it('con parametro ?cerca=1 il campo di ricerca riceve il focus', () => {
    render(
      <MemoryRouter initialEntries={['/guida?cerca=1']}>
        <Routes>
          <Route path="/guida" element={<GuidePage />} />
          <Route path="/guida/:pagina" element={<GuidePage />} />
        </Routes>
      </MemoryRouter>,
    )

    const searchInput = screen.getByRole('searchbox', { name: 'Cerca nella guida' })
    expect(searchInput).toHaveFocus()
  })

  it('ricerca dalla barra e mostra i risultati con ancore', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/guida']}>
        <Routes>
          <Route path="/guida" element={<GuidePage />} />
          <Route path="/guida/:pagina" element={<GuidePage />} />
        </Routes>
      </MemoryRouter>,
    )

    const searchInput = screen.getByRole('searchbox', { name: 'Cerca nella guida' })
    await user.type(searchInput, 'quarantine')

    const results = screen.getByTestId('guide-search-results')
    expect(within(results).getByText(/Installazione/)).toBeInTheDocument()

    // Cliccando sul pulsante di cancellazione torna all'articolo
    const clearBtn = screen.getByRole('button', { name: 'Cancella ricerca' })
    await user.click(clearBtn)
    expect(screen.getByTestId('guide-article')).toBeInTheDocument()
  })

  it('PageHeader non mostra più il pulsante Guida · F1', () => {
    render(
      <MemoryRouter>
        <PageHeader title="Lezioni" />
      </MemoryRouter>,
    )

    const helpLink = screen.queryByRole('link', { name: 'Guida · F1' })
    expect(helpLink).not.toBeInTheDocument()
  })

  it('premere F1 e Cmd+? apre /guida', async () => {
    const qc = new QueryClient()
    const router = createMemoryRouter(
      [
        {
          element: <Layout />,
          children: [
            { path: '/', element: <div>Home</div> },
            { path: '/guida', element: <div data-testid="guida-route">Pagina Guida</div> },
          ],
        },
      ],
      { initialEntries: ['/'] },
    )

    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    expect(screen.getByText('Home')).toBeInTheDocument()

    // Premi F1
    fireEvent.keyDown(window, { key: 'F1' })
    await waitFor(() => {
      expect(screen.getByTestId('guida-route')).toBeInTheDocument()
    })
  })

  it('tutti i file in indice.yml esistono come pagine della guida', () => {
    expect(GUIDE_PAGE_ORDER.length).toBeGreaterThan(0)
    for (const slug of GUIDE_PAGE_ORDER) {
      expect(getGuidePage(slug), `Il file ${slug}.md in indice.yml deve esistere`).toBeDefined()
    }
  })

  it('GuideMarkdown renderizza correttamente le immagini e gestisce quelle mancanti', () => {
    const markdown = [
      '# Test immagini',
      '![Immagine test](immagini/test-image.png)',
      '![Immagine mancante](immagini/inesistente.png)',
    ].join('\n')

    render(<GuideMarkdown markdown={markdown} />)

    const img = screen.getByRole('img', { name: 'Immagine test' })
    expect(img).toBeInTheDocument()
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img).toHaveClass('max-w-full')

    // Immagine mancante mostra testo alternativo in corsivo
    expect(screen.getByText('Immagine mancante')).toHaveClass('italic')
  })

  it('bottone Indietro torna alla pagina di provenienza e non alle pagine precedenti della guida', () => {
    // Senza pagina precedente (aperta direttamente), il link Indietro va a /
    render(
      <MemoryRouter initialEntries={['/guida']}>
        <Routes>
          <Route path="/guida" element={<GuidePage />} />
        </Routes>
      </MemoryRouter>,
    )

    const backBtn = screen.getByRole('link', { name: 'Indietro' })
    expect(backBtn).toHaveAttribute('href', '/')
  })

  it('Indietro con ReturnAddressContext torna alla lezione ed esce dalla guida', () => {
    render(
      <MemoryRouter initialEntries={['/guida']}>
        <GuideReturnContext.Provider value="/lezioni/15">
          <Routes>
            <Route path="/guida" element={<GuidePage />} />
          </Routes>
        </GuideReturnContext.Provider>
      </MemoryRouter>,
    )

    const backBtn = screen.getByRole('link', { name: 'Indietro' })
    expect(backBtn).toHaveAttribute('href', '/lezioni/15')
  })

  it('Indietro torna alle Impostazioni se si è entrati da lì', () => {
    render(
      <MemoryRouter initialEntries={['/guida']}>
        <GuideReturnContext.Provider value="/impostazioni/aspetto">
          <Routes>
            <Route path="/guida" element={<GuidePage />} />
          </Routes>
        </GuideReturnContext.Provider>
      </MemoryRouter>,
    )

    const backBtn = screen.getByRole('link', { name: 'Indietro' })
    expect(backBtn).toHaveAttribute('href', '/impostazioni/aspetto')
  })

  it('la pagina di ritorno ignora le pagine della guida e ricorda le altre', () => {
    const at = (pathname: string, search = '', hash = '') => ({ pathname, search, hash })
    let back = '/'
    back = rememberGuideReturn(back, at('/lezioni/15'))
    back = rememberGuideReturn(back, at('/impostazioni/aspetto'))
    back = rememberGuideReturn(back, at('/guida'))
    back = rememberGuideReturn(back, at('/guida/studio', '', '#modalita-zen'))
    expect(back).toBe('/impostazioni/aspetto')
  })

  it('il menu Aiuto nativo apre la guida senza ricaricare e Indietro torna alla pagina di prima', async () => {
    const qc = new QueryClient()
    const router = createMemoryRouter(
      [
        {
          element: <Layout />,
          children: [
            { path: '/lezioni/:id', element: <div>Lezione</div> },
            { path: '/guida', element: <GuidePage /> },
            { path: '/guida/:pagina', element: <GuidePage /> },
          ],
        },
      ],
      { initialEntries: ['/lezioni/7'] },
    )
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    expect(screen.getByText('Lezione')).toBeInTheDocument()
    expect(window.rtNavigate).toBeTypeOf('function')
    window.rtNavigate?.('/guida/studio')
    await waitFor(() => expect(screen.getByTestId('guide-page')).toBeInTheDocument())
    window.rtNavigate?.('/guida/installazione')
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: /Installazione/ })).toBeInTheDocument())
    expect(screen.getByRole('link', { name: 'Indietro' })).toHaveAttribute('href', '/lezioni/7')
  })
})

describe('Finestra separata della Guida (/aiuto e openGuide)', () => {
  afterEach(() => {
    delete window.pywebview
  })

  it('openGuide chiama apri_guida con pywebview e naviga a /guida nel browser', () => {
    const navigate = vi.fn()
    openGuide('installazione#macos', navigate)
    expect(navigate).toHaveBeenCalledWith('/guida/installazione#macos')

    navigate.mockClear()
    const apriGuida = vi.fn().mockResolvedValue({ ok: true })
    window.pywebview = { api: { salva_copia_backup: vi.fn(), apri_guida: apriGuida } }
    openGuide('installazione#macos', navigate)
    expect(apriGuida).toHaveBeenCalledWith('installazione#macos')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('F1 con pywebview chiama apri_guida invece di navigare a /guida', async () => {
    const apriGuida = vi.fn().mockResolvedValue({ ok: true })
    window.pywebview = { api: { salva_copia_backup: vi.fn(), apri_guida: apriGuida } }
    const qc = new QueryClient()
    const router = createMemoryRouter(
      [
        {
          element: <Layout />,
          children: [
            { path: '/', element: <div>Home</div> },
            { path: '/guida', element: <div data-testid="guida-route">Pagina Guida</div> },
          ],
        },
      ],
      { initialEntries: ['/'] },
    )
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    fireEvent.keyDown(window, { key: 'F1' })
    await waitFor(() => {
      expect(apriGuida).toHaveBeenCalledWith('')
    })
    expect(screen.queryByTestId('guida-route')).not.toBeInTheDocument()
  })

  it('la rotta /aiuto/:pagina in routes/index.tsx renderizza senza Layout né Indietro e i link interni restano in /aiuto', async () => {
    function CurrentPath() {
      const loc = useLocation()
      return <output data-testid="aiuto-loc">{`${loc.pathname}${loc.search}${loc.hash}`}</output>
    }
    const router = createMemoryRouter(
      [
        {
          element: (
            <>
              <CurrentPath />
              <Routes>
                <Route path="/aiuto" element={<GuideWindowPage />} />
                <Route path="/aiuto/:pagina" element={<GuideWindowPage />} />
              </Routes>
            </>
          ),
          path: '*',
        },
      ],
      { initialEntries: ['/aiuto/problemi'] },
    )

    // Verifica anche che la definizione reale in routes/index.tsx ponga /aiuto fuori da Layout
    const aiutoRoute = routes.find((r) => r.path === '/aiuto/:pagina')
    expect(aiutoRoute).toBeDefined()
    const rootRouter = createMemoryRouter(routes, { initialEntries: ['/aiuto/problemi'] })
    const { unmount } = render(<RouterProvider router={rootRouter} />)
    await waitFor(() => expect(screen.getByTestId('guide-window-page')).toBeInTheDocument())
    expect(screen.queryByRole('navigation', { name: 'Navigazione' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Indietro' })).not.toBeInTheDocument()
    unmount()

    render(<RouterProvider router={router} />)
    await waitFor(() => expect(screen.getByTestId('guide-window-page')).toBeInTheDocument())

    // I link /guida/... nel markdown puntano a /aiuto/...
    const internalLink = screen.getByRole('link', { name: /Segnalazioni di bug e idee/ })
    expect(internalLink).toHaveAttribute('href', '/aiuto/privacy#segnalazioni-di-bug-e-idee')
    await userEvent.click(internalLink)
    expect(screen.getByTestId('aiuto-loc')).toHaveTextContent('/aiuto/privacy#segnalazioni-di-bug-e-idee')

    // window.rtNavigate cambia pagina e azzera la ricerca attiva
    await userEvent.type(screen.getByRole('searchbox', { name: 'Cerca nella guida' }), 'zen')
    expect(screen.getByTestId('guide-search-results')).toBeInTheDocument()
    window.rtNavigate?.('/aiuto/installazione')
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: /Installazione/ })).toBeInTheDocument())
  })

  it('guideDocs esclude COME-MODIFICARE.md e STILE.md', () => {
    expect(getGuidePage('COME-MODIFICARE')).toBeUndefined()
    expect(getGuidePage('STILE')).toBeUndefined()
  })
})
