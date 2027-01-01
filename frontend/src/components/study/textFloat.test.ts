import { expect, test } from 'vitest'

import { readUnitWords } from './rsvp'
import { anchorOf, findAnchor, putAtOffset, room, stampBox, takeOut } from './textFloat'
import { sourceTextOf } from '@/lib/sourceText'

const page = (html: string) => {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.append(root)
  return root
}
const marker = (name = 'rt-stamp') => Object.assign(document.createElement('span'), { className: name })

test('il segnaposto entra a inizio parola, non cambia il testo e tornando fuori lo ricuce', () => {
  const root = page('<p>Uno due tre</p><p>Quattro</p>')
  const text = sourceTextOf(root), mark = marker()
  putAtOffset(root, mark, 6) // dentro «due»
  expect(root.innerHTML).toBe('<p>Uno <span class="rt-stamp"></span>due tre</p><p>Quattro</p>')
  expect(sourceTextOf(root)).toBe(text)
  expect(anchorOf(root, mark)).toEqual({ offset: 4, before: 'Uno ', after: 'due treQuattro' })
  takeOut(mark)
  expect(root.querySelector('p')!.childNodes).toHaveLength(1)
})

test('formule e tabelle restano intere: il segnaposto va prima', () => {
  const root = page('<p>a <math data-rt-source="$x$"><mi>x</mi></math> b</p><table><tbody><tr><td>cella</td></tr></tbody></table>')
  const mark = marker('rt-board-slot')
  putAtOffset(root, mark, 3)
  expect(mark.nextElementSibling?.tagName.toLowerCase()).toBe('math')
  putAtOffset(root, mark, sourceTextOf(root).indexOf('cella') + 2)
  expect(mark.nextElementSibling?.tagName).toBe('TABLE')
  putAtOffset(root, mark, null)
  expect(root.lastChild).toBe(mark)
})

test('il punto si ritrova se il testo cambia prima, e si perde se le parole non ci sono più', () => {
  const text = 'La valvola aortica separa il ventricolo dall\'aorta e si apre in sistole.'
  const offset = text.indexOf('si apre')
  const saved = { offset, before: text.slice(0, offset), after: text.slice(offset) }
  expect(findAnchor(text, saved)).toBe(offset)
  expect(findAnchor(`Premessa nuova. ${text}`, saved)).toBe(offset + 16)
  expect(findAnchor(`${text.slice(0, offset)}poi si chiude del tutto.`, saved)).toBe(offset)
  expect(findAnchor('Un testo del tutto diverso, scritto da capo.', saved)).toBeNull()
})

test('la lettura veloce salta stampe e lavagna', () => {
  const root = page('<p>Uno due</p>')
  const mark = marker()
  mark.innerHTML = '<button>Modifica</button><img alt="Stampa">'
  putAtOffset(root, mark, 4)
  const { words, paragraphs } = readUnitWords(root)
  expect(words.map((word) => word.text)).toEqual(['Uno', 'due'])
  expect(paragraphs.flat()).toHaveLength(2)
})

test('spazio tolto al testo: accanto, nel margine o sotto', () => {
  expect(room(500, 300, 720)).toEqual({ side: 'right', size: 242, below: false })
  expect(room(740, 300, 720)).toEqual({ side: 'right', size: 0, below: false })
  expect(room(150, 400, 720)).toMatchObject({ below: true, size: 720 })
  // In zen il margine è più stretto: la stampa rientra; su una colonna stretta il testo va sotto.
  expect(stampBox({ side: 'right', width: 370, out: 130 }, 720, { left: 40, right: 40 })).toEqual({ width: 370, out: 40, below: false })
  expect(stampBox({ side: 'left', width: 370, out: 0 }, 420, { left: 0, right: 0 })).toMatchObject({ below: true })
})
