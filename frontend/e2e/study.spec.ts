import { expect, type Page } from '@playwright/test'

import { test, apiGet, authHeaders, answerAndSee, loginViaLink, serverState } from './support'

// Studio del design 4.2 (schermate 05, 05b e 06): lettura dell'unità, poi le sue domande una
// alla volta, poi l'unità dopo. Si entra dalle righe e dai gruppi di Lezioni e dall'intestazione
// della lezione; "Domande su questa parte" limita lo Studio alle unità scelte.

type Lesson = { id: number; materia: string; data: string }
type Study = { id: number; units: { id: string; title: string; questions: number; start: number | null; last_read_at: string | null; suggested_qtype: string | null }[] }

const RSVP_DEFAULT = { wpm: 300, orp: 'bilanciata', pauseMs: 400, comma: false, step: 5, size: 60, sound: false, pitch: 1, dyslexic: false, irlen: null, noise: null, noiseVolume: 0.25 }

let previousHighlighter: unknown
let previousRsvp: unknown
test.beforeEach(async ({ page }) => {
  const preferences = await apiGet<Record<string, unknown>>(page.request, '/preferences')
  previousHighlighter = preferences['study.highlighter']
  previousRsvp = preferences['study.rsvp']
  expect((await page.request.put('/api/v1/preferences/study.rsvp', { headers: authHeaders(), data: { ...RSVP_DEFAULT, sound: false } })).ok()).toBeTruthy()
  const response = await page.request.put('/api/v1/preferences/study.highlighter', {
    headers: authHeaders(), data: { color: 0, arrows: true },
  })
  expect(response.ok()).toBeTruthy()
})
test.afterEach(async ({ page }) => {
  const rsvp = previousRsvp === undefined
    ? await page.request.delete('/api/v1/preferences/study.rsvp', { headers: authHeaders() })
    : await page.request.put('/api/v1/preferences/study.rsvp', { headers: authHeaders(), data: previousRsvp })
  expect(rsvp.ok()).toBeTruthy()
  const response = previousHighlighter === undefined
    ? await page.request.delete('/api/v1/preferences/study.highlighter', { headers: authHeaders() })
    : await page.request.put('/api/v1/preferences/study.highlighter', { headers: authHeaders(), data: previousHighlighter })
  expect(response.ok()).toBeTruthy()
})

async function lesson(page: Page, materia: string) {
  const [l] = await apiGet<Lesson[]>(page.request, `/lessons?materia=${materia}`)
  return l
}

