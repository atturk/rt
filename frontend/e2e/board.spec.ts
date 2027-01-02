import { connect, createServer, type Server, type Socket } from 'node:net'

import { expect, type Page } from '@playwright/test'

import { apiGet, authHeaders, loginViaLink, serverState, test } from './support'

// Lavagna della lezione: Excalidraw corretta per RT (scripts/excalidraw-rt.ts) dentro lo Studio e nella
// pagina a tutto schermo per gli altri dispositivi. Si controlla sempre quello che arriva al computer (GET /board).

type Item = { id: string; type: string; x: number; y: number; width: number; height: number; isDeleted: boolean; groupIds: string[]; crop?: { width: number } | null; strokeWidth: number; link?: string | null }
type Scene = { elements: Item[]; background: string | null }

let lessonId = 0
let images: string[] = []

const scene = async (page: Page) => (await apiGet<Scene>(page.request, `/lessons/${lessonId}/board`)).elements.filter((e) => !e.isDeleted)
const only = async (page: Page, type: string) => (await scene(page)).filter((e) => e.type === type)

/** Immagine PNG vera, colorata, creata nella pagina. */
const png = async (page: Page, width: number, height: number, color: string) => Buffer.from(await page.evaluate(([w, h, c]) => {
  const canvas = document.createElement('canvas')
  canvas.width = Number(w)
  canvas.height = Number(h)
  const context = canvas.getContext('2d')!
  context.fillStyle = String(c)
  context.fillRect(0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png').split(',')[1]
}, [width, height, color] as const), 'base64')

async function openStudio(page: Page) {
  await page.goto(`/studio/lezione/${lessonId}`)
  await expect(page.getByTestId('study-text')).toBeVisible()
  await page.getByTestId('study-split-toggle').click()
  await page.getByTestId('study-scope-board').click()
  await ready(page)
}
async function ready(page: Page) {
  await expect(page.locator('.excalidraw canvas.interactive')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('board-status')).toHaveAttribute('data-status', 'online')
}
const tool = (page: Page, name: string) => page.getByTestId('board').locator('label.ToolIcon', { has: page.getByTestId(`toolbar-${name}`) })

/** Dal foglio allo schermo. */
async function at(page: Page, x: number, y: number) {
  const box = (await page.locator('.excalidraw canvas.interactive').boundingBox())!
  const view = await page.evaluate((id) => JSON.parse(localStorage.getItem(`rt-device:lavagna-vista:${id}`) ?? 'null') as { scrollX: number; scrollY: number; zoom: number } | null, lessonId)
  const { scrollX, scrollY, zoom } = view ?? { scrollX: 0, scrollY: 0, zoom: 1 }
  return [box.x + (x + scrollX) * zoom, box.y + (y + scrollY) * zoom] as const
}
async function drag(page: Page, from: readonly [number, number], to: readonly [number, number]) {
  await page.mouse.move(...(await at(page, ...from)))
  await page.mouse.down()
  await page.mouse.move(...(await at(page, ...to)), { steps: 8 })
  await page.mouse.up()
}
async function addImages(page: Page, scope: string, count: 'tutte' | 1) {
  await tool(page, 'image').click()
  await page.getByTestId('board-image-menu').getByRole('menuitem', { name: scope }).click()
  const picker = page.getByTestId('board-media-picker')
  if (count === 'tutte') await picker.getByRole('button', { name: 'Seleziona tutte' }).click()
  else await picker.locator('.rt-board-thumbs button').first().click()
  await page.getByTestId('board-media-add').click()
  await expect(picker).toHaveCount(0)
}

test.beforeEach(async ({ page }) => {
  await loginViaLink(page)
  if (!lessonId) {
    const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=STUDIO')
    lessonId = lesson.id
  }
  for (const [i, color] of (['#ffd8a8', '#a5d8ff', '#b2f2bb'] as const).entries()) {
    const response = await page.request.post(`/api/v1/lessons/${lessonId}/media/images`, {
      headers: authHeaders(), multipart: { file: { name: `lavagna-${i}.png`, mimeType: 'image/png', buffer: await png(page, 300 + i * 40, 200, color) } },
    })
    expect(response.ok()).toBeTruthy()
    images.push(((await response.json()) as { name: string }).name)
  }
})
test.afterEach(async ({ page }) => {
  await page.goto('about:blank')
  // La lavagna torna vuota e la lezione senza immagini, per gli altri test.
  const { elements } = await apiGet<{ elements: (Item & { version: number; versionNonce: number })[] }>(page.request, `/lessons/${lessonId}/board`)
  await page.request.post(`/api/v1/lessons/${lessonId}/board`, { headers: authHeaders(), data: {
    client: 'pulizia', elements: elements.map((e) => ({ ...e, isDeleted: true, version: e.version + 1 })),
  } })
  const removed = await page.request.post(`/api/v1/lessons/${lessonId}/media/delete`, { headers: authHeaders(), data: { names: images } })
  expect(removed.ok()).toBeTruthy()
  images = []
})

test('Lavagna: due schermi in sincronia, ricarica e niente richieste fuori dal computer', async ({ page, context }) => {
  const outside: string[] = []
  context.on('request', (request) => { if (/^https?:/.test(request.url()) && !request.url().startsWith(serverState().base_url)) outside.push(request.url()) })
  await openStudio(page)
  const tablet = await context.newPage()
  await tablet.goto(`/lavagna/${lessonId}`)
  await ready(tablet)
  await expect(tablet.getByTestId('board-status')).toHaveAttribute('data-devices', '2')

  await tool(page, 'freedraw').click()
  await drag(page, [250, 120], [420, 200])
  await expect.poll(async () => (await only(page, 'freedraw')).map((e) => e.strokeWidth)).toEqual([0.5])
  // L'altro schermo ce l'ha già: lo seleziona e lo elimina.
  await tablet.bringToFront()
  await tablet.waitForTimeout(400)
  await tablet.locator('.excalidraw canvas.interactive').click({ position: { x: 700, y: 500 } })
  await tablet.keyboard.press('ControlOrMeta+a')
  await tablet.keyboard.press('Delete')
  await expect.poll(async () => (await scene(page)).length).toBe(0)

  // E viceversa; dopo la ricarica il disegno resta.
  await tool(tablet, 'rectangle').click()
  await drag(tablet, [300, 200], [500, 320])
  await expect.poll(async () => (await only(page, 'rectangle')).length).toBe(1)
  await page.bringToFront()
  await openStudio(page)
  await page.locator('.excalidraw canvas.interactive').click({ position: { x: 120, y: 200 } })
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await scene(page)).length).toBe(0)
  expect(outside).toEqual([])
})

