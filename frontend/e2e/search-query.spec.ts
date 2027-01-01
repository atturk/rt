import { expect, test } from '@playwright/test'

import { loginViaLink } from './support'

test('Cerca: campi e jolly come in Anki, esempi sulla «i» e filtro inesistente', async ({ page }) => {
  await loginViaLink(page)
  await page.goto('/lezioni')
  const rows = page.getByTestId('lesson-row')
  await expect(rows.first()).toBeVisible()
  const total = await rows.count()
  const search = page.getByRole('searchbox', { name: 'Cerca', exact: true })
  await search.fill('materia:_*')
  await expect(rows).toHaveCount(total)
  await search.fill('-materia:_* -materia:”questa materia non esiste”')
  await expect(rows).toHaveCount(0)
  await expect(page.getByTestId('search-unknown')).toHaveCount(0)
  // Il testo lungo scorre nel campo quando perde il focus: gli esempi devono restare aperti.
  await page.getByRole('button', { name: 'Informazioni su come cercare' }).click()
  await expect(page.getByRole('tooltip').filter({ hasText: 'materia:pat*' })).toBeVisible()
  await search.fill('matria:x')
  await expect(page.getByTestId('search-unknown')).toHaveText('Filtro che non esiste: matria:')
})
