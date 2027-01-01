import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { StudyFlow } from './Study'
import type { Lesson } from '@/lib/format'
import { api as apiClient } from '@/api/client'
import { sourceRange } from '@/lib/sourceText'
import type { StudyUnit } from '@/api/recall'

const api = vi.hoisted(() => ({
  list: vi.fn(async () => [] as unknown[]),
  add: vi.fn(async () => ({ id: 7 })),
  remove: vi.fn(async () => undefined),
  clear: vi.fn(async () => undefined),
}))
const PLAN = vi.hoisted(() => ({ data: undefined as unknown }))
vi.mock('@/api/studySessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/studySessions')>()
  return { ...actual, useStudyPlan: () => ({ data: PLAN.data, isFetched: true, isError: false }) }
})
vi.mock('@/api/highlights', () => ({ highlightsApi: api }))
// Le preferenze su RT qui stanno solo nella copia locale.
vi.mock('@/lib/preferences', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react')
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
  // Chi imposta e chi legge sono componenti diversi (pannello e Studio): il valore è uno solo.
  function usePreference<T>(name: string, fallback: T) {
    // Le lezioni dei test sono tutte «da imparare»: niente pagina delle previsioni all'ingresso.
    if (name === 'study.parti-da-previsioni') fallback = false as T
    const raw = useSyncExternalStore(subscribe, () => localStorage.getItem(`rt-pref:${name}`))
    return [JSON.parse(raw ?? 'null') ?? fallback, (next: T) => {
      localStorage.setItem(`rt-pref:${name}`, JSON.stringify(next))
      listeners.forEach(listener => listener())
    }]
  }
  return {
    ...await importOriginal<typeof import('@/lib/preferences')>(),
    usePreference,
    useSliderPreference: usePreference,
  }
})

const LESSON = {
  id: 1, materia: 'FISIOLOGIA', titolo: 'Acidosi', ora: '', data: '2026-10-02', folder_name: 'a',
  phases: { build: 'VALID', rewrite: 'VALID' }, argomenti: '', docente: '', is_sample: false, path: '', duration_seconds: 0,
  unit_count: 2, pending_issues: 0, recall_pending: 0, study_learned: 0, study_learning: 0, study_ignored: 0, recall_questions: 0,
  media_count: 0,
} as Lesson
const UNITS: StudyUnit[] = [
  { id: '1.1', title: 'Primo', html: '<p>Il rene filtra il sangue. Poi, riassorbe acqua e sali.</p>', questions: 0, pending: {}, status: 'da-imparare' },
  { id: '1.2', title: 'Secondo', html: '<p>Altro testo.</p>', questions: 0, pending: {}, status: 'da-imparare' },
]
const unitsState: StudyUnit[] = UNITS.map(u => ({ ...u }))
vi.mock('@/api/recall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/recall')>()
  const { useQuery } = await import('@tanstack/react-query')
  return {
    ...actual,
    useStudyLesson: (id: number | null) => useQuery({
      queryKey: actual.recallKeys.study(id ?? 0),
      queryFn: () => ({ id: 1, units: unitsState, has_audio: false }),
      initialData: () => ({ id: 1, units: unitsState, has_audio: false }),
    }),
  }
})

function renderStudy() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><StudyFlow lessons={[LESSON]} back={{ to: '/', label: 'Esci' }} /></MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  unitsState.forEach(u => { u.status = 'da-imparare' })
  localStorage.clear()
  Object.values(api).forEach((fn) => fn.mockClear())
})
afterEach(() => {
  vi.useRealTimers()
  document.documentElement.classList.remove('dark')
})

describe('evidenziatore dello Studio', () => {
  it('un clic sull’evidenziatore attivo cambia colore, dopo l’ultimo si spegne, e il colore resta', () => {
    renderStudy()
    const pen = screen.getByTestId('highlight-pen')
    expect(pen).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(pen)
    expect(pen).toHaveAttribute('aria-pressed', 'true')
    expect(pen).toHaveAttribute('data-color', '0')
    for (const expected of ['1', '2', '3', '4']) {
      fireEvent.click(pen)
      expect(pen).toHaveAttribute('data-color', expected)
    }
    fireEvent.click(pen)
    expect(pen).toHaveAttribute('aria-pressed', 'false')
    expect(pen).toHaveAttribute('data-color', '0')
    fireEvent.click(pen)
    fireEvent.click(pen)
    expect(pen).toHaveAttribute('aria-pressed', 'true')
    expect(JSON.parse(localStorage.getItem('rt-pref:study.highlighter')!)).toMatchObject({ color: 1, arrows: true })
  })

  it('con la gomma un clic sull’evidenzatore torna all’evidenziatore senza cambiare colore', () => {
    renderStudy()
    fireEvent.click(screen.getByTestId('highlight-eraser'))
    expect(screen.getByTestId('highlight-eraser')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-hl-mode', 'erase')
    fireEvent.click(screen.getByTestId('highlight-pen'))
    expect(screen.getByTestId('highlight-pen')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('highlight-pen')).toHaveAttribute('data-color', '0')
  })

  it('il cestino chiede conferma e toglie tutte le evidenziazioni dell’unità', async () => {
    renderStudy()
    fireEvent.click(screen.getByTestId('highlight-clear'))
    expect(screen.getByText('Togli tutte le evidenziazioni di questa unità?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }))
    expect(api.clear).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('highlight-clear'))
    fireEvent.click(screen.getByTestId('highlight-clear-confirm'))
    await waitFor(() => expect(api.clear).toHaveBeenCalledWith(1, '1.1'))
    await waitFor(() => expect(screen.queryByText('Togli tutte le evidenziazioni di questa unità?')).not.toBeInTheDocument())
  })

  it('all’apertura dell’unità ridisegna le evidenziazioni salvate e salta quelle che non si ritrovano', async () => {
    api.list.mockResolvedValueOnce([
      { id: 3, unit_id: '1.1', color: 2, source: { startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 3 }, endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 7 }, text: 'rene', id: 'a' } },
      { id: 4, unit_id: '1.1', color: 0, source: { startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 0 }, endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 2 }, text: 'XX', id: 'b' } },
    ])
    renderStudy()
    await waitFor(() => expect(screen.getByTestId('study-text').querySelector('.rt-hl-2')).toHaveTextContent('rene'))
    expect(screen.getByTestId('study-text').querySelectorAll('.rt-hl')).toHaveLength(1)
    expect(api.list).toHaveBeenCalledWith(1, '1.1')
  })
})

