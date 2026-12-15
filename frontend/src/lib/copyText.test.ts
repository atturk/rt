import { afterEach, describe, expect, it, vi } from 'vitest'

import { copyFromRequest } from './copyText'

describe('copyFromRequest', () => {
  const originalClipboard = navigator.clipboard
  const originalClipboardItem = window.ClipboardItem

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: originalClipboard, configurable: true })
    if (originalClipboardItem) {
      window.ClipboardItem = originalClipboardItem
    } else {
      delete (window as { ClipboardItem?: unknown }).ClipboardItem
    }
    vi.restoreAllMocks()
  })

  it('usa ClipboardItem sincrono quando window.ClipboardItem e navigator.clipboard.write esistono', async () => {
    const writeMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: writeMock, writeText: vi.fn() },
      configurable: true,
    })

    class FakeClipboardItem {
      readonly items: Record<string, Promise<Blob>>
      constructor(items: Record<string, Promise<Blob>>) {
        this.items = items
      }
    }
    window.ClipboardItem = FakeClipboardItem as unknown as typeof ClipboardItem

    let resolveLoad!: (val: string) => void
    const loadPromise = new Promise<string>((resolve) => {
      resolveLoad = resolve
    })

    const copyPromise = copyFromRequest(() => loadPromise)
    // navigator.clipboard.write viene chiamato subito nel click, prima che load() risolva
    expect(writeMock).toHaveBeenCalledTimes(1)
    const item = writeMock.mock.calls[0][0][0] as FakeClipboardItem
    expect(item).toBeInstanceOf(FakeClipboardItem)

    resolveLoad('log di prova')
    await copyPromise

    const blob = await item.items['text/plain']
    expect(blob).toBeInstanceOf(Blob)
    expect(blob.type).toBe('text/plain')
    expect(blob.size).toBe('log di prova'.length)
  })

  it('usa writeText quando ClipboardItem non è disponibile', async () => {
    delete (window as { ClipboardItem?: unknown }).ClipboardItem
    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    })

    await copyFromRequest(async () => 'testo fallback')

    expect(writeTextMock).toHaveBeenCalledWith('testo fallback')
  })
})
