import { expect } from '@playwright/test'

import { test, apiGet, authHeaders, loginViaLink } from './support'

// «Abilita pianificazione»: gruppo «In programma» in Lezioni e ora futura «In programma» nel calendario.

type Lesson = { id: number; materia: string; data: string; ora: string }

test('pianificazione: interruttore, gruppo «In programma» e stato nel calendario', async ({ page }) => {
  const headers = authHeaders()
  const [lesson] = await apiGet<Lesson[]>(page.request, '/lessons?materia=STUDIO')
  // Domani e la settimana dopo, nello stesso giorno locale del server.
  const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const tomorrow = day(1)
  const patch = (data: string, ora: string) => page.request.patch(`/api/v1/lessons/${lesson.id}/metadata`, { headers, data: { data, ora } })
  expect((await patch(tomorrow, '09:30')).ok()).toBe(true)
  const hour = await page.request.post('/api/v1/calendar/override', { headers, data: { date: tomorrow, action: 'added', start_time: '09:30', end_time: '11:30', materia: lesson.materia } })
  expect(hour.ok(), await hour.text()).toBe(true)
  await page.request.put('/api/v1/preferences/calendar.giorni', { headers, data: [0, 1, 2, 3, 4, 5, 6] })
  try {
    await loginViaLink(page)
    const planned = page.locator('[data-testid=lesson-group][data-group=in-programma]')
    await expect(page.getByTestId('lesson-group').first()).toBeVisible()
    await expect(planned).toHaveCount(0)
    await page.getByTestId('lessons-settings-btn').click()
    await page.getByRole('switch', { name: 'Abilita pianificazione' }).click()
    await expect(planned.getByTestId('lesson-subtitle')).toContainText('Domani · ')
    await expect(page.getByTestId('lesson-group').first()).toHaveAttribute('data-group', 'in-programma')
    await page.getByRole('button', { name: 'Chiudi le impostazioni' }).click()

    await page.goto(`/calendario?data=${tomorrow}`)
    const event = page.getByRole('button', { name: /In programma · \d+\/\d+ unità apprese/ })
    await expect(event).toBeVisible()
    await event.click()
    await expect(page.getByTestId('calendar-event-popup')).toBeVisible()
  } finally {
    expect((await patch(lesson.data, lesson.ora)).ok()).toBe(true)
    await page.request.delete(`/api/v1/calendar/override/${(await hour.json() as { id: number }).id}`, { headers })
  }
})
