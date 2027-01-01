import type { ExcalidrawElement, ExcalidrawImageElement, FileId } from '@excalidraw/excalidraw/element/types'
import type { AppState, BinaryFileData, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'

export type { AppState, BinaryFileData, BinaryFiles, ExcalidrawElement, ExcalidrawImageElement, FileId }

/** L'API di Excalidraw più i due comandi aggiunti da scripts/excalidraw-rt.ts. */
export type BoardApi = ExcalidrawImperativeAPI & {
  rtCrop: (id: string) => void
  /** Rifà le scritte quando i loro caratteri sono pronti. */
  rtRedrawTexts: () => Promise<void>
  rtAction: (name: 'duplicateSelection' | 'deleteSelectedElements') => void
}

/** Un'immagine della lezione che si può copiare in lavagna. */
export type BoardMedia = { key: string; url: string; label: string; unit?: string }

/** Provenienza dell'immagine, salvata in customData.rt. */
export type ImageOrigin = { unit?: string; label?: string }

export type PenPoint = { clientX: number; clientY: number; pressure: number }

/** Agganci letti dal codice di Excalidraw corretto (scripts/excalidraw-rt.ts). */
export type BoardBridge = { penPoints: PenPoint[]; onImage?: () => void; onHelp?: () => void }

type Area = { x: number; y: number; width: number; height: number }
/** Quello che si vede in un momento: immagini per il testo e copia dei disegni. */
export type BoardSnapshot = { light: Blob; dark: Blob; view: Area; width: number; height: number; elements: ExcalidrawElement[] }

/** Comandi per la barra della lavagna flottante, che sta fuori da Excalidraw. */
export type BoardControls = {
  /** Si risolve quando i disegni salvati sono arrivati. */
  loaded: Promise<void>
  tool: (name: 'selection' | 'freedraw' | 'eraser') => void
  image: () => void
  undo: () => void
  style: () => void
  /** La lavagna si è spostata nella pagina. */
  moved: () => void
  snapshot: () => Promise<BoardSnapshot>
  /** Inquadra i disegni di una stampa, anche se sono stati spostati; restituisce quanti non ci sono più. */
  open: (copies: unknown[], view: Area) => number
  putBack: (copies: unknown[], view: Area) => void
}

declare global {
  var __rtBoard: BoardBridge | undefined
  var __rtProtectImage: ((image: HTMLImageElement) => HTMLCanvasElement | undefined) | undefined
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string
  }
}
