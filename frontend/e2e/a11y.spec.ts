import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type Route } from '@playwright/test'

import { test, apiGet, authHeaders, loginViaLink, serverState } from './support'

// Accessibilità di base (RT4-F7): axe con le regole WCAG 2 A/AA su ogni pagina, nei due temi.
// Controlla etichette, nomi dei pulsanti, ruoli, focus visibile e contrasto dei colori.

type Lesson = { id: number; materia: string }

async function lessonId(page: Page, materia: string) {
  const [lesson] = await apiGet<Lesson[]>(page.request, `/lessons?materia=${materia}`)
  return lesson.id
}

async function pages(page: Page): Promise<[string, string][]> {
  const done = await lessonId(page, 'BIOCHIMICA')
  const review = await lessonId(page, 'FARMACOLOGIA')
  return [
    ['dashboard', '/'],
    ['archivio', '/archivio'],
    ['calendario', '/calendario'],
    ['lezione', `/lezioni/${done}`],
    ['pannello Verifica', `/lezioni/${review}?panel=verifica`],
    ['pannello Dettagli', `/lezioni/${done}?panel=dettagli`],
    ['pannello Domande', `/lezioni/${done}?panel=domande`],
    ['pannello Classificatore', `/lezioni/${done}?panel=classificatore`],
    ['pannello Arricchimento', `/lezioni/${done}?panel=arricchimento`],
    ['sessione di ripasso', `/domande?lezioni=${done}`],
    ['domande', '/domande'],
    ['filtri e risposte delle domande', `/domande?lezioni=${done}&mostra=risposte`],
    ['studio di una materia', '/studio/materia/BIOCHIMICA'],
    ['job', '/job'],
    ['bot', '/impostazioni/bot'],
    ['dettaglio di un job (inesistente)', '/job/non-esiste'],
    ['impostazioni', '/impostazioni'],
    ['domande personalizzate', '/impostazioni/domande'],
    ['modelli', '/impostazioni/modelli'],
    ['chiavi', '/impostazioni/chiavi'],
    ['costi', '/impostazioni/costi'],
    ['configurazione guidata', '/impostazioni/configurazione'],
    ['pagina inesistente', '/non-esiste'],
  ]
}

async function expectNoViolations(page: Page, name: string) {
  await expect(page.locator('button[title], a[title]'), `title nativi in "${name}"`).toHaveCount(0)
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n  ')}`,
  )
  expect(results.passes.length, `axe non ha controllato "${name}"`).toBeGreaterThan(3)
  expect(summary, `violazioni di accessibilità in "${name}"`).toEqual([])
}

const blockExternalRequests = (route: Route) =>
  new URL(route.request().url()).origin === serverState().base_url ? route.continue() : route.abort()

test('configurazione guidata: scarica il motore una volta al primo avvio e solo su richiesta dopo', async ({ page }) => {
  await page.route(/^https?:\/\//, blockExternalRequests)
  await loginViaLink(page)
  const headers = authHeaders()
  const settings = await apiGet<{ notices: { dismissed: string[] }; transcription: { effective_engine: string } }>(page.request, '/settings')
  const localId = settings.transcription.effective_engine === 'macparakeet' ? 'macparakeet' : 'transcription'
  const component = `/api/v1/components/${localId}`
  const setDismissed = (dismissed: boolean) => page.request.put('/api/v1/settings/notices', {
    headers, data: { notice: 'setup_wizard', dismissed },
  })
  const commands: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST' && /^\/api\/v1\/components\/[^/]+\/download$/.test(path)) commands.push(path)
  })
  const card = page.getByTestId('wizard-transcription-download')
  try {
    expect((await setDismissed(false)).ok()).toBe(true)
    await page.goto('/impostazioni/configurazione')
    await expect(card).toContainText('Motore di trascrizione RT pronto')
    expect(commands).toEqual([`${component}/download`])
    await page.getByRole('button', { name: 'Configura dopo' }).click()
    await expect(page).toHaveURL(/\/$/)
    expect((await page.request.delete(component, { headers })).ok()).toBe(true)

    await page.goto('/impostazioni/info')
    await page.getByRole('link', { name: 'Configurazione guidata' }).click()
    await expect(card.getByText('Non scaricato')).toBeVisible()
    await expect(card).toContainText(/~[\d.]+ (MB|GB)/)
    expect(commands).toEqual([`${component}/download`])
    await card.getByRole('button', { name: 'Scarica' }).click()
    await expect(card).toContainText('Motore di trascrizione RT pronto')
    expect(commands).toEqual(Array(2).fill(`${component}/download`))
  } finally {
    await page.goto('about:blank')
    expect((await setDismissed(settings.notices.dismissed.includes('setup_wizard'))).ok()).toBe(true)
    expect((await page.request.delete(component, { headers })).ok()).toBe(true)
  }
})

