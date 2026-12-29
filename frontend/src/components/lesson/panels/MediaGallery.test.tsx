import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { vi } from 'vitest'

import type { LessonImage } from '@/api/images'
import { MediaGallery } from './MediaGallery'
import { flashAndScroll, unitsFromMarkdown } from './mediaGalleryUtils'
import { MediaSelectionBar } from './MediaSelectionBar'

const mockImages: LessonImage[] = [
  {
    name: 'source1-p1.png',
    url: '/media/source1-p1.png',
    source_name: 'Documento1.pdf',
    source: 'material',
    alt_text: 'Documento1.pdf, pagina 1',
    slide_title: '',
    page: 1,
    in_document: false,
    units: [],
    in_assets: false,
    descritta: false,
    foreign_source: false,
    unplaced: false,
    text_excerpt: '',
  },
  {
    name: 'source1-p2.png',
    url: '/media/source1-p2.png',
    source_name: 'Documento1.pdf',
    source: 'material',
    alt_text: 'Documento1.pdf, pagina 2',
    slide_title: '',
    page: 2,
    in_document: true,
    units: ['2.1'],
    in_assets: true,
    descritta: true,
    foreign_source: false,
    unplaced: false,
    text_excerpt: '',
  },
  {
    name: 'source1-p3.png',
    url: '/media/source1-p3.png',
    source_name: 'Documento1.pdf',
    source: 'material',
    alt_text: 'Documento1.pdf, pagina 3',
    slide_title: '',
    page: 3,
    in_document: false,
    units: [],
    in_assets: false,
    descritta: true,
    foreign_source: false,
    unplaced: false,
    text_excerpt: '',
  },
  {
    name: 'web-img1.png',
    url: '/media/web-img1.png',
    source_name: 'Dal web',
    source: 'web',
    alt_text: 'Immagine web',
    slide_title: '',
    page: null,
    in_document: true,
    units: ['1.2'],
    in_assets: true,
    descritta: true,
    foreign_source: false,
    unplaced: false,
    text_excerpt: '',
  },
]

