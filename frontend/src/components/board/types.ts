import type { ExcalidrawElement, ExcalidrawImageElement, FileId } from '@excalidraw/excalidraw/element/types'
import type { AppState, BinaryFileData, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'

export type { AppState, BinaryFileData, BinaryFiles, ExcalidrawElement, ExcalidrawImageElement, FileId }

/** L'API di Excalidraw più i due comandi aggiunti da scripts/excalidraw-rt.ts. */
export type BoardApi = ExcalidrawImperativeAPI & {
  rtCrop: (id: string) => void
  rtAction: (name: 'duplicateSelection' | 'deleteSelectedElements') => void
}

/** Un'immagine della lezione che si può copiare in lavagna. */
export type BoardMedia = { key: string; url: string; label: string; unit?: string }

/** Provenienza dell'immagine, salvata in customData.rt. */
export type ImageOrigin = { unit?: string; label?: string }

export type PenPoint = { clientX: number; clientY: number; pressure: number }

/** Agganci letti dal codice di Excalidraw corretto (scripts/excalidraw-rt.ts). */
export type BoardBridge = { penPoints: PenPoint[]; onImage?: () => void; onHelp?: () => void }

declare global {
  var __rtBoard: BoardBridge | undefined
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string
  }
}
