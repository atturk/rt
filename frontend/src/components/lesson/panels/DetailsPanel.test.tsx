vi.mock('@/api/classifier', () => ({ useClassifier: () => ({ data: { pending: 2 } }) }))
vi.mock('./SourcesSection', () => ({ SourcesSection: () => <div data-testid="sources-section" /> }))
vi.mock('../LessonUpdateBar', () => ({ LessonUpdateBar: ({ lessonId, inPanel }: { lessonId: number; inPanel?: boolean }) => <div data-testid="details-update-bar" data-lesson-id={lessonId} data-in-panel={String(Boolean(inPanel))} /> }))
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { api } from '@/api/client'
import { DetailsPanel } from './DetailsPanel'

const mutateRun = vi.fn()
const mutateValidate = vi.fn()
const mutateMetadata = vi.fn()
const mutateRestore = vi.fn()
const mutateDelete = vi.fn()

const phases = vi.hoisted(() => ({ list: [] as Record<string, unknown>[], outline_validation: null as Record<string, unknown> | null, draft_validation: null as Record<string, unknown> | null, unit_states: {} as Record<string, unknown[]> }))
const sourceState = vi.hoisted(() => ({ available: true, reason: null as string | null, mutate: vi.fn(), start: vi.fn(), running: false }))
const mediaState = vi.hoisted(() => ({ data: undefined as unknown }))
vi.mock('@/api/sources', () => ({ useUnitMedia: () => ({ data: mediaState.data }), useSources: () => ({ data: { reingest_available: sourceState.available, reingest_reason: sourceState.reason } }), useUpdateLesson: () => ({ mutate: sourceState.mutate, isPending: false, isError: false }), useSourcesJob: () => ({ start: sourceState.start, running: sourceState.running, error: null }) }))
const pipelineVersion = vi.hoisted(() => ({ available: true, modified_units: 3 }))

vi.mock('@/api/jobs', () => ({
  useOutline: () => ({
    data: {
      macro_sections: [
        {
          units: [
            { id: '1.1', title: 'Uno' },
            { id: '1.2', title: 'Due' },
          ],
        },
      ],
    },
  }),
}))

vi.mock('@/api/subjects', () => ({
  useTeacherSuggestions: (materia: string) => materia === 'ANATOMIA' ? ['Bianchi'] : ['Rossi'],
  useSubjects: () => ({
    data: [
      { nome: 'FISIOLOGIA', lezioni: 1 },
      { nome: 'ANATOMIA', lezioni: 0 },
    ],
  }),
}))

vi.mock('@/api/hooks', () => ({
  isActiveJob: () => false,
  useLessonJobs: () => ({ data: [] }),
  useLessons: () => ({ data: [] }),
  useWorkers: () => ({ data: [{}] }),
  useRunJob: () => ({ mutate: mutateRun, isPending: false }),
  useValidatePhase: () => ({ mutate: mutateValidate, reset: vi.fn(), isPending: false, isError: false }),
  usePhases: () => ({ data: { phases: phases.list, outline_validation: phases.outline_validation, draft_validation: phases.draft_validation, unit_states: phases.unit_states } }),
  useUpdateLessonMetadata: () => ({ mutate: mutateMetadata, isPending: false, isError: false }),
  usePipelineVersion: () => ({ data: pipelineVersion }),
  useRestorePipeline: () => ({ mutate: mutateRestore, isPending: false, isError: false }),
  useDeleteLesson: () => ({ mutate: mutateDelete, isPending: false, isError: false }),
}))

beforeEach(() => {
  phases.outline_validation = null
  phases.draft_validation = null
  phases.unit_states = {}
  sourceState.available = true
  sourceState.reason = null
  sourceState.mutate.mockReset()
  mediaState.data = undefined
  sourceState.start.mockReset()
  sourceState.running = false
  phases.list = [
    { phase: 'prepare', status: 'VALID', reason: '' },
    { phase: 'outline', status: 'VALID', reason: '' },
    { phase: 'rewrite', status: 'VALID', reason: '' },
    { phase: 'review', status: 'VALID', reason: '' },
    { phase: 'build', status: 'VALID', reason: '' },
  ]
  pipelineVersion.available = true
  pipelineVersion.modified_units = 3
  mutateRun.mockReset()
  mutateValidate.mockReset()
  mutateMetadata.mockReset()
  mutateRestore.mockReset()
  mutateDelete.mockReset()
})