for (const theme of ['light', 'dark'] as const) {
  test(`accessibilità: avvisi di Fonti e Versioni, tema ${theme === 'dark' ? 'scuro' : 'chiaro'}`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('rt-theme', t), theme)
    await loginViaLink(page)
    const done = await lessonId(page, 'BIOCHIMICA')
    await page.route(`**/api/v1/lessons/${done}/{sources,versions}`, (route) => route.fulfill({ status: 503, json: {} }))
    await page.goto(`/lezioni/${done}?panel=dettagli`)
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/)
    await page.getByTestId('versions-details').locator('summary').click()
    await expect(page.getByText('Impossibile caricare le fonti.')).toBeVisible()
    await expect(page.getByText('Impossibile caricare le versioni.')).toBeVisible()
    await expect(page.getByTestId('sources-section').getByRole('button', { name: 'Riprova' })).toHaveCount(2)
    await expectNoViolations(page, 'avvisi di Fonti e Versioni')
  })

  test(`accessibilità: nessuna violazione axe, tema ${theme === 'dark' ? 'scuro' : 'chiaro'}`, async ({ page }) => {
    test.setTimeout(180_000)
    await page.addInitScript((t) => localStorage.setItem('rt-theme', t), theme)
    await page.goto('/login')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expectNoViolations(page, 'accesso')

    await loginViaLink(page)
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/)
    for (const [name, url] of await pages(page)) {
      const wizard = url === '/impostazioni/configurazione'
      if (wizard) await page.route(/^https?:\/\//, blockExternalRequests)
      await page.goto(url)
      await expect(page.locator('main').first()).toBeVisible()
      await expect(page.getByText(/^Carico/)).toHaveCount(0)
      if (wizard) await expect(page.getByTestId('wizard-transcription-download').getByText('Non scaricato')).toBeVisible()
      await expectNoViolations(page, name)
      if (wizard) await page.unroute(/^https?:\/\//, blockExternalRequests)
    }
    // Pagina della lezione (design 4.2): pannello Dettagli, menu Esporta, menu contestuale e Genera.
    const done = await lessonId(page, 'BIOCHIMICA')
    await page.goto(`/lezioni/${done}`)
    await page.getByTestId('lesson-actions').getByRole('button', { name: 'Dettagli' }).click()
    await expect(page.getByTestId('lesson-details')).toBeVisible()
    await expectNoViolations(page, 'pannello Dettagli')
    await page.keyboard.press('Escape')
    await page.getByTestId('lesson-actions').getByRole('button', { name: 'Esporta' }).click()
    await expect(page.getByRole('menu', { name: 'Esporta' })).toBeVisible()
    await expectNoViolations(page, 'menu Esporta')
    await page.keyboard.press('Escape')
    await page.getByTestId('lesson-document').locator('[data-unit-id]').first().click({ button: 'right' })
    await expect(page.getByTestId('document-menu')).toBeVisible()
    await expectNoViolations(page, 'menu contestuale del documento')
    await page.getByRole('menuitem', { name: 'Genera' }).click()
    await expect(page.getByTestId('generate-popover')).toBeVisible()
    await expectNoViolations(page, 'popup Genera')
    await page.keyboard.press('Escape')

    // Studio: lettura e domande.
    await page.goto(`/studio/lezione/${done}`)
    await expect(page.getByTestId('study-text')).toBeVisible()
    await expectNoViolations(page, 'studio, lettura')

    // Documento modificabile in place (atomic-editor), con il cursore nel testo.
    await page.goto(`/lezioni/${await lessonId(page, 'CHIRURGIA')}`)
    await page.getByTestId('lesson-document').locator('.cm-content').click()
    await expectNoViolations(page, 'documento in modifica')
    await page.keyboard.press('Escape')

    // Pagina Lezioni del design 4.2: gruppi per materia con lo sfondo, il tooltip di un'icona,
    // selezione con la barra in basso, impostazioni e popup Nuova lezione.
    await page.goto('/')
    await page.getByRole('button', { name: 'Per materia' }).click()
    await page.mouse.move(0, 0)
    await page.getByRole('button', { name: 'Per materia' }).hover()
    await expect(page.getByRole('tooltip', { name: 'Per materia' })).toBeVisible()
    await expectNoViolations(page, 'lezioni per materia con un tooltip')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Seleziona' }).click()
    await page.getByTestId('lesson-group').first().getByRole('checkbox', { name: /^Seleziona il gruppo/ }).check()
    await expect(page.getByTestId('selection-bar')).toBeVisible()
    await expectNoViolations(page, 'selezione delle lezioni')
    await page.getByRole('button', { name: 'Annulla' }).click()
    await page.getByTestId('lessons-settings-btn').click()
    await expect(page.getByTestId('lessons-settings')).toBeVisible()
    await expectNoViolations(page, "impostazioni dell'elenco")
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Per data' }).click()
    await page.getByRole('button', { name: 'Nuova lezione' }).click()
    await expect(page.getByTestId('drop-zone')).toBeVisible()
    await expectNoViolations(page, 'popup Nuova lezione')
    // Nuova lezione si chiude solo con la X (né Esc né clic fuori).
    await page.getByTestId('new-lesson').getByRole('button', { name: 'Chiudi' }).first().click()

    // Telefono: schede in basso e ricerca aperta.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: 'Mostra la ricerca' }).click()
    await expect(page.getByLabel('Cerca', { exact: true })).toBeVisible()
    await expectNoViolations(page, 'lezioni sul telefono')
    await page.goto('/calendario')
    await page.getByRole('button', { name: 'Anno', exact: true }).click()
    await expect(page.getByTestId('calendar-year-view').locator('[data-week]').first()).toBeVisible()
    await expectNoViolations(page, 'calendario annuale sul telefono')
    await page.setViewportSize({ width: 1280, height: 720 })
  })
}

