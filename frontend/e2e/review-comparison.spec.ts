import AxeBuilder from '@axe-core/playwright'
import { expect, type Locator, type Page } from '@playwright/test'

import type { Schemas } from '../src/api/client'
import { apiGet, loginViaLink, test } from './support'

async function checkComparisonAccessibility(page: Page) {
  const result = await new AxeBuilder({ page }).include('dialog[open]').withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) }))).toEqual([])
}

async function expectRenderedPage(source: Locator, page: number, fingerprint: string) {
  const image = source.getByRole('img', { name: `Pagina ${page}`, exact: true })
  await expect(image).toHaveAttribute('src', new RegExp(`/archive/${fingerprint}/pages/${page}\\.png`))
  await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
}

for (const theme of ['light', 'dark'] as const) {
  test(`confronto facoltativo di Verifica con pagine sincronizzate (${theme === 'dark' ? 'scuro' : 'chiaro'})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=VERIFICA%20CONFRONTO')
    const { sources } = await apiGet<{ sources: { tipo: string; impronta: string }[] }>(page.request, `/lessons/${lesson.id}/sources`)
    const material = sources.find(item => item.tipo === 'materiale')!
    const { items: issues } = await apiGet<Schemas['IssueList']>(page.request, `/lessons/${lesson.id}/issues?status=all`)
    expect(issues).toHaveLength(3)

    const previews: string[] = []
    page.on('request', request => {
      if (request.url().includes(`/archive/${material.impronta}/pages/`)) previews.push(request.url())
    })
    await page.setViewportSize({ width: 1280, height: 844 })
    await loginViaLink(page)
    await page.goto(`/lezioni/${lesson.id}?panel=verifica&ordine=cronologico&issue=${issues[0].issue.id}`)
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/)
    const review = page.getByTestId('lesson-review-panel')
    const launch = review.getByRole('button', { name: 'Confronta testo e fonte' })
    const dialog = page.getByRole('dialog', { name: 'Confronta testo e fonte' })
    const text = dialog.getByRole('region', { name: 'Testo della segnalazione' })
    const source = dialog.getByRole('region', { name: 'Fonte della segnalazione' })
    const next = dialog.getByRole('button', { name: 'Segnalazione successiva' })
    const previous = dialog.getByRole('button', { name: 'Segnalazione precedente' })
    await expect(review.getByTestId('issue-detail')).toContainText('[Fonte: Dispensa confronto.pdf, pag. 1]')
    await expect(dialog).toHaveCount(0)
    expect(previews).toEqual([])

    await launch.press('Enter')
    await expect(dialog.getByRole('button', { name: 'Chiudi', exact: true })).toBeFocused()
    await expect(text).toContainText('Passaggio 1')
    await expectRenderedPage(source, 1, material.impronta)
    const textBox = (await text.boundingBox())!
    const sourceBox = (await source.boundingBox())!
    expect(sourceBox.y).toBe(textBox.y)
    expect(sourceBox.x).toBeGreaterThan(textBox.x + textBox.width)
    await checkComparisonAccessibility(page)

    await next.click()
    await expect(next).toBeFocused()
    await expect(text).toContainText('Passaggio 2')
    await expectRenderedPage(source, 2, material.impronta)
    await next.press('Enter')
    await expect(text).toContainText('Passaggio 3')
    await expect(source).toContainText('Pagina della fonte non individuata.')
    await expect(source.getByRole('img')).toHaveCount(0)
    await previous.click()
    await expectRenderedPage(source, 2, material.impronta)

    await page.setViewportSize({ width: 390, height: 844 })
    await expect(source).toHaveCount(0)
    await expect(text).toContainText('Passaggio 2')
    await text.evaluate(node => { node.scrollTop = 180 })
    expect(await text.evaluate(node => node.scrollTop)).toBe(180)
    const showSource = dialog.getByRole('button', { name: 'Mostra la fonte' })
    await expect(showSource).toHaveCSS('height', '44px')
    await showSource.press('Enter')
    await expect(dialog.getByRole('button', { name: 'Torna al testo' })).toBeFocused()
    await expect(text).toHaveCount(0)
    await expectRenderedPage(source, 2, material.impronta)
    await page.setViewportSize({ width: 844, height: 390 })
    await expectRenderedPage(source, 2, material.impronta)
    await page.setViewportSize({ width: 932, height: 430 })
    await expect(previous).toBeFocused()
    await expect(text).toContainText('Passaggio 2')
    await expectRenderedPage(source, 2, material.impronta)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
    await dialog.getByRole('button', { name: 'Torna al testo' }).press('Enter')
    await expect(dialog.getByRole('button', { name: 'Mostra la fonte' })).toBeFocused()
    await expect(text).toContainText('Passaggio 2')
    expect(await text.evaluate(node => node.scrollTop)).toBe(180)
    await checkComparisonAccessibility(page)

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(launch).toBeFocused()
    await expect(review.getByTestId('issue-detail')).toContainText('slide 2: seconda pagina')
    expect(new URL(page.url()).searchParams.get('issue')).toBe(issues[1].issue.id)
    await page.reload()
    await expect(launch).toBeVisible()
    await expect(dialog).toHaveCount(0)
  })
}
