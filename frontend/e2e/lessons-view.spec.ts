import { fileURLToPath } from 'node:url'
import { expect, type APIRequestContext } from '@playwright/test'

import { test, apiGet, authHeaders, loginViaLink, saveFromPopup, uniqueAudio } from './support'

// Pagina Lezioni del design 4.2 (schermate 01, 01b, 01c): gruppi per data, materia o docente,
// ordinamento, popup Info, selezione con lo scaricamento. Le scelte restano nel browser.

type Lesson = { id: number; materia: string; data: string; docente: string; titolo: string; folder_name: string; phases: Record<string, string>; pending_issues: number }

const ids = (rows: import('@playwright/test').Locator) => rows.evaluateAll((r) => r.map((el) => Number(el.getAttribute('data-lesson-id'))))

let previousExportStudy: unknown
test.beforeEach(async ({ page }) => {
  previousExportStudy = (await apiGet<Record<string, unknown>>(page.request, '/preferences'))['export.study']
  await page.request.put('/api/v1/preferences/export.study', { headers: authHeaders(), data: true })
})
test.afterEach(async ({ page }) => {
  const response = previousExportStudy === undefined
    ? await page.request.delete('/api/v1/preferences/export.study', { headers: authHeaders() })
    : await page.request.put('/api/v1/preferences/export.study', { headers: authHeaders(), data: previousExportStudy })
  expect(response.ok()).toBeTruthy()
})

