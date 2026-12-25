import { Check, Loader2, Plus, Sparkles } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { api, errorMessage, unwrap } from '@/api/client'
import { useDismissNotice } from '@/api/documentEdit'
import {
  decisionCatalogItems,
  useAssignAllPhases,
  useAssignPhase,
  useConnectionCatalog,
  useCostEstimate,
  useSaveTranscription,
  type CatalogModel,
  type Settings,
} from '@/api/settings'
import { useOpenNewLesson } from '@/components/shell/newLesson'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { SecretInput } from '@/components/ui/secret-input'
import { Tooltip } from '@/components/ui/tooltip'
import { localImpl } from '@/lib/sttEngine'
import { cn } from '@/lib/utils'
import { SettingsDisclosure, SettingsInfoButton, SettingsRow, SettingsSelect as Select } from './ui'
import { NewConnectionForm, PhaseRows } from './models'
import { CloudPanel } from './cloud'
import { useCloudStatus } from '@/api/cloud'
import { useComponents, useDownloadComponent } from '@/api/components'
import { ComponentActions, ComponentProgressDetails } from './components'

/** Configurazione guidata del primo avvio (RT4-F5): ogni passo salva subito sul backend e
 * il passo corrente sta nell'URL, così una ricarica riprende da dove si era. */

const STEPS = ['Connessione', 'Modello', 'Pronto'] as const
const OPTIONAL_JOBS = new Set(['image_description', 'enrichment_image', 'enrichment_judge', 'study_chat'])
/** Fasi che la configurazione guidata non mostra: si impostano solo dalle impostazioni dei modelli. */
const WIZARD_HIDDEN_JOBS = new Set(['enrichment_judge'])

function stepDone(settings: Settings, index: number): boolean {
  switch (index) {
    case 0:
      return settings.connections.length > 0
    case 1: {
      const required = settings.phases.filter((p) => !OPTIONAL_JOBS.has(p.job))
      return required.length > 0 && required.every((p) => !!p.model)
    }
    default:
      return false
  }
}