describe('lettura veloce', () => {
  async function open() {
    renderStudy()
    await waitFor(() => expect(screen.getByTestId('study-rsvp-btn')).not.toHaveAttribute('aria-disabled', 'true'))
    fireEvent.click(screen.getByTestId('study-rsvp-btn'))
    return screen.getByTestId('speed-reader')
  }

  it('si apre sull’unità, con il tema dell’app, e Esc torna allo Studio', async () => {
    document.documentElement.classList.add('dark')
    const reader = await open()
    expect(reader).not.toHaveAttribute('data-theme-mode')
    expect(reader).not.toHaveClass('fixed')
    expect(screen.queryByRole('button', { name: /Giorno|Notte/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Il')
    expect(screen.getByTestId('study')).toHaveAttribute('data-rsvp', 'true')
    expect(screen.queryByTestId('study-title-button')).not.toBeInTheDocument()
    expect(document.documentElement).toHaveClass('dark')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('speed-reader')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Primo' })).toBeInTheDocument()
  })

  it('le scorciatoie non intercettano i controlli dell’intestazione e delle impostazioni', async () => {
    await open()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Torna allo Studio · L' }), { key: ' ' })
    expect(screen.getByRole('button', { name: 'Avvia' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Impostazioni della lettura veloce' }))
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Tono' }), { key: 'ArrowUp' })
    expect(screen.getByText('300')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Impostazioni della lettura veloce' })).toHaveFocus()
  })

  it('con «Mentre leggi» a 0 il testo intorno si vede solo in pausa', async () => {
    localStorage.setItem('rt-pref:study.rsvp', JSON.stringify({ liveWall: 0 }))
    await open()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Poi,')
    expect(screen.getByTestId('speed-reader-after')).toHaveTextContent('riassorbe acqua e sali.')
    vi.useFakeTimers()
    fireEvent.keyDown(window, { key: ' ' })
    expect(screen.getByTestId('speed-reader-after')).toBeEmptyDOMElement()
    expect(screen.getByTestId('speed-reader-before')).toBeEmptyDOMElement()
    act(() => { vi.advanceTimersByTime(3000) })
    act(() => { vi.advanceTimersByTime(2000) })
    expect(screen.getByTestId('speed-reader-word')).not.toHaveTextContent('Poi,')
    fireEvent.keyDown(window, { key: ' ' })
    expect(screen.getByTestId('speed-reader-before')).not.toBeEmptyDOMElement()
  })

  it('tasti: frasi, velocità, Home e R, e le frecce non cambiano unità dello Studio', async () => {
    await open()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Poi,')
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Il')
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(screen.getByText('325')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.getByText('275')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'Home' })
    expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Il')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'r' })
    expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Il')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByRole('heading', { level: 2, name: '1.1 Primo' })).toBeInTheDocument()
  })

  it('l’indice cambia unità restando in zen, il libro torna al testo e conserva le preferenze', async () => {
    await open()
    fireEvent.click(screen.getByTestId('unit-index-toggle'))
    fireEvent.click(screen.getByRole('menuitem', { name: /1.2 Secondo/ }))
    await waitFor(() => expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Altro'))
    expect(screen.getByTestId('study')).toHaveAttribute('data-rsvp', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Impostazioni della lettura veloce' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Pausa dopo la frase' }), { target: { value: '650' } })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('speed-reader-settings')).not.toBeInTheDocument()
    expect(screen.getByTestId('speed-reader')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Torna allo Studio · L' }))
    await waitFor(() => expect(screen.queryByTestId('speed-reader')).not.toBeInTheDocument())
    expect(JSON.parse(localStorage.getItem('rt-pref:study.rsvp')!)).toMatchObject({ pauseMs: 650 })
    expect(screen.getByRole('heading', { level: 2, name: '1.2 Secondo' })).toBeInTheDocument()
  })

  it('con "virgola come pausa piena" la parola con la virgola diventa fine frase', async () => {
    await open()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByTestId('speed-reader-word')).toHaveAttribute('data-kind', 'normale')
    fireEvent.click(screen.getByRole('button', { name: 'Impostazioni della lettura veloce' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Virgola come pausa piena' }))
    expect(screen.getByTestId('speed-reader-word')).toHaveAttribute('data-kind', 'fine')
  })

  it('l nella lettura normale apre la lettura veloce; l nella lettura veloce torna allo Studio', async () => {
    renderStudy()
    await waitFor(() => expect(screen.getByTestId('study-rsvp-btn')).not.toHaveAttribute('aria-disabled', 'true'))

    // Con Shift non fa nulla
    fireEvent.keyDown(window, { key: 'L', shiftKey: true })
    expect(screen.queryByTestId('speed-reader')).not.toBeInTheDocument()

    // Con il focus in un campo non fa nulla
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    fireEvent.keyDown(input, { key: 'l' })
    expect(screen.queryByTestId('speed-reader')).not.toBeInTheDocument()
    document.body.removeChild(input)

    // l apre la lettura veloce
    fireEvent.keyDown(window, { key: 'l' })
    await waitFor(() => expect(screen.getByTestId('speed-reader')).toBeInTheDocument())

    // Shift+L in lettura veloce non chiude
    fireEvent.keyDown(window, { key: 'L', shiftKey: true })
    expect(screen.getByTestId('speed-reader')).toBeInTheDocument()

    // l chiude la lettura veloce
    fireEvent.keyDown(window, { key: 'l' })
    await waitFor(() => expect(screen.queryByTestId('speed-reader')).not.toBeInTheDocument())
  })

  it('seleziono una parola a metà unità, premo L → la parola corrente è quella', async () => {
    // Qui conta la parola di partenza: in pausa resta visibile (senza conto alla rovescia).
    localStorage.setItem('rt-pref:study.rsvp', JSON.stringify({ autoStartSelection: false }))
    renderStudy()
    await waitFor(() => expect(screen.getByTestId('study-rsvp-btn')).not.toHaveAttribute('aria-disabled', 'true'))
    const text = screen.getByTestId('study-text')
    const range = sourceRange(text, 26, 30)!
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    fireEvent.keyDown(window, { key: 'l' })
    await waitFor(() => expect(screen.getByTestId('speed-reader')).toBeInTheDocument())
    expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Poi,')
  })

  it('seleziono a metà di una parola → parte da quella parola', async () => {
    // Qui conta la parola di partenza: in pausa resta visibile (senza conto alla rovescia).
    localStorage.setItem('rt-pref:study.rsvp', JSON.stringify({ autoStartSelection: false }))
    renderStudy()
    await waitFor(() => expect(screen.getByTestId('study-rsvp-btn')).not.toHaveAttribute('aria-disabled', 'true'))
    const text = screen.getByTestId('study-text')
    const range = sourceRange(text, 10, 13)!
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    fireEvent.keyDown(window, { key: 'l' })
    await waitFor(() => expect(screen.getByTestId('speed-reader')).toBeInTheDocument())
    expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('filtra')
  })

  it('durante la riproduzione speed-reader-panel ha opacity-25 e in pausa no', async () => {
    await open()
    const panel = screen.getByTestId('speed-reader-panel')
    expect(panel).toHaveClass('opacity-100')
    expect(panel).not.toHaveClass('opacity-25')

    fireEvent.keyDown(window, { key: ' ' })
    expect(panel).toHaveClass('opacity-25')

    fireEvent.keyDown(window, { key: ' ' })
    expect(panel).toHaveClass('opacity-100')
  })

  it('Alt+ArrowRight passa all’unità seguente, chiama preventDefault, mostra zen-notice e all’ultima unità il pulsante è disattivato', async () => {
    await open()
    const nextBtn = screen.getByRole('button', { name: /Unità successiva/ })
    expect(nextBtn).not.toHaveAttribute('aria-disabled', 'true')

    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true })
    const preventDefaultSpy = vi.spyOn(event, 'preventDefault')
    window.dispatchEvent(event)

    expect(preventDefaultSpy).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('speed-reader-word')).toHaveTextContent('Altro'))
    expect(screen.getByTestId('zen-notice')).toBeInTheDocument()

    // All'ultima unità non cambia nulla e il pulsante è disattivato
    expect(screen.getByRole('button', { name: /Unità successiva/ })).toHaveAttribute('aria-disabled', 'true')
  })

  it('stato dell’unità accanto al titolo in lettura veloce: icona, clic e S cambiano stato', async () => {
    const put = vi.spyOn(apiClient, 'PUT').mockImplementation(async (path: string, opts?: any) => {
      if (path === '/api/v1/lessons/{lesson_id}/study/units/{unit_id}') {
        const unitId = opts?.params?.path?.unit_id
        const target = unitsState.find(u => u.id === unitId)
        if (target && opts?.body?.status) target.status = opts.body.status
      }
      return { data: {}, response: new Response() } as never
    })
    await open()
    const statusBtn = screen.getByTestId('rsvp-status')
    expect(statusBtn).toHaveAttribute('aria-label', 'Stato: da imparare')

    fireEvent.click(statusBtn)
    await waitFor(() => expect(put).toHaveBeenCalledWith(
      '/api/v1/lessons/{lesson_id}/study/units/{unit_id}',
      expect.objectContaining({ body: { status: 'in-apprendimento' } }),
    ))
    expect(screen.getByTestId('zen-notice')).toBeInTheDocument()
    await waitFor(() => expect(statusBtn).toHaveAttribute('aria-label', 'Stato: in apprendimento'))

    // Premendo S cambia al successivo
    fireEvent.keyDown(window, { key: 's' })
    await waitFor(() => expect(put).toHaveBeenCalledWith(
      '/api/v1/lessons/{lesson_id}/study/units/{unit_id}',
      expect.objectContaining({ body: { status: 'appreso' } }),
    ))
    await waitFor(() => expect(statusBtn).toHaveAttribute('aria-label', 'Stato: appresa'))
  })
})

it('evidenziatore, gomma e stato mostrano le scorciatoie nel suggerimento di RT', async () => {
  renderStudy()
  fireEvent.mouseEnter(screen.getByTestId('highlight-pen'))
  expect(await screen.findByRole('tooltip', { name: 'Evidenziatore giallo · E · ⇧ E' })).toBeVisible()
  fireEvent.mouseLeave(screen.getByTestId('highlight-pen'))
  fireEvent.mouseEnter(screen.getByTestId('highlight-eraser'))
  expect(await screen.findByRole('tooltip', { name: 'Gomma · G' })).toBeVisible()
  fireEvent.mouseLeave(screen.getByTestId('highlight-eraser'))
  const status = screen.getByTestId('study-status')
  expect(status).toHaveAttribute('aria-label', 'Stato: da imparare')
  fireEvent.mouseEnter(status)
  expect(await screen.findByRole('tooltip', { name: 'Da imparare · S' })).toBeVisible()
})

it('selezione con V o clic sul testo non apre alcun popup e V è inerte', async () => {
  renderStudy()
  await waitFor(() => expect(screen.getByTestId('study-text')).toBeInTheDocument())
  const text = screen.getByTestId('study-text')
  const range = sourceRange(text, 3, 7)!
  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)

  fireEvent.keyDown(window, { key: 'v' })
  fireEvent.mouseUp(text)

  expect(text).not.toHaveAttribute('data-hl-mode')
  expect(screen.queryByTestId('study-note-popup')).not.toBeInTheDocument()
  expect(screen.queryByTestId('highlight-verifica')).not.toBeInTheDocument()
  expect(screen.queryByTestId('highlight-chiedi')).not.toBeInTheDocument()
})

it('selezione e poi E crea l’evidenziazione nel colore corrente', async () => {
  renderStudy()
  await waitFor(() => expect(screen.getByTestId('study-text')).toBeInTheDocument())
  const text = screen.getByTestId('study-text')
  const range = sourceRange(text, 3, 7)!
  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)

  fireEvent.keyDown(window, { key: 'e' })

  await waitFor(() => expect(api.add).toHaveBeenCalledWith(1, expect.objectContaining({
    color: 0,
    source: expect.objectContaining({ text: 'rene' }),
  })))
  expect(text).not.toHaveAttribute('data-hl-mode')
  expect(screen.getByTestId('highlight-pen')).toHaveAttribute('aria-pressed', 'false')
})

it('con la chat aperta il testo selezionato nell\'unità diventa l\'etichetta della chat; un clic nel testo la toglie', async () => {
  renderStudy()
  await waitFor(() => expect(screen.getByTestId('study-text')).toBeInTheDocument())
  fireEvent.keyDown(window, { key: 'c' })
  await screen.findByTestId('study-chat-panel')
  expect(screen.queryByTestId('study-chat-selection')).not.toBeInTheDocument()

  const text = screen.getByTestId('study-text')
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node && (node.textContent ?? '').trim().length < 8) node = walker.nextNode()
  expect(node).toBeTruthy()
  const range = document.createRange()
  range.setStart(node!, 0)
  range.setEnd(node!, 8)
  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)
  document.dispatchEvent(new Event('selectionchange'))
  const chip = await screen.findByTestId('study-chat-selection')
  expect(chip).toHaveTextContent((node!.textContent ?? '').slice(0, 8).trim())

  // Il focus nella chat non toglie l'etichetta
  screen.getByTestId('study-chat-input').focus()
  document.dispatchEvent(new Event('selectionchange'))
  await new Promise(r => setTimeout(r, 50))
  expect(screen.getByTestId('study-chat-selection')).toBeInTheDocument()

  // Un clic nel testo (selezione vuota) la toglie
  const collapsed = document.createRange()
  collapsed.setStart(node!, 2)
  sel.removeAllRanges()
  sel.addRange(collapsed)
  document.dispatchEvent(new Event('selectionchange'))
  await waitFor(() => expect(screen.queryByTestId('study-chat-selection')).not.toBeInTheDocument())
})

