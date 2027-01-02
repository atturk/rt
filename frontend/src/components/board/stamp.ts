import { CaptureUpdateAction, exportToCanvas, getCommonBounds } from '@excalidraw/excalidraw'

import { darkenPixels, paintPixels, protectImage } from './darken'
import { freeSpot, overlaps, type Rect } from './placement'
import type { BoardApi, BoardSnapshot, BinaryFiles, BinaryFileData, ExcalidrawElement } from './types'

const MAX_SIDE = 4096
/** Oltre, la stampa pesa troppo e l'iPad non riesce a disegnarla. */
const MAX_AREA = 10_000_000
/** Lato lungo anche senza fotografie: quanto basta a ingrandirla nel visore. */
const MIN_SIDE = 2400
const MAX_BYTES = 9.5 * 1024 * 1024
type Exported = Parameters<typeof exportToCanvas>[0]

const bounds = (elements: readonly ExcalidrawElement[]): Rect => {
  const [x1, y1, x2, y2] = getCommonBounds(elements as Parameters<typeof getCommonBounds>[0])
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}
const boxes = (elements: readonly ExcalidrawElement[]) => elements.map((e) => bounds([e]))

export function boardView(api: BoardApi): Rect {
  const { scrollX, scrollY, width, height, zoom } = api.getAppState()
  return { x: -scrollX, y: -scrollY, width: width / zoom.value, height: height / zoom.value }
}

/** I disegni che si vedono nel riquadro, con i testi legati alle forme. */
export function visibleElements(elements: readonly ExcalidrawElement[], view: Rect): ExcalidrawElement[] {
  const seen = new Set(elements.filter((e) => !e.isDeleted && overlaps(bounds([e]), view)).map((e) => e.id))
  return elements.filter((e) => !e.isDeleted && (seen.has(e.id) || (e.type === 'text' && e.containerId && seen.has(e.containerId))))
}

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('La stampa non è riuscita.')), type, quality))

/** PNG per i soli disegni, JPEG se ci sono fotografie: a questa grandezza un PNG peserebbe decine di MB. */
async function picture(canvas: HTMLCanvasElement, photos: boolean, under: string): Promise<Blob> {
  if (!photos) return encode(canvas, 'image/png')
  // Il JPEG non ha trasparenza: sotto un foglio trasparente va il colore della pagina.
  const context = canvas.getContext('2d')!
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.globalCompositeOperation = 'destination-over'
  context.fillStyle = under
  context.fillRect(0, 0, canvas.width, canvas.height)
  const blob = await encode(canvas, 'image/jpeg', 0.92)
  return blob.size > MAX_BYTES ? encode(canvas, 'image/jpeg', 0.8) : blob
}

async function load(file: BinaryFileData): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = file.dataURL
  await image.decode()
  return image
}

/** Punti per unità di lavagna che tengono tutto il dettaglio delle fotografie inquadrate. */
export function stampScale(view: Rect, zoom: number, details: number[]): number {
  const side = Math.max(view.width, view.height)
  return Math.min(Math.max(2 * zoom, MIN_SIDE / side, ...details), MAX_SIDE / side, Math.sqrt(MAX_AREA / (view.width * view.height)))
}

/** Le fotografie coi colori che, scuriti con il foglio, tornano giusti. */
async function protectFiles(files: BinaryFiles, elements: readonly ExcalidrawElement[]): Promise<BinaryFiles> {
  const ids = new Set(elements.flatMap((e) => e.type === 'image' && e.fileId ? [e.fileId] : []))
  const ready: BinaryFiles = { ...files }
  await Promise.all([...ids].map(async (id) => {
    const file = files[id]
    if (!file || file.mimeType === 'image/svg+xml') return
    const canvas = protectImage(await load(file))!
    ready[id] = { ...file, mimeType: 'image/png', dataURL: canvas.toDataURL('image/png') as BinaryFileData['dataURL'] }
  }))
  return ready
}