describe('MediaGallery (MS1a & MS1b)', () => {
  it('raggruppa le immagini per fonte e mostra didascalia e stato d’uso', () => {
    const onToggleSelect = vi.fn()
    render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set()}
        onToggleSelect={onToggleSelect}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
        onCrop={vi.fn()}
      />,
    )

    // Intestazioni dei gruppi
    expect(screen.getByText('Documento1.pdf')).toBeInTheDocument()
    expect(screen.getByText('1 usate su 3')).toBeInTheDocument()
    expect(screen.getByText('Dal web')).toBeInTheDocument()

    // Didascalie corte con didascalia completa nel suggerimento
    expect(screen.getByText('p. 1')).toHaveAccessibleDescription('Pag. 1')
    expect(screen.getByText('p. 2')).toHaveAccessibleDescription('Pag. 2')
    expect(screen.getByRole('button', { name: 'Vai a 2.1' })).toHaveTextContent('2.1')
    expect(screen.queryByText(/non usata/)).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: "Aggiungi a un'unità" })).toHaveLength(mockImages.length)
  })

  it('gestisce la vista rows (senza grid-cols-3, riquadro aspect-video) e grid (grid-cols-3)', () => {
    const { rerender } = render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set()}
        view="rows"
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
        onCrop={vi.fn()}
      />,
    )

    const group = screen.getByRole('group', { name: 'Documento1.pdf' })
    expect(group).not.toHaveClass('grid-cols-3')
    expect(group).toHaveClass('flex-col')
    const button = screen.getByRole('button', { name: /Pagina 1/ })
    expect(button).toHaveClass('aspect-video')
    expect(button).not.toHaveClass('aspect-[4/3]')

    rerender(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set()}
        view="grid"
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
        onCrop={vi.fn()}
      />,
    )

    expect(group).toHaveClass('grid-cols-3')
    expect(button).toHaveClass('aspect-[4/3]')
    expect(button).not.toHaveClass('aspect-video')
    expect(screen.getByText('p. 1')).toHaveAccessibleDescription('Pag. 1')
  })

  it('permette di comprimere ed espandere un gruppo', () => {
    render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set()}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
        onCrop={vi.fn()}
      />,
    )

    const groupHeader = screen.getByRole('button', { name: /Documento1\.pdf/ })
    expect(groupHeader).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByLabelText(/Pagina 1, non usata/)).toBeInTheDocument()

    // Clic per comprimere
    fireEvent.click(groupHeader)
    expect(groupHeader).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText(/Pagina 1, non usata/)).not.toBeInTheDocument()

    // Clic per riespandere
    fireEvent.click(groupHeader)
    expect(groupHeader).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByLabelText(/Pagina 1, non usata/)).toBeInTheDocument()
  })

  it('MS1b: gestisce selezione singola, intervallo con shift e seleziona gruppo', () => {
    const onToggleSelect = vi.fn()
    const onSelectRange = vi.fn()
    const onSelectGroup = vi.fn()
    const onSelectAll = vi.fn()
    const onClearSelection = vi.fn()

    render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set(['source1-p1.png'])}
        onToggleSelect={onToggleSelect}
        onSelectRange={onSelectRange}
        onSelectGroup={onSelectGroup}
        onSelectAll={onSelectAll}
        onClearSelection={onClearSelection}
        onOpenViewer={vi.fn()}
        onCrop={vi.fn()}
      />,
    )

    const cell1 = screen.getByLabelText(/Pagina 1, non usata/)
    expect(cell1).toHaveAttribute('aria-pressed', 'true')

    // Clic su un'altra immagine
    const cell2 = screen.getByLabelText(/Pagina 2, usata in 2.1/)
    fireEvent.click(cell2)
    expect(onToggleSelect).toHaveBeenCalledWith('source1-p2.png')

    // Shift + Clic per intervallo
    const cell3 = screen.getByLabelText(/Pagina 3, non usata/)
    fireEvent.click(cell3, { shiftKey: true })
    expect(onSelectRange).toHaveBeenCalledWith(['source1-p2.png', 'source1-p3.png'])

    // Seleziona tutte le pagine della fonte dal pulsante del gruppo
    const groupSelectBtn = screen.getAllByLabelText('Seleziona tutte le pagine di questa fonte')[0]
    fireEvent.click(groupSelectBtn)
    expect(onSelectGroup).toHaveBeenCalledWith(mockImages.slice(0, 3))

    // ⌘A col fuoco sulla galleria
    const gallery = screen.getByTestId('media-gallery')
    fireEvent.keyDown(gallery, { key: 'a', metaKey: true })
    expect(onSelectAll).toHaveBeenCalled()

    // Esc annulla la selezione
    fireEvent.keyDown(gallery, { key: 'Escape' })
    expect(onClearSelection).toHaveBeenCalled()
  })

  it('MS1b: doppio clic e tocco lungo aprono il visore, nessun pulsante forbici sulle miniature', () => {
    vi.useFakeTimers()
    const onOpenViewer = vi.fn()

    render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set()}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={onOpenViewer}
      />,
    )

    const cell1 = screen.getByLabelText(/Pagina 1, non usata/)

    // Puntino arancione sulle non descritte
    expect(screen.getByTestId('undescribed-dot')).toBeInTheDocument()

    // Doppio clic
    fireEvent.doubleClick(cell1)
    expect(onOpenViewer).toHaveBeenCalledWith(0)

    // Tocco lungo (500ms)
    fireEvent.touchStart(cell1)
    vi.advanceTimersByTime(500)
    expect(onOpenViewer).toHaveBeenCalledWith(0)

    // Nessun pulsante forbici sulle miniature
    expect(screen.queryByLabelText(/Ritaglia/i)).not.toBeInTheDocument()

    vi.useRealTimers()
  })

  describe('Anteprima tenendo premuto (peek in vista grid)', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('pointerDown su cella in vista grid per 350 ms apre anteprima; pointerUp su window la chiude senza cambiare selezione', () => {
      const onToggleSelect = vi.fn()
      render(
        <MediaGallery
          images={mockImages}
          selectedNames={new Set()}
          view="grid"
          onToggleSelect={onToggleSelect}
          onSelectRange={vi.fn()}
          onSelectGroup={vi.fn()}
          onSelectAll={vi.fn()}
          onClearSelection={vi.fn()}
          onOpenViewer={vi.fn()}
          onCrop={vi.fn()}
        />,
      )

      const cell = screen.getByRole('button', { name: /Pagina 1/ })
      expect(cell).toHaveAttribute('aria-pressed', 'false')

      // PointerDown con mouse (tasto sinistro = button 0)
      fireEvent.pointerDown(cell, { pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 })
      expect(screen.queryByRole('dialog', { name: /Anteprima pagina 1/ })).not.toBeInTheDocument()

      // Avanziamo di 350 ms
      act(() => {
        vi.advanceTimersByTime(350)
      })

      // Compare il dialog
      expect(screen.getByRole('dialog', { name: 'Anteprima pagina 1' })).toBeInTheDocument()

      // pointerUp su window chiude l'anteprima
      fireEvent.pointerUp(window)
      expect(screen.queryByRole('dialog', { name: 'Anteprima pagina 1' })).not.toBeInTheDocument()

      // Il click che segue non cambia la selezione
      fireEvent.click(cell)
      expect(onToggleSelect).not.toHaveBeenCalled()
      expect(cell).toHaveAttribute('aria-pressed', 'false')
    })

    it('pointerDown e pointerUp prima di 350 ms: nessuna anteprima, il clic seleziona normalmente', () => {
      const onToggleSelect = vi.fn()
      render(
        <MediaGallery
          images={mockImages}
          selectedNames={new Set()}
          view="grid"
          onToggleSelect={onToggleSelect}
          onSelectRange={vi.fn()}
          onSelectGroup={vi.fn()}
          onSelectAll={vi.fn()}
          onClearSelection={vi.fn()}
          onOpenViewer={vi.fn()}
          onCrop={vi.fn()}
        />,
      )

      const cell = screen.getByRole('button', { name: /Pagina 1/ })
      fireEvent.pointerDown(cell, { pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 })

      act(() => {
        vi.advanceTimersByTime(200)
      })
      fireEvent.pointerUp(cell)

      act(() => {
        vi.advanceTimersByTime(200)
      })
      expect(screen.queryByRole('dialog', { name: /Anteprima pagina 1/ })).not.toBeInTheDocument()

      fireEvent.click(cell)
      expect(onToggleSelect).toHaveBeenCalledWith(mockImages[0].name)
    })

    it('pointerDown poi pointerMove di 10 px annulla l’anteprima', () => {
      render(
        <MediaGallery
          images={mockImages}
          selectedNames={new Set()}
          view="grid"
          onToggleSelect={vi.fn()}
          onSelectRange={vi.fn()}
          onSelectGroup={vi.fn()}
          onSelectAll={vi.fn()}
          onClearSelection={vi.fn()}
          onOpenViewer={vi.fn()}
          onCrop={vi.fn()}
        />,
      )

      const cell = screen.getByRole('button', { name: /Pagina 1/ })
      fireEvent.pointerDown(cell, { pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(cell, { clientX: 110, clientY: 100 })

      act(() => {
        vi.advanceTimersByTime(400)
      })
      expect(screen.queryByRole('dialog', { name: /Anteprima pagina 1/ })).not.toBeInTheDocument()
    })

    it('Escape chiude l’anteprima', () => {
      render(
        <MediaGallery
          images={mockImages}
          selectedNames={new Set()}
          view="grid"
          onToggleSelect={vi.fn()}
          onSelectRange={vi.fn()}
          onSelectGroup={vi.fn()}
          onSelectAll={vi.fn()}
          onClearSelection={vi.fn()}
          onOpenViewer={vi.fn()}
          onCrop={vi.fn()}
        />,
      )

      const cell = screen.getByRole('button', { name: /Pagina 1/ })
      fireEvent.pointerDown(cell, { pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 })
      act(() => {
        vi.advanceTimersByTime(350)
      })
      expect(screen.getByRole('dialog', { name: 'Anteprima pagina 1' })).toBeInTheDocument()

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'Anteprima pagina 1' })).not.toBeInTheDocument()
    })

    it('in vista rows tenere premuto non apre l’anteprima', () => {
      render(
        <MediaGallery
          images={mockImages}
          selectedNames={new Set()}
          view="rows"
          onToggleSelect={vi.fn()}
          onSelectRange={vi.fn()}
          onSelectGroup={vi.fn()}
          onSelectAll={vi.fn()}
          onClearSelection={vi.fn()}
          onOpenViewer={vi.fn()}
          onCrop={vi.fn()}
        />,
      )

      const cell = screen.getByRole('button', { name: /Pagina 1/ })
      fireEvent.pointerDown(cell, { pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 })
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(screen.queryByRole('dialog', { name: /Anteprima/ })).not.toBeInTheDocument()
    })
  })
})