it('il pulsante Chat e il tasto C aprono/chiudono il pannello, anche in zen; la lettura veloce lo nasconde e ripristina', async () => {
  renderStudy()
  await waitFor(() => expect(screen.getByTestId('study-text')).toBeInTheDocument())

  const chatBtn = screen.getByTestId('study-chat-btn')
  fireEvent.click(chatBtn)
  expect(await screen.findByTestId('study-chat-panel')).toBeInTheDocument()

  // Con focus dentro la Chat tutte le scorciatoie dello Studio sono disattivate
  const chatInput = screen.getByTestId('study-chat-input')
  chatInput.focus()
  fireEvent.keyDown(chatInput, { key: 'z' })
  fireEvent.keyDown(chatInput, { key: 'e' })
  fireEvent.keyDown(chatInput, { key: 'c' })
  expect(screen.getByTestId('study')).not.toHaveAttribute('data-zen')
  expect(screen.getByTestId('highlight-pen')).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByTestId('study-chat-panel')).toBeInTheDocument()

  // In zen la Chat resta aperta, parte dal bordo in alto e C la chiude e riaprono
  chatInput.blur()
  fireEvent.keyDown(window, { key: 'z' })
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  expect(screen.getByTestId('study-chat-panel')).toHaveAttribute('data-zen', 'true')
  fireEvent.keyDown(window, { key: 'c' })
  expect(screen.queryByTestId('study-chat-panel')).not.toBeInTheDocument()
  expect(screen.queryByTestId('zen-chat-btn')).not.toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'c' })
  expect(await screen.findByTestId('study-chat-panel')).toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'z' })
  expect(screen.getByTestId('study')).not.toHaveAttribute('data-zen')
  expect(screen.getByTestId('study-chat-panel')).not.toHaveAttribute('data-zen')

  // Lettura veloce nasconde la Chat e C non fa nulla; uscendo riappare
  await waitFor(() => expect(screen.getByTestId('study-rsvp-btn')).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.keyDown(window, { key: 'l' })
  expect(screen.getByTestId('study')).toHaveAttribute('data-rsvp', 'true')
  expect(screen.queryByTestId('study-chat-panel')).not.toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'c' })
  expect(screen.queryByTestId('study-chat-panel')).not.toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'l' })
  await waitFor(() => expect(screen.queryByTestId('speed-reader')).not.toBeInTheDocument())
  expect(await screen.findByTestId('study-chat-panel')).toBeInTheDocument()
})

