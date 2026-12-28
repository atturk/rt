import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NotaControl, OptionGroup, PagesOptions, ReliabilityOptions, SourceBadges, UseOptions } from './SourceControls'

describe('OptionGroup', () => {
  it('mostra la didascalia sopra al gruppo', () => {
    render(
      <OptionGroup caption="Contenuto">
        <button type="button">Testo</button>
      </OptionGroup>,
    )
    expect(screen.getByText('Contenuto')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Testo' })).toBeInTheDocument()
  })
})

describe('UseOptions', () => {
  it('non mostra etichette testuali accanto al gruppo e lascia tutto spento in misto', () => {
    const onChange = vi.fn()
    const { rerender } = render(<UseOptions value="contesto" onChange={onChange} />)
    expect(screen.queryByText('Contesto')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Contesto: arricchisce la fonte principale' })).toHaveAttribute('aria-pressed', 'true')

    rerender(<UseOptions value="misto" onChange={onChange} />)
    expect(screen.queryByText('Misto')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guida: fonte principale' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Contesto: arricchisce la fonte principale' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Integra: può aggiungere unità' })).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('ReliabilityOptions', () => {
  it('mostra le tre opzioni a icona, gestisce misto e chiama onChange al clic', () => {
    const onChange = vi.fn()
    const { rerender } = render(<ReliabilityOptions value="normale" onChange={onChange} />)

    const altaBtn = screen.getByRole('button', { name: 'Affidabilità alta' })
    const normaleBtn = screen.getByRole('button', { name: 'Affidabilità normale' })
    const bassaBtn = screen.getByRole('button', { name: 'Affidabilità bassa' })

    expect(normaleBtn).toHaveAttribute('aria-pressed', 'true')
    expect(altaBtn).toHaveAttribute('aria-pressed', 'false')
    expect(bassaBtn).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(altaBtn)
    expect(onChange).toHaveBeenCalledWith('alta')

    fireEvent.click(bassaBtn)
    expect(onChange).toHaveBeenCalledWith('bassa')

    rerender(<ReliabilityOptions value="misto" onChange={onChange} />)
    expect(screen.getByRole('button', { name: 'Affidabilità alta' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Affidabilità normale' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Affidabilità bassa' })).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('PagesOptions', () => {
  it('in Intervallo mostra un chip per intervallo e un campo per scriverne altri', () => {
    const onChange = vi.fn()
    const { rerender } = render(<PagesOptions value={null} total={20} onChange={onChange} />)
    expect(screen.queryByLabelText('Pagine scelte')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Intervallo di pagine' }))
    expect(onChange).toHaveBeenCalledWith('1-20')

    rerender(<PagesOptions value="4-11" total={20} onChange={onChange} />)
    expect(screen.getAllByTestId('pages-chip').map((chip) => chip.textContent)).toEqual(['4–11×'])
    const input = screen.getByLabelText('Pagine scelte')
    fireEvent.change(input, { target: { value: '15-16,' } })
    expect(onChange).toHaveBeenLastCalledWith('4-11,15-16')

    rerender(<PagesOptions value="4-11,15-16" total={20} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Togli pagine 4–11' }))
    expect(onChange).toHaveBeenLastCalledWith('15-16')

    // Oltre l'ultima pagina: il campo resta rosso e non salva.
    onChange.mockClear()
    fireEvent.change(input, { target: { value: '30' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByTestId('pages-ranges')).toHaveAttribute('title', 'Il file ha 20 pagine')
  })
})

describe('SourceBadges', () => {
  it('mostra lo scudo per alta e bassa e niente per normale', () => {
    const { rerender } = render(<SourceBadges options={{ affidabilita: 'alta' }} />)
    expect(screen.getByTestId('badge-reliability-alta')).toBeInTheDocument()
    expect(screen.getByTitle('Affidabilità alta')).toBeInTheDocument()

    rerender(<SourceBadges options={{ affidabilita: 'bassa' }} />)
    expect(screen.getByTestId('badge-reliability-bassa')).toBeInTheDocument()
    expect(screen.getByTitle('Affidabilità bassa')).toBeInTheDocument()

    rerender(<SourceBadges options={{ affidabilita: 'normale' }} />)
    expect(screen.queryByTestId('badge-reliability-alta')).not.toBeInTheDocument()
    expect(screen.queryByTestId('badge-reliability-bassa')).not.toBeInTheDocument()
    expect(screen.queryByTestId('badge-note')).not.toBeInTheDocument()

    rerender(<SourceBadges options={{ nota: 'Slide 12 segno sbagliato' }} />)
    expect(screen.getByTestId('badge-note')).toBeInTheDocument()
  })
})

describe('NotaControl', () => {
  it('funziona in modalità singola e si disabilita in selezione multipla', () => {
    const onChange = vi.fn()
    const { rerender } = render(<NotaControl value="" onChange={onChange} />)
    const textarea = screen.getByLabelText("Nota per l'IA")
    expect(textarea).toBeEnabled()
    expect(textarea).toHaveAttribute('maxLength', '1000')
    expect(textarea).toHaveAttribute('placeholder', 'Es. la slide 12 ha un errore di segno')
    fireEvent.change(textarea, { target: { value: 'Nota singola' } })
    expect(onChange).toHaveBeenCalledWith('Nota singola')

    rerender(<NotaControl value="Nota singola" multiple onChange={onChange} />)
    const disabledTextarea = screen.getByLabelText("Nota per l'IA")
    expect(disabledTextarea).toBeDisabled()
    expect(disabledTextarea).toHaveValue('')
    expect(screen.getByText('La nota si scrive un file alla volta')).toBeInTheDocument()
  })
})
