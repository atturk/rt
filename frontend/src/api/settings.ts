import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, toApiError, unwrap, type Schemas } from './client'

/** Hook delle impostazioni (RT4-F5). Ogni scrittura invalida le query delle impostazioni:
 * la pagina mostra sempre quello che il backend ha salvato, mai lo stato del form. */

export type Settings = Schemas['Settings']
export type RouteOut = Schemas['RouteOut']
export type CatalogModel = Schemas['CatalogModelOut']
export type ConnectionCatalog = { items: CatalogModel[]; fallback: boolean }

export const DEFAULT_DECISION_MODEL = 'typesafe/jev-1.13'

/** Consigliati della sezione decisionale + modelli del catalogo OpenRouter con output `decisions`. */
export function decisionCatalogItems(
  catalogItems: CatalogModel[] | undefined,
  savedModel?: string | null,
): CatalogModel[] {
  const result: CatalogModel[] = []
  const seen = new Set<string>()
  const push = (item: CatalogModel) => {
    const id = item.id.trim()
    if (!id || seen.has(id)) return
    seen.add(id)
    result.push({ ...item, id })
  }

  const fromCatalog = (catalogItems ?? []).filter(
    (item) => item.recommended || Boolean(item.output_modalities?.includes('decisions')),
  )
  const hasRecommended = fromCatalog.some((item) => item.recommended)
  if (!hasRecommended) {
    push({
      id: DEFAULT_DECISION_MODEL,
      name: DEFAULT_DECISION_MODEL,
      prompt_price: null,
      completion_price: null,
      recommended: true,
      recommended_rank: 0,
      input_modalities: null,
      output_modalities: ['decisions'],
    })
  }
  for (const item of fromCatalog) {
    push(item)
  }
  const cleanSaved = savedModel?.trim()
  if (cleanSaved) {
    push({
      id: cleanSaved,
      name: cleanSaved,
      prompt_price: null,
      completion_price: null,
      recommended: false,
      recommended_rank: null,
      input_modalities: null,
      output_modalities: null,
    })
  }
  return result
}

export const settingsKeys = {
  all: ['settings'] as const,
  route: (job: string, role: string) => ['settings', 'route', job, role] as const,
  job: (id: string) => ['job', id] as const,
}

export function useSettings() {
  // Letta anche da SetupGate a ogni pagina: le scritture la invalidano, quindi può restare in cache.
  return useQuery({ queryKey: settingsKeys.all, queryFn: () => unwrap(api.GET('/api/v1/settings')), staleTime: 30_000 })
}

/** Mutation che dopo il successo rilegge tutte le impostazioni. */
function useSettingsMutation<TVars, TData>(fn: (vars: TVars) => Promise<TData>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: settingsKeys.all })
    },
  })
}

export function useSavePreferences() {
  return useSettingsMutation((body: Schemas['PreferencesSettings']) =>
    unwrap(api.PUT('/api/v1/settings/preferences', { body })),
  )
}

export function useSaveStudyStatuses() {
  return useSettingsMutation((body: Schemas['StudyStatusesUpdate']) =>
    unwrap(api.PUT('/api/v1/settings/study-statuses', { body })),
  )
}

export function useSaveRewrite() {
  return useSettingsMutation((body: Schemas['RewriteIn']) => unwrap(api.PUT('/api/v1/settings/rewrite', { body })))
}

export function useSaveTranscription() {
  return useSettingsMutation((body: Schemas['TranscriptionIn']) => unwrap(api.PUT('/api/v1/settings/transcription', { body })))
}

/** Notifiche Telegram accese o spente (spente di predefinito). */
export function useSetTelegramEnabled() {
  return useSettingsMutation((enabled: boolean) => unwrap(api.PUT('/api/v1/settings/telegram/enabled', { body: { enabled } })))
}

/** Quali eventi inviano notifiche Telegram. */
export function useSetTelegramNotify() {
  return useSettingsMutation((notify: Record<string, boolean>) =>
    unwrap(api.PUT('/api/v1/settings/telegram/notify', { body: { notify } })),
  )
}

export function useSaveTelegram() {
  return useSettingsMutation((body: Schemas['TelegramIn']) => unwrap(api.PUT('/api/v1/settings/telegram', { body })))
}

/** "Collega la chat": trova la chat di chi ha scritto /start al bot e la salva (con il token, se dato). */
export function useFindTelegramChat() {
  return useSettingsMutation((body: Schemas['TelegramChatIn']) => unwrap(api.POST('/api/v1/settings/telegram/chat', { body })))
}

export function useCreateConnection() {
  return useSettingsMutation((body: Schemas['ConnectionIn']) => unwrap(api.POST('/api/v1/settings/connections', { body })))
}

