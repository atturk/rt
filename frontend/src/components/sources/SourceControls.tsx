import { Brackets, Files, FileText, Image, Shield, StickyNote } from 'lucide-react'
import { useId, useState, type ReactNode, type SVGProps } from 'react'

import { textOnly, type Extraction, type SourceOptions } from '@/api/archive'
import { IconButton } from '@/components/ui/icon-button'
import { EXTRACTIONS, USES, isImageName, type Reasons, type Uso } from '@/lib/sourceDefaults'
import { cn } from '@/lib/utils'
import { formatRanges, mergeRanges, pageCount, parseRanges, rangeLabel, rangesProblem, type PageRange } from './pageMarks'

const USE_HINTS: Record<Uso, string> = {
  guida: 'Guida: fonte principale',
  contesto: 'Contesto: arricchisce la fonte principale',
  integra: 'Integra: può aggiungere unità',
}

/** Gruppo di opzioni con didascalia di una parola sopra. */
export function OptionGroup({
  caption,
  children,
  className,
}: {
  caption: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-start gap-1', className)}>
      <span className="text-[10px] leading-none uppercase tracking-wide text-muted-foreground">
        {caption}
      </span>
      {children}
    </div>
  )
}

/** Gruppo di pulsanti a icona come il selettore della vista del calendario. */
export function Segmented({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cn('flex items-center gap-0.5 rounded-lg bg-muted p-0.5', className)}>
      {children}
    </div>
  )
}

export function ExtractOptions({ value, onChange, unavailable = {}, className }: { value: Extraction | null; onChange: (value: Extraction) => void; unavailable?: Reasons<Extraction>; className?: string }) {
  return (
    <Segmented label="Estrai" className={className}>
      {EXTRACTIONS.map(([key, icon, label]) => (
        <IconButton key={key} icon={icon} label={label} active={value === key} aria-pressed={value === key}
          unavailable={unavailable[key]} onClick={() => onChange(key)} />
      ))}
    </Segmented>
  )
}

export function UseOptions({ value, onChange, unavailable = {}, off, className }: { value: Uso | 'misto' | null; onChange: (value: Uso) => void; unavailable?: Reasons<Uso>; off?: string | null; className?: string }) {
  return (
    <Segmented label="Uso" className={className}>
      {USES.map(([key, icon]) => (
        <IconButton key={key} icon={icon} label={USE_HINTS[key]} active={!off && value === key} aria-pressed={!off && value === key}
          unavailable={off || unavailable[key]} onClick={() => onChange(key)} />
      ))}
    </Segmented>
  )
}

/**
 * Pagine scelte come chip (un chip per intervallo) più un campo per scriverne altri a mano:
 * virgola, spazio o Invio chiudono il pezzo («7-9», «12»); anche «1-3, 7-9» incollato.
 */
export function RangesInput({
  value,
  total,
  onChange,
}: {
  value: string | number[] | null | undefined
  total: number | null
  onChange: (value: string | null) => void
}) {
  const ranges = parseRanges(value)
  const [draft, setDraft] = useState('')
  const draftRanges = parseRanges(draft)
  const problem = rangesProblem([...ranges, ...draftRanges], total)
  const commit = (text: string) => {
    const typed = parseRanges(text)
    if (typed.length === 0) {
      setDraft('')
      return
    }
    const next = mergeRanges([...ranges, ...typed])
    if (rangesProblem(next, total)) {
      setDraft(text.trim())
      return
    }
    setDraft('')
    onChange(formatRanges(next))
  }
  const remove = (index: number) => {
    const next = ranges.filter((_, i) => i !== index)
    onChange(formatRanges(next))
  }
  const summary = total ? `${pageCount(ranges)} di ${total} pagine` : undefined
  return (
    <div
      className={cn(
        'flex h-7 max-w-[16rem] min-w-[7.5rem] items-center gap-1 overflow-x-auto rounded-md border bg-card px-1 focus-within:outline-2 focus-within:outline-ring',
        problem && 'border-danger',
      )}
      title={problem ?? summary}
      data-testid="pages-ranges"
    >
      {ranges.map((range: PageRange, index) => (
        <span
          key={`${range[0]}-${range[1]}`}
          className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full bg-primary pl-2 pr-0.5 text-[11px] font-medium tabular-nums text-primary-foreground"
          data-testid="pages-chip"
        >
          {rangeLabel(range)}
          <button
            type="button"
            aria-label={`Togli pagine ${rangeLabel(range)}`}
            onClick={() => remove(index)}
            className="inline-flex size-4 items-center justify-center rounded-full hover:bg-background/40"
          >
            ×
          </button>
        </span>
      ))}
      <input
        aria-label="Pagine scelte"
        aria-invalid={problem ? true : undefined}
        inputMode="numeric"
        value={draft}
        placeholder={ranges.length ? '' : 'es. 1-3, 7'}
        onChange={(event) => {
          const text = event.target.value.replace(/[^0-9,;\s–-]/g, '')
          // Virgola o spazio dopo un pezzo completo: diventa chip.
          if (/[,;\s]$/.test(text) && parseRanges(text).length > 0) commit(text)
          else setDraft(text)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit(draft)
          } else if (event.key === 'Backspace' && draft === '' && ranges.length > 0) {
            event.preventDefault()
            remove(ranges.length - 1)
          }
        }}
        onBlur={() => commit(draft)}
        onPaste={(event) => {
          const text = event.clipboardData.getData('text')
          if (parseRanges(text).length === 0) return
          event.preventDefault()
          commit(`${draft}${text}`)
        }}
        className="h-5 min-w-10 flex-1 bg-transparent px-0.5 text-meta tabular-nums outline-none placeholder:text-muted-foreground"
      />
    </div>
  )
}

