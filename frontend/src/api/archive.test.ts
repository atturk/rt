import { describe, expect, it, vi } from 'vitest'

import { archiveApi, fileFacts } from './archive'

describe('fileFacts', () => {
  it('chiama inspect anche per file .txt e .md per ottenere le pagine totali', async () => {
    const lookupSpy = vi.spyOn(archiveApi, 'lookup').mockResolvedValue({})
    const inspectSpy = vi.spyOn(archiveApi, 'inspect').mockResolvedValue({
      pagine_totali: 3,
      estrai: 'testo',
      anteprima: 'Testo di prova',
    })

    const txtFacts = await fileFacts(new File(['contenuto'], 'appunti.txt', { type: 'text/plain' }))
    expect(lookupSpy).toHaveBeenCalledTimes(1)
    expect(inspectSpy).toHaveBeenCalledTimes(1)
    expect(txtFacts).toEqual({
      entry: null,
      pagine_totali: 3,
      estrai: 'testo',
      anteprima: 'Testo di prova',
    })

    const mdFacts = await fileFacts(new File(['# Titolo'], 'note.md', { type: 'text/markdown' }))
    expect(inspectSpy).toHaveBeenCalledTimes(2)
    expect(mdFacts.pagine_totali).toBe(3)

    await fileFacts(new File(['img'], 'lavagna.png', { type: 'image/png' }))
    expect(inspectSpy).toHaveBeenCalledTimes(2)

    lookupSpy.mockRestore()
    inspectSpy.mockRestore()
  })
})