const sampleLesson = {
  id: 1,
  titolo: 'Emogasanalisi e acidosi',
  materia: 'FISIOLOGIA',
  data: '2026-10-02',
  ora: '10:30',
  docente: 'Rossi',
  folder_name: '[2026-10-02] FISIOLOGIA - Emogasanalisi e acidosi',
  state: 'completato',
  duration_seconds: 4800,
  cost_usd: 0.84,
  pending_issues: 0,
  phases: {
    prepare: 'VALID',
    outline: 'VALID',
    rewrite: 'VALID',
    review: 'VALID',
    build: 'VALID',
  },
} as never

const row = (phase: string) => document.querySelector(`[data-phase-row=${phase}]`) as HTMLElement

describe('DetailsPanel', () => {
  it('mostra metadati e chiama la patch alla modifica', () => {
    render(
      <MemoryRouter>
        <DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} />
      </MemoryRouter>,
    )

    const titleInput = screen.getByLabelText('Titolo')
    expect(titleInput).toHaveValue('Emogasanalisi e acidosi')

    fireEvent.change(titleInput, { target: { value: 'Nuovo Titolo' } })
    fireEvent.blur(titleInput)

    expect(mutateMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        titolo: 'Nuovo Titolo',
      }),
    )
  })

  it("mostra gli argomenti generati dall'IA in sola lettura", () => {
    const { unmount } = render(
      <MemoryRouter>
        <DetailsPanel lesson={{ ...(sampleLesson as object), argomenti: 'Acidosi, Compensi' } as never} sections={[]} editingDocument={false} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('lesson-topics')).toHaveTextContent('Acidosi, Compensi')
    expect(screen.queryByLabelText('Argomenti')).toBeNull()
    unmount()
    render(
      <MemoryRouter>
        <DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('lesson-topics')).toBeNull()
  })

  it('la lezione d\'esempio senza materia mostra «Esempio», non la prima materia', () => {
    render(
      <MemoryRouter>
        <DetailsPanel lesson={{ ...(sampleLesson as object), materia: '', is_sample: true } as never} sections={[]} editingDocument={false} />
      </MemoryRouter>,
    )
    const select = screen.getByLabelText('Materia') as HTMLSelectElement
    expect(select.value).toBe('')
    expect(select.selectedOptions[0].textContent).toBe('Esempio')
  })

  it('la materia si può spostare anche su una materia senza lezioni', () => {
    render(
      <MemoryRouter>
        <DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} />
      </MemoryRouter>,
    )

    const select = screen.getByLabelText('Materia')
    const options = within(select).getAllByRole('option').map((o) => o.textContent)
    expect(options).toEqual(['ANATOMIA', 'FISIOLOGIA'])

    fireEvent.change(select, { target: { value: 'ANATOMIA' } })
    expect(mutateMetadata).toHaveBeenCalledWith(expect.objectContaining({ materia: 'ANATOMIA' }))
  })

  it('la riga della fase apre le opzioni avanzate ed esegue con unità', () => {
    render(
      <MemoryRouter>
        <DetailsPanel
          lesson={sampleLesson}
          sections={[{ unit_id: '1.1', title: 'Uno' } as never]}
          editingDocument={false}
        />
      </MemoryRouter>,
    )

    const rewriteRow = row('rewrite')
    fireEvent.click(within(rewriteRow).getByRole('button', { name: 'Rifai con opzioni…' }))

    // Opzioni aperte in un popup, con l'elenco delle unità che tronca i titoli lunghi
    const dialog = screen.getByRole('dialog', { name: 'Riesegui rielaborazione' })
    expect(rewriteRow).not.toContainElement(dialog)
    const checkbox12 = within(dialog).getByLabelText('1.2 Due')
    expect(checkbox12.closest('label')).toHaveClass('min-w-0')
    expect(within(dialog).getByLabelText('Istruzioni aggiuntive')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('anche se è già valida')).not.toBeInTheDocument()
    // Nessuna unità da aggiornare: «Da aggiornare» spenta, si parte da «Scelte» con il pulsante spento.
    expect(within(dialog).getByTestId('rerun-mode-stale')).toBeDisabled()
    expect(within(dialog).getByTestId('rerun-mode-chosen')).toHaveAttribute('aria-pressed', 'true')
    expect(within(dialog).getByTestId('rerun-submit')).toBeDisabled()
    fireEvent.click(checkbox12)

    // Le unità scelte si rifanno sempre, anche se valide.
    fireEvent.click(screen.getByRole('button', { name: /Rifai 1/i }))
    expect(mutateRun).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'rewrite', units: ['1.2'], force: true }),
      expect.anything(),
    )
  })

  it('riesegui rielaborazione: usa come contesto vale se le unità scelte hanno immagini', () => {
    phases.unit_states = { rewrite: [{ unit_id: '1.1', state: 'valid', edited_at: null }, { unit_id: '1.2', state: 'valid', edited_at: null }] }
    mediaState.data = { unita: { '1.2': 2 }, macro: {}, documenti: [], immagini: [] }
    render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
    fireEvent.click(within(row('rewrite')).getByRole('button', { name: 'Rifai con opzioni…' }))
    const dialog = screen.getByRole('dialog', { name: 'Riesegui rielaborazione' })
    const icon = within(dialog).getByTestId('rerun-unit-media')
    expect(within(dialog).getAllByTestId('unit-media')).toHaveLength(1)
    fireEvent.click(within(dialog).getByLabelText('1.1 Uno'))
    expect(icon).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(dialog).getByLabelText('1.2 Due'))
    expect(icon).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(icon)
    fireEvent.click(within(dialog).getByRole('button', { name: /Rifai 2/i }))
    expect(mutateRun).toHaveBeenLastCalledWith(expect.objectContaining({ units: ['1.1', '1.2'], unit_media: false }), expect.anything())
  })

  it('riesegui con opzioni: da aggiornare, tutte e conferma per le unità modificate a mano', () => {
    phases.unit_states = {
      rewrite: [
        { unit_id: '1.1', state: 'valid', edited_at: '2026-12-26T23:58:00' },
        { unit_id: '1.2', state: 'missing', edited_at: null },
      ],
    }
    render(
      <MemoryRouter>
        <DetailsPanel lesson={sampleLesson} sections={[{ unit_id: '1.1', title: 'Uno' } as never]} editingDocument={false} />
      </MemoryRouter>,
    )
    fireEvent.click(within(row('rewrite')).getByRole('button', { name: 'Rifai con opzioni…' }))
    const dialog = screen.getByRole('dialog', { name: 'Riesegui rielaborazione' })

    expect(within(dialog).getByTestId('rerun-mode-stale')).toHaveAttribute('aria-pressed', 'true')
    expect(within(dialog).getByLabelText('1.2 Due')).toBeChecked()
    fireEvent.click(within(dialog).getByRole('button', { name: /Rifai 1/i }))
    expect(mutateRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'rewrite', units: ['1.2'], force: false }),
      expect.anything(),
    )

    // «Tutte» include la 1.1 modificata a mano: prima di sovrascriverla chiede conferma.
    mutateRun.mockReset()
    fireEvent.click(within(dialog).getByTestId('rerun-mode-all'))
    fireEvent.click(within(dialog).getByRole('button', { name: /Rifai 2/i }))
    expect(mutateRun).not.toHaveBeenCalled()
    expect(screen.getByText('L’unità 1.1 ha modifiche fatte a mano.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sovrascrivi' }))
    expect(mutateRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ phase: 'rewrite', force: true }),
      expect.anything(),
    )
    expect(mutateRun.mock.lastCall?.[0].units).toBeUndefined()
  })

  it('la riga della fase permette di validare a mano una fase STALE con conferma', () => {
    phases.list = [
      { phase: 'outline', status: 'STALE', reason: 'segments.json modificato' },
      { phase: 'rewrite', status: 'VALID', reason: '' },
      { phase: 'review', status: 'VALID', reason: '' },
      { phase: 'build', status: 'VALID', reason: '' },
    ]

    render(
      <MemoryRouter>
        <DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} />
      </MemoryRouter>,
    )

    const validateItem = within(row('outline')).getByRole('button', { name: 'Segna come valida' })
    expect(validateItem).not.toHaveAttribute('aria-disabled')
    fireEvent.click(validateItem)

    expect(screen.getByText(/senza eseguirla di nuovo/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Valida' }))

    expect(mutateValidate).toHaveBeenCalledWith('outline', expect.anything())
  })

  it('mostra il ripristino della pipeline e permette di ripristinare', () => {
    render(
      <MemoryRouter>
        <DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} />
      </MemoryRouter>,
    )

    const restoreBtn = screen.getByRole('button', { name: /Ripristina la versione di RT/i })
    fireEvent.click(restoreBtn)

    expect(screen.getByText(/Ripristinare la versione di RT\?/i)).toBeInTheDocument()
    expect(screen.getByText(/Modificate a mano: 3 unità/i)).toBeInTheDocument()

    const confirmBtn = screen.getByRole('button', { name: /^Ripristina$/i })
    fireEvent.click(confirmBtn)

    expect(mutateRestore).toHaveBeenCalled()
  })

  it('chiede la conferma confermo per eliminare la lezione', () => {
    render(
      <MemoryRouter>
        <DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} />
      </MemoryRouter>,
    )

    const deleteBtn = screen.getByRole('button', { name: /Elimina la lezione/i })
    fireEvent.click(deleteBtn)

    const input = screen.getByLabelText(/Scrivi confermo/i)
    const submitBtn = screen.getByRole('button', { name: /^Elimina$/i })
    expect(submitBtn).toBeDisabled()

    fireEvent.change(input, { target: { value: 'confermo' } })
    expect(submitBtn).toBeEnabled()

    fireEvent.click(submitBtn)
    expect(mutateDelete).toHaveBeenCalled()
  })
})

