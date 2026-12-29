import { Link } from 'react-router'
import type { ReactNode } from 'react'

import { ApiError, errorMessage } from '@/api/client'
import { useSettings } from '@/api/settings'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { isSetupIncomplete } from '@/lib/setup'
import { SETUP_PATH } from '@/routes/setupGate'

/**
 * C2/C3: Mostra un errore d'azione in italiano chiaro; quando manca la configurazione
 * IA (409 model_not_configured / missing_model) guida a Configura, con Annulla/Chiudi
 * non distruttivi.
 */
export function ActionErrorAlert({
  error,
  fallbackMessage,
  detail,
  action,
  onDismiss,
  dismissLabel,
  className,
}: {
  error: unknown
  fallbackMessage?: string
  detail?: string | null
  action?: ReactNode
  onDismiss?: () => void
  dismissLabel?: string
  className?: string
}) {
  if (!error) return null
  const isMissingModel =
    error instanceof ApiError &&
    (error.code === 'model_not_configured' || error.code === 'missing_model')

  if (isMissingModel) {
    return (
      <MissingModelConfigAlert
        error={error}
        onDismiss={onDismiss}
        dismissLabel={dismissLabel}
        action={action}
        className={className}
      />
    )
  }

  const message =
    error instanceof Error
      ? errorMessage(error)
      : typeof error === 'string'
        ? error
        : (fallbackMessage ?? errorMessage(error))
  const technical = detail && detail !== message ? detail : null

  return (
    <Alert tone="danger" className={className ? `flex flex-col gap-2 ${className}` : 'flex flex-col gap-2'}>
      <p>{message}</p>
      {technical && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">Dettagli</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words font-mono">{technical}</pre>
        </details>
      )}
      {(action || onDismiss) && (
        <div className="flex flex-wrap items-center gap-2">
          {action}
          {onDismiss && (
            <Button variant="outline" size="sm" onClick={onDismiss}>
              {dismissLabel ?? 'Chiudi'}
            </Button>
          )}
        </div>
      )}
    </Alert>
  )
}

function MissingModelConfigAlert({
  error,
  onDismiss,
  dismissLabel,
  action,
  className,
}: {
  error: ApiError
  onDismiss?: () => void
  dismissLabel?: string
  action?: ReactNode
  className?: string
}) {
  const setup = isSetupIncomplete(useSettings().data)
  const detailsPath = (error.details as { path?: string } | null)?.path
  const targetPath = setup
    ? SETUP_PATH
    : typeof detailsPath === 'string' && detailsPath.startsWith('/impostazioni')
      ? detailsPath
      : error.code === 'missing_model'
        ? '/impostazioni/modelli'
        : '/impostazioni/configurazione'

  return (
    <Alert
      tone="danger"
      className={className ? `flex flex-col gap-2 ${className}` : 'flex flex-col gap-2'}
      data-testid="model-not-configured-alert"
    >
      <p className="font-medium">{error.message}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to={targetPath}
          className={buttonVariants({ variant: 'outline', size: 'sm' })}
          data-testid="model-not-configured-link"
        >
          Configura
        </Link>
        {action}
        {onDismiss && (
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            {dismissLabel ?? 'Annulla'}
          </Button>
        )}
      </div>
    </Alert>
  )
}
