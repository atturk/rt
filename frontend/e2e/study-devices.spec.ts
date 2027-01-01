import { expect } from '@playwright/test'

import { apiGet, authHeaders, loginLink, loginViaLink, test } from './support'

test('Studio su due dispositivi: lo stato cambiato su uno compare sull’altro', async ({ page, browser }) => {
  await loginViaLink(page)
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=STUDIO')
  const { units } = await apiGet<{ units: { id: string; status: string }[] }>(page.request, `/lessons/${lesson.id}/study`)
  const unit = units[0]
  const save = async (status: string) => expect((await page.request.put(
    `/api/v1/lessons/${lesson.id}/study/units/${unit.id}`, { headers: authHeaders(), data: { status } })).ok()).toBe(true)
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true })
  try {
    await save('da-imparare')
    const tablet = await context.newPage()
    await tablet.goto(await loginLink(page.request))
    await expect(tablet).toHaveURL(/\/$/)
    for (const device of [page, tablet]) {
      await device.goto(`/studio/lezione/${lesson.id}?unita=${unit.id}`)
      await expect(device.getByTestId('study-text')).toBeVisible()
    }
    const status = tablet.getByTestId('study-status')
    await expect(status).toHaveAttribute('aria-label', 'Stato: da imparare')
    await page.getByTestId('study-status').click()
    await expect(status).toHaveAttribute('aria-label', 'Stato: in apprendimento')
  } finally {
    await context.close()
    await save(unit.status)
  }
})