export function PagesOptions({ value, total, onChange }: { value: string | number[] | null | undefined; total: number | null; onChange: (value: string | null) => void }) {
  const ranges = parseRanges(value)
  // Tolto l'ultimo chip il campo resta aperto, vuoto, per scrivere gli intervalli da capo.
  const [typing, setTyping] = useState(false)
  const some = ranges.length > 0
  const open = some || typing
  return (
    <div className="flex items-center gap-1.5 text-meta sm:min-w-[11.25rem]">
      <Segmented label="Pagine">
        <IconButton icon={Files} label="Tutte le pagine" active={!open} aria-pressed={!open} onClick={() => { setTyping(false); onChange(null) }} />
        <IconButton
          icon={Brackets}
          label="Intervallo di pagine"
          active={open}
          aria-pressed={open}
          onClick={() => { if (!open) onChange(formatRanges([[1, total ?? 1]])) }}
        />
      </Segmented>
      {open && (
        <RangesInput
          value={value}
          total={total}
          onChange={(next) => {
            setTyping(next === null)
            onChange(next)
          }}
        />
      )}
    </div>
  )
}

function PdfIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <text x="12" y="17.5" textAnchor="middle" fontSize="6.5" fontWeight="700" fill="currentColor" stroke="none">PDF</text>
    </svg>
  )
}

/** Tre icone: PDF (e presentazioni), documento di testo, immagine. */
export function SourceFileIcon({ name, className }: { name: string; className?: string }) {
  if (isImageName(name)) return <Image className={className} aria-hidden />
  if (textOnly(name)) return <FileText className={className} aria-hidden />
  return <PdfIcon className={className} aria-hidden />
}

export type Affidabilita = 'alta' | 'normale' | 'bassa'

const SHIELD = 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'
type ShieldProps = { className?: string; 'aria-hidden'?: boolean }
const shieldSvg = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

/** Affidabilità bassa: scudo incrinato. */
export function ShieldCracked(props: ShieldProps) {
  return (
    <svg {...shieldSvg} {...props}>
      <path d={SHIELD} />
      <path d="m12.2 3.2-1.7 5 3 2.8-2.6 4 1.2 3.3" strokeWidth={1.6} />
    </svg>
  )
}

/** Affidabilità alta: scudo rinforzato, bordo doppio e stemma pieno. */
export function ShieldFortified(props: ShieldProps) {
  return (
    <svg {...shieldSvg} {...props}>
      <path d={SHIELD} strokeWidth={2.4} />
      <path d={SHIELD} transform="translate(12 12.4) scale(0.58) translate(-12 -12.4)" fill="currentColor" strokeWidth={0} />
    </svg>
  )
}

const RELIABILITIES: [Affidabilita, typeof Shield | typeof ShieldCracked, string][] = [
  ['alta', ShieldFortified, 'Affidabilità alta'],
  ['normale', Shield, 'Affidabilità normale'],
  ['bassa', ShieldCracked, 'Affidabilità bassa'],
]

export function ReliabilityOptions({
  value = 'normale',
  onChange,
  className,
}: {
  value?: Affidabilita | 'misto' | null
  onChange: (value: Affidabilita) => void
  className?: string
}) {
  const current = value === 'misto' ? null : (value ?? 'normale')
  return (
    <Segmented label="Affidabilità" className={className}>
      {RELIABILITIES.map(([key, icon, label]) => (
        <IconButton
          key={key}
          icon={icon}
          label={label}
          active={current === key}
          aria-pressed={current === key}
          onClick={() => onChange(key)}
        />
      ))}
    </Segmented>
  )
}

/** Modalità e uso in piccolo sulla miniatura. */
export function SourceBadges({ options }: { options: SourceOptions }) {
  const Mode = EXTRACTIONS.find(([key]) => key === (options.estrai ?? 'immagini'))?.[1]
  const Use = options.estrai === 'solo_immagini' ? null : USES.find(([key]) => key === (options.uso ?? 'contesto'))?.[1]
  const affidabilita = options.affidabilita
  const nota = options.nota?.trim()
  return (
    <span className="absolute right-1 bottom-1 flex gap-0.5 rounded bg-card/80 px-0.5 text-muted-foreground [&_svg]:size-3" aria-hidden={!affidabilita && !nota ? true : undefined}>
      {Mode && <Mode />}
      {Use && <Use />}
      {affidabilita === 'alta' && (
        <span title="Affidabilità alta" aria-label="Affidabilità alta" data-testid="badge-reliability-alta">
          <ShieldFortified />
        </span>
      )}
      {affidabilita === 'bassa' && (
        <span title="Affidabilità bassa" aria-label="Affidabilità bassa" data-testid="badge-reliability-bassa">
          <ShieldCracked />
        </span>
      )}
      {nota && (
        <span title="Nota per l'IA" aria-label="Nota per l'IA" data-testid="badge-note">
          <StickyNote />
        </span>
      )}
    </span>
  )
}

export function NotaControl({
  value,
  onChange,
  disabled = false,
  multiple = false,
  className,
}: {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  multiple?: boolean
  className?: string
}) {
  const id = useId()
  const isDisabled = disabled || multiple
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-meta text-muted-foreground">
        Nota per l'IA
      </label>
      <textarea
        id={id}
        rows={2}
        maxLength={1000}
        disabled={isDisabled}
        value={multiple ? '' : value}
        placeholder={multiple ? 'La nota si scrive un file alla volta' : 'Es. la slide 12 ha un errore di segno'}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-input bg-card px-2.5 py-1.5 text-body text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
      />
      {multiple && (
        <span className="text-meta text-muted-foreground">La nota si scrive un file alla volta</span>
      )}
    </div>
  )
}
