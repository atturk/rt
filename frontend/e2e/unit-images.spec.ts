import { expect } from '@playwright/test'
import { test, apiGet, editorGaps, authHeaders, loginViaLink } from './support'

test('graffetta: immagine dal testo alla sezione, persistenza e Studio', async ({ page }) => {
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=CHIRURGIA')
  const before = await apiGet<{ markdown: string; sections: { unit_id: string }[] }>(page.request, `/lessons/${lesson.id}/document`)
  const response = await page.request.post(`/api/v1/lessons/${lesson.id}/media/images`, {
    headers: authHeaders(), multipart: { file: { name: 'figura.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABAklEQVR4nO3RAQkAIQDAwPdjGMwsxjeFCOMuwWBj7vXR9b8O4C6D4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOMzjO4DiD4wyOO3PUAbDMRfCMAAAAAElFTkSuQmCC', 'base64') } },
  })
  expect(response.ok()).toBeTruthy()
  const image = await response.json() as { name: string; path: string; alt_text: string }
  try {
    await loginViaLink(page)
    await page.goto(`/lezioni/${lesson.id}`)
    const editor = page.getByTestId('lesson-document')
    await editor.locator('.cm-content').click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'ControlOrMeta+End')
    await page.evaluate(item => window.dispatchEvent(new CustomEvent('rt-editor-insert-images', { detail: { items: [item] } })), image)
    await expect.poll(async () => (await apiGet<{ markdown: string }>(page.request, `/lessons/${lesson.id}/document`)).markdown).toContain(`${image.name}#w=`)
    const target = editor.locator(`.rt-unit-images-button[data-unit-images="${before.sections[0].unit_id}"]`)
    // Il trascinamento fa comparire anche il bersaglio della sezione vuota.
    await editor.locator('.cm-content').dispatchEvent('dragover', { dataTransfer: await page.evaluateHandle(() => {
      const transfer = new DataTransfer(); transfer.setData('application/x-rt-section-image', ''); return transfer
    }) })
    await expect(target).toBeVisible()
    const inline = editor.locator(`img[data-image-name="${image.name}"]`)
    const transfer = await page.evaluateHandle(() => new DataTransfer())
    await inline.dispatchEvent('dragstart', { dataTransfer: transfer })
    await target.dispatchEvent('drop', { dataTransfer: transfer })
    await target.dispatchEvent('dragend')
    await expect.poll(async () => (await apiGet<{ markdown: string }>(page.request, `/lessons/${lesson.id}/document`)).markdown).not.toContain(`${image.name}#w=`)
    await expect(target).toHaveText('1')
    await target.click()
    await expect(editor.locator('.rt-unit-images-section .thumb')).toHaveCount(1)
    await page.reload()
    const clip = editor.getByRole('button', { name: 'Mostra le immagini', exact: true })
    await expect(clip).toHaveText('1')
    await clip.click()
    await expect(editor.locator('.rt-unit-images-section .thumb')).toBeVisible()
    await page.goto(`/studio/lezione/${lesson.id}?unita=${before.sections[0].unit_id}`)
    const studyClip = page.getByRole('button', { name: 'Mostra le immagini · M' })
    await expect(studyClip).toHaveText('1')
    // Il timecode resta per primo, la graffetta lo segue.
    await expect(studyClip.locator('xpath=preceding-sibling::*[1]')).toHaveClass(/rt-timecode/)
    await studyClip.click()
    await expect(page.locator('.rt-unit-images-section .thumb')).toBeVisible()
    // Clic destro sulla miniatura: copia l'immagine intera negli appunti.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    // Prima lo scorrimento fino alla miniatura: se arriva dopo il clic, il menu si chiude perché l'immagine si è spostata.
    await page.locator('.rt-unit-images-section .thumb img').hover()
    await page.locator('.rt-unit-images-section .thumb img').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copia immagine' }).click()
    await expect(page.getByTestId('image-copied')).toHaveText('Immagine copiata')
    const types = await page.evaluate(async () => (await navigator.clipboard.read())[0]?.types ?? [])
    expect(types).toContain('image/png')
  } finally {
    await page.goto('about:blank')
    await expect.poll(async () => (await page.request.put(`/api/v1/lessons/${lesson.id}/document/draft`, {
      headers: authHeaders(), data: { markdown: before.markdown },
    })).status()).toBe(200)
  }
})