export function useVerifyConnectionKey() {
  return useMutation({
    mutationFn: (body: Schemas['ConnectionVerifyIn']) =>
      unwrap(api.POST('/api/v1/settings/connections/verify', { body })),
  })
}

export function useConnectionCatalog(connectionName: string | undefined, phase?: string) {
  const normalizedPhase = phase?.trim() || undefined
  return useQuery({
    queryKey: ['settings', 'connection-catalog', connectionName ?? '', normalizedPhase ?? ''],
    enabled: !!connectionName,
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<ConnectionCatalog> => {
      const res = await api.GET('/api/v1/settings/connections/{name}/catalog', {
        params: {
          path: { name: connectionName! },
          ...(normalizedPhase ? { query: { phase: normalizedPhase } } : {}),
        },
      })
      if (res.error !== undefined || !res.response.ok) {
        throw toApiError(res.response.status, res.error)
      }
      return {
        items: (res.data ?? []) as CatalogModel[],
        fallback: res.response?.headers?.get('X-Catalog-Fallback') === '1',
      }
    },
  })
}

export function useCostEstimate(
  provider?: string,
  model?: string,
  promptPrice?: number | null,
  completionPrice?: number | null,
) {
  const hasPrices = promptPrice != null && completionPrice != null
  return useQuery({
    queryKey: ['settings', 'estimate', provider ?? '', model ?? '', hasPrices ? promptPrice : null, hasPrices ? completionPrice : null],
    enabled: !!provider && !!model,
    queryFn: () =>
      unwrap(api.GET('/api/v1/settings/estimate', {
        params: {
          query: hasPrices
            ? { provider, model, prompt_price: promptPrice, completion_price: completionPrice }
            : { provider, model },
        },
      })),
  })
}

export function useAddModel() {
  return useSettingsMutation(({ connection, model }: { connection: string; model: string }) =>
    unwrap(api.POST('/api/v1/settings/connections/{name}/models', { params: { path: { name: connection } }, body: { model } })),
  )
}

export function useRemoveModel() {
  return useSettingsMutation(({ connection, model }: { connection: string; model: string }) =>
    unwrap(api.DELETE('/api/v1/settings/connections/{name}/models/{model}', { params: { path: { name: connection, model } } })),
  )
}

export function useAddConnectionKey() {
  return useSettingsMutation(({ connection, apiKey }: { connection: string; apiKey: string }) =>
    unwrap(
      api.POST('/api/v1/settings/connections/{name}/credentials', {
        params: { path: { name: connection } },
        body: { api_key: apiKey },
      }),
    ),
  )
}

export function useRemoveConnectionKey() {
  return useSettingsMutation(({ connection, credential }: { connection: string; credential: string }) =>
    unwrap(
      api.DELETE('/api/v1/settings/connections/{name}/credentials/{credential}', {
        params: { path: { name: connection, credential } },
      }),
    ),
  )
}

export function useAssignPhase() {
  return useSettingsMutation(({ job, connection, model, batch }: { job: string; connection: string; model: string; batch?: boolean }) =>
    unwrap(api.PUT('/api/v1/settings/phases/{job}', { params: { path: { job } }, body: { connection, model, batch: batch ?? false } })),
  )
}

export function useSetPhaseTemperature() {
  return useSettingsMutation(({ job, temperature }: { job: string; temperature: number | null }) =>
    unwrap(api.PUT('/api/v1/settings/phases/{job}/temperature', { params: { path: { job } }, body: { temperature } })),
  )
}

export function useClearPhase() {
  return useSettingsMutation((job: string) =>
    unwrap(api.DELETE('/api/v1/settings/phases/{job}', { params: { path: { job } } })),
  )
}

/** Stesso modello per tutte le fasi (configurazione guidata): una rilettura sola alla fine. */
export function useAssignAllPhases() {
  return useSettingsMutation(async ({ jobs, connection, model }: { jobs: string[]; connection: string; model: string }) => {
    for (const job of jobs) {
      await unwrap(api.PUT('/api/v1/settings/phases/{job}', { params: { path: { job } }, body: { connection, model, batch: false } }))
    }
  })
}

export function useSavePricing() {
  return useSettingsMutation((body: Settings['pricing']) => unwrap(api.PUT('/api/v1/settings/pricing', { body })))
}

export function useSaveSecret() {
  return useSettingsMutation(({ name, value }: { name: string; value: string }) =>
    unwrap(api.PUT('/api/v1/secrets/{name}', { params: { path: { name } }, body: { value } })),
  )
}

/** Elimina una chiave (archivio cifrato, .env e ambiente), come 'rt secrets unset'. */
export function useDeleteSecret() {
  return useSettingsMutation((name: string) => unwrap(api.DELETE('/api/v1/secrets/{name}', { params: { path: { name } } })))
}

