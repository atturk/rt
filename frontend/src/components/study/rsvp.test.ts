import { describe, expect, it } from 'vitest'

import {
  adaptWord, endsSentence, fitFormula, focusIndex, formulaMetrics, graveWord, isFullStop, nextSentence, previousSentence, readUnitWords, remainingSeconds,
  surrounding, wordDelay, type Word,
  wallLines,
} from './rsvp'

const words = (text: string): Word[] => text.split(' ').map((t) => ({ text: t, para: 0 }))

describe('lettura veloce', () => {
  it('due soli stati: la virgola chiude solo con l’opzione', () => {
    expect(endsSentence('fine.')).toBe(true)
    expect(endsSentence('davvero?»')).toBe(true)
    expect(endsSentence('così…')).toBe(true)
    expect(isFullStop('virgola,', false)).toBe(false)
    expect(isFullStop('virgola,', true)).toBe(true)
    expect(isFullStop('elenco:', true)).toBe(true)
    expect(isFullStop('parola', true)).toBe(false)
  })

  it('tempi: base, parole lunghe, pausa a fine frase, ripartenza graduale', () => {
    const prefs = { wpm: 300, pauseMs: 400, comma: false }
    expect(wordDelay('rene', prefs)).toBe(200)
    expect(wordDelay('fisiopatologia', prefs)).toBeCloseTo(200 * (1 + 6 * 0.06))
    expect(wordDelay('rene.', prefs)).toBe(600)
    expect(wordDelay('rene,', prefs)).toBe(200)
    expect(wordDelay('rene,', { ...prefs, comma: true })).toBe(600)
    expect(wordDelay('rene', prefs, 5)).toBeCloseTo(200 * 1.6)
  })

  it('lettera di fuoco al 25, 35 o 50 % delle lettere, punteggiatura esclusa', () => {
    expect(focusIndex('fisiologia', 'prima')).toBe(2)
    expect(focusIndex('fisiologia', 'bilanciata')).toBe(3)
    expect(focusIndex('fisiologia', 'dopo')).toBe(5)
    expect(focusIndex('«rene»', 'bilanciata')).toBe(2)
    expect(focusIndex('a', 'dopo')).toBe(0)
  })

  it('frase precedente e successiva', () => {
    const w = words('Uno due. Tre quattro cinque. Sei.')
    expect(nextSentence(w, 0)).toBe(2)
    expect(nextSentence(w, 3)).toBe(5)
    expect(previousSentence(w, 4)).toBe(2)
    expect(previousSentence(w, 2)).toBe(0)
    expect(previousSentence(w, 0)).toBe(0)
  })

  it('testo intorno: la frase prima sopra, il resto sotto, massimo 12 parole', () => {
    const w = words('Prima frase. Il rene filtra il sangue ogni giorno. Dopo.')
    expect(surrounding(w, 4)).toEqual({ before: 'Il rene', after: 'il sangue ogni giorno.' })
    expect(surrounding(w, 2).before).toBe('')
    const long = words(Array.from({ length: 30 }, (_, i) => `p${i}`).join(' '))
    expect(surrounding(long, 20).before.split(' ')).toHaveLength(12)
  })

  it('tempo che manca', () => {
    expect(remainingSeconds(301, 0, 300)).toBe(60)
    expect(remainingSeconds(10, 9, 300)).toBe(0)
  })

  it('legge testo e formule, conservando i segnaposto di immagini e tabelle', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>Il <b>pa</b>rametro <span class="katex">x^2</span> cresce.</p>'
      + '<p>Vedi <img alt="grafico"> sotto.</p><table><tr><td>cella</td></tr></table><ul><li>Fine.</li></ul>'
    const { words: read, paragraphs } = readUnitWords(root)
    expect(read.map((w) => w.text)).toEqual(['Il', 'parametro', 'x^2', 'cresce.', 'Vedi', 'sotto.', 'Fine.'])
    expect(read.map((w) => w.para)).toEqual([0, 0, 0, 0, 1, 1, 3])
    expect(paragraphs[0].map((p) => p.text)).toEqual(['Il', 'parametro', 'x^2', 'cresce.'])
    expect(paragraphs[1].map((p) => p.text)).toEqual(['Vedi', '[immagine]', 'sotto.'])
    expect(paragraphs[2]).toEqual([{ text: '[tabella]', index: null }])
  })
})

const FORMULAS = [
  ['z', 1, 0, false, 200],
  ['Ca^{2+}', 4, 0, false, 200],
  [String.raw`x_{\max}`, 2, 0, false, 200],
  [String.raw`\sum_{i=1}^{6} x_i`, 6, 1, true, 800],
  [String.raw`z = \frac{x - x_{\min}}{x_{\max} - x_{\min}}`, 11, 1, true, 1050],
] as const
const formula = (tex: string): Word => ({ text: tex, para: 0, math: { html: '<math/>', tex, complex: formulaMetrics(tex).complex } })
const formulaPrefs = { wpm: 300, pauseMs: 400, comma: false, formulaPause: 'adattiva', formulaMs: 2000 } as const

