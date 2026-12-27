import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { unmountDomTooltip } from '@/components/ui/dom-tooltip'
import { createUnitShortcuts } from './unitShortcuts'

describe('createUnitShortcuts', () => {
  it('mostra solo Studia e Mettimi alla prova', async () => {
    // I tooltip montano radici React: act le disegna subito e le smontiamo prima della fine del file,
    // altrimenti il loro rendering arriva dopo che jsdom è stato smontato («window is not defined»).
    let node!: HTMLElement
    act(() => { node = createUnitShortcuts(1, '1.1', () => undefined) })
    expect(node.querySelectorAll('a')).toHaveLength(2)
    expect(node.querySelector('button')).toBeNull()
    await act(async () => {
      node.querySelectorAll('a').forEach(link => unmountDomTooltip(link))
      await Promise.resolve()
    })
  })
})
