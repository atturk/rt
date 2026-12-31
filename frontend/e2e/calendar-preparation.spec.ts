import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'

import { apiGet, authHeaders, loginViaLink, test, uniqueAudio } from './support'

const audio = fileURLToPath(new URL('../../tests/fixtures/demo_lecture.wav', import.meta.url))
const slots = [
  { start_time: '09:00', end_time: '10:00', materia: 'CALENDARIO PRIMA', docente: 'Rossi' },
  { start_time: '11:00', end_time: '12:00', materia: 'CALENDARIO SECONDA', docente: 'Neri' },
  { start_time: '14:00', end_time: '15:00', materia: 'CALENDARIO DIVISA', docente: 'Verdi' },
]

async function addHours(page: Page, date: string) {
  const keys: string[] = []
  for (const slot of slots) {
    const response = await page.request.post('/api/v1/calendar/override', {
      headers: authHeaders(), data: { date, action: 'added', ...slot },
    })
    expect(response.ok()).toBeTruthy()
    keys.push(`ovr_${(await response.json()).id}`)
  }
  return keys
}

async function removeHours(page: Page, keys: string[]) {
  for (const key of keys) {
    await page.request.delete(`/api/v1/calendar/override/${key.slice(4)}`, { headers: authHeaders() })
  }
}

async function checkDialogA11y(page: Page) {
  const result = await new AxeBuilder({ page }).include('dialog[open]').withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(result.violations).toEqual([])
}

/** Toglie le lezioni accodate: da più recenti finirebbero in cima all'elenco usato dagli altri test. */
async function removeLessons(page: Page) {
  await expect.poll(async () => {
    const lessons = await apiGet<Array<{ id: number; materia: string }>>(page.request, '/lessons')
    const left = lessons.filter(lesson => slots.some(slot => slot.materia === lesson.materia))
    for (const { id } of left) {
      // La lavorazione aspetta l'approvazione della scaletta: finché è attiva la lezione non si elimina.
      const jobs = await apiGet<Array<{ id: string; state: string }>>(page.request, `/jobs?lesson_id=${id}`)
      for (const job of jobs.filter(job => !['succeeded', 'failed', 'cancelled'].includes(job.state))) await page.request.post(`/api/v1/jobs/${job.id}/cancel`, { headers: authHeaders() })
      await page.request.delete(`/api/v1/lessons/${id}`, { headers: authHeaders() })
    }
    return left.length
  }, { timeout: 30_000 }).toBe(0)
}

