import { describe, expect, it, vi } from 'vitest'
import * as domTooltip from '@/components/ui/dom-tooltip'
import { buildImageStripDOM, mountDocumentImageStrips } from './imageStripDOM'

// Il vero tooltip monta radici React che finiscono il lavoro dopo lo smontaggio di jsdom
// («window is not defined» a fine file): qui basta sapere che viene chiesto.
vi.mock('@/components/ui/dom-tooltip', () => ({
  mountDomTooltip: vi.fn(() => () => {}),
  unmountDomTooltip: vi.fn(),
}))

describe('imageStripDOM', () => {
  it('costruisce solo miniature, badge e pulsanti di scorrimento', () => {
    const tooltipSpy = vi.spyOn(domTooltip, 'mountDomTooltip')
    const images = [
      { src: '/img1.png', alt: 'Ipossia — Doc.pdf, pagina 1', caption: 'Ipossia', docName: 'Doc.pdf', pageNumber: 1 },
      { src: '/img2.png', alt: 'Doc.pdf, pagina 2', docName: 'Doc.pdf', pageNumber: 2 },
    ]
    const strip = buildImageStripDOM(images)
    expect(strip.classList.contains('rt-strip')).toBe(true)
    expect(strip.dataset.n).toBe('2')

    expect(strip.querySelector('.rt-strip-head')).toBeNull()

    const thumbs = strip.querySelectorAll('.thumb')
    expect(thumbs).toHaveLength(2)

    const firstThumb = thumbs[0] as HTMLButtonElement
    expect(firstThumb.getAttribute('aria-label')).toBe('Apri pagina 1')
    expect(tooltipSpy).toHaveBeenCalledWith(firstThumb, 'Ipossia')
    expect(firstThumb.querySelector('.pg')?.textContent).toBe('p. 1')
    const secondThumb = thumbs[1] as HTMLButtonElement
    expect(tooltipSpy).toHaveBeenCalledTimes(1)
    expect(secondThumb.querySelector('.pg')?.textContent).toBe('p. 2')
    tooltipSpy.mockRestore()
  })

  it('invia l’evento di apertura del visore al clic su una miniatura', () => {
    const images = [
      { src: '/img1.png', alt: 'Doc.pdf, pagina 1', docName: 'Doc.pdf', pageNumber: 1 },
      { src: '/img2.png', alt: 'Doc.pdf, pagina 2', docName: 'Doc.pdf', pageNumber: 2 },
    ]
    const onImageClick = vi.fn()
    const strip = buildImageStripDOM(images, { onImageClick })

    let eventDetail: unknown = null
    const listener = (e: Event) => {
      eventDetail = (e as CustomEvent).detail
    }
    window.addEventListener('rt-image-viewer-open', listener)

    const secondThumb = strip.querySelectorAll('.thumb')[1] as HTMLButtonElement
    secondThumb.click()

    expect(onImageClick).toHaveBeenCalledWith(1)
    expect(eventDetail).toEqual({ images, index: 1 })

    window.removeEventListener('rt-image-viewer-open', listener)
  })

  it('con il pannello aperto emette rt-media-select e non apre il visualizzatore; con il pannello chiuso apre il visualizzatore', () => {
    const images = [
      { src: '/api/v1/lessons/1/assets/images/foto.png', alt: 'Doc.pdf, pagina 1', docName: 'Doc.pdf', pageNumber: 1 },
    ]
    const strip = buildImageStripDOM(images)
    const thumb = strip.querySelector('.thumb') as HTMLButtonElement

    // 1. Con il pannello aperto
    const panelDiv = document.createElement('div')
    panelDiv.setAttribute('data-testid', 'enrichment-panel')
    document.body.appendChild(panelDiv)

    const mediaSelectListener = vi.fn()
    const viewerOpenListener = vi.fn()
    window.addEventListener('rt-media-select', mediaSelectListener)
    window.addEventListener('rt-image-viewer-open', viewerOpenListener)

    thumb.click()

    expect(mediaSelectListener).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { name: 'foto.png' } }),
    )
    expect(viewerOpenListener).not.toHaveBeenCalled()

    // 2. Con il pannello chiuso
    panelDiv.remove()
    mediaSelectListener.mockClear()
    viewerOpenListener.mockClear()

    thumb.click()

    expect(mediaSelectListener).not.toHaveBeenCalled()
    expect(viewerOpenListener).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { images, index: 0 } }),
    )

    window.removeEventListener('rt-media-select', mediaSelectListener)
    window.removeEventListener('rt-image-viewer-open', viewerOpenListener)
  })

  it('monta solo le immagini della sezione, con bottone prima del timer e chiusa per default', () => {
    const container = document.createElement('div')
    container.innerHTML = `<h3 data-unit-id="1.1">Titolo<span class="rt-unit-meta"><button class="rt-timecode">00:00</button></span></h3>
      <p data-unit-timecode="1.1">00:00</p>
      <p><img src="/img1.png" alt="Doc.pdf, pagina 1" /></p>
      <p><img src="/img2.png" alt="Doc.pdf, pagina 2" /></p>
      <p>Testo</p><p><img src="/single.png" alt="Singola" /></p>`
    document.body.append(container)
    const original = container.innerHTML
    const cleanup = mountDocumentImageStrips(container, [{ unit_id: '1.1', immagini_sezione: ['img1.png', 'img2.png'] }])
    expect(container.querySelectorAll('.rt-image-strip-slot')).toHaveLength(1)
    const slot = container.querySelector<HTMLElement>('.rt-image-strip-slot')!
    expect(slot.hidden).toBe(true)
    const button = container.querySelector<HTMLButtonElement>('.rt-unit-images-button')!
    expect(button.textContent).toBe('2')
    expect(button.previousElementSibling).toHaveClass('rt-timecode')
    button.click()
    expect(slot.hidden).toBe(false)
    expect(button.getAttribute('aria-label')).toBe('Nascondi le immagini')
    expect(container.querySelectorAll('p img')).toHaveLength(1)
    button.click()
    expect(slot.hidden).toBe(true)
    cleanup()
    expect(container.innerHTML.replace(/>\s+</g, '><')).toBe(original.replace(/>\s+</g, '><'))
    container.remove()
  })
  it('nelle sezioni senza timecode il bottone sta sotto il titolo', () => {
    const container = document.createElement('div')
    container.innerHTML = `<h2 data-unit-id="7">7. Entropia</h2><p><img src="/img1.png" alt="Doc.pdf, pagina 1" /></p><p>Testo</p>`
    const cleanup = mountDocumentImageStrips(container, [{ unit_id: '7', immagini_sezione: ['img1.png'] }])
    const heading = container.querySelector('h2')!
    expect(heading.querySelector('.rt-unit-images-button')).toBeNull()
    expect(heading.nextElementSibling).toHaveClass('rt-unit-meta-below')
    expect(heading.nextElementSibling!.querySelector('.rt-unit-images-button')!.textContent).toBe('1')
    cleanup()
    expect(container.querySelector('.rt-unit-meta-below')).toBeNull()
  })
  it('non interpreta come sezione una immagine nel testo o senza metadati API', () => {
    const container = document.createElement('div')
    container.innerHTML = '<h3 data-unit-id="1.1">Titolo</h3><p><img src="/a.png#w=320"></p>'
    const cleanup = mountDocumentImageStrips(container, [{ unit_id: '1.1', immagini_sezione: ['a.png'] }])
    expect(container.querySelector('.rt-strip')).toBeNull()
    cleanup()
  })

  it('con metaBelow: true monta il meta fuori dal titolo e dopo di esso, con scorciatoia M nel tooltip', () => {
    const container = document.createElement('div')
    container.innerHTML = `<h3 data-unit-id="1.1">Titolo</h3>
      <p><img src="/img1.png" alt="Doc.pdf, pagina 1" /></p>
      <p>Testo</p>`
    document.body.append(container)
    const cleanup = mountDocumentImageStrips(container, [{ unit_id: '1.1', immagini_sezione: ['img1.png'], start_formatted: '01:23' }], { metaBelow: true })
    const heading = container.querySelector('h3')!
    expect(heading.querySelector('.rt-unit-meta')).toBeNull()
    const meta = heading.nextElementSibling as HTMLElement
    expect(meta).toHaveClass('rt-unit-meta')
    expect(meta).toHaveClass('rt-unit-meta-below')
    const button = meta.querySelector<HTMLButtonElement>('.rt-unit-images-button')!
    expect(button).toBeInTheDocument()
    expect(button.getAttribute('aria-label')).toBe('Mostra le immagini · M')
    const time = meta.querySelector('.rt-timecode')
    expect(time?.textContent).toBe('01:23')
    expect(time?.nextElementSibling).toBe(button)
    button.click()
    expect(button.getAttribute('aria-label')).toBe('Nascondi le immagini · M')
    button.click()
    cleanup()
    expect(heading.nextElementSibling?.classList.contains('rt-unit-meta')).toBe(false)
    container.remove()
  })

  it('con metaBelow: true senza immagini nella sezione mostra solo il timecode', () => {
    const container = document.createElement('div')
    container.innerHTML = `<h3 data-unit-id="1.1">Titolo</h3><p>Testo</p>`
    document.body.append(container)
    const cleanup = mountDocumentImageStrips(container, [{ unit_id: '1.1', start_formatted: '05:40' }], { metaBelow: true })
    const heading = container.querySelector('h3')!
    const meta = heading.nextElementSibling as HTMLElement
    expect(meta).toHaveClass('rt-unit-meta-below')
    expect(meta.querySelector('.rt-unit-images-button')).toBeNull()
    expect(meta.querySelector('.rt-timecode')?.textContent).toBe('05:40')
    cleanup()
    expect(container.querySelector('.rt-unit-meta')).toBeNull()
    container.remove()
  })
})

