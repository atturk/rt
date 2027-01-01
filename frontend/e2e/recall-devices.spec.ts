import { expect } from '@playwright/test'

import { apiGet, loginLink, loginViaLink, test } from './support'

test('Ripasso cominciato sul computer: il tablet riprende da lì e avanza insieme', async ({ page, browser }) => {
  await loginViaLink(page)
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=RIEPILOGO%20RIPASSO')
  const keys = ['recall_000001', 'recall_000002', 'recall_000003'].map(id => `${lesson.id}:${id}`)
  await page.goto(`/domande?domande=${keys.join(',')}`)
  const question = page.getByTestId('recall-question')
  const id = (locator = question) => locator.getAttribute('data-question-id')
  await expect(question).toBeVisible()

  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true })
  try {
    const tablet = await context.newPage()
    await tablet.goto(await loginLink(page.request))
    await expect(tablet).toHaveURL(/\/$/)
    await tablet.goto('/domande')
    const other = tablet.getByTestId('recall-question')
    await expect(other).toHaveAttribute('data-question-id', (await id())!)

    // Le domande scelte e i salti arrivano da soli.
    for (let i = 0; i < 3 && await id() !== 'recall_000001'; i++) {
      const before = (await id())!
      await page.getByRole('button', { name: 'Salta la domanda' }).click()
      await expect(question).not.toHaveAttribute('data-question-id', before)
      await expect(other).toHaveAttribute('data-question-id', (await id())!)
    }
    await question.getByRole('button', { name: /^B\./ }).click()
    await expect(question.getByTestId('recall-result-card')).toBeVisible()
    await expect(other).not.toHaveAttribute('data-question-id', 'recall_000001')
    await expect(tablet.getByTestId('questions-count')).toHaveText('2 da fare')

    // Una risposta cominciata sul tablet resta, anche se il computer va avanti.
    const writing = (await id(other))!
    await other.getByRole('textbox').fill('Una risposta a metà')
    await page.getByRole('button', { name: 'Prossima', exact: true }).click()
    await expect(question).toHaveAttribute('data-question-id', writing)
    await page.getByRole('button', { name: 'Salta la domanda' }).click()
    await expect(question).not.toHaveAttribute('data-question-id', writing)
    await expect(page.getByTestId('questions-count')).toHaveText('1 da fare')
    await expect(other).toHaveAttribute('data-question-id', writing)
    await expect(other.getByRole('textbox')).toHaveValue('Una risposta a metà')

    // Dal tablet al computer.
    await other.getByRole('textbox').fill('')
    await tablet.getByRole('button', { name: 'Termina', exact: true }).click()
  } finally {
    await context.close()
  }
  await page.getByRole('button', { name: 'Termina', exact: true }).click()
  await expect(page).toHaveURL('/')
})