test('Scorciatoie nel documento: Studio sull’unità e ripasso senza domande, senza ripetere l’ingresso', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO_NAV')
  const data = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const unit = data.units[1]
  expect(unit.questions).toBe(0)
  await page.goto(`/lezioni/${l.id}`)
  const study = page.getByRole('link', { name: `Studia l'unità ${unit.id}`, exact: true })
  const shortcuts = study.locator('..')
  await expect(shortcuts).toHaveCSS('opacity', '0')
  const before = await shortcuts.boundingBox()
  await shortcuts.hover()
  await expect(shortcuts).toHaveCSS('opacity', '1')
  expect(await shortcuts.boundingBox()).toEqual(before)
  const editor = page.getByRole('textbox', { name: 'Documento della lezione', exact: true })
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText('\n\nTesto salvato prima dello Studio.')
  await study.click()
  await expect(page.getByTestId('study-text')).toHaveAttribute('data-unit-id', unit.id)
  expect((await apiGet<{ markdown: string }>(page.request, `/lessons/${l.id}/document`)).markdown).toContain('Testo salvato prima dello Studio.')
  await expect(page).toHaveURL(new RegExp(`/studio/lezione/${l.id}$`))
  await page.getByRole('link', { name: 'Esci', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/lezioni/${l.id}#unit-${unit.id}$`))
  await page.getByRole('link', { name: `Ripassa l'unità ${unit.id}`, exact: true }).click()
  await expect(page.getByTestId('recall-session-page')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toContainText(unit.title)
  await expect(page).toHaveURL(new RegExp(`/studio/lezione/${l.id}$`))
  await page.getByRole('button', { name: 'Torna allo studio' }).first().click()
  await expect(page.getByTestId('study-text')).toHaveAttribute('data-unit-id', unit.id)
  await page.reload()
  await expect(page.getByTestId('study-text')).toBeVisible()
})

test.describe('Scorciatoie su telefono', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('visibili senza passaggio del mouse e nascoste in stampa', async ({ page }) => {
    await loginViaLink(page)
    const l = await lesson(page, 'STUDIO_NAV')
    await page.goto(`/lezioni/${l.id}`)
    const shortcuts = page.getByRole('link', { name: "Studia l'unità 1.2", exact: true, includeHidden: true }).locator('..')
    await expect(shortcuts).toHaveCSS('opacity', '1')
    await page.emulateMedia({ media: 'print' })
    await expect(shortcuts).toHaveCSS('display', 'none')
  })
})

/** Risponde alla domanda mostrata: la prima alternativa del quiz, o un testo per le aperte.
 *  Dalla 4.2.2b3 le domande dello Studio sono la sessione di ripasso vera e propria. */
async function answer(page: Page) {
  const question = page.getByTestId('recall-question')
  await expect(question).toBeVisible()
  if ((await question.getAttribute('data-type')) === 'quiz') {
    // Il clic sull'alternativa è già la risposta, e il microfono c'è solo nelle aperte.
    await expect(page.getByRole('button', { name: 'Rispondi a voce' })).toHaveCount(0)
    await question.getByRole('button', { name: /^A\./ }).click()
  } else {
    await question.getByLabel('Risposta scritta').fill('Risposta di prova scritta nello Studio.')
    await question.getByRole('button', { name: 'Rispondi', exact: true }).click()
  }
  await expect(page.getByTestId('recall-result-card')).toBeVisible({ timeout: 45_000 })
  // L'ordine delle domande è mescolato: una mirata può lasciare aperto l'approfondimento, e «Prossima»
  // arriva solo dopo averlo chiuso.
  const followup = page.getByTestId('recall-followup-skip')
  if (await followup.isVisible()) await followup.click()
}

test('Studio di una lezione dalla pagina della lezione: lettura, domande generate per la parte, ripasso dell’unità', async ({ page }) => {
  test.setTimeout(150_000)
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  expect(study.units.length).toBeGreaterThan(0)
  const first = study.units[0]

  // Dalla riga si apre la lezione, Studio è nell'intestazione.
  await page.goto('/')
  await page.locator(`[data-testid=lesson-row][data-lesson-id="${l.id}"]`).locator(`a[href="/lezioni/${l.id}"]`).click()
  await page.getByTestId('lesson-actions').getByRole('link', { name: 'Studio' }).click()
  await expect(page).toHaveURL(new RegExp(`/studio/lezione/${l.id}$`))

  // Lettura (schermata 05): trattini, dove sei, testo dell'unità, audio dei suoi timecode.
  if (study.units.length > 1) await expect(page.getByTestId('unit-index-toggle')).toContainText(`Unità 1 di ${study.units.length}`)
  await expect(page.getByRole('heading', { level: 1 })).not.toContainText('unità 1 di')
  await expect(page.getByTestId('study-dots').locator('> *')).toHaveCount(study.units.length)
  await expect(page.getByTestId('study-text')).toHaveText(/\S.{40,}/)
  await expect(page.getByRole('button', { name: 'Audio della lezione per questa unità' })).not.toBeVisible()
  await page.getByTestId('study-audio-player-btn').click()
  await expect(page.getByTestId('audio-player')).toBeVisible()
  const audioEl = page.getByTestId('audio-player').locator('audio')
  await expect
    .poll(() => audioEl.evaluate((a: HTMLAudioElement) => a.currentTime))
    .toBeGreaterThanOrEqual(first.start ?? 0)
  // Senza domande sull'unità si generano sul posto (4.2.2b3).
  if (first.questions === 0) {
    await expect(page.getByTestId('study-unit-questions-btn')).toBeVisible()
  }

  // Dalla 4.3.7 le domande di un'unità con segnalazioni aperte aspettano la Verifica: si decidono
  // quelle della prima unità (rifiutate, così il testo non cambia) prima del ripasso.
  type Issues = { items: { issue: { id: string; unit_id?: string }; decision: unknown; needs_reconfirmation: boolean }[] }
  const issues = await apiGet<Issues>(page.request, `/lessons/${l.id}/issues?status=all`)
  for (const item of issues.items.filter((i) => i.issue.unit_id === first.id && (!i.decision || i.needs_reconfirmation))) {
    const decided = await page.request.post(`/api/v1/lessons/${l.id}/issues/${encodeURIComponent(item.issue.id)}/decision`, {
      headers: authHeaders(), data: { decision: 'rejected' },
    })
    expect(decided.ok(), await decided.text()).toBeTruthy()
  }

  // "Domande su questa parte": lo Studio della prima unità, con le domande da generare.
  await page.goto(`/studio/lezione/${l.id}?parte=${first.id}`)
  await expect(page.getByTestId('study-no-questions')).toContainText(first.id)
  const generated = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/lessons/${l.id}/recall/generate`))
  await page.getByRole('button', { name: 'Genera le domande' }).click()
  expect((await generated).postDataJSON()).toMatchObject({ unit_ids: [first.id] })
  // Generate le domande, la parte parte subito dal ripasso dell'unità.
  await expect(page.getByTestId('recall-session-page')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('heading', { level: 1 })).toContainText(first.title)
  expect((await apiGet<Study>(page.request, `/lessons/${l.id}/study`)).units[0].questions).toBeGreaterThan(0)

  // Lo Studio della lezione intera: lettura e poi "Domande su questa unità" nella barra in alto (4.3.8b4).
  await page.goto(`/studio/lezione/${l.id}`)
  const quiz = page.getByTestId('study-unit-questions-btn')
  await expect(quiz).toBeVisible()
  await quiz.click()
  // Le domande dell'unità: senza vaste, ritorno al testo dalla freccia in alto.
  await expect(page.getByTestId('recall-session-page')).toBeVisible()
  await expect(page.getByTestId('recall-question')).not.toHaveAttribute('data-type', 'vasta')
  await page.getByRole('button', { name: 'Torna allo studio' }).first().click()
  await expect(page.getByTestId('study-text')).toBeVisible()
  await page.getByTestId('study-unit-questions-btn').click()
  // Il caricamento attende anche le riletture del pool: sul server e2e possono superare 10 s.
  await expect(page.getByTestId('recall-question')).toBeVisible({ timeout: 45_000 })
  // Due risposte, poi "Termina" riporta al testo dell'unità con le domande rimaste.
  const total = (await apiGet<Study>(page.request, `/lessons/${l.id}/study`)).units[0].questions
  const answers = Math.min(2, total)
  const answered: string[] = []
  for (let i = 0; i < answers; i++) {
    const current = (await page.getByTestId('recall-question').getAttribute('data-question-id'))!
    answered.push(current)
    await answer(page)
    if (i + 1 < answers) {
      await page.getByRole('button', { name: 'Prossima' }).click()
      await expect(page.getByTestId('recall-question')).not.toHaveAttribute('data-question-id', current)
    }
  }
  // Le risposte sono registrate e "Termina" riporta al testo dell'unità.
  const history = await apiGet<{ answers: { question_id: string }[] }>(page.request, `/lessons/${l.id}/recall/history`)
  for (const id of answered) expect(history.answers.map((a) => a.question_id)).toContain(id)
  await page.getByRole('button', { name: 'Termina' }).click()
  await expect(page.getByTestId('study-text')).toBeVisible()
  await expect(page.getByTestId('study-unit-questions-btn')).toBeVisible()
})

test('Lavagna: il bottone c’è anche nelle unità senza media e la apre vuota', async ({ page }) => {
  await loginViaLink(page)
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=STUDIO')
  await page.goto(`/studio/lezione/${lesson.id}`)
  await expect(page.getByTestId('study-text')).toBeVisible()
  await page.getByTestId('study-split-toggle').click()
  const board = page.getByTestId('study-board')
  await expect(board).toBeVisible()
  await expect(board.getByRole('img')).toHaveCount(0)
  if (process.env.RT_SHOT) await page.screenshot({ path: `${process.env.RT_SHOT}/lavagna.png` })
  await page.keyboard.press('Escape')
  await expect(board).toHaveCount(0)
})

test('Studio dall\'intestazione della lezione; telefono', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'BIOCHIMICA')

  // Intestazione della lezione: Studio (Recall accanto porta subito alle domande).
  await page.goto(`/lezioni/${l.id}`)
  await page.getByTestId('lesson-actions').getByRole('link', { name: 'Studio' }).click()
  await expect(page).toHaveURL(new RegExp(`/studio/lezione/${l.id}$`))

  // Telefono: colonna a tutta larghezza e pulsante in alto sempre a portata.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('study-text')).toBeVisible()
  const btn = page.getByTestId('study-unit-questions-btn')
  await expect(btn).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('A2: altezza intestazione su Lezioni, Studio e Ripasso (desktop e 390px) e centratura StatusDot', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')

  for (const viewport of [{ width: 1280, height: 800, expected: 52 }, { width: 390, height: 844, expected: 64 }]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })

    // 1. Pagina Lezioni (/)
    await page.goto('/')
    const lessonsHeader = page.locator('header').first()
    await expect(lessonsHeader).toBeVisible()
    const lBox = (await lessonsHeader.boundingBox())!
    expect(Math.abs(lBox.height - viewport.expected)).toBeLessThanOrEqual(2)

    // Misura centro del pallino contro centro della prima riga del titolo
    const row = page.locator(`[data-testid=lesson-row][data-lesson-id="${l.id}"]`)
    await expect(row).toBeVisible()
    const dot = row.getByTestId('lesson-status')
    await expect(dot).toBeVisible()
    const dotBox = (await dot.boundingBox())!
    const dotCenterY = dotBox.y + dotBox.height / 2

    const titleCenterY = await row.locator('span.text-body').first().evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el.firstChild || el)
      const rects = range.getClientRects()
      const firstRect = rects.length > 0 ? rects[0] : el.getBoundingClientRect()
      return firstRect.y + firstRect.height / 2
    })
    expect(Math.abs(dotCenterY - titleCenterY)).toBeLessThanOrEqual(2)

    // 2. Pagina Studio (/studio/lezione/:id)
    await page.goto(`/studio/lezione/${l.id}`)
    await expect(page.getByTestId('study-text')).toBeVisible()
    const studyHeader = page.locator('header').first()
    await expect(studyHeader).toBeVisible()
    // Il caricamento sostituisce l'intestazione: misura il nodo attuale, senza usare un box staccato.
    await expect.poll(async () => {
      const box = await studyHeader.boundingBox()
      return box ? Math.abs(box.height - viewport.expected) : Number.POSITIVE_INFINITY
    }).toBeLessThanOrEqual(2)

    // 3. Pagina Domande
    await page.goto(`/domande?lezioni=${l.id}`)
    const recallHeader = page.locator('header').first()
    await expect(recallHeader).toBeVisible()
    const rBox = (await recallHeader.boundingBox())!
    expect(Math.abs(rBox.height - viewport.expected)).toBeLessThanOrEqual(2)

    // Esci nel ripasso è sola freccia indietro con label "Esci"
    const backBtn = recallHeader.getByRole('link', { name: 'Esci' })
    await expect(backBtn).toBeVisible()
  }
})

test('Evidenziatore dello Studio: si salva su RT, torna alla riapertura, la gomma lo toglie', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  await page.goto(`/studio/lezione/${l.id}`)
  const text = page.getByTestId('study-text')
  await expect(text).toHaveText(/\S.{40,}/)
  const openTools = async () => {
    const tools = page.getByTestId('highlight-tools')
    if (await tools.isVisible().catch(() => false)) return
    const toggle = page.getByTestId('study-tools-toggle')
    await toggle.waitFor({ state: 'visible' })
    await toggle.click()
    await expect(tools).toBeVisible()
  }
  await openTools()
  await page.getByTestId('highlight-pen').click()
  // Selezione delle prime parole del primo paragrafo, come col mouse.
  const selected = await text.evaluate((root) => {
    const node = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent ?? '').trim().length > 12 ? 1 : 3 }).nextNode()!
    const range = document.createRange()
    const start = node.textContent!.search(/\S/)
    range.setStart(node, start)
    range.setEnd(node, start + 10)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
    const chosen = range.toString()
    root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    return chosen
  })
  await expect(text.locator('.rt-hl')).toHaveText(selected)
  await expect(text.locator('.rt-hl-0')).toHaveCount(1)
  await expect.poll(async () => (await apiGet<unknown[]>(page.request, `/lessons/${l.id}/highlights?unit=${(await apiGet<Study>(page.request, `/lessons/${l.id}/study`)).units[0].id}`)).length).toBe(1)

  await page.reload()
  await expect(text.locator('.rt-hl')).toHaveText(selected)
  await openTools()
  await page.getByTestId('highlight-eraser').click()
  await text.locator('.rt-hl').first().click()
  await expect(text.locator('.rt-hl')).toHaveCount(0)
  await page.reload()
  await expect(text).toHaveText(/\S.{40,}/)
  await expect(text.locator('.rt-hl')).toHaveCount(0)
})

test('Lettura veloce dallo Studio: parola con la lettera di fuoco, pausa con il testo intorno, Esc torna', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  await page.goto(`/studio/lezione/${l.id}`)
  await expect(page.getByTestId('study-text')).toHaveText(/\S.{40,}/)
  await page.getByRole('button', { name: 'Lettura veloce · L' }).click()
  const reader = page.getByTestId('speed-reader')
  await expect(reader).toBeVisible()
  const word = page.getByTestId('speed-reader-word')
  const first = await word.textContent()
  expect(first?.trim().length).toBeGreaterThan(0)
  await page.keyboard.press('Space')
  await expect(word).not.toHaveText(first!)
  // Mentre leggi il muro resta acceso, attenuato (Mentre leggi 35%).
  await expect(page.getByTestId('speed-reader-after')).toHaveAttribute('data-live', 'true')
  await expect(page.getByTestId('speed-reader-after')).toHaveCSS('opacity', '0.35')
  await page.keyboard.press('Space')
  await expect(page.getByTestId('speed-reader-count')).toContainText('parole')
  await page.keyboard.press('Escape')
  await expect(reader).toHaveCount(0)
  await expect(page.getByTestId('study-text')).toBeVisible()
})

test('Swipe touch fra le unità dello Studio sul telefono (4.2.2b4 F1)', async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  })
  const page = await context.newPage()
  await loginViaLink(page)
  // Lo swipe segue la preferenza delle frecce: qui si accende, così il test non dipende
  // da come l'hanno lasciata gli altri (le preferenze stanno su RT, non nel browser).
  await page.request.put('/api/v1/preferences/study.highlighter', {
    headers: authHeaders(), data: { color: 0, arrows: true },
  })
  const l = await lesson(page, 'BIOCHIMICA')

  await page.route(`**/api/v1/lessons/${l.id}/study`, async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    if (json.units && json.units.length === 1) {
      json.units.push({
        ...json.units[0],
        id: 'mock-unit-2',
        title: 'Seconda Unità Mock',
        html: '<p>Testo della seconda unità.</p>',
      })
    }
    await route.fulfill({ response, json })
  })

  await page.goto(`/studio/lezione/${l.id}`)
  await expect(page.getByTestId('study-text')).toBeVisible()

  const unitHeading = page.getByRole('heading', { level: 2 })
  await expect(unitHeading).toBeVisible()
  const initialTitle = (await unitHeading.textContent()) ?? ''

  const cdp = await page.context().newCDPSession(page)
  // touchEnd vuole l'elenco dei punti vuoto: il pointerup arriva con le coordinate dell'ultimo touchMove.
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })

  // Swipe da destra a sinistra (next unit): da (300, 300) a (100, 305)
  await touch('touchStart', 300, 300)
  await page.waitForTimeout(50)
  await touch('touchMove', 200, 302)
  await page.waitForTimeout(50)
  await touch('touchMove', 100, 305)
  await touch('touchEnd', 100, 305)

  await expect(page.getByRole('heading', { level: 2 })).toContainText('Seconda Unità Mock')

  // Swipe da sinistra a destra (prev unit): da (100, 300) a (300, 305)
  await touch('touchStart', 100, 300)
  await page.waitForTimeout(50)
  await touch('touchMove', 200, 302)
  await page.waitForTimeout(50)
  await touch('touchMove', 300, 305)
  await touch('touchEnd', 300, 305)

  await expect(page.getByRole('heading', { level: 2 })).toHaveText(initialTitle)
  await context.close()
})

test('Stato di studio persistente, pulsante e S, barrette cliccabili e prima unità non appresa', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  expect(study.units).toHaveLength(2)
  const setStatus = async (uid: string, status: string) => {
    const response = await page.request.put(`/api/v1/lessons/${l.id}/study/units/${uid}`, { headers: authHeaders(), data: { status } })
    expect(response.ok()).toBeTruthy()
  }
  for (const unit of study.units) await setStatus(unit.id, 'da-imparare')
  try {
    await page.goto(`/studio/lezione/${l.id}`)
    await expect.poll(async () => (await apiGet<Study>(page.request, `/lessons/${l.id}/study`)).units[0].last_read_at).not.toBe(study.units[0].last_read_at)
    const button = page.getByTestId('study-status')
    await expect(button).toHaveAttribute('aria-label', "Stato: da imparare")
    await button.click()
    await expect(button).toHaveAttribute('aria-label', "Stato: in apprendimento")
    await expect(button).not.toHaveAttribute('aria-disabled', 'true')
    const firstBar = page.getByTestId('study-dots').locator('button').first()
    await expect(firstBar.locator('span')).toHaveClass(/bg-study-learning/)
    await page.keyboard.press('s')
    await expect(button).toHaveAttribute('aria-label', "Stato: appresa")
    await expect(button).not.toHaveAttribute('aria-disabled', 'true')
    await expect(firstBar.locator('span')).toHaveClass(/bg-study-learned/)
    await button.click()
    await expect(button).toHaveAttribute('aria-label', 'Stato: ignorata')
    await expect(firstBar.locator('span')).toHaveClass(/bg-study-ignored/)
    await expect(button).not.toHaveAttribute('aria-disabled', 'true')
    await page.reload()
    await expect(page.getByRole('heading', { level: 2 })).toContainText('1.2')
    await firstBar.click()
    await expect(page.getByRole('heading', { level: 2 })).toContainText('1.1')
    await expect(button).toHaveAttribute('aria-label', 'Stato: ignorata')
    await page.getByTestId('unit-index-toggle').click()
    await expect(page.getByTestId('unit-index-menu').getByRole('menuitem').first()).toContainText('qui')
    await page.keyboard.press('Escape')
    await setStatus(study.units[1].id, 'appreso')
    await page.reload()
    await expect(page.getByRole('heading', { level: 2 })).toContainText('1.1')
  } finally {
    for (const unit of study.units) await setStatus(unit.id, 'da-imparare')
  }
})


test('Zen desktop e iPhone: navigazione nascosta, indice, Irlen su tutta la finestra, libro ed Esc', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    await page.goto(`/studio/lezione/${l.id}`)
    await expect(page.getByTestId('study-title-button')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
    const navigation = page.getByRole('navigation', { name: 'Navigazione', includeHidden: true })
    await expect(navigation).toBeVisible()
    const header = page.locator('header').first()
    const normal = await header.evaluate(el => getComputedStyle(el).backgroundColor)
    await page.getByRole('button', { name: 'Lettura veloce · L', exact: true }).click()
    await expect(navigation).toBeHidden()
    await expect(page.getByRole('button', { name: 'Torna allo Studio · L', exact: true })).toBeVisible()
    await expect(page.getByTestId('highlight-tools')).toHaveCount(0)
    await expect(page.getByTestId('study-dots')).toBeHidden()
    await expect(page.getByRole('button', { name: /Giorno|Notte/ })).toHaveCount(0)
    await expect(page.getByTestId('study-quiz').or(page.getByTestId('study-generate'))).toBeHidden()
    await page.getByTestId('unit-index-toggle').click()
    await page.getByRole('menuitem').last().click()
    await expect(page.getByTestId('speed-reader-word')).toHaveText(/\S/)
    await expect(header).toContainText('1.2')
    await expect(navigation).toBeHidden()
    await expect(page.getByRole('button', { name: 'Contesto', exact: true })).toHaveCount(0)
    await expect(page.getByTestId('speed-reader-context')).toHaveCount(0)
    await page.getByRole('button', { name: 'Impostazioni della lettura veloce' }).click()
    await page.getByTestId('rsvp-irlen-pesca').click()
    await expect(header).toHaveCSS('background-color', 'rgb(246, 220, 200)')
    await expect(page.getByTestId('speed-reader')).toHaveCSS('background-color', 'rgb(246, 220, 200)')
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f6dcc8')
    await page.getByTestId('rsvp-irlen-menta').click()
    await expect(header).toHaveCSS('background-color', 'rgb(213, 238, 226)')
    await page.getByRole('button', { name: 'Chiudi le impostazioni', exact: true }).click()
    const book = page.getByRole('button', { name: 'Torna allo Studio · L', exact: true })
    // Il libro è raggiungibile anche dalla tastiera: Spazio deve premere il pulsante.
    if (viewport.width > 767) { await book.focus(); await page.keyboard.press('Space') }
    else await book.click()
    await expect(navigation).toBeVisible()
    await expect(header).toHaveCSS('background-color', normal)
    await expect.poll(async () => ((await apiGet<Record<string, { irlen?: string }>>(page.request, '/preferences'))['study.rsvp'])?.irlen).toBe('menta')
    await expect(page.getByTestId('study-text')).toBeVisible()
    await expect(page.getByRole('heading', { level: 2 })).toContainText('1.2')
    await page.getByRole('button', { name: 'Lettura veloce · L', exact: true }).click()
    await expect(navigation).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('speed-reader')).toHaveCount(0)
    await expect(navigation).toBeVisible()
    // Il giro successivo parte dai valori iniziali, senza perdere la preferenza precedente del server.
    await page.request.put('/api/v1/preferences/study.rsvp', { headers: authHeaders(), data: { ...RSVP_DEFAULT, sound: false } })
  }
})

test('Esci porta all’unità aperta senza segnarla, anche su iPhone', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const unit = study.units[1]
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto(`/studio/lezione/${l.id}`)
    await page.getByTestId('study-dots').locator('button').nth(1).click()
    await expect(page.getByRole('link', { name: 'Apri la lezione', exact: true })).toHaveCount(0)
    const link = page.getByRole('link', { name: 'Esci', exact: true })
    await expect(link).toHaveAttribute('href', `/lezioni/${l.id}#unit-${unit.id}`)
    await page.getByTestId('study-title-button').click()
    await expect(page.getByRole('link', { name: 'Apri la lezione ›' })).toHaveAttribute('href', `/lezioni/${l.id}#unit-${unit.id}`)
    await page.keyboard.press('Escape')
    await link.click()
    await expect(page).toHaveURL(new RegExp(`/lezioni/${l.id}#unit-${unit.id.replace('.', '\\.')}$`))
    const target = page.getByTestId('lesson-document').locator(`[data-unit-id="${unit.id}"]`)
    await expect(target).toBeInViewport()
    await expect(target).not.toHaveClass(/rt-claim-unit/)
  }
})