it('ogni fase ha pallino con lo stato nel suggerimento e tre azioni, senza scritte accanto', async () => {
  phases.list = [{ phase: 'build', status: 'STALE', reason: 'Testo cambiato' }]
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  expect(row('build')).not.toHaveTextContent('in aggiornamento')
  expect(screen.getByTestId('phase-dot-build')).toHaveAccessibleName('Da aggiornare: Testo cambiato')
  // Documento e Preparazione non hanno opzioni; il Documento non si valida a mano.
  expect(within(row('build')).getByRole('button', { name: 'Rifai con opzioni…' })).toHaveAttribute('aria-disabled', 'true')
  expect(within(row('build')).getByRole('button', { name: 'Segna come valida' })).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(within(row('build')).getByRole('button', { name: 'Rifai documento' }))
  expect(mutateRun).toHaveBeenCalledWith(expect.objectContaining({ type: 'run_phase', phase: 'build', force: true }), expect.anything())
})

it('Segna come valida non è disponibile su una fase già valida', () => {
  phases.list = [{ phase: 'outline', status: 'VALID', reason: '' }]
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  expect(within(row('outline')).getByRole('button', { name: 'Segna come valida' })).toHaveAttribute('aria-disabled', 'true')
})

it('Rifai la rielaborazione chiede conferma con il numero di unità e forza la fase', () => {
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[{ unit_id: '1.1', title: 'Uno' } as never]} editingDocument={false} /></MemoryRouter>)
  fireEvent.click(within(row('rewrite')).getByRole('button', { name: 'Rifai rielaborazione' }))
  expect(mutateRun).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Rifare la rielaborazione?' })).toHaveTextContent('Tutte le 2 unità.')
  fireEvent.click(screen.getByRole('button', { name: 'Rifai' }))
  expect(mutateRun).toHaveBeenCalledWith(expect.objectContaining({ type: 'run_phase', phase: 'rewrite', force: true }), expect.anything())
})

