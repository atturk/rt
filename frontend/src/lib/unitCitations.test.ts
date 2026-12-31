import { describe, expect, it } from 'vitest'

import { citedUnit, linkUnitCitations } from './unitCitations'

function root(html: string) {
  const div = document.createElement('div')
  div.innerHTML = html
  return div
}

describe('linkUnitCitations', () => {
  it('[2.1] e [1.1, 2.3] diventano pulsanti; un\'unità che non c\'è più resta testo attenuato', () => {
    const el = root('<p>Vedi [2.1] e anche [1.1, 2.3] oppure [9.9].</p>')
    linkUnitCitations(el, new Set(['1.1', '2.1', '2.3']))
    const buttons = Array.from(el.querySelectorAll('button'))
    expect(buttons.map((b) => b.dataset.unitCite)).toEqual(['2.1', '1.1', '2.3'])
    expect(el.textContent).toBe('Vedi [2.1] e anche [1.1, 2.3] oppure [9.9].')
    const missing = el.querySelector('[data-missing]')!
    expect(missing.textContent).toBe('9.9')
    expect(missing.tagName).toBe('SPAN')
    expect(missing.getAttribute('title')).toContain('non c\'è più')
    expect(citedUnit(buttons[0].firstChild)).toBe('2.1')
    expect(citedUnit(missing)).toBeNull()
  })

  it('lascia stare codice, formule, numeri senza punto che non sono unità e non rifà il lavoro due volte', () => {
    const el = root('<p>Nota [3], intervallo [0, 1]</p><code>[2.1]</code><span class="katex">[2.1]</span><p>[2]</p>')
    const known = new Set(['2', '2.1'])
    linkUnitCitations(el, known)
    linkUnitCitations(el, known)
    expect(el.querySelectorAll('button')).toHaveLength(1)
    expect(el.querySelector('button')!.dataset.unitCite).toBe('2')
    expect(el.querySelector('[data-missing]')).toBeNull()
    expect(el.textContent).toBe('Nota [3], intervallo [0, 1][2.1][2.1][2]')
  })

  it('senza le unità della lezione non tocca niente', () => {
    const el = root('<p>[2.1]</p>')
    linkUnitCitations(el, null)
    expect(el.innerHTML).toBe('<p>[2.1]</p>')
  })
})
