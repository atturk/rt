import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render as renderPlain, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ImageViewer } from './ImageViewer'
import type { ImageItem } from './imageUtils'
import { copyImageToClipboard } from '@/lib/copyImage'

vi.mock('@/lib/copyImage', () => ({ copyImageToClipboard: vi.fn(() => Promise.resolve()) }))

/** Il tema è una preferenza che si legge da RT. */
const render = (ui: ReactElement) => renderPlain(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>{ui}</QueryClientProvider>)

describe('ImageViewer', () => {
  const images: ImageItem[] = [
    { src: '/img1.png', alt: 'Doc.pdf, pagina 1', docName: 'Doc.pdf', pageNumber: 1 },
    { src: '/img2.png', alt: 'Doc.pdf, pagina 2', docName: 'Doc.pdf', pageNumber: 2 },
    { src: '/img3.png', alt: 'Doc.pdf, pagina 3', docName: 'Doc.pdf', pageNumber: 3 },
  ]

  it('Ctrl+C (⌘C su Mac) copia l’immagine aperta, ma non quando c’è del testo selezionato', async () => {
    const copy = vi.mocked(copyImageToClipboard)
    copy.mockClear()
    render(<ImageViewer />)
    act(() => {
      window.dispatchEvent(new CustomEvent('rt-image-viewer-open', { detail: { images, index: 1 } }))
    })
    await act(async () => { fireEvent.keyDown(window, { key: 'c', ctrlKey: true }) })
    expect(copy).toHaveBeenCalledWith('/img2.png')
    expect(await screen.findByTestId('image-copied')).toHaveTextContent('Immagine copiata')

    const text = document.createElement('p')
    text.textContent = 'testo da copiare'
    document.body.append(text)
    window.getSelection()?.selectAllChildren(text)
    fireEvent.keyDown(window, { key: 'c', ctrlKey: true })
    expect(copy).toHaveBeenCalledTimes(1)
    window.getSelection()?.removeAllRanges()
    text.remove()
  })

  it('tema scuro: mostra e copia la versione scura, e se manca torna a quella chiara', async () => {
    localStorage.setItem('rt-pref:theme', '"scuro"')
    const copy = vi.mocked(copyImageToClipboard)
    copy.mockClear()
    render(<ImageViewer />)
    act(() => {
      window.dispatchEvent(new CustomEvent('rt-image-viewer-open', { detail: { images: [{ src: '/chiara.png', darkSrc: '/scura.png', alt: 'Stampa', docName: 'Stampa' }, images[0]], index: 0 } }))
    })
    const shown = () => document.querySelector('.rt-viewer-slide')!
    expect(shown()).toHaveAttribute('src', '/scura.png')
    await act(async () => { fireEvent.keyDown(window, { key: 'c', ctrlKey: true }) })
    expect(copy).toHaveBeenCalledWith('/scura.png')
    fireEvent.error(shown())
    expect(shown()).toHaveAttribute('src', '/chiara.png')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(shown()).toHaveAttribute('src', '/img1.png')
    localStorage.removeItem('rt-pref:theme')
    document.documentElement.classList.remove('dark')
  })

  it('si apre con l’evento rt-image-viewer-open e mostra didascalia e contatore', () => {
    render(<ImageViewer />)

    expect(screen.queryByRole('dialog', { name: 'Visore immagini' })).toBeNull()

    act(() => {
      window.dispatchEvent(
        new CustomEvent('rt-image-viewer-open', {
          detail: { images, index: 1 },
        })
      )
    })

    const dialog = screen.getByRole('dialog', { name: 'Visore immagini' })
    expect(dialog).toBeInTheDocument()

    expect(screen.getByText('Doc.pdf, pagina 2')).toBeInTheDocument()
    expect(screen.getByText('2 / 3')).toBeInTheDocument()

    const mainImg = dialog.querySelector('.rt-viewer-slide') as HTMLImageElement
    expect(mainImg.src).toContain('/img2.png')
  })

  it('naviga con frecce, tastiera e miniature in basso, e si chiude con Esc o tasto Chiudi', () => {
    render(<ImageViewer />)

    act(() => {
      window.dispatchEvent(
        new CustomEvent('rt-image-viewer-open', {
          detail: { images, index: 0 },
        })
      )
    })

    // Naviga con tasto Successiva
    fireEvent.click(screen.getByRole('button', { name: 'Successiva' }))
    expect(screen.getByText('2 / 3')).toBeInTheDocument()

    // Naviga con tastiera ArrowRight
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByText('3 / 3')).toBeInTheDocument()

    // Naviga con tastiera ArrowLeft
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByText('2 / 3')).toBeInTheDocument()

    // Clic su miniatura della prima pagina
    fireEvent.click(screen.getByRole('button', { name: 'Pagina 1' }))
    expect(screen.getByText('1 / 3')).toBeInTheDocument()

    // Chiudi con Esc
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Visore immagini' })).toBeNull()
  })

  it('supporta swipe su mobile per navigare tra le immagini', () => {
    render(<ImageViewer />)

    act(() => {
      window.dispatchEvent(
        new CustomEvent('rt-image-viewer-open', {
          detail: { images, index: 0 },
        })
      )
    })

    const main = screen.getByRole('dialog').querySelector('.rt-vmain')!

    // Swipe verso sinistra (clientX da 200 a 100 -> diff = -100) -> successiva
    fireEvent.touchStart(main, { touches: [{ clientX: 200 }] })
    fireEvent.touchEnd(main, { changedTouches: [{ clientX: 100 }] })
    expect(screen.getByText('2 / 3')).toBeInTheDocument()

    // Swipe verso destra (clientX da 100 a 200 -> diff = +100) -> precedente
    fireEvent.touchStart(main, { touches: [{ clientX: 100 }] })
    fireEvent.touchEnd(main, { changedTouches: [{ clientX: 200 }] })
    expect(screen.getByText('1 / 3')).toBeInTheDocument()
  })

  it('mostra un iframe per un elemento interattivo e un img per uno statico', () => {
    const mixedImages: ImageItem[] = [
      {
        src: '/media/vis.png',
        alt: 'Visualizzazione interattiva',
        docName: 'Arricchimento',
        interactiveUrl: '/api/v1/lessons/1/enrichment/vis.html',
      },
      {
        src: '/media/static.png',
        alt: 'Immagine statica',
        docName: 'Documento',
      },
    ]

    render(<ImageViewer />)

    act(() => {
      window.dispatchEvent(
        new CustomEvent('rt-image-viewer-open', {
          detail: { images: mixedImages, index: 0 },
        }),
      )
    })

    const dialog = screen.getByRole('dialog', { name: 'Visore immagini' })
    const iframe = dialog.querySelector('iframe')
    expect(iframe).not.toBeNull()
    expect(iframe?.src).toContain('/api/v1/lessons/1/enrichment/vis.html')
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(dialog.querySelector('.rt-viewer-slide')).toBeNull()

    // Passa alla seconda immagine (statica)
    fireEvent.click(screen.getByRole('button', { name: 'Successiva' }))

    expect(dialog.querySelector('iframe')).toBeNull()
    const img = dialog.querySelector('.rt-viewer-slide') as HTMLImageElement
    expect(img).not.toBeNull()
    expect(img.src).toContain('/media/static.png')
  })

  it('mostra il titolo della slide in evidenza e sotto il riferimento discreto', () => {
    const captionedImages: ImageItem[] = [
      {
        src: '/img1.png',
        alt: 'Ipossia cellulare — Patologia.pdf, pagina 4',
        caption: 'Ipossia cellulare',
        docName: 'Patologia.pdf',
        pageNumber: 4,
      },
      {
        src: '/img2.png',
        alt: 'Schema sinapsi — foto.jpg',
        caption: 'Schema sinapsi',
        docName: 'foto.jpg',
      },
    ]

    render(<ImageViewer />)
    act(() => {
      window.dispatchEvent(
        new CustomEvent('rt-image-viewer-open', {
          detail: { images: captionedImages, index: 0 },
        }),
      )
    })

    const dialog = screen.getByRole('dialog', { name: 'Visore immagini' })
    expect(dialog.querySelector('.cap-title')?.textContent).toBe('Ipossia cellulare')
    expect(dialog.querySelector('.cap-ref')?.textContent).toBe('Patologia.pdf, pagina 4')

    fireEvent.click(screen.getByRole('button', { name: 'Successiva' }))
    expect(dialog.querySelector('.cap-title')?.textContent).toBe('Schema sinapsi')
    expect(dialog.querySelector('.cap-ref')?.textContent).toBe('foto.jpg')
  })

  it('apre elementi interattivi con rt-interactive-viewer-open, gestisce tasti, frecce e focus', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()

    const items: ImageItem[] = [
      {
        src: '/media/snap1.png',
        snapshotUrl: '/media/snap1.png',
        alt: 'Schema 1',
        caption: 'Schema 1',
        subtitle: '1.1 · Introduzione',
        docName: '1.1 · Introduzione',
        interactiveUrl: '/api/v1/lessons/1/assets/enrichment/s1.html',
      },
      {
        src: '/media/snap2.png',
        alt: 'Schema senza snapshot',
        caption: 'Schema senza snapshot',
        subtitle: '1.2 · Sviluppo',
        docName: '1.2 · Sviluppo',
        interactiveUrl: '/api/v1/lessons/1/assets/enrichment/s2.html',
      },
    ]

    render(<ImageViewer />)
    act(() => {
      window.dispatchEvent(
        new CustomEvent('rt-interactive-viewer-open', {
          detail: { images: items, index: 0 },
        }),
      )
    })

    const dialog = screen.getByRole('dialog', { name: 'Visore immagini' })
    const backBtn = screen.getByRole('button', { name: 'Torna alla lezione (Esc)' })
    expect(document.activeElement).toBe(backBtn)
    expect(screen.getByText('1.1 · Introduzione')).toBeInTheDocument()
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ripristina lo stato iniziale dell\'elemento' })).toBeInTheDocument()

    const iframe = dialog.querySelector('iframe') as HTMLIFrameElement
    const postMessage = vi.spyOn(iframe.contentWindow!, 'postMessage')

    // All'apertura: primo view-state -> invia fit contain; tutto visibile -> minimappa nascosta.
    fireEvent(
      window,
      new MessageEvent('message', {
        source: iframe.contentWindow,
        data: {
          type: 'rt-enrichment-view-state',
          scale: 1,
          fitScale: 1,
          canPan: false,
          viewport: { x: 0, y: 0, w: 800, h: 600 },
          content: { w: 800, h: 600 },
        },
      }),
    )
    expect(postMessage).toHaveBeenCalledWith({ type: 'rt-enrichment-view', action: 'fit', mode: 'contain' }, '*')
    expect(screen.queryByTestId('viewer-minimap')).toBeNull()

    // Quando solo una parte del contenuto è visibile e c'è snapshotUrl -> minimappa visibile.
    fireEvent(
      window,
      new MessageEvent('message', {
        source: iframe.contentWindow,
        data: {
          type: 'rt-enrichment-view-state',
          scale: 2,
          fitScale: 1,
          canPan: true,
          viewport: { x: 100, y: 50, w: 400, h: 300 },
          content: { w: 800, h: 600 },
        },
      }),
    )
    expect(screen.getByTestId('viewer-minimap')).toBeInTheDocument()

    // Tasti +, -, 0, 1 inoltrati dall'iframe.
    postMessage.mockClear()
    fireEvent(
      window,
      new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { type: 'rt-enrichment-view-event', event: 'key', key: '+' },
      }),
    )
    expect(postMessage).toHaveBeenCalledWith({ type: 'rt-enrichment-view', action: 'zoom', factor: 1.25 }, '*')

    fireEvent(
      window,
      new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { type: 'rt-enrichment-view-event', event: 'key', key: '0' },
      }),
    )
    expect(postMessage).toHaveBeenCalledWith({ type: 'rt-enrichment-view', action: 'fit', mode: 'contain' }, '*')

    // ArrowRight inoltrato dall'iframe passa al secondo elemento (senza snapshotUrl -> minimappa nascosta).
    fireEvent(
      window,
      new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { type: 'rt-enrichment-view-event', event: 'key', key: 'ArrowRight' },
      }),
    )
    expect(screen.getByText('2 / 2')).toBeInTheDocument()
    expect(screen.queryByTestId('viewer-minimap')).toBeNull()

    // Chiudi con Esc -> focus torna al pulsante di apertura.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Visore immagini' })).toBeNull()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('non attiva la navigazione swipe sugli elementi interattivi', () => {
    const items: ImageItem[] = [
      {
        src: '/media/s1.png',
        alt: 'Interattivo 1',
        docName: 'Arricchimento',
        interactiveUrl: '/api/v1/lessons/1/assets/enrichment/s1.html',
      },
      {
        src: '/media/s2.png',
        alt: 'Immagine 2',
        docName: 'Arricchimento',
      },
    ]

    render(<ImageViewer />)
    act(() => {
      window.dispatchEvent(
        new CustomEvent('rt-interactive-viewer-open', {
          detail: { images: items, index: 0 },
        }),
      )
    })

    const main = screen.getByRole('dialog').querySelector('.rt-vmain')!
    fireEvent.touchStart(main, { touches: [{ clientX: 200 }] })
    fireEvent.touchEnd(main, { changedTouches: [{ clientX: 50 }] })
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
  })
})