const openRebuild = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Rifai la lezione…' }))
  return screen.getByRole('dialog', { name: 'Rifai la lezione' })
}

it('Rifai la lezione: fasi mancanti con la Verifica, tutte le fasi con force', () => {
  phases.list = [
    { phase: 'prepare', status: 'VALID', reason: '' },
    { phase: 'outline', status: 'VALID', reason: '' },
    { phase: 'rewrite', status: 'VALID', reason: '' },
    { phase: 'review', status: 'MISSING', reason: '' },
    { phase: 'build', status: 'STALE', reason: '' },
  ]
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const dialog = openRebuild()
  expect(within(dialog).getByTestId('rebuild-count')).toHaveTextContent('1 fase')
  expect(within(dialog).queryByTestId('rebuild-study-reset')).not.toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Includi la Verifica' }))
  expect(within(dialog).getByTestId('rebuild-count')).toHaveTextContent('2 fasi')
  fireEvent.click(within(dialog).getByTestId('rebuild-start'))
  expect(mutateRun).toHaveBeenCalledWith(expect.objectContaining({ type: 'run_pipeline', force: false, with_review: true }), expect.anything())

  mutateRun.mockReset()
  fireEvent.click(within(dialog).getByTestId('rebuild-mode-all'))
  expect(within(dialog).getByTestId('rebuild-study-reset')).toHaveTextContent('Bussola e stati delle unità ripartono da zero')
  fireEvent.click(within(dialog).getByTestId('rebuild-start'))
  expect(mutateRun).toHaveBeenCalledWith(expect.objectContaining({ type: 'run_pipeline', force: true }), expect.anything())
})

