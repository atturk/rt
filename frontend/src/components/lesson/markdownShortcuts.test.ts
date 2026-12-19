import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'

import {
  editorCommands, editorKeymap, shortcutLabel, normalizeShortcut, isReservedShortcut,
  matchesShortcut,
  deleteLineOrParagraph,
  indentLessLines,
  indentMoreLines,
  markdownShortcuts,
  toggleBold,
  toggleCheckbox,
  toggleHighlight,
  toggleInlineCode,
  toggleItalic,
  toggleLink,
  toggleStrikethrough,
} from './markdownShortcuts'
import { timecodeLock } from './timecodeLock'

if (typeof Range !== 'undefined') {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => ({
    x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0,
    toJSON: () => {},
  } as DOMRect)
}

const views: EditorView[] = []

function createView(doc: string, options: { readOnly?: boolean; extensions?: any[] } = {}) {
  const extensions = [
    // come nell'editor: il parser Markdown (con barrato) dice dove sono grassetto, corsivo…
    markdown({ base: markdownLanguage }),
    markdownShortcuts,
    timecodeLock,
    ...(options.readOnly ? [EditorState.readOnly.of(true)] : []),
    ...(options.extensions ?? []),
  ]
  const state = EditorState.create({ doc, extensions })
  const view = new EditorView({ state })
  views.push(view)
  return view
}

afterEach(() => {
  while (views.length > 0) {
    views.pop()?.destroy()
  }
})

describe('markdownShortcuts - Grassetto e Corsivo (Mod-b, Mod-i)', () => {
  it('avvolge la selezione con **', () => {
    const view = createView('testo di prova')
    view.dispatch({ selection: { anchor: 0, head: 5 } })
    const res = toggleBold(view)
    expect(res).toBe(true)
    expect(view.state.doc.toString()).toBe('**testo** di prova')
  })

  it('toglie ** se la selezione è già avvolta', () => {
    const view = createView('**testo** di prova')
    view.dispatch({ selection: { anchor: 0, head: 9 } })
    const res = toggleBold(view)
    expect(res).toBe(true)
    expect(view.state.doc.toString()).toBe('testo di prova')
  })

  it('toglie ** se la parola selezionata è avvolta esternamente', () => {
    const view = createView('**testo** di prova')
    view.dispatch({ selection: { anchor: 2, head: 7 } })
    const res = toggleBold(view)
    expect(res).toBe(true)
    expect(view.state.doc.toString()).toBe('testo di prova')
  })

  it('senza selezione dentro una parola, avvolge la parola come Obsidian', () => {
    const view = createView('testo di prova')
    view.dispatch({ selection: { anchor: 2, head: 2 } })
    const res = toggleBold(view)
    expect(res).toBe(true)
    expect(view.state.doc.toString()).toBe('**testo** di prova')
  })

  it('senza selezione dentro una parola già avvolta, toglie i delimitatori', () => {
    const view = createView('**testo** di prova')
    view.dispatch({ selection: { anchor: 4, head: 4 } })
    const res = toggleBold(view)
    expect(res).toBe(true)
    expect(view.state.doc.toString()).toBe('testo di prova')
  })

  it('senza selezione in uno spazio vuoto, inserisce la coppia con il cursore in mezzo', () => {
    const view = createView('   ')
    view.dispatch({ selection: { anchor: 1, head: 1 } })
    const res = toggleBold(view)
    expect(res).toBe(true)
    expect(view.state.doc.toString()).toBe(' ****  ')
    expect(view.state.selection.main.head).toBe(3)
  })

  it('corsivo con Mod-i e non toglie ** di un grassetto', () => {
    const view = createView('testo di prova')
    view.dispatch({ selection: { anchor: 0, head: 5 } })
    toggleItalic(view)
    expect(view.state.doc.toString()).toBe('*testo* di prova')
    toggleItalic(view)
    expect(view.state.doc.toString()).toBe('testo di prova')

    const boldView = createView('**grassetto**')
    boldView.dispatch({ selection: { anchor: 2, head: 11 } })
    toggleItalic(boldView)
    // Non toglie ** perché è grassetto, bensì avvolge in corsivo
    expect(boldView.state.doc.toString()).toBe('***grassetto***')
  })
})

