import { expect, it } from 'vitest'

// Il pacchetto non espone questo file: qui si prova la correzione di scripts/table-editor.ts
import { serializeTable, splitRowCells } from '../../node_modules/@atomic-editor/editor/dist/table-widget.js'

it.each([
  ['| a | $|x|$ | fine |', ['a', '$|x|$', 'fine']],
  ['| \\(|v|\\) | $$a|b$$ | c |', ['\\(|v|\\)', '$$a|b$$', 'c']],
  ['| 5$ | 10$ | $5 | $6 |', ['5$', '10$', '$5', '$6']],
  ['| \\$a | b$ | c\\|d |', ['\\$a', 'b$', 'c\\|d']],
  ['| | vuota | $x$|', ['', 'vuota', '$x$']],
])('divide le celle di %s', (line, cells) => {
  expect(splitRowCells(line)).toEqual(cells)
})

it('riscrivendo la tabella le formule restano uguali e nessuna colonna si perde', () => {
  const row = splitRowCells('| a | $|x|$ | $\\|v\\|$ | uno\\|due |')
  const text: string = serializeTable({ header: ['1', '2', '3', '4'], rows: [row, ['x|y', '$|z|$', '', '']] })
  expect(text.split('\n').slice(2)).toEqual(['| a | $|x|$ | $\\|v\\|$ | uno\\|due |', '| x\\|y | $|z|$ |  |  |'])
  expect(splitRowCells(text.split('\n')[2])).toEqual(row)
})