it('Rifai la lezione: tutto da capo passa rilettura fonti e revisione al job esistente', () => {
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const dialog = openRebuild()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Includi la Verifica' }))
  fireEvent.click(within(dialog).getByTestId('rebuild-mode-zero'))
  fireEvent.click(within(dialog).getByTestId('rebuild-start'))
  expect(sourceState.mutate).toHaveBeenCalledWith({ mode: 'rebuild', reingest: true, with_review: true, unit_media: true }, expect.objectContaining({ onSuccess: expect.any(Function) }))
  sourceState.mutate.mock.calls[0][1].onSuccess({ job_id: 'nuovo-job' })
  expect(sourceState.start).toHaveBeenCalledWith('nuovo-job')
  expect(mutateRun).not.toHaveBeenCalled()
})

const UNIT_MEDIA = {
  unita: { '1.2': 1 },
  macro: { '1': 1 },
  documenti: [{ impronta: 'a'.repeat(64), nome: 'piede.pdf', pagine_totali: 4, pagine: [{ pagina: 2, unita: ['1.2'] }] }],
  immagini: [{ chiave: 'b'.repeat(64), nome: 'schema.png', unita: ['1'] }],
}

it('Rifai la lezione: usa come contesto acceso di default, spegnibile, e usa come fonti solo con tutto da capo', () => {
  mediaState.data = UNIT_MEDIA
  vi.spyOn(api, 'GET').mockResolvedValue({ data: {}, error: undefined, response: new Response() } as never)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>
    </QueryClientProvider>,
  )
  const dialog = openRebuild()
  const context = within(dialog).getByTestId('rebuild-unit-media')
  const asSources = within(dialog).getByTestId('rebuild-as-sources')
  fireEvent.click(within(dialog).getByTestId('rebuild-mode-all'))
  expect(context).toHaveAttribute('aria-pressed', 'true')
  expect(asSources).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(context)
  fireEvent.click(within(dialog).getByTestId('rebuild-start'))
  expect(mutateRun).toHaveBeenCalledWith(expect.objectContaining({ type: 'run_pipeline', force: true, unit_media: false }), expect.anything())

  fireEvent.click(within(dialog).getByTestId('rebuild-mode-zero'))
  expect(asSources).not.toHaveAttribute('aria-disabled')
  fireEvent.click(asSources)
  expect(context).toHaveAttribute('aria-disabled', 'true')
  const section = within(dialog).getByTestId('media-sources')
  expect(within(section).getAllByTestId('media-source-item')).toHaveLength(2)
  expect(within(section).getByTestId('page-unit')).toHaveTextContent('1.2')
  fireEvent.click(within(section).getByRole('button', { name: 'Intervallo di pagine' }))
  fireEvent.click(within(section).getAllByTestId('media-source-item')[1])
  fireEvent.click(within(section).getByRole('button', { name: /Affidabilità alta|Alta/ }))
  fireEvent.click(within(dialog).getByTestId('rebuild-start'))
  expect(sourceState.mutate).toHaveBeenCalledWith(expect.objectContaining({
    mode: 'rebuild', reingest: true, unit_media: true,
    media_sources: [
      expect.objectContaining({ chiave: 'a'.repeat(64), pagine: '1-4', uso: 'contesto' }),
      expect.objectContaining({ chiave: 'b'.repeat(64), affidabilita: 'alta' }),
    ],
  }), expect.anything())
  expect(sourceState.mutate.mock.calls[0][0].media_sources[1]).not.toHaveProperty('pagine')
})