describe('markdownShortcuts - Barrato, Codice ed Evidenziato', () => {
  it('barrato con Mod-Shift-x (~~)', () => {
    const view = createView('cancellato')
    view.dispatch({ selection: { anchor: 0, head: 10 } })
    toggleStrikethrough(view)
    expect(view.state.doc.toString()).toBe('~~cancellato~~')
    toggleStrikethrough(view)
    expect(view.state.doc.toString()).toBe('cancellato')
  })

  it('codice inline con Mod-Shift-c (`)', () => {
    const view = createView('const x = 1')
    view.dispatch({ selection: { anchor: 0, head: 11 } })
    toggleInlineCode(view)
    expect(view.state.doc.toString()).toBe('`const x = 1`')
    toggleInlineCode(view)
    expect(view.state.doc.toString()).toBe('const x = 1')
  })

  it('evidenziato con Mod-Shift-h (==)', () => {
    const view = createView('importante')
    view.dispatch({ selection: { anchor: 0, head: 10 } })
    toggleHighlight(view)
    expect(view.state.doc.toString()).toBe('==importante==')
    toggleHighlight(view)
    expect(view.state.doc.toString()).toBe('importante')
  })
})

describe('markdownShortcuts - Link (Mod-k)', () => {
  it('avvolge testo in [testo]() con il cursore tra le parentesi tonde', () => {
    const view = createView('visita Google adesso')
    view.dispatch({ selection: { anchor: 7, head: 13 } })
    toggleLink(view)
    expect(view.state.doc.toString()).toBe('visita [Google]() adesso')
    expect(view.state.selection.main.head).toBe(16) // tra ( e )
  })

  it('avvolge un URL in [](url) con il cursore tra le quadre', () => {
    const view = createView('visita https://google.com adesso')
    view.dispatch({ selection: { anchor: 7, head: 25 } })
    toggleLink(view)
    expect(view.state.doc.toString()).toBe('visita [](https://google.com) adesso')
    expect(view.state.selection.main.head).toBe(8) // tra [ e ]
  })

  it('senza selezione inserisce []() con cursore tra le quadre', () => {
    const view = createView('')
    toggleLink(view)
    expect(view.state.doc.toString()).toBe('[]()')
    expect(view.state.selection.main.head).toBe(1)
  })
})

describe('markdownShortcuts - Casella di spunta (Mod-Enter)', () => {
  it('aggiunge la spunta se non c’è casella', () => {
    const view = createView('- elemento')
    view.dispatch({ selection: { anchor: 3, head: 3 } })
    toggleCheckbox(view)
    expect(view.state.doc.toString()).toBe('- [ ] elemento')
  })

  it('spunta una casella vuota', () => {
    const view = createView('- [ ] da fare')
    view.dispatch({ selection: { anchor: 6, head: 6 } })
    toggleCheckbox(view)
    expect(view.state.doc.toString()).toBe('- [x] da fare')
  })

  it('despunta una casella spuntata', () => {
    const view = createView('- [x] completato')
    view.dispatch({ selection: { anchor: 6, head: 6 } })
    toggleCheckbox(view)
    expect(view.state.doc.toString()).toBe('- [ ] completato')
  })

  it('su riga senza elenco aggiunge - [ ]', () => {
    const view = createView('compito')
    view.dispatch({ selection: { anchor: 2, head: 2 } })
    toggleCheckbox(view)
    expect(view.state.doc.toString()).toBe('- [ ] compito')
  })
})

describe('markdownShortcuts - Rientro (Mod-] e Mod-[)', () => {
  it('aumenta e riduce il rientro', () => {
    const view = createView('riga uno\nriga due')
    view.dispatch({ selection: { anchor: 0, head: 12 } })
    indentMoreLines(view)
    expect(view.state.doc.toString()).toBe('  riga uno\n  riga due')
    indentLessLines(view)
    expect(view.state.doc.toString()).toBe('riga uno\nriga due')
  })
})

