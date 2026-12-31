import { exportToCanvas } from '@excalidraw/excalidraw'

import { blobToDataUrl, boardUrl } from './sync'
import type { BinaryFileData, BinaryFiles, ExcalidrawElement } from './types'

window.EXCALIDRAW_ASSET_PATH = '/lavagna/'

/** Disegna la lavagna salvata in un'immagine, senza aprirla. */
export async function drawPreview(lessonId: number, elements: ExcalidrawElement[], background: string, dark: boolean): Promise<string> {
  const files: BinaryFiles = {}
  const ids = new Set(elements.flatMap((e) => (e.type === 'image' && e.fileId ? [e.fileId] : [])))
  await Promise.all([...ids].map(async (id) => {
    const response = await fetch(`${boardUrl(lessonId)}/files/${id}`)
    if (!response.ok) return
    const blob = await response.blob()
    files[id] = { id, dataURL: await blobToDataUrl(blob) as BinaryFileData['dataURL'], mimeType: blob.type as BinaryFileData['mimeType'], created: 0 }
  }))
  const canvas = await exportToCanvas({
    elements: elements as Parameters<typeof exportToCanvas>[0]['elements'], files, maxWidthOrHeight: 900, exportPadding: 16,
    appState: { exportBackground: true, viewBackgroundColor: background, exportWithDarkMode: dark },
  })
  return canvas.toDataURL('image/png')
}
