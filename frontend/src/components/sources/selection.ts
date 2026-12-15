export type SelectionState = {
  selected: string[]
  anchor: string | null
  focus: string | null
}

export const EMPTY_SELECTION: SelectionState = { selected: [], anchor: null, focus: null }

export type SelectionModifiers = {
  shift?: boolean
  meta?: boolean
}

/** Gestisce clic semplice, Shift+clic (intervallo da anchor) e ⌘/Ctrl+clic (aggiungi/togli). */
export function clickSelection(
  state: SelectionState,
  names: string[],
  clicked: string,
  modifiers: SelectionModifiers = {},
): SelectionState {
  if (!names.includes(clicked)) return reconcileSelection(state, names)

  if (modifiers.shift && state.anchor !== null && names.includes(state.anchor)) {
    const a = names.indexOf(state.anchor)
    const b = names.indexOf(clicked)
    const [lo, hi] = a <= b ? [a, b] : [b, a]
    return {
      selected: names.slice(lo, hi + 1),
      anchor: state.anchor,
      focus: clicked,
    }
  }

  if (modifiers.meta) {
    const exists = state.selected.includes(clicked)
    const selected = exists
      ? state.selected.filter((n) => n !== clicked)
      : names.filter((n) => n === clicked || state.selected.includes(n))
    if (selected.length === 0) return EMPTY_SELECTION
    const focus = exists
      ? (state.focus && selected.includes(state.focus) ? state.focus : selected[selected.length - 1])
      : clicked
    return {
      selected,
      anchor: exists ? focus : clicked,
      focus,
    }
  }

  if (state.selected.length === 1 && state.selected[0] === clicked) {
    return EMPTY_SELECTION
  }

  return { selected: [clicked], anchor: clicked, focus: clicked }
}

/** Seleziona tutti i file nella lista mantenendo il focus corrente se presente. */
export function selectAllSelection(names: string[], currentFocus: string | null = null): SelectionState {
  if (names.length === 0) return EMPTY_SELECTION
  const focus = currentFocus && names.includes(currentFocus) ? currentFocus : names[0]
  return { selected: [...names], anchor: focus, focus }
}

/** Rimuove dalla selezione i nomi che non esistono più e mantiene l'ordine della lista. */
export function reconcileSelection(state: SelectionState, names: string[]): SelectionState {
  const available = new Set(names)
  const selected = names.filter((n) => state.selected.includes(n))
  if (selected.length === 0) return EMPTY_SELECTION
  const focus = state.focus && selected.includes(state.focus) ? state.focus : selected[0]
  const anchor = state.anchor && available.has(state.anchor) ? state.anchor : focus
  return { selected, anchor, focus }
}