test('Lavagna: più immagini in griglia senza sovrapporsi, un solo annulla', async ({ page }) => {
  await openStudio(page)
  await tool(page, 'image').click()
  const menu = page.getByTestId('board-image-menu')
  await expect(menu.getByRole('menuitem', { name: /Media dell'unità/ })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await addImages(page, 'Media della lezione', 'tutte')
  await expect.poll(async () => (await only(page, 'image')).length).toBe(3)
  const placed = await only(page, 'image')
  for (const a of placed) for (const b of placed) {
    if (a === b) continue
    expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBeTruthy()
  }
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await scene(page)).length).toBe(0)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(async () => (await scene(page)).length).toBe(3)
})

test('Lavagna: la scritta segue l’immagine, si stacca, la gomma non tocca l’immagine, ritaglio', async ({ page }) => {
  await openStudio(page)
  await page.getByTestId('board-full').click()
  // La vista si salva con un attimo di ritardo: at() deve leggere quella a tutto schermo.
  await expect.poll(async () => {
    const height = (await page.locator('.excalidraw canvas.interactive').boundingBox())!.height
    const saved = await page.evaluate((id) => (JSON.parse(localStorage.getItem(`rt-device:lavagna-vista:${id}`) ?? 'null') as { height?: number } | null)?.height, lessonId)
    return height > 400 && saved === height
  }).toBe(true)
  await addImages(page, 'Media della lezione', 1)
  await expect.poll(async () => (await only(page, 'image')).length).toBe(1)
  let [image] = await only(page, 'image')
  expect(image.groupIds).toHaveLength(1)
  const middle = () => [image.x + image.width / 2, image.y + image.height / 2] as const

  await tool(page, 'freedraw').click()
  await drag(page, [image.x + 60, image.y + 60], [image.x + 180, image.y + 90])
  await expect.poll(async () => (await only(page, 'freedraw'))[0]?.groupIds).toEqual(image.groupIds)
  const ink = (await only(page, 'freedraw'))[0]
  // Un secondo clic sullo strumento attivo torna al puntatore.
  await tool(page, 'freedraw').click()
  await expect(page.getByTestId('toolbar-selection')).toBeChecked()

  await drag(page, [middle()[0], image.y + 150], [middle()[0] + 80, image.y + 190])
  await expect.poll(async () => Math.round((await only(page, 'freedraw'))[0].x - ink.x)).toBeGreaterThan(60)
  const moved = (await only(page, 'image'))[0]
  expect(Math.abs((moved.x - image.x) - ((await only(page, 'freedraw'))[0].x - ink.x))).toBeLessThan(1)
  image = moved

  const bar = page.getByTestId('board-image-bar')
  await bar.getByRole('button', { name: 'Stacca le scritte' }).click()
  await expect.poll(async () => (await only(page, 'freedraw'))[0].groupIds).toEqual([])

  await tool(page, 'eraser').click()
  await drag(page, [image.x + 20, image.y + 75], [image.x + 260, image.y + 75])
  await expect.poll(async () => (await scene(page)).map((e) => e.type)).toEqual(['image'])

  await tool(page, 'selection').click()
  await page.mouse.click(...(await at(page, ...middle())))
  await bar.getByRole('button', { name: 'Ritaglia' }).click()
  await expect(bar).toHaveCount(0)
  await drag(page, [image.x + image.width, image.y + image.height], [image.x + image.width - 100, image.y + image.height - 60])
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await only(page, 'image'))[0].crop?.width ?? 0).toBeGreaterThan(0)
  expect((await only(page, 'image'))[0].width).toBeLessThan(image.width - 50)
})

