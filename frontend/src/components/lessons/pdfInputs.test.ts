import { expect, it, vi } from 'vitest'
import { archiveApi, fileFacts } from '@/api/archive'
import { createPdfInputs } from './pdfInputs'

it('anteprima e archivio leggono una sola volta ogni PDF, anche se i metadati coincidono', async () => {
  const inputs = createPdfInputs()
  const lookup = vi.spyOn(archiveApi, 'lookup').mockResolvedValue({})
  const inspect = vi.spyOn(archiveApi, 'inspect').mockResolvedValue({ pagine_totali: 3, estrai: 'testo' })

  for (const [index, content] of ['PDF A', 'PDF B'].entries()) {
    const file = new File([content], 'dispensa.pdf', { lastModified: 1, type: 'application/pdf' })
    const bytes = new TextEncoder().encode(content).buffer
    const read = vi.fn().mockResolvedValue(bytes)
    Object.defineProperty(file, 'arrayBuffer', { value: read })
    inputs.register(file)

    const preview = index === 0 ? inputs.read(file) : undefined
    const facts = fileFacts(file, inputs.digest(file))
    expect(await (preview ?? inputs.read(file))).toBe(bytes)
    expect(await facts).toMatchObject({ pagine_totali: 3 })
    expect(read).toHaveBeenCalledTimes(1)
    expect(inspect).toHaveBeenNthCalledWith(index + 1, file)
  }

  expect(lookup).toHaveBeenCalledTimes(2)
  expect(lookup.mock.calls[0]).not.toEqual(lookup.mock.calls[1])
})
