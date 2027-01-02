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
  for (const block of Array.from(document.querySelectorAll('[data-testid=study-text] :is(math[display=block], table, pre)'))) {
    const r = block.getBoundingClientRect()
    if (boxes.some((b) => r.left < b.right - 1 && r.right > b.left + 1 && r.top + 6 < b.bottom && r.bottom - 6 > b.top)) hit.push(block.tagName)
  }
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent!.trim() || node.parentElement!.closest('.rt-stamp, .rt-math-src, math, .rt-image-strip-slot')) continue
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

test('in zen la lavagna resta; lontana, il pulsante la riporta dove si legge', async ({ page }) => {
  await openFloating(page)
  await page.getByTestId('study-zen-btn').click()
  await expect(page.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  await expect(pip(page)).toBeVisible()
  expect(await covered(page, '.rt-floating-board')).toEqual([])
  await page.keyboard.press('z')
  await page.evaluate(() => { document.querySelector<HTMLElement>('[data-testid=study]')!.style.minHeight = '400vh' })
  await page.evaluate(() => window.scrollTo(0, 1500))
  const toggle = page.getByTestId('study-split-toggle')
  await expect(toggle).toHaveAttribute('data-far', 'true')
  await toggle.click()
  await expect(pip(page)).toBeInViewport({ ratio: 0.3 })
  await expect(toggle).not.toHaveAttribute('data-far', /.+/)
  await page.keyboard.press('Escape')
  await expect(pip(page)).toHaveCount(0)
})

test('elenchi, tabelle, codice e formule lunghe: niente finisce sotto la lavagna o viene tagliato', async ({ page }) => {
  const words = 'La valvola aortica separa il ventricolo sinistro dall\'aorta e si apre in sistole, quando la pressione supera quella del vaso. '
  const html = `<p>${words.repeat(3)}</p><ul><li>${words}</li><li>${words.repeat(2)}</li></ul>
<p>$$\\int_0^T \\Delta P(t)\\,dt = \\sum_{i=1}^{n} \\frac{\\rho v_i^2}{2} + \\frac{8 \\mu L Q}{\\pi r^4} + \\frac{1}{2}\\rho (v_2^2 - v_1^2) + \\rho g (h_2 - h_1)$$</p><p>${words.repeat(2)}</p><p>$$A = \\frac{Q}{v}$$</p>
<table><tbody><tr><td>Mitrale</td><td>due cuspidi</td><td>area da 4 a 6 centimetri quadrati</td><td>stenosi grave sotto 1,5</td></tr></tbody></table>
<blockquote><p>${words}</p></blockquote><pre><code>for valvola in cuore.valvole: print(valvola.nome, valvola.area_normale, valvola.stenosi)</code></pre>${`<p>${words.repeat(4)}</p>`.repeat(4)}`
  await page.route(/\/lessons\/\d+\/study$/, async (route) => {
    const response = await route.fetch()
    const body = await response.json() as { units: { html: string }[] }
    for (const unit of body.units) unit.html = html
    await route.fulfill({ response, json: body })
  })
  await openFloating(page)
  await expect(page.locator('[data-testid=study-text] math[display=block]')).toHaveCount(2)
  const squeezed = () => page.evaluate(() => {
    const root = document.querySelector('[data-testid=study-text]')!
    return Array.from(root.querySelectorAll('math[display=block], pre')).filter((e) => {
      const width = e.getBoundingClientRect().width
      return width < 60 || (e.scrollWidth - e.clientWidth > 2 && width < root.clientWidth - 2)
    }).map((e) => e.tagName)
  })
  for (const x of [620, 300, 90]) {
    for (let y = 140; y < 1500; y += 190) {
      await page.evaluate((top) => window.scrollTo(0, Math.max(0, top - 300)), y)
      const board = (await pip(page).boundingBox())!
      const scrolled = await page.evaluate(() => window.scrollY)
      // Il puntatore è finto: la lavagna può essere fuori dallo schermo.
      await page.getByTestId('float-grip').evaluate((handle, [dx, dy]) => {
        handle.setPointerCapture = () => undefined
        for (const [type, px, py] of [['pointerdown', 0, 0], ['pointermove', dx, dy], ['pointerup', dx, dy]] as const) {
          handle.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: px, clientY: py }))
        }
      }, [x - board.x, y - scrolled - board.y] as const)
      await page.waitForTimeout(220)
      expect(await covered(page, '.rt-floating-board'), `lavagna in ${x}, ${y}`).toEqual([])
      expect(await squeezed()).toEqual([])
    }
  }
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

