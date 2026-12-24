import { KeyRound, Play, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { errorMessage } from '@/api/client'
import {
  useAddConnectionKey,
  useAddModel,
  useDeleteSecret,
  useRemoveConnectionKey,
  useRemoveModel,
  useSavePricing,
  useSaveSecret,
  type Settings,
} from '@/api/settings'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { SecretInput } from '@/components/ui/secret-input'
import { Tooltip } from '@/components/ui/tooltip'
import { useOptionKey } from '@/lib/optionKey'
import { pricingToRows, rowsToPricing, type Pricing, type PricingRow } from '@/lib/settings'
import { CredentialTest, CredentialTestOutcome } from './models'
import { AutoSaveStatus, SaveFeedback, SecretBadge } from './ui'
import { useAutoSave } from './useAutoSave'
import { useCredentialTest } from './useCredentialTest'

// ------------------------------------------------------------------ chiavi della connessione

export function SecretsSection({ settings, connection }: { settings: Settings; connection: Settings['connections'][number] }) {
  const addKey = useAddConnectionKey()
  const [newKey, setNewKey] = useState('')
  const credMeta = new Map(settings.credentials.map((c) => [c.name, c]))

  return (
    <div className="flex flex-col gap-2">
      {connection.credentials.length === 0 ? (
        <p className="text-meta text-muted-foreground">Nessuna chiave configurata.</p>
      ) : (
        <div className="divide-y divide-border/60 rounded-lg border bg-background">
          {connection.credentials.map((cred, index) => {
            const meta = credMeta.get(cred.name)
            return (
              <ConnectionKeyRow
                key={cred.name}
                index={index}
                connectionName={connection.name}
                credential={cred.name}
                envVar={meta?.env_var ?? ''}
                set={cred.set}
                settings={settings}
              />
            )
          })}
        </div>
      )}
      <form
        className="flex flex-wrap items-center gap-2 pt-1"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          addKey.mutate(
            { connection: connection.name, apiKey: newKey.trim() },
            { onSuccess: () => setNewKey('') },
          )
        }}
      >
        <SecretInput
          aria-label={`Aggiungi un'altra chiave per ${connection.name}`}
          value={newKey}
          placeholder="Aggiungi un'altra chiave"
          onChange={(e) => setNewKey(e.target.value)}
        />
        <Button type="submit" variant="outline" size="sm" disabled={!newKey.trim() || addKey.isPending}>
          <Plus className="size-4" aria-hidden />
          Aggiungi
        </Button>
      </form>
      {addKey.isError && <Alert tone="danger">{errorMessage(addKey.error)}</Alert>}
    </div>
  )
}

