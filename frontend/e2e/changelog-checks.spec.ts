import { expect } from '@playwright/test'
import { test, loginViaLink } from './support'

test('Novità conserva la spunta e la voce barrata dopo il ricaricamento', async ({ page }) => {
  await loginViaLink(page)
  await page.goto('/impostazioni/info')
  const openNovita = async () => {
    const sectionToggle = page.getByRole('button', { name: 'Novità' })
    if (await sectionToggle.getAttribute('aria-expanded') !== 'true') await sectionToggle.click()
  }
  await openNovita()
  const toggle = page.getByRole('button', { name: /^4\.3\.12\s*2026-12-09/ })
  const version = page.locator('div').filter({ has: toggle }).last()
  // La sezione della versione installata è già aperta: si apre solo se chiusa.
  const open = async () => { await openNovita(); if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click() }
  await open()
  const checkbox = version.getByRole('checkbox').first()
  await checkbox.check()
  const text = checkbox.locator('..').locator('span')
  await expect(text).toHaveClass(/line-through/)
  await page.reload()
  await open()
  await expect(checkbox).toBeChecked()
  await expect(text).toHaveClass(/line-through/)
  await checkbox.uncheck()
  await page.reload()
  await open()
  await expect(checkbox).not.toBeChecked()
  await expect(text).not.toHaveClass(/line-through/)
})
