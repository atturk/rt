import { expect, type Page } from '@playwright/test'

import { test, apiGet, authHeaders, loginViaLink, openLessonDetails } from './support'

// Pagina della lezione del design 4.2 (schermate 02 e 02b): barra audio con la velocità a valori
// fissi e menu contestuale del documento (Copia, Genera, Domande, Verifica).

type Lesson = { id: number; materia: string }
type Enrichment = { elements: { id: string; kind: string; request?: string; selection?: string; context_unit_ids?: string[] }[] }

async function lessonId(page: Page, materia: string) {
  const [lesson] = await apiGet<Lesson[]>(page.request, `/lessons?materia=${materia}`)
  return lesson.id
}

test('barra audio: play e velocità 1× → 1,25× → 1,5× → 1,75× → 2× → 1×, ricordata dopo la ricarica', async ({ page }) => {
  await loginViaLink(page)
  const id = await lessonId(page, 'BIOCHIMICA')
  await page.goto(`/lezioni/${id}`)
  const player = page.getByTestId('audio-player')
  await expect(player).toBeVisible()
  // Fissa in basso, anche dopo lo scorrimento del documento.
  expect(await player.evaluate((el) => getComputedStyle(el).position)).toBe('fixed')
  await expect(player.getByRole('button', { name: 'Riproduci' })).toBeVisible()
  await expect(player.getByRole('slider', { name: "Posizione nell'audio" })).toBeVisible()

  const speed = player.getByTestId('speed-button')
  await expect(speed).toHaveText('1×')
  await speed.hover()
  await expect(page.getByRole('tooltip')).toHaveText('Velocità: 1× · 1,25× · 1,5× · 1,75× · 2×')
  for (const [label, rate] of [['1,25×', 1.25], ['1,5×', 1.5], ['1,75×', 1.75], ['2×', 2], ['1×', 1]] as const) {
    await speed.click()
    await expect(speed).toHaveText(label)
    await expect(speed).toHaveAccessibleName(`Velocità di riproduzione: ${label}`)
    await expect.poll(() => page.locator('audio').evaluate((a: HTMLAudioElement) => a.playbackRate)).toBeCloseTo(rate)
  }
  await speed.click()
  await expect(speed).toHaveText('1,25×')
  await page.reload()
  await expect(speed).toHaveText('1,25×')
  await expect.poll(() => page.locator('audio').evaluate((a: HTMLAudioElement) => a.playbackRate)).toBeCloseTo(1.25)

  // Play e pausa con l'audio muto.
  await page.locator('audio').evaluate((a: HTMLAudioElement) => (a.muted = true))
  await player.getByRole('button', { name: 'Riproduci' }).click()
  await expect(player.getByRole('button', { name: 'Pausa' })).toBeVisible()
  await player.getByRole('button', { name: 'Pausa' }).click()
  await expect(player.getByRole('button', { name: 'Riproduci' })).toBeVisible()
})