it('selezione e poi G toglie le evidenziazioni che toccano la selezione', async () => {
  api.list.mockResolvedValueOnce([
    { id: 3, unit_id: '1.1', color: 2, source: { startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 3 }, endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 7 }, text: 'rene', id: 'a' } },
  ])
  renderStudy()
  const text = screen.getByTestId('study-text')
  await waitFor(() => expect(text.querySelector('.rt-hl')).toBeInTheDocument())

  const range = sourceRange(text, 0, 10)!
  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)

  fireEvent.keyDown(window, { key: 'g' })

  await waitFor(() => expect(api.remove).toHaveBeenCalledWith(1, 3))
  expect(text).not.toHaveAttribute('data-hl-mode')
  expect(screen.getByTestId('highlight-eraser')).toHaveAttribute('aria-pressed', 'false')
})

it('E e G attivano e tolgono lo strumento, ⇧E cambia colore; esclusi i campi', () => {
  renderStudy()
  expect(screen.getByTestId('highlight-pen')).toHaveAttribute('aria-pressed', 'false')
  fireEvent.keyDown(window, { key: 'e' })
  expect(screen.getByTestId('highlight-pen')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.keyDown(window, { key: 'e' })
  expect(screen.getByTestId('highlight-pen')).toHaveAttribute('aria-pressed', 'false')
  fireEvent.keyDown(window, { key: 'g' })
  expect(screen.getByTestId('highlight-eraser')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.keyDown(window, { key: 'g' })
  expect(screen.getByTestId('highlight-eraser')).toHaveAttribute('aria-pressed', 'false')
  const input = document.createElement('input')
  document.body.append(input)
  fireEvent.keyDown(input, { key: 'e' })
  expect(screen.getByTestId('highlight-pen')).toHaveAttribute('aria-pressed', 'false')
  input.remove()
  fireEvent.keyDown(window, { key: 'E', shiftKey: true })
  expect(screen.getByTestId('highlight-pen')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('highlight-pen')).toHaveAttribute('data-color', '1')
})

it('con un dialogo aperto le scorciatoie degli strumenti non si attivano', () => {
  renderStudy()
  const other = document.createElement('div')
  other.setAttribute('role', 'dialog')
  document.body.append(other)
  fireEvent.keyDown(window, { key: 'g' })
  expect(screen.getByTestId('highlight-eraser')).toHaveAttribute('aria-pressed', 'false')
  other.remove()
})

it('Z entra in zen, resta al cambio di unità; Esc chiude prima le impostazioni', () => {
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  expect(screen.getByTestId('study-dots')).not.toBeVisible()
  fireEvent.keyDown(window, { key: 'ArrowRight' })
  expect(screen.getByRole('heading', { name: '1.2 Secondo' })).toBeVisible()
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni zen' }))
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  expect(screen.queryByTestId('zen-settings')).not.toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.getByTestId('study')).not.toHaveAttribute('data-zen')
})

it('stato dell’unità accanto al titolo in zen: icona, clic e S cambiano stato', async () => {
  const put = vi.spyOn(apiClient, 'PUT').mockImplementation(async (path: string, opts?: any) => {
    if (path === '/api/v1/lessons/{lesson_id}/study/units/{unit_id}') {
      const unitId = opts?.params?.path?.unit_id
      const target = unitsState.find(u => u.id === unitId)
      if (target && opts?.body?.status) target.status = opts.body.status
    }
    return { data: {}, response: new Response() } as never
  })
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')

  const zenStatusBtn = screen.getByTestId('zen-status')
  expect(zenStatusBtn).toHaveAttribute('aria-label', 'Stato: da imparare')

  fireEvent.click(zenStatusBtn)
  await waitFor(() => expect(put).toHaveBeenCalledWith(
    '/api/v1/lessons/{lesson_id}/study/units/{unit_id}',
    expect.objectContaining({ body: { status: 'in-apprendimento' } }),
  ))
  expect(screen.getByTestId('zen-notice')).toBeInTheDocument()
  await waitFor(() => expect(zenStatusBtn).toHaveAttribute('aria-label', 'Stato: in apprendimento'))

  // S cambia ancora lo stato e mostra zen-notice
  fireEvent.keyDown(window, { key: 's' })
  await waitFor(() => expect(put).toHaveBeenCalledWith(
    '/api/v1/lessons/{lesson_id}/study/units/{unit_id}',
    expect.objectContaining({ body: { status: 'appreso' } }),
  ))
  expect(screen.getByTestId('zen-notice')).toBeInTheDocument()
  await waitFor(() => expect(zenStatusBtn).toHaveAttribute('aria-label', 'Stato: appresa'))
})

it('con barra zen chiusa zen-status è visibile fuori dalla barra, cliccabile, si aggiorna con S e non apre la barra su touch', async () => {
  localStorage.clear()
  unitsState[0].status = 'da-imparare'
  const put = vi.spyOn(apiClient, 'PUT').mockImplementation(async (path: string, opts?: any) => {
    if (path === '/api/v1/lessons/{lesson_id}/study/units/{unit_id}') {
      const unitId = opts?.params?.path?.unit_id
      const target = unitsState.find(u => u.id === unitId)
      if (target && opts?.body?.status) target.status = opts.body.status
    }
    return { data: {}, response: new Response() } as never
  })
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })

  const bar = screen.getByTestId('zen-bar')
  expect(bar).not.toHaveAttribute('data-open')
  const zenStatus = screen.getByTestId('zen-status')
  expect(bar).not.toContainElement(zenStatus)
  expect(zenStatus).toBeVisible()
  expect(zenStatus).toHaveClass('rt-zen-status', 'bg-background/80')
  expect(zenStatus).toHaveAttribute('aria-label', 'Stato: da imparare')

  // Cliccabile a barra chiusa e aggiornato con S
  try {
    fireEvent.click(zenStatus)
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(zenStatus).toHaveAttribute('aria-label', 'Stato: in apprendimento'))
    fireEvent.keyDown(window, { key: 's' })
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(zenStatus).toHaveAttribute('aria-label', 'Stato: appresa'))
  } finally {
    put.mockRestore()
  }

  // Su touch (hover: none), toccare zen-status non apre la barra
  const origMatchMedia = window.matchMedia
  window.matchMedia = vi.fn((query: string) => ({
    matches: query === '(hover: none)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia
  try {
    const touchOnStatus = new Event('pointerdown', { bubbles: true }) as PointerEvent
    Object.defineProperty(touchOnStatus, 'pointerType', { value: 'touch' })
    Object.defineProperty(touchOnStatus, 'clientY', { value: 20 })
    zenStatus.dispatchEvent(touchOnStatus)
    expect(bar).not.toHaveAttribute('data-open')
  } finally {
    window.matchMedia = origMatchMedia
  }

  // Con preferenza spenta l'icona resta dentro la barra (non fissata fuori)
  cleanup()
  localStorage.setItem('rt-pref:study.rsvp', JSON.stringify({ zenStatusPinned: false }))
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })
  const closedBar = screen.getByTestId('zen-bar')
  const insideStatus = screen.getByTestId('zen-status')
  expect(closedBar).toContainElement(insideStatus)
  expect(insideStatus).not.toHaveClass('rt-zen-status')
  localStorage.clear()
})

