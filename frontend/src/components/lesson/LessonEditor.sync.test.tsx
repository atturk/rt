import { act, fireEvent, render, screen } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRef, useEffect, useRef } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { imageKeys } from '@/api/images'
import { AudioProvider } from './audio'
import { LessonEditor, type LessonEditorActions } from './LessonEditor'
import { imageOccurrencesSignature, normalizeMarkdown } from './markdownNormalize'

const calls = vi.hoisted(() => ({ post: vi.fn(), put: vi.fn(), remove: vi.fn() }))

vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  api: {
    GET: vi.fn().mockResolvedValue({ data: {}, response: new Response('{}', { status: 200 }) }),
    POST: calls.post,
    PUT: calls.put,
    DELETE: calls.remove,
  },
}))
vi.mock('@atomic-editor/editor', async () => {
  const { EditorState: State } = await import('@codemirror/state')
  const { EditorView: View } = await import('@codemirror/view')
  return {
    AtomicCodeMirrorEditor: ({
      documentId,
      markdownSource,
      onMarkdownChange,
      editorHandleRef,
      extensions = [],
      readOnly = false,
      blurEditorOnMount,
    }: {
      documentId?: string
      markdownSource: string
      onMarkdownChange?: (s: string) => void
      editorHandleRef?: React.RefObject<{ getContentDOM: () => HTMLElement | null } | null>
      extensions?: unknown[]
      readOnly?: boolean
      blurEditorOnMount?: boolean
    }) => {
      const containerRef = useRef<HTMLDivElement>(null)
      const viewRef = useRef<EditorView | null>(null)
      const onChangeRef = useRef(onMarkdownChange)
      onChangeRef.current = onMarkdownChange

      useEffect(() => {
        if (!containerRef.current) return
        const view = new View({
          parent: containerRef.current,
          state: State.create({
            doc: markdownSource,
            extensions: [
              View.editable.of(!readOnly),
              View.updateListener.of((update) => {
                if (update.docChanged) onChangeRef.current?.(update.state.doc.toString())
              }),
              ...(extensions as never[]),
            ],
          }),
        })
        viewRef.current = view
        if (editorHandleRef) {
          editorHandleRef.current = { getContentDOM: () => view.contentDOM }
        }
        if (blurEditorOnMount) view.contentDOM.blur()
        return () => {
          view.destroy()
          viewRef.current = null
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [documentId])

      return <div ref={containerRef} data-testid="cm-host" />
    },
  }
})
vi.mock('./Enrichment', () => ({ EnrichmentPortals: () => null }))
vi.mock('./DocumentMenu', () => ({ DocumentMenu: ({ children }: { children: React.ReactNode }) => children }))

function getView(): EditorView {
  const content = document.querySelector('.cm-content')
  if (!content) throw new Error('CodeMirror .cm-content not found')
  const view = EditorView.findFromDOM(content as HTMLElement)
  if (!view) throw new Error('EditorView not found')
  return view
}

function renderEditor(markdown: string, actions?: React.RefObject<LessonEditorActions | null>, final = false) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const make = (md: string, isFinal = final) => (
    <QueryClientProvider client={query}>
      <MemoryRouter>
        <AudioProvider>
          <LessonEditor
            lessonId={1}
            document={{ markdown: md, html: '', sections: [], final: isFinal, pending: false }}
            hasAudio={false}
            ready
            locked={false}
            actionsRef={actions}
          />
        </AudioProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const utils = render(make(markdown, final))
  return { ...utils, rerenderDoc: (md: string, isFinal = final) => utils.rerender(make(md, isFinal)) }
}

beforeEach(() => {
  vi.clearAllMocks()
  calls.post.mockResolvedValue({ data: { token: 'lease' }, response: { ok: true } })
  calls.put.mockResolvedValue({
    data: { changed: true, units_changed: [], build_status: 'STALE', build_reason: '', orphan_issues: [] },
    response: { ok: true },
  })
  calls.remove.mockResolvedValue({ data: { message: 'ok' }, response: { ok: true } })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('LessonEditor sincronizzazione senza rimontaggio', () => {
  it('normalizeMarkdown ignora fine riga, spazi in fondo, a capo finali, zeri dei timecode e ./assets/images/', () => {
    expect(normalizeMarkdown('01:05\r\nTesto   \n![a](./assets/images/p.png)\n\n')).toBe(
      '1:05\nTesto\n![a](assets/images/p.png)',
    )
  })

  it('eco normalizzato dopo il salvataggio non rimonta la view e conserva selezione e focus', async () => {
    const actions = createRef<LessonEditorActions>()
    const { rerenderDoc } = renderEditor('Testo iniziale', actions)

    const viewBefore = getView()
    act(() => {
      viewBefore.focus()
      viewBefore.dispatch({
        changes: { from: viewBefore.state.doc.length, insert: ' modificato' },
        selection: { anchor: 6, head: 10 },
      })
    })
    expect(viewBefore.hasFocus).toBe(true)

    await act(() => actions.current!.flush())
    expect(calls.put).toHaveBeenCalledOnce()

    // Torna dal server con un a capo in più alla fine
    rerenderDoc('Testo iniziale modificato\n')

    const viewAfter = getView()
    expect(viewAfter).toBe(viewBefore)
    expect(viewAfter.state.selection.main.anchor).toBe(6)
    expect(viewAfter.state.selection.main.head).toBe(10)
    expect(viewAfter.hasFocus).toBe(true)
    expect(screen.queryByTestId('external-update-notice')).toBeNull()
  })

  it('cambio vero mentre l editor ha il focus mostra Aggiorna senza sostituire il testo', () => {
    const { rerenderDoc } = renderEditor('Testo originale')

    const view = getView()
    act(() => {
      view.focus()
      view.dispatch({ selection: { anchor: 3, head: 8 } })
    })
    expect(view.hasFocus).toBe(true)

    rerenderDoc('Testo cambiato da un job esterno')

    expect(screen.getByTestId('external-update-notice')).toHaveTextContent('Il testo è cambiato')
    expect(getView()).toBe(view)
    expect(getView().state.doc.toString()).toBe('Testo originale')

    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna' }))

    expect(screen.queryByTestId('external-update-notice')).toBeNull()
    const updatedView = getView()
    expect(updatedView.state.doc.toString()).toBe('Testo cambiato da un job esterno')
    expect(updatedView.state.selection.main.anchor).toBe(3)
    expect(updatedView.state.selection.main.head).toBe(8)
    expect(updatedView.hasFocus).toBe(true)
  })

  it('imageOccurrencesSignature rileva copie e spostamenti tra unità e ignora testo normale', () => {
    const base = '## 1. Macro\n### 1.1 Prima\n![a](assets/images/a.png)\n### 1.2 Seconda\nTesto'
    const textChanged = '## 1. Macro\n### 1.1 Prima\n![a](assets/images/a.png#w=200)\n### 1.2 Seconda\nTesto diverso'
    const copied = '## 1. Macro\n### 1.1 Prima\n![a](assets/images/a.png)\n### 1.2 Seconda\n![a](assets/images/a.png)'
    const moved = '## 1. Macro\n### 1.1 Prima\nTesto\n### 1.2 Seconda\n![a](assets/images/a.png)'

    expect(imageOccurrencesSignature(base)).toBe(imageOccurrencesSignature(textChanged))
    expect(imageOccurrencesSignature(base)).not.toBe(imageOccurrencesSignature(copied))
    expect(imageOccurrencesSignature(base)).not.toBe(imageOccurrencesSignature(moved))
  })

  it('aggiungere una copia della stessa immagine in un’altra unità invalida imageKeys.list', async () => {
    const initial = '## 1. Sezione\n### 1.1 Prima\n![a](assets/images/a.png)\n### 1.2 Seconda\nTesto'
    const actions = createRef<LessonEditorActions>()
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidateSpy = vi.spyOn(query, 'invalidateQueries')

    render(
      <QueryClientProvider client={query}>
        <MemoryRouter>
          <AudioProvider>
            <LessonEditor
              lessonId={7}
              document={{ markdown: initial, html: '', sections: [], final: false, pending: false }}
              hasAudio={false}
              ready
              locked={false}
              actionsRef={actions}
            />
          </AudioProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const view = getView()
    act(() => {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: '\n![a](assets/images/a.png)' },
      })
    })

    await act(() => actions.current!.flush())
    expect(calls.put).toHaveBeenCalledOnce()
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: imageKeys.list(7) })
  })
})