test('accessibilità: la navigazione da tastiera mostra il focus', async ({ page }) => {
  await loginViaLink(page)
  // Il Tab va premuto a pagina pronta: durante «Carico…» il pulsante col focus viene sostituito
  await expect(page.getByText('Carico…')).toHaveCount(0)
  await page.keyboard.press('Tab')
  const focused = page.locator(':focus')
  await expect(focused).toHaveCount(1)
  const outline = await focused.evaluate((el) => {
    const s = getComputedStyle(el)
    return { outline: s.outlineStyle, width: s.outlineWidth, shadow: s.boxShadow }
  })
  expect(outline.outline !== 'none' || outline.shadow !== 'none', JSON.stringify(outline)).toBeTruthy()
})

for (const theme of ['light', 'dark'] as const) {
  test(`il modello attivo resta visibile da tastiera, tema ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(t => localStorage.setItem('rt-theme', t), theme)
    await page.route(/^https?:\/\//, blockExternalRequests)
    const models = Array.from({ length: 30 }, (_, i) => ({ id: `prova/modello-${i}`, name: `Modello ${i}` }))
    await page.route('**/api/v1/settings', async route => {
      const response = await route.fetch()
      const settings = await response.json()
      settings.connections = [{ name: 'prova', provider: 'openai_compatible', credentials: [], models: [] }]
      settings.phases = settings.phases.map((phase: object) => ({ ...phase, connection: 'prova', model: models[0].id }))
      await route.fulfill({ response, json: settings })
    })
    await page.route('**/api/v1/settings/connections/prova/catalog', route => route.fulfill({ json: models }))
    await loginViaLink(page)
    await page.goto('/impostazioni/configurazione?passo=2')
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/)
    const combo = page.getByRole('combobox', { name: 'Modello principale' })
    await combo.focus()
    await expect(page.getByRole('option')).toHaveCount(models.length)
    await combo.press('ArrowUp')
    const active = page.getByRole('option', { selected: true })
    await expect(active).toHaveCount(1)
    await expect(active).toContainText('Modello 29')
    await expect(active).toBeInViewport({ ratio: 0.99 })
    await expectNoViolations(page, 'elenco dei modelli')
    await combo.press('Escape')
    await expect(combo).toHaveValue(models[0].id)
  })

  test(`servizi della connessione da tastiera a 390 px, tema ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript((t) => localStorage.setItem('rt-theme', t), theme)
    await page.route(/^https?:\/\//, blockExternalRequests)
    await loginViaLink(page)
    await page.goto('/impostazioni/configurazione')
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/)
    const group = page.getByRole('group', { name: 'Servizio' })
    const disclosure = page.getByRole('button', { name: "Aggiungi un'altra connessione" })
    await expect(group.or(disclosure)).toBeVisible()
    if (await disclosure.isVisible()) {
      await disclosure.focus()
      await page.keyboard.press('Enter')
    } else {
      await page.getByRole('list', { name: 'Passi' }).getByRole('button', { name: /Pronto/ }).focus()
    }
    await page.keyboard.press('Tab')
    const recommended = group.getByRole('radio', { name: /OpenRouter/ })
    await expect(recommended).toBeFocused()
    await expect(recommended).toBeChecked()
    const card = (name: RegExp) => group.locator('label').filter({ has: page.getByRole('radio', { name }) }).locator('input + span')
    await expect(card(/OpenRouter/)).toHaveCSS('outline-width', '2px')
    await page.keyboard.press('ArrowRight')
    await expect(group.getByRole('radio', { name: 'Google AI Studio' })).toBeChecked()
    await page.keyboard.press('ArrowRight')
    await expect(group.getByRole('radio', { name: 'DeepSeek' })).toBeChecked()
    await page.keyboard.press('ArrowRight')
    const other = group.getByRole('radio', { name: /Altro/ })
    await expect(other).toBeFocused()
    await page.keyboard.press('Space')
    await expect(other).toBeChecked()
    await expect(group.locator(':checked')).toHaveCount(1)
    await expect(card(/Altro/)).toHaveCSS('outline-width', '2px')
    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Nome connessione')).toBeFocused()
    await expect(page.getByLabel('Base URL')).toBeVisible()
    await page.keyboard.press('Shift+Tab')
    await expect(other).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(page.getByLabel('Base URL')).toHaveCount(0)
    const result = await new AxeBuilder({ page }).include('form[aria-label="Nuova connessione"] fieldset').withTags(['wcag2a', 'wcag2aa']).analyze()
    expect(result.violations).toEqual([])
  })
}
