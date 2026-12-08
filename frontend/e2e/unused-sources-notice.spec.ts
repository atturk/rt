import { expect } from '@playwright/test'
import { test, apiGet, authHeaders, loginViaLink, openLessonDetails } from './support'

// Avviso «Fonti nuove non ancora usate»: la X lo chiude nella pagina e spegne il pallino,
// ma resta in cima al pannello Dettagli finché la lezione non si aggiorna.

const shot = (name: string) => (process.env.RT_E2E_SHOTS ? { path: `${process.env.RT_E2E_SHOTS}/${name}.png` } : undefined)

test('fonti nuove: la X chiude l avviso e il pallino, il pannello Dettagli lo tiene', async ({ page }) => {
  await loginViaLink(page)
  const lessons = await apiGet<{ id: number; phases: { rewrite: string } }[]>(page.request, '/lessons')
  const lesson = lessons.find(l => l.phases.rewrite === 'VALID')!
  const url = `/api/v1/lessons/${lesson.id}/sources`
  const added = await page.request.post(url, { headers: authHeaders(), multipart: { tipo: 'appunti', testo: 'Fonte di prova mai usata' } })
  expect(added.ok()).toBeTruthy()
  const fresh = await added.json() as { id: string }
  try {
    await page.goto(`/lezioni/${lesson.id}`)
    const bar = page.locator('[data-testid=lesson-update-bar][data-state=new]')
    const dot = page.getByTestId('details-dot')
    await expect(bar.first()).toContainText('Fonti nuove non ancora usate')
    await expect(dot).toBeVisible()
    const s1 = shot('1-avviso-con-x'); if (s1) await page.screenshot(s1)

    await bar.getByTestId('bar-dismiss-unused-btn').click()
    await expect(bar).toHaveCount(0)
    await expect(dot).toHaveCount(0)
    const s2 = shot('2-dopo-x'); if (s2) await page.screenshot(s2)

    // Resta chiuso dopo il ricaricamento (preferenza salvata sul server).
    await page.reload()
    await expect(page.getByTestId('lesson-actions')).toBeVisible()
    await expect(bar).toHaveCount(0)
    await expect(dot).toHaveCount(0)

    const panel = await openLessonDetails(page)
    const panelBar = panel.locator('[data-testid=lesson-update-bar][data-state=new]')
    await expect(panelBar).toContainText('Fonti nuove non ancora usate')
    await expect(panelBar.getByTestId('bar-update-main-btn')).toBeVisible()
    await expect(panelBar.getByTestId('bar-dismiss-unused-btn')).toHaveCount(0)
    // In cima al pannello: prima delle fonti.
    const barBox = (await panelBar.boundingBox())!
    const sourcesBox = (await panel.getByTestId(`source-row-${fresh.id}`).boundingBox())!
    expect(barBox.y).toBeLessThan(sourcesBox.y)
    const s3 = shot('3-pannello-dettagli'); if (s3) await page.screenshot(s3)

    // Tooltip dell'app sul pallino «Non ancora usata».
    await panel.getByTestId(`source-row-${fresh.id}`).getByTestId('source-unused-dot').hover()
    await expect(page.getByRole('tooltip')).toContainText('Non ancora usata')
    const s4 = shot('4-tooltip-pallino'); if (s4) await page.screenshot(s4)

    // Tooltip della stellina della fonte principale.
    await page.mouse.move(0, 0)
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await panel.getByTestId('star-primary').first().hover()
    await expect(page.getByRole('tooltip')).toContainText('Fonte principale')
    const s5 = shot('5-tooltip-stellina'); if (s5) await page.screenshot(s5)

    // Aggiorna dal pannello: l'avviso sparisce ovunque e la versione precedente resta recuperabile.
    await page.mouse.move(0, 0)
    await panelBar.getByTestId('bar-update-main-btn').click()
    await panelBar.getByTestId('bar-extend-btn').click()
    const done = page.locator('[data-testid=lesson-update-bar][data-state=done]')
    await expect(done).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid=lesson-update-bar][data-state=new]')).toHaveCount(0)
    await expect(panel.getByTestId(`source-row-${fresh.id}`).getByTestId('source-unused-dot')).toHaveCount(0)
    const s6 = shot('6-dopo-aggiorna'); if (s6) await page.screenshot(s6)
    await done.getByTestId('bar-undo-btn').click()
    await expect(panel.getByTestId(`source-row-${fresh.id}`).getByTestId('source-unused-dot')).toBeVisible({ timeout: 30_000 })
    await expect(panelBar).toContainText('Fonti nuove non ancora usate')
  } finally {
    await page.request.delete(`${url}/${fresh.id}`, { headers: authHeaders() })
    await page.request.delete(`/api/v1/preferences/lesson.unused-dismissed.${lesson.id}`, { headers: authHeaders() })
  }
})
