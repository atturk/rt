import type { Schemas } from '@/api/client'

export type PdfOptions = Required<Schemas['PdfOptions']>
export type PdfImagePlace = Schemas['PdfImagePlace']
export type PdfImages = Record<string, PdfImagePlace>

export const PDF_OPTIONS_PREFERENCE = 'pdf.opzioni'
/** Aspetto da cui si riparte e di «Salva tutti con impostazioni predefinite». */
export const PDF_DEFAULTS_PREFERENCE = 'pdf.predefinite'
export const PDF_QR_PREFERENCE = 'pdf.qr-sito'
export const pdfImagesPreference = (lessonId: number) => `pdf.immagini.${lessonId}`

/** L'impaginazione di sempre (gli stessi predefiniti di PdfOptions in rt/api/schemas.py). */
export const PDF_DEFAULTS: PdfOptions = {
  format: 'A4', margin_top: 20, margin_right: 18, margin_bottom: 18, margin_left: 18,
  font: 'predefinito', size: 10.5, line: 1.5, justify: true, section_break: false,
  images: true, captions: true, timecodes: true, page_numbers: true,
}

export const PDF_FORMATS = { A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4] } as const
export const PDF_MARGIN_MIN = 5
export const PDF_MARGIN_MAX = 60
export const PDF_IMAGE_WIDTH_MIN = 15

const SANS = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'

/** id, nome, caratteri del testo, caratteri dei titoli, font da cercare sul computer che crea il PDF. */
export const PDF_FONTS: readonly { id: string; label: string; text: string; heading: string; needs?: string }[] = [
  { id: 'predefinito', label: 'Con grazie', text: 'serif', heading: SANS },
  { id: 'sistema', label: 'Senza grazie', text: SANS, heading: SANS },
  { id: 'georgia', label: 'Georgia', text: 'Georgia, serif', heading: 'Georgia, serif', needs: 'Georgia' },
  { id: 'palatino', label: 'Palatino', text: 'Palatino, "Palatino Linotype", serif', heading: 'Palatino, "Palatino Linotype", serif', needs: 'Palatino' },
  { id: 'avenir', label: 'Avenir Next', text: `"Avenir Next", ${SANS}`, heading: `"Avenir Next", ${SANS}`, needs: 'Avenir Next' },
  { id: 'seravek', label: 'Seravek', text: `Seravek, ${SANS}`, heading: `Seravek, ${SANS}`, needs: 'Seravek' },
  { id: 'dislessia', label: 'OpenDyslexic', text: `OpenDyslexic, ${SANS}`, heading: `OpenDyslexic, ${SANS}` },
]

/** Opzioni salvate, con i predefiniti al posto di quello che manca. */
export function pdfOptions(saved: unknown): PdfOptions {
  return { ...PDF_DEFAULTS, ...(saved && typeof saved === 'object' ? saved as Partial<PdfOptions> : {}) }
}

const round = (value: number) => Math.round(value * 100) / 100