test('menu contestuale: Copia, Genera col regista e Verifica questa parte', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await loginViaLink(page)
  const id = await lessonId(page, 'CHIRURGIA')
  await page.goto(`/lezioni/${id}`)
  const doc = page.getByTestId('lesson-document')
  const heading = doc.locator('[data-unit-id]').first()
  const unit = (await heading.getAttribute('data-unit-id'))!

  // Senza selezione il menu RT usa il paragrafo; Alt lascia quello del browser.
  const paragraph = doc.locator('.cm-line:not([data-unit-id]):not(.cm-atomic-h2):not(.cm-atomic-h3):not(:has(.rt-timecode-locked))', { hasText: /\S/ }).first()
  await paragraph.click({ button: 'right' })
  await expect(page.getByTestId('document-menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await paragraph.click({ button: 'right', modifiers: ['Alt'] })
  await expect(page.getByTestId('document-menu')).toHaveCount(0)
  await page.keyboard.press('Escape')

  // Clic destro sul titolo di una subunità: la parte è quella subunità.
  await heading.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Azioni sul testo' })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText(['Copia', 'Genera', `Domande sull'unità ${unit}`, 'Verifica questa parte'])
  await expect(menu.getByRole('menuitem', { name: 'Verifica questa parte' })).not.toHaveAttribute('aria-disabled') // sul titolo si usa il testo dell’unità
  await expect(page.getByTestId('document-menu-part')).toHaveCount(0)
  await expect(menu.getByRole('menuitem', { name: 'Copia' })).toBeFocused()
  // Le frecce scorrono le voci; Esc chiude.
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: 'Genera' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // Copia: il testo selezionato negli appunti.
  // Nell'editor: la prima riga di testo dell'unità (dopo titolo e timecode).
  const selected = paragraph
  const text = await selected.evaluate((p) => {
    const range = document.createRange()
    range.selectNodeContents(p)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    return sel.toString()
  })
  await selected.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await expect(page.getByTestId('document-menu-part')).toHaveCount(0)
  await menu.getByRole('menuitem', { name: 'Copia' }).click()
  await expect(menu).toHaveCount(0)
  // Si copia il Markdown (come in Obsidian): senza i segni è il testo che si vede.
  const plain = (markdown: string) => markdown.replace(/[[\]*_`]/g, '')
  await expect.poll(async () => plain(await page.evaluate(() => navigator.clipboard.readText()))).toBe(text)

  // Genera (schermata 02b): tipo, richiesta, invio al regista; l'elemento parte in Arricchimento.
  await selected.evaluate((p) => {
    const range = document.createRange()
    range.selectNodeContents(p)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
  })
  await selected.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Genera' }).click()
  const popover = page.getByTestId('generate-popover')
  await expect(popover).toBeVisible()
  await expect(popover.getByRole('textbox')).toBeFocused()
  await expect(popover.getByRole('textbox')).toHaveAttribute('placeholder', 'Che tipo di elemento interattivo vuoi vedere?')
  await expect(popover.getByRole('button', { name: 'Genera' })).toHaveAttribute('aria-disabled', 'true')
  await popover.getByRole('button', { name: 'Immagine' }).click()
  await expect(popover.getByRole('textbox')).toHaveAttribute('placeholder', 'Quale immagine vuoi vedere?')
  await popover.getByRole('button', { name: 'Interattivo' }).click()
  await expect(popover.getByRole('textbox')).toHaveAttribute('placeholder', 'Che tipo di elemento interattivo vuoi vedere?')
  await popover.getByRole('textbox').fill('Le fasi della sutura in quattro riquadri')
  const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/lessons/${id}/enrichment/generate`))
  await popover.getByRole('button', { name: 'Genera' }).click()
  expect((await posted).status()).toBe(202)
  const body = (await posted).request().postDataJSON() as { kind: string; request: string; selection: string; unit_ids: string[] }
  expect(body).toMatchObject({ kind: 'interactive', request: 'Le fasi della sutura in quattro riquadri', unit_ids: [unit] })
  expect(plain(body.selection)).toBe(text)
  await expect(popover).toHaveCount(0)
  await expect(page.getByTestId('generate-queued')).toContainText(`Richiesta inviata per ${unit}`)
  const enrichment = await apiGet<Enrichment>(page.request, `/lessons/${id}/enrichment`)
  const element = enrichment.elements.find((e) => e.request === 'Le fasi della sutura in quattro riquadri')
  expect(element?.kind).toBe('interactive')
  expect(element?.context_unit_ids).toEqual([unit])

  // Finita la generazione, senza selezione le azioni sul titolo usano tutta l'unità (CM1).
  await expect.poll(async () => (await apiGet<{ state: string }[]>(page.request, `/jobs?lesson_id=${id}`))
    .some((job) => ['queued', 'running'].includes(job.state)), { timeout: 60_000 }).toBe(false)
  await selected.click()
  await page.keyboard.press('ArrowRight')
  await heading.click({ button: 'right' })
  const verifica = menu.getByRole('menuitem', { name: /Verifica questa parte/ })
  await expect(verifica).not.toHaveAttribute('aria-disabled')
  await page.keyboard.press('Escape')

})

test('menu contestuale: Domande su questa parte apre il pannello Domande sulle unità della selezione', async ({ page }) => {
  await loginViaLink(page)
  const id = await lessonId(page, 'BIOCHIMICA')
  await page.goto(`/lezioni/${id}`)
  const heading = page.getByTestId('lesson-document').locator('[data-unit-id]').first()
  const unit = (await heading.getAttribute('data-unit-id'))!
  await heading.click({ button: 'right' })
  await page.getByRole('menuitem', { name: `Domande sull'unità ${unit}` }).click()
  const panel = page.locator('[data-testid=lesson-panel][data-view=domande]')
  await expect(panel).toBeVisible()
  await expect(panel).toHaveAttribute('aria-label', `Domande unità ${unit}`)
  await expect(panel.getByText(`Nuove domande su ${unit}`)).toBeVisible()
})

