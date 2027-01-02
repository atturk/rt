import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test as base, type APIRequestContext, type Locator, type Page } from '@playwright/test'

type ServerState = { base_url: string; token: string; lessons_root: string }

/** Ogni e2e lascia le preferenze del server come le ha trovate, anche se fallisce. */
export const test = base.extend<{ restorePreferences: void }>({
  restorePreferences: [async ({ page, request }, use) => {
    const previous = await apiGet<Record<string, unknown>>(request, '/preferences')
    // Le lezioni di prova non sono mai state studiate: senza questo lo Studio partirebbe dalle previsioni.
    // Chi prova le previsioni la riaccende.
    await request.put('/api/v1/preferences/study.parti-da-previsioni', { headers: authHeaders(), data: false })
    await use()
    // Ferma anche i salvataggi differiti della pagina prima del ripristino.
    if (!page.isClosed()) await page.goto('about:blank')
    const current = await apiGet<Record<string, unknown>>(request, '/preferences')
    for (const key of new Set([...Object.keys(previous), ...Object.keys(current)])) {
      if (JSON.stringify(previous[key]) === JSON.stringify(current[key])) continue
      const path = `/api/v1/preferences/${encodeURIComponent(key)}`
      const response = Object.hasOwn(previous, key)
        ? await request.put(path, { headers: { ...authHeaders(), 'Content-Type': 'application/json' }, data: JSON.stringify(previous[key]) })
        : await request.delete(path, { headers: authHeaders() })
      expect(response.ok(), `Ripristino della preferenza ${key}`).toBeTruthy()
    }
  }, { auto: true, timeout: 30_000 }],
})

export function serverState(): ServerState {
  const file = fileURLToPath(new URL('./.state/server.json', import.meta.url))
  return JSON.parse(readFileSync(file, 'utf-8')) as ServerState
}

/** Client dell'API con il token: serve a rileggere dal backend quello che la pagina mostra. */
export function authHeaders() {
  return { Authorization: `Bearer ${serverState().token}` }
}

export async function apiGet<T>(request: APIRequestContext, path: string): Promise<T> {
  let res
  try {
    res = await request.get(`/api/v1${path}`, { headers: authHeaders() })
  } catch (error) {
    // Uvicorn chiude le connessioni keep-alive ferme da 5 s: se il client riusa proprio quella
    // socket nello stesso istante riceve ECONNRESET. Una GET si può ripetere senza effetti.
    if (!String(error).includes('ECONNRESET')) throw error
    res = await request.get(`/api/v1${path}`, { headers: authHeaders() })
  }
  expect(res.ok(), `GET ${path} -> ${res.status()}`).toBeTruthy()
  return (await res.json()) as T
}

/** Link monouso come quello che apre 'rt web'. */
export async function loginLink(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login-link', { headers: authHeaders() })
  expect(res.ok()).toBeTruthy()
  return ((await res.json()) as { url: string }).url
}

/** Il ripasso è condiviso fra i dispositivi: ogni test riparte senza quello lasciato a metà da un altro. */
async function closeReview(request: APIRequestContext) {
  const url = '/api/v1/recall/review?scope=pagina'
  const { rev } = await (await request.get(url, { headers: authHeaders() })).json() as { rev: number }
  expect((await request.put(url, { headers: authHeaders(), data: { client: 'test', base: rev, review: null } })).ok()).toBe(true)
}

export async function loginViaLink(page: Page) {
  await closeReview(page.request)
  await page.goto(await loginLink(page.request))
  await expect(page).toHaveURL(/\/$/)
}

/**
 * Pagina della lezione: fasi, job, costi e scaletta stanno nel pannello laterale Dettagli
 * (design 4.2). Lo apre se non è già aperto (la scelta resta nel browser).
 */
export async function openLessonDetails(page: Page) {
  const panel = page.locator('[data-testid=lesson-panel][data-view=dettagli]')
  await expect(page.getByTestId('lesson-actions')).toBeVisible()
  if (!(await panel.isVisible())) await page.getByTestId('lesson-actions').getByRole('button', { name: 'Dettagli' }).click()
  await expect(panel).toBeVisible()
  return panel
}

/** Dopo Esporta: il riquadro in basso chiede Salva/Condividi; Salva avvia il download. */
export async function saveFromPopup(page: Page, timeout = 50_000) {
  const save = page.getByTestId('file-status-bar').getByRole('button', { name: 'Salva', exact: true })
  await expect(save).toBeVisible({ timeout })
  const download = page.waitForEvent('download', { timeout })
  await save.click()
  return download
}