it('Rifai la lezione: senza immagini nelle unità le due icone sono indisponibili', () => {
  mediaState.data = { unita: {}, macro: {}, documenti: [], immagini: [] }
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const dialog = openRebuild()
  fireEvent.click(within(dialog).getByTestId('rebuild-mode-zero'))
  expect(within(dialog).getByTestId('rebuild-unit-media')).toHaveAttribute('aria-disabled', 'true')
  expect(within(dialog).getByTestId('rebuild-as-sources')).toHaveAttribute('aria-disabled', 'true')
})

it('Rifai la lezione: tutto da capo spiega perché un originale mancante lo rende indisponibile', async () => {
  sourceState.available = false
  sourceState.reason = 'Audio originale non disponibile.'
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const button = within(openRebuild()).getByTestId('rebuild-mode-zero')
  expect(button).toHaveAttribute('aria-disabled', 'true')
  fireEvent.mouseEnter(button)
  fireEvent.focus(button)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Audio originale non disponibile.')
  fireEvent.click(button)
  expect(button).toHaveAttribute('aria-pressed', 'false')
})

it('tutte le azioni sono indisponibili durante la modifica del documento', () => {
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument /></MemoryRouter>)
  const buttons = [screen.getByRole('button', { name: 'Rifai la lezione…' }), within(row('outline')).getByRole('button', { name: 'Rifai scaletta' })]
  for (const button of buttons) {
    expect(button).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(button)
  }
  expect(mutateRun).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'Rifai la lezione' })).toBeNull()
})

it('la validazione sta sulla fase solo se non è valida e apre dettagli richiudibili', () => {
  phases.outline_validation = { valid: true, macro_count: 3, units_count: 7 }
  const { unmount } = render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  expect(screen.queryByTestId('validation-outline')).toBeNull()
  unmount()
  phases.outline_validation = { valid: false, macro_count: 3, units_count: 7 }
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const button = screen.getByTestId('validation-outline')
  expect(row('outline')).toContainElement(button)
  expect(button).toHaveAccessibleName('Scaletta non valida: apri per i dettagli')
  fireEvent.click(button)
  expect(button).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('dialog')).toHaveTextContent('Macro-sezioni3Unità7')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(button).toHaveAttribute('aria-expanded', 'false')
})

it('le azioni restano indisponibili finché il job da capo non termina', () => {
  sourceState.running = true
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  expect(screen.getByRole('button', { name: 'Rifai la lezione…' })).toHaveAttribute('aria-disabled', 'true')
  expect(within(row('rewrite')).getByRole('button', { name: 'Rifai con opzioni…' })).toHaveAttribute('aria-disabled', 'true')
})

it('i suggerimenti dei docenti seguono la materia nei Dettagli', () => {
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const teacher = screen.getByLabelText('Docente')
  fireEvent.click(teacher)
  const list = screen.getByRole('listbox', { name: 'Suggerimenti' })
  expect(within(list).getByRole('option', { name: 'Rossi' })).toBeVisible()
  fireEvent.change(screen.getByLabelText('Materia'), { target: { value: 'ANATOMIA' } })
  expect(within(list).getByRole('option', { name: 'Bianchi' })).toBeVisible()
})

