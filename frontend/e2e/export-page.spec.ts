import { expect, type Page } from '@playwright/test'

import { apiGet, authHeaders, loginViaLink, saveFromPopup, test } from './support'

type Lesson = { id: number; materia: string; phases: Record<string, string> }

const PREFERENCES = ['pdf.opzioni', 'pdf.predefinite', 'export.pdf-unico']

async function forget(page: Page) {
  for (const name of PREFERENCES) await page.request.delete(`/api/v1/preferences/${name}`, { headers: authHeaders() })
}

/** L'anteprima è aggiornata quando non è più occupata e la pagina mostrata è quella nuova. */
async function settled(page: Page) {
  await expect(page.getByTestId('pdf-page').first()).toBeVisible({ timeout: 40_000 })
  await expect(page.getByTestId('pdf-preview')).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
}

test('anteprima del PDF: margini dal pannello e dal foglio, predefinite e ripristino', async ({ page }) => {
  await loginViaLink(page)
  await forget(page)
  const lesson = (await apiGet<Lesson[]>(page.request, '/lessons')).find((l) => l.phases.build === 'VALID')!
  await page.goto(`/esporta?lezioni=${lesson.id}`)
  await settled(page)
  const sheet = page.getByTestId('pdf-page').first()
  const before = await sheet.locator('img').getAttribute('src')

  const left = page.getByRole('textbox', { name: 'Margine sinistra in millimetri' })
  await left.fill('40')
  await expect(sheet.locator('img')).not.toHaveAttribute('src', before!)
  await expect.poll(async () => (await apiGet<Record<string, { margin_left: number }>>(page.request, '/preferences'))['pdf.opzioni']?.margin_left).toBe(40)

  // Il margine si trascina anche sul foglio.
  await settled(page)
  const line = (await page.getByTestId('pdf-margin_left').first().boundingBox())!
  await page.mouse.move(line.x + line.width / 2, line.y + 200)
  await page.mouse.down()
  await page.mouse.move(line.x + line.width / 2 - 40, line.y + 200, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => Number(await left.inputValue())).toBeLessThan(35)

  await page.getByRole('button', { name: 'Usa come predefinite' }).click()
  await expect(page.getByRole('button', { name: 'Usa come predefinite' })).toHaveCount(0)
  // Il primo clic chiede conferma.
  await page.getByTestId('screen-settings-reset').click()
  await page.getByTestId('screen-settings-reset').click()
  await expect(left).toHaveValue('18')
  await forget(page)
})

test('più lezioni: un PDF alla volta, tutti con le predefinite, un PDF unico', async ({ page }) => {
  test.setTimeout(150_000)
  await loginViaLink(page)
  await forget(page)
  const lessons = await apiGet<Lesson[]>(page.request, '/lessons')
  const [first, second] = lessons.filter((l) => l.phases.build === 'VALID')
  const missing = lessons.find((l) => l.phases.rewrite !== 'VALID')!
  await page.goto(`/esporta?lezioni=${first.id},${second.id},${missing.id}`)
  const actions = page.getByTestId('export-actions')
  await expect(actions).toContainText('1 di 3')

  const saved = page.waitForEvent('download', { timeout: 50_000 })
  await actions.getByRole('button', { name: 'Salva e passa al successivo' }).click()
  await expect(actions).toContainText('2 di 3')
  expect((await saved).suggestedFilename()).toMatch(/\.pdf$/)
  await expect(page.getByTestId('export-lessons').getByLabel('Salvata')).toHaveCount(1)

  // Senza documento finale: al posto del foglio c'è come ottenerlo.
  await page.getByTestId('export-lessons').getByRole('button').filter({ hasText: /\S/ }).last().click()
  await expect(page.getByTestId('export-not-ready').getByRole('button', { name: 'Completa la lezione' })).toBeVisible()

  await page.getByRole('switch', { name: 'Unisci in un solo PDF' }).click()
  await actions.getByRole('button', { name: 'Salva tutti con impostazioni predefinite' }).click()
  await expect(page.getByTestId('file-status-bar')).toContainText('1 PDF pronto (1 senza documento finale saltata)', { timeout: 60_000 })
  expect((await saveFromPopup(page)).suggestedFilename()).toBe('Lezioni selezionate.pdf')
  await forget(page)
})
