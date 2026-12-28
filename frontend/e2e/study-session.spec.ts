import { expect } from '@playwright/test'

import { test, apiGet, authHeaders, loginViaLink } from './support'

type Lesson = { id: number }
type Study = { units: { id: string; status?: string | null }[] }
type Plan = { session: { unit_ids: string[]; pause: { state: string } | null } | null; history: unknown[]; compass: string }

test('sessione: due clic sui mirini, bussola gialla a fine sessione, pausa avviata e saltata', async ({ page }) => {
  test.setTimeout(90_000)
  await loginViaLink(page)
  const [l] = await apiGet<Lesson[]>(page.request, '/lessons?materia=STUDIO_NAV')
  const study = await apiGet<Study>(page.request, `/lessons/${l.id}/study`)
  const ids = study.units.map(u => u.id)
  const before = Object.fromEntries(study.units.map(u => [u.id, u.status ?? 'da-imparare']))
  const setStatus = (uid: string, status: string) =>
    page.request.put(`/api/v1/lessons/${l.id}/study/units/${uid}`, { headers: authHeaders(), data: { status } })
  await page.request.delete(`/api/v1/lessons/${l.id}/study/session`, { headers: authHeaders() })
  for (const id of ids) await setStatus(id, 'da-imparare')

  try {
    await page.goto(`/studio/lezione/${l.id}`)
    const compass = page.getByTestId('study-predictions')
    await page.getByTestId('study-predictions-dot').click()
    await expect(compass).toBeVisible()
    const targets = compass.getByTestId('session-target')
    await targets.first().click()
    await targets.last().click()
    await expect(compass.getByTestId('study-session-text')).toContainText(`${ids[0]}–${ids[ids.length - 1]}`)
    await expect(compass.getByTestId('session-pause')).toHaveAttribute('data-state', 'waiting')
    let plan = await apiGet<Plan>(page.request, `/lessons/${l.id}/study/session`)
    expect(plan.session?.unit_ids).toEqual(ids)

    // Con una sessione aperta lo Studio si apre sulla bussola anche se la lezione è cominciata.
    await setStatus(ids[0], 'in-apprendimento')
    await page.reload()
    await expect(compass).toBeVisible()
    await expect(page.getByTestId('study-predictions-dot')).toHaveAttribute('data-tone', 'normale')

    // Ultimo stato della sessione: nessun salto, la bussola diventa gialla.
    await compass.getByTestId('study-session-start').click()
    await expect(page.getByTestId('study-text')).toBeVisible()
    for (const id of ids.slice(1)) await setStatus(id, 'in-apprendimento')
    await expect.poll(async () => (await apiGet<Plan>(page.request, `/lessons/${l.id}/study/session`)).compass).toBe('pausa')
    // Riaprendo, la sessione è ancora aperta (pausa pronta): si apre sulla bussola gialla.
    await page.reload()
    await expect(compass).toBeVisible()
    await expect(page.getByTestId('study-predictions-dot')).toHaveAttribute('data-tone', 'pausa')
    const pause = compass.getByTestId('session-pause')
    await expect(pause).toHaveAttribute('data-state', 'ready')
    await pause.getByTestId('session-pause-start').click()
    await expect(pause).toHaveAttribute('data-state', 'running')
    await expect(pause.getByTestId('session-pause-countdown')).toHaveText(/\d+:\d\d/)
    await pause.getByTestId('session-pause-skip').click()
    await expect(compass.getByTestId('study-sessions-done')).toBeVisible()
    plan = await apiGet<Plan>(page.request, `/lessons/${l.id}/study/session`)
    expect(plan.session).toBeNull()
    expect(plan.history).toHaveLength(1)
  } finally {
    await page.request.delete(`/api/v1/lessons/${l.id}/study/session`, { headers: authHeaders() })
    for (const [id, status] of Object.entries(before)) await setStatus(id, status)
  }
})
