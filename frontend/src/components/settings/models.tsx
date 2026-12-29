import { ChevronRight, ExternalLink, Eye, EyeOff, FlaskConical, Loader2, Plus, ShieldAlert, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'

import { ApiError, api, errorMessage, unwrap } from '@/api/client'
import {
  useAssignPhase,
  useClearPhase,
  useConnectionCatalog,
  useCreateConnection,
  useDeleteConnection,
  useDeleteRoute,
  useRoute,
  useSaveRoute,
  useTestModel,
  useVerifyConnectionKey,
  type RouteOut,
  type Settings,
} from '@/api/settings'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { SecretInput } from '@/components/ui/secret-input'
import { Select as NativeSelect } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { PROVIDERS, ROUTE_ROLES, defaultBaseUrl, providerLabel, type Provider } from '@/lib/settings'
import { OrphanPricingTable, PricingSection, SecretsSection } from './keys'
import { useCredentialTest, type CredentialTestStatus } from './useCredentialTest'
import {
  AutoSaveStatus,
  SaveFeedback,
  SettingsGroup,
  SettingsInfoButton,
  LabelWithInfo,
  SettingsRow,
  SettingsSelect as Select,
  SettingsSwitch,
} from './ui'
import { useAutoSave } from './useAutoSave'
import { PhaseTemperature } from './phase-temperature'
import { ModelCombobox, type ModelOption } from './model-combobox'

type Connection = Settings['connections'][number]
type Phase = Settings['phases'][number]

// La sezione "Classificatore" (playground delle domande e mappatura) vive in jev-playground.tsx.
export { DecisionModelSection } from './jev-playground'

type PromptItem = {
  name: string
  label: string
  group: string
  default: string
  text: string
  customized: boolean
  default_changed: boolean
}

export function PromptEditorSection() {
  const client = useQueryClient()
  const prompts = useQuery({ queryKey: ['prompt-overrides'], queryFn: () => unwrap(api.GET('/api/v1/settings/prompts')) })
  const items: PromptItem[] = prompts.data ?? []
  const [selectedName, setSelectedName] = useState('')
  const [drafts, setDrafts] = useState<Partial<Record<string, string>>>({})
  const [confirmResetOpen, setConfirmResetOpen] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)

  const current = items.find((p) => p.name === selectedName) ?? items[0]
  const activeName = current?.name ?? ''
  const savedText = current?.text ?? ''
  const textValue = activeName ? (drafts[activeName] ?? savedText) : ''

  const groups: { group: string; items: PromptItem[] }[] = []
  const byGroup = new Map<string, PromptItem[]>()
  for (const item of items) {
    let list = byGroup.get(item.group)
    if (!list) {
      list = []
      byGroup.set(item.group, list)
      groups.push({ group: item.group, items: list })
    }
    list.push(item)
  }

  const updateCachedPrompt = (updated: PromptItem) => {
    client.setQueryData<PromptItem[]>(['prompt-overrides'], (old) =>
      old ? old.map((item) => (item.name === updated.name ? updated : item)) : old,
    )
  }

  const save = useMutation({
    mutationFn: ({ name, text }: { name: string; text: string }) =>
      unwrap(api.PUT('/api/v1/settings/prompts/{name}', { params: { path: { name } }, body: { text } })),
    onSuccess: (updated, variables) => {
      updateCachedPrompt(updated)
      setDrafts((old) => {
        if (old[variables.name] !== variables.text) return old
        const next = { ...old }
        delete next[variables.name]
        return next
      })
      void client.invalidateQueries({ queryKey: ['prompt-overrides'] })
    },
  })

  const resetPrompt = useMutation({
    mutationFn: (name: string) =>
      unwrap(api.DELETE('/api/v1/settings/prompts/{name}', { params: { path: { name } } })),
    onSuccess: (updated, name) => {
      autoSave.reset()
      updateCachedPrompt(updated)
      setDrafts((old) => {
        if (!(name in old)) return old
        const next = { ...old }
        delete next[name]
        return next
      })
      void client.invalidateQueries({ queryKey: ['prompt-overrides'] })
    },
  })

  const autoSave = useAutoSave(save, { name: activeName, text: textValue }, {
    delay: 600,
    enabled: !prompts.isPending && Boolean(activeName),
    initial: { name: activeName, text: savedText },
  })

  return (
    <div className="flex flex-col gap-3">
      <p className="text-meta text-muted-foreground">
        Qui vedi il testo completo che RT invia al modello per questa fase. Se lo modifichi, il tuo testo sostituisce quello predefinito. Il formato della risposta e i controlli di RT restano comunque attivi.
      </p>
      <div className="divide-y divide-border/60 rounded-lg border bg-background">
        <SettingsRow
          label="Prompt"
          htmlFor="prompt-phase"
          control={
            <NativeSelect
              id="prompt-phase"
              className="w-full @sm:w-72"
              value={activeName}
              onChange={(e) => {
                autoSave.reset()
                setSelectedName(e.target.value)
              }}
            >
              {groups.map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.items.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </NativeSelect>
          }
        />
        {current?.group === 'Modello decisionale' && (
          <p className="px-4 py-2.5 text-meta text-muted-foreground" data-testid="prompt-decision-link-row">
            Le domande di rilevanza e prefiltro errori si modificano in{' '}
            <a
              href="#modelli-decisionali"
              onClick={(e) => {
                e.preventDefault()
                window.dispatchEvent(new CustomEvent('rt-settings-reveal', { detail: { id: 'modelli-decisionali' } }))
                document.getElementById('modelli-decisionali')?.scrollIntoView?.({ block: 'start' })
              }}
              className="font-medium text-foreground underline underline-offset-2 hover:no-underline"
            >
              Modelli decisionali
            </a>
          </p>
        )}
        {current?.default_changed && (
          <div className="px-4 py-3">
            <Alert tone="warning" className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Il testo predefinito di questo prompt è cambiato in un aggiornamento di RT. Il tuo testo personalizzato resta in uso.
              </span>
              <Button type="button" variant="outline" size="sm" onClick={() => setCompareOpen(true)}>
                Confronta
              </Button>
            </Alert>
          </div>
        )}
        <SettingsRow
          label={
            <span className="flex flex-wrap items-center gap-2">
              <span>Istruzioni</span>
              {current && (
                <Badge tone={current.customized ? 'warning' : 'neutral'}>
                  {current.customized ? 'Personalizzato' : 'Predefinito'}
                </Badge>
              )}
            </span>
          }
          infoLabel="Istruzioni"
          htmlFor="prompt-instruction"
          stacked
          status={autoSave}
          control={
            <div className="flex flex-col gap-2">
              <Textarea
                id="prompt-instruction"
                className="font-mono text-meta"
                rows={16}
                maxLength={20000}
                value={textValue}
                onChange={(e) => {
                  if (!activeName) return
                  const next = e.target.value
                  setDrafts((old) => ({ ...old, [activeName]: next }))
                }}
                onBlur={autoSave.flush}
              />
              {current?.customized && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={resetPrompt.isPending}
                    onClick={() => setConfirmResetOpen(true)}
                  >
                    Ripristina predefinito
                  </Button>
                </div>
              )}
              {resetPrompt.isError && (
                <Alert tone="danger">{errorMessage(resetPrompt.error)}</Alert>
              )}
            </div>
          }
        />
      </div>
      <ConfirmDialog
        open={confirmResetOpen}
        title="Ripristina predefinito"
        confirmLabel="Ripristina"
        onConfirm={() => {
          setConfirmResetOpen(false)
          if (activeName) resetPrompt.mutate(activeName)
        }}
        onCancel={() => setConfirmResetOpen(false)}
      >
        Vuoi ripristinare il testo predefinito di «{current?.label}»? Le tue modifiche andranno perse.
      </ConfirmDialog>
      <Modal
        open={compareOpen && Boolean(current)}
        onClose={() => setCompareOpen(false)}
        title={`Nuovo predefinito: ${current?.label ?? ''}`}
        className="w-[min(42rem,calc(100vw-2rem))]"
      >
        <div className="mt-4 flex flex-col gap-3">
          <Textarea
            readOnly
            aria-label="Nuovo testo predefinito"
            className="font-mono text-meta"
            rows={14}
            value={current?.default ?? ''}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              disabled={resetPrompt.isPending}
              onClick={() => {
                setCompareOpen(false)
                if (activeName) resetPrompt.mutate(activeName)
              }}
            >
              Usa il nuovo predefinito
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

const PHASE_HINTS: Record<string, string> = {
  outline: 'Organizza i segmenti temporali in una scaletta verificabile.',
  rewrite: 'Rielabora le unità conservando riferimenti e provenienza.',
  review: 'Cerca errori scientifici nel testo rielaborato.',
  recall: 'Genera domande per il ripasso attivo.',
  image_description: 'Descrive slide e immagini. Il modello selezionato deve supportare Vision.',
  enrichment_writer: 'Prepara idee e prompt JSON da una singola subunità, senza generare contenuti.',
  enrichment_visualizer: 'Genera HTML/SVG/JavaScript autonomo per grafici, matrici, diagrammi e simulazioni.',
  enrichment_judge: "Facoltativo, spento se non scegli un modello. Guarda lo screenshot degli elementi generati quando i controlli automatici sono già puliti: costa un giro in più per elemento.",
  enrichment_image: 'Generatore di immagini tramite Images API. Usa un modello con output immagine su OpenRouter o OpenAI-compatible.',
  study_chat: 'Risponde alle domande nella chat dello Studio. Se non scelto, usa il modello della Verifica.',
}

// ------------------------------------------------------------------ modelli per fase

export function PhasesSection({ settings }: { settings: Settings }) {
  const estimate = useQuery({
    queryKey: ['settings-estimate'],
    queryFn: () => unwrap(api.GET('/api/v1/settings/estimate')),
  })

  return (
    <SettingsGroup
      id="fasi"
      title="Modelli per fase"
      titleInfo="Connessione e modello usati da ciascuna fase. Un modello scelto dall'elenco viene aggiunto alla connessione. La provetta fa una chiamata minima per provare il modello."
    >
      {estimate.data && (
        <div className="px-4 py-2.5 text-meta text-muted-foreground" data-testid="cost-estimate">
          Costo stimato con i modelli attuali:{' '}
          <strong className="font-semibold text-foreground">{estimate.data.formatted}</strong>
        </div>
      )}
      {settings.connections.length === 0 && (
        <div className="px-4 py-3">
          <Alert tone="warning" className="flex flex-wrap items-center justify-between gap-2" data-testid="no-connection-alert">
            <span>Crea prima una connessione nella sezione successiva.</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-(--control-size)"
              onClick={() => document.getElementById('connessioni')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
            >
              Vai alle connessioni
            </Button>
          </Alert>
        </div>
      )}
      <PhaseRows settings={settings} />
    </SettingsGroup>
  )
}

/** Le fasi, ognuna con connessione, modello, salvataggio automatico e Prova. Usate anche dalla configurazione guidata. */
const BATCH_INELIGIBLE_PHASES = new Set(['image_description', 'enrichment_image'])

/** Connessione 1/3, modello 2/3, Prova a icona. */
const PHASE_GRID = '@lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_var(--control-size)]'

export function PhaseRows({ settings, hideJobs, showTemperature = true }: { settings: Settings; hideJobs?: ReadonlySet<string>; showTemperature?: boolean }) {
  return (
    <div className="@container divide-y divide-border/60">
      <div className={cn('hidden bg-muted/30 px-4 py-2 text-meta font-medium text-muted-foreground @lg:grid @lg:gap-x-2.5', PHASE_GRID)}>
        <span>Connessione</span>
        <span>Modello</span>
        <span className="sr-only">Prova</span>
      </div>
      {settings.phases.filter((phase) => !hideJobs?.has(phase.job)).map((phase) => (
        <PhaseRow
          key={`${phase.job}:${phase.connection ?? ''}:${phase.model ?? ''}:${phase.batch ? 'batch' : 'sync'}`}
          phase={phase}
          connections={settings.connections}
          showTemperature={showTemperature}
        />
      ))}
    </div>
  )
}

/** Voci del menu modelli: catalogo, modelli già usati dalla connessione, modello salvato e varianti batch subito dopo il loro modello. */
function phaseModelOptions(catalog: ModelOption[], used: string[], saved: string | null | undefined, batchModels: string[]): ModelOption[] {
  const options: ModelOption[] = []
  const seen = new Set<string>()
  const push = (option: ModelOption) => {
    if (!option.id || seen.has(option.id)) return
    seen.add(option.id)
    options.push(option)
  }
  for (const item of catalog) push(item)
  for (const id of used) push({ id, name: id })
  if (saved) push({ id: saved, name: saved })
  for (const bm of batchModels) {
    const base = bm.replace(/:batch$/, '')
    const id = `${base}:batch`
    if (seen.has(id)) continue
    const baseIndex = options.findIndex((o) => o.id === base)
    const ref = baseIndex >= 0 ? options[baseIndex] : undefined
    const option: ModelOption = {
      id,
      name: ref?.name ?? base,
      prompt_price: ref?.prompt_price != null ? ref.prompt_price / 2 : null,
      supports_temperature: ref?.supports_temperature,
      batch: true,
    }
    seen.add(id)
    if (baseIndex >= 0) options.splice(baseIndex + 1, 0, option)
    else options.push(option)
  }
  return options
}

function PhaseRow({ phase, connections, showTemperature }: { phase: Phase; connections: Connection[]; showTemperature: boolean }) {
  const assign = useAssignPhase()
  const clear = useClearPhase()
  const isStudyChat = phase.job === 'study_chat'
  // Fasi con un'opzione predefinita al posto della connessione: la Chat dello Studio usa la Verifica,
  // il Controllo visivo è spento.
  const isJudge = phase.job === 'enrichment_judge'
  const clearable = isStudyChat || isJudge
  const emptyLabel = isStudyChat ? 'Come la Verifica' : isJudge ? 'Spento' : 'Scegli…'
  const savedDisplay = phase.batch && phase.model && !phase.model.endsWith(':batch') ? `${phase.model}:batch` : (phase.model ?? '')
  const [connection, setConnection] = useState(phase.connection ?? '')
  const [model, setModel] = useState(savedDisplay)
  const selectedConn = connections.find((c) => c.name === connection)
  const catalogPhase = phase.job === 'image_description' || phase.job === 'enrichment_image' ? phase.job : undefined
  const catalog = useConnectionCatalog(connection || undefined, catalogPhase)
  const catalogItems = catalog.data?.items ?? []
  const models = selectedConn?.models ?? []
  const batchEligible = !isStudyChat && !BATCH_INELIGIBLE_PHASES.has(phase.job) && !!selectedConn?.supports_batch
  const batchModels = batchEligible ? (selectedConn?.batch_models ?? []) : []
  const modelOptions = phaseModelOptions(catalogItems, models, phase.model, batchModels)
  const trimmedModel = model.trim()
  const isBatchSelected = batchEligible && trimmedModel.endsWith(':batch')

  const autoSave = useAutoSave(
    assign,
    { connection, model: trimmedModel },
    {
      delay: 600,
      // Il nome del modello si salva all'uscita dal campo o con Invio: salvarlo a ogni pausa
      // registrava ogni prefisso digitato («re», «recraft/», …) tra i modelli della connessione.
      manual: true,
      enabled: Boolean(connection) && Boolean(trimmedModel),
      initial: { connection: phase.connection ?? '', model: savedDisplay },
      equals: (a, b) => a.connection === b.connection && a.model.trim() === b.model.trim(),
      serialize: ({ connection: conn, model: mod }) => {
        const clean = mod.trim()
        const batch = batchEligible && clean.endsWith(':batch')
        return {
          job: phase.job,
          connection: conn,
          model: batch ? clean.slice(0, -':batch'.length) : clean,
          batch,
        }
      },
    },
  )

  function handleConnectionChange(next: string) {
    setConnection(next)
    setModel('')
    autoSave.reset()
    if (clearable && !next && phase.connection) {
      clear.mutate(phase.job)
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (clearable && !connection) {
      clear.mutate(phase.job)
      return
    }
    if (connection && trimmedModel) {
      autoSave.saveNow({ connection, model: trimmedModel })
    }
  }

  return (
    <form
      onSubmit={submit}
      className="px-4 pb-3 pt-2"
      data-testid="phase-row"
      data-job={phase.job}
      aria-label={`Fase ${phase.label}`}
    >
      <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-body font-medium text-foreground">
          <LabelWithInfo label={phase.label} info={PHASE_HINTS[phase.job]} infoLabel={phase.label} />
        </span>
        {!phase.model && !clearable && (
          <Badge tone="warning" className="w-fit">
            Non assegnato
          </Badge>
        )}
      </div>
      <div className={cn('grid grid-cols-1 items-center gap-x-2.5 gap-y-2', PHASE_GRID)}>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`fase-${phase.job}-connessione`} className="text-meta text-muted-foreground @lg:sr-only">Connessione</label>
          <Select
            id={`fase-${phase.job}-connessione`}
            aria-label="Connessione"
            className="h-(--control-size) min-h-(--control-size) w-full max-md:[&_button]:size-(--control-size)"
            value={connection}
            onChange={(e) => handleConnectionChange(e.target.value)}
          >
            <option value="">{emptyLabel}</option>
            {connections.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`fase-${phase.job}-modello`} className="text-meta text-muted-foreground @lg:sr-only">Modello</label>
          <ModelCombobox
            id={`fase-${phase.job}-modello`}
            ariaLabel={`Modello per ${phase.label}`}
            size="md"
            items={modelOptions}
            value={model}
            selectedModel={trimmedModel}
            freeField
            loading={Boolean(connection) && catalog.isPending}
            disabled={!connection}
            placeholder={connection ? 'Cerca o scegli un modello…' : ''}
            temperatureColumn={showTemperature && phase.job !== 'enrichment_image'}
            trailing={showTemperature && phase.model && phase.job !== 'enrichment_image' ? <PhaseTemperature phase={phase} /> : undefined}
            onInputChange={setModel}
            onSelect={(id) => {
              setModel(id)
              if (connection && id.trim()) autoSave.saveNow({ connection, model: id.trim() })
            }}
            onBlur={() => {
              // Un nome scritto a metà non si salva: si salva solo un modello dell'elenco
              // (o uno nuovo confermato con Invio); altrimenti torna quello salvato.
              if (modelOptions.some((option) => option.id === trimmedModel)) autoSave.flush()
              else setModel(savedDisplay)
            }}
          />
        </div>
        {/* I modelli di immagini non rispondono a una chiamata di testo: per loro niente Prova. */}
        {phase.job !== 'enrichment_image' ? (
          <ModelTest
            connection={connection}
            model={trimmedModel.replace(/:batch$/, '')}
            label={phase.label}
            vision={phase.job === 'image_description' || phase.job === 'enrichment_judge'}
            iconOnly
            className="contents"
            buttonClassName="size-(--control-size) justify-self-end @lg:justify-self-auto"
            resultClassName="@lg:col-span-3"
          />
        ) : (
          <div className="hidden @lg:block" aria-hidden="true" />
        )}
      </div>
      {autoSave.status !== 'idle' && (
        <div className="mt-1.5 flex justify-end">
          <AutoSaveStatus status={autoSave.status} error={autoSave.error} onRetry={autoSave.retry} />
        </div>
      )}
      {isBatchSelected && (
        <p className="mt-2 text-meta text-muted-foreground" data-testid="phase-batch-hint">
          Le risposte arrivano più tardi: RT deve poter lavorare in background (Impostazioni → Aspetto e lettura → Chiudendo la finestra con la X)
        </p>
      )}
      {clear.isError && (
        <Alert tone="danger" className="mt-2">
          {errorMessage(clear.error)}
        </Alert>
      )}
    </form>
  )
}

// ------------------------------------------------------------------ prova di un modello

/** Pulsante "Prova": chiamata minima a connessione e modello scritti nel form (anche non
 * salvati) con esito, latenza ed eventuale errore del provider. L'esito resta finché non si
 * cambia connessione o modello. */
export function ModelTest({
  connection,
  model,
  label,
  vision = false,
  className,
  buttonClassName,
  resultClassName,
  iconOnly = false,
}: {
  connection: string
  model: string
  label?: string
  vision?: boolean
  iconOnly?: boolean
  className?: string
  buttonClassName?: string
  resultClassName?: string
}) {
  const test = useTestModel()
  const tested = test.variables
  const current = !!tested && tested.connection === connection && tested.model === model.trim() && !!tested.vision === vision
  let outcome = null
  if (current && test.isPending) {
    outcome = (
      <p role="status" className="text-meta text-muted-foreground">
        Prova in corso…
      </p>
    )
  } else if (current && test.isError) {
    outcome = <Alert tone="danger">{errorMessage(test.error)}</Alert>
  } else if (current && test.data) {
    const r = test.data
    const latency = r.latency_ms != null ? `${r.latency_ms} ms` : null
    outcome = r.ok ? (
      <p role="status" className="text-meta text-success" data-testid="model-test-result">
        Raggiungibile{latency ? ` · ${latency}` : ''} · {r.message}
      </p>
    ) : (
      <Alert tone="danger" data-testid="model-test-result">
        Non raggiungibile{latency ? ` (${latency})` : ''}: {r.message}
      </Alert>
    )
  }
  return (
    <div className={className}>
      <Button
        type="button"
        variant="outline"
        size={iconOnly ? 'icon' : undefined}
        className={buttonClassName}
        title={iconOnly ? 'Prova il modello' : undefined}
        aria-label={label ? `Prova il modello di ${label}` : 'Prova il modello'}
        disabled={!connection || !model.trim() || (current && test.isPending)}
        onClick={() => test.mutate({ connection, model: model.trim(), vision })}
      >
        {!iconOnly ? 'Prova' : current && test.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <FlaskConical aria-hidden />}
      </Button>
      {outcome && (
        <div className={resultClassName}>{outcome}</div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ connessioni

function scrollToTargetAfterFrame(id: string) {
  requestAnimationFrame(() => {
    document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
  })
}

const SECRETS_UNREADABLE_TIP = 'L’archivio cifrato delle chiavi non si apre: le chiavi nuove vanno nel file .env, non cifrate.'

function SecretsUnreadableIcon() {
  return (
    <Tooltip content={SECRETS_UNREADABLE_TIP} describe={false}>
      {trigger => (
        <span {...trigger} tabIndex={0} role="img" aria-label={SECRETS_UNREADABLE_TIP}
          data-testid="secrets-unreadable" className="inline-flex text-warning">
          <ShieldAlert aria-hidden className="size-4" />
        </span>
      )}
    </Tooltip>
  )
}

export function ConnectionsSection({ settings }: { settings: Settings }) {
  const orphanProviders = Object.keys(settings.pricing ?? {}).filter(
    (provider) => !settings.connections.some((c) => c.provider === provider),
  )
  const [adding, setAdding] = useState(settings.connections.length === 0)

  return (
    <SettingsGroup
      id="connessioni"
      className="scroll-mt-24"
      title="Connessioni"
      titleInfo="Provider LLM con le loro chiavi. Con più chiavi RT le alterna automaticamente. Le chiavi non si rileggono mai: si sostituiscono o si eliminano."
      headerAction={settings.secrets_unreadable ? <SecretsUnreadableIcon /> : undefined}
    >
      {settings.connections.length === 0 && (
        <p className="px-4 py-3 text-body text-muted-foreground">Nessuna connessione.</p>
      )}
      {settings.connections.map((c) => (
        <ConnectionItem
          key={c.name}
          connection={c}
          settings={settings}
          defaultOpen={settings.connections.length === 1}
        />
      ))}
      {orphanProviders.length > 0 && (
        <OrphanPricingRow settings={settings} providers={orphanProviders} />
      )}
      {/* «Nuova connessione» compare una volta sola: il pulsante apre il modulo al suo posto. */}
      {adding ? (
        <section id="nuova-connessione" aria-label="Nuova connessione" className="border-t border-border/60">
          <NewConnectionForm existingNames={settings.connections.map((c) => c.name)} onCreated={() => setAdding(false)} />
        </section>
      ) : (
        <div className="px-4 py-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-link hover:text-link"
            onClick={() => {
              setAdding(true)
              requestAnimationFrame(() => document.getElementById('conn-name')?.focus())
            }}
          >
            <Plus className="size-4" aria-hidden />
            Nuova connessione
          </Button>
        </div>
      )}
    </SettingsGroup>
  )
}

function ConnectionSubSection({
  id,
  title,
  info,
  chip,
  open,
  onToggle,
  children,
}: {
  id: string
  title: string
  info?: ReactNode
  chip: ReactNode
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const contentId = useId()
  return (
    <div id={id} className="scroll-mt-24 rounded-lg border border-border/70 bg-muted/20">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={contentId}
            onClick={onToggle}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-body font-medium text-foreground hover:text-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
          >
            <ChevronRight
              className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150', open && 'rotate-90')}
              aria-hidden
            />
            <span>{title}</span>
          </button>
          {info && <SettingsInfoButton label={title} info={info} />}
        </div>
        <div className="shrink-0">{chip}</div>
      </div>
      {open && (
        <div id={contentId} className="border-t border-border/60 px-3 py-3">
          {children}
        </div>
      )}
    </div>
  )
}

function ConnectionItem({
  connection,
  settings,
  defaultOpen,
}: {
  connection: Connection
  settings: Settings
  defaultOpen: boolean
}) {
  const deletion = useDeleteConnection()
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const [keysOpen, setKeysOpen] = useState(true)
  const [modelsOpen, setModelsOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const contentId = useId()

  const isOpen = userOpen ?? defaultOpen
  const totalKeys = connection.credentials.length
  const setKeys = connection.credentials.filter((c) => c.set).length
  const modelsCount = connection.models.length

  const keysId = `chiavi-${connection.name}`
  const costsId = `costi-${connection.name}`

  useEffect(() => {
    const handleReveal = (targetId: string) => {
      if (targetId === keysId) {
        setUserOpen(true)
        setKeysOpen(true)
        scrollToTargetAfterFrame(keysId)
      } else if (targetId === costsId) {
        setUserOpen(true)
        setModelsOpen(true)
        scrollToTargetAfterFrame(costsId)
      }
    }
    const initialHash = window.location.hash ? decodeURIComponent(window.location.hash.slice(1)) : ''
    if (initialHash) handleReveal(initialHash)
    const onReveal = (event: Event) => {
      const targetId = (event as CustomEvent<{ id?: string }>).detail?.id
      if (targetId) handleReveal(targetId)
    }
    window.addEventListener('rt-settings-reveal', onReveal)
    return () => window.removeEventListener('rt-settings-reveal', onReveal)
  }, [keysId, costsId])

  const phaseUsages = settings.phases.filter((p) => p.connection === connection.name).map((p) => p.label)
  const apiInUse =
    deletion.isError &&
    deletion.error instanceof ApiError &&
    deletion.error.code === 'connection_in_use' &&
    Array.isArray((deletion.error.details as { usages?: unknown } | undefined)?.usages)
      ? ((deletion.error.details as { usages: string[] }).usages)
      : null
  const activeUsages = apiInUse ?? (phaseUsages.length > 0 ? phaseUsages : null)
  const modelsLabel = modelsCount === 1 ? '1 modello' : `${modelsCount} modelli`
  const keysLabel = setKeys === 1 ? '1 chiave' : `${setKeys} chiavi`

  return (
    <div
      className="min-w-0"
      data-testid="connection"
      data-name={connection.name}
      aria-label={`Connessione ${connection.name}`}
      role="group"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={contentId}
          onClick={() => setUserOpen(!isOpen)}
          className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 rounded-md py-0.5 text-left transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <ChevronRight
              className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150', isOpen && 'rotate-90')}
              aria-hidden
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-body font-medium text-foreground">{connection.name}</span>
              <span className="truncate text-meta text-muted-foreground">
                {providerLabel(connection.provider)} · {connection.base_url}
              </span>
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {setKeys > 0 ? (
              <Badge tone="success">
                <span aria-hidden>●</span> {setKeys === 1 ? '1 chiave' : `${setKeys} chiavi`}
              </Badge>
            ) : (
              <Badge tone="warning">nessuna chiave</Badge>
            )}
            <Badge tone="neutral" className="hidden min-[600px]:inline-flex">
              {modelsLabel}
            </Badge>
          </span>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Elimina la connessione ${connection.name}`}
          className="shrink-0 text-muted-foreground hover:text-danger"
          onClick={() => {
            deletion.reset()
            setUserOpen(true)
            setConfirmDelete(true)
          }}
        >
          <Trash2 className="size-4" aria-hidden />
        </Button>
      </div>

      {isOpen && (
        <div id={contentId} className="flex flex-col gap-3 border-t border-border/60 px-4 py-3">
          {confirmDelete && (
            <div
              className="flex flex-col gap-2.5 rounded-lg border border-danger/60 bg-danger-soft/40 p-3 text-body"
              role="alert"
              data-testid="connection-delete-confirm"
            >
              {activeUsages ? (
                <>
                  <p className="text-foreground">
                    "{connection.name}" è ancora usata da: {activeUsages.join(', ')}.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setConfirmDelete(false)
                        document.getElementById('fasi')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
                      }}
                    >
                      Vai a Modelli per fase
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        deletion.reset()
                        setConfirmDelete(false)
                      }}
                    >
                      Annulla
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-foreground">
                    Eliminare "{connection.name}" con {modelsLabel} e {keysLabel}?
                  </p>
                  {deletion.isError && <Alert tone="danger">{errorMessage(deletion.error)}</Alert>}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={deletion.isPending}
                      onClick={() => deletion.mutate(connection.name, { onSuccess: () => setConfirmDelete(false) })}
                    >
                      Elimina
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        deletion.reset()
                        setConfirmDelete(false)
                      }}
                    >
                      Annulla
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}

          <ConnectionSubSection
            id={keysId}
            title="Chiavi"
            chip={
              <Badge tone={setKeys === totalKeys && totalKeys > 0 ? 'success' : setKeys > 0 ? 'neutral' : 'warning'}>
                {`${setKeys}/${totalKeys} impostate`}
              </Badge>
            }
            open={keysOpen}
            onToggle={() => setKeysOpen((v) => !v)}
          >
            <SecretsSection settings={settings} connection={connection} />
          </ConnectionSubSection>

          <ConnectionSubSection
            id={costsId}
            title="Modelli e costi"
            info={
              connection.provider === 'openrouter'
                ? 'USD per milione di token: input, output, ragionamento. In grigio il prezzo automatico di OpenRouter; scrivi un valore per sostituirlo.'
                : 'USD per milione di token: input, output, ragionamento. Vuoto = costo non stimato.'
            }
            chip={<Badge tone="neutral">{modelsLabel}</Badge>}
            open={modelsOpen}
            onToggle={() => setModelsOpen((v) => !v)}
          >
            <PricingSection settings={settings} connection={connection} />
          </ConnectionSubSection>
        </div>
      )}
    </div>
  )
}

function OrphanPricingRow({ settings, providers }: { settings: Settings; providers: string[] }) {
  const [open, setOpen] = useState(false)
  const contentId = useId()

  useEffect(() => {
    const handleReveal = (targetId: string) => {
      if (providers.some((p) => targetId === `costi-${p}`)) {
        setOpen(true)
        scrollToTargetAfterFrame(targetId)
      }
    }
    const initialHash = window.location.hash ? decodeURIComponent(window.location.hash.slice(1)) : ''
    if (initialHash) handleReveal(initialHash)
    const onReveal = (event: Event) => {
      const targetId = (event as CustomEvent<{ id?: string }>).detail?.id
      if (targetId) handleReveal(targetId)
    }
    window.addEventListener('rt-settings-reveal', onReveal)
    return () => window.removeEventListener('rt-settings-reveal', onReveal)
  }, [providers])

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <ChevronRight
            className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150', open && 'rotate-90')}
            aria-hidden
          />
          <span className="truncate text-body font-medium text-foreground">Costi senza connessione</span>
        </span>
        <Badge tone="neutral">{providers.length === 1 ? '1 provider' : `${providers.length} provider`}</Badge>
      </button>
      {open && (
        <div id={contentId} className="flex flex-col gap-4 border-t border-border/60 px-4 py-3">
          {providers.map((provider) => (
            <div key={provider} id={`costi-${provider}`} className="flex flex-col gap-2">
              <h4 className="text-meta font-medium text-muted-foreground">{providerLabel(provider)}</h4>
              <OrphanPricingTable settings={settings} provider={provider} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const WIZARD_SERVICES: ReadonlyArray<{
  value: Provider
  label: string
  badge?: { text: string; tone: 'success' | 'warning' }
}> = [
  { value: 'openrouter', label: 'OpenRouter', badge: { text: 'Consigliato', tone: 'success' } },
  { value: 'google', label: 'Google AI Studio' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'openai_compatible', label: 'Altro', badge: { text: 'Per esperti', tone: 'warning' } },
]

const KEY_HELP: Record<
  Exclude<Provider, 'openai_compatible'>,
  { title: string; steps: string[]; note: string; linkLabel: string; href: string }
> = {
  openrouter: {
    title: 'Come ottenere una chiave OpenRouter',
    steps: [
      'Accedi o registrati su openrouter.ai.',
      'Apri la pagina Keys e premi «Create API key».',
      'Dai un nome alla chiave (es. «RT») e, se vuoi, un limite di spesa: è consigliato.',
      'Copia la chiave (inizia con sk-or-v1-) e incollala qui. Conservala: non la rivedrai per intero.',
    ],
    note: 'Per i modelli a pagamento serve aggiungere credito al tuo account (pagina Credits). Con un limite sulla chiave non spendi mai più di quanto decidi.',
    linkLabel: 'Apri openrouter.ai/keys ↗',
    href: 'https://openrouter.ai/keys',
  },
  google: {
    title: 'Come ottenere una chiave Google AI Studio',
    steps: [
      'Vai su aistudio.google.com/apikey e accedi con il tuo account Google.',
      'Accetta i Termini di servizio: al primo accesso Google crea un progetto per te.',
      'Premi «Create API key».',
      'Copia la chiave e incollala qui.',
    ],
    note: "C'è un livello gratuito con limiti di uso; per usi intensi si collega la fatturazione dal progetto Google.",
    linkLabel: 'Apri aistudio.google.com/apikey ↗',
    href: 'https://aistudio.google.com/apikey',
  },
  deepseek: {
    title: 'Come ottenere una chiave DeepSeek',
    steps: [
      'Registrati su platform.deepseek.com con email o telefono.',
      'Apri «Top up» e ricarica il credito: senza credito la chiave non funziona.',
      'Nel menu a sinistra apri «API keys» e premi «Create new API key».',
      'Dai un nome e copia subito la chiave: DeepSeek la mostra una volta sola.',
    ],
    note: 'Si paga a consumo dal credito ricaricato.',
    linkLabel: 'Apri platform.deepseek.com/api_keys ↗',
    href: 'https://platform.deepseek.com/api_keys',
  },
}

function uniqueConnectionName(provider: Provider, existingNames: string[]): string {
  const base = provider === 'openai_compatible' ? 'Altro' : providerLabel(provider)
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  let index = 2
  while (taken.has(`${base} ${index}`.toLowerCase())) index += 1
  return `${base} ${index}`
}

/** Nuova connessione: nome, provider, base URL, una o più chiavi (solo in scrittura). */
export function NewConnectionForm({
  onCreated,
  submitLabel = 'Crea connessione',
  variant = 'default',
  existingNames = [],
}: {
  onCreated?: (name: string) => void
  submitLabel?: string
  variant?: 'default' | 'wizard'
  existingNames?: string[]
}) {
  const serviceGroup = useId()
  const create = useCreateConnection()
  const verify = useVerifyConnectionKey()
  const [name, setName] = useState('')
  const [provider, setProvider] = useState<Provider>('openrouter')
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrl('openrouter'))
  const [keys, setKeys] = useState([''])
  const [revealed, setRevealed] = useState<Record<number, boolean>>({})
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [confirmTrash, setConfirmTrash] = useState<number | null>(null)
  const [verifyState, setVerifyState] = useState<{ index: number; status: 'pending' | 'ok' | 'error'; message?: string } | null>(null)
  const [waitingForVerify, setWaitingForVerify] = useState(false)
  const pastePendingRef = useRef<number | null>(null)
  const verifyPromiseRef = useRef<Promise<boolean> | null>(null)
  const verifyRunIdRef = useRef(0)

  const defaultName = uniqueConnectionName(provider, existingNames)
  const effectiveName = variant === 'wizard' ? (name.trim() || (provider === 'openai_compatible' ? '' : defaultName)) : name.trim()

  function selectProvider(next: Provider) {
    if (!baseUrl.trim() || baseUrl === defaultBaseUrl(provider)) setBaseUrl(defaultBaseUrl(next))
    setProvider(next)
    verifyRunIdRef.current += 1
    verifyPromiseRef.current = null
    setWaitingForVerify(false)
    setVerifyState(null)
    verify.reset()
  }

  function runVerify(index: number, rawKey: string) {
    const clean = rawKey.trim()
    if (!clean) {
      verifyRunIdRef.current += 1
      verifyPromiseRef.current = null
      setVerifyState(null)
      return
    }
    const runId = ++verifyRunIdRef.current
    setVerifyState({ index, status: 'pending' })
    const promise = new Promise<boolean>((resolve) => {
      verify.mutate(
        { provider, base_url: baseUrl.trim(), api_key: clean },
        {
          onSuccess: (res) => {
            if (verifyRunIdRef.current === runId) {
              verifyPromiseRef.current = null
              setVerifyState({
                index,
                status: res.ok ? 'ok' : 'error',
                message: res.ok ? '✓ Chiave valida · elenco dei modelli scaricato' : res.message,
              })
            }
            resolve(Boolean(res.ok))
          },
          onError: (err) => {
            if (verifyRunIdRef.current === runId) {
              verifyPromiseRef.current = null
              setVerifyState({ index, status: 'error', message: errorMessage(err) })
            }
            resolve(false)
          },
        },
      )
    })
    verifyPromiseRef.current = promise
  }

  function removeOrClearKey(index: number) {
    if (keys.length > 1) {
      setKeys((c) => c.filter((_, j) => j !== index))
      setRevealed({})
    } else {
      setKeys([''])
      setRevealed({})
    }
    if (verifyState?.index === index) {
      verifyRunIdRef.current += 1
      verifyPromiseRef.current = null
      setVerifyState(null)
    }
    setConfirmTrash(null)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (verifyPromiseRef.current) {
      setWaitingForVerify(true)
      const verified = await verifyPromiseRef.current
      setWaitingForVerify(false)
      if (!verified) return
    }
    const body = { name: effectiveName, provider, base_url: baseUrl.trim(), api_keys: keys.map((k) => k.trim()).filter(Boolean) }
    create.mutate(body, {
      onSuccess: () => {
        setName('')
        setKeys([''])
        verifyRunIdRef.current += 1
        verifyPromiseRef.current = null
        setVerifyState(null)
        onCreated?.(body.name)
      },
    })
  }

  if (variant === 'wizard') {
    const help = provider !== 'openai_compatible' ? KEY_HELP[provider] : null
    const showAdvancedFields = provider === 'openai_compatible' || advancedOpen
    const hasKey = keys.some((k) => k.trim().length > 0)
    const canSubmit = Boolean(effectiveName) && hasKey && (provider !== 'openai_compatible' || Boolean(baseUrl.trim())) && !create.isPending && !waitingForVerify

    return (
      <form className="flex flex-col gap-4" onSubmit={submit} aria-label="Nuova connessione">
        <fieldset className="min-w-0">
          <legend className="mb-2 text-body font-medium text-foreground">Servizio</legend>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {WIZARD_SERVICES.map((svc) => (
              <label key={svc.value} className="relative cursor-pointer">
                <input
                  type="radio"
                  name={serviceGroup}
                  value={svc.value}
                  checked={provider === svc.value}
                  onChange={() => selectProvider(svc.value)}
                  className="peer sr-only"
                />
                <span className={cn(
                  'flex min-h-16 h-full flex-col items-start justify-center gap-1 rounded-lg border px-3 py-2 text-left transition-colors',
                  'border-border bg-card hover:bg-muted/30 peer-checked:border-foreground peer-checked:bg-muted/60 peer-checked:font-semibold',
                  'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring',
                )}>
                  <span className="text-body leading-tight text-foreground">{svc.label}</span>
                  {svc.badge && <Badge tone={svc.badge.tone}>{svc.badge.text}</Badge>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {showAdvancedFields && (
          <div className="divide-y divide-border/60 rounded-lg border">
            <SettingsRow
              label="Nome connessione"
              htmlFor="conn-name"
              control={
                <Input
                  id="conn-name"
                  className="w-full @sm:w-60"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={provider === 'openai_compatible' ? 'es. Server locale' : defaultName}
                  required={provider === 'openai_compatible'}
                />
              }
            />
            <SettingsRow
              label="Base URL"
              htmlFor="conn-base-url"
              control={
                <Input
                  id="conn-base-url"
                  className="w-full @sm:w-60"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://…/v1"
                  required={provider === 'openai_compatible'}
                />
              }
            />
          </div>
        )}

        <div className="flex flex-col gap-3">
          {keys.map((key, i) => {
            const label = i === 0 ? 'Chiave API' : `Chiave API ${i + 1}`
            const isShown = !!revealed[i]
            const statusForRow = verifyState?.index === i ? verifyState : null
            return (
              <div key={i} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                  <label htmlFor={`conn-key-${i}`} className="text-body font-medium text-foreground">
                    {label}
                  </label>
                  {i === 0 && help && (
                    <button
                      type="button"
                      aria-label="Come ottenere una chiave API"
                      onClick={() => setHelpOpen(true)}
                      className="inline-flex size-5 items-center justify-center rounded-full border border-border text-meta font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
                    >
                      ?
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Input
                      id={`conn-key-${i}`}
                      name={`conn-key-${i}`}
                      type={isShown ? 'text' : 'password'}
                      autoComplete="new-password"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      data-secret=""
                      data-1p-ignore=""
                      data-lpignore="true"
                      data-bwignore=""
                      data-form-type="other"
                      className="h-11 pr-10"
                      value={key}
                      required={i === 0}
                      placeholder={provider === 'openrouter' ? 'sk-or-v1-…' : 'Incolla la tua chiave API'}
                      onPaste={(e) => {
                        pastePendingRef.current = i
                        const pastedText = e.clipboardData?.getData('text')
                        queueMicrotask(() => {
                          if (pastePendingRef.current === i && pastedText) {
                            pastePendingRef.current = null
                            runVerify(i, pastedText)
                          }
                        })
                      }}
                      onChange={(e) => {
                        const nextVal = e.target.value
                        setKeys((c) => c.map((k, j) => (j === i ? nextVal : k)))
                        if (pastePendingRef.current === i) {
                          pastePendingRef.current = null
                          runVerify(i, nextVal)
                        } else if (verifyState?.index === i) {
                          verifyRunIdRef.current += 1
                          verifyPromiseRef.current = null
                          setVerifyState(null)
                        }
                      }}
                    />
                    <button
                      type="button"
                      aria-label={isShown ? `Nascondi ${label}` : `Mostra ${label}`}
                      aria-pressed={isShown}
                      onClick={() => setRevealed((r) => ({ ...r, [i]: !r[i] }))}
                      className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                    >
                      {isShown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
                    </button>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-11 shrink-0 text-muted-foreground hover:text-danger"
                    aria-label={keys.length > 1 ? `Rimuovi ${label}` : `Svuota ${label}`}
                    disabled={keys.length === 1 && !key.trim()}
                    onClick={() => {
                      if (key.trim().length > 0) setConfirmTrash(i)
                      else removeOrClearKey(i)
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
                {(statusForRow || i === 0) && (
                  <p
                    role="status"
                    className={cn(
                      'min-h-5 text-meta leading-5',
                      statusForRow?.status === 'ok'
                        ? 'text-success'
                        : statusForRow?.status === 'error'
                          ? 'text-danger'
                          : 'text-muted-foreground',
                    )}
                    data-testid={statusForRow ? 'key-verify-status' : 'key-verify-placeholder'}
                  >
                    {statusForRow
                      ? statusForRow.status === 'pending'
                        ? 'Verifica della chiave…'
                        : statusForRow.message
                      : '\u00A0'}
                  </p>
                )}
              </div>
            )
          })}
          <div>
            <button
              type="button"
              onClick={() => setKeys((c) => [...c, ''])}
              className="text-meta font-medium text-link hover:underline cursor-pointer"
            >
              + Aggiungi un'altra chiave
            </button>
          </div>
        </div>

        {create.isError && <Alert tone="danger">{errorMessage(create.error)}</Alert>}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div>
            {provider !== 'openai_compatible' && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((v) => !v)}
              >
                Avanzate
              </Button>
            )}
          </div>
          <Button type="submit" className="h-11 px-6" disabled={!canSubmit}>
            {waitingForVerify ? 'Verifico la chiave…' : submitLabel}
          </Button>
        </div>

        {help && (
          <Modal open={helpOpen} onClose={() => setHelpOpen(false)} title={help.title} testId="api-key-help-dialog">
            <div className="mt-3 flex flex-col gap-3 text-body">
              <ol className="list-decimal space-y-1.5 pl-5">
                {help.steps.map((stepText) => (
                  <li key={stepText}>{stepText}</li>
                ))}
              </ol>
              <p className="rounded-md bg-muted/60 p-3 text-meta text-muted-foreground">{help.note}</p>
              <a
                href={help.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-fit items-center gap-1.5 font-medium text-link hover:underline"
              >
                {help.linkLabel}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </div>
          </Modal>
        )}

        <ConfirmDialog
          open={confirmTrash !== null}
          title="Eliminare questa chiave?"
          confirmLabel="Elimina"
          onCancel={() => setConfirmTrash(null)}
          onConfirm={() => {
            if (confirmTrash !== null) removeOrClearKey(confirmTrash)
          }}
        >
          <p>Il valore inserito nel campo verrà rimosso.</p>
        </ConfirmDialog>
      </form>
    )
  }

  return (
    <form className="divide-y divide-border/60" onSubmit={submit} aria-label="Nuova connessione">
      <SettingsRow
        label="Nome connessione"
        htmlFor="conn-name"
        control={<Input id="conn-name" className="w-full @sm:w-60" value={name} onChange={(e) => setName(e.target.value)} placeholder="es. OpenRouter personale" required />}
      />
      <SettingsRow
        label="Provider"
        htmlFor="conn-provider"
        control={
          <Select
            id="conn-provider"
            className="w-full @sm:w-60"
            value={provider}
            onChange={(e) => {
              const next = e.target.value as Provider
              if (!baseUrl.trim() || baseUrl === defaultBaseUrl(provider)) setBaseUrl(defaultBaseUrl(next))
              setProvider(next)
            }}
          >
            {PROVIDERS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
        }
      />
      <SettingsRow
        label="Base URL"
        htmlFor="conn-base-url"
        control={<Input id="conn-base-url" className="w-full @sm:w-60" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" />}
      />
      {keys.map((key, i) => (
        <SettingsRow
          key={i}
          label={`Chiave API ${i + 1}`}
          htmlFor={`conn-key-${i}`}
          control={
            <div className="w-full @sm:w-60">
              <SecretInput
                id={`conn-key-${i}`}
                value={key}
                required={i === 0}
                onChange={(e) => setKeys((c) => c.map((k, j) => (j === i ? e.target.value : k)))}
              />
            </div>
          }
        />
      ))}
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setKeys((c) => [...c, ''])}>
            <Plus /> Aggiungi chiave
          </Button>
          <Button type="submit" disabled={create.isPending || !name.trim() || !keys[0].trim()}>
            {submitLabel}
          </Button>
        </div>
        <p className="text-meta text-muted-foreground">Le chiavi vanno nell'archivio dei segreti di RT e non si rileggono più dalla pagina.</p>
        <SaveFeedback mutation={create} success="Connessione creata." />
      </div>
    </form>
  )
}

// ------------------------------------------------------------------ route avanzate

export function RoutesSection({ settings }: { settings: Settings }) {
  const [params, setParams] = useSearchParams()
  const job = params.get('fase') ?? settings.phases[0]?.job ?? 'outline'
  const role = params.get('ruolo') ?? 'primary'
  const route = useRoute(job, role)
  const save = useSaveRoute()

  function set(key: string, value: string) {
    save.reset()
    const next = new URLSearchParams(params)
    next.set(key, value)
    setParams(next, { replace: true })
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-meta text-muted-foreground">
        Il primario è lo stesso dei modelli per fase. Il secondario si usa quando il primario fallisce (dopo aver provato tutte le chiavi in rotazione).
      </p>
      <div className="divide-y divide-border/60 rounded-lg border bg-background">
        <SettingsRow
          label="Fase"
          htmlFor="route-job"
          control={
            <Select id="route-job" className="w-full @sm:w-60" value={job} onChange={(e) => set('fase', e.target.value)}>
              {settings.phases.map((p) => (
                <option key={p.job} value={p.job}>
                  {p.label}
                </option>
              ))}
            </Select>
          }
        />
        <SettingsRow
          label="Ruolo"
          htmlFor="route-role"
          control={
            <Select id="route-role" className="w-full @sm:w-60" value={role} onChange={(e) => set('ruolo', e.target.value)}>
              {ROUTE_ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </Select>
          }
        />
        {route.isPending && <p className="px-4 py-3 text-body text-muted-foreground">Carico la route…</p>}
        {route.isError && <div className="px-4 py-3"><Alert tone="danger">{errorMessage(route.error)}</Alert></div>}
        {route.data && <RouteForm key={JSON.stringify(route.data)} route={route.data} settings={settings} save={save} />}
      </div>
    </div>
  )
}

function RouteForm({ route, settings, save }: { route: RouteOut; settings: Settings; save: ReturnType<typeof useSaveRoute> }) {
  const [provider, setProvider] = useState(route.provider)
  const [credential, setCredential] = useState(route.credential)
  const [model, setModel] = useState(route.model)
  const [baseUrl, setBaseUrl] = useState(route.base_url)
  const [roundRobin, setRoundRobin] = useState(route.round_robin)
  const deletion = useDeleteRoute()
  const credentials = settings.credentials.filter((c) => c.provider === provider)

  const state = { provider, credential, model, baseUrl, roundRobin }
  const valid = Boolean(model.trim()) && (Boolean(credential) || (route.role === 'primary' && roundRobin))

  const autoSave = useAutoSave(save, state, {
    delay: 600,
    enabled: valid,
    initial: {
      provider: route.provider,
      credential: route.credential,
      model: route.model,
      baseUrl: route.base_url,
      roundRobin: route.round_robin,
    },
    serialize: (val) => ({
      job: route.job,
      role: route.role,
      body: {
        provider: val.provider,
        credential: val.credential,
        model: val.model.trim(),
        base_url: val.baseUrl.trim(),
        round_robin: route.role === 'primary' && val.roundRobin,
        batch: false,
      },
    }),
  })

  return (
    <div className="divide-y divide-border/60" aria-label="Route">
      <SettingsRow
        label="Provider della route"
        htmlFor="route-provider"
        control={
          <Select
            id="route-provider"
            className="w-full @sm:w-60"
            value={provider}
            onChange={(e) => {
              const nextProv = e.target.value
              const nextUrl = !baseUrl.trim() || baseUrl === defaultBaseUrl(provider) ? defaultBaseUrl(nextProv) : baseUrl
              setBaseUrl(nextUrl)
              setProvider(nextProv)
              setCredential('')
            }}
          >
            {PROVIDERS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
        }
      />
      <SettingsRow
        label="Chiave"
        htmlFor="route-credential"
        control={
          <Select
            id="route-credential"
            className="w-full @sm:w-60"
            value={credential}
            onChange={(e) => {
              const nextCred = e.target.value
              setCredential(nextCred)
              if (model.trim() && (nextCred || (route.role === 'primary' && roundRobin))) {
                autoSave.saveNow({ provider, credential: nextCred, model, baseUrl, roundRobin })
              }
            }}
          >
            <option value="">Scegli…</option>
            {credentials.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
                {c.set ? '' : ' (mancante)'}
              </option>
            ))}
          </Select>
        }
      />
      <SettingsRow
        label="Modello della route"
        htmlFor="route-model"
        status={autoSave}
        control={
          <div className="flex w-full items-center gap-1 @sm:w-auto">
            <Input
              id="route-model"
              className="w-full @sm:w-60"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              onBlur={autoSave.flush}
              placeholder="es. deepseek/deepseek-v4-flash"
            />
            {route.role === 'secondary' && route.model && (
              <IconButton
                label="Elimina il modello secondario"
                icon={Trash2}
                className="text-muted-foreground hover:text-danger"
                unavailable={save.isPending ? 'salvataggio in corso' : deletion.isPending ? 'eliminazione in corso' : null}
                onClick={() => deletion.mutate({ job: route.job, role: route.role })}
              />
            )}
          </div>
        }
      />
      {deletion.isError && (
        <div className="px-4 py-3">
          <Alert tone="danger">{errorMessage(deletion.error)}</Alert>
        </div>
      )}
      <SettingsRow
        label="Base URL della route"
        htmlFor="route-base-url"
        control={
          <Input
            id="route-base-url"
            className="w-full @sm:w-60"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            onBlur={autoSave.flush}
          />
        }
      />
      {route.role === 'primary' && (
        <SettingsSwitch
          id="route-rr"
          label="Alterna tutte le chiavi del provider"
          checked={roundRobin}
          onChange={(next) => {
            setRoundRobin(next)
            if (model.trim() && (credential || next)) {
              autoSave.saveNow({ provider, credential, model, baseUrl, roundRobin: next })
            }
          }}
        />
      )}
    </div>
  )
}

// ------------------------------------------------------------------ prova di una chiave

export function CredentialTestOutcome({ status }: { status: CredentialTestStatus }) {
  if (status.kind === 'error') return <Alert tone="danger">{status.message}</Alert>
  if (status.kind === 'pending') {
    return (
      <p role="status" className="text-meta text-muted-foreground">
        {status.workerAvailable ? 'Prova in corso…' : 'Nessun worker attivo: esci da RT e riaprilo per farla ripartire.'}
      </p>
    )
  }
  if (status.kind === 'succeeded') {
    return status.ok ? (
      <p role="status" className="text-meta text-success" data-testid="credential-test-result">
        Riuscita: {status.message}
      </p>
    ) : (
      <Alert tone="danger" data-testid="credential-test-result">
        Non riuscita: {status.message}
      </Alert>
    )
  }
  if (status.kind === 'failed') {
    return <Alert tone="danger">Prova non eseguita: {status.message}</Alert>
  }
  return null
}

/** Pulsante "Prova": accoda il job credential_test e ne mostra l'esito (mai la chiave). */
export function CredentialTest({ credential, settings, action }: { credential: string; settings: Settings; action?: ReactNode }) {
  const { connection, defaultModel, status, isPending, run } = useCredentialTest(credential, settings)
  const [model, setModel] = useState(defaultModel)
  const listId = `modelli-prova-${credential}`

  return (
    <div className="flex flex-col gap-2">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          run(model)
        }}
      >
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <Input aria-label={`Modello per provare ${credential}`} list={listId} value={model} placeholder="Modello per la prova" onChange={(e) => setModel(e.target.value)} />
          <datalist id={listId}>
            {(connection?.models ?? []).map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        {action ?? (
          <Button type="submit" variant="outline" disabled={!model.trim() || isPending}>
            Prova
          </Button>
        )}
      </form>
      <CredentialTestOutcome status={status} />
    </div>
  )
}
