/**
 * Citazioni delle unità nelle risposte della chat dello Studio: «[2.1]» o «[2.1, 3.4]» diventano
 * pulsanti che portano all'unità. Il link non salva l'id della lezione: segue la lezione in cui
 * si trova (la chat e i messaggi salvati sono della lezione e spariscono con lei). Un'unità che
 * non c'è più (scaletta rifatta) resta testo, attenuato, con un tooltip.
 */

const GROUP = /\[(\d+(?:\.\d+)*(?:\s*[,;–-]\s*\d+(?:\.\d+)*)*)\]/g
const ID = /\d+(?:\.\d+)*/g
const SKIP = 'code, pre, .katex, math, button, a, [data-unit-cite]'

export const UNIT_CITE_ATTR = 'data-unit-cite'

/** Trasforma le citazioni nel testo di root. `known` = id delle unità della lezione (null = non ancora noti: nessun link). */
export function linkUnitCitations(root: HTMLElement, known: ReadonlySet<string> | null): void {
  if (!known) return
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  const nodes: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n.textContent ?? '').includes('[')) nodes.push(n as Text)
  }
  for (const node of nodes) {
    const text = node.textContent ?? ''
    GROUP.lastIndex = 0
    if (!GROUP.test(text)) continue
    GROUP.lastIndex = 0
    const frag = document.createDocumentFragment()
    let last = 0
    for (let m = GROUP.exec(text); m; m = GROUP.exec(text)) {
      const inner = m[1]
      const innerStart = m.index + 1
      frag.append(text.slice(last, innerStart))
      let pos = 0
      ID.lastIndex = 0
      for (let id = ID.exec(inner); id; id = ID.exec(inner)) {
        frag.append(inner.slice(pos, id.index))
        // «[3]» senza punto e senza unità «3» è un numero qualunque: resta testo.
        frag.append(known.has(id[0]) || id[0].includes('.') ? citeElement(id[0], known.has(id[0])) : id[0])
        pos = id.index + id[0].length
      }
      frag.append(inner.slice(pos))
      last = innerStart + inner.length
    }
    frag.append(text.slice(last))
    node.replaceWith(frag)
  }
}

function citeElement(unitId: string, exists: boolean): HTMLElement {
  if (!exists) {
    const span = document.createElement('span')
    span.className = 'rt-unit-cite'
    span.dataset.missing = 'true'
    span.title = `L'unità ${unitId} non c'è più in questa lezione`
    span.textContent = unitId
    return span
  }
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'rt-unit-cite'
  button.setAttribute(UNIT_CITE_ATTR, unitId)
  button.title = `Vai all'unità ${unitId}`
  button.textContent = unitId
  return button
}

/** Per l'onClick del contenitore: l'unità del pulsante cliccato, se c'è. */
export function citedUnit(target: EventTarget | null): string | null {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  return el?.closest(`[${UNIT_CITE_ATTR}]`)?.getAttribute(UNIT_CITE_ATTR) ?? null
}