test('impostazioni zen laterali: X, Esc e icona chiudono salvando subito; su iPhone resta il foglio', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  await page.goto(`/studio/lezione/${l.id}`)
  await page.getByRole('button', { name: 'Lettura veloce · L', exact: true }).click()
  const toggle = page.getByRole('button', { name: 'Impostazioni della lettura veloce', exact: true })
  const panel = page.getByTestId('speed-reader-settings')
  for (const close of ['X', 'Esc', 'icona']) {
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(panel).toHaveCSS('width', '340px')
    await expect(panel.getByRole('button', { name: 'Fatto' })).toHaveCount(0)
    for (const name of ['Parola', 'Ritmo', 'Suono e sfondo']) await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible()
    await page.getByTestId('speed-reader-word').click()
    await expect(panel).toBeVisible()
    const request = page.waitForRequest(r => r.method() === 'PUT' && r.url().endsWith('/preferences/study.rsvp'))
    await panel.getByLabel('Dimensione').press('ArrowRight')
    if (close === 'X') await panel.getByRole('button', { name: 'Chiudi le impostazioni' }).click()
    else if (close === 'Esc') await page.keyboard.press('Escape')
    else await toggle.click()
    await request
    await expect(panel).toHaveCount(0)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('speed-reader')).toBeVisible()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await toggle.click()
  // Il foglio sale con un'animazione: si guarda dove si ferma.
  await expect.poll(async () => { const box = await panel.boundingBox(); return Math.round(box!.y + box!.height) }).toBe(844)
  await page.mouse.click(12, 100)
  await expect(panel).toHaveCount(0)
})

