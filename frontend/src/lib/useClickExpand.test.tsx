import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useClickExpand } from './useClickExpand'

function TestComponent({
  closeOnOutside = false,
  initialOpen = false,
  onOpenChange,
}: {
  closeOnOutside?: boolean
  initialOpen?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const { open, setOpen, closeImmediately, ref } = useClickExpand<HTMLDivElement>({
    closeOnOutside,
    initialOpen,
    onOpenChange,
  })
  return (
    <div>
      <div ref={ref} data-testid="group" data-open={open}>
        <button type="button" data-testid="btn-toggle" onClick={() => setOpen((v) => !v)}>
          Apri
        </button>
        <button type="button" data-testid="btn-inside">
          Inside
        </button>
        <button type="button" data-testid="btn-close" onClick={closeImmediately}>
          Fatto
        </button>
      </div>
      <button type="button" data-testid="btn-outside">
        Outside
      </button>
    </div>
  )
}

describe('useClickExpand', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('il passaggio del mouse e il focus non aprono il gruppo; il clic lo apre', () => {
    render(<TestComponent />)
    const group = screen.getByTestId('group')
    const toggle = screen.getByTestId('btn-toggle')

    fireEvent.pointerEnter(group)
    fireEvent.focusIn(group)
    expect(group.dataset.open).toBe('false')

    fireEvent.click(toggle)
    expect(group.dataset.open).toBe('true')
  })

  it('per impostazione predefinita il clic fuori e il tempo (5 s) non chiudono il gruppo', () => {
    render(<TestComponent />)
    const group = screen.getByTestId('group')
    const outside = screen.getByTestId('btn-outside')

    fireEvent.click(screen.getByTestId('btn-toggle'))
    expect(group.dataset.open).toBe('true')

    fireEvent.pointerLeave(group)
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(group.dataset.open).toBe('true')

    fireEvent.pointerDown(outside)
    fireEvent.mouseDown(outside)
    fireEvent.touchStart(outside)
    expect(group.dataset.open).toBe('true')

    fireEvent.click(screen.getByTestId('btn-close'))
    expect(group.dataset.open).toBe('false')
  })

  it('con closeOnOutside il clic fuori chiude subito', () => {
    render(<TestComponent closeOnOutside />)
    const group = screen.getByTestId('group')
    const outside = screen.getByTestId('btn-outside')

    fireEvent.click(screen.getByTestId('btn-toggle'))
    expect(group.dataset.open).toBe('true')

    fireEvent.pointerDown(outside)
    expect(group.dataset.open).toBe('false')
  })

  it('Esc chiude subito e onOpenChange segue apertura e chiusura', () => {
    const onOpenChange = vi.fn()
    render(<TestComponent onOpenChange={onOpenChange} />)
    const group = screen.getByTestId('group')

    fireEvent.click(screen.getByTestId('btn-toggle'))
    expect(group.dataset.open).toBe('true')
    expect(onOpenChange).toHaveBeenLastCalledWith(true)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(group.dataset.open).toBe('false')
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })
})
