import { expect, test, vi } from 'vitest'

import { darkenPixels, protectPixels } from './darken'
import { locate, putBack, stampScale, visibleElements } from './stamp'
import type { BoardApi, ExcalidrawElement } from './types'

vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY' },
  exportToCanvas: vi.fn(),
  getCommonBounds: (elements: { x: number; y: number; width: number; height: number }[]) => [
    Math.min(...elements.map((e) => e.x)), Math.min(...elements.map((e) => e.y)),
    Math.max(...elements.map((e) => e.x + e.width)), Math.max(...elements.map((e) => e.y + e.height))],
}))

const shape = (id: string, x: number, more = {}) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 100, version: 1, versionNonce: 1, isDeleted: false, ...more }) as unknown as ExcalidrawElement
const view = { x: -10, y: -10, width: 200, height: 200 }

test('la stampa copia solo i disegni che si vedono', () => {
  const label = shape('testo', 900, { type: 'text', containerId: 'a' })
  expect(visibleElements([shape('a', 0), shape('b', 500), shape('c', 0, { isDeleted: true }), label], view).map((e) => e.id)).toEqual(['a', 'testo'])
})

test('disegni spostati: la vista li segue; eliminati: si contano', () => {
  expect(locate([shape('a', 300)], [shape('a', 0)], view)).toMatchObject({ missing: [], view: { x: 290, y: -10 } })
  expect(locate([shape('a', 0), shape('b', 0, { isDeleted: true })], [shape('a', 0), shape('b', 0)], view).missing.map((e) => e.id)).toEqual(['b'])
})

test('i disegni rimessi tornano liberi e più nuovi, senza toccare quelli di dopo', () => {
  const update = vi.fn()
  const scene = [shape('a', 0, { isDeleted: true, version: 7 }), shape('nuovo', 20)]
  putBack({ getSceneElementsIncludingDeleted: () => scene, updateScene: update, getAppState: () => ({ width: 400, height: 400 }) } as unknown as BoardApi, [shape('a', 0)], view)
  const [back, other] = update.mock.calls[0][0].elements as ExcalidrawElement[]
  expect(other).toBe(scene[1])
  expect(back).toMatchObject({ id: 'a', isDeleted: false, version: 8 })
  expect(Math.abs(back.x - 20) >= 100 || Math.abs(back.y) >= 100).toBe(true)
})

test('versione scura senza context.filter: il foglio si scurisce, le fotografie tornano ai loro colori', () => {
  const white = new Uint8ClampedArray([255, 255, 255, 255])
  darkenPixels(white)
  expect(white[0]).toBeGreaterThan(14)
  expect(white[0]).toBeLessThan(22)
  const photo = new Uint8ClampedArray([180, 120, 90, 255])
  protectPixels(photo)
  darkenPixels(photo)
  for (const [i, value] of [180, 120, 90].entries()) expect(Math.abs(photo[i] - value)).toBeLessThan(32)
})

test('la stampa tiene il dettaglio delle fotografie, senza diventare enorme', () => {
  const pip = { x: 0, y: 0, width: 400, height: 280 }
  // Solo disegni: abbastanza da ingrandirla.
  expect(stampScale(pip, 1, [])).toBe(6)
  // Foto da 1200 punti larga 160: tutto il suo dettaglio.
  expect(stampScale(pip, 1, [7.5, 2])).toBe(7.5)
  // Foto grande e rimpicciolita: fino al limite.
  const most = stampScale(pip, 1, [40])
  expect(most * most * 400 * 280).toBeLessThanOrEqual(10_000_001)
  expect(most * 400).toBeLessThanOrEqual(4096)
  expect(stampScale({ x: 0, y: 0, width: 9000, height: 3000 }, 0.1, []) * 9000).toBeLessThanOrEqual(4096)
})