it('slider Margini nelle impostazioni zen: salva rt-device:zen-margins, aggiorna la colonna in zen e non tocca la lettura normale', () => {
  localStorage.clear()
  renderStudy()

  const column = screen.getByTestId('study-reading-column')
  const textWrapper = column.parentElement!
  expect(column).toHaveClass('max-w-(--reading-width)')
  expect(column.style.maxWidth).toBe('')
  expect(textWrapper.style.paddingInline).toBe('')

  // Entra in zen e apri Impostazioni zen
  fireEvent.keyDown(window, { key: 'z' })
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni zen' }))

  const slider = screen.getByLabelText('Margini') as HTMLInputElement
  expect(slider.min).toBe('-1')
  expect(slider.max).toBe('35')
  expect(slider.step).toBe('1')
  expect(slider.value).toBe('-1')
  expect(screen.getByTestId('zen-margins-value')).toHaveTextContent('Automatici')

  // Imposta margini a 20%
  fireEvent.change(slider, { target: { value: '20' } })
  expect(screen.getByTestId('zen-margins-value')).toHaveTextContent('20%')
  expect(localStorage.getItem('rt-device:zen-margins')).toBe('20')
  expect(column).toHaveStyle({ maxWidth: 'none' })
  expect(column).toHaveClass('max-w-none')
  expect(textWrapper.style.paddingInline).toBe('max(28px, 20%)')

  // Torna in lettura normale: nessun effetto sui margini
  fireEvent.click(screen.getByRole('button', { name: 'Chiudi le impostazioni' }))
  fireEvent.keyDown(window, { key: 'z' })
  expect(screen.getByTestId('study')).not.toHaveAttribute('data-zen')
  expect(column.style.maxWidth).toBe('')
  expect(column).toHaveClass('max-w-(--reading-width)')
  expect(textWrapper.style.paddingInline).toBe('')

  // Ritorna in zen e rimetti Automatici
  fireEvent.keyDown(window, { key: 'z' })
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni zen' }))
  fireEvent.change(screen.getByLabelText('Margini'), { target: { value: '-1' } })
  expect(screen.getByTestId('zen-margins-value')).toHaveTextContent('Automatici')
  expect(localStorage.getItem('rt-device:zen-margins')).toBeNull()
  expect(column.style.maxWidth).toBe('')
  localStorage.clear()
})

