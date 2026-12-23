import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Element } from '@/api/enrichment'
import { EDITOR_SCROLL_EVENT } from '@/lib/lessonPanel'
import { IdeaRow, STALE_IDEA_TEXT } from './IdeaRow'

const baseIdea: Element = {
  id: 'el-1',
  unit_id: '2.3',
  kind: 'visualization',
  title: 'Curva di dissociazione',
  description: 'Confronto tra affinità alta e bassa',
  prompt: 'Disegna la curva',
  mode: 'interactive',
  status: 'suggestion',
  source_hash: 'hash',
  utility: 0.9,
  stale: false,
  manual: false,
  edited: false,
  job_id: null,
  error: null,
  asset_image: null,
  asset_html: null,
}

afterEach(() => cleanup())

describe('IdeaRow', () => {
  it('collega la descrizione al tooltip del titolo e scorre all’unità fuori dai bottoni', () => {
    const onGenerate = vi.fn()
    const onDismiss = vi.fn()
    const onRestore = vi.fn()
    const scrollListener = vi.fn()
    window.addEventListener(EDITOR_SCROLL_EVENT, scrollListener)

    render(
      <IdeaRow
        element={baseIdea}
        onGenerate={onGenerate}
        onDismiss={onDismiss}
        onRestore={onRestore}
      />,
    )

    const titleBtn = screen.getByRole('button', { name: baseIdea.title })
    const tooltipId = titleBtn.getAttribute('aria-describedby')
    expect(tooltipId).toBeTruthy()
    expect(document.getElementById(tooltipId!)).toHaveTextContent(baseIdea.description)

    fireEvent.click(screen.getByText('2.3'))
    expect(scrollListener).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { unitId: '2.3' } }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Genera' }))
    expect(onGenerate).toHaveBeenCalledWith('el-1')
    expect(scrollListener).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Ignora' }))
    expect(onDismiss).toHaveBeenCalledWith('el-1')

    window.removeEventListener(EDITOR_SCROLL_EVENT, scrollListener)
  })

  it('usa concept e form nei tooltip quando presenti', () => {
    render(
      <IdeaRow
        element={{ ...baseIdea, form: 'funzione', concept: 'Saturazione dell’emoglobina' }}
        onGenerate={vi.fn()}
        onDismiss={vi.fn()}
        onRestore={vi.fn()}
      />,
    )

    expect(screen.getByRole('img', { name: 'Elemento interattivo · funzione' })).toBeInTheDocument()
    const titleBtn = screen.getByRole('button', { name: baseIdea.title })
    const tooltipId = titleBtn.getAttribute('aria-describedby')
    expect(document.getElementById(tooltipId!)).toHaveTextContent('Saturazione dell’emoglobina')
  })

  it('mostra Ripristina al posto di Ignora per le idee ignorate', () => {
    const onRestore = vi.fn()
    render(
      <IdeaRow
        element={{ ...baseIdea, status: 'dismissed' }}
        onGenerate={vi.fn()}
        onDismiss={vi.fn()}
        onRestore={onRestore}
      />,
    )

    expect(screen.queryByRole('button', { name: 'Ignora' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ripristina' }))
    expect(onRestore).toHaveBeenCalledWith('el-1')
  })

  it('mostra lo spinner al posto delle azioni quando è in coda o in generazione', () => {
    const { rerender } = render(
      <IdeaRow
        element={{ ...baseIdea, status: 'queued' }}
        onGenerate={vi.fn()}
        onDismiss={vi.fn()}
        onRestore={vi.fn()}
      />,
    )

    expect(screen.getByRole('status', { name: 'Generazione in corso' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Genera' })).not.toBeInTheDocument()

    rerender(
      <IdeaRow
        element={{ ...baseIdea, status: 'generating' }}
        onGenerate={vi.fn()}
        onDismiss={vi.fn()}
        onRestore={vi.fn()}
      />,
    )
    expect(screen.getByRole('status', { name: 'Generazione in corso' })).toBeInTheDocument()
  })

  it('mostra icone di stato per error e stale e usa Riprova', () => {
    render(
      <IdeaRow
        element={{ ...baseIdea, status: 'error', error: 'Modello non disponibile', stale: true }}
        onGenerate={vi.fn()}
        onDismiss={vi.fn()}
        onRestore={vi.fn()}
      />,
    )

    expect(screen.getByRole('img', { name: 'Modello non disponibile' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: STALE_IDEA_TEXT })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Riprova' })).toBeInTheDocument()
  })
})