test('la formula dell’unità è resa anche nella lettura veloce e nelle righe della pausa', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  await page.goto(`/studio/lezione/${l.id}`)
  await page.getByTestId('study-dots').locator('button').first().click()
  await expect(page.getByTestId('study-text').locator('math').first()).toBeVisible()
  await page.getByRole('button', { name: 'Lettura veloce · L', exact: true }).click()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowLeft')
  // La formula è il secondo elemento: Play la mostra prima della pausa di fine frase.
  await page.getByRole('button', { name: 'Avvia', exact: true }).click()
  await expect(page.getByTestId('speed-reader-word').locator('math')).toBeVisible()
  await page.getByRole('button', { name: 'Pausa', exact: true }).click()
  await expect(page.getByTestId('speed-reader-word')).toHaveAttribute('data-math', 'true')
  await expect(page.getByTestId('speed-reader-word').locator('.orp')).toHaveCount(0)
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('speed-reader-before').locator('math').first()).toBeVisible()
  await page.getByRole('button', { name: 'Impostazioni della lettura veloce' }).click()
  await page.getByTestId('rsvp-formula').getByRole('button').click()
  await page.getByRole('menuitemradio', { name: 'Personalizzata' }).or(page.getByRole('menuitem', { name: 'Personalizzata' })).click()
  const slider = page.getByRole('slider', { name: 'Formule complesse' })
  await expect(slider).toHaveAttribute('min', '500')
  await expect(slider).toHaveAttribute('max', '5000')
  await expect(slider).toHaveAttribute('step', '250')
})