export function SetupWizard({ settings }: { settings: Settings }) {
  const [params, setParams] = useSearchParams()
  const requested = Number(params.get('passo') ?? '1')
  const step = Math.min(Math.max(1, Number.isFinite(requested) ? requested : 1), STEPS.length)
  const go = (n: number) => setParams({ passo: String(n) })
  const next = () => go(step + 1)
  const navigate = useNavigate()
  const dismiss = useDismissNotice()
  // Senza connessioni ogni pagina porta qui (setup_required): "Configura dopo" lo spegne.
  const markCompleted = () => {
    if (!settings.notices.dismissed.includes('setup_wizard')) {
      dismiss.mutate('setup_wizard')
    }
  }
  // Lasciare la schermata «Pronto» in qualunque modo (barra laterale, link, indietro) chiude la configurazione:
  // lo fa la pagina stessa all'uscita, così il Layout non carica le impostazioni a ogni avvio.
  const leavingReady = useRef<() => void>(() => {})
  useEffect(() => { leavingReady.current = () => { if (step === STEPS.length) markCompleted() } })
  useEffect(() => () => leavingReady.current(), [])
  const later = () => {
    if (!settings.notices.dismissed.includes('setup_wizard')) {
      dismiss.mutate('setup_wizard', { onSettled: () => void navigate('/') })
    } else {
      void navigate('/')
    }
  }
  const existingNames = settings.connections.map((c) => c.name)

  return (
    <section className="mx-auto flex max-w-2xl flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-heading font-bold tracking-tight">Configurazione guidata</h1>
        </div>
        {step < STEPS.length ? (
          <Button variant="ghost" size="sm" onClick={later} disabled={dismiss.isPending} className="text-link hover:underline">
            Configura dopo
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={later} disabled={dismiss.isPending} className="text-link hover:underline">
            Vai alle lezioni
          </Button>
        )}
      </div>
      <ol className="flex flex-wrap gap-2 text-meta" aria-label="Passi">
        {STEPS.map((label, i) => {
          const done = stepDone(settings, i)
          const active = step === i + 1
          return (
            <li key={label}>
              <button
                type="button"
                onClick={() => go(i + 1)}
                aria-current={active ? 'step' : undefined}
                className={cn(
                  'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 transition-colors cursor-pointer disabled:opacity-50',
                  active ? 'border-foreground font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span
                  className={cn(
                    'inline-flex size-5 items-center justify-center rounded-full text-[11px] font-semibold',
                    done
                      ? 'bg-success-soft text-success'
                      : active
                        ? 'bg-foreground text-background'
                        : 'bg-muted text-muted-foreground',
                  )}
                >
                  {done ? <Check className="size-3.5" aria-label="completato" /> : <span>{i + 1}</span>}
                </span>
                {label}
              </button>
            </li>
          )
        })}
      </ol>

      <Card className="p-6">
        {step === 1 && (
          <div className="flex flex-col gap-4">
            <header className="flex flex-col gap-1">
              <h2 className="text-heading font-semibold tracking-tight">Collega un servizio di IA</h2>
              <p className="text-body text-muted-foreground">
                RT usa un servizio di intelligenza artificiale per rielaborare e verificare le lezioni. Lo paghi tu, a consumo, con la tua chiave.
              </p>
            </header>
            {settings.connections.length > 0 ? (
              <>
                <p className="text-body">
                  Connessioni già configurate: <strong>{settings.connections.map((c) => c.name).join(', ')}</strong>. Puoi aggiungerne
                  un'altra o continuare.
                </p>
                <div>
                  <Button className="h-11 px-6" onClick={next}>Continua</Button>
                </div>
                <div className="rounded-lg border">
                  <SettingsDisclosure label="Aggiungi un'altra connessione">
                    <NewConnectionForm variant="wizard" existingNames={existingNames} onCreated={() => go(2)} submitLabel="Continua" />
                  </SettingsDisclosure>
                </div>
              </>
            ) : (
              <ConnectionChoice existingNames={existingNames} onByok={() => go(2)} onCloud={() => go(3)} />
            )}
          </div>
        )}
        {step === 2 && <ModelsStep settings={settings} onBack={() => go(1)} onDone={next} />}
        {step === 3 && <ProntoStep settings={settings} onComplete={markCompleted} />}
      </Card>

      <WizardTranscriptionCard settings={settings} />
    </section>
  )
}

/** Primo avvio senza connessioni: modalità facilitata (abbonamento RT Cloud, niente chiavi né
 * modelli) oppure BYOK con la propria chiave. Senza RT Cloud pubblicato resta solo il BYOK. */
function ConnectionChoice({
  existingNames,
  onByok,
  onCloud,
}: {
  existingNames: string[]
  onByok: () => void
  onCloud: () => void
}) {
  const cloud = useCloudStatus()
  const [mode, setMode] = useState<'cloud' | 'byok' | null>(null)
  const byok = (
    <>
      <div className="rounded-lg border border-success/30 bg-success-soft p-3.5 text-body text-foreground" data-testid="connection-explainer">
        <strong>Connessione</strong> = il servizio che usi, per esempio OpenRouter.{' '}
        <strong>Chiave API</strong> = il codice personale che quel servizio ti dà. Una connessione può avere più chiavi: RT le usa a turno e passa alla successiva se una finisce il credito o raggiunge i limiti.
      </div>
      <NewConnectionForm variant="wizard" existingNames={existingNames} onCreated={onByok} submitLabel="Continua" />
    </>
  )
  if (!cloud.data?.available) return byok
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">Come usare l'IA</legend>
        <label className="flex items-start gap-2 text-body">
          <input type="radio" name="wizard-ai-mode" className="mt-1 size-4 accent-current" checked={mode === 'cloud'} onChange={() => setMode('cloud')} />
          <span><strong>Facilitata</strong>: un abbonamento mensile, niente chiavi API né modelli da scegliere.</span>
        </label>
        <label className="flex items-start gap-2 text-body">
          <input type="radio" name="wizard-ai-mode" className="mt-1 size-4 accent-current" checked={mode === 'byok'} onChange={() => setMode('byok')} />
          <span><strong>Con la mia chiave</strong>: usi il tuo account OpenRouter o di un altro provider e scegli i modelli.</span>
        </label>
      </fieldset>
      {mode === 'cloud' && <CloudPanel onSynced={onCloud} />}
      {mode === 'byok' && byok}
    </div>
  )
}

function formatTokenPrice(price: number | null | undefined): string | null {
  if (price == null || !Number.isFinite(price)) return null
  const formatted = price >= 10 ? price.toFixed(2) : Number(price.toFixed(4)).toString()
  return `$${formatted} / M token`
}

function ModelCombobox({
  id,
  ariaLabel,
  items,
  value,
  selectedModel,
  onInputChange,
  onSelect,
  freeField = false,
  loading = false,
  disabled = false,
  placeholder = 'Cerca o scegli un modello…',
}: {
  id: string
  ariaLabel?: string
  items: CatalogModel[]
  value: string
  selectedModel: string
  onInputChange: (text: string) => void
  onSelect: (modelId: string) => void
  freeField?: boolean
  loading?: boolean
  disabled?: boolean
  placeholder?: string
}) {
  const listboxId = useId()
  const [open, setOpen] = useState(false)
  const [typing, setTyping] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const query = typing ? value.trim().toLowerCase() : ''
  const filtered = items
    .filter((item) => !query || item.id.toLowerCase().includes(query) || item.name.toLowerCase().includes(query))
    .slice(0, 50)
  const clampedActive = filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : -1

  function choose(modelId: string) {
    onSelect(modelId)
    setTyping(false)
    setOpen(false)
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIndex(0)
      } else if (filtered.length > 0) {
        setActiveIndex((i) => (i + 1) % filtered.length)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIndex(Math.max(0, filtered.length - 1))
      } else if (filtered.length > 0) {
        setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length)
      }
    } else if (e.key === 'Enter') {
      if (open && clampedActive >= 0 && filtered[clampedActive]) {
        e.preventDefault()
        choose(filtered[clampedActive].id)
      } else if (freeField && value.trim()) {
        e.preventDefault()
        choose(value.trim())
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault()
        setOpen(false)
      }
    }
  }

  return (
    <div
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false)
          setTyping(false)
        }
      }}
    >
      <Input
        id={id}
        role="combobox"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={open && clampedActive >= 0 ? `${listboxId}-opt-${clampedActive}` : undefined}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className="h-11 w-full"
        value={value}
        disabled={disabled}
        placeholder={loading ? 'Carico i modelli…' : placeholder}
        onFocus={() => {
          if (disabled) return
          setOpen(true)
          setActiveIndex(0)
        }}
        onClick={() => {
          if (!disabled) setOpen(true)
        }}
        onChange={(e) => {
          setTyping(true)
          setOpen(true)
          setActiveIndex(0)
          onInputChange(e.target.value)
        }}
        onKeyDown={handleKeyDown}
      />
      {open && (
        <ul
          id={listboxId}
          role="listbox"
          className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border bg-card p-1 shadow-panel"
        >
          {loading && filtered.length === 0 && (
            <li className="px-3 py-2 text-meta text-muted-foreground">Caricamento elenco modelli…</li>
          )}
          {!loading && filtered.length === 0 && (
            <li className="px-3 py-2 text-meta text-muted-foreground">
              {freeField ? 'Nessun modello in elenco: premi Invio o Continua per usare questo ID.' : 'Nessun modello trovato.'}
            </li>
          )}
          {filtered.map((item, idx) => {
            const isActive = idx === clampedActive
            const isSelected = item.id === selectedModel
            const priceLabel = formatTokenPrice(item.prompt_price)
            return (
              <li
                key={item.id}
                id={`${listboxId}-opt-${idx}`}
                role="option"
                aria-selected={isSelected || isActive}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => choose(item.id)}
                className={cn(
                  'flex cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-2 text-body',
                  isActive ? 'bg-muted text-foreground' : 'hover:bg-muted/60',
                )}
              >
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="truncate font-medium">{item.name}</span>
                  {item.name !== item.id && <span className="truncate text-meta text-muted-foreground">{item.id}</span>}
                  {item.recommended && <Badge tone="success">Consigliato</Badge>}
                </span>
                {priceLabel && <span className="shrink-0 text-meta tabular-nums text-muted-foreground">{priceLabel}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** Il modello decisionale conta come impostato solo se la sua credenziale ha una chiave OpenRouter:
 * il modello predefinito (Jev) c'è sempre nella configurazione, anche senza chiave. */
function decisionModelInUse(settings: Settings, classifier?: { model?: string | null; credential?: string | null }): string | null {
  const model = classifier?.model?.trim()
  const credential = classifier?.credential?.trim().toLowerCase()
  if (!model || !credential) return null
  const keys = settings.connections.filter((c) => c.provider === 'openrouter').flatMap((c) => c.credentials).filter((c) => c.set)
  const usable = keys.some((c) => c.name.toLowerCase() === credential) || (credential === 'openrouter' && keys.length > 0)
  return usable ? model : null
}

type OptionalJobKey = 'image_description' | 'enrichment_image' | 'classifier'

const OPTIONAL_MODEL_ROWS: ReadonlyArray<{ job: OptionalJobKey; label: string; info: string }> = [
  {
    job: 'image_description',
    label: 'Descrizione immagini',
    info: 'Serve solo per leggere foto e pagine dei PDF. Se non lo imposti, quando caricherai immagini RT ti porterà qui per sceglierlo.',
  },
  {
    job: 'enrichment_image',
    label: 'Generazione immagini',
    info: "Serve solo per creare immagini nell'arricchimento. Se non lo imposti, RT te lo chiederà quando serve.",
  },
  {
    job: 'classifier',
    label: 'Modello decisionale',
    info: "Serve per collocare le immagini guardandole, per l'arricchimento e per il classificatore. Se non lo imposti, RT colloca le immagini dal testo.",
  },
]

type WizardEngine = 'local' | 'custom'

const WIZARD_ENGINE_LABEL: Record<WizardEngine, string> = {
  local: 'RT',
  custom: 'Server personalizzato',
}

function WizardTranscriptionCard({ settings, autoDownload = true }: { settings: Settings; autoDownload?: boolean }) {
  const components = useComponents()
  const download = useDownloadComponent()
  const save = useSaveTranscription()
  const startedRef = useRef<Set<string>>(new Set())

  const t = settings.transcription
  const savedEngine: WizardEngine = t.engine === 'custom' ? 'custom' : 'local'
  const [selectedEngine, setSelectedEngine] = useState<WizardEngine | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [baseUrl, setBaseUrl] = useState(t.base_url ?? '')
  const [model, setModel] = useState(t.model ?? '')
  const [apiKey, setApiKey] = useState('')

  const activeEngine = selectedEngine ?? savedEngine

  const items = Array.isArray(components.data) ? components.data : []
  const targetId =
    activeEngine === 'custom'
      ? null
      : localImpl(t) === 'macparakeet'
        ? 'macparakeet'
        : 'transcription'
  const comp = targetId ? items.find((c) => c.id === targetId) : undefined

  useEffect(() => {
    if (
      autoDownload &&
      comp &&
      comp.available &&
      comp.state === 'not_downloaded' &&
      !startedRef.current.has(comp.id) &&
      !download.isPending
    ) {
      startedRef.current.add(comp.id)
      download.mutate(comp.id)
    }
  }, [autoDownload, comp, download])

  const availableEngines: WizardEngine[] = ['local', 'custom']

  function handleEnginePick(next: WizardEngine) {
    setSelectedEngine(next)
    if (next === 'custom') return
    save.mutate(
      { engine: next, base_url: baseUrl.trim(), model: model.trim(), api_key: null },
      {
        onSuccess: () => {
          setSelectedEngine(null)
        },
      },
    )
  }

  function handleSaveCustom() {
    save.mutate(
      { engine: 'custom', base_url: baseUrl.trim(), model: model.trim(), api_key: apiKey.trim() || null },
      {
        onSuccess: () => {
          setApiKey('')
          setSelectedEngine(null)
          setPickerOpen(false)
        },
      },
    )
  }

  if (!comp && activeEngine !== 'custom' && items.length === 0) return null

  return (
    <section
      className="rounded-lg border bg-card"
      aria-label="Trascrizione"
      data-testid="wizard-transcription-download"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <span className="text-body font-medium text-foreground">Trascrizione</span>
        <button
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          className="text-meta font-medium text-link hover:underline cursor-pointer"
        >
          {pickerOpen ? 'Chiudi' : 'Usa un server personalizzato'}
        </button>
      </div>

      <div className="flex flex-col gap-3 px-4 py-3">
        {pickerOpen && (
          <div className="flex flex-col gap-2.5 rounded-md bg-muted/30 p-3">
            <div role="radiogroup" aria-label="Motore di trascrizione" className="flex flex-col gap-2">
              {availableEngines.map((eng) => (
                <label key={eng} className="flex cursor-pointer items-start gap-2 text-meta text-foreground">
                  <input
                    type="radio"
                    name="wizard-stt-engine"
                    value={eng}
                    checked={activeEngine === eng}
                    disabled={save.isPending}
                    onChange={() => handleEnginePick(eng)}
                    className="mt-0.5 size-3.5 shrink-0 accent-primary"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span>
                      {WIZARD_ENGINE_LABEL[eng]}
                      {eng === 'local' ? ' · consigliato' : ''}
                    </span>
                    {eng === 'local' && (
                      <span className="text-muted-foreground">
                        Basato su Parakeet di NVIDIA, adattato da RT per questo computer. Funziona senza internet.
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
            {activeEngine === 'custom' && (
              <div className="flex flex-col gap-2 border-t pt-2.5">
                <Input
                  aria-label="Base URL del server"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://localhost:8000/v1"
                />
                <Input
                  aria-label="Modello del server"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="whisper-1"
                />
                <SecretInput
                  aria-label="Chiave API del server (facoltativa)"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={t.api_key_set ? 'Chiave già salvata (lascia vuoto)' : 'Chiave API (facoltativa)'}
                />
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    disabled={save.isPending || !baseUrl.trim() || !model.trim()}
                    onClick={handleSaveCustom}
                  >
                    Salva server
                  </Button>
                </div>
              </div>
            )}
            {save.isError && <Alert tone="danger">{errorMessage(save.error)}</Alert>}
          </div>
        )}

        {activeEngine === 'custom' ? (
          <div className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
            <span>
              Server personalizzato
              {t.base_url ? ` · ${t.base_url}` : ' · configura indirizzo e modello'}
            </span>
          </div>
        ) : comp ? (
          comp.state === 'ready' ? (
            <div className="flex items-center gap-2 text-meta">
              <span className="font-semibold text-success">✓</span>
              <span>{comp.name} pronto</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 flex flex-col gap-1">
                <span className="text-body font-medium text-foreground">{comp.name}</span>
                <ComponentProgressDetails component={comp} />
              </div>
              <ComponentActions component={comp} allowDelete={false} />
            </div>
          )
        ) : null}
      </div>
    </section>
  )
}

function ensureModelOption(items: CatalogModel[], modelId: string | null | undefined): CatalogModel[] {
  const clean = modelId?.trim()
  if (!clean || items.some((item) => item.id === clean)) return items
  return [
    ...items,
    {
      id: clean,
      name: clean,
      prompt_price: null,
      completion_price: null,
      recommended: false,
      recommended_rank: null,
      input_modalities: null,
      output_modalities: null,
    },
  ]
}

function OptionalModelRow({
  row,
  connection,
  savedModel,
  isEditing,
  disabled = false,
  disabledReason,
  saving = false,
  error = null,
  onToggle,
  onClose,
  onAssign,
}: {
  row: (typeof OPTIONAL_MODEL_ROWS)[number]
  connection: Settings['connections'][number] | undefined
  savedModel: string | null
  isEditing: boolean
  disabled?: boolean
  disabledReason?: string
  saving?: boolean
  error?: string | null
  onToggle: () => void
  onClose: () => void
  onAssign: (modelId: string) => void
}) {
  const isDecision = row.job === 'classifier'
  const [optInput, setOptInput] = useState(savedModel ?? '')
  const [optSelected, setOptSelected] = useState(savedModel ?? '')
  const rowCatalog = useConnectionCatalog(isEditing && !disabled ? connection?.name : undefined, row.job)
  const rowFallback = isDecision || rowCatalog.isError || Boolean(rowCatalog.data?.fallback)
  const baseItems: CatalogModel[] = isDecision
    ? decisionCatalogItems(rowCatalog.data?.items, savedModel)
    : rowCatalog.data?.items?.length
      ? rowCatalog.data.items
      : rowFallback
        ? (connection?.models ?? []).map((id) => ({
            id,
            name: id,
            prompt_price: null,
            completion_price: null,
            recommended: false,
            recommended_rank: null,
            input_modalities: null,
            output_modalities: null,
          }))
        : []
  const rowItems = isDecision ? baseItems : ensureModelOption(baseItems, savedModel)

  const actionButton = (
    <button
      type="button"
      disabled={disabled || saving}
      onClick={() => {
        if (disabled) return
        setOptInput(savedModel ?? '')
        setOptSelected(savedModel ?? '')
        onToggle()
      }}
      className={cn(
        'font-medium',
        disabled ? 'cursor-not-allowed text-muted-foreground opacity-60' : 'cursor-pointer text-link hover:underline',
      )}
    >
      {savedModel ? (isEditing ? 'Chiudi' : 'Cambia') : isEditing ? 'Chiudi' : 'Aggiungi'}
    </button>
  )

  return (
    <div
      className="flex flex-col gap-2 px-4 py-3"
      data-testid={`optional-model-${row.job}`}
      data-disabled={disabled ? 'true' : undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-body font-medium text-foreground">
          {row.label}
          <SettingsInfoButton label={row.label} info={row.info} />
        </span>
        <div className="flex items-center gap-2 text-meta">
          {disabled && disabledReason ? (
            <Tooltip content={disabledReason}>
              {(tooltipProps) => (
                <span
                  {...tooltipProps}
                  tabIndex={0}
                  aria-disabled="true"
                  className="inline-flex cursor-not-allowed items-center gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {savedModel ? (
                    <span className="font-medium text-muted-foreground">{savedModel}</span>
                  ) : (
                    <span className="text-muted-foreground">Non impostato ·</span>
                  )}
                  {actionButton}
                </span>
              )}
            </Tooltip>
          ) : savedModel ? (
            <>
              <span className="font-medium text-foreground">{savedModel}</span>
              {actionButton}
            </>
          ) : (
            <>
              <span className="text-muted-foreground">Non impostato ·</span>
              {actionButton}
            </>
          )}
        </div>
      </div>
      {isEditing && !disabled && (
        <>
          <ModelCombobox
            id={`wizard-optional-${row.job}`}
            ariaLabel={`Modello per ${row.label}`}
            items={rowItems}
            value={optInput}
            selectedModel={optSelected}
            freeField={rowFallback}
            loading={rowCatalog.isPending}
            disabled={saving}
            onInputChange={(text) => {
              setOptInput(text)
              if (text !== optSelected) setOptSelected('')
            }}
            onSelect={(modelId) => {
              setOptInput(modelId)
              setOptSelected(modelId)
              onAssign(modelId)
              if (!isDecision) onClose()
            }}
          />
          {saving && (
            <p className="inline-flex items-center gap-1.5 text-meta text-muted-foreground" role="status">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              Verifica…
            </p>
          )}
          {error && <Alert tone="danger">{error}</Alert>}
        </>
      )}
    </div>
  )
}

function ModelsStep({ settings, onBack, onDone }: { settings: Settings; onBack: () => void; onDone: () => void }) {
  const [params, setParams] = useSearchParams()
  const [perPhase, setPerPhase] = useState(params.get('modelli') === 'per-fase')
  const queryClient = useQueryClient()
  const assignAll = useAssignAllPhases()
  const assignOptional = useAssignPhase()
  const classifierQuery = useQuery({
    queryKey: ['classifier-settings'],
    queryFn: () => unwrap(api.GET('/api/v1/settings/classifier')),
  })
  const [classifierSaving, setClassifierSaving] = useState(false)
  const [classifierError, setClassifierError] = useState<string | null>(null)

  const firstAssigned = settings.phases.find((p) => p.connection && !OPTIONAL_JOBS.has(p.job)) ?? null
  const [connection, setConnection] = useState(firstAssigned?.connection ?? settings.connections[0]?.name ?? '')
  const selectedConn = settings.connections.find((c) => c.name === connection) ?? settings.connections[0]
  // Il modello decisionale chiama l'endpoint decisions di OpenRouter con una chiave della connessione.
  const decisionCredential = selectedConn?.provider === 'openrouter'
    ? selectedConn.credentials.find((c) => c.set)?.name ?? null
    : null
  const isOpenRouter = decisionCredential !== null

  const initialModel = firstAssigned?.model ?? ''
  const [inputValue, setInputValue] = useState(initialModel)
  const [selectedModel, setSelectedModel] = useState(initialModel)
  const [useForAll, setUseForAll] = useState(true)

  const [editingOptional, setEditingOptional] = useState<OptionalJobKey | null>(null)

  const catalog = useConnectionCatalog(selectedConn?.name)
  const fallbackMode = catalog.isError || Boolean(catalog.data?.fallback)
  const baseCatalogItems: CatalogModel[] = catalog.data?.items?.length
    ? catalog.data.items
    : (selectedConn?.models ?? []).map((id) => ({
        id,
        name: id,
        prompt_price: null,
        completion_price: null,
        recommended: false,
        recommended_rank: null,
        input_modalities: null,
        output_modalities: null,
      }))
  const catalogItems = ensureModelOption(baseCatalogItems, initialModel)

  const effectiveMainModel = fallbackMode ? inputValue.trim() : selectedModel
  const selectedCatalogItem = catalogItems.find((m) => m.id === effectiveMainModel)
  const estimate = useCostEstimate(
    selectedConn?.provider,
    effectiveMainModel || undefined,
    selectedCatalogItem?.prompt_price,
    selectedCatalogItem?.completion_price,
  )

  function setMode(next: boolean) {
    setPerPhase(next)
    const updated = new URLSearchParams(params)
    if (next) updated.set('modelli', 'per-fase')
    else updated.delete('modelli')
    setParams(updated, { replace: true })
  }

  function handleConnectionChange(nextConn: string) {
    setConnection(nextConn)
    setInputValue('')
    setSelectedModel('')
    setEditingOptional(null)
    setClassifierError(null)
  }

  async function saveClassifierModel(modelId: string) {
    if (!selectedConn) return
    setClassifierSaving(true)
    setClassifierError(null)
    try {
      const current = classifierQuery.data?.jobs
        ? classifierQuery.data
        : await unwrap(api.GET('/api/v1/settings/classifier'))
      await unwrap(
        api.POST('/api/v1/settings/classifier/probe', {
          body: {
            mode: 'manual',
            model: modelId,
            credential: decisionCredential ?? selectedConn.name,
            base_url: current.base_url ?? null,
            timeout_seconds: current.timeout_seconds ?? 30,
            request_type: 'choice',
            threshold: 0.8,
            with_image: false,
          },
        }),
      )
      const saved = await unwrap(
        api.PUT('/api/v1/settings/classifier', {
          body: {
            ...current,
            model: modelId,
            credential: decisionCredential ?? selectedConn.name,
          },
        }),
      )
      queryClient.setQueryData(['classifier-settings'], saved)
      void queryClient.invalidateQueries({ queryKey: ['decision-model'] })
      setEditingOptional(null)
    } catch (err) {
      setClassifierError(errorMessage(err))
    } finally {
      setClassifierSaving(false)
    }
  }

  function handleContinue() {
    if (!selectedConn) return
    if (useForAll && effectiveMainModel) {
      // Il Controllo visivo resta spento: si accende solo scegliendogli un modello in Impostazioni → Modelli.
      const jobs = settings.phases.filter((p) => !['image_description', 'enrichment_image', 'enrichment_judge'].includes(p.job)).map((p) => p.job)
      assignAll.mutate({ jobs, connection: selectedConn.name, model: effectiveMainModel }, { onSuccess: onDone })
      return
    }
    if (stepDone(settings, 1)) {
      onDone()
    }
  }

  if (settings.connections.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <Alert tone="warning">Crea prima una connessione nel passo precedente.</Alert>
        <div>
          <Button variant="outline" className="h-11" onClick={onBack}>
            Indietro
          </Button>
        </div>
      </div>
    )
  }

  const canContinue = useForAll ? Boolean(effectiveMainModel) : stepDone(settings, 1)
  const mutationError = assignAll.isError
    ? errorMessage(assignAll.error)
    : assignOptional.isError
      ? errorMessage(assignOptional.error)
      : null

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h2 className="text-heading font-semibold tracking-tight">Scegli il modello</h2>
        <p className="text-body text-muted-foreground">
          Ne basta uno: RT lo usa per tutte le fasi di elaborazione. Puoi cambiarlo quando vuoi dalle Impostazioni.
        </p>
      </header>

      {settings.connections.length > 1 && (
        <div className="rounded-lg border">
          <SettingsRow
            label="Connessione"
            htmlFor="wizard-connection"
            control={
              <Select id="wizard-connection" className="w-full @sm:w-60" value={connection} onChange={(e) => handleConnectionChange(e.target.value)}>
                {settings.connections.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </Select>
            }
          />
        </div>
      )}

      <div className="flex flex-col gap-2">
        <label htmlFor="wizard-main-model" className="text-body font-medium text-foreground">
          Modello principale <span className="text-danger" aria-hidden>*</span>
        </label>
        <ModelCombobox
          id="wizard-main-model"
          items={catalogItems}
          value={inputValue}
          selectedModel={selectedModel}
          freeField={fallbackMode}
          loading={catalog.isPending}
          onInputChange={(text) => {
            setInputValue(text)
            if (text !== selectedModel) setSelectedModel('')
          }}
          onSelect={(modelId) => {
            setInputValue(modelId)
            setSelectedModel(modelId)
          }}
        />
        {fallbackMode && (
          <p className="text-meta text-muted-foreground">
            Elenco online non disponibile: puoi scegliere tra i modelli già noti o inserire un identificativo manualmente.
          </p>
        )}
        {effectiveMainModel && estimate.data?.cost_eur != null && (
          <p className="text-meta text-muted-foreground" data-testid="wizard-cost-estimate">
            Costo stimato per una lezione di 90 minuti: <strong className="font-semibold text-foreground">{estimate.data.formatted}</strong>
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex items-center gap-2 text-body cursor-pointer">
          <input
            type="checkbox"
            className="size-4 accent-current"
            checked={useForAll}
            onChange={(e) => setUseForAll(e.target.checked)}
          />
          Usa questo modello per tutte le fasi
        </label>
        <button
          type="button"
          onClick={() => setMode(!perPhase)}
          className="text-meta font-medium text-link hover:underline cursor-pointer"
        >
          Personalizza per fase
        </button>
      </div>

      {perPhase && (
        <div className="rounded-lg border">
          <PhaseRows settings={settings} hideJobs={WIZARD_HIDDEN_JOBS} showTemperature={false} />
        </div>
      )}

      <section className="rounded-lg border bg-muted/20" aria-label="Modelli facoltativi">
        <div className="border-b px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          FACOLTATIVI · puoi aggiungerli anche dopo
        </div>
        <div className="divide-y divide-border/60">
          {OPTIONAL_MODEL_ROWS.map((row) => {
            const isClassifier = row.job === 'classifier'
            const phase = isClassifier ? undefined : settings.phases.find((p) => p.job === row.job)
            const savedModel = isClassifier
              ? decisionModelInUse(settings, classifierQuery.data)
              : (phase?.model ?? null)
            const isEditing = editingOptional === row.job
            const disabled = isClassifier && !isOpenRouter
            return (
              <OptionalModelRow
                key={row.job}
                row={row}
                connection={selectedConn}
                savedModel={savedModel}
                isEditing={isEditing}
                disabled={disabled}
                disabledReason={disabled ? 'Serve una connessione OpenRouter' : undefined}
                saving={isClassifier ? classifierSaving : false}
                error={isClassifier ? classifierError : null}
                onToggle={() => {
                  if (isClassifier) setClassifierError(null)
                  setEditingOptional(isEditing ? null : row.job)
                }}
                onClose={() => {
                  if (isClassifier) setClassifierError(null)
                  setEditingOptional(null)
                }}
                onAssign={(modelId) => {
                  if (!selectedConn) return
                  if (isClassifier) {
                    void saveClassifierModel(modelId)
                  } else {
                    assignOptional.mutate({ job: row.job, connection: selectedConn.name, model: modelId, batch: false })
                  }
                }}
              />
            )
          })}
        </div>
      </section>

      {mutationError && <Alert tone="danger">{mutationError}</Alert>}

      <div className="flex items-center justify-between gap-3 pt-1">
        <Button type="button" variant="outline" className="h-11" onClick={onBack}>
          Indietro
        </Button>
        <Button
          type="button"
          className="h-11 px-6"
          disabled={!canContinue || assignAll.isPending || assignOptional.isPending}
          onClick={handleContinue}
        >
          Continua
        </Button>
      </div>
    </div>
  )
}

/** Browser per i PDF e convertitore delle presentazioni: RT li scarica da solo all'avvio, qui se ne vede l'avanzamento. */
function WizardOptionalComponentsCard() {
  const components = useComponents()
  const items = Array.isArray(components.data) ? components.data : []
  const optional = items.filter((c) => (c.id === 'libreoffice' || c.id === 'browser') && c.available)
  if (optional.length === 0) return null

  return (
    <section
      className="rounded-lg border bg-card"
      aria-label="Altri componenti"
      data-testid="wizard-optional-components"
    >
      <div className="flex flex-col gap-0.5 border-b px-4 py-2.5">
        <span className="text-body font-medium text-foreground">Altri componenti</span>
        <span className="text-meta text-muted-foreground">
          RT li scarica da solo, uno dopo l'altro: servono per i PDF e per le slide delle presentazioni.
        </span>
      </div>
      <div className="divide-y divide-border/60">
        {optional.map((comp) => (
          <div
            key={comp.id}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            data-testid={`wizard-optional-${comp.id}`}
          >
            <div className="min-w-0 flex-1 flex flex-col gap-1">
              <span className="text-body font-medium text-foreground">{comp.name}</span>
              {comp.state === 'ready' ? (
                <span className="text-meta text-success">✓ Pronto</span>
              ) : (
                <ComponentProgressDetails component={comp} />
              )}
            </div>
            <ComponentActions component={comp} allowDelete={false} />
          </div>
        ))}
      </div>
    </section>
  )
}

function ProntoStep({ settings, onComplete }: { settings: Settings; onComplete: () => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const openNewLesson = useOpenNewLesson()
  const components = useComponents()
  const classifierQuery = useQuery({
    queryKey: ['classifier-settings'],
    queryFn: () => unwrap(api.GET('/api/v1/settings/classifier')),
  })
  const [importing, setImporting] = useState(false)
  const [sampleError, setSampleError] = useState<string | null>(null)

  const conn = settings.connections[0]
  const keyCount = conn?.credentials.length ?? 0
  const mainPhase = settings.phases.find((p) => p.model && !OPTIONAL_JOBS.has(p.job)) ?? settings.phases.find((p) => p.model)
  const imageDescPhase = settings.phases.find((p) => p.job === 'image_description')
  const classifierModel = decisionModelInUse(settings, classifierQuery.data)

  const compItems = Array.isArray(components.data) ? components.data : []
  const sttImpl = localImpl(settings.transcription)
  const sttCompId = sttImpl === 'macparakeet' ? 'macparakeet' : 'transcription'
  const sttComp = settings.transcription.engine === 'custom' ? undefined : compItems.find((c) => c.id === sttCompId)
  const transcriptionUnavailable = settings.transcription.engine !== 'custom' && Boolean(sttComp && !sttComp.available)

  async function handleSample() {
    setImporting(true)
    setSampleError(null)
    try {
      const res = await unwrap(api.POST('/api/v1/lessons/sample'))
      onComplete()
      void queryClient.invalidateQueries({ queryKey: ['lessons'] })
      if (res && typeof res === 'object' && 'lesson_id' in res && res.lesson_id != null) {
        void navigate(`/lezioni/${res.lesson_id}`)
      } else {
        void navigate('/')
      }
    } catch (err) {
      setSampleError(errorMessage(err))
      setImporting(false)
    }
  }

  function handleNewLesson() {
    onComplete()
    void navigate('/')
    openNewLesson()
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col items-center gap-2 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-success-soft text-success" aria-hidden>
          <Check className="size-6" />
        </div>
        <h2 className="text-heading font-semibold tracking-tight">RT è pronto</h2>
        <p className="text-body text-muted-foreground">Ora prova a creare la tua prima lezione.</p>
      </header>

      {transcriptionUnavailable && sttComp && (
        <Alert tone="warning" data-testid="wizard-transcription-unavailable">
          Trascrizione audio non disponibile su questo computer
          {sttComp.unavailable_reason ? `: ${sttComp.unavailable_reason}` : '.'} Puoi usare un server personalizzato
          qui sotto oppure creare lezioni da appunti e PDF.
        </Alert>
      )}

      {sampleError && <Alert tone="danger">{sampleError}</Alert>}

      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => void handleSample()}
          disabled={importing}
          className="flex flex-col items-start gap-1.5 rounded-lg bg-primary p-4 text-left text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 text-body font-semibold">
            {importing ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
            Prova la lezione di esempio
          </span>
          <span className="text-meta opacity-90">
            Una guida rapida a RT dentro una lezione vera. Gratis, nessuna elaborazione.
          </span>
        </button>

        <button
          type="button"
          onClick={handleNewLesson}
          disabled={importing}
          className="flex flex-col items-start gap-1.5 rounded-lg border bg-card p-4 text-left text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50 cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 text-body font-semibold">
            <Plus className="size-4" aria-hidden />
            Crea la tua prima lezione
          </span>
          <span className="text-meta text-muted-foreground">
            Carica la registrazione e, se li hai, slide, PDF o foto della lavagna.
          </span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed p-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body font-medium text-foreground">Usi Telegram?</span>
            <Badge>FACOLTATIVO</Badge>
          </div>
          <p className="text-meta text-muted-foreground">Ricevi gli avvisi di RT sul telefono.</p>
        </div>
        <Link
          to="/impostazioni/telegram/collega"
          state={{ from: '/impostazioni/configurazione?passo=3' }}
          className="inline-flex h-11 items-center rounded-md border bg-card px-4 text-body font-medium text-foreground hover:bg-muted"
        >
          Collega Telegram →
        </Link>
      </div>

      <WizardOptionalComponentsCard />

      <ul className="flex flex-col gap-1.5 rounded-lg bg-muted/30 px-4 py-3 text-meta" data-testid="wizard-summary">
        <li className="flex items-center gap-2">
          <span className={conn ? 'text-success font-semibold' : 'text-muted-foreground'}>{conn ? '✓' : '–'}</span>
          {' '}
          <span>
            Connessione —{' '}
            {conn ? `${conn.name} · ${keyCount} ${keyCount === 1 ? 'chiave' : 'chiavi'}` : 'Non configurata'}
          </span>
        </li>
        <li className="flex items-center gap-2">
          <span className={mainPhase?.model ? 'text-success font-semibold' : 'text-muted-foreground'}>
            {mainPhase?.model ? '✓' : '–'}
          </span>
          {' '}
          <span>Modello — {mainPhase?.model ?? 'Non impostato'}</span>
        </li>
        {(settings.transcription.engine === 'custom' || sttComp) && (
          <li className="flex items-center gap-2">
            <span
              className={
                settings.transcription.engine === 'custom' || sttComp?.state === 'ready'
                  ? 'text-success font-semibold'
                  : transcriptionUnavailable || sttComp?.state === 'error'
                    ? 'text-warning font-semibold'
                    : 'text-muted-foreground'
              }
            >
              {settings.transcription.engine === 'custom' || sttComp?.state === 'ready'
                ? '✓'
                : transcriptionUnavailable || sttComp?.state === 'error'
                  ? '!'
                  : '–'}
            </span>
            {' '}
            <span>
              Trascrizione —{' '}
              {settings.transcription.engine === 'custom'
                ? 'Server personalizzato'
                : transcriptionUnavailable
                  ? 'Non disponibile'
                  : sttComp?.state === 'ready'
                    ? `${sttComp.name} pronto`
                    : sttComp?.state === 'error'
                      ? 'Errore nel download'
                      : sttComp?.state === 'downloading'
                        ? 'Download in corso…'
                        : 'Non ancora scaricata'}
            </span>
          </li>
        )}
        <li className="flex items-center gap-2">
          <span className={imageDescPhase?.model ? 'text-success font-semibold' : 'text-muted-foreground'}>
            {imageDescPhase?.model ? '✓' : '–'}
          </span>
          {' '}
          <span>
            {imageDescPhase?.model ? (
              `Immagini — ${imageDescPhase.model}`
            ) : (
              <>
                Immagini (facoltativo) —{' '}
                <Link to="/impostazioni/modelli" className="font-medium text-link hover:underline">
                  Aggiungi
                </Link>
              </>
            )}
          </span>
        </li>
        <li className="flex items-center gap-2">
          <span className={classifierModel ? 'text-success font-semibold' : 'text-muted-foreground'}>
            {classifierModel ? '✓' : '–'}
          </span>
          {' '}
          <span>
            Modello decisionale (facoltativo) — {classifierModel ?? 'non impostato'}
          </span>
        </li>
      </ul>

      <p className="text-center text-meta text-muted-foreground">
        Hai dubbi? La guida è sempre in Impostazioni › Guida. Puoi rifare questa configurazione da Impostazioni.
      </p>
    </div>
  )
}