test('senza più la versione scura né una foto, la stampa si vede, si modifica e si toglie', async ({ page }) => {
  await openFloating(page)
  await scribble(page)
  // Una foto il cui file non c'è più, accanto al tratto.
  const [stroke] = await drawings(page) as unknown as Record<string, unknown>[]
  const photo = { ...stroke, id: 'foto-persa', type: 'image', fileId: 'foto-persa', status: 'saved', scale: [1, 1], crop: null, width: 80, height: 60, index: 'a9' }
  await page.request.post(`/api/v1/lessons/${lessonId}/board`, { headers: authHeaders(), data: { client: 'altro', elements: [photo] } })
  await page.waitForTimeout(800)
  await page.getByTestId('float-stamp').click()
  const stamp = page.locator('.rt-stamp')
  await expect(stamp).toHaveCount(1)
  await page.getByTestId('float-close').click()
  await page.route(/\/board\/files\//, (route) => route.request().method() === 'GET' ? route.fulfill({ status: 404, body: '' }) : route.continue())
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/dark/)
  const dark = stamp.locator('img.rt-stamp-dark')
  await expect(dark).toBeVisible()
  await expect.poll(() => dark.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(100)
  await stamp.hover()
  await page.getByTestId('stamp-edit').click()
  await ready(page)
  await page.getByTestId('float-stamp').click()
  await expect(pip(page)).toHaveCount(0)
  await stamp.hover()
  await page.getByTestId('stamp-remove').click()
  await expect(stamp).toHaveCount(0)
  await page.getByRole('button', { name: 'Annulla' }).click()
  await expect(stamp).toHaveCount(1)
})

test('lasciata sopra una pila di stampe la lavagna scende sotto e resta in vista', async ({ page }) => {
  await openFloating(page)
  await scribble(page)
  for (let n = 1; n <= 3; n++) {
    await page.getByTestId('float-stamp').click()
    await expect(page.locator('.rt-stamp')).toHaveCount(n)
    await page.waitForTimeout(300)
  }
  // La lavagna sta sotto la terza stampa, mezza fuori dalla finestra.
  await pip(page).evaluate((e) => window.scrollBy(0, e.getBoundingClientRect().top - 720))
  await expect.poll(async () => (await pip(page).boundingBox())!.y).toBeGreaterThan(700)
  const last = (await page.locator('.rt-stamp-frame').last().boundingBox())!
  const grip = (await page.getByTestId('float-grip').boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 10)
  await page.mouse.down()
  await page.mouse.move(grip.x - 150, last.y - 100, { steps: 10 })
  await page.mouse.up()
  await expect(pip(page)).toBeInViewport({ ratio: 0.9 })
  await page.waitForTimeout(500)
  await expect(pip(page)).toBeInViewport({ ratio: 0.9 })
  expect(await covered(page, '.rt-floating-board, .rt-stamp-frame')).toEqual([])
})

test('lontano dai disegni, il pulsante per tornarci sta intero e al centro in basso', async ({ page }) => {
  await openFloating(page)
  await scribble(page)
  await page.getByTestId('float-selection').click()
  const sheet = (await pip(page).locator('canvas.interactive').boundingBox())!
  await page.mouse.move(sheet.x + sheet.width / 2, sheet.y + sheet.height / 2)
  await page.mouse.wheel(0, 3000)
  const back = pip(page).locator('.scroll-back-to-content')
  await expect(back).toBeVisible()
  const box = (await back.boundingBox())!, board = (await pip(page).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(board.x)
  expect(Math.abs(box.x + box.width / 2 - board.x - board.width / 2)).toBeLessThan(3)
  expect(box.y + box.height).toBeLessThanOrEqual(board.y + board.height)
  await page.screenshot({ path: 'test-results/torna-ai-disegni.png' })
  await back.click()
  await expect(back).toHaveCount(0)

  // Anche sul telefono: al centro del foglio e su una riga.
  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto(`/lavagna/${lessonId}`)
  const canvas = page.locator('.rt-board canvas.interactive')
  await expect(canvas).toBeVisible({ timeout: 20_000 })
  await page.mouse.move(195, 400)
  const phone = page.locator('.scroll-back-to-content')
  await expect(async () => {
    await page.mouse.wheel(0, 600)
    await expect(phone).toBeVisible({ timeout: 200 })
  }).toPass({ timeout: 10_000 })
  const [small, whole] = [(await phone.boundingBox())!, (await canvas.boundingBox())!]
  expect(Math.abs(small.x + small.width / 2 - whole.x - whole.width / 2)).toBeLessThan(3)
  expect(small.height).toBeLessThan(50)
  await phone.click()
  await expect(phone).toHaveCount(0)
})

test('la stampa di una foto rimpicciolita tiene le sue scritte leggibili', async ({ page }) => {
  // Una diapositiva con righe sottili, grande 2400 punti e larga poco nella lavagna.
  const slide = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2400
    canvas.height = 1350
    const context = canvas.getContext('2d')!
    context.fillStyle = '#f4f1ea'
    context.fillRect(0, 0, 2400, 1350)
    context.fillStyle = '#222'
    context.font = '44px sans-serif'
    for (let y = 120; y < 1300; y += 80) context.fillText('Sistolica, diastolica, media e differenziale: PAM = PAD + 1/3 PP, da GC e resistenze', 90, y)
    return canvas.toDataURL('image/jpeg', 0.95).split(',')[1]
  })
  await page.request.put(`/api/v1/lessons/${lessonId}/board/files/diapositiva-e2e`, { headers: authHeaders(), multipart: { file: { name: 'd.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(slide, 'base64') } } })
  await page.request.post(`/api/v1/lessons/${lessonId}/board`, { headers: authHeaders(), data: { client: 'altro', elements: [{
    id: 'diapositiva', type: 'image', x: 0, y: 0, width: 640, height: 360, angle: 0, strokeColor: 'transparent', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, index: 'a1', roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: Date.now(), link: null, locked: false, status: 'saved', fileId: 'diapositiva-e2e', scale: [1, 1], crop: null,
  }] } })
  await openFloating(page)
  await page.waitForTimeout(800)
  await page.getByTestId('float-stamp').click()
  const image = page.locator('.rt-stamp img.rt-stamp-light')
  await expect(image).toHaveCount(1)
  await expect.poll(() => image.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(2300)
  await expect(image).toHaveAttribute('src', /\.jpg$/)
  const bytes = await page.evaluate(async (src) => (await (await fetch(src)).blob()).size, (await image.getAttribute('src'))!)
  expect(bytes).toBeLessThan(6_000_000)
})

test('il visore mostra la stampa chiara o scura come nel testo', async ({ page }) => {
  await openFloating(page)
  await scribble(page)
  await page.getByTestId('float-stamp').click()
  await expect(page.locator('.rt-stamp')).toHaveCount(1)
  await page.getByTestId('float-close').click()
  const slide = page.locator('.rt-viewer-slide')
  const corner = () => slide.evaluate((img: HTMLImageElement) => {
    if (!img.complete || !img.naturalWidth) return 128 // sta cambiando versione
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    canvas.getContext('2d')!.drawImage(img, 0, 0, 20, 20, 0, 0, 1, 1)
    return canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data[0]
  })
  await page.locator('.rt-stamp-image').click()
  await expect.poll(corner).toBeGreaterThan(240)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(corner).toBeLessThan(40)
  await page.screenshot({ path: 'test-results/visore-scuro.png' })
})

test('una pagina fitta scritta a mano si stampa: i disegni passano il MB', async ({ page }) => {
  const strokes = Array.from({ length: 150 }, (_, i) => ({
    id: `riga-${i}`, type: 'freedraw', x: (i % 15) * 24, y: Math.floor(i / 15) * 24, width: 20, height: 20, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 0.5, strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null, seed: i + 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: Date.now(), link: null, locked: false, simulatePressure: false, lastCommittedPoint: null,
    points: Array.from({ length: 200 }, (_, n) => [10 + 9.123456789 * Math.cos(n / 9), 10 + 9.123456789 * Math.sin(n / 7)]), pressures: Array.from({ length: 200 }, (_, n) => 0.3 + n / 777),
  }))
  expect(JSON.stringify(strokes).length).toBeGreaterThan(1_400_000)
  await page.request.post(`/api/v1/lessons/${lessonId}/board`, { headers: authHeaders(), data: { client: 'altro', elements: strokes } })
  await openFloating(page)
  const drawn = async () => (await (await page.request.get(`/api/v1/lessons/${lessonId}/board`, { headers: authHeaders() })).json()).elements.filter((e: { id: string; isDeleted: boolean }) => e.id.startsWith('riga-') && !e.isDeleted).length
  // Se la stampa non riesce, i disegni restano sulla lavagna e si può riprovare.
  await page.route('**/stamps', (route) => route.request().method() === 'POST' ? route.fulfill({ status: 413, json: { error: { code: 'stamp_too_large', message: 'Troppi disegni in una stampa sola: inquadrane una parte.' } } }) : route.fallback())
  await page.getByTestId('float-stamp').click()
  await expect(page.getByText('Troppi disegni in una stampa sola')).toBeVisible()
  await expect(page.locator('.rt-stamp')).toHaveCount(0)
  expect(await drawn()).toBe(150)
  await page.unroute('**/stamps')
  await page.getByTestId('float-stamp').click()
  await expect(page.locator('.rt-stamp')).toHaveCount(1)
  expect(await drawn()).toBe(150)
})
