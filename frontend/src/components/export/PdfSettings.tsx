import { Bookmark, Undo2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import type { PdfPreview } from '@/api/pdfPreview'
import { CountInput } from '@/components/CountInput'
import { PanelChoice, PanelRange, PanelRow, PanelSection, PanelSelect, PanelSwitch, ScreenSettings } from '@/components/shell/ScreenSettings'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { usePreference } from '@/lib/preferences'
import { PDF_FONTS, PDF_MARGIN_MAX, PDF_MARGIN_MIN, PDF_QR_PREFERENCE, type PdfImages, type PdfOptions } from '@/lib/pdfOptions'

const MARGIN_FIELDS = [['margin_top', 'Sopra'], ['margin_bottom', 'Sotto'], ['margin_left', 'Sinistra'], ['margin_right', 'Destra']] as const

/** Un margine in millimetri: si applica appena il numero è valido, altrimenti torna com'era uscendo. */
function MarginField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const inRange = (text: string) => text !== '' && Number(text) >= PDF_MARGIN_MIN && Number(text) <= PDF_MARGIN_MAX
  // Il margine può cambiare anche dal foglio o con «Ripristina» mentre il campo ha ancora il cursore.
  const text = draft !== null && (!inRange(draft) || Number(draft) === value) ? draft : String(value)
  const valid = inRange(text)
  return (
    <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
      {label}
      <CountInput value={text} invalid={!valid} aria-label={`Margine ${label.toLowerCase()} in millimetri`} className="h-8 w-16 text-right text-body text-foreground"
        onChange={(next) => {
          setDraft(next)
          if (inRange(next)) onChange(Number(next))
        }} onBlur={() => setDraft(null)} />
    </label>
  )
}

/** Pannello del PDF: lezioni scelte, pagina, testo, contenuto e immagini tolte. */
export function PdfSettings({ options, images, preview, lessons, canReset, canSaveDefaults, onOptions, onImages, onReset, onSaveDefaults, onClose }: {
  options: PdfOptions
  images: PdfImages
  preview: PdfPreview | null
  /** Elenco delle lezioni da esportare, se sono più di una. */
  lessons?: ReactNode
  canReset: boolean
  canSaveDefaults: boolean
  onOptions: (change: Partial<PdfOptions>) => void
  onImages: (images: PdfImages) => void
  onReset: () => void
  onSaveDefaults: () => void
  onClose: () => void
}) {
  const [qr, setQr] = usePreference(PDF_QR_PREFERENCE, true)
  const fonts = PDF_FONTS.filter((font) => !preview || font.id === options.font || preview.fonts.includes(font.id))
  const removed = (preview?.images ?? []).filter((image) => images[image.key]?.off)
  const moved = Object.values(images).some((place) => !place.off)
  const put = (key: string) => {
    const next = { ...images }
    delete next[key]
    onImages(next)
  }
  return (
    <ScreenSettings title="Impostazioni del PDF" testId="pdf-settings" interactive onClose={onClose} onReset={canReset ? onReset : undefined}>
      {lessons}
      <PanelSection title="Pagina">
        <PanelChoice label="Formato" value={options.format} options={[['A4', 'A4'], ['A5', 'A5'], ['Letter', 'Lettera']]} onChange={(format) => onOptions({ format })} />
        <PanelRow setting="Margini">
          <span>Margini (mm)</span>
          <div className="grid grid-cols-2 gap-x-5 gap-y-2">
            {MARGIN_FIELDS.map(([key, label]) => <MarginField key={key} label={label} value={options[key]} onChange={(value) => onOptions({ [key]: value })} />)}
          </div>
        </PanelRow>
        <PanelSwitch id="pdf-section-break" label="Ogni sezione su una pagina nuova" checked={options.section_break} onChange={(section_break) => onOptions({ section_break })} />
        <PanelSwitch id="pdf-page-numbers" label="Numeri di pagina" checked={options.page_numbers} onChange={(page_numbers) => onOptions({ page_numbers })} />
      </PanelSection>
      <PanelSection title="Testo">
        <PanelSelect id="pdf-font" label="Font" value={options.font} options={fonts.map((font) => [font.id, font.label] as const)} onChange={(font) => onOptions({ font })} />
        <PanelRange id="pdf-size" label="Dimensione" min={7} max={20} step={0.5} value={options.size} text={`${String(options.size).replace('.', ',')} pt`} onChange={(size) => onOptions({ size })} />
        <PanelRange id="pdf-line" label="Interlinea" min={1} max={2.4} step={0.05} value={options.line} text={options.line.toFixed(2).replace('.', ',')} onChange={(line) => onOptions({ line })} />
        <PanelSwitch id="pdf-justify" label="Giustificato" checked={options.justify} onChange={(justify) => onOptions({ justify })} />
        <PanelSwitch id="pdf-timecodes" label="Minuti accanto ai titoli" checked={options.timecodes} onChange={(timecodes) => onOptions({ timecodes })} />
      </PanelSection>
      <PanelSection title="Immagini">
        <PanelSwitch id="pdf-images" label="Immagini" info="Trascina un'immagine sul foglio per spostarla; con un clic compaiono i comandi per allinearla, ingrandirla o toglierla." checked={options.images} onChange={(on) => onOptions({ images: on })} />
        <PanelSwitch id="pdf-captions" label="Didascalie" checked={options.captions} disabled={!options.images} onChange={(captions) => onOptions({ captions })} />
        {moved && <PanelRow><Button variant="outline" size="sm" onClick={() => onImages(Object.fromEntries(Object.entries(images).filter(([, place]) => place.off)))}><Undo2 aria-hidden />Rimetti tutte al loro posto</Button></PanelRow>}
        {removed.length > 0 && (
          <PanelRow>
            <span className="text-meta text-muted-foreground">Tolte dal PDF</span>
            <ul className="flex flex-col" data-testid="pdf-removed-images">
              {removed.map((image) => (
                <li key={image.key} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{image.label}</span>
                  <IconButton label={`Rimetti nel PDF: ${image.label}`} icon={Undo2} onClick={() => put(image.key)} />
                </li>
              ))}
            </ul>
          </PanelRow>
        )}
      </PanelSection>
      <PanelSection title="Altro">
        <PanelSwitch id="pdf-qr" label="Logo e QR di RT" checked={qr} onChange={setQr} />
      </PanelSection>
      {canSaveDefaults && <PanelRow className="pt-5"><Button variant="outline" size="sm" className="w-full" onClick={onSaveDefaults}><Bookmark aria-hidden />Usa come predefinite</Button></PanelRow>}
    </ScreenSettings>
  )
}