test('una parola evidenziata nello Studio ha la stessa fascia in zen e nelle righe della pausa', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const unitId = study.units[0].id
  const previous = await apiGet<{ id: number }[]>(page.request, `/lessons/${l.id}/highlights?unit=${unitId}`)
  try {
    await page.goto(`/studio/lezione/${l.id}`)
    const text = page.getByTestId('study-text')
    await expect(text).toHaveText(/\S.{40,}/)
    const toggle = page.getByTestId('study-tools-toggle')
    if (await toggle.isVisible().catch(() => false)) {
      await toggle.click()
      await expect(page.getByTestId('highlight-tools')).toBeVisible()
    }
    await page.getByTestId('highlight-pen').click()
    await text.evaluate(root => {
      const node = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent ?? '').trim().length > 12 ? 1 : 3 }).nextNode()!
      const range = document.createRange()
      const start = node.textContent!.search(/\S/)
      range.setStart(node, start); range.setEnd(node, start + 10)
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range)
      root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await expect(text.locator('.rt-hl').first()).toBeVisible()
    await page.getByRole('button', { name: 'Lettura veloce · L', exact: true }).click()
    const word = page.getByTestId('speed-reader-word')
    await expect(word).toHaveAttribute('data-hl', /^[0-4]$/)
    const bg = await word.locator('.orp').evaluate(el => getComputedStyle(el).backgroundColor)
    expect(bg).not.toBe('rgba(0, 0, 0, 0)')
    await expect(word.locator('.pre > span')).toHaveCSS('background-color', bg)
    await expect(word.locator('.post > span')).toHaveCSS('background-color', bg)
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('speed-reader-before').locator('.rt-rsvp-hl').first()).toHaveCSS('background-color', bg)
    await page.getByRole('button', { name: 'Impostazioni della lettura veloce' }).click()
    await page.getByRole('switch', { name: 'Mostra le evidenziazioni' }).click()
    await expect(word).not.toHaveAttribute('data-hl')
  } finally {
    const rows = await apiGet<{ id: number }[]>(page.request, `/lessons/${l.id}/highlights?unit=${unitId}`)
    for (const row of rows.filter(row => !previous.some(old => old.id === row.id))) {
      await page.request.delete(`/api/v1/lessons/${l.id}/highlights/${row.id}`, { headers: authHeaders() })
    }
  }
})

test('tre pulsanti tondi uguali: Genera da schermo domande e apre le domande dell’unità', async ({ page }) => {
  test.setTimeout(150_000)
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const unit = study.units[0]
  expect(unit.questions).toBe(0)
  await page.goto(`/studio/lezione/${l.id}`)
  await page.getByTestId('study-dots').locator('button').first().click()
  await page.getByRole('button', { name: 'Lettura veloce · L', exact: true }).click()
  const controls = page.getByTestId('speed-reader-controls')
  // Tre pulsanti tondi grandi più i due piccoli delle unità (Unità precedente/successiva).
  await expect(controls.getByRole('button')).toHaveCount(5)
  const main = controls.locator('button:not([aria-label^="Unità"])')
  await expect(main).toHaveCount(3)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const size = width === 390 ? 48 : 56
    for (const button of await main.all()) {
      await expect(button).toHaveCSS('width', `${size}px`)
      await expect(button).toHaveCSS('height', `${size}px`)
      expect(await button.evaluate(el => parseFloat(getComputedStyle(el).borderRadius))).toBeGreaterThanOrEqual(size / 2)
    }
  }
  await page.setViewportSize({ width: 1280, height: 844 })
  await page.getByTestId('rsvp-unit-questions-btn').click()
  await expect(page.getByTestId('speed-reader')).toBeHidden()
  await expect(page.getByTestId('recall-empty-generation')).toBeVisible()
  const request = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith(`/lessons/${l.id}/recall/generate`))
  await page.getByTestId('recall-empty-generation').getByRole('button', { name: 'Genera', exact: true }).click()
  expect((await request).postDataJSON()).toMatchObject({ unit_ids: [unit.id] })
  await expect(page.getByTestId('recall-question')).toBeVisible({ timeout: 90_000 })
  await expect(page.getByRole('heading', { level: 1 })).toContainText(unit.title)
  await expect(page.getByTestId('recall-question')).toHaveAttribute('data-type', 'quiz')
  await expect(page.getByRole('navigation', { name: 'Navigazione' })).toBeVisible()
})


test('ai limiti le frecce lasciano l’unità aperta e mostrano la fascia', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  await page.goto(`/studio/lezione/${l.id}`)
  await page.getByTestId('study-dots').locator('button').first().click()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByTestId('study-edge-left')).toBeVisible()
  await expect(page.getByRole('heading', { level: 2 })).toContainText(study.units[0].title)
  await page.getByTestId('study-dots').locator('button').last().click()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('study-edge-right')).toBeVisible()
  await expect(page.getByRole('heading', { level: 2 })).toContainText(study.units.at(-1)!.title)
  await expect(page.getByTestId('study-done')).toHaveCount(0)
  await expect(page.locator('[aria-live="polite"]', { hasText: 'Ultima unità' })).toHaveText('Ultima unità')
})

test('swipe ai limiti a 390 px: fascia e unità invariata', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  try {
    await loginViaLink(page)
    const l = await lesson(page, 'STUDIO')
    await page.goto(`/studio/lezione/${l.id}`)
    const cdp = await context.newCDPSession(page)
    for (const side of ['left', 'right']) {
      const buttons = page.getByTestId('study-dots').locator('button')
      await (side === 'left' ? buttons.first() : buttons.last()).click()
      await expect(page.getByRole('heading', { level: 2 })).toContainText(side === 'left' ? '1.1' : '1.2')
      const title = await page.getByRole('heading', { level: 2 }).textContent()
      const start = side === 'left' ? 100 : 300
      const end = side === 'left' ? 300 : 100
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start, y: 400 }] })
      await page.waitForTimeout(50) // Distanzia i campioni del gesto, come uno swipe reale.
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (start + end) / 2, y: 402 }] })
      await page.waitForTimeout(50)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: end, y: 405 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(page.getByTestId(`study-edge-${side}`)).toBeVisible()
      await expect(page.getByRole('heading', { level: 2 })).toHaveText(title!)
      await expect(page.getByTestId('study-done')).toHaveCount(0)
      await expect(page.getByTestId(`study-edge-${side}`)).toHaveCount(0)
    }
  } finally { await context.close() }
})