/** Dalla pagina della lezione: schermata di esportazione, tipo di file e pulsante; restituisce il file salvato. */
export async function exportLesson(page: Page, type: 'PDF' | 'Lezione .rt' | 'Fonti' | 'Markdown', timeout?: number) {
  await page.getByTestId('lesson-actions').getByRole('link', { name: 'Esporta' }).click()
  await page.getByRole('radio', { name: type }).click()
  await page.getByTestId('export-actions').getByRole('button', { name: /^Esporta/ }).click()
  return saveFromPopup(page, timeout)
}

/** PDF di una pagina, abbastanza valido per PyMuPDF. */
export function tinyPdf(topic = 'Slide di prova: lipidi', withContent = false): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 180] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  const safe = topic.replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, ' ')
  const fontSize = topic === 'Slide di prova: lipidi' ? 24 : 12
  const stream = withContent ? `BT /F1 9 Tf 20 150 Td (${safe}) Tj
0 -22 Td (Strutture molecolari, composizione e funzioni biologiche.) Tj
0 -22 Td (Processi cellulari, meccanismi fisiologici e applicazioni.) Tj
0 -22 Td (Definizioni, classificazioni ed esempi clinici commentati.) Tj ET`
    : `BT /F1 ${fontSize} Tf 40 90 Td (${safe}) Tj ET`
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

/** Due pagine didattiche: oltre al titolo hanno contenuto sufficiente per il filtro AR4. */
export function twoPagePdf(topic = 'Slide'): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 240] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 240] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '', '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  // Stringhe PDF letterali: parentesi e backslash vanno protetti.
  const safe = topic.replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, ' ')
  for (let i = 0; i < 2; i++) {
    const stream = `BT /F1 12 Tf 30 180 Td (${safe}) Tj 0 -22 Td (pagina ${i + 1}) Tj
0 -22 Td (Strutture molecolari, composizione e funzioni biologiche.) Tj
0 -22 Td (Processi cellulari, meccanismi fisiologici e applicazioni.) Tj
0 -22 Td (Definizioni, classificazioni ed esempi clinici commentati.) Tj ET`
    objects[4 + i] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  }
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

/** Il documento della lezione è un editor (CodeMirror): disegna solo le righe vicine alla vista. Scorre finché l'elemento c'è. */
export async function scrollDocumentTo(page: Page, target: Locator) {
  await expect
    .poll(async () => {
      if ((await target.count()) > 0) return true
      await page.getByTestId('lesson-document').evaluate((el) => {
        // il primo antenato che scorre (la pagina o il contenitore principale)
        let node: HTMLElement | null = el as HTMLElement
        while (node && node.scrollHeight <= node.clientHeight) node = node.parentElement
        ;(node ?? document.scrollingElement)?.scrollBy(0, 600)
      })
      return false
    }, { timeout: 15_000 })
    .toBe(true)
  await target.first().scrollIntoViewIfNeeded()
}

/** Senza approvazione automatica della scaletta (B9): i test approvano o chiedono modifiche a mano. */
export async function disableOutlineTimer(request: APIRequestContext) {
  const res = await request.put('/api/v1/settings/preferences', { headers: authHeaders(), data: { modalita_scaletta: 'manual' } })
  expect(res.ok(), await res.text()).toBeTruthy()
}

/** Copia dell'audio di prova con gli ultimi campioni cambiati. Dalla 4.3.6b2 una registrazione già
 * caricata viene rifiutata (409 audio_duplicate) e i test condividono lo stesso server: ogni
 * importazione usa quindi un file diverso. Il chunk data è l'ultimo del WAV. */
export function uniqueAudio(path: string, name = 'demo_lecture.wav') {
  const buffer = Buffer.from(readFileSync(path))
  // Solo i due byte bassi degli ultimi due campioni (float32): il suono non cambia. Casuali e non
  // un contatore: Playwright riavvia il worker dopo un test fallito, il contatore ripartirebbe da
  // capo e ridarebbe ai test successivi un audio già importato.
  const marker = randomBytes(4)
  marker.copy(buffer, buffer.length - 8, 0, 2)
  marker.copy(buffer, buffer.length - 4, 2, 4)
  return { name, mimeType: 'audio/wav', buffer }
}

/** Avvia nel popup Nuova lezione. Dalla 4.3.6b2 una materia mai usata chiede conferma: si crea
 * quella scritta. Se la materia esiste già il popup non compare e si prosegue. */