// Prima di scripts/table-editor.ts scrivere in una cella toglieva gli spazi e faceva perdere testo.
test('tabelle: modificando una cella restano spazi, allineamento, formule e colonne', async ({ page }) => {
  await loginViaLink(page)
  const id = await lessonId(page, 'CHIRURGIA')
  const original = await apiGet<{ markdown: string }>(page.request, `/lessons/${id}/document`)
  const write = async (markdown: string) => {
    const lease = await page.request.post(`/api/v1/lessons/${id}/document/lease`, { headers: authHeaders() })
    expect(lease.ok()).toBeTruthy()
    const { token } = await lease.json()
    const save = await page.request.put(`/api/v1/lessons/${id}/document/draft`, { headers: authHeaders(), data: { markdown, lease_token: token } })
    expect(save.ok(), await save.text()).toBeTruthy()
    await page.request.delete(`/api/v1/lessons/${id}/document/lease?token=${encodeURIComponent(token)}`, { headers: authHeaders() })
  }
  const head = '| Nome | Formula | Note |\n| :--- | :---: | ---: |\n'
  await write(`${original.markdown.trimEnd()}\n\n${head}| primo | $\\{a\\}$ e $|x|$ | la fine |\n\nDopo la tabella.\n\n${'Un paragrafo lungo.\n\n'.repeat(200)}`)
  await page.goto(`/lezioni/${id}`)
  const cells = page.getByTestId('lesson-document').locator('.cm-atomic-table td .cm-atomic-table-cell-source')
  await expect(cells).toHaveCount(3)
  await cells.nth(0).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' uno due', { delay: 20 })
  await cells.nth(1).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' ok tre', { delay: 20 })
  // In mezzo alla cella, accanto a uno spazio che c'era già.
  await cells.nth(2).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.type(' vera e', { delay: 20 })
  // Scorrendo lontano la cella resta attiva e riceve il testo.
  await cells.nth(0).click()
  await page.keyboard.press('End')
  await page.mouse.wheel(0, 6000)
  await expect(cells.nth(0)).not.toBeInViewport()
  await page.keyboard.type(' quattro', { delay: 20 })
  await expect(cells.nth(0)).toHaveText('primo uno due quattro')
  await expect.poll(async () => (await apiGet<{ markdown: string }>(page.request, `/lessons/${id}/document`)).markdown, { timeout: 45_000 })
    .toContain(`${head}| primo uno due quattro | $\\{a\\}$ e $|x|$ ok tre | la vera e fine |\n\nDopo la tabella.`)
  await page.goto('/lezioni')
  await write(original.markdown)
})

