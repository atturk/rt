import { expect } from '@playwright/test'

import { apiGet, loginLink, loginViaLink, test } from './support'

// Il tablet passa da un proxy, come con Tailscale: per RT non è il computer su cui gira.
test('Tablet: propone la lavagna della lezione aperta sul computer', async ({ page, browser }) => {
  await loginViaLink(page)
  const [lesson, other] = await apiGet<{ id: number; titolo: string; argomenti: string; materia: string }[]>(page.request, '/lessons').then((all) => [...all].sort((a) => (a.materia === 'STUDIO' ? -1 : 1)))
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, extraHTTPHeaders: { 'X-Forwarded-For': '100.64.0.3' } })
  try {
    const tablet = await context.newPage()
    await tablet.goto(await loginLink(page.request))
    await expect(tablet).toHaveURL(/\/$/)
    const card = tablet.getByTestId('computer-lesson')
    await expect(card).toHaveCount(0)

    // Compare da sola appena sul computer si apre la lezione, e sparisce quando se ne esce.
    await page.goto(`/studio/lezione/${lesson.id}`)
    await expect(card).toContainText(lesson.titolo || lesson.argomenti)
    await page.goto('/')
    await expect(card).toHaveCount(0)

    await page.goto(`/studio/lezione/${lesson.id}`)
    await card.getByRole('button', { name: 'Apri la lavagna' }).click()
    await expect(tablet).toHaveURL(new RegExp(`/lavagna/${lesson.id}$`))
    await expect(tablet.getByTestId('board-status')).toHaveAttribute('data-status', 'online', { timeout: 20_000 })
    await expect(card).toHaveCount(0)
    await expect(page.getByTestId('computer-lesson')).toHaveCount(0)

    // Sul computer si cambia lezione: avvisa, sparisce se si torna indietro, e cambia lavagna solo se lo si chiede.
    await page.goto(`/lezioni/${other.id}`)
    await expect(card).toContainText('Ora sul computer')
    await page.goto(`/studio/lezione/${lesson.id}`)
    await expect(card).toHaveCount(0)
    await expect(tablet).toHaveURL(new RegExp(`/lavagna/${lesson.id}$`))
    await page.goto(`/lezioni/${other.id}`)
    await card.getByRole('button', { name: 'Cambia lavagna' }).click()
    await expect(tablet).toHaveURL(new RegExp(`/lavagna/${other.id}$`))
    await expect(tablet.getByTestId('board-status')).toHaveAttribute('data-status', 'online', { timeout: 20_000 })
  } finally {
    await context.close()
  }
})