test('anteprima modificabile: clic apre il visore, doppio clic mostra il markdown sorgente', async ({ page }) => {
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=ANATOMIA')
  const before = await apiGet<{ markdown: string; sections: { unit_id: string }[] }>(page.request, `/lessons/${lesson.id}/document`)
  const response = await page.request.post(`/api/v1/lessons/${lesson.id}/media/images`, {
    headers: authHeaders(), multipart: { file: { name: 'figura-gesti.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') } },
  })
  expect(response.ok()).toBeTruthy()
  const image = await response.json() as { name: string; path: string; alt_text: string }
  try {
    await loginViaLink(page)
    await page.goto(`/lezioni/${lesson.id}`)
    const editor = page.getByTestId('lesson-document')
    await editor.locator('.cm-content').click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'ControlOrMeta+End')
    await page.evaluate(item => window.dispatchEvent(new CustomEvent('rt-editor-insert-images', { detail: { items: [item] } })), image)
    await expect.poll(async () => (await apiGet<{ markdown: string }>(page.request, `/lessons/${lesson.id}/document`)).markdown).toContain(`${image.name}#w=`)

    const inline = editor.locator(`img[data-image-name="${image.name}"]`)
    await expect(inline).toBeVisible()
    await editor.locator('.cm-content').click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'ControlOrMeta+End')
    await page.keyboard.type('\n\nDopo la figura.')
    await expect(editor).toContainText('Dopo la figura.')
    expect(await editorGaps(page)).toEqual([])

    // 1. Clic singolo a pannello chiuso: apre il visore
    await inline.click()
    const viewer = page.getByRole('dialog', { name: 'Visore immagini' })
    await expect(viewer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(viewer).not.toBeVisible()

    // 2. Doppio clic sull'immagine: mostra il testo markdown sorgente ![]
    await inline.dblclick()
    await expect(editor.locator('.cm-content')).toContainText(`![${image.alt_text || 'figura-gesti'}`)
    await expect(viewer).not.toBeVisible()
  } finally {
    await page.goto('about:blank')
    await expect.poll(async () => (await page.request.put(`/api/v1/lessons/${lesson.id}/document/draft`, {
      headers: authHeaders(), data: { markdown: before.markdown },
    })).status()).toBe(200)
  }
})

test('trascinamento reale dal pannello Arricchimento al testo: il rilascio inserisce l’immagine', async ({ page }) => {
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=CHIRURGIA')
  const before = await apiGet<{ markdown: string }>(page.request, `/lessons/${lesson.id}/document`)
  const response = await page.request.post(`/api/v1/lessons/${lesson.id}/media/images`, {
    headers: authHeaders(), multipart: { file: { name: 'figura-drop.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') } },
  })
  expect(response.ok()).toBeTruthy()
  const image = await response.json() as { name: string }
  try {
    await page.setViewportSize({ width: 1400, height: 900 })
    await loginViaLink(page)
    await page.goto(`/lezioni/${lesson.id}`)
    await page.getByTestId('lesson-actions').getByRole('button', { name: 'Arricchimento' }).click()
    const cell = page.getByTestId(`media-cell-${image.name}`)
    await expect(cell).toBeVisible()
    const text = page.getByTestId('lesson-document').locator('.cm-line').filter({ hasText: 'Correzione #3' })
    const from = (await cell.boundingBox())!
    const to = (await text.boundingBox())!
    // Mouse vero: dragstart nativo, l'anteprima segue il cursore e il testo deve accettare il rilascio.
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x - 40, from.y + 20, { steps: 5 })
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
    await expect(page.locator('.rt-drag-preview')).toBeVisible()
    await expect(page.getByTestId('drag-preview-ban')).toHaveCount(0)
    // L'editor deve ricevere il dragover (in WebKit senza di esso il rilascio è rifiutato): compare la linea di rilascio.
    await expect(page.locator('.cm-drop-line-widget')).toBeAttached()
    await page.mouse.up()
    await expect(page.locator('.rt-drag-preview')).toHaveCount(0)
    await expect.poll(async () => (await apiGet<{ markdown: string }>(page.request, `/lessons/${lesson.id}/document`)).markdown).toContain(image.name)
  } finally {
    await page.goto('about:blank')
    await expect.poll(async () => (await page.request.put(`/api/v1/lessons/${lesson.id}/document/draft`, {
      headers: authHeaders(), data: { markdown: before.markdown },
    })).status()).toBe(200)
  }
})

test('visore: ⌘C (Ctrl+C fuori dal Mac) copia l’immagine aperta negli appunti', async ({ page }) => {
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=CHIRURGIA')
  const before = await apiGet<{ markdown: string; sections: { unit_id: string }[] }>(page.request, `/lessons/${lesson.id}/document`)
  const response = await page.request.post(`/api/v1/lessons/${lesson.id}/media/images`, {
    headers: authHeaders(), multipart: { file: { name: 'figura-copia.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') } },
  })
  expect(response.ok()).toBeTruthy()
  const image = await response.json() as { name: string }
  const unit = before.sections.find((section) => section.unit_id.includes('.'))!.unit_id
  // Subito dopo titolo e timecode: è l'allegato della sottounità.
  const markdown = before.markdown.replace(
    new RegExp(`(### ${unit.replace('.', '\\.')} [^\\n]*\\n(?:\\d\\d:\\d\\d\\n)?)`),
    `$1\n![figura](assets/images/${image.name})\n\n`,
  )
  expect(markdown).not.toBe(before.markdown)
  try {
    await expect.poll(async () => (await page.request.put(`/api/v1/lessons/${lesson.id}/document/draft`, {
      headers: authHeaders(), data: { markdown },
    })).status()).toBe(200)
    await loginViaLink(page)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto(`/studio/lezione/${lesson.id}?unita=${unit}`)
    await page.getByRole('button', { name: 'Mostra le immagini · M' }).click()
    await page.locator('.rt-unit-images-section .thumb').click()
    await expect(page.getByRole('dialog', { name: 'Visore immagini' })).toBeVisible()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+c' : 'Control+c')
    await expect(page.getByTestId('image-copied')).toHaveText('Immagine copiata')
    expect(await page.evaluate(async () => (await navigator.clipboard.read())[0]?.types ?? [])).toContain('image/png')
  } finally {
    await page.goto('about:blank')
    await expect.poll(async () => (await page.request.put(`/api/v1/lessons/${lesson.id}/document/draft`, {
      headers: authHeaders(), data: { markdown: before.markdown },
    })).status()).toBe(200)
  }
})