it.each(FORMULAS)('classificazione e durata della tabella: %s', (tex, atoms, structures, complex, ms) => {
  expect(formulaMetrics(tex)).toEqual({ atoms, structures, complex })
  expect(wordDelay(formula(tex), formulaPrefs)).toBe(ms)
  expect(graveWord(formula(tex), formulaPrefs)).toBe(complex)
  expect(wordDelay(formula(tex), { ...formulaPrefs, formulaPause: 'standard' })).toBe(200)
  expect(graveWord(formula(tex), { ...formulaPrefs, formulaPause: 'standard' })).toBe(false)
  expect(wordDelay(formula(tex), { ...formulaPrefs, formulaPause: 'personalizzata' })).toBe(complex ? 2000 : 200)
})
it('conta ambienti e formattazione, e aggiunge la pausa dopo la formula', () => {
  expect(formulaMetrics(String.raw`\begin{matrix}a&b\end{matrix}`)).toEqual({ atoms: 3, structures: 1, complex: true })
  expect(formulaMetrics(String.raw`\mathrm{Ca}\,^{2+}`)).toEqual({ atoms: 4, structures: 0, complex: false })
  expect(wordDelay({ ...formula(String.raw`\sqrt{x}`), text: 'formula.' }, formulaPrefs)).toBe(950)
})
it('legge una formula in linea e una a blocco, clona l’HTML e associa la punteggiatura', () => {
  const root = document.createElement('div')
  root.innerHTML = '<p>Leggi <span class="katex"><span>Ca</span><annotation encoding="application/x-tex">Ca^{2+}</annotation></span>.</p>'
    + '<div class="katex-display"><span class="katex"><annotation encoding="application/x-tex">\\sqrt{x}</annotation></span></div>'
    + '<p><math display="block"><semantics><mi>z</mi><annotation encoding="application/x-tex">z</annotation></semantics></math></p>'
  const result = readUnitWords(root)
  const math = result.words.filter(w => w.math)
  expect(math).toHaveLength(3)
  expect(math[0]).toMatchObject({ text: 'Ca^{2+}.', math: { tex: 'Ca^{2+}', complex: false } })
  expect(math[1].math?.complex).toBe(true)
  expect(math[2].math?.complex).toBe(false)
  expect(math[0].math?.html).toContain('class="katex"')
  expect(result.paragraphs.flat().filter(p => p.math)).toHaveLength(3)
  expect(result.paragraphs.flat().map(p => p.text)).not.toContain('[formula]')
})

it('riconosce evidenziazioni annidate e parole divise, senza dipendere dal colore', () => {
  const root = document.createElement('div')
  root.innerHTML = '<p>Il <span class="rt-hl rt-hl-0">rene <b>filtra</b></span> <span class="rt-hl rt-hl-4">san</span>gue ogni giorno.</p>'
  const { words, paragraphs } = readUnitWords(root)
  expect(words.map(w => [w.text, w.hl])).toEqual([
    ['Il', undefined], ['rene', 0], ['filtra', 0], ['sangue', 4], ['ogni', undefined], ['giorno.', undefined],
  ])
  expect(paragraphs[0].filter(p => p.hl !== undefined).map(p => p.text)).toEqual(['rene', 'filtra', 'sangue'])
  expect(wordDelay(words[1], { ...formulaPrefs, slowHighlights: true })).toBe(260)
  expect(wordDelay(words[1], { ...formulaPrefs, slowHighlights: false })).toBe(200)
  expect(wordDelay(words[0], { ...formulaPrefs, slowHighlights: true })).toBe(200)
})

it('una parola in rt-hl-2 ha hl === 2, una in rt-hl-0 ha hl === 0', () => {
  const root = document.createElement('div')
  root.innerHTML = '<p><span class="rt-hl rt-hl-2">azzurro</span> e <span class="rt-hl rt-hl-0">giallo</span></p>'
  const { words } = readUnitWords(root)
  expect(words.find(w => w.text === 'azzurro')?.hl).toBe(2)
  expect(words.find(w => w.text === 'giallo')?.hl).toBe(0)
})

