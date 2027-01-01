/** Dove mettere le immagini aggiunte: griglia ordinata nel primo spazio libero vicino alla vista. */
export type Size = { width: number; height: number }
export type Rect = Size & { x: number; y: number }

export const GAP = 24

/** Rimpicciolisce (mai ingrandisce) perché l'immagine stia nel riquadro. */
export function fit({ width, height }: Size, box: Size): Size {
  const scale = Math.min(1, box.width / width, box.height / height)
  return { width: width * scale, height: height * scale }
}

/** Righe quasi quadrate, ogni immagine centrata nella sua cella; coordinate dall'angolo della griglia. */
export function gridLayout(sizes: Size[]): { rects: Rect[]; size: Size } {
  const columns = Math.ceil(Math.sqrt(sizes.length))
  const rows = Math.ceil(sizes.length / columns)
  const widths = Array.from({ length: columns }, (_, c) => Math.max(...sizes.filter((_, i) => i % columns === c).map((s) => s.width)))
  const heights = Array.from({ length: rows }, (_, r) => Math.max(...sizes.slice(r * columns, (r + 1) * columns).map((s) => s.height)))
  const before = (values: number[], index: number) => values.slice(0, index).reduce((sum, value) => sum + value + GAP, 0)
  const rects = sizes.map((s, i) => {
    const c = i % columns
    const r = Math.floor(i / columns)
    return { ...s, x: before(widths, c) + (widths[c] - s.width) / 2, y: before(heights, r) + (heights[r] - s.height) / 2 }
  })
  return { rects, size: { width: before(widths, columns) - GAP, height: before(heights, rows) - GAP } }
}

export function overlaps(a: Rect, b: Rect, gap = 0): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap
}

/** Angolo in alto a sinistra del posto libero più vicino al centro della vista. */
export function freeSpot(size: Size, taken: Rect[], center: { x: number; y: number }): { x: number; y: number } {
  const start = { x: center.x - size.width / 2, y: center.y - size.height / 2 }
  const free = (spot: { x: number; y: number }) => !taken.some((rect) => overlaps({ ...spot, ...size }, rect, GAP))
  if (free(start)) return start
  const step = Math.max(40, Math.min(size.width, size.height) / 3)
  for (let ring = 1; ring <= 40; ring++) {
    const spots: { x: number; y: number; far: number }[] = []
    for (let i = -ring; i <= ring; i++) {
      for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]]) {
        spots.push({ x: start.x + dx * step, y: start.y + dy * step, far: Math.hypot(dx, dy) })
      }
    }
    const spot = spots.sort((a, b) => a.far - b.far).find(free)
    if (spot) return { x: spot.x, y: spot.y }
  }
  // Lavagna pienissima: sotto a tutto.
  return { x: start.x, y: Math.max(...taken.map((rect) => rect.y + rect.height)) + GAP }
}

type Shape = Rect & { angle: number; points?: readonly (readonly [number, number])[] }

/** Quanto di una scritta sta sopra l'immagine, da 0 a 1 (tratti: per punti; il resto: per area). */
export function coverage(ink: Shape, image: Shape): number {
  const cx = image.x + image.width / 2
  const cy = image.y + image.height / 2
  const cos = Math.cos(-image.angle)
  const sin = Math.sin(-image.angle)
  const inside = (x: number, y: number) => {
    const dx = (x - cx) * cos - (y - cy) * sin
    const dy = (x - cx) * sin + (y - cy) * cos
    return Math.abs(dx) <= image.width / 2 && Math.abs(dy) <= image.height / 2
  }
  const samples = ink.points?.length
    ? ink.points.map(([x, y]) => [ink.x + x, ink.y + y])
    : [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((u) => [0.1, 0.3, 0.5, 0.7, 0.9].map((v) => [ink.x + ink.width * u, ink.y + ink.height * v]))
  return samples.filter(([x, y]) => inside(x, y)).length / samples.length
}