test('finite le domande dell’ultima unità: Genera consigliato riprende la sessione', async ({ page }) => {
  test.setTimeout(150_000)
  await loginViaLink(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const l = await lesson(page, 'STUDIO')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const unit = study.units.at(-1)!
  const selection = await apiGet<{ custom: boolean; units: { unit_id: string; selected: boolean }[] }>(page.request, `/lessons/${l.id}/recall/units`)
  // Il rifornimento automatico della lezione resta sulle altre unità: questa deve esaurirsi davvero.
  expect((await page.request.put(`/api/v1/lessons/${l.id}/recall/units`, {
    headers: authHeaders(), data: { unit_ids: study.units.filter(u => u.id !== unit.id).map(u => u.id) },
  })).ok()).toBeTruthy()
  try {
    const history = await apiGet<{ questions: { id: string; unit_ids: string[] }[] }>(page.request, `/lessons/${l.id}/recall/history`)
    for (const question of history.questions.filter(q => q.unit_ids.includes(unit.id))) {
      await answerAndSee(page.request, l.id, question.id)
    }
    const accepted = await page.request.post(`/api/v1/lessons/${l.id}/recall/generate`, {
      headers: authHeaders(), data: { qtype: 'consigliato', unit_ids: [unit.id], count: 1 },
    })
    const jobId = (await accepted.json()).job_id
    await expect.poll(async () => (await apiGet<{ state: string }>(page.request, `/jobs/${jobId}`)).state).toBe('succeeded')
    await page.goto(`/studio/lezione/${l.id}`)
    await page.getByTestId('study-dots').locator('button').last().click()
    await page.getByTestId('study-unit-questions-btn').click()
    await answer(page)
    await page.getByRole('button', { name: 'Fine', exact: true }).click()
    await expect(page.getByTestId('recall-empty')).toBeVisible()
    await expect(page.getByTestId('recall-unit-done')).toHaveCount(0)
    const generation = page.getByTestId('recall-empty-generation')
    await expect(generation.getByRole('button', { name: 'Genera', exact: true })).toBeVisible()
    for (const button of await generation.getByRole('button').all()) {
      const box = await button.boundingBox()
      expect(box!.height).toBeGreaterThanOrEqual(44)
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(390)
      expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    const request = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith(`/lessons/${l.id}/recall/generate`))
    await page.getByRole('button', { name: 'Genera', exact: true }).click()
    expect((await request).postDataJSON()).toMatchObject({ qtype: unit.suggested_qtype, unit_ids: [unit.id] })
    await expect(page.getByTestId('recall-question')).toBeVisible({ timeout: 45_000 })
    await expect(page.getByTestId('recall-empty')).toHaveCount(0)
  } finally {
    expect((await page.request.put(`/api/v1/lessons/${l.id}/recall/units`, {
      headers: authHeaders(), data: { unit_ids: selection.custom ? selection.units.filter(u => u.selected).map(u => u.unit_id) : null },
    })).ok()).toBeTruthy()
  }
})

test('a 390 px un’impostazione si divide e resta dentro la finestra', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/studio/lezione/${l.id}`)
  await page.getByTestId('study-dots').locator('button').first().click()
  await page.getByRole('button', { name: 'Lettura veloce · L', exact: true }).click()
  await page.keyboard.press('ArrowRight')
  const word = page.getByTestId('speed-reader-word')
  await expect(word).toContainText('imposta')
  expect(Number(await word.getAttribute('data-scale'))).toBeGreaterThanOrEqual(.7)
  for (const fragment of await word.locator('.pre > span, .orp, .post > span').all()) {
    const box = await fragment.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  }
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('speed-reader-before')).toContainText('un’impostazione')
  await expect(page.getByTestId('speed-reader-before')).not.toContainText('imposta-')
})

test('il clic destro toglie un’evidenziazione salvata anche dopo il ricaricamento', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const unitId = study.units[0].id
  const previous = await apiGet<{ id: number }[]>(page.request, `/lessons/${l.id}/highlights?unit=${unitId}`)
  try {
    await page.goto(`/studio/lezione/${l.id}`)
    await page.getByTestId('study-dots').locator('button').first().click()
    const text = page.getByTestId('study-text')
    await expect(text).toHaveText(/\S.{40,}/)
    const toggle = page.getByTestId('study-tools-toggle')
    if (await toggle.isVisible().catch(() => false)) {
      await toggle.click()
      await expect(page.getByTestId('highlight-tools')).toBeVisible()
    }
    await page.getByTestId('highlight-pen').click()
    await text.evaluate(root => {
      const node = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent ?? '').trim().length > 12 ? 1 : 3 }).nextNode()!
      const range = document.createRange()
      const start = node.textContent!.search(/\S/)
      range.setStart(node, start); range.setEnd(node, start + 10)
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range)
      root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await expect.poll(async () => (await apiGet<{ id: number }[]>(page.request, `/lessons/${l.id}/highlights?unit=${unitId}`)).length).toBe(previous.length + 1)
    await text.locator('.rt-hl').first().click({ button: 'right' })
    await expect.poll(async () => (await apiGet<{ id: number }[]>(page.request, `/lessons/${l.id}/highlights?unit=${unitId}`)).length).toBe(previous.length)
    await page.reload()
    await page.getByTestId('study-dots').locator('button').first().click()
    await expect(text.locator('.rt-hl')).toHaveCount(previous.length)
  } finally {
    const rows = await apiGet<{ id: number }[]>(page.request, `/lessons/${l.id}/highlights?unit=${unitId}`)
    for (const row of rows.filter(row => !previous.some(old => old.id === row.id))) await page.request.delete(`/api/v1/lessons/${l.id}/highlights/${row.id}`, { headers: authHeaders() })
  }
})

test('Vai all’unità dalla lezione continua a segnare il testo', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const unit = study.units[1]
  await page.goto(`/lezioni/${l.id}#unit-${unit.id}`)
  const target = page.getByTestId('lesson-document').locator(`[data-unit-id="${unit.id}"]`)
  await expect(target).toBeInViewport()
  await expect(target).toHaveClass(/rt-claim-unit/)
})

test('4.2.3.1: in cima alla finestra i suggerimenti scendono sotto; le info della lezione si vedono anche col testo scorso', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 360 })
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  await page.goto(`/studio/lezione/${l.id}`)
  await expect(page.getByTestId('study-text')).toHaveText(/\S.{40,}/)
  const inView = async (box: { y: number; height: number } | null) => {
    expect(box).not.toBeNull()
    expect(box!.y).toBeGreaterThanOrEqual(0)
    expect(box!.y + box!.height).toBeLessThanOrEqual(360)
  }
  const tools = page.getByTestId('study-header-tools')
  const toggle = page.getByTestId('study-tools-toggle')
  if (await toggle.isVisible().catch(() => false)) {
    await toggle.click()
    await expect(page.getByTestId('highlight-tools')).toBeVisible()
  }
  for (const control of [tools.getByRole('button', { name: /^Evidenziatore/ }), tools.getByRole('button', { name: 'Gomma' }), page.getByTestId('study-title-button')]) {
    await page.mouse.move(0, 0)
    await control.hover()
    const tip = page.getByRole('tooltip').filter({ visible: true })
    await expect(tip).toHaveCount(1)
    await inView(await tip.boundingBox())
  }
  await page.mouse.move(0, 0)
  // Il testo delle lezioni di prova è di una riga: lo si allunga per poterlo scorrere.
  await page.getByTestId('study-reading-column').evaluate((column: HTMLElement) => { column.style.paddingBottom = '2000px' })
  await page.evaluate(() => window.scrollTo(0, 600))
  expect((await page.getByTestId('study-text').boundingBox())!.y).toBeLessThan(0)
  await page.getByTestId('study-title-button').click()
  const popup = page.getByTestId('study-details-popup')
  await expect(popup).toBeVisible()
  await inView(await popup.boundingBox())
})

test('zen: Z, barra col mouse, posizione e ritorno dal ripasso', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  await page.goto(`/studio/lezione/${l.id}`)
  await expect(page.getByTestId('study-text')).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, 120))
  const position = await page.evaluate(() => window.scrollY)
  await page.keyboard.press('z')
  await expect(page.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  await expect(page.getByRole('navigation')).toBeHidden()
  await expect(page.getByTestId('zen-bar')).not.toHaveAttribute('data-open')
  const text = page.getByTestId('study-text')
  const top = await text.evaluate(el => el.getBoundingClientRect().top)
  for (const key of ['e', 'g', 'Shift+E', 's']) {
    await page.keyboard.press(key)
    await expect.poll(() => text.evaluate(el => el.getBoundingClientRect().top)).toBe(top)
  }
  await page.mouse.move(300, 8)
  await expect(page.getByTestId('zen-bar')).toHaveAttribute('data-open', 'true')
  await page.mouse.move(300, 250)
  await expect(page.getByTestId('zen-bar')).not.toHaveAttribute('data-open', { timeout: 4000 })
  await page.keyboard.press('d')
  await expect(page.getByTestId('recall-session-page')).toBeVisible()
  await page.getByRole('button', { name: 'Torna allo studio', exact: true }).first().click()
  await expect(page.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  await expect.poll(() => text.evaluate(el => el.getBoundingClientRect().top)).toBe(top)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('study')).not.toHaveAttribute('data-zen')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(position)
})

test('timer in zen: la barra non copre il titolo, anche al massimo, e aprire la barra zen non muove il testo', async ({ page }) => {
  const headers = { ...authHeaders(), 'Content-Type': 'application/json' }
  await page.request.put('/api/v1/preferences/study.timer-zen', { headers, data: JSON.stringify({ height: 125, digits: true, place: 'bar' }) })
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  await page.goto(`/studio/lezione/${l.id}`)
  await expect(page.getByTestId('study-text')).toBeVisible()
  await page.keyboard.press('t')
  await page.getByTestId('study-timer-popup').getByRole('button', { name: 'Aggiungi 15 secondi' }).click()
  await page.keyboard.press('t')
  await expect(page.getByTestId('study-timer-popup')).toHaveCount(0)
  const bar = page.getByTestId('study-timer-bar')
  await expect(bar).toHaveCSS('height', '20px')
  await page.keyboard.press('z')
  await expect(bar).toHaveCSS('height', '25px')
  const title = page.locator('#study-unit-title')
  const before = (await title.boundingBox())!.y
  await page.mouse.move(300, 8)
  await expect(page.getByTestId('zen-bar')).toHaveAttribute('data-open', 'true')
  const box = (await bar.boundingBox())!
  expect((await title.boundingBox())!.y).toBe(before)
  expect(before).toBeGreaterThanOrEqual(box.y + box.height)
})