test('a 390 px corregge le ore, annulla e riprova solo l’invio rifiutato', async ({ page }) => {
  const date = '2026-11-09'
  await page.setViewportSize({ width: 390, height: 844 })
  await loginViaLink(page)
  const keys = await addHours(page, date)
  let uploads = 0
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/lessons') uploads += 1
  })

  try {
    await page.goto(`/calendario?data=${date}`)
    const open = page.getByRole('button', { name: 'Prepara lezioni', exact: true })
    const dialog = page.getByRole('dialog', { name: 'Prepara lezioni dal calendario' })
    const picker = dialog.getByLabel('Registrazioni', { exact: true })
    const review = dialog.getByRole('button', { name: 'Rivedi abbinamenti' })
    await open.click()
    await picker.setInputFiles(uniqueAudio(audio, 'prima.wav'))
    await dialog.getByRole('radio', { name: 'Parti della stessa lezione' }).check()
    await dialog.getByLabel('Ora della lezione', { exact: true }).selectOption(keys[0])
    await review.click()
    await expect(dialog.getByRole('heading', { name: 'Riepilogo degli abbinamenti' })).toBeFocused()
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(open).toBeFocused()
    expect(uploads).toBe(0)

    await open.click()
    const longName = `parte-${'a'.repeat(90)}.wav`
    await picker.setInputFiles(uniqueAudio(audio, 'registrazione.wav'))
    await picker.setInputFiles({ name: 'registrazione.wav', mimeType: 'audio/wav', buffer: Buffer.from('audio illeggibile') })
    await picker.setInputFiles([uniqueAudio(audio, longName), uniqueAudio(audio, 'parte-2.wav')])
    await dialog.getByRole('radio', { name: 'Lezioni diverse' }).check()
    const slot = (number: number) => dialog.getByLabel(`Ora per la registrazione ${number}`, { exact: true })
    await slot(1).selectOption(keys[0])
    await slot(2).selectOption(keys[0])
    await review.click()
    await expect(dialog.getByRole('list', { name: 'Registrazioni escluse', exact: true })).toContainText('Più registrazioni per la stessa ora.')
    await expect(dialog.getByRole('button', { name: /^Accoda/ })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Correggi abbinamenti' }).click()
    await slot(2).selectOption(keys[1])
    await slot(3).selectOption(keys[2])
    await slot(4).selectOption(keys[2])
    await dialog.getByRole('checkbox', { name: /Parti della stessa lezione, 14:00/ }).check()
    await dialog.getByRole('button', { name: 'Sposta 4 su', exact: true }).click()
    await checkDialogA11y(page)
    await review.click()
    const ready = dialog.getByRole('list', { name: 'Lezioni da accodare', exact: true })
    await expect(ready.locator('ol').last().getByRole('listitem')).toHaveText(['parte-2.wav', longName])
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await checkDialogA11y(page)
    expect(uploads).toBe(0)

    await dialog.getByRole('button', { name: 'Accoda 3 lezioni' }).click()
    const completed = dialog.getByRole('list', { name: 'Invii effettuati', exact: true })
    await expect(completed.getByRole('link', { name: 'Apri lavorazione' })).toHaveCount(2)
    await expect(dialog.getByRole('list', { name: 'Registrazioni escluse', exact: true })).toContainText('non è un file audio leggibile')
    expect(uploads).toBe(3)

    const splitLink = completed.locator(':scope > li').filter({ hasText: 'CALENDARIO DIVISA' }).getByRole('link')
    const jobPath = await splitLink.getAttribute('href')
    const job = await apiGet<{ type: string; payload: { audio: string[]; unisci: boolean; calendar_entry_id: string } }>(
      page.request, `/jobs/${jobPath!.split('/').at(-1)}`,
    )
    expect(job.type).toBe('ingest_sources')
    expect(job.payload).toMatchObject({ unisci: true, calendar_entry_id: keys[2] })
    expect(job.payload.audio.map(file => file.split('/').at(-1))).toEqual(['parte-2.wav', longName])

    await dialog.getByRole('button', { name: 'Rivedi gli esclusi' }).click()
    await expect(dialog.getByRole('list', { name: 'Registrazioni selezionate' }).getByRole('listitem')).toHaveCount(1)
    await expect(slot(1)).toHaveValue(keys[1])
    await dialog.getByRole('button', { name: 'Rimuovi registrazione 1' }).click()
    await picker.setInputFiles(uniqueAudio(audio, 'registrazione.wav'))
    await slot(1).selectOption(keys[1])
    await review.click()
    await dialog.getByRole('button', { name: 'Accoda 1 lezione' }).click()
    await expect(completed.getByRole('link', { name: 'Apri lavorazione' })).toHaveCount(3)
    await expect(dialog.getByRole('list', { name: 'Registrazioni escluse', exact: true })).toHaveCount(0)
    expect(uploads).toBe(4)
    await expect.poll(async () => {
      const { hours } = await apiGet<{ hours: Array<{ key: string; is_recorded: boolean }> }>(page.request, `/calendar/day?date=${date}`)
      return hours.filter(hour => hour.is_recorded && keys.includes(hour.key)).map(hour => hour.key)
    }).toEqual(keys)
  } finally {
    await removeHours(page, keys)
    await removeLessons(page)
  }
})

test('dal menu della settimana in tema scuro controlla due parti omonime', async ({ page }) => {
  const date = '2026-11-16'
  await page.addInitScript(() => localStorage.setItem('rt-theme', 'dark'))
  await loginViaLink(page)
  const keys = await addHours(page, date)
  try {
    await page.goto(`/calendario?data=${date}`)
    await expect(page.locator('html')).toHaveClass(/dark/)
    await page.getByTestId('calendar-day-header-Lun').click()
    await page.getByTestId('calendar-day-menu').getByRole('button', { name: 'Prepara lezioni' }).click()
    const dialog = page.getByRole('dialog', { name: 'Prepara lezioni dal calendario' })
    const picker = dialog.getByLabel('Registrazioni', { exact: true })
    await picker.setInputFiles(uniqueAudio(audio, 'parte.wav'))
    await picker.setInputFiles(uniqueAudio(audio, 'parte.wav'))
    await dialog.getByRole('radio', { name: 'Parti della stessa lezione' }).check()
    await dialog.getByLabel('Ora della lezione', { exact: true }).selectOption(keys[0])
    await dialog.getByRole('button', { name: 'Rivedi abbinamenti' }).click()
    await expect(dialog.getByRole('list', { name: 'Registrazioni escluse', exact: true })).toContainText('Due parti hanno lo stesso nome.')
    await checkDialogA11y(page)
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).press('Enter')
    await expect(page.getByTestId('calendar-day-header-Lun')).toBeFocused()
  } finally {
    await removeHours(page, keys)
  }
})
