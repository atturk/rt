import { AudioLines, Compass, FileText, FolderInput, Image as ImageIcon, Images, ListRestart, Mic, Paperclip, Play, Plus, RotateCw, ShieldCheck } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import type { ArchiveLookup } from '@/api/archive'
import type { MediaSource, SourceItem, SourceKind, UnitMedia } from '@/api/sources'
import { ExtractOptions, NotaControl, OptionGroup, PagesOptions, ReliabilityOptions, UseOptions } from '@/components/sources/SourceControls'
import { SourcePreview } from '@/components/sources/SourcePreview'
import type { PendingMark } from '@/components/sources/pageMarks'
import { createPdfSession } from '@/lib/pdf'
import { sourceReasons } from '@/lib/sourceDefaults'
import { Alert } from '@/components/ui/alert'
import { IconButton } from '@/components/ui/icon-button'
import { LinkMenuButton } from '@/components/ui/menu'
import { Modal } from '@/components/ui/modal'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { rebuildPhaseCount, type RebuildMode } from '@/lib/rebuild'

function SourceThumb({ source }: { source: SourceItem }) {
  const Icon = source.tipo === 'audio' ? AudioLines : source.tipo === 'appunti' ? FileText : /\.(jpe?g|png|heic|webp)$/i.test(source.file) ? ImageIcon : Paperclip
  return (
    <div className="flex w-[72px] flex-col items-center gap-1 text-center" data-testid="rebuild-source" data-new={!source.usata}>
      <div className={cn('relative grid h-14 w-full place-items-center rounded-lg border bg-card', !source.usata && 'border-primary')}>
        <Icon className="size-5 text-muted-foreground" aria-hidden />
        {!source.usata && (
          <span className="absolute -right-1.5 -top-2 rounded bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground">nuova</span>
        )}
      </div>
      <span className="w-full truncate text-meta text-muted-foreground" title={source.nome}>{source.nome}</span>
    </div>
  )
}

function Choice({ pressed, disabled, tip, icon, label, onClick, testId }: {
  pressed: boolean; disabled?: boolean; tip: string; icon: ReactNode; label: string; onClick: () => void; testId: string
}) {
  return (
    <Tooltip content={tip}>
      {(trigger) => (
        <button
          type="button"
          {...trigger}
          aria-pressed={pressed}
          aria-disabled={disabled || undefined}
          data-testid={testId}
          onClick={disabled ? undefined : onClick}
          className={cn(
            'flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-xl border bg-card px-2 py-2.5 text-center text-meta transition-colors focus-visible:outline-2 focus-visible:outline-ring [&_svg]:size-5',
            pressed ? 'border-primary bg-primary/10 font-semibold text-foreground' : 'hover:bg-muted',
            disabled && 'cursor-not-allowed opacity-40 hover:bg-card',
          )}
        >
          {icon}
          {label}
        </button>
      )}
    </Tooltip>
  )
}

export type RebuildExtras = { unitMedia: boolean; mediaSources: MediaSource[] | null }

type MediaChoice = Omit<MediaSource, 'chiave'>
const MEDIA_DEFAULTS: MediaChoice = { estrai: 'immagini', uso: 'contesto', affidabilita: 'normale', pagine: null }

function unitsLabel(units: string[]) {
  return units.length > 2 ? `${units.slice(0, 2).join(', ')}…` : units.join(', ')
}

function UnitBadge({ units }: { units: string[] }) {
  return (
    <Tooltip content={`L'avevi messa ${units.length > 1 ? 'nelle unità' : "nell'unità"} ${units.join(', ')}`}>
      {(trigger) => (
        <span {...trigger} tabIndex={0} data-testid="page-unit"
          className="rounded bg-link px-1 text-[10px] font-semibold leading-4 text-background shadow-xs">
          {unitsLabel(units)}
        </span>
      )}
    </Tooltip>
  )
}

