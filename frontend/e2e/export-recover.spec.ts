import { expect } from '@playwright/test'

import { apiGet, loginViaLink, saveFromPopup, test } from './support'

type Lesson = { id: number; phases: Record<string, string> }

test('un\'esportazione chiusa per sbaglio si riapre subito e, dopo un ricarico, da «Ultime esportazioni»', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await loginViaLink(page)
  const lesson = (await apiGet<Lesson[]>(page.request, '/lessons')).find((l) => l.phases.build === 'VALID')!
  const prepared: string[] = []
  page.on('request', (r) => { if (/\/lessons\/\d+\/export\?/.test(r.url())) prepared.push(r.url()) })

  await page.goto(`/esporta?lezioni=${lesson.id}&tipo=zip`)
  await page.getByRole('button', { name: 'Esporta la lezione' }).click()
  const bar = page.getByTestId('file-status-bar')
  await expect(bar).toContainText('Lezione pronta (.rt)', { timeout: 30_000 })
  await bar.getByRole('button', { name: 'Chiudi' }).click()
  await bar.getByRole('button', { name: 'Riapri' }).click()
  await expect(bar.getByRole('button', { name: 'Salva' })).toBeVisible()

  await page.reload()
  await expect(bar).toHaveCount(0)
  await page.getByRole('button', { name: 'Ultime esportazioni' }).click()
  await page.getByRole('menuitem', { name: /^Riapri \.rt delle/ }).click()
  expect((await saveFromPopup(page)).suggestedFilename()).toMatch(/\.rt$/)
  expect(prepared).toHaveLength(1)
})

test('un\'esportazione di più lezioni resta fra le ultime esportazioni', async ({ page }) => {
  await loginViaLink(page)
  const [a, b] = await apiGet<Lesson[]>(page.request, '/lessons')
  await page.goto(`/esporta?lezioni=${a.id},${b.id}&tipo=zip`)
  await page.getByRole('button', { name: 'Esporta le lezioni' }).click()
  const bar = page.getByTestId('file-status-bar')
  await expect(bar.getByRole('button', { name: 'Salva' })).toBeVisible({ timeout: 50_000 })
  await bar.getByRole('button', { name: 'Chiudi' }).click()
  await page.getByRole('button', { name: 'Ultime esportazioni' }).click()
  await page.getByRole('menuitem', { name: /^Riapri 2 lezioni delle/ }).first().click()
  expect((await saveFromPopup(page)).suggestedFilename()).toMatch(/\.zip$/)
})
