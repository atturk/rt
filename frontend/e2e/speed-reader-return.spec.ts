import { expect, type Page } from '@playwright/test'
import { test, apiGet, loginViaLink } from './support'

type Lesson = { id: number; materia: string }

async function getLesson(page: Page, materia: string) {
  const [l] = await apiGet<Lesson[]>(page.request, `/lessons?materia=${materia}`)
  return l
}

for (const zen of [false, true]) {
  test(`dalla lettura veloce si torna alla parola letta, centrata e segnata${zen ? ' (zen)' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 500 })
    await loginViaLink(page)
    const l = await getLesson(page, 'STUDIO')
    await page.goto(`/studio/lezione/${l.id}`)
    await expect(page.getByTestId('study-text')).toBeVisible()
    if (zen) {
      await page.keyboard.press('z')
      await expect(page.getByTestId('study')).toHaveAttribute('data-zen', 'true')
    }

    // Testo lungo: la parola letta deve finire fuori dalla prima schermata.
    await page.evaluate(() => {
      const p = document.querySelector('[data-testid=study-text] p')!
      for (let i = 0; i < 12; i++) p.after(p.cloneNode(true))
    })
    await page.keyboard.press('l')
    await expect(page.getByTestId('speed-reader')).toBeVisible()
    for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowRight')
    const word = (await page.getByTestId('speed-reader-word').textContent() ?? '').trim()
    await page.keyboard.press('l')
    await expect(page.getByTestId('speed-reader')).toBeHidden()

    const mark = page.getByTestId('study-return-mark')
    await expect(mark).toBeVisible()
    const box = (await mark.boundingBox())!
    // Il riquadro sta sopra la parola letta…
    const under = await page.evaluate(({ x, y }) => {
      const pos = document.caretPositionFromPoint?.(x, y)
      const node = pos?.offsetNode
      if (!node || node.nodeType !== Node.TEXT_NODE) return ''
      const text = node.textContent ?? ''
      const at = pos.offset
      const start = text.slice(0, at).search(/\S+$/)
      const end = at + (text.slice(at).match(/^\S*/)?.[0].length ?? 0)
      return text.slice(start < 0 ? at : start, end)
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
    expect(under).toContain(word.replace(/[.,;:!?)]+$/, ''))
    // …a metà finestra.
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    expect(Math.abs(box.y + box.height / 2 - 250)).toBeLessThan(40)
    await expect(mark).toBeHidden({ timeout: 4000 })
  })
}
