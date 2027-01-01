import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { StudyBoard } from './StudyBoard'

it('«Media dell’unità» è spento, e dice perché, se l’unità non ne ha', () => {
  const onScope = vi.fn()
  const board = (count: number) => (
    <QueryClientProvider client={new QueryClient()}>
      <StudyBoard lessonId={1} unitId="1.1" unitItems={Array.from({ length: count }, (_, i) => ({ src: `/${i}.png`, alt: 'Slide', docName: 'Slide' }))}
        onSelect={() => undefined} layout="vertical" minimal={false} scope="unit" onScope={onScope}
        onOpenUnit={() => undefined} onCycleLayout={() => undefined} onClose={() => undefined} />
    </QueryClientProvider>
  )
  const { rerender } = render(board(0))
  const button = screen.getByTestId('study-scope-unit')
  expect(button).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(button)
  expect(onScope).not.toHaveBeenCalled()
  rerender(board(1))
  fireEvent.click(screen.getByTestId('study-scope-unit'))
  expect(onScope).toHaveBeenCalledWith('unit')
})