test('a 390 px il titolo è intero, il riepilogo resta nello schermo e i comandi della lezione stanno su una riga', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await loginViaLink(page)
  const title = page.getByRole('heading', { name: 'Lezioni', exact: true })
  await expect(title).toBeVisible()
  expect(await title.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  const first = page.getByTestId('lesson-group').first()
  const info = first.getByTestId('group-info')
  await info.click()
  await expect(first.getByTestId('group-info-panel')).toBeInViewport({ ratio: 1 })
  await info.click()
  await first.getByTestId('lesson-row').first().getByRole('link').first().click()
  const actions = page.getByTestId('lesson-actions')
  await expect(actions).toBeVisible()
  const back = page.locator('header').getByRole('link', { name: 'Lezioni' })
  expect((await actions.boundingBox())!.y).toBe((await back.boundingBox())!.y)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('Avanzamento dello studio e ordinamento anche dal pulsante a ciclo su iPhone', async ({ page }) => {
  await loginViaLink(page)
  const [l] = await apiGet<Lesson[]>(page.request, '/lessons?materia=STUDIO')
  const study = await apiGet<{ units: { id: string; status: string }[] }>(page.request, `/lessons/${l.id}/study`)
  const first = study.units[0]
  const response = await page.request.put(`/api/v1/lessons/${l.id}/study/units/${first.id}`, { headers: authHeaders(), data: { status: 'appreso' } })
  expect(response.ok()).toBeTruthy()
  try {
    await page.reload()
    const row = page.locator(`[data-testid=lesson-row][data-lesson-id="${l.id}"]`)
    await expect(row.getByTestId('lesson-study-ring')).toHaveAttribute('aria-label', '1 appresa · 1 da imparare')
    await expect(row.getByTestId('lesson-subtitle')).not.toContainText('apprese')
    const second = study.units[1]
    await page.request.put(`/api/v1/lessons/${l.id}/study/units/${second.id}`, { headers: authHeaders(), data: { status: 'ignorata' } })
    await page.reload()
    await expect(row.getByTestId('lesson-study-ring')).toHaveAttribute('aria-label', '1 appresa · 0 da imparare · 1 ignorata')
    await expect(row.getByTestId('lesson-study-ring')).toHaveText('')
    await expect(row.getByTestId('lesson-subtitle')).not.toContainText('ignorate')
    await page.getByRole('button', { name: 'Per docente' }).click()
    await page.getByRole('button', { name: 'Ordina', exact: true }).click()
    await page.getByRole('menuitemradio', { name: 'Più avanti nello studio' }).click()
    await expect(page.getByTestId('lesson-row').first()).toHaveAttribute('data-lesson-id', String(l.id))
    await page.getByRole('button', { name: 'Seleziona', exact: true }).click()
    // In selezione l'anello resta visibile ma non è un link.
    await expect(page.getByTestId('lesson-study-ring')).toHaveCount(1)
    await page.getByTestId('selection-bar').getByRole('button', { name: 'Annulla', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    const sort = page.getByRole('button', { name: /Ordina: Avanti/ })
    await expect(sort).toBeVisible()
    await sort.click()
    await expect(page.getByRole('button', { name: /Ordina: Indietro/ })).toBeVisible()
  } finally {
    for (const unit of study.units) await page.request.put(`/api/v1/lessons/${l.id}/study/units/${unit.id}`, { headers: authHeaders(), data: { status: unit.status } })
  }
})

test('gruppi per data, materia e docente; ordinamento; le scelte restano dopo la ricarica', async ({ page }) => {
  await loginViaLink(page)
  const lessons = await apiGet<Lesson[]>(page.request, '/lessons')
  const rows = page.getByTestId('lesson-row')
  const groups = page.getByTestId('lesson-group')
  await expect(rows).toHaveCount(lessons.length)

  // Per data (di partenza): un gruppo per giorno, dalla più recente, come l'API.
  await expect(page.getByRole('button', { name: 'Per data' })).toHaveAttribute('aria-pressed', 'true')
  await expect(groups).toHaveCount(new Set(lessons.map((l) => l.data)).size)
  expect(await ids(rows)).toEqual(lessons.map((l) => l.id))
  // Nel sottotitolo la materia (la data la dice già il gruppo).
  const fis = lessons.find((l) => l.materia === 'FISIOLOGIA')!
  const subtitle = page.locator(`[data-testid=lesson-row][data-lesson-id="${fis.id}"]`).getByTestId('lesson-subtitle')
  await expect(subtitle).toContainText('Fisiologia')

  // Per materia: un gruppo per materia, la materia sparisce dal sottotitolo; il recall del gruppo si fa selezionandolo.
  await page.getByRole('button', { name: 'Per materia' }).click()
  const subjects = [...new Set(lessons.map((l) => l.materia))]
  await expect(groups).toHaveCount(subjects.length)
  await expect(subtitle).not.toContainText('Fisiologia')
  const fisGroup = page.locator('[data-testid=lesson-group][data-group=FISIOLOGIA]')
  await expect(fisGroup.getByRole('heading')).toHaveText('Fisiologia')
  await expect(fisGroup.getByRole('link', { name: /su tutto il gruppo/ })).toHaveCount(0)

  // Per docente: le lezioni di prova non hanno docente, un gruppo solo.
  await page.getByRole('button', { name: 'Per docente' }).click()
  await expect(groups).toHaveCount(new Set(lessons.map((l) => l.docente || '')).size)

  // Ordina: dalla meno recente.
  await page.getByRole('button', { name: 'Per data' }).click()
  await page.getByRole('button', { name: 'Ordina' }).click()
  await page.getByRole('menuitemradio', { name: 'Dalla meno recente' }).click()
  const oldest = [...lessons].sort((a, b) => a.data.localeCompare(b.data))[0]
  await expect(rows.first()).toHaveAttribute('data-lesson-id', String(oldest.id))

  await page.getByRole('button', { name: 'Per materia' }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Per materia' })).toHaveAttribute('aria-pressed', 'true')
  await expect(groups).toHaveCount(subjects.length)
  await page.getByRole('button', { name: 'Ordina' }).click()
  await expect(page.getByRole('menuitemradio', { name: 'Dalla meno recente' })).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Per data' }).click()
  await page.getByRole('button', { name: 'Ordina' }).click()
  await page.getByRole('menuitemradio', { name: 'Dalla più recente' }).click()
})

test('clic sulla riga apre la lezione; nessuna icona di azione', async ({ page }) => {
  await loginViaLink(page)
  const [lesson] = await apiGet<Lesson[]>(page.request, '/lessons?materia=BIOCHIMICA')
  const row = page.locator(`[data-testid=lesson-row][data-lesson-id="${lesson.id}"]`)
  await expect(row).toBeVisible()
  const link = row.locator('a').filter({ hasText: lesson.titolo })
  await expect(link).toHaveAttribute('href', `/lezioni/${lesson.id}`)
  const names = await row.locator('[aria-label]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
  expect(names.filter((n) => ['Info', 'Recall', 'Studio', 'Apri'].includes(n!))).toEqual([])
})

test('selezione per gruppo: recall sulle lezioni scelte e scaricamento zip', async ({ page }) => {
  await loginViaLink(page)
  const lessons = await apiGet<Lesson[]>(page.request, '/lessons')
  await page.getByRole('button', { name: 'Per materia' }).click()
  await page.getByRole('button', { name: 'Seleziona' }).click()
  await expect(page.getByRole('button', { name: 'Dettagli della selezione' })).toHaveAttribute('aria-disabled', 'true')
  const bio = lessons.filter((l) => l.materia === 'BIOCHIMICA')
  const group = page.locator('[data-testid=lesson-group][data-group=BIOCHIMICA]')
  await group.getByRole('checkbox', { name: /^Seleziona il gruppo/ }).check()
  for (const lesson of bio) await expect(page.locator(`[data-testid=lesson-row][data-lesson-id="${lesson.id}"]`).getByRole('checkbox')).toBeChecked()
  const bar = page.getByTestId('selection-bar')
  await expect(bar.getByTestId('selection-count')).toHaveText(`${bio.length} ${bio.length === 1 ? 'selezionata' : 'selezionate'}`)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await bar.getByRole('button', { name: 'Dettagli della selezione' }).click()
    const details = page.getByTestId('selection-details')
    await expect(details).toBeVisible()
    await details.getByRole('radio', { name: 'Lavorazione e costi' }).click()
    await expect(details.getByRole('row')).toHaveCount(bio.length + 1)
    await expect(details.getByRole('columnheader', { name: 'Costo' })).toHaveAttribute('aria-sort', 'descending')
    await expect(details).toContainText('Materie')
    await expect(details).toContainText('Docenti')
    await details.getByRole('button', { name: 'Chiudi' }).click()
  }
  await page.setViewportSize({ width: 1280, height: 800 })

  // L'export è un job: avanzamento nella barra, poi a job finito compare il bottone Salva.
  await bar.getByRole('button', { name: 'Esporta lezioni (.rt)' }).click()
  const check = page.getByRole('menuitemcheckbox', { name: 'Includi lo stato di studio' })
  await expect(check).toHaveAttribute('aria-checked', 'true')
  await check.click()
  await expect.poll(async () => (await apiGet<Record<string, unknown>>(page.request, '/preferences'))['export.study']).toBe(false)
  const exportRequest = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/api/v1/lesson-exports'))
  await page.getByRole('menuitem', { name: 'Esporta lezioni (.rt)', exact: true }).click()
  expect((await exportRequest).postDataJSON().study).toBe(false)
  const file = await saveFromPopup(page)
  expect(file.suggestedFilename()).toMatch(/\.zip$/)

  await bar.getByRole('button', { name: 'Annulla' }).click()
  await expect(bar).toBeHidden()
  await expect(page.getByRole('checkbox')).toHaveCount(0)

  // Recall sulla selezione: la sessione per materia sulle lezioni scelte (quelle pronte).
  await page.getByRole('button', { name: 'Seleziona' }).click()
  await group.getByRole('checkbox', { name: /^Seleziona il gruppo/ }).check()
  const ready = bio.filter((l) => l.phases.rewrite === 'VALID').map((l) => l.id).sort((a, b) => a - b)
  if (ready.length) {
    await bar.getByRole('link', { name: 'Ripasso sulle lezioni selezionate' }).click()
    await expect(page).toHaveURL(new RegExp(`/recall/selezione/${ready.join(',')}$`))
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`Selezione (${ready.length} lezioni)`)
  }
  await page.goto('/')
  await page.getByRole('button', { name: 'Per data' }).click()
})

test('"/" porta nel campo di ricerca', async ({ page }) => {
  await loginViaLink(page)
  await expect(page.getByTestId('lesson-row').first()).toBeVisible()
  await page.locator('body').press('/')
  await expect(page.getByLabel('Cerca', { exact: true })).toBeFocused()
  await expect(page.getByLabel('Cerca', { exact: true })).toHaveValue('')
})

const AUDIO = fileURLToPath(new URL('../../tests/fixtures/demo_lecture.wav', import.meta.url))

/** Lezione nuova dall'audio (solo setup, job ingest_audio): da eliminare senza toccare quelle di prova. */
async function newLesson(request: APIRequestContext, materia: string): Promise<number> {
  const res = await request.post('/api/v1/lessons', {
    headers: authHeaders(),
    multipart: { audio: uniqueAudio(AUDIO, 'lezione.wav'), date: '2026-01-15', materia, mock: 'true' },
  })
  expect(res.ok()).toBeTruthy()
  const { job_id } = (await res.json()) as { job_id: string }
  let lessonId: number | null = null
  await expect.poll(async () => {
    const job = await apiGet<{ state: string; lesson_id: number | null }>(request, `/jobs/${job_id}`)
    lessonId = job.state === 'succeeded' ? job.lesson_id : null
    return job.state
  }, { timeout: 90_000 }).toBe('succeeded')
  return lessonId!
}

test('selezione: Elimina le lezioni selezionate con la conferma scritta; il Markdown dice perché non si scarica', async ({ page }) => {
  test.setTimeout(240_000)
  await loginViaLink(page)
  const first = await newLesson(page.request, 'ISTOLOGIA')
  const second = await newLesson(page.request, 'GENETICA')
  await page.goto('/')
  const row = (id: number) => page.locator(`[data-testid=lesson-row][data-lesson-id="${id}"]`)
  await expect(row(first)).toBeVisible()
  await page.getByRole('button', { name: 'Seleziona' }).click()
  await row(first).getByRole('checkbox').check()
  await row(second).getByRole('checkbox').check()
  const bar = page.getByTestId('selection-bar')

  // Senza documento finale il PDF in blocco non c'è: il suggerimento dice perché.
  const markdown = bar.getByRole('button', { name: 'Esporta PDF' })
  await expect(markdown).toHaveAttribute('aria-disabled', 'true')
  await markdown.hover()
  await expect(page.getByRole('tooltip').filter({ hasText: 'documento finale' })).toBeVisible()

  await bar.getByRole('button', { name: 'Elimina le lezioni selezionate' }).click()
  const dialog = page.getByRole('dialog', { name: 'Eliminare le 2 lezioni selezionate?' })
  await expect(dialog).toBeVisible()
  const confirm = dialog.getByRole('button', { name: 'Elimina', exact: true })
  await expect(confirm).toBeDisabled()
  await dialog.getByLabel(/Scrivi confermo/).fill('confermo')
  await confirm.click()
  await expect(dialog).toBeHidden()
  await expect(row(first)).toHaveCount(0)
  await expect(row(second)).toHaveCount(0)
  await expect(bar.getByTestId('selection-count')).toHaveText('0 selezionate')
  for (const id of [first, second]) {
    expect((await page.request.get(`/api/v1/lessons/${id}`, { headers: authHeaders() })).status()).toBe(404)
  }
  await bar.getByRole('button', { name: 'Annulla' }).click()
})

test('tema scuro: selezione leggibile, pulsante premuto e riga selezionata', async ({ page }) => {
  const previous = (await apiGet<Record<string, unknown>>(page.request, '/preferences')).theme
  try {
    expect((await page.request.put('/api/v1/preferences/theme', { headers: { ...authHeaders(), 'Content-Type': 'application/json' }, data: JSON.stringify('scuro') })).ok()).toBeTruthy()
    await loginViaLink(page)
    await expect(page.locator('html')).toHaveClass(/dark/)
    const colors = await page.evaluate(() => {
      const normal = getComputedStyle(document.body)
      const selection = getComputedStyle(document.body, '::selection')
      const highlight = getComputedStyle(document.body, '::highlight(rt-generate)')
      const probe = document.createElement('span'); probe.style.background = 'var(--accent)'; document.body.append(probe)
      const accent = getComputedStyle(probe).backgroundColor
      probe.style.background = 'var(--muted)'
      const muted = getComputedStyle(probe).backgroundColor; probe.remove()
      return { bg: selection.backgroundColor, fg: selection.color, text: normal.color, accent, muted, highlight: highlight.backgroundColor }
    })
    expect(colors.bg).not.toBe(colors.accent)
    expect(colors.fg).toBe(colors.text)
    expect(colors.highlight).toBe(colors.bg)
    const button = page.getByRole('button', { name: 'Seleziona', exact: true })
    await button.hover()
    await expect(button).toHaveCSS('background-color', colors.muted)
    const hover = await button.evaluate(el => getComputedStyle(el).backgroundColor)
    await button.click()
    await expect.poll(() => button.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(hover)
    const pressed = await button.evaluate(el => getComputedStyle(el).backgroundColor)
    expect(pressed).not.toBe(hover)
    expect(pressed).not.toBe(await page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor))
    const row = page.getByTestId('lesson-row').first()
    const before = await row.locator('label').first().evaluate(el => getComputedStyle(el).backgroundColor)
    await row.getByRole('checkbox').check()
    expect(await row.locator('label').first().evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(before)
  } finally {
    const response = previous === undefined
      ? await page.request.delete('/api/v1/preferences/theme', { headers: authHeaders() })
      : await page.request.put('/api/v1/preferences/theme', { headers: { ...authHeaders(), 'Content-Type': 'application/json' }, data: JSON.stringify(previous) })
    expect(response.ok()).toBeTruthy()
  }
})

test('anello, scudo e titolo aprono le destinazioni e su iPhone restano in colonna', async ({ page }) => {
  await loginViaLink(page)
  const [l] = await apiGet<Lesson[]>(page.request, '/lessons?materia=STUDIO')
  const study = await apiGet<{ units: { id: string; status: string }[] }>(page.request, `/lessons/${l.id}/study`)
  const unit = study.units[0]
  await page.request.put(`/api/v1/lessons/${l.id}/study/units/${unit.id}`, { headers: authHeaders(), data: { status: 'appreso' } })
  try {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/')
      const row = page.locator(`[data-testid=lesson-row][data-lesson-id="${l.id}"]`)
      const ring = row.getByTestId('lesson-study-ring')
      const ringBox = (await ring.boundingBox())!
      const verified = l.phases.review === 'VALID' && l.pending_issues === 0
      if (verified) {
        await expect(row.getByTestId('lesson-subtitle')).toContainText('Verificato')
      }
      const title = row.locator('a').filter({ hasText: l.titolo }).first()
      const titleBox = (await title.boundingBox())!
      expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(ringBox.x)
      await ring.click()
      await expect(page).toHaveURL(new RegExp(`/studio/lezione/${l.id}$`))
      await page.goto('/')
      await title.click()
      await expect(page).toHaveURL(new RegExp(`/lezioni/${l.id}$`))
    }
  } finally {
    await page.request.put(`/api/v1/lessons/${l.id}/study/units/${unit.id}`, { headers: authHeaders(), data: { status: unit.status } })
  }
})

test('Avviso lezioni mancanti: suggerimento al passaggio del mouse, elenco al clic', async ({ page }) => {
  await loginViaLink(page)
  await page.route('**/api/v1/calendar/missing', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        start: '2026-10-01',
        subjects: [
          {
            materia: 'STUDIO',
            missing: [
              {
                key: 'missing_1',
                date: '2026-10-12',
                day_of_week: 0,
                day_name: 'Lun',
                day_number: 12,
                month_number: 10,
                materia: 'STUDIO',
                docente: '',
                start_time: '09:00',
                end_time: '11:00',
              },
            ],
          },
        ],
      }),
    })
  })
  await page.goto('/')
  // Imposta raggruppamento per materia
  await page.getByRole('button', { name: 'Per materia' }).click()
  const warnBtn = page.getByTestId('missing-lessons-button').first()
  await expect(warnBtn).toBeVisible()

  // Al passaggio del mouse solo il suggerimento; il popup si apre col clic
  await warnBtn.hover()
  const popup = page.getByTestId('missing-lessons-popup')
  await expect(page.getByRole('tooltip')).toContainText('1 lezione mancante')
  await expect(popup).toHaveCount(0)
  await warnBtn.click()
  await expect(popup).toBeVisible()
  await expect(popup).toContainText('STUDIO · lun 12/10')
  await expect(popup).toContainText('09:00–11:00')

  // Cliccando fuori si chiude subito
  await page.mouse.click(10, 10)
  await expect(popup).not.toBeVisible()
})

test('ritorno a Lezioni da una lezione: la riga è visibile e evidenziata per 2 s', async ({ page }) => {
  await loginViaLink(page)
  await page.goto('/')
  const rows = page.getByTestId('lesson-row')
  await expect(rows.first()).toBeVisible()
  const targetRow = rows.last()
  const targetId = await targetRow.getAttribute('data-lesson-id')
  expect(targetId).toBeTruthy()

  // Apri la lezione in fondo alla lista
  await targetRow.getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`/lezioni/${targetId}`))

  // Torna con l'icona della barra laterale
  await page.getByRole('link', { name: 'Lezioni' }).first().click()
  await expect(page).toHaveURL(/\/$/)

  // La riga è visibile e ha l'attributo dell'evidenziazione
  const rowAfterReturn = page.locator(`[data-testid="lesson-row"][data-lesson-id="${targetId}"]`)
  await expect(rowAfterReturn).toBeVisible()
  await expect(rowAfterReturn).toHaveAttribute('data-highlighted', 'true')

  // L'evidenziazione sparisce dopo 2 s
  await expect(rowAfterReturn).not.toHaveAttribute('data-highlighted', { timeout: 3500 })
})


