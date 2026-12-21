import {
  extendSelection,
  mergeKeywords,
  navigationOrigin,
  selectionRange,
  stepSelection,
  uniformStatusTarget,
} from './studySelection'

describe('studySelection', () => {
  it('selectionRange restituisce null per selezione vuota o singola unità e normalizza l’intervallo', () => {
    expect(selectionRange(null)).toBeNull()
    expect(selectionRange({ anchor: 1, focus: 1 })).toBeNull()
    expect(selectionRange({ anchor: 0, focus: 2 })).toEqual({ from: 0, to: 2, count: 3 })
    expect(selectionRange({ anchor: 3, focus: 1 })).toEqual({ from: 1, to: 3, count: 3 })
  })

  it('stepSelection estende, restringe, va a sinistra dell’àncora e si ferma ai bordi', () => {
    let sel = stepSelection(null, 1, 1, 4)
    expect(sel).toEqual({ anchor: 1, focus: 2 })
    sel = stepSelection(sel, 1, 1, 4)
    expect(sel).toEqual({ anchor: 1, focus: 3 })
    // Bordo destro: resta all'ultima unità
    sel = stepSelection(sel, 1, 1, 4)
    expect(sel).toEqual({ anchor: 1, focus: 3 })
    // Torna indietro: si restringe fino ad azzerarsi sull'àncora
    sel = stepSelection(sel, 1, -1, 4)
    expect(sel).toEqual({ anchor: 1, focus: 2 })
    sel = stepSelection(sel, 1, -1, 4)
    expect(sel).toBeNull()
    // Estende a sinistra dell'àncora e si ferma a 0
    sel = stepSelection(sel, 1, -1, 4)
    expect(sel).toEqual({ anchor: 1, focus: 0 })
    sel = stepSelection(sel, 1, -1, 4)
    expect(sel).toEqual({ anchor: 1, focus: 0 })
  })

  it('extendSelection estende fino all’indice indicato mantenendo l’àncora', () => {
    expect(extendSelection(null, 1, 3, 4)).toEqual({ anchor: 1, focus: 3 })
    expect(extendSelection({ anchor: 1, focus: 3 }, 1, 0, 4)).toEqual({ anchor: 1, focus: 0 })
    expect(extendSelection({ anchor: 1, focus: 3 }, 1, 1, 4)).toBeNull()
    expect(extendSelection(null, 0, 0, 1)).toBeNull()
  })

  it('navigationOrigin parte dagli estremi della selezione', () => {
    expect(navigationOrigin(null, 1, 1)).toBe(1)
    expect(navigationOrigin(null, 1, -1)).toBe(1)
    expect(navigationOrigin({ anchor: 0, focus: 2 }, 0, 1)).toBe(2)
    expect(navigationOrigin({ anchor: 2, focus: 0 }, 2, -1)).toBe(0)
  })

  it('uniformStatusTarget uniforma all’àncora se gli stati sono diversi, poi avanza insieme', () => {
    const order = ['da-imparare', 'in-apprendimento', 'appreso', 'ignorata']
    expect(uniformStatusTarget(['in-apprendimento', 'da-imparare'], 'in-apprendimento', order)).toBe('in-apprendimento')
    expect(uniformStatusTarget(['in-apprendimento', 'in-apprendimento'], 'in-apprendimento', order)).toBe('appreso')
    expect(uniformStatusTarget(['ignorata', 'ignorata'], 'ignorata', order)).toBe('da-imparare')
  })

  it('mergeKeywords unisce in ordine senza doppioni ignorando maiuscole/minuscole', () => {
    const result = mergeKeywords([
      { key_concepts: ['Acidosi', 'PH'] },
      { key_concepts: ['acidosi', 'Tampone', 'ph'] },
      { key_concepts: null },
      { key_concepts: ['Bicarbonato', 'tampone'] },
    ])
    expect(result).toEqual(['Acidosi', 'PH', 'Tampone', 'Bicarbonato'])
  })
})
