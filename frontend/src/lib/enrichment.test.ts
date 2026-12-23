import { describe, expect, it } from 'vitest'
import { ideaBadgeLabel, ideaFamily, ideaTooltip, kindLabel } from './enrichment'

describe('ideaFamily, kindLabel, ideaBadgeLabel e ideaTooltip', () => {
  it('classifica correttamente tutti e 4 i kind', () => {
    expect(ideaFamily('image')).toBe('image')
    expect(ideaFamily('visualization')).toBe('interactive')
    expect(ideaFamily('infographic')).toBe('interactive')
    expect(ideaFamily('interactive')).toBe('interactive')
  })

  it('restituisce solo le due etichette previste', () => {
    expect(kindLabel('image')).toBe('Immagine')
    expect(kindLabel('visualization')).toBe('Elemento interattivo')
    expect(kindLabel('infographic')).toBe('Elemento interattivo')
    expect(kindLabel('interactive')).toBe('Elemento interattivo')
  })

  it('aggiunge la forma nel tooltip del badge solo per gli elementi interattivi', () => {
    expect(ideaBadgeLabel({ kind: 'visualization', form: 'simulazione' })).toBe('Elemento interattivo · simulazione')
    expect(ideaBadgeLabel({ kind: 'interactive', form: 'grafico' })).toBe('Elemento interattivo · grafico')
    expect(ideaBadgeLabel({ kind: 'visualization', form: '   ' })).toBe('Elemento interattivo')
    expect(ideaBadgeLabel({ kind: 'image', form: 'simulazione' })).toBe('Immagine')
  })

  it('usa concept nel tooltip quando presente, altrimenti description', () => {
    expect(ideaTooltip({ concept: 'Legge di Fick', description: 'Vecchia descrizione' })).toBe('Legge di Fick')
    expect(ideaTooltip({ concept: '  ', description: 'Descrizione di ripiego' })).toBe('Descrizione di ripiego')
    expect(ideaTooltip({ description: 'Solo descrizione' })).toBe('Solo descrizione')
  })
})
