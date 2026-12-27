import { expect, type Page } from '@playwright/test'

import { test, apiGet, authHeaders, loginViaLink } from './support'

type Lesson = { id: number; materia: string }
type Study = { id: number; units: { id: string; title: string; last_read_at: string | null; status?: string | null }[] }
type PredictionList = { units: Record<string, { text: string; scores: Record<string, number> }>; recalls: Record<string, unknown> }

async function lesson(page: Page, materia: string) {
  const [l] = await apiGet<Lesson[]>(page.request, `/lessons?materia=${materia}`)
  return l
}

test('previsioni: dalla bussola si scrive, si confronta, si rivede; nell’unità solo in lettura; «Ora dillo tu» acceso', async ({ page }) => {
  test.setTimeout(90_000)
  await loginViaLink(page)
  const l = await lesson(page, 'STUDIO')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const first = study.units[0]
  await page.request.put('/api/v1/preferences/study.parti-da-previsioni', { headers: authHeaders(), data: true })

  await page.goto(`/studio/lezione/${l.id}`)
  // Una lezione già cominciata parte dal testo; la bussola in alto apre le previsioni.
  const clean = study.units.every(u => !u.last_read_at && (u.status ?? 'da-imparare') === 'da-imparare')
  if (!clean) {
    await expect(page.getByTestId('study-text')).toBeVisible()
    await page.getByTestId('study-predictions-dot').click()
  }
  const pageEl = page.getByTestId('study-predictions')
  await expect(pageEl).toBeVisible()
  await expect(pageEl.getByRole('heading', { level: 2 })).toHaveText(/\S/)
  await expect(pageEl.getByTestId('prediction-row')).toHaveCount(study.units.length)

  // La spiegazione è nel tooltip della bussola.
  await pageEl.getByTestId('study-predictions-help').click()
  await expect(page.getByRole('tooltip')).toContainText('Prima di studiare')
  await page.keyboard.press('Escape')

  const row = pageEl.locator(`[data-testid=prediction-row][data-unit-id="${first.id}"]`)
  await row.getByTestId('prediction-write').click()
  await row.getByTestId('prediction-input').fill('Si parlerà delle unità di prova, di come si studia e dei concetti chiave.')
  const put = page.waitForResponse(r => r.url().includes('/study/predictions/') && r.request().method() === 'PUT')
  await row.getByTestId('prediction-submit').click()
  const res = await put
  expect(res.status(), await res.text()).toBe(200)
  await expect(row.getByTestId('prediction-score')).toHaveCount(3)
  await expect(pageEl.getByTestId('study-predictions-summary')).toContainText(`1 di ${study.units.length} previste`)
  const saved = await apiGet<PredictionList>(page.request, `/lessons/${l.id}/study/predictions`)
  expect(saved.units[first.id].text).toContain('unità di prova')

  await row.getByTestId('prediction-show').click()
  await expect(row.getByTestId('prediction-text')).toContainText('unità di prova')

  // Nell'unità: chip con il popup in sola lettura.
  await page.request.put('/api/v1/preferences/study.ora-dillo-tu', { headers: authHeaders(), data: true })
  await page.reload()
  if (await page.getByTestId('study-predictions').isVisible()) await page.getByTestId('study-predictions-start').click()
  await page.getByTestId('study-dots').locator('button').first().click()
  await page.getByTestId('unit-prediction-chip').click()
  const popup = page.getByTestId('unit-prediction-popup')
  await expect(popup).toContainText('unità di prova')
  await expect(popup.getByRole('button')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(popup).toBeHidden()

  // «Ora dillo tu» in fondo all'unità, con la differenza rispetto alla previsione.
  const recall = page.getByTestId('recall-after-unit')
  await recall.scrollIntoViewIfNeeded()
  await recall.getByTestId('recall-after-write').click()
  await recall.getByTestId('recall-after-input').fill('Ricordo le unità di prova e i concetti chiave.')
  await recall.getByTestId('recall-after-submit').click()
  await expect(recall.getByTestId('recall-after-scores')).toContainText('rispetto alla previsione')
})
