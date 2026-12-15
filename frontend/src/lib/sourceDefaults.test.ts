import { describe, expect, it } from 'vitest'

import { SOURCE_DEFAULTS, defaultGuide, defaultOptions, selectionReasons } from './sourceDefaults'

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

describe('defaultGuide', () => {
  it('foto + PDF 10 pag + PDF 30 pag → guida il PDF da 30', () => {
    expect(defaultGuide([
      { name: 'lavagna.png', size: 500_000, estrai: 'immagini', pagine_totali: null },
      { name: 'corto.pdf', size: 1_000_000, estrai: 'immagini', pagine_totali: 10 },
      { name: 'lungo.pdf', size: 200_000, estrai: 'immagini', pagine_totali: 30 },
    ])).toBe('lungo.pdf')
  })

  it('foto + PDF + DOCX corto → vince il DOCX (e lo stesso per TXT e MD)', () => {
    expect(defaultGuide([
      { name: 'lavagna.jpg', size: 800_000, estrai: 'immagini', pagine_totali: null },
      { name: 'slide.pdf', size: 3_000_000, estrai: 'immagini', pagine_totali: 80 },
      { name: 'appunti.docx', size: 12_000, estrai: 'testo', pagine_totali: 1 },
    ])).toBe('appunti.docx')

    expect(defaultGuide([
      { name: 'slide.pptx', size: 3_000_000, estrai: 'immagini', pagine_totali: 40 },
      { name: 'note.md', size: 1_000, estrai: 'testo', pagine_totali: 2 },
      { name: 'estratto.txt', size: 5_000, estrai: 'testo', pagine_totali: 5 },
    ])).toBe('estratto.txt')
  })

  it('solo foto → la prima nella lista', () => {
    expect(defaultGuide([
      { name: 'foto1.png', size: 100_000, estrai: 'immagini' },
      { name: 'foto2.jpg', size: 900_000, estrai: 'immagini' },
    ])).toBe('foto1.png')
  })

  it('senza pagine_totali usa file.size, e a parità vince il primo nella lista', () => {
    expect(defaultGuide([
      { name: 'piccolo.pdf', size: 1000, estrai: 'immagini', pagine_totali: null },
      { name: 'grande.pdf', size: 5000, estrai: 'immagini', pagine_totali: null },
    ])).toBe('grande.pdf')

    expect(defaultGuide([
      { name: 'primo.pdf', size: 5000, estrai: 'immagini', pagine_totali: 12 },
      { name: 'secondo.pdf', size: 9000, estrai: 'immagini', pagine_totali: 12 },
    ])).toBe('primo.pdf')
  })

  it('ignora i file solo_immagini', () => {
    expect(defaultGuide([
      { name: 'solo.pdf', size: 5000, estrai: 'solo_immagini', pagine_totali: 40 },
      { name: 'foto.png', size: 1000, estrai: 'immagini', pagine_totali: null },
    ])).toBe('foto.png')

    expect(defaultGuide([
      { name: 'solo.pdf', size: 5000, estrai: 'solo_immagini', pagine_totali: 40 },
    ])).toBeNull()
  })
})
