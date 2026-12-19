import { ArrowLeft, Bug, Lightbulb } from 'lucide-react'
import { useState } from 'react'

import { errorMessage } from '@/api/client'
import discordQr from '@/assets/discord-qr.webp'
import { useSystemInfo } from '@/api/settings'
import { SettingsGroup, SettingsPage } from '@/components/settings/ui'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { fetchExport } from '@/lib/fileExport'
import { trackFileExport } from '@/lib/fileStatus'
import { cn } from '@/lib/utils'

const BUNDLE_URL = '/api/v1/system/feedback/bundle'

type SavedBundle = {
  name: string
  hours: string | null
}

/** Pagina Impostazioni › Bug e feedback: scelta tra segnalazione bug (con zip anonimizzato) e proposta funzione. */
export function FeedbackSettingsPage() {
  const info = useSystemInfo().data
  const bugUrl = info?.feedback_bug_url ?? ''
  const featureUrl = info?.feedback_feature_url ?? ''
  const discordUrl = info?.community_discord_url ?? ''

  const [mode, setMode] = useState<'choice' | 'bug'>('choice')
  const [saving, setSaving] = useState(false)
  const [savedFile, setSavedFile] = useState<SavedBundle | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (!bugUrl && !featureUrl) return null

  async function handleSaveBundle() {
    if (saving) return
    setSaving(true)
    setError(null)
    let hoursHeader: string | null = null
    try {
      const file = await trackFileExport(
        (signal) =>
          fetchExport(BUNDLE_URL, {
            signal,
            onResponse: (res) => {
              const raw = res.headers.get('x-rt-ore')
              hoursHeader = raw && raw.trim() ? raw.trim() : null
            },
          }),
        {
          busyMessage: 'Preparo il file per la segnalazione…',
          doneLabel: 'File per la segnalazione salvato',
          fileType: 'application/zip',
          url: BUNDLE_URL,
          shareTitle: 'Segnalazione RT',
        },
      )
      if (file) {
        setSavedFile({ name: file.name, hours: hoursHeader })
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsPage title="Bug e feedback">
      {mode === 'choice' ? (
        <div className="grid max-w-xl gap-3 sm:grid-cols-2">
          {bugUrl && (
            <button
              type="button"
              data-testid="feedback-choose-bug"
              onClick={() => {
                setError(null)
                setMode('bug')
              }}
              className="flex cursor-pointer flex-col items-start gap-2 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex size-9 items-center justify-center rounded-md bg-muted text-foreground" aria-hidden>
                <Bug className="size-5" />
              </span>
              <span className="text-body font-medium text-foreground">Segnala un bug</span>
            </button>
          )}
          {featureUrl && (
            <a
              href={featureUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="feedback-choose-feature"
              className="flex flex-col items-start gap-2 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex size-9 items-center justify-center rounded-md bg-muted text-foreground" aria-hidden>
                <Lightbulb className="size-5" />
              </span>
              <span className="text-body font-medium text-foreground">Proponi una funzione</span>
            </a>
          )}
          {discordUrl && (
            <a
              href={discordUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="feedback-discord"
              className="flex items-center justify-between gap-4 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:col-span-2"
            >
              <span className="flex flex-col gap-1">
                <span className="text-body font-medium text-foreground">Server Discord</span>
                <span className="text-meta text-muted-foreground">Clicca o inquadra il codice con il telefono.</span>
              </span>
              <img src={discordQr} alt="Codice QR per entrare nel server Discord dal telefono" width={96} height={96} className="size-24 shrink-0 rounded-md" />
            </a>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <div>
            <button
              type="button"
              data-testid="feedback-back"
              onClick={() => {
                setError(null)
                setMode('choice')
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 text-meta font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              Indietro
            </button>
          </div>

          {error && (
            <Alert tone="danger" className="flex items-center justify-between gap-2">
              <span>{error}</span>
              <Button variant="ghost" size="sm" onClick={() => setError(null)}>Chiudi</Button>
            </Alert>
          )}

          <SettingsGroup>
            <div className="flex flex-col items-start gap-3 px-4 py-3.5">
              <p className="text-body text-foreground">
                1. RT crea un file .zip con i registri delle ultime ore. Toglie chiavi, nomi, titoli delle lezioni, immagini e audio.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant={savedFile ? 'outline' : 'default'}
                  disabled={saving}
                  data-testid="feedback-save"
                  onClick={() => void handleSaveBundle()}
                >
                  {saving ? 'Preparo il file…' : 'Salva il file'}
                </Button>
                {savedFile && (
                  <span
                    className="text-meta font-medium text-success"
                    role="status"
                    data-testid="feedback-saved-status"
                  >
                    Salvato ✓{' '}
                    <span className="font-normal text-muted-foreground">{savedFile.name}</span>
                    {savedFile.hours && (
                      <span className="font-normal text-muted-foreground"> (ultime {savedFile.hours} ore)</span>
                    )}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-col items-start gap-2 px-4 py-3.5">
              <p className="text-body text-foreground">2. Apri il modulo e allega il file appena salvato.</p>
              <a
                href={bugUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="feedback-open-bug"
                className={cn(buttonVariants({ variant: savedFile ? 'default' : 'outline', size: 'default' }))}
              >
                Apri il modulo
              </a>
            </div>
          </SettingsGroup>
        </div>
      )}
    </SettingsPage>
  )
}
