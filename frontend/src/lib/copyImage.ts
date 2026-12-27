/** L'immagine intera: senza il ridimensionamento (?max=) che alcune viste chiedono al server. */
export function fullResolutionUrl(src: string): string {
  const url = new URL(src, window.location.href)
  url.searchParams.delete('max')
  url.hash = ''
  return url.origin === window.location.origin ? `${url.pathname}${url.search}` : url.href
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => { URL.revokeObjectURL(url); resolve(image) }
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Immagine non leggibile.')) }
    image.src = url
  })
}

/** Gli appunti di Safari/WebKit accettano solo PNG: JPEG, WebP e SVG passano da un canvas. */
async function fetchAsPng(src: string): Promise<Blob> {
  const response = await fetch(fullResolutionUrl(src), { credentials: 'same-origin' })
  if (!response.ok) throw new Error(`Immagine non disponibile (${response.status}).`)
  const blob = await response.blob()
  if (blob.type === 'image/png') return blob
  const image = await loadImage(blob)
  const width = image.naturalWidth || 1600
  const height = image.naturalHeight || Math.round(width * 0.75)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Conversione non riuscita.')
  context.drawImage(image, 0, 0, width, height)
  return new Promise((resolve, reject) => {
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('Conversione non riuscita.'))), 'image/png')
  })
}

/**
 * Copia negli appunti l'immagine a risoluzione piena. Il ClipboardItem riceve la promessa
 * subito, dentro il gesto dell'utente: WebKit rifiuta la scrittura se arriva dopo un await.
 */
export async function copyImageToClipboard(src: string): Promise<void> {
  if (
    typeof window.ClipboardItem !== 'function' ||
    typeof navigator === 'undefined' ||
    typeof navigator.clipboard?.write !== 'function'
  ) {
    throw new Error('Copia delle immagini non supportata qui.')
  }
  const item = new window.ClipboardItem({ 'image/png': fetchAsPng(src) })
  await navigator.clipboard.write([item])
}