test('Lavagna: menu, guida, pannello dello strumento e tasti dello Studio', async ({ page }) => {
  await openStudio(page)
  const board = page.getByTestId('board')
  await expect(board).toHaveAttribute('data-panel', 'closed')
  await tool(page, 'rectangle').click()
  await expect(board.locator('.App-menu__left')).toBeHidden()
  await page.getByTestId('board-panel-toggle').click()
  await expect(board).toHaveAttribute('data-panel', 'open')
  await expect(board.locator('.App-menu__left')).toBeVisible()
  await expect(board.getByText('Imprecisione')).toHaveCount(0)
  await tool(page, 'rectangle').click()
  await expect(board.locator('.App-menu__left')).toHaveCount(0)

  await page.getByTestId('main-menu-trigger').click()
  const items = await page.getByTestId('dropdown-menu').locator('button.dropdown-menu-item').allInnerTexts()
  expect(items.map((text) => text.split('\n')[0].trim())).toEqual(['Esporta immagine...', 'Cerca nella lavagna', 'Svuota la tela', 'Scorciatoie'])
  await expect(page.getByTestId('dropdown-menu').locator('a')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(board.locator('.default-sidebar-trigger')).toBeHidden()

  // I tasti dello Studio non scattano mentre si usa la lavagna.
  const before = page.url()
  await page.locator('.excalidraw canvas.interactive').click({ position: { x: 300, y: 200 } })
  for (const key of ['s', 'd', 'm', 'z', 'ArrowRight', '0']) await page.keyboard.press(key)
  expect(page.url()).toBe(before)
  await expect(page.getByTestId('study-whiteboard')).toBeVisible()
  await expect(page.locator('.excalidraw .sidebar')).toHaveCount(0)

  // A tutto schermo Esc dai pulsanti riduce, non chiude la vista divisa.
  await page.getByTestId('board-full').click()
  await expect(page.getByTestId('board-full')).toHaveAccessibleName('Riduci')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('board-full')).toHaveAccessibleName('Schermo intero')
  await expect(page.getByTestId('study-whiteboard')).toBeVisible()
})

test('Lavagna: un link di YouTube incollato diventa un video', async ({ page, context }) => {
  let referer = ''
  await context.route(/youtube/, (route) => { referer = route.request().headers().referer ?? ''; return route.fulfill({ contentType: 'text/html', body: '<p>video</p>' }) })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openStudio(page)
  await page.locator('.excalidraw canvas.interactive').click({ position: { x: 400, y: 200 } })
  await page.evaluate(() => navigator.clipboard.writeText('https://www.youtube.com/watch?v=dQw4w9WgXcQ'))
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(async () => (await only(page, 'embeddable')).map((e) => e.link)).toEqual(['https://www.youtube.com/watch?v=dQw4w9WgXcQ'])
  await expect.poll(() => referer).toBe(`${serverState().base_url}/`)
  await expect(page.locator('.excalidraw iframe')).toHaveAttribute('referrerpolicy', 'strict-origin')
})

