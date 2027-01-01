/**
 * Versione scura di un disegno chiaro, punto per punto: la stessa trasformazione che Excalidraw affida a
 * `context.filter`, che in Safari e nell'app del Mac non c'è.
 */
type Matrix = readonly [number, number, number, number, number, number, number, number, number]

const multiply = (a: Matrix, b: Matrix) => Array.from({ length: 9 }, (_, i) =>
  [0, 1, 2].reduce((sum, k) => sum + a[Math.floor(i / 3) * 3 + k] * b[k * 3 + (i % 3)], 0)) as unknown as Matrix
/** hue-rotate(180deg) e saturate(s), dalla specifica CSS dei filtri. */
const HUE: Matrix = [-0.574, 1.43, 0.144, 0.426, 0.43, 0.144, 0.426, 1.43, -0.856]
const saturate = (s: number): Matrix => [
  0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
  0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
  0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]

function recolor(pixels: Uint8ClampedArray, invert: number, m: Matrix): void {
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i] * (1 - 2 * invert) + 255 * invert
    const g = pixels[i + 1] * (1 - 2 * invert) + 255 * invert
    const b = pixels[i + 2] * (1 - 2 * invert) + 255 * invert
    pixels[i] = m[0] * r + m[1] * g + m[2] * b
    pixels[i + 1] = m[3] * r + m[4] * g + m[5] * b
    pixels[i + 2] = m[6] * r + m[7] * g + m[8] * b
  }
}

/** Tutto il foglio: invert(93%) hue-rotate(180deg). */
export const darkenPixels = (pixels: Uint8ClampedArray) => recolor(pixels, 0.93, HUE)
/** Le fotografie prima del foglio, così alla fine tornano coi loro colori: invert(100%) hue-rotate(180deg) saturate(1.25). */
export const protectPixels = (pixels: Uint8ClampedArray) => recolor(pixels, 1, multiply(saturate(1.25), HUE))

export function paintPixels(canvas: HTMLCanvasElement, paint: (pixels: Uint8ClampedArray) => void): void {
  const context = canvas.getContext('2d')!
  const data = context.getImageData(0, 0, canvas.width, canvas.height)
  paint(data.data)
  context.putImageData(data, 0, 0)
}

const photos = new WeakMap<HTMLImageElement, HTMLCanvasElement>()

/** La foto da disegnare su un foglio che il tema scuro inverte. Niente dove ci pensa già `context.filter`. */
export function protectImage(image: HTMLImageElement): HTMLCanvasElement | undefined {
  if ('filter' in CanvasRenderingContext2D.prototype) return undefined
  let canvas = photos.get(image)
  if (!canvas) {
    canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    canvas.getContext('2d')!.drawImage(image, 0, 0)
    paintPixels(canvas, protectPixels)
    photos.set(image, canvas)
  }
  return canvas
}