/** Elimina una connessione con modelli e chiavi; 409 se una fase, una route o il classificatore la usa ancora. */
export function useDeleteConnection() {
  return useSettingsMutation((name: string) =>
    unwrap(api.DELETE('/api/v1/settings/connections/{name}', { params: { path: { name } } })),
  )
}

export function useSystemInfo() {
  return useQuery({ queryKey: ['system-info'], queryFn: () => unwrap(api.GET('/api/v1/system/info')) })
}

export function useRoute(job: string, role: string) {
  return useQuery({
    queryKey: settingsKeys.route(job, role),
    queryFn: () => unwrap(api.GET('/api/v1/settings/routes/{job}/{role}', { params: { path: { job, role } } })),
    enabled: !!job && !!role,
  })
}

export function useSaveRoute() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ job, role, body }: { job: string; role: string; body: Schemas['RouteIn'] }) =>
      unwrap(api.PUT('/api/v1/settings/routes/{job}/{role}', { params: { path: { job, role } }, body })),
    // La route primaria è anche l'assegnazione della fase: rileggi tutto.
    onSuccess: () => client.invalidateQueries({ queryKey: settingsKeys.all }),
  })
}

/** Elimina la route secondaria di un job (resta solo la primaria). */
export function useDeleteRoute() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ job, role }: { job: string; role: string }) =>
      unwrap(api.DELETE('/api/v1/settings/routes/{job}/{role}', { params: { path: { job, role } } })),
    onSuccess: () => client.invalidateQueries({ queryKey: settingsKeys.all }),
  })
}

/** "Prova" di connessione e modello indicati nel form, anche prima di salvarli: chiamata minima
 * e sincrona. L'esito è solo una prova, non un'impostazione: non invalida nulla. */
export type ModelTestResult = Schemas['ModelTestOut']

export function useTestModel() {
  return useMutation({
    mutationFn: (body: { connection: string; model: string; vision?: boolean }) =>
      unwrap(api.POST('/api/v1/settings/models/test', { body: { ...body, vision: body.vision ?? false, mock: false } })),
  })
}

/** Prova di una credenziale: accoda il job credential_test; l'esito si legge da useJob. */
export function useTestCredential() {
  return useMutation({
    mutationFn: (body: Schemas['CredentialTest']) => unwrap(api.POST('/api/v1/settings/test-credential', { body })),
  })
}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled'])

export function isTerminal(state: string | undefined) {
  return !!state && TERMINAL.has(state)
}

/** Stato di un job, riletto a ogni suo evento dal canale live (liveUpdates.ts). */
export function useJob(id: string | undefined) {
  return useQuery({
    queryKey: settingsKeys.job(id ?? ''),
    queryFn: () => unwrap(api.GET('/api/v1/jobs/{job_id}', { params: { path: { job_id: id! } } })),
    enabled: !!id,
  })
}

/** Valore completo del token del bot o del Chat ID: solo su richiesta esplicita (pulsante occhio). */
export function useRevealTelegram() {
  return useMutation({
    mutationFn: (field: 'bot_token' | 'chat_id') => unwrap(api.POST('/api/v1/settings/telegram/reveal', { body: { field } })),
  })
}

// ---------------------------------------------------------------- chiave sola lettura (AP1)

export interface ReadonlyKeyInfo {
  configured: boolean
  created_at?: string | null
  key_preview?: string | null
  key?: string | null
  base_url?: string | null
}

export interface ReadonlyKeyCreated {
  key: string
  created_at: string
  key_preview: string
}

export function useReadonlyKey() {
  return useQuery({
    queryKey: ['settings', 'readonly-key'],
    queryFn: () => unwrap((api as any).GET('/api/v1/settings/readonly-key')) as Promise<ReadonlyKeyInfo>,
  })
}

export function useCreateReadonlyKey() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap((api as any).POST('/api/v1/settings/readonly-key')) as Promise<ReadonlyKeyCreated>,
    onSuccess: (data) => {
      client.setQueryData(['settings', 'readonly-key'], (old: any) => ({
        ...old,
        configured: true,
        key: data.key,
        key_preview: data.key_preview,
        created_at: data.created_at,
      }))
      void client.invalidateQueries({ queryKey: ['settings', 'readonly-key'] })
    },
  })
}

export function useRevokeReadonlyKey() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap((api as any).DELETE('/api/v1/settings/readonly-key')),
    onSuccess: () => {
      client.setQueryData(['settings', 'readonly-key'], (old: any) => ({
        ...old,
        configured: false,
        key: null,
        key_preview: null,
        created_at: null,
      }))
      void client.invalidateQueries({ queryKey: ['settings', 'readonly-key'] })
    },
  })
}


