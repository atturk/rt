import { expect } from '@playwright/test'

import { apiGet, exportItem, loginViaLink, saveFromPopup, test } from './support'

type Lesson = { id: number; phases: Record<string, string> }

test('un\'esportazione chiusa per sbaglio si riapre subito e, dopo un ricarico, dal menu Esporta', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await loginViaLink(page)
  const lesson = (await apiGet<Lesson[]>(page.request, '/lessons')).find((l) => l.phases.build === 'VALID')!
  const prepared: string[] = []
  page.on('request', (r) => { if (/\/lessons\/\d+\/export\?/.test(r.url())) prepared.push(r.url()) })

  await page.goto(`/lezioni/${lesson.id}`)
  await (await exportItem(page, 'Lezione (.rt)')).click()
  const bar = page.getByTestId('file-status-bar')
  await expect(bar).toContainText('Lezione pronta (.rt)', { timeout: 30_000 })
  await bar.getByRole('button', { name: 'Chiudi' }).click()
  await bar.getByRole('button', { name: 'Riapri' }).click()
  await expect(bar.getByRole('button', { name: 'Salva' })).toBeVisible()

  await page.reload()
  await expect(bar).toHaveCount(0)
  await page.getByTestId('lesson-actions').getByRole('button', { name: 'Esporta' }).click()
  await page.getByRole('menuitem', { name: /^Riapri \.rt delle/ }).click()
  expect((await saveFromPopup(page)).suggestedFilename()).toMatch(/\.rt$/)
  expect(prepared).toHaveLength(1)
})

test('un\'esportazione di più lezioni resta fra le ultime esportazioni', async ({ page }) => {
  await loginViaLink(page)
  await page.getByRole('button', { name: 'Seleziona' }).click()
  await page.getByRole('checkbox', { name: /^Seleziona il gruppo/ }).first().check()
  const selection = page.getByTestId('selection-bar')
  await selection.getByRole('button', { name: 'Esporta lezioni (.rt)' }).click()
  await page.getByRole('menuitem', { name: 'Esporta lezioni (.rt)', exact: true }).click()
  const bar = page.getByTestId('file-status-bar')
  await expect(bar.getByRole('button', { name: 'Salva' })).toBeVisible({ timeout: 50_000 })
  await bar.getByRole('button', { name: 'Chiudi' }).click()
  await selection.getByRole('button', { name: 'Ultime esportazioni' }).click()
  await page.getByRole('menuitem', { name: /^Riapri 1 lezione delle/ }).first().click()
  expect((await saveFromPopup(page)).suggestedFilename()).toMatch(/\.zip$/)
})
