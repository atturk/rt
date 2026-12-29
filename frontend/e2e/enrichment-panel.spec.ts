import { expect } from '@playwright/test'
import { apiGet, loginViaLink, test } from './support'

for (const width of [1280, 390]) {
  test(`Arricchimento a ${width} px: i comandi restano fermi durante le letture`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await loginViaLink(page)
    const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=BIOCHIMICA')
    const path = `/api/v1/lessons/${lesson.id}`
    let releaseImages!: () => void
    const waitingForImages = new Promise<void>((resolve) => { releaseImages = resolve })
    await page.route(`**${path}/images`, async (route) => {
      await waitingForImages
      await route.fulfill({ json: { images: ['prova.png', 'seconda.png', 'terza.png'].map((name) => ({
        name, url: `${path}/prova.png`, descritta: true, in_assets: true, in_document: false,
      })) } })
    })
    await page.route(`**${path}/prova.png`, (route) => route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
    }))
    let ideasAvailable = false
    await page.route(`**${path}/enrichment`, (route) => ideasAvailable
      ? route.fulfill({ json: { elements: [], units: [] } })
      : route.fulfill({ status: 503, json: {} }))

    await page.goto(`/lezioni/${lesson.id}?panel=arricchimento`)
    const panel = page.getByTestId('lesson-panel')
    const add = panel.getByRole('button', { name: 'Aggiungi immagini (PDF o foto)' })
    const position = () => add.evaluate((el) => {
      const { x, y, height } = el.getBoundingClientRect()
      return { x, y: y + (el.closest('[data-testid="lesson-panel"]')?.scrollTop ?? 0), height }
    })
    await expect(panel.getByText('Caricamento dei media…')).toBeVisible()
    const alert = panel.getByRole('alert').filter({ hasText: 'Impossibile caricare le idee.' })
    await expect(alert).toBeVisible()
    const initial = await position()
    expect(initial.height).toBe(width === 1280 ? 34 : 44)
    if (width === 1280) {
      // I 24 rem includono il margine di 8 px a destra del pannello.
      expect(await panel.evaluate((el) => el.getBoundingClientRect().width + parseFloat(getComputedStyle(el).right))).toBe(384)
    }

    releaseImages()
    await expect(panel.getByTestId('media-cell-prova.png')).toBeVisible()
    expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await expect(alert.getByRole('button', { name: 'Riprova' })).toBeEnabled()
    ideasAvailable = true
    await Promise.all([
      page.waitForRequest(`**${path}/enrichment`),
      alert.getByRole('button', { name: 'Riprova' }).click(),
    ])
    await expect(panel.getByText('Nessuna idea.')).toBeVisible()
    const final = await position()
    expect(Math.abs(final.x - initial.x)).toBeLessThan(1)
    expect(Math.abs(final.y - initial.y)).toBeLessThan(1)
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
}