/** «Usa come fonti»: i documenti e le immagini dell'arricchimento con le opzioni di «Aggiungi fonte». */
function MediaSourcesSection({ media, choices, onChange, hasAudio }: {
  media: UnitMedia
  choices: Record<string, MediaChoice>
  onChange: (key: string, choice: MediaChoice) => void
  hasAudio: boolean
}) {
  const items = useMemo(() => [
    ...media.documenti.map((d) => ({ key: d.impronta, name: d.nome, doc: d })),
    ...media.immagini.map((i) => ({ key: i.chiave, name: i.nome, doc: null })),
  ], [media])
  const [current, setCurrent] = useState(items[0]?.key ?? '')
  const [pending, setPending] = useState<PendingMark | null>(null)
  const [broken, setBroken] = useState<Set<string>>(new Set())
  const pdfSession = useMemo(() => createPdfSession(), [])
  useEffect(() => () => pdfSession.destroyAll(), [pdfSession])
  const item = items.find((i) => i.key === current) ?? items[0]
  if (!item) return null
  // Il file non è sul computer: le pagine vengono dall'archivio (data fissa = anteprima stabile).
  const previewFile = item.doc ? new File([], item.doc.nome, { lastModified: 0 }) : null
  const choice = choices[item.key] ?? MEDIA_DEFAULTS
  const set = (patch: Partial<MediaChoice>) => onChange(item.key, { ...choice, ...patch })
  const reasons = sourceReasons({ name: item.name, options: { estrai: choice.estrai ?? 'immagini' }, hasAudio, isGuide: false })
  const doc = item.doc
  const total = doc?.pagine_totali ?? null
  const badges = Object.fromEntries((doc?.pagine ?? []).map((p) => [p.pagina, <UnitBadge key={p.pagina} units={p.unita} />]))
  const facts = doc ? { entry: { impronta: doc.impronta, pagine_totali: total, usate: [], da_continuare: null } as ArchiveLookup, pagine_totali: total, estrai: null } : undefined
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-dashed border-amber-500/50" data-testid="media-sources">
      <div className="flex items-center gap-2 px-3 pt-2.5 text-meta font-semibold text-amber-600 dark:text-amber-300">
        <FolderInput className="size-4" aria-hidden />
        Dall'arricchimento
      </div>
      <div className="flex flex-wrap gap-2.5 p-3">
        {items.map((entry) => (
          <button
            key={entry.key}
            type="button"
            aria-pressed={entry.key === item.key}
            onClick={() => { setCurrent(entry.key); setPending(null) }}
            data-testid="media-source-item"
            className="flex w-[72px] flex-col items-center gap-1 text-center"
          >
            <span className={cn('grid h-14 w-full place-items-center overflow-hidden rounded-lg border bg-card',
              entry.key === item.key && 'border-2 border-primary')}>
              {entry.doc && !broken.has(entry.key) ? (
                <img src={`/api/v1/archive/${entry.doc.impronta}/pages/1/thumb.webp`} alt="" className="h-full w-full object-cover"
                  onError={() => setBroken((prev) => new Set(prev).add(entry.key))} />
              ) : entry.doc ? (
                <FileText className="size-5 text-muted-foreground" aria-hidden />
              ) : (
                <ImageIcon className="size-5 text-muted-foreground" aria-hidden />
              )}
            </span>
            <span className="w-full truncate text-meta text-muted-foreground" title={entry.name}>{entry.name}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3 border-t px-3 py-3">
        <OptionGroup caption="Cosa usare">
          <ExtractOptions value={choice.estrai ?? 'immagini'} onChange={(estrai) => set({ estrai })} unavailable={reasons.extract} />
        </OptionGroup>
        <OptionGroup caption="Come usarla">
          <UseOptions value={choice.uso ?? 'contesto'} onChange={(uso) => set({ uso })} unavailable={reasons.use} off={reasons.off} />
        </OptionGroup>
        <OptionGroup caption="Affidabilità">
          <ReliabilityOptions value={choice.affidabilita ?? 'normale'} onChange={(affidabilita) => set({ affidabilita })} />
        </OptionGroup>
        {doc && (total ?? 0) > 1 && (
          <OptionGroup caption="Pagine">
            <PagesOptions value={choice.pagine} total={total} onChange={(pagine) => { set({ pagine }); setPending(null) }} />
          </OptionGroup>
        )}
      </div>
      <div className="border-t px-3 py-3">
        <NotaControl value={choice.nota ?? ''} onChange={(nota) => set({ nota })} />
      </div>
      {doc && previewFile && (
        <SourcePreview
          key={doc.impronta}
          file={previewFile}
          selectedCount={1}
          facts={facts}
          factsLoading={false}
          pdfSession={pdfSession}
          pagine={choice.pagine}
          pending={pending}
          onChangeRange={(pagine, mark) => { set({ pagine }); setPending(mark) }}
          archiveOnly
          badges={badges}
        />
      )}
    </div>
  )
}

/**
 * «Rifai la lezione…»: un solo punto per rifare la lezione come nuova versione, nello stile di
 * Nuova lezione. Le fonti aggiunte da qui entrano subito nell'elenco (come «Aggiungi fonte») e
 * la prima scelta diventa «Aggiorna con le nuove fonti» (Estendi).
 */
export function RebuildDialog({
  sources, freshSources, rebuildOnly, reingestUnavailable, statuses, withReview, onWithReview,
  comment, unitMedia, onAddSource, onClose, onStart,
}: {
  sources: SourceItem[]
  freshSources: boolean
  rebuildOnly: boolean
  reingestUnavailable: string | null
  statuses: Record<string, string>
  withReview: boolean
  onWithReview: (value: boolean) => void
  comment: string
  unitMedia?: UnitMedia
  onAddSource: (kind: SourceKind) => void
  onClose: () => void
  onStart: (mode: RebuildMode, comment: string, extras: RebuildExtras) => void
}) {
  const [mode, setMode] = useState<RebuildMode>(rebuildOnly ? 'all' : 'missing')
  const [draft, setDraft] = useState(comment)
  const count = rebuildPhaseCount(mode, withReview, statuses, freshSources)
  const nothing = mode === 'missing' && count === 0
  const [contextOn, setContextOn] = useState(true)
  const [asSources, setAsSources] = useState(false)
  const [choices, setChoices] = useState<Record<string, MediaChoice>>({})
  const mediaCount = Object.values(unitMedia?.unita ?? {}).reduce((a, b) => a + b, 0)
    + Object.values(unitMedia?.macro ?? {}).reduce((a, b) => a + b, 0)
  const mediaUnits = [...Object.keys(unitMedia?.macro ?? {}), ...Object.keys(unitMedia?.unita ?? {})]
  const panelItems = (unitMedia?.documenti.length ?? 0) + (unitMedia?.immagini.length ?? 0)
  const sourcesOn = asSources && mode === 'zero' && panelItems > 0
  // Una scaletta nuova cambia le unità dietro gli stessi numeri: bussola e stati ripartono da zero.
  // Con fonti nuove le «fasi mancanti» estendono la scaletta: le unità di prima restano, e con loro la bussola.
  const newOutline = mode !== 'missing' || (!freshSources && statuses.outline !== 'VALID')
  const rewrites = mode !== 'missing' || freshSources || statuses.rewrite !== 'VALID'
  const contextReason = sourcesOn ? 'Le immagini entrano già come fonti'
    : mediaCount === 0 ? 'Usa come contesto: nessuna immagine messa nelle unità'
    : !rewrites ? 'Usa come contesto: la scelta non rifà la rielaborazione' : null
  const sourcesReason = panelItems === 0 ? "Usa come fonti: nessun documento nell'arricchimento"
    : mode !== 'zero' ? 'Usa come fonti: solo con «Tutto da capo»' : null
  const start = () => onStart(mode, draft, {
    unitMedia: contextReason ? true : contextOn,
    mediaSources: sourcesOn && unitMedia ? [
      ...unitMedia.documenti.map((d) => ({ chiave: d.impronta, ...MEDIA_DEFAULTS, ...choices[d.impronta] })),
      ...unitMedia.immagini.map((i) => {
        const { pagine: _pages, ...rest } = { ...MEDIA_DEFAULTS, ...choices[i.chiave] }
        return { chiave: i.chiave, ...rest }
      }),
    ] : null,
  })

  return (
    <Modal open onClose={onClose} title="Rifai la lezione" testId="rebuild-dialog" className="w-[min(520px,calc(100vw-32px))]">
      <div className="mt-3 flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap gap-2.5 rounded-xl border border-dashed p-3">
          {sources.map((source) => <SourceThumb key={source.id} source={source} />)}
          {sourcesOn && unitMedia && [...unitMedia.documenti.map((d) => ({ key: d.impronta, name: d.nome })),
            ...unitMedia.immagini.map((i) => ({ key: i.chiave, name: i.nome }))].map((entry) => (
            <div key={entry.key} className="flex w-[72px] flex-col items-center gap-1 text-center" data-testid="rebuild-media-source">
              <div className="relative grid h-14 w-full place-items-center rounded-lg border border-amber-500/70 bg-card">
                <FileText className="size-5 text-muted-foreground" aria-hidden />
                <span className="absolute -right-1.5 -top-2 grid size-4 place-items-center rounded bg-amber-500 text-background" title="Dall'arricchimento">
                  <FolderInput className="size-3" aria-hidden />
                </span>
              </div>
              <span className="w-full truncate text-meta text-muted-foreground" title={entry.name}>{entry.name}</span>
            </div>
          ))}
          <div className="flex w-[72px] flex-col items-center gap-1 text-center">
            <LinkMenuButton
              testId="rebuild-add-source"
              icon={Plus}
              label="Aggiungi documenti"
              buttonClassName="h-14 w-[72px] rounded-lg border border-dashed"
              items={[
                { label: 'Parte di registrazione', icon: Mic, onSelect: () => onAddSource('audio') },
                { label: 'Appunti', icon: FileText, onSelect: () => onAddSource('appunti') },
                { label: 'Materiali (PDF, slide, foto)', icon: Paperclip, onSelect: () => onAddSource('materiale') },
              ]}
            />
          </div>
        </div>

        <div role="group" aria-label="Cosa rifare" className="grid grid-cols-3 gap-2">
          <Choice
            testId="rebuild-mode-missing"
            pressed={mode === 'missing'}
            disabled={rebuildOnly}
            tip={rebuildOnly ? 'Ordine o fonte principale cambiati: serve «Tutte le fasi»'
              : freshSources ? 'Rifà solo le unità toccate dalle fonti nuove' : 'Fa solo le fasi da fare o da aggiornare'}
            icon={<Play aria-hidden />}
            label={freshSources ? 'Aggiorna con le nuove fonti' : 'Solo le fasi mancanti'}
            onClick={() => setMode('missing')}
          />
          <Choice
            testId="rebuild-mode-all"
            pressed={mode === 'all'}
            tip="Rifà scaletta, rielaborazione e documento anche se aggiornati"
            icon={<RotateCw aria-hidden />}
            label="Tutte le fasi"
            onClick={() => setMode('all')}
          />
          <Choice
            testId="rebuild-mode-zero"
            pressed={mode === 'zero'}
            disabled={!!reingestUnavailable}
            tip={reingestUnavailable ?? 'Rifà anche trascrizione e lettura dei documenti'}
            icon={<ListRestart aria-hidden />}
            label="Tutto da capo"
            onClick={() => setMode('zero')}
          />
        </div>

        {newOutline && (
          <Tooltip content="Con una scaletta nuova previsioni, sessione e stati delle unità ripartono da zero. Restano nella versione di prima: ripristinandola tornano anche loro.">
            {(trigger) => (
              <Alert {...trigger} tone="warning" className="flex items-center gap-2 py-2 text-meta" data-testid="rebuild-study-reset">
                <Compass className="size-4 shrink-0" aria-hidden />
                Bussola e stati delle unità ripartono da zero
              </Alert>
            )}
          </Tooltip>
        )}

        {sourcesOn && unitMedia && (
          <MediaSourcesSection
            media={unitMedia}
            choices={choices}
            onChange={(key, choice) => setChoices((prev) => ({ ...prev, [key]: choice }))}
            hasAudio={sources.some((s) => s.tipo === 'audio')}
          />
        )}

        <details className="rounded-xl border px-3 py-2 text-meta" open={!!comment}>
          <summary className="cursor-pointer text-muted-foreground">Commento per l'IA (facoltativo)</summary>
          <Textarea
            aria-label="Commento per l'IA"
            rows={2}
            className="mt-2 p-2 text-meta"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </details>

        <div className="flex items-center justify-between pt-1">
          <IconButton
            label="Crea la nuova versione"
            icon={Play}
            variant="solid"
            side="top"
            className="h-11 w-14 rounded-xl [&_svg]:size-5"
            unavailable={nothing ? 'Niente da fare: tutte le fasi sono aggiornate' : null}
            onClick={start}
            data-testid="rebuild-start"
          />
          <div className="flex items-center gap-1.5">
            <span className="text-meta tabular-nums text-muted-foreground" data-testid="rebuild-count">
              {count} {count === 1 ? 'fase' : 'fasi'}
            </span>
            <IconButton
              label={sourcesOn ? `Usa come fonti: ${panelItems} ${panelItems === 1 ? 'documento' : 'documenti'} dell'arricchimento` : "Usa come fonti i documenti dell'arricchimento"}
              icon={FolderInput}
              side="top"
              active={sourcesOn}
              aria-pressed={sourcesOn}
              unavailable={sourcesReason}
              onClick={() => setAsSources(!asSources)}
              data-testid="rebuild-as-sources"
            />
            <IconButton
              label={contextOn ? `Usa come contesto: ${mediaCount} ${mediaCount === 1 ? 'immagine' : 'immagini'} in ${mediaUnits.join(', ')}` : 'Usa come contesto le immagini messe nelle unità'}
              icon={Images}
              side="top"
              active={!contextReason && contextOn}
              aria-pressed={!contextReason && contextOn}
              unavailable={contextReason}
              onClick={() => setContextOn(!contextOn)}
              data-testid="rebuild-unit-media"
            />
            <IconButton
              label="Includi la Verifica"
              icon={ShieldCheck}
              side="top"
              active={withReview}
              aria-pressed={withReview}
              onClick={() => onWithReview(!withReview)}
              data-testid="rebuild-with-review"
            />
          </div>
        </div>
      </div>
    </Modal>
  )
}