it('trascinando una miniatura conserva la larghezza naturale per l’inserimento nel testo', () => {
  const strip = buildImageStripDOM([{ src: '/small.png', alt: 'Piccola', docName: 'Piccola' }], { fromUnit: '1.1' })
  const thumb = strip.querySelector<HTMLButtonElement>('.thumb')!
  Object.defineProperty(thumb.querySelector('img'), 'naturalWidth', { value: 160 })
  const setData = vi.fn()
  const event = new Event('dragstart', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { setData } })
  thumb.dispatchEvent(event)
  expect(setData).toHaveBeenCalledWith('application/x-rt-section-image', JSON.stringify({ name: 'small.png', fromUnit: '1.1', width: 160 }))
})

it('mostra badge sezione con tooltip «Allegato della sezione N» solo sulle miniature macro ereditate', () => {
  const tooltipSpy = vi.spyOn(domTooltip, 'mountDomTooltip')
  const unmountSpy = vi.spyOn(domTooltip, 'unmountDomTooltip')
  const container = document.createElement('div')
  container.innerHTML = `<h3 data-unit-id="1.2">Titolo</h3>
    <p><img src="assets/images/propria.png" alt="Slide.pdf, pagina 1" /></p>
    <p><img src="assets/images/macro.png" alt="Macro.pdf, pagina 4" /></p>
    <p>Testo</p>`
  document.body.append(container)

  const cleanup = mountDocumentImageStrips(
    container,
    [{
      unit_id: '1.2',
      immagini_sezione: ['propria.png', 'macro.png'],
      immagini_sezione_macro: ['macro.png'],
      start_formatted: '02:00',
    }],
    { metaBelow: true },
  )

  // La graffetta conta entrambe le immagini nella striscia
  const button = container.querySelector<HTMLButtonElement>('.rt-unit-images-button')!
  expect(button.textContent).toBe('2')

  const thumbs = container.querySelectorAll<HTMLButtonElement>('.thumb')
  expect(thumbs).toHaveLength(2)
  expect(thumbs[0].querySelector('.macro')).toBeNull()
  const badge = thumbs[1].querySelector<HTMLElement>('.macro')!
  expect(badge).not.toBeNull()
  expect(badge.textContent).toBe('1.')
  expect(badge.getAttribute('aria-label')).toBe('Allegato della sezione 1')
  expect(tooltipSpy).toHaveBeenCalledWith(badge, 'Allegato della sezione 1')

  cleanup()
  expect(unmountSpy).toHaveBeenCalledWith(badge)
  tooltipSpy.mockRestore()
  unmountSpy.mockRestore()
  container.remove()
})