function ConnectionKeyRow({
  index,
  connectionName,
  credential,
  envVar,
  set,
  settings,
}: {
  index: number
  connectionName: string
  credential: string
  envVar: string
  set: boolean
  settings: Settings
}) {
  const save = useSaveSecret()
  const removeKey = useRemoveConnectionKey()
  const credTest = useCredentialTest(credential, settings)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [testFormOpen, setTestFormOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [value, setValue] = useState('')
  const label = `Chiave ${index + 1}`
  const inputId = `segreto-${envVar || credential}`

  function submitReplace(e: FormEvent) {
    e.preventDefault()
    if (!envVar) return
    save.mutate(
      { name: envVar, value: value.trim() },
      {
        onSuccess: () => {
          setValue('')
          setReplaceOpen(false)
        },
      },
    )
  }

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5" data-testid="secret-row" data-name={envVar || credential}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-body font-medium text-foreground">{label}</span>
          <SecretBadge set={set} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Prova chiave"
            aria-label={`Prova ${label} di ${connectionName}`}
            disabled={!set || credTest.isPending}
            onClick={() => {
              if (credTest.defaultModel) {
                setTestFormOpen(false)
                credTest.run(credTest.defaultModel)
              } else {
                setTestFormOpen((v) => !v)
              }
            }}
          >
            <Play className="size-4" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Sostituisci chiave"
            aria-label={`Sostituisci ${label} di ${connectionName}`}
            aria-expanded={replaceOpen}
            disabled={!envVar}
            onClick={() => {
              save.reset()
              setReplaceOpen((v) => !v)
            }}
          >
            <KeyRound className="size-4" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Elimina chiave"
            aria-label={`Elimina ${label} di ${connectionName}`}
            className="text-muted-foreground hover:text-danger"
            onClick={() => {
              removeKey.reset()
              setConfirmDelete(true)
            }}
          >
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      </div>

      <CredentialTestOutcome status={credTest.status} />
      {testFormOpen && !credTest.defaultModel && <CredentialTest credential={credential} settings={settings} />}

      {replaceOpen && (
        <form className="flex flex-wrap items-center gap-2 pt-1" onSubmit={submitReplace}>
          <SecretInput
            id={inputId}
            aria-label={`Nuova chiave per ${label} di ${connectionName}`}
            value={value}
            placeholder="Incolla la nuova chiave"
            onChange={(e) => setValue(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={!value.trim() || save.isPending}>
            Salva
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setReplaceOpen(false)
              setValue('')
              save.reset()
            }}
          >
            Annulla
          </Button>
        </form>
      )}
      <SaveFeedback mutation={save} success="Chiave salvata." />

      <ConfirmDialog
        open={confirmDelete}
        title="Elimina chiave"
        confirmLabel="Elimina"
        confirmDisabled={removeKey.isPending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => removeKey.mutate({ connection: connectionName, credential }, { onSuccess: () => setConfirmDelete(false) })}
      >
        <p>Eliminare la chiave «{label}» di «{connectionName}»?</p>
        <p className="mt-2 text-meta text-muted-foreground">
          Viene tolta dall'archivio di RT e da .env. Ciò che la usa smette di funzionare finché non ne salvi una nuova.
        </p>
        {removeKey.isError && <Alert tone="danger" className="mt-3">{errorMessage(removeKey.error)}</Alert>}
      </ConfirmDialog>
    </div>
  )
}

// ------------------------------------------------------------------ modelli e costi

/** Modelli con prezzo ma non assegnati ad alcuna connessione dello stesso provider (vanno sulla prima). */
function ownedOrphanModels(settings: Settings, connection: Settings['connections'][number]): string[] {
  const connections = settings.connections.filter((c) => c.provider === connection.provider)
  const claimed = new Set(connections.flatMap((c) => c.models))
  const priced = Object.keys(settings.pricing?.[connection.provider] ?? {}).filter((m) => !claimed.has(m))
  if (!connections.length || connections[0]?.name === connection.name) return priced
  return []
}