test('timer: in zen l’icona si toglie e T lo avvia lo stesso; il colore del pulsante si spegne', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  await page.goto(`/studio/lezione/${l.id}?impostazioni=1`)
  const toggle = page.getByTestId('study-timer-toggle')
  await page.getByRole('switch', { name: 'Icona colorata come la barra' }).click()
  await expect(page.getByRole('switch', { name: 'Icona del timer' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Chiudi le impostazioni' }).click()
  await page.keyboard.press('t')
  await page.keyboard.press('t')
  await expect(toggle).toHaveAttribute('data-running')
  await expect(toggle).not.toHaveAttribute('style', /background/)
  await page.keyboard.press('z')
  await expect(toggle).toHaveAttribute('style', /background/)
  await page.mouse.move(300, 8)
  await page.getByRole('button', { name: 'Impostazioni zen' }).click()
  await page.getByRole('switch', { name: 'Icona del timer' }).click()
  await page.getByRole('switch', { name: 'Nascondi la barra mentre leggi' }).click()
  await expect(toggle).toHaveCount(0)
  await page.getByRole('button', { name: 'Chiudi le impostazioni' }).click()
  await page.keyboard.press('t')
  const popup = page.getByTestId('study-timer-popup')
  await expect(popup).toContainText('In pausa')
  await popup.getByRole('button', { name: 'Ferma timer' }).click()
  await page.keyboard.press('t')
  await expect(popup).toContainText('Premi di nuovo T')
  await page.keyboard.press('t')
  await expect(popup).toHaveCount(0)
  await expect(page.getByTestId('study-timer-bar')).toHaveCount(1)
})

test('zen su iPhone: il bordo alto apre la barra e il testo la richiude', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: serverState().base_url, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  try {
    await loginViaLink(page)
    const l = await lesson(page, 'PATOLOGIA')
    await page.goto(`/studio/lezione/${l.id}`)
    await page.getByTestId('study-zen-btn').tap()
    await expect(page.getByRole('navigation')).toBeHidden()
    await page.touchscreen.tap(190, 8)
    await expect(page.getByTestId('zen-bar')).toHaveAttribute('data-open', 'true')
    await page.touchscreen.tap(190, 250)
    await expect(page.getByTestId('zen-bar')).not.toHaveAttribute('data-open')
    await page.touchscreen.tap(190, 8)
    await page.getByRole('button', { name: 'Esci dalla modalità zen · Z' }).tap()
    await expect(page.getByTestId('study')).not.toHaveAttribute('data-zen')
  } finally { await context.close() }
})

test('linguetta Studio: avanti dalla prima unità, indietro dall’ultima', async ({ page }) => {
  await loginViaLink(page)
  const source = await lesson(page, 'STUDIO')
  const target = await lesson(page, 'STUDIO_NAV')
  // I test della configurazione cambiano i modelli: rivalida le fixture con gli input attuali.
  for (const fixture of [source, target]) {
    for (const phase of ['prepare', 'outline', 'rewrite']) {
      const response = await page.request.post(`/api/v1/lessons/${fixture.id}/phases/${phase}/validate`, { headers: authHeaders() })
      expect(response.ok(), await response.text()).toBeTruthy()
    }
  }
  await page.goto(`/studio/lezione/${source.id}`)
  const units = (await apiGet<Study>(page.request, `/lessons/${source.id}/study`)).units
  await expect(page.getByTestId('study-text')).toBeVisible()
  await page.getByTestId('unit-index-toggle').click()
  await page.getByRole('menuitem').last().click()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('lesson-jump-tab-right')).toBeVisible()
  await page.getByTestId('lesson-jump-right-sameDay').click()
  await expect(page).toHaveURL(new RegExp(`/studio/lezione/${target.id}$`))
  const targetUnits = (await apiGet<Study>(page.request, `/lessons/${target.id}/study`)).units
  await expect(page.getByTestId('study-text')).toHaveAttribute('data-unit-id', targetUnits[0].id)
  await page.keyboard.press('ArrowLeft')
  await page.getByTestId('lesson-jump-left-sameDay').click()
  await expect(page).toHaveURL(new RegExp(`/studio/lezione/${source.id}$`))
  await expect(page.getByTestId('study-text')).toHaveAttribute('data-unit-id', units.at(-1)!.id)
})

test('Irlen in tema scuro: contrasto in zen e lettura veloce con ogni tinta', async ({ page }) => {
  const preferences = await apiGet<Record<string, unknown>>(page.request, '/preferences')
  try {
    expect((await page.request.put('/api/v1/preferences/theme', { headers: { ...authHeaders(), 'Content-Type': 'application/json' }, data: JSON.stringify('scuro') })).ok()).toBeTruthy()
    await loginViaLink(page)
    const l = await lesson(page, 'STUDIO')
    for (const irlen of ['pesca', 'menta', 'pergamena']) {
      expect((await page.request.put('/api/v1/preferences/study.rsvp', { headers: authHeaders(), data: { ...RSVP_DEFAULT, irlen } })).ok()).toBeTruthy()
      await page.goto(`/studio/lezione/${l.id}`)
      await expect(page.getByTestId('study-text')).toBeVisible()
      await page.keyboard.press('z')
      await expect(page.locator('.rt-layout')).toHaveAttribute('data-tint', irlen)
      await expect(page.getByTestId('study-text')).toHaveCSS('color', 'rgb(42, 36, 31)')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Lettura veloce · L', exact: true }).click()
      await expect(page.locator('.rt-layout')).toHaveAttribute('data-tint', irlen)
      await expect(page.getByTestId('speed-reader-word')).toHaveCSS('color', 'rgb(42, 36, 31)')
      const contrast = await page.locator('.rt-layout').evaluate(el => {
        const rgb = (s: string) => s.match(/[\d.]+/g)!.slice(0, 3).map(Number)
        const luminance = (c: number[]) => c.map(v => { const n = v / 255; return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4 }).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)
        const style = getComputedStyle(el)
        const fg = luminance(rgb(style.color)), bg = luminance(rgb(style.backgroundColor))
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
      })
      expect(contrast).toBeGreaterThanOrEqual(4.5)
      await page.keyboard.press('Escape')
    }
  } finally {
    const response = preferences.theme === undefined
      ? await page.request.delete('/api/v1/preferences/theme', { headers: authHeaders() })
      : await page.request.put('/api/v1/preferences/theme', { headers: { ...authHeaders(), 'Content-Type': 'application/json' }, data: JSON.stringify(preferences.theme) })
    expect(response.ok()).toBeTruthy()
  }
})