export async function startNewLesson(page: Page, dialog: Locator) {
  await dialog.getByRole('button', { name: 'Avvia' }).click()
  const confirm = page.getByTestId('subject-confirm-modal')
  const shown = await confirm.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)
  if (shown) await confirm.getByRole('button', { name: /^Crea «/ }).click()
}

/** Importazione dell'audio dall'API, come il popup Nuova lezione; ritorna l'id del job. */
export async function importAudioApi(
  request: APIRequestContext,
  audio: string,
  fields: { materia: string; date: string; run: boolean; withReview?: boolean },
) {
  const res = await request.post('/api/v1/lessons', {
    headers: authHeaders(),
    multipart: {
      audio: uniqueAudio(audio),
      date: fields.date,
      materia: fields.materia,
      docente: '',
      ora: '',
      run: String(fields.run),
      mock: 'true',
      auto_accept: 'false',
      with_review: String(fields.withReview ?? fields.run),
    },
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  return ((await res.json()) as { job_id: string }).job_id
}

/** Job della lezione nel pannello Dettagli: l'elenco si apre con "ultimi 5". */
export async function lessonJobs(page: Page) {
  const details = await openLessonDetails(page)
  const jobs = page.getByTestId('jobs-panel')
  if (!(await jobs.isVisible())) await details.getByRole('button', { name: /^ultimi 5/ }).click()
  await expect(jobs).toBeVisible()
  return jobs
}

/** Rifà una fase con l'icona della sua riga nel pannello Dettagli (Rielaborazione e Verifica chiedono conferma). */
export async function runPhase(page: Page, label: string) {
  const details = await openLessonDetails(page)
  await details.getByRole('button', { name: `Rifai ${label.toLowerCase()}`, exact: true }).click()
  const confirm = page.getByRole('dialog', { name: /^Rifare la / })
  if (await confirm.isVisible().catch(() => false)) await confirm.getByRole('button', { name: 'Rifai', exact: true }).click()
}

/** Esaurisce una domanda come il ripasso: risposta e, per le aperte, valutazione vista. */
export async function answerAndSee(request: APIRequestContext, lessonId: number, questionId: string) {
  expect((await request.post(`/api/v1/lessons/${lessonId}/recall/questions/${questionId}/status`, {
    headers: authHeaders(), data: { status: 'asked' },
  })).ok()).toBeTruthy()
  const response = await request.post(`/api/v1/lessons/${lessonId}/recall/answer`, {
    headers: authHeaders(), data: { question_id: questionId, dont_know: true, mock: true },
  })
  expect(response.ok()).toBeTruthy()
  if (response.status() === 202) {
    const { job_id } = await response.json()
    await expect.poll(async () => (await apiGet<{ state: string }>(request, `/jobs/${job_id}`)).state, { timeout: 30_000 }).toBe('succeeded')
    expect((await request.post(`/api/v1/lessons/${lessonId}/recall/seen`, {
      headers: authHeaders(), data: { question_id: questionId },
    })).ok()).toBeTruthy()
  }
}

/** Pagina Domande su una lezione, ristretta a un tipo dai filtri. */
export async function reviewLesson(page: Page, lessonId: number, type?: 'Quiz' | 'Mirata' | 'Vasta') {
  await page.goto(`/domande?lezioni=${lessonId}`)
  if (type) await filterReview(page, type)
}

export async function filterReview(page: Page, type: 'Quiz' | 'Mirata' | 'Vasta') {
  await page.getByRole('button', { name: 'Filtri e impostazioni' }).click()
  await page.getByTestId('question-filter-types').click()
  await page.getByRole('listbox', { name: 'Tipo di domanda' }).getByRole('option', { name: new RegExp(`^${type}`) }).click()
  await page.keyboard.press('Escape')
  await page.getByTestId('question-review-start').click()
  await expect(page.getByTestId('recall-question')).toHaveAttribute('data-type', type.toLowerCase())
}

/** Vuoti tra i blocchi dell'editor della lezione: CodeMirror non li conta, e da lì in giù i clic sbagliano riga. */
export const editorGaps = (page: Page) => page.evaluate(() => {
  const blocks = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="lesson-document"] .cm-content > *')).filter((el) => el.offsetHeight > 0)
  return blocks.slice(1).flatMap((el, i) => {
    const gap = el.getBoundingClientRect().top - blocks[i].getBoundingClientRect().bottom
    return Math.abs(gap) > 1 ? [`${blocks[i].className} → ${el.className}: ${gap}`] : []
  })
})
