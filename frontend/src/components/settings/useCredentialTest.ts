import { errorMessage } from '@/api/client'
import { isTerminal, useJob, useTestCredential, type Settings } from '@/api/settings'

export type CredentialTestStatus =
  | { kind: 'idle' }
  | { kind: 'error'; message: string }
  | { kind: 'pending'; workerAvailable: boolean }
  | { kind: 'succeeded'; ok: boolean; message: string }
  | { kind: 'failed'; message: string }

/** Stato e azione di prova per una credenziale, condivisi tra il form e le righe chiave. */
export function useCredentialTest(credential: string, settings: Settings) {
  const connection = settings.connections.find((c) => c.credentials.some((k) => k.name === credential))
  const provider = settings.credentials.find((c) => c.name === credential)?.provider ?? connection?.provider
  const assigned = settings.phases.find((p) => p.connection === connection?.name)?.model
  const defaultModel = assigned ?? connection?.models[0] ?? ''
  const test = useTestCredential()
  const job = useJob(test.data?.job_id)

  const state = job.data?.state
  const result = job.data?.result as { ok?: boolean; message?: string } | null | undefined

  let status: CredentialTestStatus = { kind: 'idle' }
  if (test.isError) {
    status = { kind: 'error', message: errorMessage(test.error) }
  } else if (test.data && !isTerminal(state)) {
    status = { kind: 'pending', workerAvailable: Boolean(test.data.worker_available) }
  } else if (state === 'succeeded' && result) {
    status = { kind: 'succeeded', ok: Boolean(result.ok), message: result.message ?? '' }
  } else if (state === 'failed' || state === 'cancelled') {
    status = { kind: 'failed', message: job.data?.error ?? state }
  }

  return {
    connection,
    defaultModel,
    status,
    isPending: test.isPending || (!!test.data && !isTerminal(state)),
    run: (model: string) =>
      test.mutate({
        credential,
        model: model.trim(),
        provider: provider ?? null,
        base_url: connection?.base_url || null,
        mock: false,
      }),
  }
}