/** Foglio di stile della pagina di stampa. Titoli e didascalie seguono la dimensione del testo. */
export function printCss(o: PdfOptions): string {
  const pt = (value: number) => `${round(value * o.size / PDF_DEFAULTS.size)}pt`
  const font = PDF_FONTS.find((f) => f.id === o.font) ?? PDF_FONTS[0]
  const [width, height] = PDF_FORMATS[o.format]
  const margins = `${o.margin_top}mm ${o.margin_right}mm ${o.margin_bottom}mm ${o.margin_left}mm`
  const textWidth = width - o.margin_left - o.margin_right
  // Un'immagine scelta a mano può riempire la pagina, lasciando posto alla didascalia.
  const placedHeight = Math.max(20, height - o.margin_top - o.margin_bottom - (o.captions ? 20 : 4))
  return `
@page { size: ${o.format}; margin: ${margins}; }
:root, :root.dark { color-scheme: light !important; background: #ffffff !important; }
body { margin: 0; background: #ffffff; }
.print-page {
  font-family: ${font.text}; font-size: ${pt(PDF_DEFAULTS.size)}; line-height: ${o.line};
  text-align: ${o.justify ? 'justify' : 'left'}; hyphens: ${o.justify ? 'auto' : 'manual'}; color: #111827; background: #ffffff;
  box-sizing: border-box; max-width: ${textWidth}mm; margin: 0 auto; padding: ${margins};
}
@media print { .print-page { max-width: none; padding: 0; margin: 0; } }
.print-header { font-family: ${SANS}; font-size: ${pt(9)}; color: #6b7280; margin-bottom: 2mm; text-align: left; }
.print-rt-stamp { display: none; }
.print-rt-qr {
  display: flex; flex-direction: row-reverse; align-items: flex-start; gap: 2mm;
  color: #6b7280; text-decoration: none; break-inside: avoid;
}
.print-rt-qr svg { width: 14mm; height: 14mm; display: block; flex: none; }
.print-rt-qr-label {
  display: flex; flex-direction: column; align-items: flex-end; font-family: ${SANS};
  font-size: 6.5pt; line-height: 1.25; text-align: right; white-space: nowrap;
}
.print-rt-qr-url { color: #111827; font-weight: 600; }
.print-title {
  font-family: ${font.heading}; font-size: ${pt(19)}; font-weight: 700; line-height: 1.25;
  text-wrap: wrap; margin-top: 0; margin-bottom: 6mm; text-align: left;
}
.print-content h2 {
  font-family: ${font.heading}; font-size: ${pt(14)}; font-weight: 700; break-after: avoid; clear: both;
  margin-top: 1.4em; margin-bottom: 0.4em; text-align: left;
}
.print-content h2.print-section-break { break-before: page; margin-top: 0; }
.print-content h3 {
  font-family: ${font.heading}; font-size: ${pt(11.5)}; font-weight: 700; break-after: avoid;
  margin-top: 1.2em; margin-bottom: 0.3em; text-align: left;
}
.print-content p { margin-top: 0; margin-bottom: 0.8em; }
.print-page ul { list-style: disc; padding-left: 1.4em; margin-top: 0.4em; margin-bottom: 0.8em; }
.print-page ol { list-style: decimal; padding-left: 1.4em; margin-top: 0.4em; margin-bottom: 0.8em; }
.print-page li { margin-bottom: 0.25em; }
.print-page ul ul, .print-page ol ul { list-style: circle; }
/* Accanto a un'immagine messa di lato la tabella si stringe; sotto il 55% della riga scende. */
.print-content .rt-table-wrap { display: flow-root; min-width: 55%; margin: 0.4em 0 1em; }
.print-content table { width: 100%; border-collapse: collapse; font-size: 0.92em; line-height: 1.4; text-align: left; hyphens: manual; }
.print-content :is(th, td) { padding: 0.35em 0.6em; border: 0.25mm solid #d1d5db; vertical-align: top; overflow-wrap: anywhere; }
.print-content th { font-weight: 700; background: #f3f4f6; }
.print-content thead { display: table-header-group; }
.print-content tr { break-inside: avoid; }
.print-timecode {
  font-family: ${SANS}; font-size: ${pt(8.5)}; font-weight: 400; color: #6b7280; margin-left: 0.4em;
  ${o.timecodes ? '' : 'display: none;'}
}
.print-content img { max-width: 100%; height: auto; break-inside: avoid; }
.pdf-image-grid { margin: 4mm 0; width: 100%; }
.pdf-image-grid.pdf-grid-single { display: flex; justify-content: center; }
.pdf-image-grid.pdf-grid-single .pdf-image-card { width: calc(50% - 2.5mm); max-width: 85mm; break-inside: avoid; }
.pdf-image-grid.pdf-grid-multi { display: grid; grid-template-columns: repeat(2, 1fr); column-gap: 5mm; row-gap: 4mm; }
.pdf-image-card { margin: 0; break-inside: avoid; display: flex; flex-direction: column; align-items: center; }
.pdf-card-last-odd { grid-column: 1 / -1; justify-self: center; width: calc(50% - 2.5mm); }
.pdf-img {
  max-height: 95mm; object-fit: contain; border: 1px solid #e5e7eb; border-radius: 1.2mm;
  display: block; width: 100%; box-sizing: border-box;
}
.pdf-image-caption {
  font-family: ${SANS}; font-size: ${pt(8.5)}; color: #111827; text-align: center; margin-top: 2mm;
  display: ${o.captions ? 'flex' : 'none'}; flex-direction: column; align-items: center; gap: 0.5mm;
}
.pdf-image-title { display: block; line-height: 1.3; }
.pdf-image-ref { display: block; font-size: ${pt(7.5)}; color: #6b7280; line-height: 1.2; }
.pdf-placed { margin: 3mm auto 4mm; }
.pdf-placed[data-side="left"] { float: left; margin: 1mm 5mm 3mm 0; }
.pdf-placed[data-side="right"] { float: right; margin: 1mm 0 3mm 5mm; }
.pdf-placed .pdf-img { max-height: ${placedHeight}mm; }
.pdf-mark { color: inherit; text-decoration: none; }
.pdf-mark-image { display: block; width: 100%; }
`
}
