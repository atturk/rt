import { describe, expect, it } from 'vitest'

import { SOURCE_DEFAULTS, defaultOptions, selectionReasons } from './sourceDefaults'

it('Word, TXT e MD restano solo testo e tengono l’uso scelto anche se i Documenti sono su Solo immagini', () => {
  const defaults = { ...SOURCE_DEFAULTS, testo: { estrai: 'solo_immagini' as const, uso: 'integra' as const } }
  expect(defaultOptions('appunti.docx', defaults)).toEqual({ estrai: 'testo', uso: 'integra', pagine: null })
  expect(defaultOptions('dispensa.pdf', defaults, 'testo')).toEqual({ estrai: 'solo_immagini', uso: 'contesto', pagine: null })
})

describe('selectionReasons', () => {
  it('sole immagini: Estrai tutto attivo, Guida disabilitata per selezione multipla, Pagine assente', () => {
    const r = selectionReasons(
      [
        { name: 'foto1.png', options: { estrai: 'immagini', uso: 'contesto' } },
        { name: 'foto2.jpg', options: { estrai: 'immagini', uso: 'contesto' } },
      ],
      { hasAudio: false, primaryMaterialName: 'appunti.pdf' },
    )
    expect(r.extractGroup).toBeNull()
    expect(r.extract).toEqual({})
    expect(r.use.guida).toBe('La guida è una sola: seleziona un solo file')
    expect(r.use.contesto).toBeNull()
    expect(r.off).toBeNull()
    expect(r.showPages).toBe(false)
  })

  it('immagini + DOCX: Estrai disabilitato per gruppo misto, Pagine assente', () => {
    const r = selectionReasons(
      [
        { name: 'foto1.png', options: { estrai: 'immagini', uso: 'contesto' } },
        { name: 'note.docx', options: { estrai: 'testo', uso: 'contesto' } },
      ],
      { hasAudio: false, primaryMaterialName: 'altro.pdf' },
    )
    expect(r.extractGroup).toBe('Word, TXT e MD hanno solo testo: selezionali a parte')
    expect(r.extract).toEqual({
      testo: 'Word, TXT e MD hanno solo testo: selezionali a parte',
      immagini: 'Word, TXT e MD hanno solo testo: selezionali a parte',
      solo_immagini: 'Word, TXT e MD hanno solo testo: selezionali a parte',
    })
    expect(r.showPages).toBe(false)
  })

  it('più PDF: Pagine assente e Guida disabilitata', () => {
    const r = selectionReasons(
      [
        { name: 'a.pdf', options: { estrai: 'immagini', uso: 'contesto' } },
        { name: 'b.pdf', options: { estrai: 'testo', uso: 'contesto' } },
      ],
      { hasAudio: false, primaryMaterialName: 'c.pdf' },
    )
    expect(r.showPages).toBe(false)
    expect(r.use.guida).toBe('La guida è una sola: seleziona un solo file')
  })

  it('guida nella selezione multipla: Contesto e Integra disabilitati e Solo immagini bloccato', () => {
    const r = selectionReasons(
      [
        { name: 'guida.pdf', options: { estrai: 'immagini', uso: 'guida' } },
        { name: 'altro.pdf', options: { estrai: 'immagini', uso: 'contesto' } },
      ],
      { hasAudio: false, primaryMaterialName: 'guida.pdf' },
    )
    expect(r.use.contesto).toBe('C’è la guida nella selezione: scegline un’altra prima')
    expect(r.use.integra).toBe('C’è la guida nella selezione: scegline un’altra prima')
    expect(r.extract.solo_immagini).toBe('La guida ha bisogno del testo')
  })

  it('tutti solo immagini: Uso off; solo alcuni solo immagini: Uso attivo', () => {
    const allOnlyImg = selectionReasons(
      [
        { name: 'a.pdf', options: { estrai: 'solo_immagini', uso: 'contesto' } },
        { name: 'b.pdf', options: { estrai: 'solo_immagini', uso: 'contesto' } },
      ],
      { hasAudio: false, primaryMaterialName: 'guida.pdf' },
    )
    expect(allOnlyImg.off).toBe('Solo immagini: nessun testo da usare')

    const mixedOnlyImg = selectionReasons(
      [
        { name: 'a.pdf', options: { estrai: 'solo_immagini', uso: 'contesto' } },
        { name: 'b.pdf', options: { estrai: 'immagini', uso: 'contesto' } },
      ],
      { hasAudio: false, primaryMaterialName: 'guida.pdf' },
    )
    expect(mixedOnlyImg.off).toBeNull()
  })
})
