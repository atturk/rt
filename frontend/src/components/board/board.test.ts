import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cleanPenPoints, watchPen } from './penInput'
import { coverage, fit, freeSpot, gridLayout, overlaps } from './placement'
import { BoardSync, readView, saveView, type BoardHost } from './sync'
import type { ExcalidrawElement } from './types'
import { isVideoLink } from './video'

describe('punti della penna', () => {
  const at = (clientX: number, pressure = 0.6, timeStamp = 0) => ({ clientX, clientY: 0, pressure, timeStamp })
  const clean = (...args: Parameters<typeof cleanPenPoints>) => {
    const { points, held } = cleanPenPoints(...args)
    return [points.map((p) => p.clientX), held.map((p) => p.clientX)]
  }

  it('toglie il punto vecchio in mezzo ai buoni, a pressione zero o no', () => {
    const drawn = [at(0), at(20)]
    expect(clean([at(10, 0), at(40), at(60)], drawn)).toEqual([[40, 60], []])
    expect(clean([at(10), at(40), at(60)], drawn)).toEqual([[40, 60], []])
    expect(clean([at(10, 0)], drawn)).toEqual([[], []])
  })

  it('un punto indietro in fondo al gruppo aspetta il successivo', () => {
    const drawn = [at(0), at(20)]
    expect(clean([at(10)], drawn)).toEqual([[], [10]])
    expect(clean([at(10), at(40)], drawn)).toEqual([[40], []])
    expect(clean([at(10), at(0)], drawn)).toEqual([[10, 0], []])
  })

  it('rimette in ordine di tempo i punti dello stesso evento', () => {
    expect(clean([at(60, 0.6, 3), at(40, 0.6, 2), at(30, 0.6, 1)], [at(0), at(20)])).toEqual([[30, 40, 60], []])
  })

  it('lascia stare i cambi di direzione veri e le penne senza pressione', () => {
    expect(clean([at(10), at(0), at(-10)], [at(0), at(20)])).toEqual([[10, 0, -10], []])
    expect(clean([at(40, 0), at(60, 0)], [at(0, 0), at(20, 0)])).toEqual([[40, 60], []])
  })

  // Il tratto com'è dopo tutti gli eventi, con e senza i punti intermedi.
  const draw = (events: { samples: ReturnType<typeof at>[] }[], secure: boolean) => {
    const board = document.createElement('div')
    const bridge = { penPoints: [] } as unknown as Parameters<typeof watchPen>[1]
    document.body.append(board)
    const stop = watchPen(board, bridge)
    const send = (type: string, sample: ReturnType<typeof at>, merged?: ReturnType<typeof at>[]) => {
      const event = new Event(type, { bubbles: true })
      for (const [key, value] of Object.entries({ ...sample, pointerType: 'pen', pointerId: 1, getCoalescedEvents: merged && (() => merged) })) Object.defineProperty(event, key, { value })
      board.dispatchEvent(event)
    }
    send('pointerdown', at(0, 0.6, 0))
    for (const { samples } of events) {
      if (secure) send('pointermove', samples.at(-1)!, samples)
      else for (const sample of samples) send('pointermove', sample)
    }
    stop()
    board.remove()
    return bridge.penPoints.map((p) => p.clientX)
  }

  it.each([true, false])('Safari ripete i punti dell\'evento prima: il tratto va solo avanti (punti intermedi: %s)', (secure) => {
    const good = (i: number) => [1, 2, 3, 4].map((k) => at(i * 40 + k * 10, 0.6, i * 16 + k * 4))
    const events = [0, 1, 2, 3].map((i) => ({ samples: [...(i ? good(i - 1) : []), ...good(i)] }))
    const xs = draw(events, secure)
    expect(xs.at(-1)).toBe(160)
    expect(new Set(xs).size).toBe(16)
    expect(xs.every((x, i) => !i || x >= xs[i - 1])).toBe(true)
  })

  it('senza punti intermedi, un evento vecchio fra due buoni non spezza il tratto', () => {
    const samples = [at(20, 0.6, 1), at(40, 0.6, 2), at(30, 0.6, 3), at(60, 0.6, 4), at(50, 0, 5), at(80, 0.6, 6)]
    expect(draw([{ samples }], false)).toEqual([20, 40, 60, 80])
  })
})