describe('MediaSelectionBar', () => {
  it('mostra il conteggio e lo stato corretto dei pulsanti', () => {
    const onDescribe = vi.fn()
    const onInsertAtCursor = vi.fn()
    const onAutoPlace = vi.fn()
    const onCrop = vi.fn()
    const onRemoveFromText = vi.fn()
    const onDelete = vi.fn()

    const { rerender } = render(
      <MediaSelectionBar
        selectedCount={0}
        canDescribe={false}
        hasUsedSelected={false}
        canInsertAtCursor={false}
        onDescribe={onDescribe}
        onInsertAtCursor={onInsertAtCursor}
        onAutoPlace={onAutoPlace}
        onCrop={onCrop}
        onRemoveFromText={onRemoveFromText}
        onDelete={onDelete}
        canDelete={false}
      />,
    )

    // Nascosta se selectedCount === 0
    expect(screen.queryByTestId('media-selection-bar')).not.toBeInTheDocument()

    // Con 1 elemento selezionato
    rerender(
      <MediaSelectionBar
        selectedCount={1}
        canDescribe={false}
        hasUsedSelected={false}
        canInsertAtCursor={false}
        onDescribe={onDescribe}
        onInsertAtCursor={onInsertAtCursor}
        onAutoPlace={onAutoPlace}
        onCrop={onCrop}
        onRemoveFromText={onRemoveFromText}
        onDelete={onDelete}
        canDelete={false}
      />,
    )
    expect(screen.getByText('1 scelto')).toBeInTheDocument()

    // Descrivi è disattivato se canDescribe è false
    const descBtn = screen.getByLabelText(/Descrivi/i)
    expect(descBtn).toHaveAttribute('aria-disabled', 'true')

    // Inserisci al cursore è disabilitato se canInsertAtCursor è false
    const insBtn = screen.getByLabelText(/Inserisci al cursore/i)
    expect(insBtn).toHaveAttribute('aria-disabled', 'true')

    // Ritaglia è attivo con 1 sola immagine
    const cropBtn = screen.getByLabelText(/^Ritaglia$/i)
    expect(cropBtn).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(cropBtn)
    expect(onCrop).toHaveBeenCalled()

    // Togli dal testo è disabilitato se hasUsedSelected è false
    const removeBtn = screen.getByLabelText(/Togli dal testo/i)
    expect(removeBtn).toHaveAttribute('aria-disabled', 'true')

    // Con 2 elementi selezionati, da descrivere, usati e cursore abilitato
    rerender(
      <MediaSelectionBar
        selectedCount={2}
        canDescribe={true}
        hasUsedSelected={true}
        canInsertAtCursor={true}
        onDescribe={onDescribe}
        onInsertAtCursor={onInsertAtCursor}
        onAutoPlace={onAutoPlace}
        onCrop={onCrop}
        onRemoveFromText={onRemoveFromText}
        onDelete={onDelete}
        canDelete={true}
      />,
    )
    expect(screen.getByText('2 scelti')).toBeInTheDocument()

    // Descrivi è attivo se canDescribe è true
    const activeDescBtn = screen.getByLabelText(/^Descrivi$/i)
    expect(activeDescBtn).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(activeDescBtn)
    expect(onDescribe).toHaveBeenCalled()

    // Ritaglia è disattivato con 2 immagini
    const disabledCropBtn = screen.getByTestId('crop-media-button')
    expect(disabledCropBtn).toHaveAttribute('aria-disabled', 'true')

    const activeInsBtn = screen.getByLabelText(/^Inserisci al cursore$/i)
    expect(activeInsBtn).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(activeInsBtn)
    expect(onInsertAtCursor).toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText(/^Posiziona$/i))
    expect(onAutoPlace).toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText(/^Togli dal testo$/i))
    expect(onRemoveFromText).toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText(/^Elimina dalla lezione$/i))
    expect(onDelete).toHaveBeenCalled()
  })

  it('rt-media-select su un gruppo chiuso apre il gruppo, scorre con block: center e aggiunge rt-media-flash', async () => {
    render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set()}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
      />,
    )

    // Chiudi il gruppo Documento1.pdf
    const toggleButton = screen.getByRole('button', { name: /Documento1\.pdf/ })
    fireEvent.click(toggleButton)
    expect(screen.queryByTestId('media-cell-source1-p1.png')).toBeNull()

    // Prepara mock scroll
    const scrollMock = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrollMock

    // Invia rt-media-select
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('rt-media-select', { detail: { name: 'source1-p1.png' } }),
      )
      await new Promise((r) => setTimeout(r, 10))
    })

    const cell = await screen.findByTestId('media-cell-source1-p1.png')
    expect(cell).toBeInTheDocument()
    expect(cell).toHaveClass('rt-media-flash')
    expect(scrollMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
  })

  it('flashAndScroll aggiunge e rimuove la classe rt-media-flash senza modificare lo scroll della finestra', () => {
    const container = document.createElement('div')
    container.className = 'rt-panel-container'
    container.style.overflowY = 'auto'
    container.style.height = '400px'
    const scrollToMock = vi.fn()
    container.scrollTo = scrollToMock
    document.body.appendChild(container)

    const cell = document.createElement('div')
    cell.setAttribute('data-testid', 'media-cell-flash')
    const btn = document.createElement('button')
    cell.appendChild(btn)
    container.appendChild(cell)

    window.scrollY = 200
    const initialWindowScroll = window.scrollY

    flashAndScroll(cell)

    expect(cell).toHaveClass('rt-media-flash')
    expect(btn).toHaveClass('rt-media-flash')
    expect(window.scrollY).toBe(initialWindowScroll)
    expect(scrollToMock).toHaveBeenCalled()

    fireEvent.animationEnd(cell)
    expect(cell).not.toHaveClass('rt-media-flash')
    expect(btn).not.toHaveClass('rt-media-flash')
    expect(window.scrollY).toBe(initialWindowScroll)

    container.remove()
  })

  it('trascinando una selezionata trascina tutte le selezionate nell’ordine del pannello', () => {
    const dataStore = new Map<string, string>()
    const dataTransfer = {
      setData: (t: string, v: string) => dataStore.set(t, v),
      getData: (t: string) => dataStore.get(t) ?? '',
      effectAllowed: 'all',
    }

    render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set(['source1-p2.png', 'source1-p1.png'])}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
      />,
    )

    const cellBtn1 = screen.getByTestId('media-cell-source1-p1.png').querySelector('button')!
    fireEvent.dragStart(cellBtn1, { dataTransfer })

    expect(dataStore.has('application/x-rt-media-image')).toBe(true)
    const payload = JSON.parse(dataStore.get('application/x-rt-media-image')!)
    expect(Array.isArray(payload)).toBe(true)
    expect(payload).toHaveLength(2)
    // Ordine del pannello: p1 prima di p2
    expect(payload[0].path).toBe('/media/source1-p1.png')
    expect(payload[1].path).toBe('assets/images/source1-p2.png')
  })

  it('trascinando una non selezionata trascina solo quella', () => {
    const dataStore = new Map<string, string>()
    const dataTransfer = {
      setData: (t: string, v: string) => dataStore.set(t, v),
      getData: (t: string) => dataStore.get(t) ?? '',
      effectAllowed: 'all',
    }

    render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set(['source1-p1.png'])}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
      />,
    )

    const cellBtn3 = screen.getByTestId('media-cell-source1-p3.png').querySelector('button')!
    fireEvent.dragStart(cellBtn3, { dataTransfer })

    expect(dataStore.has('application/x-rt-media-image')).toBe(true)
    const payload = JSON.parse(dataStore.get('application/x-rt-media-image')!)
    expect(Array.isArray(payload)).toBe(true)
    expect(payload).toHaveLength(1)
    expect(payload[0].path).toBe('/media/source1-p3.png')
  })

  it('clic sul vuoto della galleria svuota la selezione', () => {
    const onClearSelection = vi.fn()
    render(
      <MediaGallery
        images={mockImages}
        selectedNames={new Set(['source1-p1.png'])}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={onClearSelection}
        onOpenViewer={vi.fn()}
      />,
    )

    const gallery = screen.getByTestId('media-gallery')
    fireEvent.click(gallery)
    expect(onClearSelection).toHaveBeenCalled()
  })

  it('mostra il badge Interattiva solo sulle miniature con interactive=true', () => {
    const imagesWithInteractive: LessonImage[] = [
      {
        ...mockImages[0],
        name: 'interactive-vis.png',
        interactive: true,
      },
      {
        ...mockImages[1],
        name: 'static-img.png',
        interactive: false,
      },
    ]

    render(
      <MediaGallery
        images={imagesWithInteractive}
        selectedNames={new Set()}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
      />,
    )

    const cellInteractive = screen.getByTestId('media-cell-interactive-vis.png')
    expect(cellInteractive.querySelector('[data-testid="interactive-badge"]')).toBeInTheDocument()
    expect(cellInteractive.querySelector('[data-testid="interactive-badge"]')).toHaveTextContent('Interattiva')

    const cellStatic = screen.getByTestId('media-cell-static-img.png')
    expect(cellStatic.querySelector('[data-testid="interactive-badge"]')).toBeNull()
  })

  it('voci da collocare: mostra etichetta «Da collocare · forse sez. N», nessuna opacità 70%, aria-label e conteggio nel gruppo', () => {
    const unplacedImages: LessonImage[] = [
      {
        ...mockImages[1],
        name: 'placed-p1.png',
        page: 1,
        in_document: true,
        units: ['1.1'],
        unplaced: false,
      },
      {
        ...mockImages[2],
        name: 'unplaced-p2.png',
        page: 2,
        in_document: false,
        units: [],
        unplaced: true,
        suggested_macro: '2',
      },
      {
        ...mockImages[2],
        name: 'unplaced-p3.png',
        page: 3,
        in_document: false,
        units: [],
        unplaced: true,
        suggested_macro: null,
      },
      {
        ...mockImages[2],
        name: 'unused-p4.png',
        page: 4,
        in_document: false,
        units: [],
        unplaced: false,
      },
    ]

    render(
      <MediaGallery
        images={unplacedImages}
        selectedNames={new Set()}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
      />,
    )

    expect(screen.getByText('1 usate su 4 · 2 da collocare')).toBeInTheDocument()
    const macroLabel = screen.getByText('Da collocare · forse sez. 2')
    expect(macroLabel).toHaveClass('text-warning')
    expect(screen.getByText('Da collocare')).toHaveClass('text-warning')

    const unplacedBtn = screen.getByRole('button', {
      name: 'Pagina 2, da collocare, forse sezione 2: trascinala nel testo',
    })
    expect(unplacedBtn).not.toHaveClass('opacity-70')

    const unusedBtn = screen.getByRole('button', { name: 'Pagina 4, non usata' })
    expect(unusedBtn).toHaveClass('opacity-70')
  })

  it('scheda di testo per pagine senza immagine: mostra estratto, trascina text/plain senza RT_MEDIA_DRAG_TYPE', () => {
    const onOpenViewer = vi.fn()
    const textOnlyPage: LessonImage = {
      name: 'material:src1:5',
      url: '',
      source_name: 'Dispensa.pdf',
      source: 'material:src1:5',
      alt_text: 'Dispensa.pdf, pagina 5',
      slide_title: '',
      page: 5,
      in_document: false,
      units: [],
      in_assets: false,
      descritta: true,
      foreign_source: false,
      unplaced: true,
      suggested_macro: '1',
      text_excerpt: 'Meccanismo della pompa sodio-potassio ATPasi di membrana.',
    }

    const dataStore = new Map<string, string>()
    const dataTransfer = {
      setData: (t: string, v: string) => dataStore.set(t, v),
      getData: (t: string) => dataStore.get(t) ?? '',
      effectAllowed: 'all',
    }

    render(
      <MediaGallery
        images={[textOnlyPage]}
        selectedNames={new Set()}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={onOpenViewer}
      />,
    )

    const card = screen.getByTestId('text-excerpt-card')
    expect(card).toHaveClass('bg-muted')
    expect(card).toHaveTextContent('Meccanismo della pompa sodio-potassio ATPasi di membrana.')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()

    const btn = screen.getByRole('button', {
      name: 'Pagina 5, da collocare, forse sezione 1: trascinala nel testo',
    })
    fireEvent.doubleClick(btn)
    expect(onOpenViewer).not.toHaveBeenCalled()

    fireEvent.dragStart(btn, { dataTransfer })
    expect(dataStore.get('text/plain')).toBe('Meccanismo della pompa sodio-potassio ATPasi di membrana.')
    expect(dataStore.has('application/x-rt-media-image')).toBe(false)
  })

  it('mostra l’icona di avviso con tooltip solo sul gruppo-file con foreign_source', () => {
    const foreignImages: LessonImage[] = [
      { ...mockImages[0], foreign_source: true },
      { ...mockImages[1], foreign_source: true },
      { ...mockImages[2], foreign_source: true },
      { ...mockImages[3], foreign_source: false },
    ]

    const { rerender } = render(
      <MediaGallery
        images={foreignImages}
        selectedNames={new Set()}
        grouping="file"
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
      />,
    )

    const docGroup = screen.getByTestId('media-group-Documento1.pdf')
    const webGroup = screen.getByTestId('media-group-Dal web')
    const warning = docGroup.querySelector('[data-testid="foreign-source-warning"]')
    expect(warning).toBeInTheDocument()
    expect(warning).toHaveAttribute('aria-label', "Sembra di un'altra lezione")
    expect(webGroup.querySelector('[data-testid="foreign-source-warning"]')).toBeNull()

    const tooltips = screen.getAllByRole('tooltip', { hidden: true })
    expect(tooltips.some((t) => t.textContent === "Sembra di un'altra lezione")).toBe(true)
    expect(tooltips.filter((t) => t.textContent === "Sembra di un'altra lezione")).toHaveLength(1)

    rerender(
      <MediaGallery
        images={foreignImages}
        selectedNames={new Set()}
        grouping="section"
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('foreign-source-warning')).not.toBeInTheDocument()
  })
})

