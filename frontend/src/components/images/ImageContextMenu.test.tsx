import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ImageContextMenu } from './ImageContextMenu'
import { fullResolutionUrl } from '@/lib/copyImage'

afterEach(() => {
  vi.unstubAllGlobals()
  document.querySelectorAll('[data-testid="study"], body > img').forEach((el) => el.remove())
})

function studyWithThumb() {
  const study = document.createElement('div')
  study.dataset.testid = 'study'
  study.innerHTML = '<button class="thumb"><img src="/api/v1/lessons/1/assets/images/a.png?max=480" alt=""><span class="pg">p. 3</span></button>'
  document.body.append(study)
  return study
}

describe('ImageContextMenu', () => {
  it('toglie il ridimensionamento dall’URL', () => {
    expect(fullResolutionUrl('/api/v1/lessons/1/assets/images/a.png?max=480#w=320')).toBe('/api/v1/lessons/1/assets/images/a.png')
  })

  it('clic destro su una miniatura dello Studio (anche sul numero di pagina) offre Copia immagine e scrive un PNG negli appunti', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { write } })
    class FakeItem { data: Record<string, Promise<Blob>>; constructor(data: Record<string, Promise<Blob>>) { this.data = data } }
    vi.stubGlobal('ClipboardItem', FakeItem)
    window.ClipboardItem = FakeItem as unknown as typeof ClipboardItem
    const png = new Blob(['x'], { type: 'image/png' })
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(png) })
    vi.stubGlobal('fetch', fetchMock)

    render(<ImageContextMenu />)
    const study = studyWithThumb()
    act(() => { fireEvent.contextMenu(study.querySelector('.pg')!) })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copia immagine' }))
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    const item = write.mock.calls[0][0][0] as FakeItem
    await expect(item.data['image/png']).resolves.toBe(png)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/lessons/1/assets/images/a.png', { credentials: 'same-origin' })
    expect(await screen.findByTestId('image-copied')).toHaveTextContent('Immagine copiata')
  })

  it('fuori dallo Studio e dal visore lascia il menu com’è', () => {
    render(<ImageContextMenu />)
    const img = document.createElement('img')
    img.src = '/x.png'
    document.body.append(img)
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    img.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(screen.queryByTestId('image-context-menu')).toBeNull()
  })
})