describe('posto delle immagini', () => {
  it('le dispone in griglia senza sovrapporle e senza ingrandirle', () => {
    expect(fit({ width: 2000, height: 1000 }, { width: 500, height: 500 })).toEqual({ width: 500, height: 250 })
    expect(fit({ width: 80, height: 40 }, { width: 500, height: 500 })).toEqual({ width: 80, height: 40 })
    const sizes = [[300, 200], [120, 400], [500, 100], [200, 200], [90, 90]].map(([width, height]) => ({ width, height }))
    const { rects, size } = gridLayout(sizes)
    for (const a of rects) for (const b of rects) if (a !== b) expect(overlaps(a, b)).toBe(false)
    for (const r of rects) expect(r.x + r.width <= size.width && r.y + r.height <= size.height).toBe(true)
  })

  it('cerca il posto libero più vicino al centro della vista', () => {
    const size = { width: 100, height: 100 }
    expect(freeSpot(size, [], { x: 0, y: 0 })).toEqual({ x: -50, y: -50 })
    const taken = [{ x: -60, y: -60, width: 120, height: 120 }]
    const spot = freeSpot(size, taken, { x: 0, y: 0 })
    expect(overlaps({ ...spot, ...size }, taken[0])).toBe(false)
    expect(Math.hypot(spot.x, spot.y)).toBeLessThan(400)
  })

  it('misura quanta scritta sta sull\'immagine, anche ruotata', () => {
    const image = { x: 0, y: 0, width: 200, height: 100, angle: 0 }
    const ink = { x: 10, y: 10, width: 50, height: 0, angle: 0, points: [[0, 0], [50, 0], [400, 0], [500, 0]] as [number, number][] }
    expect(coverage(ink, image)).toBe(0.5)
    expect(coverage({ x: 90, y: -40, width: 10, height: 10, angle: 0 }, { ...image, angle: Math.PI / 2 })).toBe(1)
    expect(coverage({ x: 90, y: -40, width: 10, height: 10, angle: 0 }, image)).toBe(0)
  })
})