test('Lavagna: dal pannello Arricchimento, anche a lavagna chiusa, con anteprima', async ({ page }) => {
  await page.goto(`/lezioni/${lessonId}`)
  await page.getByTestId('lesson-actions').getByRole('button', { name: 'Arricchimento' }).click()
  const preview = page.getByTestId('board-preview')
  await expect(preview).toBeVisible()
  await expect(preview.getByRole('img', { name: 'Anteprima della lavagna' })).toHaveCount(0)
  await page.locator(`[data-media-name="${images[0]}"], [data-image-name="${images[0]}"]`).first().click()
  await page.getByTestId('board-media-button').click()
  await expect.poll(async () => (await only(page, 'image')).length).toBe(1)
  await expect(preview.getByRole('img', { name: 'Anteprima della lavagna' })).toBeVisible()
  await preview.click()
  await expect(page).toHaveURL(new RegExp(`/lavagna/${lessonId}$`))
  await ready(page)
})

test('Lavagna: senza connessione avvisa, e quello che si scrive arriva anche se la pagina si chiude', async ({ page: again, context }) => {
  const page = await context.newPage()
  await page.goto(`/lavagna/${lessonId}`)
  await ready(page)
  await context.setOffline(true)
  await expect(page.getByTestId('board-offline')).toBeVisible()
  await tool(page, 'rectangle').click()
  await drag(page, [300, 300], [420, 380])
  const picture = await png(page, 200, 120, '#ffc9c9')
  await tool(page, 'image').click()
  await page.getByTestId('board-image-menu').locator('input[type=file]').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: picture })
  // Tornare sull'app con il computer irraggiungibile non deve chiudere la lavagna.
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
  await page.waitForTimeout(1500)
  await expect(page.getByTestId('board')).toBeVisible()
  await page.close()
  await context.setOffline(false)
  expect(await only(again, 'rectangle')).toHaveLength(0)
  await again.goto(`/lavagna/${lessonId}`)
  await ready(again)
  await expect(again.getByTestId('board-offline')).toHaveCount(0)
  await expect.poll(async () => (await only(again, 'rectangle')).length).toBe(1)
  const [image] = await only(again, 'image') as (Item & { fileId: string })[]
  expect((await again.request.get(`/api/v1/lessons/${lessonId}/board/files/${image.fileId}`)).ok()).toBeTruthy()
})

/** Il computer visto attraverso una porta che si può spegnere e riaccendere: le connessioni vengono rifiutate davvero. */
class Gate {
  port = 0
  private server: Server | null = null
  private sockets = new Set<Socket>()
  open() {
    return new Promise<void>((resolve) => {
      this.server = createServer((client) => {
        const api = connect(Number(new URL(serverState().base_url).port), '127.0.0.1')
        for (const socket of [client, api]) {
          this.sockets.add(socket)
          socket.on('error', () => undefined).on('close', () => { this.sockets.delete(socket); client.destroy(); api.destroy() })
        }
        client.pipe(api).pipe(client)
      }).listen(this.port, '127.0.0.1', () => { this.port = (this.server!.address() as { port: number }).port; resolve() })
    })
  }
  close() {
    const closed = new Promise((resolve) => this.server!.close(resolve))
    for (const socket of this.sockets) socket.destroy()
    return closed
  }
}

test('Lavagna: la scheda della lezione non arriva per un guasto di rete, la lavagna resta', async ({ page }) => {
  await page.route(`**/api/v1/lessons/${lessonId}`, (route) => route.abort())
  const failed = page.waitForEvent('requestfailed', (request) => request.url().endsWith(`/lessons/${lessonId}`))
  await page.goto(`/lavagna/${lessonId}`)
  await failed
  await ready(page)
  await page.waitForTimeout(3000)
  await expect(page.locator('.excalidraw canvas.interactive')).toBeVisible()
})

