import { expect, type Page } from '@playwright/test'

import { test, apiGet, authHeaders, loginViaLink, answerAndSee, filterReview, reviewLesson } from './support'

// Pagina Domande: filtri, selezione che si accumula, ripasso che resta dopo la ricarica, registro
// delle risposte ed eliminazione.

type Lesson = { id: number; materia: string; phases: Record<string, string> }
type Overview = { questions: Record<string, Record<string, number>> }

async function openSession(page: Page) {
  await loginViaLink(page)
  const lessons = await apiGet<Lesson[]>(page.request, '/lessons')
  const lesson = lessons.find((l) => l.materia === 'BIOCHIMICA' && l.phases.rewrite === 'VALID')!
  const overview = await apiGet<Overview>(page.request, `/lessons/${lesson.id}/recall`)
  if ((overview.questions.quiz?.pending ?? 0) < 3) {
    const res = await page.request.post(`/api/v1/lessons/${lesson.id}/recall/generate`, { headers: authHeaders(), data: { qtype: 'quiz', mock: true } })
    expect(res.ok(), await res.text()).toBeTruthy()
    await expect.poll(async () => (await apiGet<Overview>(page.request, `/lessons/${lesson.id}/recall`)).questions.quiz?.pending ?? 0, { timeout: 30_000 }).toBeGreaterThan(overview.questions.quiz?.pending ?? 0)
  }
  await reviewLesson(page, lesson.id)
  return lesson
}

test('ripasso scelto dai filtri: resta dopo la ricarica, Termina torna alla lezione', async ({ page }) => {
  const lesson = await openSession(page)
  await filterReview(page, 'Quiz')
  const question = page.getByTestId('recall-question')
  const id = (await question.getAttribute('data-question-id'))!
  await page.reload()
  await expect(question).toHaveAttribute('data-question-id', id)
  // Anche cambiando pagina e tornando dalla barra.
  await page.getByRole('navigation', { name: 'Navigazione' }).getByRole('link', { name: 'Calendario' }).click()
  await page.getByRole('navigation', { name: 'Navigazione' }).getByRole('link', { name: 'Domande' }).click()
  await expect(question).toHaveAttribute('data-question-id', id)

  await reviewLesson(page, lesson.id, 'Quiz')
  await page.getByRole('button', { name: /^A\./ }).click()
  await expect(page.getByTestId('recall-result-card')).toBeVisible()
  await page.getByRole('button', { name: 'Termina' }).click()
  await expect(page).toHaveURL(new RegExp(`/lezioni/${lesson.id}$`))
})