it('interruttore Stato dell’unità sempre visibile nelle impostazioni zen: acceso di default, aggiorna study.rsvp e sposta l’icona', () => {
  localStorage.clear()
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni zen' }))

  const sw = screen.getByRole('switch', { name: "Stato dell'unità sempre visibile" })
  expect(sw).toHaveAttribute('aria-checked', 'true')
  const bar = screen.getByTestId('zen-bar')
  expect(bar).not.toContainElement(screen.getByTestId('zen-status'))

  // Spegne l'interruttore: preferenza salvata e icona spostata dentro la barra
  fireEvent.click(sw)
  expect(sw).toHaveAttribute('aria-checked', 'false')
  expect(JSON.parse(localStorage.getItem('rt-pref:study.rsvp')!)).toMatchObject({ zenStatusPinned: false })
  expect(bar).toContainElement(screen.getByTestId('zen-status'))

  // Riaccende l'interruttore: icona di nuovo fissata fuori dalla barra
  fireEvent.click(sw)
  expect(sw).toHaveAttribute('aria-checked', 'true')
  expect(JSON.parse(localStorage.getItem('rt-pref:study.rsvp')!)).toMatchObject({ zenStatusPinned: true })
  expect(bar).not.toContainElement(screen.getByTestId('zen-status'))
  localStorage.clear()
})

it('impostazioni zen: i valori sono suoi, la tabella ha i tasti e le scorciatoie restano attive', async () => {
  localStorage.clear()
  localStorage.setItem('rt-pref:study.rsvp', JSON.stringify({ irlen: 'menta' }))
  localStorage.setItem('rt-device:study-text-scale', '1.2')
  renderStudy()
  const text = () => screen.getByTestId('study-text')
  fireEvent.keyDown(window, { key: 'z' })
  // Parte da come si vedeva prima: sfondo della lettura veloce e dimensione dello Studio.
  expect(text().style.getPropertyValue('--study-text-scale')).toBe('1.2')
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni zen' }))
  expect(screen.getByTestId('zen-irlen-menta')).toHaveAttribute('aria-checked', 'true')
  fireEvent.click(screen.getByTestId('zen-irlen-pesca'))
  expect(JSON.parse(localStorage.getItem('rt-pref:study.zen')!)).toMatchObject({ irlen: 'pesca' })
  expect(JSON.parse(localStorage.getItem('rt-pref:study.rsvp')!)).toEqual({ irlen: 'menta' })
  fireEvent.change(screen.getByLabelText('Interlinea'), { target: { value: '2' } })
  expect(text().style.lineHeight).toBe('2')

  const table = screen.getByTestId('zen-shortcuts')
  for (const name of ['S', 'D', 'M', 'L', 'C', 'T', 'Z', 'Esc']) expect(within(table).getByText(name, { selector: 'kbd' })).toBeInTheDocument()

  // Col pannello aperto i tasti funzionano: + cambia la dimensione della zen, non dello Studio.
  fireEvent.keyDown(window, { key: '+' })
  expect(text().style.getPropertyValue('--study-text-scale')).toBe('1.3')
  expect(localStorage.getItem('rt-device:study-text-scale')).toBe('1.2')
  fireEvent.keyDown(window, { key: 'z' })
  expect(screen.queryByTestId('zen-settings')).not.toBeInTheDocument()
  expect(text().style.getPropertyValue('--study-text-scale')).toBe('1.2')
  expect(text().style.lineHeight).toBe('1.75')
  localStorage.clear()
})

it('zen: «Nascondi la barra mentre leggi» toglie anche stato e timer, «Solo il paragrafo» segna quello che leggi', async () => {
  localStorage.clear()
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })
  fireEvent.click(screen.getByRole('button', { name: 'Impostazioni zen' }))
  fireEvent.click(screen.getByRole('switch', { name: 'Solo il paragrafo che leggi' }))
  await waitFor(() => expect(screen.getByTestId('study-text')).toHaveAttribute('data-focus-paragraph'))
  fireEvent.click(screen.getByRole('switch', { name: 'Nascondi la barra mentre leggi' }))
  expect(screen.getByTestId('zen-bar')).toContainElement(screen.getByTestId('zen-status'))
  fireEvent.click(screen.getByRole('switch', { name: 'Solo il paragrafo che leggi' }))
  expect(screen.getByTestId('study-text')).not.toHaveAttribute('data-focus-paragraph')
  localStorage.clear()
})