test('Lavagna: RT chiuso mentre si disegna, pagina chiusa, RT riaperto: arriva tutto', async ({ page: direct, context }) => {
  const gate = new Gate()
  await gate.open()
  const url = `http://127.0.0.1:${gate.port}/lavagna/${lessonId}`
  const page = await context.newPage()
  await page.goto(url)
  await ready(page)
  await gate.close()
  await expect(page.getByTestId('board-offline')).toBeVisible()
  let posts = 0
  page.on('request', (request) => { if (request.method() === 'POST') posts++ })
  for (const y of [200, 300, 400]) {
    await tool(page, 'rectangle').click()
    await drag(page, [300, y], [420, y + 60])
  }
  await page.waitForTimeout(3000)
  expect(posts).toBeLessThan(10)
  await page.close()
  expect(await only(direct, 'rectangle')).toHaveLength(0)
  await gate.open()
  const again = await context.newPage()
  await again.goto(url)
  await expect.poll(async () => (await only(direct, 'rectangle')).length).toBe(3)
  await again.close()
  await gate.close()
})

test('Lavagna: in zen niente barra sopra i comandi zen; stretta ha un\'isola piccola in basso', async ({ page }) => {
  await openStudio(page)
  const bar = page.getByTestId('study-whiteboard-bar')
  const pane = async () => (await page.getByTestId('study-whiteboard').boundingBox())!
  // Largo ma basso: il menu resta in alto a sinistra.
  await expect(page.locator('.App-bottom-bar')).toHaveCount(0)
  await page.getByTestId('study-text').click()
  await page.keyboard.press('z')
  await expect(page.getByTestId('zen-bar')).toBeAttached()
  await expect.poll(async () => (await bar.boundingBox())!.y - (await pane()).y).toBeGreaterThan(60)
  await page.getByTestId('image-viewer-split').click()
  const island = page.locator('.App-bottom-bar > .Island')
  await expect(island).toBeVisible()
  const [small, whole, buttons] = [(await island.boundingBox())!, await pane(), (await bar.boundingBox())!]
  expect(small.width).toBeLessThan(whole.width / 2)
  expect(small.x - whole.x).toBeLessThan(30)
  expect(buttons.y + buttons.height).toBeLessThanOrEqual(small.y)
  // Lontano dai disegni: il pulsante per tornarci sta al centro del foglio, non dell'isola.
  await tool(page, 'rectangle').click()
  await page.mouse.move(whole.x + 60, whole.y + 200)
  await page.mouse.down()
  await page.mouse.move(whole.x + 160, whole.y + 260, { steps: 4 })
  await page.mouse.up()
  await page.mouse.wheel(0, 4000)
  const back = page.locator('.scroll-back-to-content')
  await expect(back).toBeVisible()
  const center = (await back.boundingBox())!
  expect(Math.abs(center.x + center.width / 2 - whole.x - whole.width / 2)).toBeLessThan(3)
  await page.screenshot({ path: 'test-results/torna-stretta.png' })
  await back.click()
  await expect(back).toHaveCount(0)
  await page.getByTestId('board-full').click()
  await expect.poll(async () => (await bar.boundingBox())!.y).toBeLessThan(5)
  await page.getByTestId('board-full').click()
  await page.keyboard.press('z')
})

test('Lavagna: un tratto veloce della penna resta intero anche con punti intermedi fuori posto', async ({ page }) => {
  await openStudio(page)
  await tool(page, 'freedraw').click()
  const box = (await page.locator('.excalidraw canvas.interactive').boundingBox())!
  await page.evaluate(async ({ x, y }) => {
    const canvas = document.querySelector('.excalidraw canvas.interactive')!
    let clock = performance.now()
    const pen = (type: string, clientX: number, pressure: number, coalescedEvents: PointerEvent[] = []) => Object.defineProperty(new PointerEvent(type, {
      pointerId: 7, pointerType: 'pen', isPrimary: true, bubbles: true, cancelable: true, buttons: type === 'pointerup' ? 0 : 1, button: type === 'pointermove' ? -1 : 0,
      clientX, clientY: y, pressure, coalescedEvents,
    }), 'timeStamp', { value: clock += 4 })
    // Un puntatore simulato non si può catturare.
    Element.prototype.setPointerCapture = () => {}
    canvas.dispatchEvent(pen('pointerdown', x, 0.6))
    let before: PointerEvent[] = []
    for (let i = 0; i < 6; i++) {
      // Come Safari su iPad: ogni evento ripete i punti di quello prima. Più uno a pressione zero.
      const stale = i ? [...before, pen('pointermove', x + i * 48 - 12, 0)] : []
      const good = [12, 24, 36, 48].map((step) => pen('pointermove', x + i * 48 + step, 0.6))
      canvas.dispatchEvent(pen('pointermove', x + (i + 1) * 48, 0.6, [...stale, ...good]))
      before = good
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    }
    canvas.dispatchEvent(pen('pointerup', x + 288, 0))
  }, { x: box.x + box.width - 340, y: box.y + box.height / 2 })
  const stroke = async () => (await only(page, 'freedraw'))[0] as (Item & { points: [number, number][]; pressures: number[] }) | undefined
  await expect.poll(async () => (await stroke())?.points.length ?? 0).toBeGreaterThan(20)
  const ink = (await stroke())!
  expect(ink.points.every(([x], i) => !i || x >= ink.points[i - 1][0])).toBe(true)
  expect(ink.pressures.every((pressure) => pressure > 0)).toBe(true)
})

