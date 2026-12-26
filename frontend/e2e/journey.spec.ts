import { fileURLToPath } from 'node:url'
import { expect, type Page } from '@playwright/test'

import { test, apiGet, authHeaders, disableOutlineTimer, loginViaLink, openLessonDetails, scrollDocumentTo, tinyPdf, startNewLesson, uniqueAudio } from './support'

// RT4-F7 (aggiornato in FA9): il percorso completo di una lezione nuova solo dalla SPA, come
// 'rt run' da terminale: accesso con il link, Nuova lezione, scaletta nella pagina della lezione,
// verifica di tutte le issue nel pannello, documento, ripasso, immagini dal pannello Arricchimento e
// documento ricreato come conferma finale (FA2), modifica delle impostazioni. Dopo ogni passo la pagina si ricarica e quello che
// mostra deve venire dal backend.

const AUDIO = fileURLToPath(new URL('../../tests/fixtures/demo_lecture.wav', import.meta.url))
const LONG = 90_000

type Job = { id: string; state: string; lesson_id: number | null; decision: { kind: string } | null }
type Lesson = { id: number; materia: string; pending_issues: number; phases: Record<string, string> }
type Outline = { approved: boolean; macro_sections: { units: { title: string }[] }[] }
type IssueList = { total: number }
type Decision = { issue_id: string; decision: string }
type Settings = { transcription: { engine: string; base_url: string | null; model: string | null } }
type History = { questions: { id: string; status: string }[]; answers: { question_id: string }[] }

async function job(page: Page, id: string) {
  return apiGet<Job>(page.request, `/jobs/${id}`)
}

async function waitJob(page: Page, id: string, check: (j: Job) => boolean) {
  await expect.poll(async () => check(await job(page, id)), { timeout: LONG, intervals: [500] }).toBe(true)
}