it('impostazioni dello Studio: margini e minuto, una sola colonna laterale con la chat, ripristino in due tocchi', () => {
  localStorage.clear()
  renderStudy()
  const column = screen.getByTestId('study-reading-column')
  fireEvent.click(screen.getByTestId('study-settings-btn'))
  expect(document.documentElement).toHaveAttribute('data-screen-panel', 'open')
  fireEvent.change(screen.getByLabelText('Margini'), { target: { value: '12' } })
  // Mentre si regola il testo il pannello si fa da parte.
  expect(document.documentElement).toHaveAttribute('data-screen-panel', 'peek')
  expect(column.parentElement!.style.paddingInline).toBe('max(28px, 12%)')
  expect(localStorage.getItem('rt-device:zen-margins')).toBeNull()
  fireEvent.click(screen.getByRole('switch', { name: 'Minuto sotto il titolo' }))
  expect(screen.getByTestId('study')).toHaveAttribute('data-minute-hidden', 'true')
  const reset = screen.getByTestId('screen-settings-reset')
  fireEvent.click(reset)
  expect(screen.getByTestId('study')).toHaveAttribute('data-minute-hidden')
  fireEvent.click(reset)
  expect(screen.getByTestId('study')).not.toHaveAttribute('data-minute-hidden')
  expect(column.parentElement!.style.paddingInline).toBe('')
  fireEvent.keyDown(window, { key: 'c' })
  expect(screen.queryByTestId('study-settings')).not.toBeInTheDocument()
  expect(document.documentElement).not.toHaveAttribute('data-screen-panel')
  localStorage.clear()
})

it('D apre le domande dell’unità anche in zen', () => {
  renderStudy()
  fireEvent.keyDown(window, { key: 'z' })
  fireEvent.keyDown(window, { key: 'd' })
  expect(screen.getByTestId('recall-session-page')).toBeInTheDocument()
})

it('S/E/G non rimontano il testo e non spostano lo scroll', async () => {
  renderStudy()
  await waitFor(() => expect(api.list).toHaveBeenCalled())
  const text = screen.getByTestId('study-text')
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const by = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  for (const key of ['s', 'e', 'g', 'E']) fireEvent.keyDown(window, { key, shiftKey: key === 'E' })
  expect(screen.getByTestId('study-text')).toBe(text)
  expect(scroll).not.toHaveBeenCalled()
  expect(by).not.toHaveBeenCalled()
  scroll.mockRestore(); by.mockRestore()
})

it('M apre e chiude la sezione immagini, anche in zen', async () => {
  renderStudy()
  await waitFor(() => expect(screen.getByTestId('study-text')).toBeInTheDocument())
  const text = screen.getByTestId('study-text')
  const button = document.createElement('button')
  button.className = 'rt-unit-images-button'
  button.dataset.unitImages = '1.1'
  let opened = false
  const slot = document.createElement('div')
  slot.className = 'rt-image-strip-slot'
  slot.dataset.unitImages = '1.1'
  slot.hidden = true
  button.onclick = () => {
    opened = !opened
    slot.hidden = !opened
  }
  text.before(button)
  text.before(slot)

  fireEvent.keyDown(window, { key: 'm' })
  expect(slot.hidden).toBe(false)

  fireEvent.keyDown(window, { key: 'm' })
  expect(slot.hidden).toBe(true)

  fireEvent.keyDown(window, { key: 'z' })
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')

  fireEvent.keyDown(window, { key: 'm' })
  expect(slot.hidden).toBe(false)

  fireEvent.keyDown(window, { key: 'm' })
  expect(slot.hidden).toBe(true)

  button.remove()
  slot.remove()
})

it('Maiusc + M apre la lavagna dell’unità, si sposta dalla sua barra e funziona in Zen', () => {
  localStorage.clear()
  const original = unitsState[0]
  unitsState[0] = { ...original, html: '<p>Il rene</p><p><img src="assets/images/schema.png" alt="Schema"></p>' }
  try {
    renderStudy()
    const study = screen.getByTestId('study')
    fireEvent.keyDown(window, { key: 'M', shiftKey: true })
    expect(study).toHaveAttribute('data-split-layout', 'vertical')
    const board = screen.getByRole('region', { name: 'Lavagna' })
    expect(within(board).getByRole('img', { name: 'Schema' })).toHaveAttribute('src', '/api/v1/lessons/1/assets/images/schema.png')
    const divider = screen.getByRole('separator', { name: 'Dimensione della lavagna' })
    expect(divider).toHaveAttribute('aria-orientation', 'horizontal')
    fireEvent.keyDown(divider, { key: 'End' })
    expect(divider.getAttribute('aria-valuenow')).toBe(divider.getAttribute('aria-valuemax'))
    fireEvent.click(within(board).getByTestId('image-viewer-split'))
    expect(study).toHaveAttribute('data-split-layout', 'horizontal')
    expect(divider).toHaveAttribute('aria-orientation', 'vertical')
    expect(divider).toHaveAttribute('aria-valuenow', '50')
    fireEvent.keyDown(divider, { key: 'ArrowLeft' })
    expect(divider).toHaveAttribute('aria-valuenow', '55')
    expect(screen.getByTestId('study-text')).toHaveAttribute('data-unit-id', '1.1')
    fireEvent.keyDown(window, { key: 'z' })
    expect(board).toHaveAttribute('data-minimal', 'true')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(study).toHaveAttribute('data-zen', 'true')
    expect(screen.queryByTestId('study-board')).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'z' })
    fireEvent.click(screen.getByRole('button', { name: /^Unità 2:/ }))
    fireEvent.click(screen.getByTestId('study-split-toggle'))
    // Lo Studio si ricorda il posto scelto dalla barra della lavagna; la zen ha il suo.
    expect(study).toHaveAttribute('data-split-layout', 'horizontal')
    expect(within(screen.getByTestId('study-board')).queryByRole('img')).not.toBeInTheDocument()
  } finally {
    unitsState[0] = original
  }
})

it('il triplo clic non seleziona il paragrafo', async () => {
  renderStudy()
  await waitFor(() => expect(api.list).toHaveBeenCalled())
  fireEvent.click(screen.getByTestId('highlight-pen'))
  expect(fireEvent.mouseDown(screen.getByTestId('study-text'), { detail: 3 })).toBe(false)
  expect(api.add).not.toHaveBeenCalled()
})