function tryBuildPricing(
  rows: PricingRow[],
  allowEmptyPrice: boolean,
): { ok: true; data: ReturnType<typeof rowsToPricing> } | { ok: false; error: string } {
  const active = rows.filter((r) => {
    const hasPrice = Boolean(r.input.trim() || r.output.trim() || r.reasoning.trim())
    if (allowEmptyPrice) return hasPrice
    return Boolean(r.model.trim() || hasPrice)
  })
  try {
    return { ok: true, data: rowsToPricing(active) }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

function savedRowForModel(settings: Settings, provider: string, model: string): PricingRow {
  const raw = (settings.pricing?.[provider]?.[model] ?? {}) as {
    input_per_million?: number
    output_per_million?: number
    reasoning_per_million?: number | null
  }
  return {
    provider,
    model,
    input: raw.input_per_million == null ? '' : String(raw.input_per_million),
    output: raw.output_per_million == null ? '' : String(raw.output_per_million),
    reasoning: raw.reasoning_per_million == null ? '' : String(raw.reasoning_per_million),
  }
}

function mergeProviderPricing(
  latestPricing: Settings['pricing'] | undefined,
  provider: string,
  ownedModelNames: string[],
  changes: ReturnType<typeof rowsToPricing>,
): Settings['pricing'] {
  const rest = { ...(latestPricing?.[provider] ?? {}) }
  for (const model of ownedModelNames) delete rest[model]
  const nextProvider = { ...rest, ...(changes[provider] ?? {}) }
  const next = { ...(latestPricing ?? {}) }
  if (Object.keys(nextProvider).length > 0) {
    next[provider] = nextProvider
  } else {
    delete next[provider]
  }
  return next
}

function formatAutoPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return ''
  if (value === 0) return '0'
  return Number(value.toPrecision(4)).toString()
}

function PricingColumnHeaders() {
  return (
    <div className="hidden gap-2 px-1 text-meta font-medium text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_5rem_5rem_5rem_2.25rem]">
      <span>Modello</span>
      <span>IN</span>
      <span>OUT</span>
      <span>R</span>
      <span className="sr-only">Rimuovi</span>
    </div>
  )
}

/** Tabella unica Modelli e costi di una connessione (riusa logica e autosalvataggio di Pricing). */
export function PricingSection({ settings, connection }: { settings: Settings; connection: Settings['connections'][number] }) {
  const save = useSavePricing()
  const addModel = useAddModel()
  const removeModel = useRemoveModel()
  const client = useQueryClient()

  const orphanModels = ownedOrphanModels(settings, connection)
  const allModels = [...connection.models]
  for (const m of orphanModels) {
    if (!allModels.includes(m)) allModels.push(m)
  }

  const [drafts, setDrafts] = useState<Record<string, { input: string; output: string; reasoning: string }>>({})
  const [newModel, setNewModel] = useState('')
  const [validationError, setValidationError] = useState<string | null>(null)

  const initialRows = allModels.map((m) => savedRowForModel(settings, connection.provider, m))
  const rows: PricingRow[] = allModels.map((m, idx) => {
    const base = initialRows[idx]
    const draft = drafts[m]
    return draft ? { ...base, ...draft } : base
  })

  const parsed = tryBuildPricing(rows, true)
  const initialParsed = tryBuildPricing(initialRows, true)

  const autoSave = useAutoSave(save, rows, {
    delay: 600,
    enabled: parsed.ok,
    initial: initialRows,
    equals: (a, b) => {
      const pa = tryBuildPricing(a, true)
      const pb = tryBuildPricing(b, true)
      if (!pa.ok || !pb.ok) return false
      return JSON.stringify(pa.data) === JSON.stringify(pb.data)
    },
    serialize: () => {
      const changes = parsed.ok ? parsed.data : (initialParsed.ok ? initialParsed.data : {})
      const latest = client.getQueryData<Settings>(['settings']) ?? settings
      return mergeProviderPricing(latest.pricing, connection.provider, allModels, changes)
    },
  })

  function updateModelPrice(modelName: string, base: PricingRow, patch: Partial<{ input: string; output: string; reasoning: string }>) {
    setValidationError(null)
    setDrafts((old) => ({
      ...old,
      [modelName]: {
        input: old[modelName]?.input ?? base.input,
        output: old[modelName]?.output ?? base.output,
        reasoning: old[modelName]?.reasoning ?? base.reasoning,
        ...patch,
      },
    }))
  }

  function handleBlur() {
    if (!parsed.ok) {
      setValidationError(parsed.error)
      return
    }
    setValidationError(null)
    autoSave.flush()
  }

  function removeOrphanPrice(modelName: string) {
    setValidationError(null)
    const nextRows = rows.filter((r) => r.model !== modelName)
    const nextParsed = tryBuildPricing(nextRows, true)
    if (nextParsed.ok) {
      const latest = client.getQueryData<Settings>(['settings']) ?? settings
      save.mutate(mergeProviderPricing(latest.pricing, connection.provider, allModels, nextParsed.data))
    }
    setDrafts((old) => {
      if (!(modelName in old)) return old
      const copy = { ...old }
      delete copy[modelName]
      return copy
    })
  }

  return (
    <div className="flex flex-col gap-3" aria-label={`Costi di ${connection.name}`}>
      {rows.length === 0 ? (
        <p className="text-meta text-muted-foreground">Nessun modello.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <PricingColumnHeaders />
          {rows.map((row, i) => {
            const inConn = connection.models.includes(row.model)
            const usedByPhases = inConn
              ? settings.phases.filter((p) => p.connection === connection.name && p.model === row.model)
              : []
            const removeBtn = (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={usedByPhases.length > 0 || removeModel.isPending}
                aria-label={inConn ? `Rimuovi il modello ${row.model}` : `Rimuovi costo ${i + 1}`}
                className={usedByPhases.length > 0 ? 'pointer-events-none text-muted-foreground/40' : 'text-muted-foreground hover:text-danger'}
                onClick={() => {
                  if (inConn) {
                    removeModel.mutate({ connection: connection.name, model: row.model })
                  } else {
                    removeOrphanPrice(row.model)
                  }
                }}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            )

            return (
              <div
                key={row.model}
                className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2 rounded-md border border-border/60 bg-background p-2 sm:grid-cols-[minmax(0,1fr)_5rem_5rem_5rem_2.25rem] sm:border-0 sm:bg-transparent sm:p-0"
                data-testid="pricing-row"
              >
                <div className="col-span-4 flex min-w-0 flex-col gap-1 sm:col-span-1">
                  <span className="truncate text-body font-medium text-foreground">{row.model}</span>
                  {usedByPhases.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {usedByPhases.map((p) => (
                        <Badge key={p.job} tone="neutral" className="px-1.5 py-0 text-[10px]">
                          {p.label}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
                {(['input', 'output', 'reasoning'] as const).map((column, j) => {
                  const labels = ['IN', 'OUT', 'R'] as const
                  const auto = settings.auto_pricing?.[connection.provider]?.[row.model]
                  const autoKeys = ['input_per_million', 'output_per_million', 'reasoning_per_million'] as const
                  const placeholder = auto?.per_image
                    ? 'per img'
                    : (formatAutoPrice(auto?.[autoKeys[j]]) || labels[j])
                  return (
                    <Input
                      key={column}
                      aria-label={`${labels[j]} ${i + 1}`}
                      inputMode="decimal"
                      placeholder={placeholder}
                      value={row[column]}
                      onChange={(e) => updateModelPrice(row.model, initialRows[i], { [column]: e.target.value })}
                      onBlur={handleBlur}
                    />
                  )
                })}
                <div className="flex justify-end">
                  {usedByPhases.length > 0 ? (
                    <Tooltip content="In uso: riassegna prima la fase">
                      {(trigger) => (
                        <span className="inline-flex" {...trigger}>
                          {removeBtn}
                        </span>
                      )}
                    </Tooltip>
                  ) : (
                    removeBtn
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {autoSave.status !== 'idle' && (
        <div className="flex justify-end">
          <AutoSaveStatus status={autoSave.status} error={autoSave.error} onRetry={autoSave.retry} />
        </div>
      )}
      {validationError && <Alert tone="danger">{validationError}</Alert>}
      {removeModel.isError && <Alert tone="danger">{errorMessage(removeModel.error)}</Alert>}

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          addModel.mutate(
            { connection: connection.name, model: newModel.trim() },
            { onSuccess: () => setNewModel('') },
          )
        }}
      >
        <Input
          aria-label={`Nuovo modello per ${connection.name}`}
          value={newModel}
          placeholder="Aggiungi un modello"
          onChange={(e) => setNewModel(e.target.value)}
        />
        <Button type="submit" variant="outline" disabled={!newModel.trim() || addModel.isPending}>
          <Plus className="size-4" aria-hidden /> Aggiungi
        </Button>
      </form>
      {addModel.isError && <Alert tone="danger">{errorMessage(addModel.error)}</Alert>}
    </div>
  )
}

/** Tabella costi per un provider senza connessioni (Costi senza connessione). */
export function OrphanPricingTable({ settings, provider }: { settings: Settings; provider: string }) {
  const save = useSavePricing()
  const client = useQueryClient()
  const pricing = settings.pricing?.[provider] ?? {}
  const savedRows = pricingToRows({ [provider]: pricing } as Pricing)
  const initialRows = savedRows.length ? savedRows : [{ provider, model: '', input: '', output: '', reasoning: '' }]
  const [rows, setRows] = useState<PricingRow[]>(initialRows)
  const [validationError, setValidationError] = useState<string | null>(null)

  const parsed = tryBuildPricing(rows, false)
  const initialParsed = tryBuildPricing(initialRows, false)

  const autoSave = useAutoSave(save, rows, {
    delay: 600,
    enabled: parsed.ok,
    initial: initialRows,
    equals: (a, b) => {
      const pa = tryBuildPricing(a, false)
      const pb = tryBuildPricing(b, false)
      if (!pa.ok || !pb.ok) return false
      return JSON.stringify(pa.data) === JSON.stringify(pb.data)
    },
    serialize: () => {
      const changes = parsed.ok ? parsed.data : (initialParsed.ok ? initialParsed.data : {})
      const latest = client.getQueryData<Settings>(['settings']) ?? settings
      const owned = Object.keys(pricing)
      return mergeProviderPricing(latest.pricing, provider, owned, changes)
    },
  })

  const update = (i: number, patch: Partial<PricingRow>) => {
    setValidationError(null)
    setRows((old) => old.map((row, j) => (i === j ? { ...row, ...patch } : row)))
  }

  function handleBlur() {
    if (!parsed.ok) {
      setValidationError(parsed.error)
      return
    }
    setValidationError(null)
    autoSave.flush()
  }

  return (
    <div className="flex flex-col gap-3" aria-label={`Costi di ${provider}`}>
      <PricingColumnHeaders />
      {rows.map((row, i) => (
        <div
          key={i}
          className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_5rem_5rem_5rem_2.25rem]"
          data-testid="pricing-row"
        >
          <Input
            aria-label={`Modello costo ${i + 1}`}
            className="col-span-4 sm:col-span-1"
            value={row.model}
            placeholder="Modello"
            onChange={(e) => update(i, { model: e.target.value })}
            onBlur={handleBlur}
          />
          {(['input', 'output', 'reasoning'] as const).map((column, j) => (
            <Input
              key={column}
              aria-label={`${['IN', 'OUT', 'R'][j]} ${i + 1}`}
              inputMode="decimal"
              placeholder={['IN', 'OUT', 'R'][j]}
              value={row[column]}
              onChange={(e) => update(i, { [column]: e.target.value })}
              onBlur={handleBlur}
            />
          ))}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Rimuovi costo ${i + 1}`}
            className="text-muted-foreground hover:text-danger"
            onClick={() => {
              setValidationError(null)
              const next = rows.filter((_, j) => i !== j)
              setRows(next)
              const nextParsed = tryBuildPricing(next, false)
              if (nextParsed.ok) autoSave.saveNow(next)
            }}
          >
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRows((old) => [...old, { provider, model: '', input: '', output: '', reasoning: '' }])}
        >
          <Plus className="size-4" aria-hidden />Aggiungi costo
        </Button>
        <AutoSaveStatus status={autoSave.status} error={autoSave.error} onRetry={autoSave.retry} />
      </div>
      {validationError && <Alert tone="danger">{validationError}</Alert>}
    </div>
  )
}

/** Le chiavi STT e Telegram si eliminano nel loro unico form, con Option come prima. */
export function ExtraSecretDelete({ name, label, set }: { name: string; label: string; set: boolean }) {
  const option = useOptionKey()
  const remove = useDeleteSecret()
  const [confirm, setConfirm] = useState(false)
  return <>
    {set && option && <Button type="button" variant="destructive" size="sm" aria-label={`Elimina ${label}`} onClick={() => setConfirm(true)}>Elimina</Button>}
    <ConfirmDialog open={confirm} title={`Elimina ${label}`} confirmLabel="Elimina" confirmDisabled={remove.isPending} onCancel={() => setConfirm(false)}
      onConfirm={() => remove.mutate(name, { onSuccess: () => setConfirm(false) })}>
      <p>Eliminare {label} dall’archivio di RT?</p>{remove.isError && <Alert tone="danger">{errorMessage(remove.error)}</Alert>}
    </ConfirmDialog>
    {remove.isSuccess && <p role="status" className="text-meta text-success">Chiave eliminata.</p>}
  </>
}