test('Studio: graffetta e timecode sotto il titolo, tasto M e scomparsa in zen', async ({ page }) => {
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=CHIRURGIA')
  const before = await apiGet<{ markdown: string; sections: { unit_id: string }[] }>(page.request, `/lessons/${lesson.id}/document`)
  const response = await page.request.post(`/api/v1/lessons/${lesson.id}/media/images`, {
    headers: authHeaders(), multipart: { file: { name: 'figura_m.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') } },
  })
  expect(response.ok()).toBeTruthy()
  const image = await response.json() as { name: string; path: string; alt_text: string }
  try {
    await loginViaLink(page)
    await page.goto(`/lezioni/${lesson.id}`)
    const editor = page.getByTestId('lesson-document')
    await editor.locator('.cm-content').click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'ControlOrMeta+End')
    await page.evaluate(item => window.dispatchEvent(new CustomEvent('rt-editor-insert-images', { detail: { items: [item] } })), image)
    await expect.poll(async () => (await apiGet<{ markdown: string }>(page.request, `/lessons/${lesson.id}/document`)).markdown).toContain(`${image.name}#w=`)
    const target = editor.locator(`.rt-unit-images-button[data-unit-images="${before.sections[0].unit_id}"]`)
    await editor.locator('.cm-content').dispatchEvent('dragover', { dataTransfer: await page.evaluateHandle(() => {
      const transfer = new DataTransfer(); transfer.setData('application/x-rt-section-image', ''); return transfer
    }) })
    await expect(target).toBeVisible()
    const inline = editor.locator(`img[data-image-name="${image.name}"]`)
    const transfer = await page.evaluateHandle(() => new DataTransfer())
    await inline.dispatchEvent('dragstart', { dataTransfer: transfer })
    await target.dispatchEvent('drop', { dataTransfer: transfer })
    await target.dispatchEvent('dragend')
    await expect.poll(async () => (await apiGet<{ markdown: string }>(page.request, `/lessons/${lesson.id}/document`)).markdown).not.toContain(`${image.name}#w=`)
    await expect(target).toHaveText('1')
    await expect.poll(async () => (await apiGet<{ sections: { immagini_sezione?: string[] }[] }>(page.request, `/lessons/${lesson.id}/document`)).sections[0].immagini_sezione?.length).toBe(1)

    await page.goto(`/studio/lezione/${lesson.id}?unita=${before.sections[0].unit_id}`)
    const meta = page.locator('.rt-unit-meta-below')
    await expect(meta).toBeVisible()
    const clip = meta.getByRole('button', { name: 'Mostra le immagini · M' })
    await expect(clip).toBeVisible()
    const timecode = meta.locator('.rt-timecode')
    await expect(timecode).toBeVisible()
    const section = page.locator('.rt-unit-images-section')
    await expect(section).toBeHidden()

    // M apre la sezione
    await page.keyboard.press('m')
    await expect(section).toBeVisible()

    // M richiude la sezione
    await page.keyboard.press('m')
    await expect(section).toBeHidden()

    // Entra in zen (Z)
    await page.keyboard.press('z')
    await expect(page.getByTestId('study')).toHaveAttribute('data-zen', 'true')

    // In zen pulsante e timecode non sono visibili
    await expect(meta).toBeHidden()
    await expect(clip).toBeHidden()
    await expect(timecode).toBeHidden()

    // In zen M apre comunque la sezione
    await page.keyboard.press('m')
    await expect(section).toBeVisible()

    // In zen M richiude la sezione
    await page.keyboard.press('m')
    await expect(section).toBeHidden()

    // Esci da zen (Z)
    await page.keyboard.press('z')
    await expect(page.getByTestId('study')).not.toHaveAttribute('data-zen')
    await expect(meta).toBeVisible()
  } finally {
    await page.goto('about:blank')
    await page.request.put(`/api/v1/lessons/${lesson.id}/document/draft`, {
      headers: authHeaders(), data: { markdown: before.markdown },
    })
  }
})

test('Studio: da zen alla lettura veloce, sospensione e ripristino con Esc', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  await page.goto(`/studio/lezione/${l.id}`)
  await expect(page.getByTestId('study-text')).toBeVisible()

  // 1. Entra in zen (Z)
  await page.keyboard.press('z')
  await expect(page.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  await expect(page.getByRole('navigation')).toBeHidden()

  // 2. Apri la lettura veloce (L)
  await page.keyboard.press('l')
  const reader = page.getByTestId('speed-reader')
  await expect(reader).toBeVisible()
  await expect(page.getByTestId('speed-reader-word')).toBeVisible()

  // Layout normale della lettura veloce, nessun elemento zen visibile
  await expect(page.getByTestId('study')).toHaveAttribute('data-rsvp', 'true')
  await expect(page.getByTestId('study')).not.toHaveAttribute('data-zen')
  await expect(page.getByTestId('zen-bar')).toHaveCount(0)
  await expect(page.locator('.rt-zen-bar')).toHaveCount(0)
  await expect(page.locator('.rt-zen-hot')).toHaveCount(0)
  await expect(page.locator('[data-zen]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Torna allo Studio · L', exact: true })).toBeVisible()
  await expect(page.getByTestId('highlight-tools')).toHaveCount(0)
  await expect(page.getByTestId('study-dots')).toBeHidden()

  // Z durante la lettura veloce non riattiva zen sotto il lettore
  await page.keyboard.press('z')
  await expect(page.getByTestId('study')).not.toHaveAttribute('data-zen')
  await expect(reader).toBeVisible()

  // 3. Esc torna alla lettura in zen
  await page.keyboard.press('Escape')
  await expect(reader).toHaveCount(0)
  await expect(page.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  await expect(page.getByTestId('study-text')).toBeVisible()
  await expect(page.getByRole('navigation')).toBeHidden()

  // Esc esce da zen
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('study')).not.toHaveAttribute('data-zen')
  await expect(page.getByRole('navigation')).toBeVisible()
})

test('gruppo strumenti dello Studio: si apre col clic, resta aperto dopo una scelta e si chiude con Fatto', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'PATOLOGIA')
  await page.goto(`/studio/lezione/${l.id}`)
  const toggle = page.getByTestId('study-tools-toggle')
  await expect(toggle).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-label', 'Strumenti')

  // Passaggio del mouse non apre il gruppo
  await toggle.hover()
  const tools = page.getByTestId('highlight-tools')
  await expect(tools).toBeHidden()

  // Il clic apre il gruppo
  await toggle.click()
  await expect(tools).toBeVisible()
  await expect(page.getByTestId('highlight-pen')).toBeVisible()
  await expect(page.getByTestId('highlight-clear')).toBeVisible()

  // Scegliere uno strumento o cliccare fuori non chiude il gruppo
  await page.getByTestId('highlight-pen').click()
  await page.getByTestId('study-text').click()
  await expect(tools).toBeVisible()

  // La spunta Fatto chiude il gruppo
  await tools.getByRole('button', { name: 'Fatto' }).click()
  await expect(tools).toBeHidden()
  await expect(toggle).toBeVisible()

  // Riapertura col clic e chiusura con Esc
  await toggle.click()
  await expect(tools).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tools).toBeHidden()
  await expect(toggle).toBeVisible()
})


test('Studio: Shift+frecce selezionano due unità, S le cambia insieme, il clic nel testo la toglie', async ({ page }) => {
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const setStatus = async (uid: string, status: string) => {
    const response = await page.request.put(`/api/v1/lessons/${l.id}/study/units/${uid}`, { headers: authHeaders(), data: { status } })
    expect(response.ok()).toBeTruthy()
  }
  for (const unit of study.units) await setStatus(unit.id, 'da-imparare')
  await setStatus(study.units[0].id, 'in-apprendimento')
  try {
    await page.goto(`/studio/lezione/${l.id}?unita=${study.units[0].id}`)
    const heading = page.getByRole('heading', { level: 2 })
    await expect(heading).toContainText('1.1')
    const bars = page.getByTestId('study-dots').locator('button > span:first-child')
    await page.keyboard.press('Shift+ArrowRight')
    await expect(bars.nth(1)).toHaveClass(/h-\[7px\]/)
    await expect(heading).toContainText('1.1')
    await page.keyboard.press('s')
    await expect(bars.nth(1)).toHaveClass(/bg-study-learning/)
    await expect(bars.nth(0)).toHaveClass(/bg-study-learning/)
    await page.keyboard.press('s')
    await expect(bars.nth(0)).toHaveClass(/bg-study-learned/)
    await expect(bars.nth(1)).toHaveClass(/bg-study-learned/)
    await page.keyboard.press('Shift+ArrowLeft')
    await expect(bars.nth(1)).toHaveClass(/h-\[3px\]/)
    await page.keyboard.press('Shift+ArrowRight')
    await page.getByTestId('study-text').click()
    await expect(bars.nth(1)).toHaveClass(/h-\[3px\]/)
    await expect(heading).toContainText('1.1')
  } finally {
    for (const unit of study.units) await setStatus(unit.id, 'da-imparare')
  }
})
