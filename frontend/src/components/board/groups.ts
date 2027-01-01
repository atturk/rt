import { CaptureUpdateAction, newElementWith } from '@excalidraw/excalidraw'

import { coverage } from './placement'
import type { BoardApi, ExcalidrawElement, ExcalidrawImageElement, ImageOrigin } from './types'

const INK = new Set(['freedraw', 'text', 'rectangle', 'ellipse', 'diamond', 'line', 'arrow'])
/** Da quanta scritta sopra l'immagine in poi la si considera scritta sull'immagine. */
const MOSTLY = 0.6

export const imageGroup = (image: ExcalidrawElement) => image.groupIds.at(-1)

/** Una freccia che parte o arriva altrove collega due cose: resta libera. */
const linksElsewhere = (e: ExcalidrawElement) => e.type === 'arrow' && Boolean(e.startBinding || e.endBinding)

/** L'immagine (la più in alto) su cui sta la nuova scritta. */
export function imageUnder(ink: ExcalidrawElement, elements: readonly ExcalidrawElement[]): ExcalidrawImageElement | null {
  if (!INK.has(ink.type) || linksElsewhere(ink) || (ink.type === 'text' && ink.containerId)) return null
  const shape = { ...ink, points: 'points' in ink ? ink.points as readonly [number, number][] : undefined }
  const needed = ink.type === 'arrow' || ink.type === 'line' ? 1 : MOSTLY
  return (elements.filter((e): e is ExcalidrawImageElement => e.type === 'image' && !e.isDeleted)
    .findLast((image) => coverage(shape, image) >= needed)) ?? null
}

/** Le scritte appena finite entrano nel gruppo della loro immagine, senza un passo di annulla in più. */
export function attachInk(api: BoardApi, fresh: ReadonlySet<string>): void {
  const elements = api.getSceneElementsIncludingDeleted()
  const targets = new Map<string, string>()
  let plainImages = false
  for (const e of elements) {
    if (!fresh.has(e.id) || e.isDeleted || e.groupIds.length) continue
    if (e.type === 'image') plainImages = true
    else {
      const group = imageGroup(imageUnder(e, elements) ?? e)
      if (group) targets.set(e.id, group)
    }
  }
  // Il testo dentro una forma segue la forma.
  for (const e of elements) if (e.type === 'text' && e.containerId && targets.has(e.containerId)) targets.set(e.id, targets.get(e.containerId)!)
  if (!targets.size && !plainImages) return
  api.updateScene({
    elements: elements.map((e) => {
      if (fresh.has(e.id) && e.type === 'image' && !e.groupIds.length) return newElementWith(e, { groupIds: [`i-${e.id}`] })
      const group = targets.get(e.id)
      return group ? newElementWith(e, { groupIds: [group] }) : e
    }),
    captureUpdate: CaptureUpdateAction.NEVER,
  })
}

/** Le scritte tornano libere; l'immagine tiene il suo gruppo per quelle future. */
export function detachInk(api: BoardApi, image: ExcalidrawElement): void {
  const group = imageGroup(image)
  if (!group) return
  api.updateScene({
    elements: api.getSceneElementsIncludingDeleted().map((e) =>
      e.id !== image.id && e.groupIds.includes(group) ? newElementWith(e, { groupIds: e.groupIds.filter((id) => id !== group) }) : e),
    appState: { selectedElementIds: { [image.id]: true }, selectedGroupIds: {}, editingGroupId: null },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
}

export type SelectedImage = { id: string; ink: boolean; origin: ImageOrigin }

/** L'immagine selezionata, se la selezione è solo lei con le sue scritte. */
export function selectedImage(elements: readonly ExcalidrawElement[], selected: Readonly<Record<string, boolean>>): SelectedImage | null {
  const picked = elements.filter((e) => selected[e.id] && !e.isDeleted)
  const images = picked.filter((e) => e.type === 'image')
  if (images.length !== 1 || images[0].locked) return null
  const group = imageGroup(images[0])
  if (picked.some((e) => e !== images[0] && (!group || !e.groupIds.includes(group)))) return null
  const ink = Boolean(group) && elements.some((e) => e !== images[0] && !e.isDeleted && e.groupIds.includes(group!))
  return { id: images[0].id, ink, origin: (images[0].customData as { rt?: ImageOrigin } | undefined)?.rt ?? {} }
}
