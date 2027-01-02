import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { SelectionBar } from './LessonsView'
import type { Lesson } from '@/lib/format'

const lessons: Lesson[] = [
  { id: 1, folder_name: 'a', path: '', titolo: 'Infiammazione', materia: '', data: '', docente: '', is_sample: false, argomenti: '', ora: '', pending_issues: 0, recall_questions: 0, recall_pending: 0, study_learned: 0, study_learning: 0, study_ignored: 0, media_count: 0, phases: { build: 'VALID', rewrite: 'VALID' } },
  { id: 2, folder_name: 'b', path: '', titolo: 'Lipidi', materia: '', data: '', docente: '', is_sample: false, argomenti: '', ora: '', pending_issues: 0, recall_questions: 0, recall_pending: 0, study_learned: 0, study_learning: 0, study_ignored: 0, media_count: 0, phases: { build: 'STALE', rewrite: 'MISSING' } },
]

function renderBar(chosen = lessons) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter>
    <SelectionBar lessons={chosen} visibleLessons={lessons} onSelectAll={vi.fn()} onCancel={vi.fn()} onDeleted={vi.fn()} />
  </MemoryRouter></QueryClientProvider>)
  return client
}

afterEach(() => vi.restoreAllMocks())

describe('barra di selezione', () => {
  it('apre i dettagli con una riga per lezione e la tabella ordinabile', () => {
    renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'Dettagli della selezione' }))
    const dialog = screen.getByRole('dialog', { name: '2 lezioni selezionate' })
    expect(dialog).toHaveTextContent('Lezione per lezione')
    fireEvent.click(screen.getByRole('radio', { name: 'Lavorazione e costi' }))
    expect(dialog).toHaveTextContent('Materie')
    expect(dialog).toHaveTextContent('Docenti')
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(screen.getByRole('columnheader', { name: 'Costo' })).toHaveAttribute('aria-sort', 'descending')
    fireEvent.click(screen.getByRole('button', { name: 'Costo' }))
    expect(screen.getByRole('columnheader', { name: 'Costo' })).toHaveAttribute('aria-sort', 'ascending')
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }))
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('un solo pulsante porta tutte le lezioni scelte alla schermata di esportazione', () => {
    renderBar()
    expect(screen.getByRole('link', { name: 'Esporta' })).toHaveAttribute('href', '/esporta?lezioni=1,2')
  })

  it('con selezione vuota Dettagli ed Esporta non sono disponibili', () => {
    renderBar([])
    expect(screen.getByRole('button', { name: 'Dettagli della selezione' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Esporta' })).toHaveAttribute('aria-disabled', 'true')
  })
})
