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

describe('GuideMarkdown, paragrafi', () => {
  it('unisce le righe consecutive in un paragrafo e le continuazioni nella voce di elenco', () => {
    const { container } = render(<MemoryRouter><GuideMarkdown markdown={'Prima riga\nseconda riga.\n\n- voce\n  che continua\n\nAltro.'} /></MemoryRouter>)
    const ps = Array.from(container.querySelectorAll('p')).map((p) => p.textContent)
    expect(ps).toContain('Prima riga seconda riga.')
    expect(ps).toContain('Altro.')
    expect(container.querySelector('li')?.textContent).toBe('voce che continua')
  })

  it('mostra l’icona dell’app al posto di :icona-nome: e lascia i due punti normali', () => {
    const { container } = render(
      <MemoryRouter>
        <GuideMarkdown markdown={'## Barra\n\n| Icona | Cosa |\n| --- | --- |\n| :icona-brain: **Domande** | Ore 10:30 |\n'} />
      </MemoryRouter>,
    )
    const icon = screen.getByTestId('guida-icona-brain')
    expect(icon.querySelector('svg.lucide-brain')).not.toBeNull()
    expect(container.textContent).not.toContain(':icona-')
    expect(container.textContent).toContain('Ore 10:30')
  })
})
