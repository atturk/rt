import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, createMemoryRouter, RouterProvider, useLocation, Outlet } from 'react-router'
import { vi } from 'vitest'

import userEvent from '@testing-library/user-event'
import { areas } from './index'
import { testSettings, enrichmentSettings } from '@/components/settings/testSettings'
import { SETTINGS_REDIRECTS, SETTINGS_SECTIONS } from '@/lib/settings'
import { SETTINGS_ENTRIES } from '@/lib/settingsSearch'
import { editorCommands } from '@/components/lesson/markdownShortcuts'
import { api } from '@/api/client'
import { SETUP_PATH, SetupGate } from './settings'

function mockSettings(setupRequired: boolean) {
  vi.spyOn(api, 'GET').mockResolvedValue({
    data: { setup_required: setupRequired },
    error: undefined,
    response: new Response('{}', { status: 200 }),
  } as never)
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<SetupGate />}>
            <Route path="/" element={<p>Lezioni</p>} />
            <Route path="/impostazioni" element={<p>Impostazioni</p>} />
            <Route path={SETUP_PATH} element={<p>Configurazione guidata</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

describe('SetupGate', () => {
  it('al primo avvio porta alla configurazione guidata', async () => {
    mockSettings(true)
    renderAt('/')
    expect(await screen.findByText('Configurazione guidata')).toBeInTheDocument()
  })
  it('lascia raggiungibili le impostazioni', async () => {
    mockSettings(true)
    renderAt('/impostazioni')
    expect(await screen.findByText('Impostazioni')).toBeInTheDocument()
  })
  it('a configurazione fatta non devia', async () => {
    mockSettings(false)
    renderAt('/')
    expect(await screen.findByText('Lezioni')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText('Configurazione guidata')).not.toBeInTheDocument()
  })
})


// Navigazione delle route vere, isolata dal layout autenticato dell'app.
function realSettings(path: string, phone = false, info: object = {}) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: phone && query.includes('max-width'), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => Promise.resolve({
    data: path === '/api/v1/settings' ? testSettings : path === '/api/v1/settings/enrichment' ? enrichmentSettings
      : path === '/api/v1/system/info' ? info
      : path === '/api/v1/settings/questions' ? { types: [], templates: [], materie: [] }
      : path === '/api/v1/system/cache' ? { audio: { entries: 0, bytes: 0 }, waveform: { entries: 0, bytes: 0 }, total: { entries: 0, bytes: 0 } } : {},
    response: new Response('{}', { status: 200 }),
  })) as never)
  const settings = areas.flatMap(a => a.routes).filter(r => r.path === 'impostazioni' || Object.keys(SETTINGS_REDIRECTS).includes(r.path ?? ''))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Location() { return <output data-testid="location">{useLocation().pathname}{useLocation().search}</output> }
  const router = createMemoryRouter([{ element: <><Location /><Outlet /></>, children: settings }], { initialEntries: [path] })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
}
describe('Le otto sezioni', () => {
  it('desktop: elenco a sinistra, sezione selezionata e contenuto insieme', async () => {
    realSettings('/impostazioni/aspetto')
    const nav = await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    expect(within(nav).getAllByRole('link')).toHaveLength(SETTINGS_SECTIONS.length + 1)
    expect(within(nav).getByRole('link', { name: /^Guida/ })).toHaveAttribute('href', '/guida')
    const aspectLink = within(nav).getByRole('link', { name: 'Aspetto' })
    expect(aspectLink).toHaveAttribute('aria-current', 'page')
    expect(aspectLink.className).toContain('bg-muted')
    expect(aspectLink.className).toContain('font-medium')
    expect(aspectLink.className).not.toContain('font-semibold')
    expect(await screen.findByRole('radiogroup', { name: 'Tema' })).toBeVisible()
    await userEvent.click(within(nav).getByRole('link', { name: 'Lavorazione delle lezioni' }))
    expect(await screen.findByRole('region', { name: 'Trascrizione' })).toBeVisible()
    expect(screen.queryByRole('radiogroup', { name: 'Tema' })).toBeNull()
  })
  it('la ricerca trova le singole voci, porta alla riga e la evidenzia', async () => {
    realSettings('/impostazioni/aspetto', false, { feedback_bug_url: 'https://example.test/bug' })
    const nav = await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    const search = within(nav).getByRole('searchbox', { name: 'Cerca impostazioni' })
    await userEvent.type(search, 'PROFESSORI matèrie')
    expect(within(nav).getAllByRole('link').map(l => l.textContent)).toEqual(['Materie', 'Materie'])
    await userEvent.clear(search)
    await userEvent.type(search, 'parallelo')
    expect(within(nav).getAllByRole('link').map(l => l.textContent)).toEqual(['Lavorazione delle lezioni', 'Lavora in parallelo'])
    await userEvent.click(within(nav).getByRole('link', { name: 'Lavora in parallelo' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/impostazioni/lavorazione')
    await waitFor(() => expect(document.querySelector('[data-setting="Lavora in parallelo"]')).toHaveAttribute('data-setting-found'))
    expect(search).toHaveValue('parallelo')
    await userEvent.clear(search)
    await userEvent.type(search, 'inesistente')
    expect(within(nav).getByRole('status')).toHaveTextContent('Nessuna impostazione trovata.')
    await userEvent.click(within(nav).getByRole('button', { name: 'Cancella ricerca' }))
    expect(search).toHaveFocus()
    expect(within(nav).getByTestId('link-bug-feedback')).toBeVisible()
  })
  it('la ricerca trova anche le impostazioni delle schermate e apre il loro pannello', async () => {
    realSettings('/impostazioni/aspetto')
    const nav = await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    const search = within(nav).getByRole('searchbox', { name: 'Cerca impostazioni' })
    await userEvent.type(search, 'miniature')
    expect(within(nav).getAllByRole('link').map(l => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Archivio', '/archivio?impostazioni=1'], ['Miniature', '/archivio?impostazioni=1'],
    ])
    await userEvent.clear(search)
    await userEvent.type(search, 'calendario')
    expect(within(nav).getByRole('link', { name: 'Calendario' })).toHaveAttribute('href', '/calendario?impostazioni=1')
  })
  it('ogni voce mostrata nelle pagine si trova con la ricerca', async () => {
    // Si vedono solo aprendo o modificando qualcosa, o sono dati: non sono voci da cercare.
    const known = new Set([...SETTINGS_ENTRIES.map(e => e.label), ...editorCommands.map(c => c.etichetta), ...testSettings.phases.map(p => p.label)])
    const groups = new Set(['Aspetto', 'Copia', 'PDF esportati', 'Audio', 'Regole imparate dai tuoi voti',
      'Trascrizione', 'Scaletta', 'Arricchimento', 'Velocità', 'Spesa', 'Avanzate', 'Collegamento', 'Info', 'Configurazione', 'Audio e immagini', 'Forme d’onda', 'Totale', 'Dati', 'Accesso', 'Applicazione',
      ...editorCommands.map(c => c.gruppo)])
    for (const { path } of SETTINGS_SECTIONS) {
      realSettings(`/impostazioni/${path}`)
      await waitFor(() => expect(document.querySelector('[data-setting]')).not.toBeNull())
      await new Promise(r => setTimeout(r, 30))
      const shown = Array.from(document.querySelectorAll<HTMLElement>('[data-setting]'), el => el.dataset.setting!)
      expect({ path, senzaVoce: shown.filter(label => !known.has(label) && !groups.has(label)) }).toEqual({ path, senzaVoce: [] })
      cleanup(); vi.restoreAllMocks()
    }
  })
  it('Supporta RT: bottone sotto Guida solo con un URL per le donazioni, porta alla pagina /impostazioni/supporta', async () => {
    realSettings('/impostazioni/aspetto')
    await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    expect(screen.queryByTestId('link-sostieni-rt')).toBeNull()
    cleanup(); vi.restoreAllMocks()
    realSettings('/impostazioni/aspetto', false, { donazioni_url: 'https://ko-fi.com/example' })
    const nav = await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    const link = await within(nav).findByRole('link', { name: 'Supporta RT' })
    expect(link).toHaveAttribute('href', '/impostazioni/supporta')
    expect(link).not.toHaveAttribute('target')
    expect(link.compareDocumentPosition(within(nav).getByRole('link', { name: /^Guida/ })) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()

    await userEvent.click(link)
    expect(await screen.findByRole('heading', { name: 'RT è fatto da uno studente, per gli studenti' })).toBeVisible()
    expect(screen.getByTestId('location')).toHaveTextContent('/impostazioni/supporta')
    expect(link).toHaveAttribute('aria-current', 'page')
  })
  it('Supporta RT: senza donazioni_url ma con URL community il bottone resta visibile e mostra solo schede A e B', async () => {
    realSettings('/impostazioni/aspetto', false, {
      donazioni_url: '',
      community_discord_url: 'https://discord.gg/caqnzNyXnE',
    })
    const nav = await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    const link = await within(nav).findByRole('link', { name: 'Supporta RT' })
    await userEvent.click(link)
    expect(await screen.findByTestId('support-share')).toBeVisible()
    expect(await screen.findByTestId('support-community')).toBeVisible()
    expect(screen.queryByTestId('support-donate')).toBeNull()
  })
  it('Supporta RT pagina: bottone Dona con Ko-fi ha href, target=_blank e registra donated al clic', async () => {
    const postSpy = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { visible: false, url: 'https://ko-fi.com/example/donate' },
      error: undefined,
      response: new Response('{}', { status: 200 }),
    } as never)
    realSettings('/impostazioni/supporta', false, { donazioni_url: 'https://ko-fi.com/example/donate' })
    const donate = await screen.findByRole('link', { name: 'Dona con Ko-fi' })
    expect(donate).toHaveAttribute('href', 'https://ko-fi.com/example/donate')
    expect(donate).toHaveAttribute('target', '_blank')
    await userEvent.click(donate)
    expect(postSpy).toHaveBeenCalledWith('/api/v1/system/support-prompt', { body: { event: 'donated' } })
  })
  it('Supporta RT pagina: «Ho già donato» registra already_donated e ringrazia', async () => {
    const postSpy = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { visible: false, url: 'https://ko-fi.com/example/donate' },
      error: undefined,
      response: new Response('{}', { status: 200 }),
    } as never)
    realSettings('/impostazioni/supporta', false, { donazioni_url: 'https://ko-fi.com/example/donate' })
    await userEvent.click(await screen.findByRole('button', { name: 'Ho già donato' }))
    expect(postSpy).toHaveBeenCalledWith('/api/v1/system/support-prompt', { body: { event: 'already_donated' } })
    expect(screen.getByTestId('support-thanks')).toHaveTextContent('Grazie!')
  })
  it('Bug e feedback: voce subito dopo Guida e prima di Supporta RT, porta a /impostazioni/feedback, nascosta se vuoto', async () => {
    realSettings('/impostazioni/aspetto', false, {
      donazioni_url: 'https://ko-fi.com/example',
      feedback_bug_url: '',
      feedback_feature_url: '',
    })
    await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    expect(screen.queryByTestId('link-bug-feedback')).toBeNull()
    cleanup(); vi.restoreAllMocks()

    const bugUrl = 'https://tally.so/r/OQAMpk?scelta=Segnalare%20un%20Bug'
    const featureUrl = 'https://tally.so/r/OQAMpk?scelta=Feature%20Request'
    realSettings('/impostazioni/aspetto', false, {
      donazioni_url: 'https://ko-fi.com/example',
      feedback_bug_url: bugUrl,
      feedback_feature_url: featureUrl,
    })
    const nav = await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    const guideLink = within(nav).getByRole('link', { name: /^Guida/ })
    const feedbackLink = await within(nav).findByTestId('link-bug-feedback')
    const supportLink = await within(nav).findByTestId('link-sostieni-rt')

    expect(feedbackLink).toHaveAttribute('href', '/impostazioni/feedback')
    expect(feedbackLink).toHaveTextContent('Bug e feedback')
    expect(guideLink.compareDocumentPosition(feedbackLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(feedbackLink.compareDocumentPosition(supportLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await userEvent.click(feedbackLink)
    // La sezione si carica a parte: sotto carico la navigazione arriva dopo il clic.
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/impostazioni/feedback'))
    expect(feedbackLink).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByTestId('feedback-choose-feature')).toHaveAttribute('href', featureUrl)
  })
  it('telefono: elenco, pagina della sezione e freccia indietro', async () => {
    realSettings('/impostazioni', true)
    const nav = await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    expect(screen.queryByRole('radiogroup', { name: 'Tema' })).toBeNull()
    await userEvent.type(within(nav).getByRole('searchbox', { name: 'Cerca impostazioni' }), 'evidenziazioni')
    expect(within(nav).getByRole('link', { name: 'Evidenziazioni' })).toBeVisible()
    await userEvent.click(within(nav).getByRole('link', { name: /^Aspetto/ }))
    expect(await screen.findByRole('radiogroup', { name: 'Tema' })).toBeVisible()
    expect(screen.queryByRole('navigation', { name: 'Sezioni delle impostazioni' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Impostazioni' })).toHaveAttribute('href', '/impostazioni')
    await userEvent.click(screen.getByRole('link', { name: 'Impostazioni' }))
    expect(await screen.findByRole('searchbox', { name: 'Cerca impostazioni' })).toHaveValue('evidenziazioni')
  })
  it.each(Object.entries(SETTINGS_REDIRECTS))('il vecchio URL %s porta alla sezione %s e conserva i parametri', async (old, next) => {
    realSettings(`/impostazioni/${old}?fase=rewrite`)
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/impostazioni/${next}?fase=rewrite`))
    await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
  })
  it('/bot porta a Telegram', async () => {
    realSettings('/bot')
    await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    expect(screen.getByTestId('location')).toHaveTextContent('/impostazioni/telegram')
  })
  it('i vecchi path /impostazioni/calendario e /impostazioni/materie reindirizzano a materie-calendario', async () => {
    realSettings('/impostazioni/calendario')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/impostazioni/materie-calendario'))
    expect(await screen.findByRole('region', { name: 'Materie' })).toBeVisible()
    cleanup(); vi.restoreAllMocks()
    realSettings('/impostazioni/materie')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/impostazioni/materie-calendario'))
    expect(await screen.findByRole('region', { name: 'Materie' })).toBeVisible()
  })
  it('tutte le destinazioni hanno una route', () => {
    const routes = areas.flatMap(a => a.routes).find(r => r.path === 'impostazioni')!.children!
    expect(SETTINGS_SECTIONS.every(s => routes.some(r => r.path === s.path))).toBe(true)
  })
  it('Guida nella barra delle impostazioni chiama apri_guida con pywebview e naviga a /guida nel browser', async () => {
    realSettings('/impostazioni/aspetto')
    const nav = await screen.findByRole('navigation', { name: 'Sezioni delle impostazioni' })
    const apriGuida = vi.fn().mockResolvedValue({ ok: true })
    window.pywebview = { api: { salva_copia_backup: vi.fn(), apri_guida: apriGuida } }
    try {
      await userEvent.click(within(nav).getByRole('link', { name: /^Guida/ }))
      expect(apriGuida).toHaveBeenCalledWith('')
      expect(screen.getByTestId('location')).toHaveTextContent('/impostazioni/aspetto')
    } finally {
      delete window.pywebview
    }
  })
  it('Info e aggiornamenti: gruppo Configurazione senza scollega nell’app desktop, con «Scollega questo dispositivo» fuori dall’app', async () => {
    sessionStorage.clear()
    delete window.pywebview
    realSettings('/impostazioni/info-aggiornamenti')
    const configGroup = await screen.findByRole('region', { name: 'Configurazione' })
    expect(configGroup).toBeVisible()
    expect(within(configGroup).getByRole('button', { name: 'Scollega questo dispositivo' })).toBeVisible()
    expect(screen.queryByText("Esci dall'account")).toBeNull()

    cleanup()
    window.pywebview = { api: { salva_copia_backup: vi.fn() } }
    try {
      realSettings('/impostazioni/info-aggiornamenti')
      const desktopConfigGroup = await screen.findByRole('region', { name: 'Configurazione' })
      expect(desktopConfigGroup).toBeVisible()
      expect(within(desktopConfigGroup).queryByRole('button', { name: 'Scollega questo dispositivo' })).toBeNull()
      expect(within(desktopConfigGroup).queryByText('Scollega questo dispositivo')).toBeNull()
    } finally {
      delete window.pywebview
    }
  })
})

describe('Info e aggiornamenti: lezione di esempio', () => {
  function renderInfo(lessons: object[]) {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => Promise.resolve({
      data: path === '/api/v1/settings' ? testSettings : path === '/api/v1/lessons' ? lessons
        : path === '/api/v1/system/cache' ? { audio: { entries: 0, bytes: 0 }, waveform: { entries: 0, bytes: 0 }, total: { entries: 0, bytes: 0 } } : {},
      response: new Response('{}', { status: 200 }),
    })) as never)
    const post = vi.spyOn(api, 'POST').mockResolvedValue({
      data: { lesson_id: 7, materia: 'ESEMPIO', titolo: 'Introduzione a RT' },
      error: undefined,
      response: new Response('{}', { status: 201 }),
    } as never)
    const settings = areas.flatMap(a => a.routes).filter(r => r.path === 'impostazioni')
    function Location() { return <output data-testid="location">{useLocation().pathname}</output> }
    const router = createMemoryRouter([{ element: <><Location /><Outlet /></>, children: [...settings, { path: '/lezioni/:id', element: <p>Lezione</p> }] }], { initialEntries: ['/impostazioni/info'] })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    return post
  }
  it('crea la lezione e la apre', async () => {
    const post = renderInfo([{ id: 1, titolo: 'Termodinamica' }])
    const button = await screen.findByRole('button', { name: 'Crea la lezione di esempio' })
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(button)
    expect(post).toHaveBeenCalledWith('/api/v1/lessons/sample')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/lezioni/7'))
  })
  it('spento se una lezione si chiama già «Introduzione a RT»', async () => {
    const post = renderInfo([{ id: 3, titolo: 'Introduzione a RT' }])
    const button = await screen.findByRole('button', { name: 'Crea la lezione di esempio' })
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'))
    await userEvent.click(button)
    expect(post).not.toHaveBeenCalled()
  })
})
