import { Bug } from 'lucide-react'
import { useState } from 'react'

import { errorMessage } from '@/api/client'
import { useSystemInfo } from '@/api/settings'
import { SettingsInfoButton, SettingsPage } from '@/components/settings/ui'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { fetchExport } from '@/lib/fileExport'
import { trackFileExport } from '@/lib/fileStatus'

const BUNDLE_URL = '/api/v1/system/feedback/bundle'
const FEEDBACK_TOOLTIP =
  'Salva un file .zip con i registri delle ultime 12 ore, senza chiavi, nomi delle lezioni, nome utente o percorsi personali, e apre il modulo nel browser: descrivi il problema, aggiungi screenshot e allega il file.'

/** Pagina Impostazioni › Bug e feedback: scarica i registri anonimizzati e apre il modulo nel browser. */
export function FeedbackSettingsPage() {
  const url = useSystemInfo().data?.feedback_url ?? ''
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!url) return null

  async function handleReport() {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await trackFileExport((signal) => fetchExport(BUNDLE_URL, { signal }), {
        busyMessage: 'Preparo il file per la segnalazione…',
        doneLabel: 'File per la segnalazione salvato',
        fileType: 'application/zip',
        url: BUNDLE_URL,
        shareTitle: 'Segnalazione RT',
      })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsPage title="Bug e feedback">
      {error && (
        <Alert tone="danger" className="flex items-center justify-between gap-2">
          <span>{error}</span>
          <Button variant="ghost" size="sm" onClick={() => setError(null)}>Chiudi</Button>
        </Alert>
      )}
      <section className="flex flex-col items-start gap-3">
        <div className="flex items-center gap-2">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="feedback-report"
            onClick={() => void handleReport()}
            className={buttonVariants({ variant: 'default', size: 'default' })}
          >
            <Bug aria-hidden />
            {saving ? 'Preparo il file…' : 'Segnala un problema'}
          </a>
          <SettingsInfoButton label="Segnala un problema" info={FEEDBACK_TOOLTIP} />
        </div>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="feedback-form-only"
          className="text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Apri solo il modulo
        </a>
      </section>
    </SettingsPage>
  )
}