describe('adattamento delle parole allo spazio disponibile', () => {
  const measure = (text: string) => text.length * 10
  const adapt = (text: string, width = 200) => adaptWord({ text, para: 2, hl: 1 }, 12, width, measure, 'bilanciata')
  it('conserva le parole corte e scala quelle che stanno almeno a 0,7', () => {
    expect(adapt('rene')[0].scale).toBe(1)
    const scaled = adapt('fisiopatologia')
    expect(scaled).toHaveLength(1)
    expect(scaled[0].scale).toBeGreaterThanOrEqual(.7)
    expect(scaled[0].scale).toBeLessThan(1)
  })
  it('divide un’impostazione senza perdere indice ed evidenziazione', () => {
    const pieces = adapt("un'impostazione")
    expect(pieces.map(p => p.text)).toEqual(["un'imposta-", 'zione'])
    expect(pieces.every(p => p.scale >= .7 && p.sourceIndex === 12 && p.hl !== undefined && p.para === 2)).toBe(true)
    expect(pieces.map(p => p.lastPiece)).toEqual([false, true])
  })
  it('il taglio dopo l’apostrofo non aggiunge un trattino', () => {
    expect(adapt("un'abcdefgh", 140).map(p => p.text)).toEqual(["un'", 'abcdefgh'])
  })
  it('divide una parola lunghissima in almeno tre pezzi', () => {
    const pieces = adapt('fisiopatologicamentefisiopatologica')
    expect(pieces.length).toBeGreaterThanOrEqual(3)
    expect(pieces.every(p => p.scale >= .7)).toBe(true)
    expect(pieces.slice(0, -1).every(p => p.text.endsWith('-'))).toBe(true)
  })
  it('riserva pausa e clic grave all’ultimo pezzo', () => {
    const pieces = adapt("un'impostazione.")
    const prefs = { wpm: 300, pauseMs: 400, comma: true, formulaPause: 'standard' } as const
    expect(wordDelay(pieces[0], prefs)).toBe(wordDelay(pieces[0].text, { ...prefs, pauseMs: 0 }))
    expect(graveWord(pieces[0], prefs)).toBe(false)
    expect(wordDelay(pieces.at(-1)!, prefs)).toBe(600)
    expect(graveWord(pieces.at(-1)!, prefs)).toBe(true)
    expect(wordDelay({ text: 'fine,', para: 0, lastPiece: false }, prefs)).toBe(200)
  })
  it('lascia la scala delle formule al renderer dedicato', () => {
    expect(adaptWord(formula('z'), 3, 40, measure, 'prima')).toMatchObject([
      { sourceIndex: 3, scale: 1, lastPiece: true, math: { tex: 'z' } },
    ])
  })
})

describe('fitFormula · adattamento formule nella lettura veloce (4.3.3b3 piano 6)', () => {
  it('una formula stretta resta a 1', () => {
    const res = fitFormula({ width: 250, height: 40 }, { width: 800, height: 300 })
    expect(res.scale).toBe(1)
    expect(res.boxWidth).toBe(250)
    expect(res.boxHeight).toBe(40)
    expect(res.scrollable).toBe(false)
  })

  it('una larga scala fino a entrare', () => {
    const res = fitFormula({ width: 1000, height: 50 }, { width: 500, height: 300 })
    expect(res.scale).toBeCloseTo(0.5)
    expect(res.boxWidth).toBeCloseTo(500)
    expect(res.boxHeight).toBeCloseTo(25)
    expect(res.scrollable).toBe(false)
  })

  it('una alta scala in altezza', () => {
    const res = fitFormula({ width: 300, height: 400 }, { width: 800, height: 200 })
    expect(res.scale).toBeCloseTo(0.5)
    expect(res.boxHeight).toBeCloseTo(200)
    expect(res.boxWidth).toBeCloseTo(150)
    expect(res.scrollable).toBe(false)
  })

  it('sotto il minimo restituisce il minimo e chiede lo scorrimento', () => {
    const res = fitFormula({ width: 4000, height: 40 }, { width: 600, height: 300 }, 0.35)
    expect(res.scale).toBe(0.35)
    expect(res.boxWidth).toBeCloseTo(1400)
    expect(res.boxHeight).toBeCloseTo(14)
    expect(res.scrollable).toBe(true)
  })

  it('gestisce dimensioni nulle o negative restituendo scala 1 non scorrevole', () => {
    expect(fitFormula({ width: 0, height: 0 }, { width: 500, height: 300 })).toEqual({
      scale: 1,
      boxWidth: 0,
      boxHeight: 0,
      scrollable: false,
    })
  })
})

describe('pauseFlow', () => {
  it('prende le parole prima e dopo senza fermarsi alla frase', async () => {
    const { pauseFlow } = await import('./rsvp')
    const words = ['A.', 'b', 'c.', 'd'].map((text) => ({ text, para: 0 })) as Parameters<typeof pauseFlow>[0]
    expect(pauseFlow(words, 2).before.map((w) => w.text)).toEqual(['A.', 'b'])
    expect(pauseFlow(words, 2).after.map((w) => w.text)).toEqual(['d'])
    expect(pauseFlow(words, 0).before).toEqual([])
    expect(pauseFlow(words, 3, 1).before.map((w) => w.text)).toEqual(['c.'])
  })
})

describe('wallLines', () => {
  it('riempie le righe fino alla larghezza, in avanti e all’indietro dalla parola ferma', () => {
    const widths = [30, 30, 30, 30, 30]
    // larghezza 100, spazio 5: stanno 3 parole (30+5+30+5+30 = 100)
    expect(wallLines(widths, 5, 100, true)).toEqual([[0, 1, 2], [3, 4]])
    // all'indietro la riga piena è quella attaccata alla parola: la corta resta in cima
    expect(wallLines(widths, 5, 100, false)).toEqual([[2, 3, 4], [0, 1]])
    expect(wallLines(widths, 5, 100, false, 1)).toEqual([[2, 3, 4]])
  })

  it('una parola più larga della riga sta da sola', () => {
    expect(wallLines([30, 200, 30], 5, 100, true)).toEqual([[0], [1], [2]])
  })
})
