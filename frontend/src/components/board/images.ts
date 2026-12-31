import { convertToExcalidrawElements, CaptureUpdateAction, getCommonBounds } from '@excalidraw/excalidraw'

import { fit, freeSpot, gridLayout, type Rect, type Size } from './placement'
import { blobToDataUrl, boardUrl, dataUrlToBlob, sendBoardChanges, uploadBoardFile } from './sync'
import type { BinaryFileData, BoardApi, BoardMedia, ExcalidrawElement, FileId, ImageOrigin } from './types'

/** Lato massimo conservato: oltre, l'immagine pesa sulla lavagna senza diventare più leggibile. */
const MAX_SIDE = 2400
const MAX_BYTES = 6 * 1024 * 1024
const NATIVE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])
/** Riquadro in cui sta un'immagine appena aggiunta, in unità della lavagna. */
const BOX: Size = { width: 460, height: 360 }
const SINGLE_BOX: Size = { width: 640, height: 480 }

export type Picture = { blob: Blob; origin?: ImageOrigin }
type Prepared = { file: BinaryFileData; size: Size; origin: ImageOrigin }

/** Impronta del contenuto: la stessa immagine aggiunta più volte si salva una volta sola.
 * Non è crittografica: sulla rete locale (http) crypto.subtle non c'è. */
function fingerprint(bytes: Uint8Array): FileId {
  const parts = [0x9e3779b1, 0x85ebca77, 0xc2b2ae3d, 0x27d4eb2f].map((seed) => {
    let a = 0xdeadbeef ^ seed
    let b = 0x41c6ce57 ^ seed
    for (const byte of bytes) {
      a = Math.imul(a ^ byte, 2654435761)
      b = Math.imul(b ^ byte, 1597334677)
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
  })
  return `${parts.join('')}-${bytes.length.toString(36)}` as FileId
}

function decode(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => { URL.revokeObjectURL(url); resolve(image) }
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Immagine non leggibile')) }
    image.src = url
  })
}

async function prepare({ blob, origin = {} }: Picture): Promise<Prepared> {
  const image = await decode(blob)
  // Un SVG senza misure dichiarate vale 0×0.
  const natural = { width: image.naturalWidth || 480, height: image.naturalHeight || 360 }
  let stored = blob
  const side = Math.max(natural.width, natural.height)
  const vector = blob.type === 'image/svg+xml'
  if (!NATIVE_TYPES.has(blob.type) || (!vector && blob.type !== 'image/gif' && (side > MAX_SIDE || blob.size > MAX_BYTES))) {
    const scale = Math.min(1, MAX_SIDE / side)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(natural.width * scale)
    canvas.height = Math.round(natural.height * scale)
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    const toBlob = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9))
    stored = (blob.type === 'image/jpeg' ? null : await toBlob('image/png')) ?? (await toBlob('image/jpeg')) ?? blob
    if (stored.size > MAX_BYTES) stored = (await toBlob('image/jpeg')) ?? stored
  }
  const id = fingerprint(new Uint8Array(await stored.arrayBuffer()))
  return {
    file: { id, dataURL: await blobToDataUrl(stored) as BinaryFileData['dataURL'], mimeType: stored.type as BinaryFileData['mimeType'], created: Date.now() },
    size: natural, origin,
  }
}

const boundsOf = (element: ExcalidrawElement): Rect => {
  const [x1, y1, x2, y2] = getCommonBounds([element])
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')

/** Elementi pronti, senza sovrapposizioni: uno solo al punto indicato, più di uno in griglia. */
function arrange(prepared: Prepared[], existing: readonly ExcalidrawElement[], center: { x: number; y: number }, at?: { x: number; y: number }) {
  const { rects, size } = gridLayout(prepared.map(({ size: natural }) => fit(natural, prepared.length > 1 ? BOX : SINGLE_BOX)))
  const taken = existing.filter((e) => !e.isDeleted).map(boundsOf)
  const corner = at && prepared.length === 1 ? { x: at.x - size.width / 2, y: at.y - size.height / 2 } : freeSpot(size, taken, at ?? center)
  return convertToExcalidrawElements(prepared.map(({ file, origin }, i) => ({
    type: 'image' as const, fileId: file.id, status: 'saved' as const,
    x: corner.x + rects[i].x, y: corner.y + rects[i].y, width: rects[i].width, height: rects[i].height,
    // Il gruppo nasce con l'immagine: le scritte fatte sopra ci entrano e si muovono con lei.
    groupIds: [newId()], customData: { rt: origin },
  })))
}

async function prepareAll(pictures: Picture[]) {
  const results = await Promise.allSettled(pictures.map(prepare))
  return { prepared: results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])), failed: results.filter((r) => r.status === 'rejected').length }
}

/** Aggiunge le immagini alla lavagna aperta e le lascia selezionate. Restituisce quante non si leggono. */
export async function insertPictures(api: BoardApi, pictures: Picture[], at?: { x: number; y: number }): Promise<number> {
  const { prepared, failed } = await prepareAll(pictures)
  if (!prepared.length) return failed
  const state = api.getAppState()
  const zoom = state.zoom.value
  const view: Rect = { x: -state.scrollX, y: -state.scrollY, width: state.width / zoom, height: state.height / zoom }
  const all = api.getSceneElementsIncludingDeleted()
  const added = arrange(prepared, all, { x: view.x + view.width / 2, y: view.y + view.height / 2 }, at)
  api.addFiles(prepared.map((p) => p.file))
  api.setActiveTool({ type: 'selection' })
  api.updateScene({
    elements: [...all, ...added],
    appState: {
      selectedElementIds: Object.fromEntries(added.map((e) => [e.id, true as const])),
      selectedGroupIds: Object.fromEntries(added.map((e) => [e.groupIds[0], true])),
      editingGroupId: null,
    },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
  const [x1, y1, x2, y2] = getCommonBounds(added)
  if (x1 < view.x || y1 < view.y || x2 > view.x + view.width || y2 > view.y + view.height) {
    api.scrollToContent(added, { fitToViewport: true, viewportZoomFactor: 0.8, maxZoom: zoom, animate: true })
  }
  return failed
}

export async function fetchPictures(items: BoardMedia[]): Promise<{ pictures: Picture[]; failed: number }> {
  const results = await Promise.allSettled(items.map(async ({ url, unit, label }): Promise<Picture> => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(url)
    return { blob: await response.blob(), origin: { unit, label } }
  }))
  return { pictures: results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])), failed: results.filter((r) => r.status === 'rejected').length }
}

/** «Metti in lavagna» da fuori, senza aprirla: le immagini vanno sotto a quello che c'è. */
export async function addToClosedBoard(lessonId: number, items: BoardMedia[]): Promise<{ added: number; failed: number }> {
  const [{ pictures, failed }, response] = await Promise.all([fetchPictures(items), fetch(boardUrl(lessonId))])
  if (!response.ok) throw new Error('Lavagna non raggiungibile')
  const { elements } = await response.json() as { elements: ExcalidrawElement[] }
  const { prepared, failed: unreadable } = await prepareAll(pictures)
  if (prepared.length) {
    for (const { file } of prepared) await uploadBoardFile(lessonId, file.id, dataUrlToBlob(file.dataURL))
    const live = elements.filter((e) => !e.isDeleted)
    const [x1, , x2, y2] = live.length ? getCommonBounds(live) : [0, 0, 0, 0]
    await sendBoardChanges(lessonId, { elements: arrange(prepared, elements, { x: (x1 + x2) / 2, y: y2 }), client: 'aggiungi' })
  }
  return { added: prepared.length, failed: failed + unreadable }
}