it('incorpora solo link di YouTube e Vimeo', () => {
  for (const link of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?t=10', 'https://vimeo.com/76979871']) expect(isVideoLink(link), link).toBe(true)
  for (const link of ['https://example.com', 'https://youtube.com.example.com/watch?v=x', 'https://vimeo.com/channels/x', 'javascript:alert(1)//youtu.be/x']) expect(isVideoLink(link), link).toBe(false)
})

class FakeSource {
  static last: FakeSource
  static CLOSED = 2
  readyState = 1
  onerror: (() => void) | null = null
  private handlers = new Map<string, (event: { data: string }) => void>()
  constructor() { FakeSource.last = this }
  addEventListener(name: string, handler: (event: { data: string }) => void) { this.handlers.set(name, handler) }
  emit(name: string, data: unknown) { this.handlers.get(name)?.({ data: JSON.stringify(data) }) }
  close() { this.readyState = 2 }
}

const outbox = vi.hoisted(() => ({ put: vi.fn(), remove: vi.fn(), load: vi.fn() }))
vi.mock('./outbox', () => ({ outbox }))

describe('sincronizzazione', () => {
  const element = (id: string, version: number, extra = {}) => ({ id, version, versionNonce: 1, type: 'freedraw', isDeleted: false, ...extra }) as unknown as ExcalidrawElement
  let elements: ExcalidrawElement[]
  let sent: { elements: { id: string; version: number }[] }[]
  let reply: () => Response
  const host: BoardHost = { elements: () => elements, files: () => ({}), background: () => '#ffffff', merge: vi.fn(), addFiles: vi.fn() }

  beforeEach(() => {
    vi.clearAllMocks()
    outbox.put.mockResolvedValue(undefined)
    outbox.remove.mockResolvedValue(undefined)
    outbox.load.mockResolvedValue([])
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeSource)
    elements = []
    sent = []
    reply = () => new Response('{}')
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push(JSON.parse(init.body as string) as (typeof sent)[number])
      return Promise.resolve(reply())
    }))
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('invia solo ciò che manca al computer, non rimanda indietro ciò che riceve', async () => {
    const sync = new BoardSync(1, host)
    sync.start()
    elements = [element('a', 1)]
    sync.changed()
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toHaveLength(0) // prima della scena intera non si invia niente
    FakeSource.last.emit('scene', { elements: [element('b', 3)] })
    elements = [element('a', 1), element('b', 3)]
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent.map((s) => s.elements.map((e) => e.id))).toEqual([['a']])
    FakeSource.last.emit('changes', { elements: [element('a', 2)] })
    elements = [element('a', 2), element('b', 3)]
    sync.changed()
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toHaveLength(1)
    sync.stop()
  })

  it('se il computer non risponde ritenta con l\'ultima versione', async () => {
    const status: string[] = []
    const sync = new BoardSync(1, host, { status: (value) => status.push(value) })
    sync.start()
    FakeSource.last.emit('scene', { elements: [] })
    reply = () => new Response('', { status: 503 })
    elements = [element('a', 1)]
    sync.changed()
    await vi.advanceTimersByTimeAsync(200)
    expect(status.at(-1)).toBe('offline')
    elements = [element('a', 5)]
    reply = () => new Response('{}')
    await vi.advanceTimersByTimeAsync(3000)
    expect(sent.at(-1)?.elements).toMatchObject([{ id: 'a', version: 5 }])
    expect(status.at(-1)).toBe('online')
    sync.stop()
  })

  it('si accorge del silenzio del computer, finché non arriva un ping', async () => {
    const status: string[] = []
    const sync = new BoardSync(1, host, { status: (value) => status.push(value) })
    sync.start()
    const first = FakeSource.last
    first.emit('scene', { elements: [] })
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(3000)
      first.emit('ping', {})
    }
    expect(status.at(-1)).toBe('online')
    await vi.advanceTimersByTimeAsync(8500)
    expect(status.at(-1)).toBe('offline')
    expect(FakeSource.last).not.toBe(first) // si ricollega da sé
    FakeSource.last.emit('scene', { elements: [] })
    expect(status.at(-1)).toBe('online')
    sync.stop()
  })

  it('senza connessione tiene da parte le modifiche e le toglie quando sono arrivate', async () => {
    const sync = new BoardSync(1, host)
    sync.start()
    FakeSource.last.emit('scene', { elements: [] })
    reply = () => new Response('', { status: 503 })
    elements = [element('a', 1)]
    sync.changed()
    await vi.advanceTimersByTimeAsync(600)
    expect(outbox.put).toHaveBeenCalledWith(1, sync.client, { elements: [element('a', 1)], files: [] })
    expect(outbox.remove).not.toHaveBeenCalled()
    reply = () => new Response('{}')
    await vi.advanceTimersByTimeAsync(6000)
    expect(outbox.remove).toHaveBeenCalledWith(1, sync.client)
    sync.stop()
  })

  it('mentre si continua a disegnare a computer spento salva, e non tempesta di tentativi', async () => {
    const sync: BoardSync = new BoardSync(1, host, { status: () => sync.changed() }) // l'avviso ridisegna la lavagna
    sync.start()
    FakeSource.last.emit('scene', { elements: [] })
    reply = () => new Response('', { status: 503 })
    for (let version = 1; version <= 50; version++) {
      elements = [element('a', version)]
      sync.changed()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(outbox.put.mock.calls.length).toBeGreaterThan(5)
    expect(sent.length).toBeLessThan(8)
    reply = () => new Response('{}')
    FakeSource.last.emit('scene', { elements: [] })
    await vi.advanceTimersByTimeAsync(200)
    expect(sent.at(-1)?.elements).toMatchObject([{ id: 'a', version: 50 }])
    sync.stop()
  })

  it('mette da parte quello che il computer non conferma, anche se la connessione sembra viva', async () => {
    const sync = new BoardSync(1, host)
    sync.start()
    FakeSource.last.emit('scene', { elements: [] })
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    elements = [element('a', 1)]
    sync.changed()
    await vi.advanceTimersByTimeAsync(1600)
    expect(outbox.put).toHaveBeenCalledTimes(1)
    sync.stop()
  })

  it('riprende le modifiche di una pagina chiusa e le invia', async () => {
    outbox.load.mockResolvedValue([{ client: 'vecchia', waiting: { elements: [element('a', 4)], files: [] } }])
    const merge = vi.fn((remote: ExcalidrawElement[]) => { elements = [...elements, ...remote] })
    const sync = new BoardSync(1, { ...host, merge })
    sync.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(0)
    FakeSource.last.emit('scene', { elements: [element('b', 1)] })
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent.at(-1)?.elements).toMatchObject([{ id: 'a', version: 4 }])
    expect(outbox.remove).toHaveBeenCalledWith(1, 'vecchia')
    sync.stop()
  })

  it('un\'immagine senza il suo file aspetta', async () => {
    const sync = new BoardSync(1, host)
    sync.start()
    FakeSource.last.emit('scene', { elements: [] })
    elements = [element('i', 1, { type: 'image', fileId: 'f' })]
    reply = () => new Response('', { status: 404 })
    sync.changed()
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toHaveLength(0)
    sync.stop()
  })
})

it('ricorda la vista e ignora valori rotti', () => {
  saveView(7, { scrollX: 1, scrollY: 2, zoom: 1.5 })
  expect(readView(7)).toEqual({ scrollX: 1, scrollY: 2, zoom: 1.5 })
  localStorage.setItem('rt-device:lavagna-vista:7', '{"scrollX":null}')
  expect(readView(7)).toBeNull()
})