describe('markdownShortcuts - Elimina paragrafo/riga (Mod-d)', () => {
  it('elimina la riga corrente e il suo a capo', () => {
    const view = createView('prima riga\nseconda riga\nterza riga')
    view.dispatch({ selection: { anchor: 15, head: 15 } })
    deleteLineOrParagraph(view)
    expect(view.state.doc.toString()).toBe('prima riga\nterza riga')
  })
})

describe('markdownShortcuts - Protezioni e anteprima di RT (il tasto si consuma senza modifiche)', () => {
  const DOC_WITH_LOCK = '### 1.1 Unità\n\n12:30\n\nTesto normale sotto.\n\n![Foto](assets/images/fig1.png)\n\n| Col A | Col B |\n| --- | --- |\n'

  it('non fa modifiche dentro un timecode bloccato', () => {
    const view = createView(DOC_WITH_LOCK)
    const pos = DOC_WITH_LOCK.indexOf('12:30') + 1
    view.dispatch({ selection: { anchor: pos, head: pos } })

    expect(toggleBold(view)).toBe(true)
    expect(toggleItalic(view)).toBe(true)
    expect(toggleLink(view)).toBe(true)
    expect(toggleCheckbox(view)).toBe(true)
    expect(deleteLineOrParagraph(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(DOC_WITH_LOCK)
  })

  it('non fa modifiche dentro un blocco immagine', () => {
    const view = createView(DOC_WITH_LOCK)
    const pos = DOC_WITH_LOCK.indexOf('assets/images')
    view.dispatch({ selection: { anchor: pos, head: pos } })

    expect(toggleBold(view)).toBe(true)
    expect(toggleCheckbox(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(DOC_WITH_LOCK)
  })

  it('non fa modifiche dentro una tabella', () => {
    const view = createView(DOC_WITH_LOCK)
    const pos = DOC_WITH_LOCK.indexOf('Col A')
    view.dispatch({ selection: { anchor: pos, head: pos } })

    expect(toggleBold(view)).toBe(true)
    expect(toggleCheckbox(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(DOC_WITH_LOCK)
  })

  it('in sola lettura (readOnly) non fa niente', () => {
    const view = createView('testo in sola lettura', { readOnly: true })
    view.dispatch({ selection: { anchor: 0, head: 5 } })

    expect(toggleBold(view)).toBe(true)
    expect(toggleItalic(view)).toBe(true)
    expect(toggleLink(view)).toBe(true)
    expect(toggleCheckbox(view)).toBe(true)
    expect(indentMoreLines(view)).toBe(true)
    expect(deleteLineOrParagraph(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('testo in sola lettura')
  })
})

describe('markdownShortcuts - testo già formattato (come Obsidian)', () => {
  const DOC = 'correlandole **sistematicamente con i quadri** riscontro'
  const at = (text: string, offset = 0) => DOC.indexOf(text) + offset

  it.each([
    ['solo il testo', at('sist'), at('quadri', 6)],
    ['testo con lo spazio dopo', at('sist'), at('quadri', 8)],
    ['testo con i delimitatori', at('**'), at('quadri', 8)],
    ['metà dei delimitatori (anteprima in linea)', at('**', 1), at('quadri', 7)],
    ['cursore in una parola in mezzo', at('con', 1), at('con', 1)],
    ['cursore nella prima parola', at('sist', 3), at('sist', 3)],
    ['selezione all\'indietro', at('quadri', 6), at('sist')],
  ])('Mod-b toglie il grassetto: %s', (_name, anchor, head) => {
    const view = createView(DOC)
    view.dispatch({ selection: { anchor, head } })
    expect(toggleBold(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('correlandole sistematicamente con i quadri riscontro')
  })

  it('Mod-i toglie il corsivo e lascia il grassetto', () => {
    const doc = 'a ***parola*** b'
    const view = createView(doc)
    view.dispatch({ selection: { anchor: doc.indexOf('parola') + 2 } })
    toggleItalic(view)
    expect(view.state.doc.toString()).toBe('a **parola** b')
  })

  it('gli spazi ai bordi della selezione restano fuori dai delimitatori', () => {
    const doc = 'uno due tre'
    const view = createView(doc)
    view.dispatch({ selection: { anchor: 3, head: 8 } })
    toggleBold(view)
    expect(view.state.doc.toString()).toBe('uno **due** tre')
  })
})

describe('registro dei comandi e keymap personale', () => {
  it('conserva tutte le predefinite della 4.2.1, incluse le sezioni', () => {
    expect(Object.fromEntries(editorCommands.filter(c => c.personalizzabile !== false && c.predefinita).map(c => [c.id, c.predefinita]))).toEqual({
      bold: 'Mod-b', italic: 'Mod-i', strike: 'Mod-Shift-x', code: 'Mod-Shift-c', highlight: 'Mod-Shift-h', link: 'Mod-k',
      checkbox: 'Mod-Enter', indent: 'Mod-]', unindent: 'Mod-[', 'delete-paragraph': 'Mod-d',
      fold: 'Mod-Alt-[', unfold: 'Mod-Alt-]', 'fold-all': 'Ctrl-Alt-Shift-[', 'unfold-all': 'Ctrl-Alt-Shift-]',
      'study-prev-unit': 'Alt-ArrowLeft', 'study-next-unit': 'Alt-ArrowRight',
      'study-copy-unit-markdown': 'Mod-Alt-c',
      'study-copy-unit-keywords': 'Mod-k',
    })
    expect(new Set(editorCommands.map(c => c.id)).size).toBe(editorCommands.length)
  })
  it('riconfigura una scorciatoia senza cambiare documento, selezione o EditorView', () => {
    const compartment = new Compartment()
    const view = new EditorView({ parent: window.document.body, state: EditorState.create({ doc: 'testo', extensions: [markdown(), compartment.of(editorKeymap({}))] }) })
    views.push(view)
    view.dispatch({ selection: { anchor: 0, head: 5 }, effects: compartment.reconfigure(editorKeymap({ bold: 'Mod-Shift-j' })) })
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, bubbles: true }))
    expect(view.state.doc.toString()).toBe('testo')
    expect(view.state.selection.main.to).toBe(5)
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', keyCode: 74, ctrlKey: true, shiftKey: true, bubbles: true }))
    expect(view.state.doc.toString()).toBe('**testo**')
    view.dispatch({ effects: compartment.reconfigure(editorKeymap({ bold: null })) })
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', keyCode: 74, ctrlKey: true, shiftKey: true, bubbles: true }))
    expect(view.state.doc.toString()).toBe('**testo**')
  })
  it('mostra i simboli Mac e riconosce le riservate anche con Ctrl e ordine diverso', () => {
    expect(shortcutLabel('Mod-Alt-Shift-b', true)).toBe('⌘⌥⇧B')
    expect(shortcutLabel('Mod-Alt-b', false)).toBe('Ctrl+Alt+B')
    expect(shortcutLabel('Alt-ArrowLeft', true)).toBe('⌥←')
    expect(shortcutLabel('Alt-ArrowRight', false)).toBe('Alt+→')
    expect(normalizeShortcut('Shift-Mod-Z', false)).toBe(normalizeShortcut('Ctrl-Shift-z', false))
    for (const key of ['Mod-z', 'Mod-Shift-z', 'Mod-c', 'Mod-v', 'Mod-x', 'Mod-a', 'Mod-f']) expect(isReservedShortcut(key)).toBe(true)
  })
  it('matchesShortcut confronta modificatori e tasto in modo accurato', () => {
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true }), 'Alt-ArrowLeft')).toBe(true)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowLeft' }), 'Alt-ArrowLeft')).toBe(false)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, ctrlKey: true }), 'Alt-ArrowLeft')).toBe(false)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true }), 'Alt-ArrowRight')).toBe(true)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowRight' }), 'Alt-ArrowRight')).toBe(false)
    expect(matchesShortcut(new KeyboardEvent('keydown', { key: 'ArrowLeft' }), null)).toBe(false)
  })
})
