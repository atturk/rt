import { expect, type Page } from '@playwright/test'

import { apiGet, authHeaders, loginViaLink, test } from './support'

// Lavagna flottante e stampe: la lavagna sta accanto al paragrafo, il testo le gira intorno e la stampa
// lascia nel testo un'immagine di quello che si vede.

type Stamp = { id: string; offset: number; side: string; width: number; height: number; image: string }
type Study = { units: { id: string; stamps: Stamp[] }[] }

let lessonId = 0
const stamps = async (page: Page) => (await apiGet<Study>(page.request, `/lessons/${lessonId}/study`)).units.flatMap((u) => u.stamps)
const drawings = async (page: Page) => (await apiGet<{ elements: { id: string; x: number; isDeleted: boolean; version: number; versionNonce: number }[] }>(page.request, `/lessons/${lessonId}/board`)).elements

const pip = (page: Page) => page.getByTestId('floating-board')
async function ready(page: Page) {
  await expect(pip(page).locator('.excalidraw canvas.interactive')).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(400)
}
async function openFloating(page: Page) {
  await page.goto(`/studio/lezione/${lessonId}`)
  await expect(page.getByTestId('study-text')).toBeVisible()
  await page.getByTestId('study-split-toggle').click()
  await page.getByTestId('study-scope-board').click()
  await page.getByTestId('board-float').click()
  await ready(page)
}
async function scribble(page: Page) {
  await page.getByTestId('float-freedraw').click()
  const box = (await pip(page).locator('canvas.interactive').boundingBox())!
  await page.mouse.move(box.x + 60, box.y + 60)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 60 + i * 14, box.y + 60 + (i % 2) * 40)
  await page.mouse.up()
  await expect.poll(async () => (await drawings(page)).filter((e) => !e.isDeleted).length).toBeGreaterThan(0)
}
/** Nessuna riga del testo passa sotto la lavagna o sotto una stampa. */
const covered = (page: Page, selector: string) => page.evaluate((target) => {
  const boxes = Array.from(document.querySelectorAll(target)).map((e) => e.getBoundingClientRect()).filter((r) => r.width)
  const walker = document.createTreeWalker(document.querySelector('[data-testid=study-text]')!, NodeFilter.SHOW_TEXT)
  const hit: string[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent!.trim() || node.parentElement!.closest('.rt-stamp, .rt-math-src, .rt-image-strip-slot')) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    for (const r of Array.from(range.getClientRects())) {
      if (boxes.some((b) => r.left < b.right - 1 && r.right > b.left + 1 && r.top + 6 < b.bottom && r.bottom - 6 > b.top)) hit.push(node.textContent!.slice(0, 40))
    }
  }
  return hit
}, selector)

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await loginViaLink(page)
  if (!lessonId) lessonId = (await apiGet<{ id: number }[]>(page.request, '/lessons?materia=STUDIO'))[0].id
})
test.afterEach(async ({ page }) => {
  await page.goto('about:blank')
  for (const stamp of await stamps(page)) await page.request.delete(`/api/v1/lessons/${lessonId}/stamps/${stamp.id}`, { headers: authHeaders() })
  const left = (await drawings(page)).filter((e) => !e.isDeleted).map((e) => ({ ...e, isDeleted: true, version: e.version + 1 }))
  if (left.length) await page.request.post(`/api/v1/lessons/${lessonId}/board`, { headers: authHeaders(), data: { client: 'pulizia-e2e', elements: left } })
  await page.request.delete('/api/v1/preferences/study.lavagna-flottante', { headers: authHeaders() })
})

test('la lavagna sta accanto al testo, si trascina e si richiama', async ({ page }) => {
  await openFloating(page)
  await expect(page.getByTestId('study')).not.toHaveAttribute('data-split-layout', /.+/)
  expect(await covered(page, '.rt-floating-board')).toEqual([])
  const before = (await pip(page).boundingBox())!
  const grip = (await page.getByTestId('float-grip').boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 10)
  await page.mouse.down()
  await page.mouse.move(grip.x - 330, grip.y - 60, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  const after = (await pip(page).boundingBox())!
  expect(after.x).toBeLessThan(before.x - 200)
  expect(await covered(page, '.rt-floating-board')).toEqual([])
  await page.screenshot({ path: 'test-results/pip-sinistra.png' })

  await page.getByTestId('float-close').click()
  await expect(pip(page)).toHaveCount(0)
  await expect(page.locator('.rt-board-slot')).toHaveCount(0)
  await page.keyboard.press('Shift+M')
  await ready(page)
  expect(Math.abs((await pip(page).boundingBox())!.x - after.x)).toBeLessThan(3)
})

test('stampa, modifica con disegni eliminati, togli e annulla', async ({ page }) => {
  await openFloating(page)
  await scribble(page)
  await page.getByTestId('float-stamp').click()
  const stamp = page.locator('.rt-stamp')
  await expect(stamp).toHaveCount(1)
  await page.waitForTimeout(400)
  const printed = (await stamp.boundingBox())!, board = (await pip(page).boundingBox())!
  expect(board.y).toBeGreaterThanOrEqual(printed.y + printed.height)
  expect(await covered(page, '.rt-floating-board, .rt-stamp-frame')).toEqual([])
  await page.screenshot({ path: 'test-results/stampa.png' })
  await page.getByTestId('float-close').click()
  const [saved] = await stamps(page)
  expect(saved.width).toBeGreaterThan(300)

  // I disegni spariscono dalla lavagna: la stampa li conserva.
  const gone = (await drawings(page)).map((e) => ({ ...e, isDeleted: true, version: e.version + 1 }))
  await page.request.post(`/api/v1/lessons/${lessonId}/board`, { headers: authHeaders(), data: { client: 'altro', elements: gone } })
  await page.reload()
  await expect(stamp).toHaveCount(1)
  const place = (await stamp.locator('.rt-stamp-frame').boundingBox())!
  await stamp.hover()
  await page.screenshot({ path: 'test-results/stampa-sola.png' })
  await page.getByTestId('stamp-edit').click()
  await ready(page)
  await expect(stamp).toBeHidden()
  const editing = (await pip(page).boundingBox())!
  expect(Math.abs(editing.x + 1 - place.x)).toBeLessThan(4)
  expect(Math.abs(editing.y - place.y)).toBeLessThan(12)
  await page.getByTestId('float-put-back').click()
  await expect.poll(async () => (await drawings(page)).filter((e) => !e.isDeleted).length).toBe(1)
  await page.screenshot({ path: 'test-results/modifica.png' })
  await page.getByTestId('float-stamp').click()
  await expect(pip(page)).toHaveCount(0)
  await expect(stamp).toBeVisible()
  const [updated] = await stamps(page)
  expect(updated.id).toBe(saved.id)
  expect(updated.offset).toBe(saved.offset)

  await stamp.hover()
  await page.getByTestId('stamp-remove').click()
  await expect(stamp).toHaveCount(0)
  await page.getByRole('button', { name: 'Annulla' }).click()
  await expect(stamp).toHaveCount(1)
})