/** L'immagine di quello che si vede ora, chiara e scura, e una copia dei disegni per modificarla. */
export async function snapshot(api: BoardApi): Promise<BoardSnapshot> {
  const state = api.getAppState()
  const view = boardView(api)
  const elements = visibleElements(api.getSceneElements(), view)
  const files = api.getFiles()
  const details = (await Promise.all(elements.map(async (e) => {
    const file = e.type === 'image' && e.fileId ? files[e.fileId] : undefined
    if (e.type !== 'image' || !file || file.mimeType === 'image/svg+xml') return 0
    return load(file).then((image) => (e.crop?.width ?? image.naturalWidth) / e.width, () => 0)
  }))).filter(Boolean)
  const scale = stampScale(view, state.zoom.value, details)
  // Un riquadro della lavagna grande quanto la vista: Excalidraw ritaglia esattamente lì.
  const frame = { id: 'rt-stampa', type: 'frame', ...view, angle: 0, name: null, isDeleted: false, groupIds: [], frameId: null, opacity: 100, strokeWidth: 0, roundness: null, boundElements: null } as unknown as Exported['exportingFrame']
  const draw = (dark: boolean, content: BinaryFiles) => exportToCanvas({
    elements: elements.map((e) => ({ ...e, frameId: null })) as unknown as Exported['elements'], files: content, exportingFrame: frame,
    appState: { exportBackground: true, viewBackgroundColor: state.viewBackgroundColor, exportWithDarkMode: dark },
    getDimensions: (width: number, height: number) => ({ width: Math.round(width * scale), height: Math.round(height * scale), scale }),
  })
  const light = await draw(false, files)
  let dark: HTMLCanvasElement
  if ('filter' in CanvasRenderingContext2D.prototype) dark = await draw(true, files)
  else {
    dark = await draw(false, await protectFiles(files, elements))
    paintPixels(dark, darkenPixels)
  }
  const photos = details.length > 0
  return { light: await picture(light, photos, '#ffffff'), dark: await picture(dark, photos, '#121212'), view, width: state.width, height: state.height, elements }
}

type Found = { view: Rect; missing: ExcalidrawElement[] }

/** Dove sono ora i disegni di una stampa: se sono stati solo spostati la vista li segue. */
export function locate(current: readonly ExcalidrawElement[], copies: readonly ExcalidrawElement[], view: Rect): Found & { shift: { x: number; y: number } } {
  const alive = new Map(current.filter((e) => !e.isDeleted).map((e) => [e.id, e]))
  const kept = copies.filter((e) => alive.has(e.id))
  const missing = copies.filter((e) => !alive.has(e.id))
  const shift = { x: 0, y: 0 }
  if (kept.length) {
    const before = bounds(kept), now = bounds(kept.map((e) => alive.get(e.id)!))
    shift.x = now.x + now.width / 2 - before.x - before.width / 2
    shift.y = now.y + now.height / 2 - before.y - before.height / 2
  }
  return { missing, shift, view: { ...view, x: view.x + shift.x, y: view.y + shift.y } }
}

export function show(api: BoardApi, view: Rect): void {
  const { width, height } = api.getAppState()
  const zoom = Math.min(30, Math.max(0.1, Math.min(width / view.width, height / view.height)))
  api.updateScene({
    appState: {
      zoom: { value: zoom as ReturnType<BoardApi['getAppState']>['zoom']['value'] },
      scrollX: width / zoom / 2 - view.x - view.width / 2, scrollY: height / zoom / 2 - view.y - view.height / 2,
    },
    captureUpdate: CaptureUpdateAction.NEVER,
  })
}

/** Rimette i disegni eliminati di una stampa, in uno spazio libero se al loro posto ora c'è altro. */
export function putBack(api: BoardApi, copies: readonly ExcalidrawElement[], view: Rect): void {
  const all = api.getSceneElementsIncludingDeleted()
  const found = locate(all, copies, view)
  if (!found.missing.length) return
  const ids = new Set(copies.map((e) => e.id))
  const others = boxes(all.filter((e) => !e.isDeleted && !ids.has(e.id)))
  const place = bounds(found.missing)
  place.x += found.shift.x
  place.y += found.shift.y
  const spot = others.some((rect) => overlaps(rect, place)) ? freeSpot(place, others, { x: place.x + place.width / 2, y: place.y + place.height / 2 }) : place
  const move = { x: found.shift.x + spot.x - place.x, y: found.shift.y + spot.y - place.y }
  const versions = new Map(all.map((e) => [e.id, e.version]))
  const back = new Map(found.missing.map((e) => [e.id, {
    ...e, x: e.x + move.x, y: e.y + move.y, isDeleted: false, updated: Date.now(),
    version: Math.max(versions.get(e.id) ?? 0, e.version) + 1, versionNonce: Math.floor(Math.random() * 2 ** 31),
  } as ExcalidrawElement]))
  const elements = [...all.map((e) => back.get(e.id) ?? e), ...[...back.values()].filter((e) => !versions.has(e.id))]
  api.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY })
  show(api, { ...view, x: view.x + move.x, y: view.y + move.y })
}
