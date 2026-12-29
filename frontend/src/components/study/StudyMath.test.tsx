import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { UnitText } from './Study'
import { sourceRange } from '@/lib/sourceText'
import { readUnitWords } from './rsvp'

const source = String.raw`Il dominio $D$ contiene $(x, y, z)$ e $\underline{R}_{12}$, con grassetto.`
const unit = { id: '1.1', title: 'Formule', html: `<p>${source.replace('grassetto', '<strong>grassetto</strong>')}</p>`, questions: 0, pending: {}, status: 'da-imparare' as const }

function select(root: HTMLElement, start = 0, end = source.length) {
  const selection = window.getSelection()!
  const range = sourceRange(root, start, end)!
  range.getBoundingClientRect = () => new DOMRect(10, 10, 100, 20)
  selection.removeAllRanges(); selection.addRange(range)
  fireEvent(document, new Event('selectionchange'))
}

it('copia il LaTeX con evidenziatore spento e lo mostra soltanto durante la selezione', async () => {
  render(<UnitText lessonId={1} unit={unit} highlightMode={null} onReady={vi.fn()} />)
  const root = screen.getByTestId('study-text')
  await waitFor(() => expect(root.querySelectorAll('.rt-math-src')).toHaveLength(3))
  select(root)
  await waitFor(() => expect(root.querySelectorAll('math.rt-math-raw')).toHaveLength(3))
  const setData = vi.fn()
  fireEvent.copy(root, { clipboardData: { setData } })
  expect(setData).toHaveBeenCalledWith('text/plain', source)
  const words = readUnitWords(root).words
  expect(words.filter(w => w.math)).toHaveLength(3)
  expect(words.filter(w => w.math).every(w => !w.math!.html.includes('rt-math-raw'))).toBe(true)
  expect(words.some(w => w.text.includes('$'))).toBe(false)
  window.getSelection()!.removeAllRanges(); fireEvent(document, new Event('selectionchange'))
  await waitFor(() => expect(root.querySelector('.rt-math-raw')).toBeNull())
})

it('lascia la copia al browser quando la selezione non tocca formule e converte anche con Ctrl+A', async () => {
  render(<div><h2>Titolo</h2><UnitText lessonId={1} unit={unit} highlightMode={null} onReady={vi.fn()} /></div>)
  const root = screen.getByTestId('study-text')
  await waitFor(() => expect(root.querySelectorAll('.rt-math-src')).toHaveLength(3))
  select(root, 0, 3)
  const setData = vi.fn()
  fireEvent.copy(root, { clipboardData: { setData } })
  expect(setData).not.toHaveBeenCalled()
  const all = document.createRange(); all.selectNodeContents(document.body)
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(all)
  fireEvent(document, new Event('selectionchange'))
  await waitFor(() => expect(root.querySelectorAll('math.rt-math-raw')).toHaveLength(3))
  fireEvent.copy(root, { clipboardData: { setData } })
  expect(setData).toHaveBeenCalledWith('text/plain', `1.1 Formule\n\n${source}`)
})

it('Studio: graffetta, immagini della sezione e immagini nel testo separate', () => {
  const imagesUnit = { ...unit, start_formatted: '00:00', immagini_sezione: ['slide.png'], html: '<p><img src="assets/images/slide.png" alt="Slide.pdf, p. 2"></p><p>Testo</p><p><img src="assets/images/inline.png#w=240" width="240"></p>' }
  const view = render(<UnitText lessonId={1} unit={imagesUnit} highlightMode={null} onReady={vi.fn()} />)
  const button = screen.getByRole('button', { name: 'Mostra le immagini · M' })
  expect(button).toHaveTextContent('1')
  expect(button.previousElementSibling).toHaveTextContent('00:00')
  fireEvent.click(button)
  expect(view.container.querySelector<HTMLElement>('.rt-unit-images-section')!.hidden).toBe(false)
  expect(view.container.querySelectorAll('.rt-unit-images-section .thumb')).toHaveLength(1)
  expect(view.container.querySelector('p img[width="240"]')).toBeInTheDocument()
})

it('Studio: badge numero sezione sugli allegati macro ereditati e conteggio nella graffetta', () => {
  const macroUnit = {
    ...unit,
    id: '2.1',
    start_formatted: '03:00',
    immagini_sezione: ['propria.png', 'sezione.png'],
    immagini_sezione_macro: ['sezione.png'],
    html: '<p><img src="assets/images/propria.png" alt="Slide.pdf, p. 1"></p><p><img src="assets/images/sezione.png" alt="Macro.pdf, p. 5"></p><p>Testo</p>',
  }
  const view = render(<UnitText lessonId={1} unit={macroUnit} highlightMode={null} onReady={vi.fn()} />)
  const button = screen.getByRole('button', { name: 'Mostra le immagini · M' })
  expect(button).toHaveTextContent('2')
  fireEvent.click(button)
  const badges = view.container.querySelectorAll('.rt-unit-images-section .thumb .macro')
  expect(badges).toHaveLength(1)
  expect(badges[0]).toHaveTextContent('2.')
  expect(badges[0]).toHaveAttribute('aria-label', 'Allegato della sezione 2')
})

it('Studio: con «Media dell’unità sempre aperti» la striscia si apre da sola', () => {
    const imagesUnit = { ...unit, start_formatted: '00:00', immagini_sezione: ['slide.png'], html: '<p><img src="assets/images/slide.png" alt="Slide.pdf, p. 2"></p><p>Testo</p>' }
  const view = render(<UnitText lessonId={1} unit={imagesUnit} highlightMode={null} onReady={vi.fn()} mediaOpen />)
  expect(view.container.querySelector<HTMLElement>('.rt-unit-images-section')!.hidden).toBe(false)
  expect(screen.getByRole('button', { name: 'Nascondi le immagini · M' })).toHaveAttribute('aria-expanded', 'true')
})
