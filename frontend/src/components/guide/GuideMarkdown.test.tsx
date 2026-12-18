import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { GuideMarkdown } from './GuideMarkdown'

const md = `# Pagina

## Tasti

| Tasto | Cosa fa |
| --- | --- |
| **Z** | Modalità Zen |
| L | Lettura veloce |

## Passi

1. Primo

2. Secondo
`

describe('GuideMarkdown', () => {
  it('disegna le tabelle con intestazione e celle formattate', () => {
    render(<MemoryRouter><GuideMarkdown markdown={md} /></MemoryRouter>)
    const table = screen.getByRole('table')
    expect(screen.getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Tasto', 'Cosa fa'])
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(table.querySelector('strong')?.textContent).toBe('Z')
    expect(screen.queryByText(/\|/)).toBeNull()
  })

  it('continua la numerazione di un elenco interrotto da una riga vuota', () => {
    const { container } = render(<MemoryRouter><GuideMarkdown markdown={md} /></MemoryRouter>)
    const lists = container.querySelectorAll('ol')
    expect(lists).toHaveLength(2)
    expect(lists[1].getAttribute('start')).toBe('2')
  })
})