test('selezione fra filtri diversi, registro delle risposte ed eliminazione con conferma', async ({ page }) => {
  const lesson = await openSession(page)
  const questions = (await bank(page, lesson.id)).questions
  await answerAndSee(page.request, lesson.id, questions[0].id)
  await page.goto(`/domande?lezioni=${lesson.id}&mostra=risposte`)
  const results = page.getByTestId('question-results')
  const seen = results.locator(`[data-question="${lesson.id}:${questions[0].id}"]`)
  await seen.getByRole('button', { name: /^Risposte date/ }).click()
  await expect(seen.getByTestId('answer-row').first()).toContainText('Non lo so')

  const search = page.getByLabel('Cerca domande')
  const top = (await search.boundingBox())!.y
  await page.getByRole('button', { name: 'Seleziona domande' }).click()
  expect((await search.boundingBox())!.y).toBe(top)
  await seen.getByRole('checkbox').click()
  await page.getByRole('radio', { name: 'Da porre', exact: true }).click()
  await expect(seen).toHaveCount(0)
  const other = results.getByRole('listitem').first()
  const otherKey = (await other.getAttribute('data-question'))!
  await other.getByRole('checkbox').click()
  await expect(page.getByTestId('question-pool-count')).toHaveText('2 scelte')
  await page.getByTestId('question-review-start').click()
  await expect(page.getByTestId('recall-question-meta')).toContainText('1 di 2')

  // Dal ripasso si elimina la domanda aperta: la conferma può chiudersi senza fare niente.
  const open = (await page.getByTestId('recall-question').getAttribute('data-question-id'))!
  await page.getByRole('button', { name: 'Elimina la domanda' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Annulla' }).click()
  await expect(page.getByTestId('recall-question')).toHaveAttribute('data-question-id', open)
  await page.getByRole('button', { name: 'Elimina la domanda' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Elimina', exact: true }).click()
  await expect(page.getByTestId('recall-question')).not.toHaveAttribute('data-question-id', open)
  await expect.poll(async () => (await bank(page, lesson.id)).questions.some((q) => q.id === open)).toBe(false)
  expect([`${lesson.id}:${questions[0].id}`, otherKey]).toContain(`${lesson.id}:${open}`)
})

type Bank = { questions: { id: string; status: string; question_text: string; type: string }[] }

const bank = (page: Page, lessonId: number) => apiGet<Bank>(page.request, `/lessons/${lessonId}/recall/history`)

test('pannello Domande: elenco contraibile, filtro per stato, modifica a mano e riproposta delle risposte', async ({ page }) => {
  const lesson = await openSession(page)
  await page.goto(`/lezioni/${lesson.id}?panel=domande`)
  const panel = page.getByTestId('questions-panel')
  const toggle = panel.getByTestId('questions-list-toggle')
  await expect(toggle).toContainText('Domande della lezione')

  // Si contrae e si riapre.
  await toggle.click()
  await expect(panel.getByTestId('questions-list-body')).toBeHidden()
  await toggle.click()
  await expect(panel.getByTestId('questions-list')).toBeVisible()

  // Filtro per stato: solo quelle da porre.
  await panel.getByRole('group', { name: 'Filtra per stato' }).getByRole('button', { name: 'Da porre' }).click()
  const row = panel.getByTestId('questions-list').locator('li').first()
  await expect(row).toContainText('da porre')

  // Modifica a mano dal menu "...": il testo cambia e la domanda resta fra quelle da porre.
  const before = (await row.textContent())!
  await row.getByRole('button', { name: 'Azioni sulla domanda' }).click()
  await page.getByRole('menuitem', { name: 'Modifica' }).click()
  const modal = page.getByTestId('question-edit-modal')
  await expect(modal).toBeVisible()
  const text = `Domanda corretta a mano ${Date.now()}?`
  await modal.getByLabel('Testo della domanda').fill(text)
  await modal.getByTestId('question-edit-save').click()
  await expect(modal).toBeHidden()
  await expect(panel.getByTestId('questions-list')).toContainText(text)
  expect(before).not.toContain(text)
  await expect.poll(async () => (await bank(page, lesson.id)).questions.find((q) => q.question_text === text)?.status).toBe('pending')

  // Segnata come posta e poi risposta. Il ripristino la ripropone.
  const edited = (await bank(page, lesson.id)).questions.find((q) => q.question_text === text)!
  const editedRow = panel.getByTestId('questions-list').locator('li', { hasText: text })
  await panel.getByRole('group', { name: 'Filtra per stato' }).getByRole('button', { name: 'Tutte' }).click()
  await editedRow.getByRole('button', { name: 'Azioni sulla domanda' }).click()
  await page.getByRole('menuitem', { name: 'Segna come posta' }).click()
  // Segnata a mano è chiusa come risposta: il ripasso non la ripropone.
  await expect.poll(async () => (await bank(page, lesson.id)).questions.find((q) => q.id === edited.id)?.status).toBe('answered')

  await answerAndSee(page.request, lesson.id, edited.id)
  await expect.poll(async () => (await bank(page, lesson.id)).questions.find(q => q.id === edited.id)?.status).toBe('answered')
  await page.reload()
  await panel.getByTestId('questions-select-btn').click()
  await page.getByTestId('questions-select-menu').getByRole('menuitem', { name: /^Tutte le domande/ }).click()
  await panel.getByTestId('batch-mark-pending').click()
  await expect.poll(async () => (await bank(page, lesson.id)).questions.find((q) => q.id === edited.id)?.status).toBe('pending')
})
