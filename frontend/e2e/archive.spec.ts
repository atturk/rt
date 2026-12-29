import { expect } from '@playwright/test'
import { apiGet, authHeaders, loginViaLink, test, tinyPdf } from './support'

test('il divisore rispetta la larghezza disponibile e ritrova la misura al ritorno su desktop', async ({ page }) => {
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=BIOCHIMICA')
  const sources = `/api/v1/lessons/${lesson.id}/sources`
  const uploaded = await page.request.post(sources, {
    headers: authHeaders(),
    multipart: {
      tipo: 'materiale',
      file: { name: 'Archivio.pdf', mimeType: 'application/pdf', buffer: tinyPdf('Archivio: prova divisore') },
    },
  })
  expect(uploaded.ok(), await uploaded.text()).toBeTruthy()
  const { id, impronta } = await uploaded.json() as { id: string; impronta: string }

  try {
    await page.setViewportSize({ width: 1280, height: 844 })
    await loginViaLink(page)
    await page.goto(`/archivio?file=${impronta}`)
    const list = page.getByLabel("File dell'archivio")
    const panes = list.locator('..')
    const divider = page.getByRole('separator', { name: 'Larghezza del dettaglio' })
    await expect(divider).toHaveAttribute('aria-valuemin', '380')
    const max = await panes.evaluate(el => el.clientWidth - 300 - 16)
    await expect(divider).toHaveAttribute('aria-valuemax', String(max))

    await divider.focus()
    for (let i = 0; i < 10; i++) await divider.press('Shift+ArrowLeft')
    await expect(divider).toHaveAttribute('aria-valuenow', String(max))
    for (let i = 0; i < 10; i++) await divider.press('Shift+ArrowRight')
    await expect(divider).toHaveAttribute('aria-valuenow', '380')

    const box = (await divider.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(50, box.y + box.height / 2)
    await page.mouse.up()
    await expect(divider).toHaveAttribute('aria-valuenow', String(max))

    for (const width of [1280, 768, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      if (width === 1280) {
        await expect(divider).toHaveAttribute('aria-valuenow', String(max))
      } else {
        await expect(divider).toHaveCount(0)
        await expect(panes).toHaveCSS('flex-direction', 'column')
      }
      await expect.poll(() => panes.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
      const actions = page.getByRole('button', { name: 'Azioni sul file' })
      await expect(actions).toBeVisible()
      await actions.click()
      await expect(page.getByRole('menuitem', { name: 'Elimina file' })).toBeVisible()
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Aggiungi a una lezione…' }).click()
      const add = page.getByLabel('Aggiungi', { exact: true })
      const confirm = add.getByRole('button', { name: 'Aggiungi', exact: true })
      await confirm.scrollIntoViewIfNeeded()
      await expect(confirm).toBeInViewport()
      await add.getByRole('button', { name: 'Annulla' }).click()
    }

    await page.reload()
    await expect(divider).toHaveAttribute('aria-valuenow', String(max))
  } finally {
    await page.request.delete(`${sources}/${id}`, { headers: authHeaders() })
  }
})