it.each(['evidenzia', 'gomma'])('il clic destro toglie un’evidenziazione in modalità %s', async mode => {
  api.list.mockResolvedValueOnce([{ id: 3, unit_id: '1.1', color: 2, source: { startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 3 }, endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 7 }, text: 'rene', id: 'a' } }])
  renderStudy()
  await waitFor(() => expect(screen.getByTestId('study-text').querySelector('.rt-hl')).toBeInTheDocument())
  if (mode === 'gomma') fireEvent.click(screen.getByTestId('highlight-eraser'))
  expect(fireEvent.contextMenu(screen.getByTestId('study-text').querySelector('.rt-hl')!)).toBe(false)
  await waitFor(() => expect(api.remove).toHaveBeenCalledWith(1, 3))
  expect(screen.getByTestId('study-text').querySelector('.rt-hl')).not.toBeInTheDocument()
  expect(fireEvent.contextMenu(screen.getByTestId('study-text'))).toBe(true)
})

it('al bordo la linguetta dura 5 s, si rinnova, si ferma col mouse e la freccia opposta la chiude', () => {
  vi.useFakeTimers()
  renderStudy()
  fireEvent.keyDown(window, { key: 'ArrowRight' })
  fireEvent.keyDown(window, { key: 'ArrowRight' })
  expect(screen.getByTestId('lesson-jump-tab-right')).toBeVisible()
  act(() => { vi.advanceTimersByTime(4000) })
  fireEvent.keyDown(window, { key: 'ArrowRight' })
  act(() => { vi.advanceTimersByTime(4000) })
  expect(screen.getByTestId('lesson-jump-tab-right')).toBeVisible()
  fireEvent.mouseEnter(screen.getByTestId('lesson-jump-tab-right'))
  act(() => { vi.advanceTimersByTime(6000) })
  expect(screen.getByTestId('lesson-jump-tab-right')).toBeVisible()
  fireEvent.mouseLeave(screen.getByTestId('lesson-jump-tab-right'))
  act(() => { vi.advanceTimersByTime(5000) })
  expect(screen.queryByTestId('lesson-jump-tab-right')).not.toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'ArrowRight' })
  fireEvent.keyDown(window, { key: 'ArrowLeft' })
  expect(screen.queryByTestId('lesson-jump-tab-right')).not.toBeInTheDocument()
})

it('la zen condivisa resta accesa quando la route rimonta il flusso', async () => {
  const { StudyZenContext } = await import('@/lib/zen')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const renderFlow = (key: string) => <QueryClientProvider client={client}><MemoryRouter>
    <StudyZenContext value={[true, () => undefined]}><StudyFlow key={key} lessons={[LESSON]} back={{ to: '/', label: 'Esci' }} /></StudyZenContext>
  </MemoryRouter></QueryClientProvider>
  const view = render(renderFlow('prima-lezione'))
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')
  view.rerender(renderFlow('seconda-lezione'))
  expect(screen.getByTestId('study')).toHaveAttribute('data-zen', 'true')
})

it('il gruppo degli strumenti dello Studio si apre solo col clic, resta aperto dopo una scelta e si chiude con Fatto o Esc', () => {
  vi.useFakeTimers()
  renderStudy()
  const toggle = screen.getByTestId('study-tools-toggle')
  expect(toggle).toBeVisible()
  expect(toggle).toHaveAttribute('aria-label', 'Strumenti')
  const toolsGroup = screen.getByTestId('highlight-tools')
  expect(toolsGroup).toHaveClass('hidden')

  // Passaggio del mouse e focus non aprono il gruppo
  fireEvent.pointerEnter(toggle.parentElement!)
  fireEvent.focusIn(toggle.parentElement!)
  expect(screen.getByTestId('study-tools-toggle')).toBeVisible()
  expect(toolsGroup).toHaveClass('hidden')

  // Il clic apre il gruppo; la spunta Fatto è l'ultimo pulsante senza aria-pressed
  fireEvent.click(toggle)
  expect(screen.queryByTestId('study-tools-toggle')).not.toBeInTheDocument()
  expect(toolsGroup).not.toHaveClass('hidden')
  const doneBtn = screen.getByRole('button', { name: 'Fatto' })
  expect(doneBtn).not.toHaveAttribute('aria-pressed')
  const buttons = Array.from(toolsGroup.querySelectorAll('button'))
  expect(buttons[buttons.length - 1]).toBe(doneBtn)

  // Scegliere uno strumento (o aprire la conferma del cestino) non chiude il gruppo
  fireEvent.click(screen.getByTestId('highlight-pen'))
  fireEvent.click(screen.getByTestId('highlight-eraser'))
  fireEvent.click(screen.getByTestId('highlight-clear'))
  expect(screen.getByText('Togli tutte le evidenziazioni di questa unità?')).toBeInTheDocument()
  expect(toolsGroup).not.toHaveClass('hidden')

  // Clic fuori e attesa di 5 s non chiudono il gruppo
  fireEvent.pointerLeave(toolsGroup.parentElement!)
  act(() => { vi.advanceTimersByTime(5000) })
  fireEvent.pointerDown(document.body)
  expect(toolsGroup).not.toHaveClass('hidden')

  // La spunta Fatto chiude il gruppo e anche la conferma del cestino
  fireEvent.click(doneBtn)
  expect(toolsGroup).toHaveClass('hidden')
  expect(screen.queryByText('Togli tutte le evidenziazioni di questa unità?')).not.toBeInTheDocument()
  expect(screen.getByTestId('study-tools-toggle')).toBeVisible()

  // La scorciatoia funziona anche da chiuso e aggiorna l'icona
  fireEvent.keyDown(window, { key: 'e' })
  const toggleActive = screen.getByTestId('study-tools-toggle')
  expect(toggleActive).toBeVisible()
  expect(toggleActive.querySelector('.rt-hl-0')).toBeInTheDocument()

  // Clic riapre, Esc chiude subito
  fireEvent.click(toggleActive)
  expect(toolsGroup).not.toHaveClass('hidden')
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(toolsGroup).toHaveClass('hidden')
})

