import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import ReviewSourcePage from './ReviewSourcePage'

vi.mock('@/api/sources', () => ({
  useSources: () => ({
    isPending: false, isError: false,
    data: { sources: [{ tipo: 'materiale', nome: 'dispensa.pdf', file: 'media/L1_dispensa.pdf', impronta: 'abc', pagine_totali: 33 }] },
  }),
}))
vi.mock('@/components/archive/ArchivePageView', () => ({
  ArchivePageView: ({ page }: { page: number }) => <div data-testid="page">{page}</div>,
}))

it.each([
  'Dispensa.pdf, pag. 9: «testo»',
  'Trascritto seg_000034: … «frase». Dispensa.pdf, pag. 9: «testo».',
  'Trascritto seg_000034: frase; Dispensa.pdf, pag. 9',
  '[Fonte: Dispensa.pdf, pag. 9]',
])('apre la pagina citata in «%s»', proof => {
  render(<ReviewSourcePage lessonId={1} proof={proof} />)
  expect(screen.getByTestId('page')).toHaveTextContent('9')
})

it.each([
  'Altra dispensa.pdf, pag. 9',
  'Trascritto seg_000034: «frase». Altra dispensa.pdf, pag. 9',
  'Dispensa.pdf, pag. 34',
])('non apre una pagina incerta in «%s»', proof => {
  render(<ReviewSourcePage lessonId={1} proof={proof} />)
  expect(screen.getByRole('status')).toHaveTextContent('Pagina della fonte non individuata.')
})