test('percorso completo: dall\'audio al documento con le immagini, con ricarica dopo ogni passo', async ({ page }) => {
  test.setTimeout(10 * LONG)

  // 1. Accesso con il link monouso: la sessione resta dopo la ricarica.
  await loginViaLink(page)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Lezioni' })).toBeAttached()

  // 2. Nuova lezione dal popup con la revisione, che si ferma sulla scaletta.
  await disableOutlineTimer(page.request)
  await page.getByRole('navigation', { name: 'Navigazione' }).getByRole('button', { name: 'Nuova lezione' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nuova lezione' })
  await dialog.getByLabel('Audio o pacchetto della lezione').setInputFiles(uniqueAudio(AUDIO))
  await dialog.getByLabel(/^Data/).fill('2026-09-25')
  await dialog.getByLabel('Materia').fill('EMBRIOLOGIA')
  const review = dialog.getByRole('button', { name: 'Verifica', exact: true })
  if ((await review.getAttribute('aria-pressed')) !== 'true') await review.click()
  await startNewLesson(page, dialog)
  await expect(page).toHaveURL(/\/lezioni\/\d+$/, { timeout: LONG })
  const lessonId = Number(page.url().split('/lezioni/')[1])
  expect((await apiGet<Lesson>(page.request, `/lessons/${lessonId}`)).materia).toBe('EMBRIOLOGIA')
  const jobId = (await apiGet<Job[]>(page.request, `/jobs?lesson_id=${lessonId}`))[0].id
  await waitJob(page, jobId, (j) => j.decision?.kind === 'outline_approval')

  // 3. Approvazione della scaletta nella pagina della lezione.
  await page.reload()
  await page.getByTestId('outline-approval').getByRole('button', { name: /^Approva/ }).click()
  await expect.poll(async () => (await apiGet<Outline>(page.request, `/lessons/${lessonId}/outline`)).approved).toBe(true)
  await page.reload()
  await expect(page.getByTestId('outline-approval')).toHaveCount(0)

  // 4. Verifica di tutte le issue nel pannello: la pipeline riparte da sola e arriva al build.
  await waitJob(page, jobId, (j) => j.decision?.kind === 'science_issue')
  const { total } = await apiGet<IssueList>(page.request, `/lessons/${lessonId}/issues?status=all`)
  expect(total).toBeGreaterThan(0)
  await page.goto(`/lezioni/${lessonId}`)
  await page.getByTestId('lesson-waiting').getByRole('link', { name: 'Vai alla decisione' }).click()
  const panel = page.getByTestId('lesson-review-panel')
  const counter = panel.getByRole('status').first()
  await expect(counter).toContainText(`${total} da decidere`)
  for (let left = total - 1; left >= 0; left--) {
    await panel.getByTestId('issue-detail').getByRole('button', { name: /^Accetta(?: la correzione| il testo)?$/ }).click()
    await expect(counter).toContainText(left ? `${left} da decidere` : 'Tutte decise')
  }
  // La pipeline può essere già ripartita: aspetta il suo esito prima dello stato finale.
  await waitJob(page, jobId, (j) => j.state === 'succeeded')
  await page.reload()
  await expect(page.getByTestId('lesson-review-panel').getByRole('status').first()).toContainText('Tutte decise')
  const decisions = await apiGet<Decision[]>(page.request, `/lessons/${lessonId}/decisions`)
  expect(decisions.map((d) => d.decision)).toEqual(Array(total).fill('accepted'))

  // 5. Documento finale con l'audio: build valido, unità con timecode, player.
  await page.goto(`/lezioni/${lessonId}`)
  await page.reload()
  await openLessonDetails(page)
  await expect(page.locator('[data-phase-row="build"]')).toHaveAttribute('data-status', 'VALID')
  expect((await apiGet<Lesson>(page.request, `/lessons/${lessonId}`)).phases.build).toBe('VALID')
  await expect(page.getByTestId('lesson-document').locator('[data-unit-id]').first()).toBeVisible()
  await expect(page.locator('audio')).toHaveCount(1)

  // 6. Ripasso sulla lezione nuova: domande dal pannello Domande, un quiz, risposta salvata.
  await page.goto(`/lezioni/${lessonId}?panel=domande`)
  const questions = page.getByTestId('questions-panel')
  await questions.getByText('Genera altre domande').click()
  await questions.getByRole('group', { name: 'Tipo di domanda' }).getByRole('button', { name: 'Quiz', exact: true }).click()
  await questions.getByRole('button', { name: 'Genera', exact: true }).click()
  await expect.poll(async () => (await apiGet<History>(page.request, `/lessons/${lessonId}/recall/history`)).questions.length, { timeout: LONG }).toBeGreaterThan(0)
  await page.reload()
  await page.getByTestId('questions-panel').getByRole('link', { name: 'Ripassa' }).click()
  await page.getByRole('group', { name: 'Tipo di domanda' }).getByRole('button', { name: 'Quiz', exact: true }).click()
  await expect(page.getByTestId('recall-question')).toHaveAttribute('data-type', 'quiz')
  await page.getByRole('button', { name: /^A\./ }).click()
  await expect(page.getByTestId('recall-result-card')).toBeVisible()
  const askedId = (await page.getByTestId('recall-question').getAttribute('data-question-id'))!
  const history = await apiGet<History>(page.request, `/lessons/${lessonId}/recall/history`)
  const answered = history.questions.find((q) => q.id === askedId)!
  expect(answered.status).toBe('answered')
  expect(history.answers.some((a) => a.question_id === answered.id)).toBe(true)

  // V5: le immagini entrano nel testo e aggiornano anche i file finali.
  await page.goto(`/lezioni/${lessonId}?panel=arricchimento`)
  const enrichment = page.getByTestId('enrichment-panel')
  await enrichment.getByRole('button', { name: 'Aggiungi immagini (PDF o foto)' }).click()
  const imageOutline = await apiGet<Outline>(page.request, `/lessons/${lessonId}/outline`)
  // AR4: per collocare una pagina servono contenuti didattici oltre al solo titolo.
  await enrichment.getByLabel('PDF o foto', { exact: true }).setInputFiles({ name: 'slide.pdf', mimeType: 'application/pdf', buffer: tinyPdf(imageOutline.macro_sections[0].units[0].title, true) })
  await enrichment.getByRole('button', { name: /^Carica/ }).click()
  await expect.poll(async () => (await apiGet<{ images: unknown[] }>(page.request, `/lessons/${lessonId}/images`)).images.length, { timeout: LONG }).toBeGreaterThan(0)
  await expect.poll(async () => (await apiGet<{ state: string }[]>(page.request, `/jobs?lesson_id=${lessonId}&include_documents=true`)).some((j) => ['queued', 'running'].includes(j.state)), { timeout: 60_000 }).toBe(false)
  const images = (await apiGet<{ images: { url: string; in_document: boolean }[] }>(page.request, `/lessons/${lessonId}/images`)).images
  const placed = images.filter((i) => i.in_document)
  expect(placed.length).toBeGreaterThan(0)
  expect((await apiGet<Lesson>(page.request, `/lessons/${lessonId}`)).phases.build).toBe('VALID')

  // V5: il job immagini aggiorna il documento senza ricostruzione manuale.
  await page.goto(`/lezioni/${lessonId}`)
  await openLessonDetails(page)
  const build = page.locator('[data-phase-row="build"]')
  await expect(build).toHaveAttribute('data-status', 'VALID', { timeout: LONG })
  await expect(page.getByTestId('details-panel').getByRole('button', { name: 'Ricrea' })).toHaveCount(0)
  await page.reload()
  await expect(build).toHaveAttribute('data-status', 'VALID')
  expect((await apiGet<{ final: boolean }>(page.request, `/lessons/${lessonId}/document`)).final).toBe(true)
  // L'immagine si vede nella sezione della graffetta, aperta dal pulsante; sotto non c'è un doppione.
  const doc = page.getByTestId('lesson-document')
  const clip = doc.locator('.rt-unit-images-button:not(.empty)')
  await scrollDocumentTo(page, clip)
  await clip.first().click()
  const shown = doc.locator('.rt-unit-images-section img').filter({ visible: true })
  await expect(shown.first()).toBeVisible()
  const shownName = decodeURIComponent((await shown.first().getAttribute('src'))?.split('/').pop() ?? '')
  expect(placed.map((i) => decodeURIComponent(i.url.split('/').pop() ?? ''))).toContain(shownName)

  // 9. Impostazioni: il motore di trascrizione cambiato resta dopo la ricarica (poi si ripristina).
  await page.goto('/impostazioni/lavorazione')
  const card = page.getByRole('region', { name: 'Trascrizione', exact: true })
  const engine = card.getByTestId('stt-engine')
  const before = (await apiGet<Settings>(page.request, '/settings')).transcription
  const chooseEngine = async (option: string) => {
    await card.getByRole('button', { name: 'Motore', exact: true }).click()
    // L'etichetta del pulsante è il nome breve; la voce del menu può aggiungere «· consigliato».
    await page.getByRole('menuitemradio').filter({ hasText: option }).first().click()
  }
  await chooseEngine('Server personalizzato')
  await card.getByLabel('Base URL del server').fill('http://127.0.0.1:9100/v1')
  await card.getByLabel('Base URL del server').blur()
  await card.getByLabel('Modello', { exact: true }).fill('whisper-percorso')
  await card.getByLabel('Modello', { exact: true }).blur()
  await expect.poll(async () => (await apiGet<Settings>(page.request, '/settings')).transcription).toMatchObject({
    engine: 'custom', base_url: 'http://127.0.0.1:9100/v1', model: 'whisper-percorso',
  })
  await page.reload()
  await expect(engine).toHaveAttribute('data-value', 'custom')
  await expect(card.getByLabel('Modello', { exact: true })).toHaveValue('whisper-percorso')
  // Ripristino via API: il motore di partenza può non essere tra le voci (macparakeet solo su macOS).
  if (before.engine !== 'custom') {
    const res = await page.request.put('/api/v1/settings/transcription', { headers: authHeaders(), data: { engine: before.engine, base_url: before.base_url ?? '', model: before.model ?? '' } })
    expect(res.ok(), await res.text()).toBeTruthy()
  }
  await expect.poll(async () => (await apiGet<Settings>(page.request, '/settings')).transcription.engine).toBe(before.engine)
  await page.reload()
  await expect(engine).toHaveAttribute('data-value', before.engine)
})