it("mostra il commento per l'IA, consente modifica, annullamento e salvataggio via PATCH", () => {
  const { rerender } = render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const section = screen.getByTestId('lesson-comment-section')
  expect(within(section).getByText('Nessuno')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: "Modifica commento per l'IA" }))
  expect(screen.getByRole('button', { name: "Informazioni sul commento per l'IA" })).toBeInTheDocument()
  const textarea = screen.getByLabelText("Commento per l'IA")
  fireEvent.change(textarea, { target: { value: 'Usa tono discorsivo' } })
  fireEvent.click(screen.getByRole('button', { name: 'Annulla' }))
  expect(mutateMetadata).not.toHaveBeenCalled()
  expect(within(section).getByText('Nessuno')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: "Modifica commento per l'IA" }))
  fireEvent.change(screen.getByLabelText("Commento per l'IA"), { target: { value: 'Usa tono discorsivo' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salva' }))
  expect(mutateMetadata).toHaveBeenCalledWith(
    { commento_ia: 'Usa tono discorsivo' },
    expect.objectContaining({ onSuccess: expect.any(Function) }),
  )
  ;(mutateMetadata.mock.calls[0][1] as { onSuccess: () => void }).onSuccess()

  rerender(
    <MemoryRouter>
      <DetailsPanel lesson={{ ...(sampleLesson as object), commento_ia: 'Commento salvato' } as never} sections={[]} editingDocument={false} />
    </MemoryRouter>,
  )
  expect(within(screen.getByTestId('lesson-comment-section')).getByText('Commento salvato')).toBeInTheDocument()
})

it('mostra Copia log dopo Messaggi salvati, chiama debug-log e mostra esito ed errore', async () => {
  const writeTextMock = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: writeTextMock },
    configurable: true,
  })
  const getSpy = vi.spyOn(api, 'GET').mockImplementation((path: string) => {
    if (path === '/api/v1/lessons/{lesson_id}/debug-log') {
      return Promise.resolve({
        data: { testo: 'log lezione 1', bytes: 340 * 1024, troncato: false },
        response: new Response(null, { status: 200 }),
      }) as never
    }
    return Promise.resolve({ data: [], response: new Response(null, { status: 200 }) }) as never
  })

  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)

  const notesBtn = screen.getByTestId('open-study-notes-panel')
  const copyBtn = screen.getByTestId('copy-lesson-log')
  expect(copyBtn).toHaveAccessibleName('Copia log')
  expect(notesBtn.compareDocumentPosition(copyBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  fireEvent.click(copyBtn)
  await waitFor(() =>
    expect(getSpy).toHaveBeenCalledWith('/api/v1/lessons/{lesson_id}/debug-log', {
      params: { path: { lesson_id: 1 } },
    }),
  )
  await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith('log lezione 1'))
  await waitFor(() => expect(screen.getByTestId('copy-lesson-log')).toHaveAccessibleName('Log copiato · 340 KB'))

  // Caso errore
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/lessons/{lesson_id}/debug-log') {
      return Promise.reject(new Error('Connessione persa')) as never
    }
    return Promise.resolve({ data: [], response: new Response(null, { status: 200 }) }) as never
  })
  fireEvent.click(screen.getByTestId('copy-lesson-log'))
  await waitFor(() => expect(screen.getByTestId('copy-lesson-log')).toHaveAccessibleName(/^Copia non riuscita: API non raggiungibile: RT è avviato\?/))

  getSpy.mockRestore()
})

it('mostra LessonUpdateBar con inPanel in cima al pannello Dettagli prima di SourcesSection', () => {
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const bar = screen.getByTestId('details-update-bar')
  const sources = screen.getByTestId('sources-section')
  expect(bar).toHaveAttribute('data-lesson-id', '1')
  expect(bar).toHaveAttribute('data-in-panel', 'true')
  expect(bar.compareDocumentPosition(sources) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('mostra errore sotto Data e ora per formato non valido e non salva', () => {
  render(<MemoryRouter><DetailsPanel lesson={sampleLesson} sections={[]} editingDocument={false} /></MemoryRouter>)
  const input = screen.getByLabelText('Data e ora')
  fireEvent.change(input, { target: { value: '99/99/2026' } })
  fireEvent.blur(input)
  expect(screen.getByRole('alert')).toHaveTextContent('Usa gg/mm/aaaa · hh:mm')
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(mutateMetadata).not.toHaveBeenCalled()

  fireEvent.change(input, { target: { value: '03/10/2026 · 14:30' } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.blur(input)
  expect(mutateMetadata).toHaveBeenCalledWith(expect.objectContaining({ data: '2026-10-03', ora: '14:30' }))
})