test('sposta un riferimento della galleria da tastiera, anche tra le unità espanse', async ({ page }) => {
  const [lesson] = await apiGet<{ id: number }[]>(page.request, '/lessons?materia=STUDIO_NAV')
  const path = `/lessons/${lesson.id}`
  const before = await apiGet<{ markdown: string; sections: { unit_id: string }[] }>(page.request, `${path}/document`)
  const units = ['1', ...before.sections.map(unit => unit.unit_id)]
  expect(units).toEqual(['1', '1.1', '1.2'])
  const response = await page.request.post(`/api/v1${path}/media/images`, {
    headers: authHeaders(), multipart: { file: { name: 'figura-sposta.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') } },
  })
  expect(response.ok()).toBeTruthy()
  const image = await response.json() as { name: string }
  const link = `![figura](assets/images/${image.name})`
  const markdown = before.markdown.replace(/^(#{2,3} (\d+(?:\.\d+)?)[.)]? [^\n]+\n(?:\d\d:\d\d\n)?)/gm, (heading, _, unit) =>
    units.includes(unit) ? `${heading}\n${link}\n\n` : heading,
  )
  expect(markdown.split(link)).toHaveLength(4)
  const save = (text: string) => page.request.put(`/api/v1${path}/document/draft`, {
    headers: authHeaders(), data: { markdown: text },
  })
  try {
    expect((await save(markdown)).ok()).toBe(true)
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginViaLink(page)
    await page.goto(`/lezioni/${lesson.id}?panel=arricchimento`)
    const cell = page.getByTestId(`media-cell-${image.name}`)
    const first = cell.getByRole('button', { name: `Vai a ${units[0]}`, exact: true })
    const action = (unit: string) => page.getByRole('button', { name: `Azioni per l’unità ${unit}`, exact: true })
    const picker = (unit: string) => page.getByRole('combobox', { name: `Sposta da ${unit}` })
    const move = page.getByRole('menuitem', { name: 'Sposta in…' })

    // Le azioni compaiono quando la pagina può modificare la lezione: prima, Tab andrebbe oltre.
    await expect(action(units[0])).toBeVisible()
    await first.focus()
    await page.keyboard.press('Tab')
    await expect(action(units[0])).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(move).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(picker(units[0])).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(action(units[0])).toBeFocused()

    const expand = cell.getByRole('button', { name: 'Mostra tutte le unità' })
    await expand.focus()
    await page.keyboard.press('Enter')
    const expanded = page.getByRole('dialog', { name: 'Tutte le unità' })
    await expect(expanded.getByRole('button', { name: `Vai a ${units[0]}`, exact: true })).toBeFocused()
    for (let i = 0; i < 5; i++) await page.keyboard.press('Tab')
    await expect(action(units[2])).toBeFocused()
    await page.keyboard.press('Space')
    await expect(move).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(picker(units[2])).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(action(units[2])).toBeFocused()
    await expect(expanded).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(expand).toBeFocused()

    await page.keyboard.press('Enter')
    for (let i = 0; i < 5; i++) await page.keyboard.press('Tab')
    await expect(action(units[2])).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect(picker(units[2])).toBeFocused()
    await page.keyboard.type(units[0])
    await expect(page.getByRole('option').first()).toContainText(units[0])
    await page.keyboard.press('Enter')
    await expect.poll(async () => {
      const current = await apiGet<{ markdown: string }>(page.request, `${path}/document`)
      return current.markdown.split(image.name).length - 1
    }).toBe(2)

    await page.route('**/api/v1/jobs?*', (route) => {
      if (new URL(route.request().url()).searchParams.get('lesson_id') !== String(lesson.id)) return route.continue()
      return route.fulfill({ json: [{
        id: 'readonly-media-test', lesson_id: lesson.id, state: 'running', type: 'add_images',
        attempts: 1, cancel_requested: false, dismissed: false, payload: {},
      }] })
    })
    await page.reload()
    await expect(page.getByRole('img', { name: 'Sola lettura' })).toBeVisible()
    await expect(first).toBeVisible()
    await expect(page.getByRole('button', { name: /Azioni per l’unità/ })).toHaveCount(0)
  } finally {
    await page.goto('about:blank')
    expect((await save(before.markdown)).ok()).toBe(true)
  }
})