test('Lavagna in una scheda a parte: il riquadro si chiude e i media seguono l’unità dello Studio', async ({ page }) => {
  await openStudio(page)
  const [other] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('board-window').click()])
  await expect(page.getByTestId('study-whiteboard')).toHaveCount(0)
  await expect(other.getByTestId('board-page')).toBeVisible()
  await expect(other.locator('.excalidraw canvas.interactive')).toBeVisible()
  const refreshed = other.waitForResponse((response) => response.url().endsWith(`/lessons/${lessonId}/study`), { timeout: 15_000 })
  await page.getByTestId('study-text').click()
  await page.keyboard.press('ArrowRight')
  await refreshed
  await other.close()
})

test('Lavagna: la penna lascia aperto un cerchio non finito', async ({ page }) => {
  await openStudio(page)
  await tool(page, 'freedraw').click()
  const box = (await page.locator('.excalidraw canvas.interactive').boundingBox())!
  const [cx, cy] = [box.x + box.width - 200, box.y + box.height / 2]
  // Fra inizio e fine restano 6 pixel: Excalidraw originale sotto gli 8 chiude il tratto.
  const point = (k: number) => [cx + 40 * Math.sin(k * (2 * Math.PI - 0.15)), cy - 40 * Math.cos(k * (2 * Math.PI - 0.15))] as const
  await page.mouse.move(...point(0))
  await page.mouse.down()
  for (let i = 1; i <= 24; i++) await page.mouse.move(...point(i / 24))
  await page.mouse.up()
  const stroke = async () => (await only(page, 'freedraw'))[0] as (Item & { points: [number, number][]; lastCommittedPoint?: unknown }) | undefined
  // lastCommittedPoint arriva alzando la penna: prima il tratto non è finito.
  await expect.poll(async () => !!(await stroke())?.lastCommittedPoint).toBe(true)
  const { points } = (await stroke())!
  const gap = Math.hypot(points.at(-1)![0] - points[0][0], points.at(-1)![1] - points[0][1])
  expect(gap).toBeGreaterThan(4)
  expect(gap).toBeLessThan(8)
})

test('Lavagna in tema scuro: le foto restano coi loro colori anche dove manca context.filter (Safari, app del Mac)', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => { delete (CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>).filter })
  await openStudio(page)
  await tool(page, 'image').click()
  await page.getByTestId('board-image-menu').getByRole('menuitem', { name: 'Media della lezione' }).click()
  await page.getByTestId('board-media-picker').getByRole('button', { name: 'Seleziona tutte' }).click()
  await page.getByTestId('board-media-add').click()
  await expect.poll(async () => (await only(page, 'image')).length).toBeGreaterThan(2)
  await page.keyboard.press('Escape')
  // Colori come si vedono, con il filtro della pagina: cerco i tre colori delle foto, non i loro negativi.
  const near = async () => {
    const shot = (await page.locator('.excalidraw canvas.static').screenshot()).toString('base64')
    return page.evaluate(async (data) => {
      const image = new Image()
      image.src = `data:image/png;base64,${data}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      const { data: pixels } = context.getImageData(0, 0, canvas.width, canvas.height)
      const wanted = [[255, 216, 168], [165, 216, 255], [178, 242, 187]]
      const count = wanted.map(() => 0)
      for (let i = 0; i < pixels.length; i += 4) wanted.forEach((c, k) => { if (Math.hypot(pixels[i] - c[0], pixels[i + 1] - c[1], pixels[i + 2] - c[2]) < 45) count[k]++ })
      return count.every((n) => n > 1000) ? 'giusti' : count.join(' ')
    }, shot)
  }
  await expect.poll(near).toBe('giusti')
})
