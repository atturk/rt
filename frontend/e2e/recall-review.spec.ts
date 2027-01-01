import AxeBuilder from '@axe-core/playwright'
import { expect } from '@playwright/test'

import { apiGet, authHeaders, loginViaLink, test } from './support'

type Job = { id: string; type: string; state: string }

test('riepilogo facoltativo con quiz, risposta a voce, vasta e rilettura di un paragrafo rinominato', async ({ page }) => {
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=RIEPILOGO%20RIPASSO')
  const path = `/lessons/${lesson.id}`
  const headers = authHeaders()
  await loginViaLink(page)
  await page.goto('/domande?impostazioni=1')
  const preference = page.getByRole('switch', { name: 'Riepilogo a fine ripasso' })
  await expect(preference).not.toBeChecked()
  await preference.click()
  await expect.poll(async () => (await apiGet<Record<string, unknown>>(page.request, '/preferences'))['recall.riepilogo-finale']).toBe(true)
  expect((await page.request.put('/api/v1/preferences/study.rsvp', { headers, data: { irlen: 'menta' } })).ok()).toBe(true)

  const keys = ['recall_000001', 'recall_000002', 'recall_000003'].map(id => `${lesson.id}:${id}`)
  await page.goto(`/domande?domande=${keys.join(',')}`)
  const question = page.getByTestId('recall-question')
  await expect(question).toBeVisible()
  // L'ordine è mescolato: «Salta» rimanda in fondo finché non tocca alla domanda voluta.
  const reach = async (id: string) => {
    for (let i = 0; i < 3 && await question.getAttribute('data-question-id') !== id; i++) {
      const current = (await question.getAttribute('data-question-id'))!
      await page.getByRole('button', { name: 'Salta la domanda' }).click()
      await expect(question).not.toHaveAttribute('data-question-id', current)
    }
    await expect(question).toHaveAttribute('data-question-id', id)
  }
  await reach('recall_000002')
  // Il worker mock salva una risposta vocale con lo stesso percorso usato per gli allegati del bot.
  const voice = await page.request.post(`/api/v1${path}/recall/answer-voice`, {
    headers,
    multipart: {
      question_id: 'recall_000002',
      mock: 'true',
      audio: { name: 'risposta.wav', mimeType: 'audio/wav', buffer: Buffer.from('Registrazione di prova') },
    },
  })
  expect(voice.ok(), await voice.text()).toBe(true)
  const { job_id: voiceJob } = await voice.json()
  await expect.poll(async () => (await apiGet<Job>(page.request, `/jobs/${voiceJob}`)).state).toBe('succeeded')
  await page.reload()
  await expect(question.getByTestId('recall-result-card')).toContainText('Risposta parziale.')
  await page.getByTestId('recall-followup-skip').click()
  await expect(page.getByTestId('recall-followup-box')).toBeHidden()

  await page.getByRole('button', { name: 'Prossima', exact: true }).click()
  await expect(question).not.toHaveAttribute('data-question-id', 'recall_000002')
  await reach('recall_000003')
  await question.getByRole('button', { name: 'Non lo so' }).click()
  await expect(question.getByTestId('vasta-final-grade')).toHaveText('Insufficiente')

  await page.getByRole('button', { name: 'Prossima', exact: true }).click()
  await expect(question).toHaveAttribute('data-question-id', 'recall_000001')
  await question.getByRole('button', { name: /^B\./ }).click()
  await expect(question.getByTestId('recall-result-card')).toBeVisible()

  const savedDocument = await apiGet<{ markdown: string }>(page.request, `${path}/document`)
  const newTitle = 'Formule e collegamenti'
  const markdown = savedDocument.markdown.replace(/^(### 1\.1 )[^\n]+/m, `$1${newTitle}`)
  expect(markdown).not.toBe(savedDocument.markdown)
  const edited = await page.request.put(`/api/v1${path}/document/draft`, { headers, data: { markdown } })
  expect(edited.ok(), await edited.text()).toBe(true)

  const recallRequests: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.includes('/recall/') && (request.method() !== 'GET' || url.pathname.endsWith('/next'))) {
      recallRequests.push(url.pathname)
    }
  })

  await page.getByRole('button', { name: 'Fine', exact: true }).click()
  const summary = page.getByRole('heading', { name: 'Punti da rivedere' })
  await expect(summary).toBeVisible()
  const first = page.getByRole('article').filter({ has: page.getByRole('heading', { name: `1.1 ${newTitle}` }) })
  await expect(first.getByText('Quale simbolo compare nella formula?')).toBeVisible()
  await expect(first.getByText('La formula contiene z.')).toBeVisible()
  await expect(first.getByText('Risposta a voce')).toBeVisible()
  await expect(first.getByText('Correttezza 75%')).toBeVisible()
  await expect(first.getByText('Insufficiente')).toBeVisible()
  const second = page.getByRole('article').filter({ has: page.getByRole('heading', { name: /^1\.2 / }) })
  await expect(second.getByText('Descrivi le due unità e collegale.')).toBeVisible()
  await expect(second.getByText('Dubbi sul testo')).toBeVisible()
  await expect(second.getByText('Il passaggio nell’audio è poco chiaro.')).toBeVisible()

  for (const [width, theme] of [[1280, 'chiaro'], [390, 'scuro']] as const) {
    await page.setViewportSize({ width, height: 844 })
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme === 'scuro')
    // I colori sfumano da un tema all'altro: il contrasto si misura a transizioni finite.
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter(a => a instanceof CSSTransition).length)).toBe(0)
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])

    await first.getByRole('link', { name: `Rileggi il paragrafo 1.1 ${newTitle}` }).click()
    await expect(page.getByRole('heading', { name: `1.1 ${newTitle}` })).toBeVisible()
    await expect(page.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.1')
    await expect(page.locator('.rt-layout')).toHaveAttribute('data-tint', 'menta')
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])
    await page.goBack()
    await expect(summary).toBeVisible()
    await page.goForward()
    await expect(page.getByTestId('study-text')).toBeVisible()
    await page.getByRole('button', { name: 'Torna al riepilogo' }).click()
    await expect(summary).toBeVisible()
  }
  await page.getByRole('button', { name: 'Torna al ripasso', exact: true }).last().click()
  await expect(question).toHaveAttribute('data-question-id', 'recall_000001')
  await expect(question.getByTestId('recall-result-card')).toBeVisible()
  expect(recallRequests).toEqual([])
  const jobs = await apiGet<Job[]>(page.request, `/jobs?lesson_id=${lesson.id}`)
  expect(jobs.filter(job => /^recall_(batch|generate|refill|regenerate|vasta_split)$/.test(job.type))).toEqual([])

  await page.getByRole('button', { name: 'Termina', exact: true }).click()
  await page.getByRole('button', { name: 'Chiudi ripasso', exact: true }).click()
  await expect(page).toHaveURL('/')
})