// Come l'allineamento in settings.spec.ts si scrive su CHIRURGIA: la lezione di BIOCHIMICA la
// esporta e reimporta new-lesson.spec.ts, che vuole il documento come l'ha scritto la pipeline.
test('formule: il LaTeX si vede reso nell’editor e torna in chiaro con il cursore dentro', async ({ page }) => {
  await loginViaLink(page)
  const id = await lessonId(page, 'CHIRURGIA')
  const original = await apiGet<{ markdown: string }>(page.request, `/lessons/${id}/document`)
  const markdown = `${original.markdown.trimEnd()}\n\nIn riga $E = mc^2$ e da sola:\n\n$$\\int_0^1 x\\,dx = \\frac{1}{2}$$\n`
  const lease = await page.request.post(`/api/v1/lessons/${id}/document/lease`, { headers: authHeaders() })
  expect(lease.ok()).toBeTruthy()
  const { token } = await lease.json()
  const save = await page.request.put(`/api/v1/lessons/${id}/document/draft`, { headers: authHeaders(), data: { markdown, lease_token: token } })
  expect(save.ok(), await save.text()).toBeTruthy()
  await page.request.delete(`/api/v1/lessons/${id}/document/lease?token=${encodeURIComponent(token)}`, { headers: authHeaders() })

  await page.goto(`/lezioni/${id}`)
  const editor = page.getByTestId('lesson-document')
  const formulas = editor.locator('.rt-editor-math')
  await expect(formulas).toHaveCount(2)
  await expect(formulas.first().locator('math')).toBeVisible()
  await expect(editor).not.toContainText('$E = mc^2$')
  // Un vuoto tra due blocchi è un margine che CodeMirror non conta: da lì in giù i clic sbagliano riga.
  const gaps = () => page.evaluate(() => {
    const blocks = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="lesson-document"] .cm-content > *')).filter((el) => el.offsetHeight > 0)
    return blocks.slice(1).flatMap((el, i) => {
      const gap = el.getBoundingClientRect().top - blocks[i].getBoundingClientRect().bottom
      return Math.abs(gap) > 1 ? [`${blocks[i].className} → ${el.className}: ${gap}`] : []
    })
  })
  await expect(editor.locator('.rt-enrichment-slot:not(:empty)').first()).toBeAttached()
  expect(await gaps()).toEqual([])
  // Il clic sulla formula porta il cursore dentro: tornano i delimitatori, come in Obsidian.
  await formulas.first().click()
  await expect(editor).toContainText('$E = mc^2$')
})

test('4.2.3.1: il pannello laterale non copre la barra dell’editor né il testo', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 })
  // la barra di formattazione è spenta per default: qui serve accesa
  await page.request.put('/api/v1/preferences/editor.toolbar', { headers: authHeaders(), data: true })
  await loginViaLink(page)
  await page.goto(`/lezioni/${await lessonId(page, 'BIOCHIMICA')}`)
  const toolbar = page.getByRole('toolbar', { name: 'Strumenti dell’editor' })
  await expect(toolbar).toBeVisible()
  await openLessonDetails(page)
  const panel = (await page.getByTestId('lesson-panel').boundingBox())!
  const bar = (await toolbar.boundingBox())!
  // Da md in su il pannello non copre più la colonna del testo: barra e documento gli restano a sinistra.
  expect(bar.x + bar.width).toBeLessThanOrEqual(panel.x)
  const page_ = (await page.getByTestId('lesson-page').boundingBox())!
  expect(page_.x + page_.width).toBeLessThanOrEqual(panel.x)
  // Il player si sposta con una transizione di 200 ms quando si apre il pannello.
  if (await page.getByTestId('audio-player').count()) {
    await expect.poll(async () => {
      const player = (await page.getByTestId('audio-player').boundingBox())!
      return player.x + player.width
    }).toBeLessThanOrEqual(panel.x)
  }
  // Col testo scorso sotto la barra, la barra resta sopra il testo (gutter compresa).
  await page.getByTestId('lesson-document').evaluate((doc: HTMLElement) => { doc.style.paddingBottom = '2000px' })
  await page.evaluate(() => window.scrollTo(0, 400))
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  const now = (await toolbar.boundingBox())!
  const covered = await page.evaluate(([x0, x1, y]) => {
    const out: string[] = []
    for (let x = x0 + 2; x < x1; x += 20) if (!document.elementFromPoint(x, y)?.closest('[role=toolbar], [data-testid=lesson-panel]')) out.push(String(x))
    return out
  }, [now.x, now.x + now.width, now.y + now.height / 2])
  expect(covered).toEqual([])
})