describe('unitsFromMarkdown', () => {
  it('estrae ## N. e ### N.M in ordine, ignora titoli senza numero e deduplica', () => {
    const md = [
      '# Titolo lezione',
      '## 1. Introduzione',
      '### Approfondimento non numerato',
      '### 1.1 Prima unità',
      '### 1.2 Seconda unità',
      '## Titolo libero',
      '## 2. Sviluppo',
      '### 2.1. Con punto finale',
      '### 1.1 Duplicato ignorato',
    ].join('\n')
    expect(unitsFromMarkdown(md)).toEqual([
      { id: '1', title: 'Introduzione' },
      { id: '1.1', title: 'Prima unità' },
      { id: '1.2', title: 'Seconda unità' },
      { id: '2', title: 'Sviluppo' },
      { id: '2.1', title: 'Con punto finale' },
    ])
  })
})

describe('Chip unità e UnitPicker', () => {
  const docUnits = [
    { id: '1', title: 'Sezione uno' },
    { id: '1.1', title: 'Introduzione' },
    { id: '1.2', title: 'Continuità' },
    { id: '1.3', title: 'Bernoulli' },
    { id: '2', title: 'Pressione' },
    { id: '2.1', title: 'Idrostatica' },
    { id: '2.2', title: 'Pascal' },
    { id: '2.3', title: 'Archimede' },
  ]

  const multiUnitImg: LessonImage = {
    name: 'multi.png',
    url: '/media/multi.png',
    source_name: 'Slide.pdf',
    source: 'material:s1:2',
    alt_text: 'Slide 2',
    slide_title: '',
    page: 2,
    crop_index: 1,
    in_document: true,
    units: ['1.1', '1.2', '1.3', '2.1'],
    in_assets: true,
    descritta: true,
    foreign_source: false,
    unplaced: false,
    text_excerpt: '',
  }

  it('mostra didascalia ritaglio corta, max 2 chip + contatore +K, clic va all’unità senza selezionare la miniatura', () => {
    const onScrollToMedia = vi.fn()
    const onToggleSelect = vi.fn()
    const onRemoveImageFromUnit = vi.fn()
    const onMoveImageToUnit = vi.fn()

    render(
      <MediaGallery
        images={[multiUnitImg]}
        selectedNames={new Set()}
        units={docUnits}
        editable
        onToggleSelect={onToggleSelect}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
        onScrollToMedia={onScrollToMedia}
        onRemoveImageFromUnit={onRemoveImageFromUnit}
        onMoveImageToUnit={onMoveImageToUnit}
      />,
    )

    expect(screen.getByText('p. 2 · r. 1')).toHaveAccessibleDescription('Pag. 2 · ritaglio 1')
    expect(screen.getByRole('button', { name: 'Vai a 1.1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Vai a 1.2' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Vai a 1.3' })).not.toBeInTheDocument()

    const overflow = screen.getByRole('button', { name: 'Mostra tutte le unità' })
    expect(overflow).toHaveTextContent('+2')

    // Clic singolo sul chip non seleziona la miniatura
    fireEvent.click(screen.getByRole('button', { name: 'Vai a 1.2' }))
    expect(onScrollToMedia).toHaveBeenCalledWith({ imageName: 'multi.png', unitId: '1.2' })
    expect(onToggleSelect).not.toHaveBeenCalled()

    // Popover +K mostra tutti i chip, il menu delle azioni e + in fondo
    fireEvent.click(overflow)
    const popover = screen.getByTestId('unit-chips-popover')
    expect(within(popover).getByRole('button', { name: 'Vai a 1.3' })).toBeInTheDocument()
    expect(within(popover).getByRole('button', { name: 'Vai a 2.1' })).toBeInTheDocument()
    expect(within(popover).getByTestId('unit-add-popover-button')).toBeInTheDocument()

    fireEvent.click(within(popover).getByRole('button', { name: 'Azioni per l’unità 1.3' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Togli da 1.3' }))
    expect(onRemoveImageFromUnit).toHaveBeenCalledWith(multiUnitImg, '1.3')

    // Doppio clic nel popover apre il campo in modalità sposta
    fireEvent.doubleClick(within(popover).getByRole('button', { name: 'Vai a 2.1' }))
    const input = within(popover).getByRole('combobox')
    fireEvent.change(input, { target: { value: '2.2' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onMoveImageToUnit).toHaveBeenCalledWith(multiUnitImg, '2.1', '2.2')
  })

  it('aggiungi (+): filtra per prefisso id poi titolo, valida, lampeggia se già presente, annulla con Esc', () => {
    vi.useFakeTimers()
    const onAddImageToUnit = vi.fn()
    const singleUnitImg: LessonImage = {
      ...multiUnitImg,
      crop_index: undefined,
      units: ['1.1'],
    }

    render(
      <MediaGallery
        images={[singleUnitImg]}
        selectedNames={new Set()}
        units={docUnits}
        editable
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
        onAddImageToUnit={onAddImageToUnit}
      />,
    )

    // Apri il picker con +
    fireEvent.click(screen.getByRole('button', { name: "Aggiungi a un'unità" }))
    let input = screen.getByRole('combobox')
    expect(input).toHaveAttribute('aria-expanded', 'true')

    // Al massimo 6 suggerimenti e non include 1.1 (già presente)
    const options = within(screen.getByRole('listbox')).getAllByRole('option')
    expect(options.length).toBeLessThanOrEqual(6)
    expect(options.some((o) => o.textContent?.startsWith('1.1'))).toBe(false)

    // Unità non trovata -> bordo rosso e messaggio accessibile, Invio non fa nulla
    fireEvent.change(input, { target: { value: '9.9' } })
    expect(input).toHaveAccessibleDescription('Unità non trovata')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAddImageToUnit).not.toHaveBeenCalled()
    expect(screen.getByRole('combobox')).toBeInTheDocument()

    // Unità già presente -> chiude e fa lampeggiare il chip
    fireEvent.change(input, { target: { value: '1.1' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(onAddImageToUnit).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Vai a 1.1' })).toHaveClass('rt-unit-chip-flash')
    act(() => { vi.advanceTimersByTime(650) })
    expect(screen.getByRole('button', { name: 'Vai a 1.1' })).not.toHaveClass('rt-unit-chip-flash')

    // Esc riporta il focus sul comando di apertura.
    const add = screen.getByRole('button', { name: "Aggiungi a un'unità" })
    add.focus()
    fireEvent.click(add)
    input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()

    expect(add).toHaveFocus()
    fireEvent.click(add)
    input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAddImageToUnit).toHaveBeenCalledWith(singleUnitImg, '1.2')

    // Filtro per titolo quando nessun id combacia + freccia giù + Invio
    fireEvent.click(screen.getByRole('button', { name: "Aggiungi a un'unità" }))
    input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'archim' } })
    const titleOpts = within(screen.getByRole('listbox')).getAllByRole('option')
    expect(titleOpts).toHaveLength(1)
    expect(titleOpts[0]).toHaveTextContent('2.3')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAddImageToUnit).toHaveBeenCalledWith(singleUnitImg, '2.3')

    vi.useRealTimers()
  })

  it('tocco lungo 500 ms sul chip apre la modalità sposta', () => {
    vi.useFakeTimers()
    const onMoveImageToUnit = vi.fn()
    render(
      <MediaGallery
        images={[{ ...multiUnitImg, units: ['1.1'] }]}
        selectedNames={new Set()}
        units={docUnits}
        editable
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
        onMoveImageToUnit={onMoveImageToUnit}
      />,
    )

    const chip = screen.getByRole('button', { name: 'Vai a 1.1' })
    fireEvent.touchStart(chip)
    act(() => { vi.advanceTimersByTime(450) })
    fireEvent.touchCancel(chip)
    act(() => { vi.advanceTimersByTime(50) })
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()

    fireEvent.touchStart(chip)
    act(() => { vi.advanceTimersByTime(500) })
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: '1.3' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onMoveImageToUnit).toHaveBeenCalledWith(expect.objectContaining({ name: 'multi.png' }), '1.1', '1.3')
    vi.useRealTimers()
  })

  it('con editable=false i chip restano cliccabili ma +, doppio clic e × sono disattivati/nascosti', () => {
    const onScrollToMedia = vi.fn()
    render(
      <MediaGallery
        images={[multiUnitImg]}
        selectedNames={new Set()}
        units={docUnits}
        editable={false}
        onToggleSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onSelectGroup={vi.fn()}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onOpenViewer={vi.fn()}
        onScrollToMedia={onScrollToMedia}
      />,
    )

    expect(screen.getByRole('button', { name: "Aggiungi a un'unità" })).toBeDisabled()
    const chip = screen.getByRole('button', { name: 'Vai a 1.1' })
    fireEvent.click(chip)
    expect(onScrollToMedia).toHaveBeenCalledWith({ imageName: 'multi.png', unitId: '1.1' })
    fireEvent.doubleClick(chip)
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Mostra tutte le unità' }))
    const popover = screen.getByTestId('unit-chips-popover')
    expect(within(popover).queryByRole('button', { name: /Azioni per l’unità/ })).not.toBeInTheDocument()
  })
})

